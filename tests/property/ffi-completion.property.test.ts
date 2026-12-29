/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * Generated evidence for the completion contract of FFI rollout unit
 * F4-09, which ADR 0039 accepts. The contract is part of the default
 * runtime, and the property adds only the deterministic completion source
 * and the compiled entries of its fixture.
 *
 * Each case is a structured schedule: up to six operations, each with a
 * plan for the deterministic completion source, interleaved with cancel
 * requests, posts of held completions, timers, and collections. The plan
 * chooses when the producer posts (before the start returns from the
 * owning thread or from another one, at the scheduler's next wait, when
 * the schedule says, or as a failed submission), which terminal state it
 * reports, whether it honors a cancellation request, whether it posts
 * twice, and which result count and capacity it claims. A start may also
 * be refused before anything is published. Each operation takes one of
 * the two start forms: two binding calls behind C glue, or the wrapper
 * entry that offers the operation and makes one call.
 *
 * *tests/fixtures/ffi-completion/schedule.c* runs the schedule through
 * the compiled entries, their generated adapters, and the compiled
 * mapping entry, once normally and once with a collection forced at every
 * safepoint. Both traces must equal the independent model below.
 *
 * The model is the oracle and states the contract with no reference to
 * the C sources. A token counts prepared operations and is never reused.
 * A cancel request is accepted once, while the operation is published and
 * not yet delivered. The producer's first post decides the terminal state
 * and a later post is refused. Completions are delivered in post order,
 * one task each, with the reactions of one operation in registration
 * order. While both a completion and a due timer are ready the two task
 * sources alternate, starting with the completion. A count outside the
 * class bounds or its storage rejects with a RangeError. A cancellation
 * rejects with the caller's reason only when the caller asked. Storage is
 * released or returned exactly once, and teardown with work in flight
 * delivers nothing and asks each unasked operation to stop.
 *
 * Threads that post while the scheduler blocks are not generated, because
 * their interleaving is not a replayable input. The fixed scenarios in
 * *tests/runtime-ffi-completion.test.ts* retain that evidence, under
 * ThreadSanitizer as well. Specialization policies do not apply: the two
 * entries contain no hinted code.
 *
 * Replay a failure with `OSEO_PROPERTY_SEED` and `OSEO_PROPERTY_PATH`.
 */

import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import fc from "fast-check";

import { prepareNativeRuntime } from "../../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../packages/host/src/index.ts";
import { composeCompletionFixture } from "../native-io/completion-fixture.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../native-toolchain.ts";

const { assertAsyncProperty, propertySize } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);

const large = propertySize() === "large";
const host =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);
const maxOperations = large ? 8 : 6;
const maxSteps = large ? 28 : 16;

/** When the deterministic source posts; the values are its C enumerators. */
const modes = { onWait: 0, inline: 1, thread: 2, submitFails: 4, held: 5 };
const ok = 0;
const failed = 1;
const cancelled = 2;

interface Start {
  readonly kind: "start";
  readonly mode: number;
  readonly status: number;
  readonly detail: number;
  readonly count: number;
  /** Added to `count` for the capacity the producer claims. */
  readonly slack: number;
  readonly reactions: number;
  readonly honor: boolean;
  readonly duplicate: boolean;
  /** A nonzero status the bridge reports instead of starting. */
  readonly refuse: number;
  /**
   * Whether the wrapper entry starts and cancels the operation through an
   * offer, in one binding call, where the other form reserves and publishes
   * in two calls behind C glue. The contract and so the model are the same.
   */
  readonly offered: boolean;
}

type Step =
  | Start
  | { readonly kind: "cancel"; readonly target: number }
  | { readonly kind: "post"; readonly target: number }
  | { readonly kind: "timer"; readonly delay: number }
  | { readonly kind: "collect" };

const start: fc.Arbitrary<Start> = fc.record({
  kind: fc.constant("start" as const),
  mode: fc.constantFrom(...Object.values(modes)),
  status: fc.constantFrom(ok, ok, failed, cancelled),
  detail: fc.integer({ min: -9, max: 99 }),
  count: fc.oneof(
    { arbitrary: fc.integer({ min: 1, max: 16 }), weight: 4 },
    { arbitrary: fc.constantFrom(0, 17, 18), weight: 1 },
  ),
  slack: fc.constantFrom(0, 0, 2, -1),
  reactions: fc.constantFrom(1, 2),
  honor: fc.boolean(),
  duplicate: fc.boolean(),
  refuse: fc.oneof(
    { arbitrary: fc.constant(0), weight: 7 },
    { arbitrary: fc.integer({ min: 1, max: 9 }), weight: 1 },
  ),
  offered: fc.boolean(),
});

const schedule: fc.Arbitrary<readonly Step[]> = fc.array(
  fc.oneof(
    { arbitrary: start, weight: 4 },
    {
      arbitrary: fc.record({
        kind: fc.constant("cancel" as const),
        target: fc.nat(maxOperations - 1),
      }),
      weight: 3,
    },
    {
      arbitrary: fc.record({
        kind: fc.constant("post" as const),
        target: fc.nat(maxOperations - 1),
      }),
      weight: 3,
    },
    {
      arbitrary: fc.record({
        kind: fc.constant("timer" as const),
        delay: fc.constantFrom(0, 0, 1, 5),
      }),
      weight: 2,
    },
    { arbitrary: fc.constant({ kind: "collect" as const }), weight: 1 },
  ),
  { minLength: 1, maxLength: maxSteps },
);

/** The schedule with targets resolved to started operations. */
function admitted(steps: readonly Step[]): readonly Step[] {
  let started = 0;
  return steps.flatMap((step): readonly Step[] => {
    if (step.kind === "start") {
      if (started === maxOperations) return [];
      started += 1;
      return [step];
    }
    if (step.kind !== "cancel" && step.kind !== "post") return [step];
    return started === 0 ? [] : [{ ...step, target: step.target % started }];
  });
}

const capacityOf = (step: Start) => Math.max(0, step.count + step.slack);

function argumentsOf(steps: readonly Step[]): readonly string[] {
  return steps.map((step) => {
    switch (step.kind) {
      case "start":
        return [
          "s",
          step.mode,
          step.status,
          step.detail,
          step.count,
          capacityOf(step),
          step.reactions,
          Number(step.honor),
          Number(step.duplicate),
          step.refuse,
          Number(step.offered),
        ].join(",");
      case "cancel":
        return `c,${step.target}`;
      case "post":
        return `p,${step.target}`;
      case "timer":
        return `t,${step.delay}`;
      case "collect":
        return "g";
    }
  });
}

interface Operation {
  readonly index: number;
  readonly plan: Start;
  readonly published: boolean;
  asked: boolean;
  /** The terminal status and whether its post carried storage. */
  terminal?: { readonly status: number; readonly stored: boolean };
}

/** The trace the contract requires for one admitted schedule. */
function model(steps: readonly Step[]): string {
  const lines: string[] = [];
  const operations: Operation[] = [];
  const posted: Operation[] = [];
  const waiting: Operation[] = [];
  const timers: { index: number; deadline: number }[] = [];
  let timerCount = 0;
  let prepared = 0;
  const counts = {
    delivered: 0,
    accepted: 0,
    refused: 0,
    allocated: 0,
    released: 0,
    returned: 0,
    cancelHooks: 0,
  };
  const settle = (operation: Operation, outcome: string) => {
    for (let reaction = 0; reaction < operation.plan.reactions; reaction += 1) {
      lines.push(`settle ${operation.index} ${reaction} ${outcome}`);
    }
  };
  /** One post attempt; the first one for an operation is accepted. */
  const attempt = (operation: Operation): boolean => {
    const { plan } = operation;
    const reported = plan.mode === modes.submitFails ? failed : plan.status;
    const status = plan.honor && operation.asked ? cancelled : reported;
    const stored = status === ok && capacityOf(plan) !== 0;
    if (stored) counts.allocated += 1;
    if (operation.terminal == null) {
      operation.terminal = { status, stored };
      counts.accepted += 1;
      posted.push(operation);
      return true;
    }
    counts.refused += 1;
    if (stored) counts.returned += 1;
    return false;
  };
  const produce = (operation: Operation): boolean => {
    const accepted = attempt(operation);
    if (operation.plan.duplicate) attempt(operation);
    return accepted;
  };
  for (const step of steps) {
    if (step.kind === "start") {
      const index = operations.length;
      prepared += 1;
      const operation: Operation = {
        index,
        plan: step,
        published: step.refuse === 0,
        asked: false,
      };
      operations.push(operation);
      if (!operation.published) {
        lines.push(`start ${index} ${step.refuse} 0`);
        settle(operation, "rejected Error failed");
        continue;
      }
      lines.push(`start ${index} 0 ${prepared}`);
      if (step.mode === modes.onWait) waiting.push(operation);
      else if (step.mode !== modes.held) produce(operation);
    } else if (step.kind === "cancel") {
      const operation = operations[step.target]!;
      const accepted = operation.published && !operation.asked;
      if (accepted) {
        operation.asked = true;
        counts.cancelHooks += 1;
      }
      lines.push(`cancel ${step.target} ${Number(accepted)}`);
    } else if (step.kind === "post") {
      const operation = operations[step.target]!;
      const held =
        operation.published &&
        operation.plan.mode === modes.held &&
        operation.terminal == null;
      lines.push(`post ${step.target} ${Number(held && produce(operation))}`);
    } else if (step.kind === "timer") {
      timers.push({ index: timerCount, deadline: step.delay });
      timerCount += 1;
    }
  }
  const published = operations.filter((operation) => operation.published);
  if (
    published.some(
      (operation) =>
        operation.terminal == null && operation.plan.mode === modes.held,
    )
  ) {
    lines.push("teardown");
    for (const operation of published) {
      if (!operation.asked) counts.cancelHooks += 1;
      if (operation.terminal?.stored) counts.released += 1;
    }
  } else {
    let inFlight = published.length;
    let now = 0;
    let timerTurn = false;
    const nextTimer = () =>
      timers.reduce<(typeof timers)[number] | undefined>(
        (best, timer) =>
          best == null || timer.deadline < best.deadline ? timer : best,
        undefined,
      );
    const runTimer = (timer: (typeof timers)[number]) => {
      timers.splice(timers.indexOf(timer), 1);
      lines.push(`timer ${timer.index}`);
    };
    while (timers.length > 0 || inFlight > 0) {
      const timer = nextTimer();
      if (inFlight === 0) {
        now = Math.max(now, timer!.deadline);
        runTimer(timer!);
        continue;
      }
      const ready = posted.length > 0;
      if (timer != null && now >= timer.deadline && (timerTurn || !ready)) {
        timerTurn = false;
        runTimer(timer);
        continue;
      }
      if (!ready) {
        const next = waiting.shift();
        if (next != null) produce(next);
        else now = timer!.deadline;
        continue;
      }
      timerTurn = true;
      const operation = posted.shift()!;
      const { plan } = operation;
      const { status, stored } = operation.terminal!;
      inFlight -= 1;
      counts.delivered += 1;
      if (stored) counts.released += 1;
      if (status === failed) {
        settle(operation, "rejected Error failed");
      } else if (status === cancelled) {
        settle(
          operation,
          operation.asked ? "rejected reason" : "rejected Error backend",
        );
      } else if (
        plan.count >= 1 &&
        plan.count <= 16 &&
        plan.count <= capacityOf(plan)
      ) {
        settle(operation, `fulfilled bytes ${plan.count} inverted`);
      } else {
        settle(operation, "rejected RangeError length");
      }
    }
    lines.push("idle");
  }
  lines.push(
    [
      "counts",
      counts.delivered,
      published.length,
      published.length,
      counts.accepted,
      counts.refused,
      counts.allocated,
      counts.released,
      counts.returned,
      counts.cancelHooks,
      published.length,
    ].join(" "),
  );
  return lines.join("\n") + "\n";
}

test(
  "completion schedules settle every operation exactly once",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-completion-prop-"));
    try {
      const { runtime } = await composeCompletionFixture(directory);
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
      const staged = join(directory, "staged");
      await mkdir(staged);
      const source = join(staged, "schedule.c");
      await copyFile(
        new URL("../fixtures/ffi-completion/schedule.c", import.meta.url),
        source,
      );
      await Promise.all(
        prepared.assets.map((asset) =>
          writeFile(join(staged, asset.name), asset.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: nativeBuildConfiguration,
        compilerPath: prepared.compilerPath,
        environment: prepared.toolchainEnvironment,
        generatedSourcePath: source,
        runtimeDirectory: staged,
        runtimeSourcePaths: prepared.assets
          .filter((asset) => asset.kind === "source")
          .map((asset) => join(staged, asset.name)),
        target: nativeTarget!,
        workingDirectory: staged,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const built = await host.run(request);
        assert.equal(built.exitStatus, 0, built.stderr);
      }
      await assertAsyncProperty(
        "completion schedules match the contract model",
        fc.asyncProperty(schedule, async (generated) => {
          const steps = admitted(generated);
          const expected = model(steps);
          for (const collect of [false, true]) {
            // eslint-disable-next-line no-await-in-loop -- One at a time.
            const ran = await host.run({
              command: plan.executablePath,
              args: argumentsOf(steps),
              cwd: staged,
              environment: {
                variables: collect ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
              },
            });
            assert.equal(ran.exitStatus, 0, ran.stderr + ran.stdout);
            assert.equal(ran.stdout, expected);
          }
        }),
        {
          domain:
            "operation schedules with scripted terminal states, cancel " +
            "requests, duplicate posts, invalid counts, refused starts, " +
            "timers, and collections",
          numRuns: 120,
          profile: "F4-09 completion contract",
          seed: 0x6000_b400,
          sizeLimit: `${maxOperations} operations and ${maxSteps} steps`,
          timeLimitMilliseconds: 300_000,
        },
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);
