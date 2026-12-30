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

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import type { StructuredDataValue } from "./structured-data.ts";
import { parsedMapping } from "./structured-data.ts";
import { isNumber, isString } from "./value-kinds.ts";
import {
  configuredSelfHostedLanes,
  selfHostedLaneLabels,
} from "./macos-lane-config.ts";
import {
  hostedFallbackTimeScale,
  hostedUnmeasuredAllowance,
  macosJobCosts,
  macosFixedSetupSeconds,
  measuredHostedJobs,
  selfHostedFamilySpeedRatios,
  selfHostedJobSeconds,
  selfHostedPairSlowdowns,
  selfHostedProbeSeconds,
} from "./macos-job-costs.ts";

/** A single existing job, assigned to one capacity lane. */
export interface MacosLaneJob {
  readonly id: string;
  readonly name: string;
  readonly sourceId: string;
  readonly matrix: Readonly<Record<string, StructuredDataValue>>;
  readonly os: string;
  readonly seconds: number;
  readonly family: string;
}

const templatePath = "tools/main-workflow.template.yaml";
const workflowPath = ".github/workflows/main.yaml";
const macosNodeShards = 7;

// The longest two ordinary Node shards head distinct hosted lanes in
// four-job mode. Eight-job mode adds the next four in their existing chains.
const avreaNodeShards = Array.from(
  { length: macosNodeShards },
  (_, offset) => offset + 1,
).toSorted(
  (a, b) =>
    macosJobCosts[`test (macos-latest, node, ${b}/${macosNodeShards})`]! -
    macosJobCosts[`test (macos-latest, node, ${a}/${macosNodeShards})`]!,
);
const avreaMacJobs = new Map([
  ["test_regexp_exhaustive_macos_macos_node", "four"],
  ["test_sanitizer_macos_macos_native_1", "four"],
  ...avreaNodeShards
    .slice(0, 6)
    .map(
      (shard, index) =>
        [
          `test_node_shard_macos_${shard}`,
          index < 2 ? "four" : "eight",
        ] as const,
    ),
]);

function avreaRunsOn(
  job: MacosLaneJob,
  canOverflow: boolean,
): string | undefined {
  const mode = avreaMacJobs.get(job.id);
  if (mode == null) return undefined;
  const modes =
    mode === "four"
      ? [
          "          (vars.OSEO_AVREA_MAC_MODE == 'four' ||",
          "           vars.OSEO_AVREA_MAC_MODE == 'eight'" +
            (canOverflow ? " ||" : ") &&"),
          ...(canOverflow
            ? [
                "           (vars.OSEO_AVREA_MAC_MODE == 'auto' &&",
                "            github.event_name == 'push' &&",
                "            needs.mac_ready.outputs.avrea_overflow ==",
                "              'true')) &&",
              ]
            : []),
        ]
      : ["          vars.OSEO_AVREA_MAC_MODE == 'eight' &&"];
  return [
    "    runs-on: >-",
    "      ${{ github.repository == 'dahlia/oseo' &&",
    "          github.ref_type == 'branch' &&",
    "          github.ref != 'refs/heads/release-rehearsal' &&",
    "          (github.event_name == 'push' ||",
    "           github.event_name == 'workflow_dispatch') &&",
    ...modes,
    `          'avrea-macos-26-8-vcpu' || '${job.os}' }}`,
    "",
  ].join("\n");
}

const avreaImageCheck = [
  "      - name: Verify Avrea macOS image",
  "        if: runner.environment == 'self-hosted'",
  "        shell: bash",
  "        run: |",
  '          version="$(sw_vers -productVersion)"',
  '          arch="$(uname -m)"',
  '          printf "macOS %s (%s)\\n" "$version" "$arch"',
  '          [[ "$version" == 26.* && "$arch" == arm64 ]]',
  "",
].join("\n");

/**
 * File shards of the macOS native sanitizer suite. Two keep each job
 * within about 46 minutes even at the slowest measured runner. They chain
 * on the suite's one reserved hosted lane, so the split takes no more of
 * the account's hosted slots; see
 * *docs/evidence/macos-sanitizer-split/README.md*.
 */
export const macosSanitizerNativeShards = 2;

/** Enumerate every macOS matrix entry without changing its workload. */
export function macosJobs(): readonly MacosLaneJob[] {
  const jobs: MacosLaneJob[] = [];
  function add(
    sourceId: string,
    suffix: string,
    name: string,
    matrix: Readonly<Record<string, StructuredDataValue>>,
    os = "macos-15",
  ): void {
    const seconds = Object.entries(macosJobCosts).find(
      ([key]) => key === name,
    )?.[1];
    if (seconds == null) throw new Error(`Missing measured cost: ${name}`);
    jobs.push({
      id: `${sourceId}_macos_${suffix}`,
      sourceId,
      name,
      matrix,
      os,
      seconds,
      family:
        sourceId === "test_property_case"
          ? "own-key cases"
          : sourceId === "test_reflect_case"
            ? "reflect cases"
            : sourceId === "test_regexp_exhaustive_case"
              ? "regexp exhaustive cases"
              : sourceId === "test_native_support"
                ? "native support"
                : sourceId === "test_sanitizer_macos"
                  ? "host C sanitizers"
                  : sourceId === "test_test262"
                    ? "test262"
                    : sourceId === "test_native" ||
                        sourceId === "test_native_optimized"
                      ? "native"
                      : "test",
    });
  }
  add(
    "test",
    "deno",
    "test (macos-latest, deno)",
    { os: "macos-latest", runtime: "deno" },
    "macos-latest",
  );
  for (let shard = 1; shard <= macosNodeShards; shard++) {
    add(
      "test_node_shard",
      String(shard),
      `test (macos-latest, node, ${shard}/${macosNodeShards})`,
      { shard, total: macosNodeShards },
      "macos-latest",
    );
  }
  add(
    "test_array_constructor_macos",
    "node",
    "Array constructor (macos-latest, node)",
    {},
    "macos-latest",
  );
  add(
    "test_regexp_exhaustive_macos",
    "node",
    "RegExp literals exhaustive (macos-latest, node)",
    {},
    "macos-latest",
  );
  for (let shard = 1; shard <= 3; shard++) {
    add("test_native", String(shard), `native (macos-aarch64, ${shard}/3)`, {
      platform: { os: "macos-15", target: "macos-aarch64" },
      shard,
    });
  }
  for (let shard = 1; shard <= 3; shard++) {
    add(
      "test_native_optimized",
      String(shard),
      `native optimized (macos-aarch64, ${shard}/3)`,
      {
        platform: { os: "macos-15", target: "macos-aarch64" },
        shard,
      },
    );
  }
  // `tests/native.ts` partitions its fixtures and scenarios round-robin, so
  // each native shard carries about half of the suite. Runtime files
  // are partitioned separately. See
  // docs/evidence/macos-sanitizer-split/README.md. Run 41191483370 cancelled
  // the unsplit native suite at 75.5 minutes on commit 216503f8 and passed
  // its rerun at 58.9, so each native shard keeps its 90-minute timeout and
  // the property jobs keep 75. See docs/sanitizer-activity.md.
  for (let shard = 1; shard <= macosSanitizerNativeShards; shard++) {
    add(
      "test_sanitizer_macos",
      `native_${shard}`,
      `host C sanitizers (macOS, native, ${shard}/` +
        `${macosSanitizerNativeShards})`,
      {
        suite: "native",
        label: `native, ${shard}/${macosSanitizerNativeShards}`,
        part: `native-${shard}-of-${macosSanitizerNativeShards}`,
        shard,
        timeout: 90,
      },
    );
  }
  for (let shard = 1; shard <= 2; shard++) {
    add(
      "test_sanitizer_macos",
      `runtime_${shard}`,
      `host C sanitizers (macOS, runtime, ${shard}/2)`,
      {
        suite: "runtime",
        label: `runtime, ${shard}/2`,
        part: `runtime-${shard}-of-2`,
        shard,
        timeout: 90,
      },
    );
  }
  add(
    "test_sanitizer_macos",
    "property",
    "host C sanitizers (macOS, property)",
    {
      suite: "property",
      label: "property",
      part: "property",
      timeout: 75,
    },
  );
  // The dedicated sanitizer property files chain on the property lane; see
  // docs/evidence/regexp-literal-exhaustive/README.md.
  add(
    "test_sanitizer_macos",
    "property_regexp_literals",
    "host C sanitizers (macOS, property, regexp literals)",
    {
      suite: "property",
      label: "property, regexp literals",
      part: "property-regexp-literals",
      timeout: 75,
    },
  );
  for (const [sourceId, family] of [
    ["test_test262", "test262"],
    ["test_native_support", "native support"],
  ] as const) {
    for (let shard = 1; shard <= 12; shard++) {
      add(sourceId, String(shard), `${family} (macos-aarch64, ${shard}/12)`, {
        os: "macos-15",
        target: "macos-aarch64",
        shard,
        total: 12,
      });
    }
  }
  for (let caseShard = 1; caseShard <= 3; caseShard++) {
    add(
      "test_reflect_case",
      String(caseShard),
      `reflect cases (macos-aarch64, ${caseShard}/3)`,
      {
        os: "macos-15",
        target: "macos-aarch64",
        caseShard,
      },
    );
  }
  for (let caseShard = 1; caseShard <= 5; caseShard++) {
    add(
      "test_regexp_exhaustive_case",
      String(caseShard),
      `regexp exhaustive cases (macos-aarch64, ${caseShard}/5)`,
      {
        os: "macos-15",
        target: "macos-aarch64",
        caseShard,
      },
    );
  }
  for (let caseShard = 1; caseShard <= 3; caseShard++) {
    add(
      "test_property_case",
      String(caseShard),
      `own-key cases (macos-aarch64, ${caseShard}/3)`,
      {
        os: "macos-15",
        target: "macos-aarch64",
        caseShard,
      },
    );
  }
  if (jobs.length !== Object.keys(macosJobCosts).length) {
    throw new Error("macOS cost table has stale jobs");
  }
  return jobs;
}

/**
 * Whether a job may run on a self-hosted Mac lane.
 *
 * The host C sanitizer family is excluded for a measured reason, not a
 * missing toolchain: Apple clang and its ASan and UBSan runtimes are
 * installed on all three Mac minis, and U37 ran both macOS suites there
 * to completion. The family converts at 2.9 against the 3.2 and 4.2 of
 * the work a lane would evict to fit it, so admitting either suite raises
 * the hosted per-lane lower bound above the baseline. Cross-platform
 * `test` jobs are excluded because they assert unscaled property limits
 * and have no Mac wall. See *docs/evidence/u37/README.md*.
 */
function selfHostedEligible(job: MacosLaneJob): boolean {
  return (
    job.os === "macos-15" &&
    [
      "native",
      "native support",
      "test262",
      "own-key cases",
      "reflect cases",
      "regexp exhaustive cases",
    ].includes(job.family)
  );
}

/** Hosted lanes precede the optional Mac lanes in lane order. */
const hostedLaneCount = 5;

/**
 * Reserve one hosted lane for the property jobs and one for the native
 * and runtime jobs. The file shards can chain within those reservations.
 */
function sanitizerSuite(job: MacosLaneJob): string | undefined {
  if (job.family !== "host C sanitizers") return undefined;
  return job.matrix.suite === "property" ? "property" : "native";
}

/**
 * The lane order the placement's invariants require: own-key case shards
 * lead their Mac lane under one measured deadline, then the jobs no Mac
 * lane can run, then the rest, each of the two groups by descending hosted
 * median and then by name. `refineLanes` re-canonicalizes every lane it
 * changes, so a refined placement keeps the order the tests assert.
 */
function canonicalLane(lane: readonly MacosLaneJob[]): readonly MacosLaneJob[] {
  const own = lane.filter((job) => job.family === "own-key cases");
  const rest = lane
    .filter((job) => job.family !== "own-key cases")
    .toSorted(
      (a, b) =>
        Number(selfHostedEligible(a)) - Number(selfHostedEligible(b)) ||
        b.seconds - a.seconds ||
        a.name.localeCompare(b.name, "en"),
    );
  return [...own, ...rest];
}

/**
 * Whether a placement satisfies every rule the greedy pass enforces while
 * it builds one. `refineLanes` rejects a candidate that does not, so the
 * refinement can only move work between lanes that were already allowed
 * to hold it.
 */
function feasibleLanes(
  lanes: readonly (readonly MacosLaneJob[])[],
  selfHostedCount: number,
): boolean {
  for (const [index, lane] of lanes.entries()) {
    if (index < hostedLaneCount) {
      // A hosted lane that holds a sanitizer job holds only that suite's
      // jobs, and the own-key deadline is measured on a Mac lane.
      if (lane.some((job) => job.family === "own-key cases")) return false;
      if (lane.slice(1).some((job) => avreaMacJobs.get(job.id) === "four")) {
        return false;
      }
      const suites = new Set(lane.map(sanitizerSuite));
      if (lane.some((job) => job.family === "host C sanitizers")) {
        if (suites.size !== 1) return false;
      }
      for (const job of lane) {
        if (selfHostedEligible(job) && !measuredHostedJobs.includes(job.name)) {
          return false;
        }
      }
    } else if (lane.some((job) => !selfHostedEligible(job))) return false;
  }
  if (selfHostedCount === 0) return true;
  // One measured deadline covers all three own-key shards, so they share
  // the first Mac lane.
  const carrying = lanes.filter((lane) =>
    lane.some((job) => job.family === "own-key cases"),
  );
  return (
    carrying.length === 1 &&
    carrying[0] === lanes[hostedLaneCount] &&
    carrying[0]!.filter((job) => job.family === "own-key cases").length === 3
  );
}

/**
 * Lower the modeled maximum by moving and exchanging single jobs.
 *
 * The greedy pass scores each job against the lanes available when it is
 * placed, so an early choice it cannot revisit can leave the maximum above
 * what the same job set admits. At the U44 costs the greedy maximum is
 * 48.79 minutes and this pass reaches 47.00, where the Mac lanes end
 * within 1.53 minutes of each other. The same neighborhood searched
 * without `feasibleLanes` reaches 46.98, 0.02 lower, which does not
 * establish the minimum achievable either way. See PLAN-GATE.md (U45).
 *
 * First improvement wins and the sweep order is fixed, so with the lane
 * configuration and the rules above fixed the result is deterministic for
 * a given set of cost tables. Both the move and the exchange neighborhood
 * are swept until one full sweep finds nothing.
 */
function refineLanes(
  initial: readonly (readonly MacosLaneJob[])[],
  selfHostedCount: number,
): readonly (readonly MacosLaneJob[])[] {
  let lanes: readonly (readonly MacosLaneJob[])[] = initial.map(canonicalLane);
  let best = Math.max(...macosLaneEnds(lanes));
  const accept = (candidate: readonly (readonly MacosLaneJob[])[]): boolean => {
    if (!feasibleLanes(candidate, selfHostedCount)) return false;
    const end = Math.max(...macosLaneEnds(candidate));
    if (end >= best - 1e-6) return false;
    lanes = candidate;
    best = end;
    return true;
  };
  for (let sweep = 0; sweep < lanes.length * 64; sweep++) {
    let improved = false;
    for (let from = 0; from < lanes.length && !improved; from++) {
      for (let index = 0; index < lanes[from]!.length && !improved; index++) {
        const job = lanes[from]![index]!;
        for (let to = 0; to < lanes.length && !improved; to++) {
          if (to === from) continue;
          improved = accept(
            lanes.map((lane, at) =>
              at === from
                ? canonicalLane(lane.filter((_, other) => other !== index))
                : at === to
                  ? canonicalLane([...lane, job])
                  : lane,
            ),
          );
        }
      }
    }
    for (let from = 0; from < lanes.length && !improved; from++) {
      for (let index = 0; index < lanes[from]!.length && !improved; index++) {
        for (let to = from + 1; to < lanes.length && !improved; to++) {
          for (let other = 0; other < lanes[to]!.length && !improved; other++) {
            const here = lanes[from]![index]!;
            const there = lanes[to]![other]!;
            improved = accept(
              lanes.map((lane, at) =>
                at === from
                  ? canonicalLane([
                      ...lane.filter((_, position) => position !== index),
                      there,
                    ])
                  : at === to
                    ? canonicalLane([
                        ...lane.filter((_, position) => position !== other),
                        here,
                      ])
                    : lane,
              ),
            );
          }
        }
      }
    }
    if (!improved) return lanes;
  }
  return lanes;
}

/**
 * Add the readiness probe to a template job's prerequisites so that no job
 * competes with it for the run's first hosted runner slot.
 *
 * The probe runs for about twenty seconds, but it holds every Mac lane:
 * each lane job reads its outputs to choose a runner. When hosted demand
 * reaches the account's concurrency ceiling the probe queues like any
 * other job, and every minute it waits is added to all Mac lane ends.
 * Runs 39234170440 and 39244971256 measured 2.43 and 6.97 minutes of that
 * wait, and they are exactly the two runs whose observed hosted
 * concurrency reached the ceiling; the five runs before them measured 0.02
 * to 0.05. Depending on the probe costs every other job the probe's own
 * duration once, about 0.35 minutes, and in exchange the lane start stops
 * depending on how the ceiling happens to allocate.
 *
 * Only a template job with no prerequisites of its own needs this. The
 * native aggregate already waits for every shard, so it reaches the probe
 * transitively.
 */
function withReadinessNeed(block: string): string {
  if (/^    needs:/m.test(block)) return block;
  // None of these jobs reads the probe's outputs, so a failed probe must
  // not skip them. Without this condition the prerequisite would turn one
  // failed twenty-second job into a run that tested nothing.
  const guard = /^    if:/m.test(block) ? "" : "    if: ${{ !cancelled() }}\n";
  const output = block.replace(
    /^    runs-on: /m,
    `${guard}    needs:\n      - mac_ready\n    runs-on: `,
  );
  if (output === block) {
    throw new Error("Template job has no runs-on to precede with needs");
  }
  return output;
}

/**
 * Mac-lane families whose jobs run fast-check properties under the
 * ordinary interrupt limits and therefore widen those limits when their
 * lane falls back to hosted. Own-key case shards are excluded on purpose:
 * their duration record pins the original limit, which
 * `check:property-case-durations` requires. Test262 and native fixture
 * jobs run no property.
 */
const hostedFallbackFamilies: ReadonlySet<string> = new Set(["native support"]);

/**
 * Give hosted fallback jobs extra time and keep the previous Deno reference
 * on self-hosted native support jobs while silent 2.9.8 exits are investigated.
 */
function nativeSupportEnvironment(
  job: MacosLaneJob,
  runnerOutput: string,
): string {
  if (!hostedFallbackFamilies.has(job.family)) return "";
  const runnerLabels = `needs.mac_ready.outputs.${runnerOutput}`;
  const selfHosted = `contains(${runnerLabels}, 'self-hosted')`;
  return (
    "    env:\n" +
    "      OSEO_PROPERTY_TIME_SCALE: >-\n" +
    `        \${{ ${selfHosted}\n` +
    `        && '1' || '${hostedFallbackTimeScale}' }}\n` +
    "      MISE_DENO_VERSION: >-\n" +
    `        \${{ ${selfHosted}\n` +
    "        && '2.9.7' || '' }}\n"
  );
}

/**
 * Lanes beyond the hosted ones are grouped by machine, two per Mac mini in
 * lane order: lanes one and two on the first, three and four on the
 * second, five and six on the third, seven and eight on the rented fourth.
 * The pair factors in `selfHostedPairSlowdowns` describe two lanes sharing
 * one machine, so
 * they apply within a machine and not across them. Three lanes on one
 * machine is outside that model.
 */
const selfHostedLanesPerMachine = 2;

/** Four Mac minis, two lanes each; the rented pair is unmeasured. */
const maxSelfHostedLanes = selfHostedLaneLabels.length;

/** The Mac mini a self-hosted lane offset belongs to. */
function selfHostedMachine(laneOffset: number): number {
  return Math.floor(laneOffset / selfHostedLanesPerMachine);
}

/** Seconds a job takes on one runner class, before Mac-lane overlap. */
export type MacosJobSeconds = (
  job: MacosLaneJob,
  selfHosted: boolean,
) => number;

/**
 * The generator's cost model: a hosted job takes its hosted median, and a
 * Mac job its measured Mac median or its hosted median converted by the
 * family ratio after the fixed setup share.
 */
export const modeledJobSeconds: MacosJobSeconds = (job, selfHosted) => {
  if (!selfHosted) return job.seconds;
  const ratio = selfHostedFamilySpeedRatios[job.family];
  if (ratio == null || !Number.isFinite(ratio) || ratio <= 0) {
    throw new Error(`Invalid self-hosted speed ratio: ${job.family}`);
  }
  const measured = Object.entries(selfHostedJobSeconds).find(
    ([key]) => key === job.name,
  )?.[1];
  return (
    measured ??
    macosFixedSetupSeconds + (job.seconds - macosFixedSetupSeconds) / ratio
  );
};

/** The derived slowdown of `job` while `partner` runs on the other lane. */
function pairSlowdown(job: MacosLaneJob, partner: MacosLaneJob): number {
  const factor = selfHostedPairSlowdowns[job.family]?.[partner.family];
  if (factor == null || !Number.isFinite(factor) || factor < 1) {
    throw new Error(
      `Invalid Mac pair slowdown: ${job.family} beside ${partner.family}`,
    );
  }
  return factor;
}

/**
 * Derived end times, in seconds after the run starts, of the Mac lanes.
 * Every lane starts after the readiness allowance and runs its jobs back
 * to back. While both lanes of one machine are busy, each job there
 * advances at its one-lane speed divided by its pair slowdown; a lane whose
 * partner finished, or that has none, advances at one-lane speed. Lanes on
 * different machines do not slow each other down, so one lane per machine
 * is a plain sum.
 */
export function selfHostedLaneEnds(
  lanes: readonly (readonly MacosLaneJob[])[],
  seconds: MacosJobSeconds = modeledJobSeconds,
): readonly number[] {
  if (lanes.length > maxSelfHostedLanes) {
    throw new Error(
      `More than ${maxSelfHostedLanes} Mac lanes are not modeled`,
    );
  }
  const ends = lanes.map(() => selfHostedProbeSeconds);
  const next = lanes.map(() => 0);
  const remaining = lanes.map(() => 0);
  function start(lane: number): void {
    const job = lanes[lane]![next[lane]!];
    remaining[lane] = job == null ? 0 : seconds(job, true);
  }
  lanes.forEach((_, lane) => start(lane));
  let now = selfHostedProbeSeconds;
  for (;;) {
    const active = lanes
      .map((_, lane) => lane)
      .filter((lane) => next[lane]! < lanes[lane]!.length);
    if (active.length === 0) return ends;
    const rates = active.map((lane) => {
      // Only the other lane on the same Mac mini competes for its cores.
      const partnerLane = active.find(
        (other) =>
          other !== lane &&
          selfHostedMachine(other) === selfHostedMachine(lane),
      );
      if (partnerLane == null) return 1;
      const job = lanes[lane]![next[lane]!]!;
      const partner = lanes[partnerLane]![next[partnerLane]!]!;
      return 1 / pairSlowdown(job, partner);
    });
    const step = Math.min(
      ...active.map((lane, index) => remaining[lane]! / rates[index]!),
    );
    now += step;
    for (const [index, lane] of active.entries()) {
      remaining[lane] = remaining[lane]! - step * rates[index]!;
      // Tolerate rounding so a job ending in this step cannot linger.
      if (remaining[lane]! <= 1e-6) {
        next[lane] = next[lane]! + 1;
        ends[lane] = now;
        start(lane);
      }
    }
  }
}

/**
 * Derived end time of every lane, hosted lanes first, under one cost
 * function. Hosted lanes run their jobs back to back from the start.
 */
export function macosLaneEnds(
  lanes: readonly (readonly MacosLaneJob[])[],
  seconds: MacosJobSeconds = modeledJobSeconds,
): readonly number[] {
  return [
    ...lanes
      .slice(0, hostedLaneCount)
      .map((lane) => lane.reduce((sum, job) => sum + seconds(job, false), 0)),
    ...selfHostedLaneEnds(lanes.slice(hostedLaneCount), seconds),
  ];
}

/**
 * Place longer jobs on five hosted and optional Mac lanes.
 *
 * With a Mac lane, the own-key case shards are placed first: they must
 * share one Mac lane, the first, so that one readiness decision gives
 * their duration sum one runner class, and placing them by weight would
 * leave that lane no room for them after the longer jobs had filled it.
 * Each job then goes to the candidate lane with the earliest derived end
 * among the lanes the placement changes: the candidate itself and, on a
 * Mac lane, any other Mac lane that the new overlap delays.
 */
export function macosLanes(
  selfHostedCount = 0,
): readonly (readonly MacosLaneJob[])[] {
  if (
    !Number.isInteger(selfHostedCount) ||
    selfHostedCount < 0 ||
    selfHostedCount > maxSelfHostedLanes
  ) {
    throw new Error(
      `Self-hosted Mac lanes must be zero to ${maxSelfHostedLanes}`,
    );
  }
  const lanes: MacosLaneJob[][] = Array.from(
    { length: hostedLaneCount + selfHostedCount },
    () => [],
  );
  const loads: number[] = lanes.map(() => 0);
  const all = macosJobs();
  for (const name of Object.keys(selfHostedJobSeconds)) {
    const job = all.find((candidate) => candidate.name === name);
    if (job == null || !selfHostedEligible(job)) {
      throw new Error(`Stale self-hosted measurement: ${name}`);
    }
  }
  for (const name of measuredHostedJobs) {
    const job = all.find((candidate) => candidate.name === name);
    if (job == null || !selfHostedEligible(job)) {
      throw new Error(`Stale hosted observation: ${name}`);
    }
  }
  // Without a Mac lane every job is hosted, and the descending order below
  // is the LPT partition. With one, a job a Mac lane can take has an
  // alternative that a hosted-only job does not, so the hosted-only jobs
  // are placed first: their lanes are then loaded before an eligible job
  // projects a finish on one, and the projection stops understating what
  // following them costs. Placing them last left three lanes holding one
  // Mac-eligible job each, which U40 measured at 3.2 to 4.2 times its
  // Mac wall, and stacked the hosted-only jobs behind them.
  // Place sanitizer suites before other hosted jobs so each can reserve
  // a lane even when every individual sanitizer shard is short. Next
  // place the jobs that must head a lane for the four-runner Avrea mode.
  const pinned = (job: MacosLaneJob): number =>
    selfHostedCount === 0
      ? 1
      : job.family === "own-key cases"
        ? 0
        : sanitizerSuite(job) != null
          ? 1
          : avreaMacJobs.get(job.id) === "four"
            ? 2
            : selfHostedEligible(job)
              ? 4
              : 3;
  const jobs = all.toSorted(
    (a, b) =>
      pinned(a) - pinned(b) ||
      b.seconds - a.seconds ||
      a.name.localeCompare(b.name, "en"),
  );
  let macEnds = selfHostedLaneEnds(lanes.slice(hostedLaneCount));
  for (const job of jobs) {
    const eligible = selfHostedEligible(job) ? lanes.length : hostedLaneCount;
    if (
      job.family === "own-key cases" &&
      selfHostedCount > 0 &&
      eligible !== lanes.length
    ) {
      throw new Error("Own-key cases must be Mac-lane eligible together");
    }
    let index = 0;
    let finish = Number.POSITIVE_INFINITY;
    let chosenMacEnds = macEnds;
    for (let candidate = 0; candidate < eligible; candidate++) {
      // One measured deadline covers all three own-key case shards.
      if (
        job.family === "own-key cases" &&
        selfHostedCount > 0 &&
        candidate !== hostedLaneCount
      )
        continue;
      // A lane that follows a macOS sanitizer job inherits that job's
      // spread. Over 27 observations each, the property job measured
      // 1,559 to 3,146 seconds and the native job 2,034 to 2,765.
      // Reserving a lane for each raises the derived maximum from 48.78
      // to 49.10 minutes at median cost, and substituting the property
      // job's measured p90 of 2,680 seconds leaves it at 49.10 instead
      // of raising it to 56.17; see PLAN-GATE.md (U41, U42). With no Mac
      // lane the hosted lanes must hold every job and cannot reserve
      // two, so the pure-hosted partition is unchanged.
      if (selfHostedCount > 0 && candidate < hostedLaneCount) {
        const head = lanes[candidate]![0];
        if (
          head != null &&
          avreaMacJobs.get(head.id) === "four" &&
          !selfHostedEligible(job) &&
          job.seconds > head.seconds
        )
          continue;
        const suite = sanitizerSuite(job);
        const reserved = lanes.findIndex((lane) =>
          lane.some((placed) => sanitizerSuite(placed) === suite),
        );
        if (suite != null && reserved !== -1) {
          if (candidate !== reserved) continue;
        } else if (
          lanes[candidate]!.some(
            (placed) => placed.family === "host C sanitizers",
          ) ||
          (suite != null && lanes[candidate]!.length > 0)
        ) {
          continue;
        }
      }
      let projected: number;
      let candidateMacEnds = macEnds;
      if (candidate < hostedLaneCount) {
        // A Mac-eligible job whose hosted entry no run since
        // `b59ac914` has tested costs more when the entry is low than
        // when it is high, and the placement, choosing the smallest
        // projection, may select the entries that understate. Charging
        // `hostedUnmeasuredAllowance` here and not in `macosLaneEnds`
        // prices that in the decision while leaving every reported cost
        // unadjusted; see PLAN-GATE.md (U43).
        const unmeasured =
          selfHostedEligible(job) && !measuredHostedJobs.includes(job.name);
        projected =
          loads[candidate]! +
          modeledJobSeconds(job, false) *
            (unmeasured ? hostedUnmeasuredAllowance : 1);
      } else {
        const mac = lanes
          .slice(hostedLaneCount)
          .map((lane, offset) =>
            offset === candidate - hostedLaneCount ? lane.concat([job]) : lane,
          );
        candidateMacEnds = selfHostedLaneEnds(mac);
        projected = Math.max(
          ...candidateMacEnds.filter(
            (end, offset) =>
              offset === candidate - hostedLaneCount || end > macEnds[offset]!,
          ),
        );
      }
      if (projected < finish) {
        finish = projected;
        index = candidate;
        chosenMacEnds = candidateMacEnds;
      }
    }
    if (!Number.isFinite(finish)) {
      throw new Error(`No eligible macOS lane for ${job.name}`);
    }
    lanes[index]!.push(job);
    if (index < hostedLaneCount) loads[index] = finish;
    else macEnds = chosenMacEnds;
  }
  // With no Mac lane the five hosted lanes hold every job and the
  // descending order above is the LPT partition the fallback documents, so
  // the refinement applies only where a Mac lane exists to move work to.
  if (selfHostedCount === 0) return lanes;
  return refineLanes(lanes, selfHostedCount);
}

/** Bind existing matrix expressions without creating a matrix check name. */
function bindMatrix(
  source: string,
  matrix: Readonly<Record<string, StructuredDataValue>>,
): string {
  function scalar(path: string): string | number {
    let value: StructuredDataValue | undefined = matrix;
    for (const key of path.split(".")) {
      value = parsedMapping(value, `Matrix path ${path}`)[key];
    }
    if (!isString(value) && !isNumber(value)) {
      throw new Error(`Matrix expression is not scalar: ${path}`);
    }
    return value;
  }
  const conditionalStep = new RegExp(
    "^      - if: matrix\\.([\\w.]+) == ('[^']*'|\\d+)\\n" +
      "[\\s\\S]*?(?=^      - |$(?![\\s\\S]))",
    "gm",
  );
  return source
    .replace(conditionalStep, (step: string, path: string, literal: string) => {
      const expected = literal.startsWith("'")
        ? literal.slice(1, -1)
        : Number(literal);
      return scalar(path) === expected
        ? step.replace(/^      - if:[^\n]*\n        /, "      - ")
        : "";
    })
    .replace(/\$\{\{ matrix\.([\w.]+) }}/g, (_, path: string) =>
      String(scalar(path)),
    )
    .replace(/\bmatrix\.([\w.]+)/g, (_, path: string) => {
      const value = scalar(path);
      return isString(value)
        ? `'${value.replaceAll("'", "''")}'`
        : String(value);
    });
}

const rehearsalJobs = new Set([
  "release_identity",
  "release_packages",
  "release_cli_linux",
  "release_cli_macos",
  "release_docs",
]);

const publicationJobs = new Set([
  "release_publish_npm",
  "release_publish_jsr",
  "release_github",
  "release_docs_stable",
  "release_docs_canary",
]);

function fullRunOnly(block: string): string {
  const lines = [
    "    if: >-",
    "      !(github.event_name == 'push' &&",
    "        github.repository == 'dahlia/oseo' &&",
    "        github.ref == 'refs/heads/release-rehearsal')",
  ].join("\n");
  const original = /^    if: \$\{\{ (.+) \}\}\n/m;
  if (original.test(block)) {
    return block.replace(
      original,
      (_, condition: string) => `${lines} && ${condition}\n`,
    );
  }
  if (/^    if:/m.test(block)) {
    throw new Error("Unsupported full-run job condition");
  }
  return block.replace(/^    runs-on:/m, `${lines}\n    runs-on:`);
}

/** Generate explicit lane jobs, retaining the template's step text. */
export function generateMacosWorkflow(
  template: string,
  selfHostedCount = 0,
): string {
  const blocks = new Map<string, string>();
  for (const match of template.matchAll(
    /^  (\w+):\n[\s\S]*?(?=^  \w+:|$(?![\s\S]))/gm,
  )) {
    blocks.set(match[1]!, match[0]);
  }
  const workflow = parsedMapping(parse(template), "Workflow template");
  const jobs = parsedMapping(workflow.jobs, "Workflow jobs");
  // The block pattern also matches the trigger keys under `on`, which are
  // not jobs and take no prerequisites.
  const jobIds = new Set(Object.keys(jobs));
  let output = template;
  // Preserve Linux/Windows matrix jobs verbatim apart from macOS entries.
  for (const [id, block] of blocks) {
    let linux = block;
    if (
      id === "test_sanitizer_macos" ||
      id === "test_node_shard" ||
      id === "test_array_constructor_macos" ||
      id === "test_regexp_exhaustive_macos"
    )
      linux = "";
    else {
      linux = linux.replace(/^          - macos-latest\n/m, "");
      linux = linux.replace(
        /^          - os: macos-(?:15|latest)\n(?:            [^\n]*\n)+/gm,
        "",
      );
      if (selfHostedCount > 0 && jobIds.has(id) && !rehearsalJobs.has(id)) {
        linux = withReadinessNeed(linux);
      }
    }
    output = output.replace(block, linux);
  }
  const native = parsedMapping(jobs.native, "Native aggregate");
  const nativeIds = native.needs;
  if (!Array.isArray(nativeIds) || !nativeIds.every(isString)) {
    throw new Error("Native aggregate needs must be job IDs");
  }
  // The macOS-only template jobs exist only as their generated lane jobs.
  // Of the sanitizer jobs, the aggregate requires the native shards, which
  // together cover the whole native suite, and the dedicated property files'
  // job, as on Linux; the shared property suite keeps its own standing.
  const required = [
    ...nativeIds.filter(
      (id) =>
        id !== "test_node_shard" &&
        id !== "test_array_constructor_macos" &&
        id !== "test_regexp_exhaustive_macos" &&
        id !== "test_sanitizer_macos",
    ),
    ...macosJobs()
      .filter(
        (job) =>
          nativeIds.includes(job.sourceId) &&
          (job.sourceId !== "test_sanitizer_macos" ||
            job.matrix.part !== "property"),
      )
      .map((job) => job.id),
  ];
  const aggregateSteps = [
    "    steps:",
    "      - name: Require every listed job",
    "        env:",
    "          RESULTS: ${{ toJSON(needs.*.result) }}",
    "        run: |",
    "          node -e '",
    "            const results = JSON.parse(process.env.RESULTS);",
    "            const success = results.length > 0 &&",
    '              results.every(result => result === "success");',
    "            process.exit(success ? 0 : 1);",
    "          '",
    "      - uses: actions/checkout@v7",
    "        with:",
    "          persist-credentials: false",
    "      - uses: ./.github/actions/setup-mise",
    "        with:",
    "          install: true",
    "      - uses: actions/download-artifact@v7",
    "        with:",
    "          pattern: own-key-duration-*",
    "          path: ${{ runner.temp }}/property-case-durations",
    "      - run: >-",
    "          mise run check:property-case-durations",
    '          "${{ runner.temp }}/property-case-durations"',
    "",
  ].join("\n");
  const aggregate = blocks
    .get("native")!
    .replace(
      /^    needs:\n(?:      - [^\n]*\n)+/m,
      "    needs:\n" + required.map((id) => `      - ${id}\n`).join(""),
    )
    .replace(/^    steps:\n[\s\S]*/m, aggregateSteps);
  output = output.replace(blocks.get("native")!, aggregate);
  const generated: string[] = [];
  if (selfHostedCount > 0) {
    generated.push(fullRunOnly(selfHostedAvailabilityJob(selfHostedCount)));
  }
  for (const [laneIndex, lane] of macosLanes(selfHostedCount).entries()) {
    generated.push(`  # macOS lane ${laneIndex + 1}, longest jobs first.`);
    for (const [index, job] of lane.entries()) {
      let block = blocks.get(job.sourceId)!;
      // GitHub appends matrix values to names without matrix expressions.
      // Bind values directly so required check names remain unchanged.
      block = block.replace(/^  \w+:/, `  ${job.id}:`);
      block = block.replace(/^    name: >-\n(?:      [^\n]*\n)+/m, "");
      block = block.replace(/^    name: [^\n]*\n/m, "");
      const selfHosted = laneIndex >= hostedLaneCount;
      const predecessor = lane[index - 1];
      const pilotRunsOn = selfHosted
        ? undefined
        : avreaRunsOn(job, selfHostedCount > 0 && predecessor == null);
      const runnerOutput = `r${laneIndex - hostedLaneCount + 1}`;
      const runner = selfHosted
        ? `\${{ fromJSON(needs.mac_ready.outputs.${runnerOutput}` +
          ` || '"macos-15"') }}`
        : job.os;
      block = block.replace(
        /^    runs-on: [^\n]*\n/m,
        `    name: ${job.name}\n    runs-on: ${runner}\n`,
      );
      block = block.replace(
        /^    strategy:\n[\s\S]*?(?=^    (?:env|steps):)/m,
        "",
      );
      block = bindMatrix(block, job.matrix);
      block = block.replace(
        /^    steps:\n/m,
        "    steps:\n" +
          "      - name: Record macOS host version\n" +
          "        run: sw_vers -productVersion\n" +
          (pilotRunsOn == null ? "" : avreaImageCheck),
      );
      block = block.replace(
        /^    runs-on: [^\n]*\n/m,
        (line) =>
          `${pilotRunsOn ?? line}    if: \${{ !cancelled() }}\n` +
          (selfHosted
            ? "    needs:\n      - mac_ready\n" +
              nativeSupportEnvironment(job, runnerOutput)
            : predecessor == null
              ? selfHostedCount > 0
                ? "    needs: mac_ready\n"
                : ""
              : `    needs: ${predecessor.id}\n`),
      );
      generated.push(fullRunOnly(block).trimEnd(), "");
    }
  }
  const gate = blocks.get("release_gate");
  if (gate != null) {
    const requiredJobs = Object.keys(jobs).filter(
      (id) =>
        ![
          "release_gate",
          "test_sanitizer_macos",
          "test_node_shard",
          "test_array_constructor_macos",
          "test_regexp_exhaustive_macos",
        ].includes(id) && !publicationJobs.has(id),
    );
    requiredJobs.push(...macosJobs().map(({ id }) => id));
    if (selfHostedCount > 0) requiredJobs.push("mac_ready");
    output = output.replace(
      /(^  release_gate:\n[\s\S]*?^    needs:\n)(?:      - [^\n]*\n)+/m,
      "$1" + requiredJobs.map((id) => `      - ${id}\n`).join(""),
    );
  }
  output = output.replace(
    /^  (\w+):\n[\s\S]*?(?=^  \w+:|$(?![\s\S]))/gm,
    (block, id: string) =>
      jobIds.has(id) && !rehearsalJobs.has(id) && !publicationJobs.has(id)
        ? fullRunOnly(block)
        : block,
  );
  return (
    "# Generated by tools/generate-macos-lanes.ts; edit its template.\n" +
    output.trimEnd() +
    "\n\n" +
    generated.join("\n")
  );
}

/**
 * The readiness job emits one runner decision per configured Mac lane: the
 * lane's runner labels when the lane is usable, hosted `macos-15` otherwise.
 * The probe reads runner state with the administration token and the
 * repository's queued and running jobs with the workflow token, which
 * needs `actions: read`, to tell a wedged runner from a busy one.
 */
function selfHostedAvailabilityJob(count: number): string {
  const outputs = Array.from({ length: count }, (_, index) => {
    const key = `r${index + 1}`;
    return `      ${key}: \${{ steps.probe.outputs.${key} }}`;
  }).join("\n");
  return [
    "  mac_ready:",
    "    name: macOS self-hosted availability",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 5",
    "    permissions:",
    "      contents: read",
    "      actions: read",
    "    outputs:",
    outputs,
    "      avrea_overflow: ${{ steps.probe.outputs.avrea_overflow }}",
    "    steps:",
    "      - uses: actions/checkout@v7",
    "        with:",
    "          persist-credentials: false",
    "      - uses: ./.github/actions/setup-mise",
    "        with:",
    "          install: true",
    "          install_args: node",
    "      - id: probe",
    "        if: >-",
    "          ${{ github.event_name == 'push' &&",
    "              github.repository == 'dahlia/oseo' }}",
    "        env:",
    `          OSEO_SELFHOSTED_LANES: ${count}`,
    "          OSEO_AVREA_MAC_MODE: ${{ vars.OSEO_AVREA_MAC_MODE }}",
    "          OSEO_SELFHOSTED_ENABLED: >-",
    "            ${{ vars.OSEO_SELFHOSTED_MAC_ENABLED }}",
    "          OSEO_EVENT: ${{ github.event_name }}",
    "          OSEO_REPOSITORY: ${{ github.repository }}",
    "          OSEO_RUNNER_STATUS_TOKEN: >-",
    "            ${{ secrets.OSEO_RUNNER_STATUS_TOKEN }}",
    "          OSEO_WORKFLOW_TOKEN: ${{ github.token }}",
    "        run: node tools/selfhosted-mac/availability.ts",
    "",
  ].join("\n");
}

if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const laneFlag = process.argv.indexOf("--self-hosted-lanes");
  const count =
    laneFlag < 0
      ? configuredSelfHostedLanes
      : Number(process.argv[laneFlag + 1]);
  const expected = generateMacosWorkflow(
    await readFile(templatePath, "utf8"),
    count,
  );
  // Parse as well as compare, so malformed template changes fail locally.
  parse(expected);
  if (process.argv.includes("--check")) {
    if ((await readFile(workflowPath, "utf8")) !== expected) {
      throw new Error(
        `Workflow differs from generated ${count}-Mac-lane output; ` +
          "update tools/macos-lane-config.ts or regenerate the workflow",
      );
    }
  } else if (laneFlag >= 0) {
    process.stdout.write(expected);
  } else {
    await writeFile(workflowPath, expected);
  }
}
