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

import assert from "node:assert/strict";

import {
  allDemoCases,
  assertDemoObservation,
  demoCases,
  demoSources,
} from "../../tests/preview-demos-cases.ts";
import type { DemoCase, DemoSource } from "../../tests/preview-demos-cases.ts";
import { digest } from "./corpus.ts";
import { parseCounters } from "./observation.ts";
import type { Counters, RawExecution } from "./observation.ts";
import type { Command } from "./plan.ts";
import { defaultMethod, orderForRound } from "./plan.ts";

/** Demo modes are independent of the four-kernel evidence schema. */
export const demoVariants = [
  "oseo-enabled",
  "oseo-disabled",
  "node",
  "deno",
  "bun",
  "node-sea",
  "deno-compile",
  "bun-compile",
] as const;

export type DemoVariant = (typeof demoVariants)[number];

function caseFor(
  cases: readonly DemoCase[],
  source: DemoSource,
  args: readonly string[],
  input?: string,
): DemoCase {
  const matches = cases.filter(
    (demo) =>
      demo.source === source &&
      demo.args.length === args.length &&
      args.every((arg, index) => arg === demo.args[index]) &&
      (input == null || demo.input === input),
  );
  assert.equal(matches.length, 1, `Missing or ambiguous demo case: ${source}`);
  return matches[0]!;
}

/** Fixed comparison inputs from examples/README.md and the demo byte oracle. */
export const comparisonCases: readonly DemoCase[] = demoSources.map((source) =>
  source === "ray-tracer.ts"
    ? caseFor(demoCases.workloads, source, ["160", "120"], "")
    : source === "line-match.ts"
      ? caseFor(demoCases.lineComparison, source, ["^눈|error", "selected"])
      : caseFor(demoCases.workloads, source, ["100000"], ""),
);

/** Process-to-exit controls use the same binaries on minimal fixed inputs. */
export const startupCases: readonly DemoCase[] = demoSources.map((source) =>
  source === "ray-tracer.ts"
    ? caseFor(demoCases.rayPixels, source, ["1", "1"], "")
    : source === "line-match.ts"
      ? caseFor(demoCases.lineSelection, source, ["^$"], "")
      : caseFor(demoCases.numericDefaults, source, ["2"], "[]"),
);

/** Bind prepared commands to the same oracle used during measurement. */
export function demoContractSha256(): string {
  return digest(
    JSON.stringify({ allDemoCases, comparisonCases, startupCases }),
  );
}

/** Give each process the documented argv, stdin bytes and DEMO_LABEL. */
export function demoCommand(command: Command, demo: DemoCase): Command {
  assert.ok(command.env, "A prepared demo command requires an environment");
  const env = { ...command.env };
  delete env.DEMO_LABEL;
  if (demo.label != null) env.DEMO_LABEL = demo.label;
  return {
    ...command,
    args: [...command.args, ...demo.args],
    env,
    stdin: new TextEncoder().encode(demo.input),
  };
}

/** Check the original bytes and transport status before accepting a launch. */
export function checkDemoExecution(
  demo: DemoCase,
  result: RawExecution,
  context: string,
): void {
  assert.equal(result.error, null, `${context}: ${result.error}`);
  assert.equal(result.signal, null, `${context}: ${result.signal}`);
  assertDemoObservation(result, demo, context);
}

/** Observed builds have exactly one counter line alongside normal output. */
export function checkDemoCounters(
  demo: DemoCase,
  result: RawExecution,
  context: string,
): Counters {
  const stderr = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(result.stderr);
  const match = /^(OSEO_OBSERVATIONS [^\n]+\n)$/u.exec(stderr);
  assert.equal(match?.[0], stderr, `${context}: unexpected observation stderr`);
  checkDemoExecution(demo, { ...result, stderr: new Uint8Array() }, context);
  return parseCounters(stderr);
}

/** Sampling scope for fixed CLI inputs without in-program timing probes. */
export interface DemoMethod {
  readonly warmups: number;
  readonly repetitions: number;
  readonly order: "rotating";
  readonly runtime: "process-to-exit";
  readonly startup: "process-to-exit-minimal-input";
}

/** Reuse the warmups, repetitions and ordering from the kernel lane. */
export const demoMethod: DemoMethod = {
  warmups: defaultMethod.warmups,
  repetitions: defaultMethod.repetitions,
  order: defaultMethod.order,
  runtime: "process-to-exit",
  startup: "process-to-exit-minimal-input",
};

/** Each accepted observation references an exact checked launch. */
export interface DemoSample<Identity> {
  readonly variant: DemoVariant;
  readonly round: number;
  readonly processMs: number;
  readonly launchId: Identity;
}

/** Sample an entire phase serially, keeping warmups out of the population. */
export function sampleDemoTiming<Identity>(
  demo: DemoCase,
  launch: (
    variant: DemoVariant,
    round: number,
    retained: boolean,
  ) => { readonly result: RawExecution; readonly launchId: Identity },
): readonly DemoSample<Identity>[] {
  const samples: DemoSample<Identity>[] = [];
  for (
    let index = 0;
    index < demoMethod.warmups + demoMethod.repetitions;
    index++
  ) {
    const round = index - demoMethod.warmups;
    const retained = round >= 0;
    for (const variant of orderForRound(demoVariants, index)) {
      const { result, launchId } = launch(variant, round, retained);
      checkDemoExecution(demo, result, variant);
      assert.ok(Number.isFinite(result.wallMs) && result.wallMs >= 0);
      if (retained) {
        samples.push({ variant, round, processMs: result.wallMs, launchId });
      }
    }
  }
  return samples;
}
