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
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { isNumber, isObject, isString } from "../tools/value-kinds.ts";
import type {
  StructuredDataRecord,
  StructuredDataValue,
} from "../tools/structured-data.ts";
import { parsedMapping } from "../tools/structured-data.ts";
import { parse } from "yaml";
import type { MacosLaneJob } from "../tools/generate-macos-lanes.ts";
import {
  generateMacosWorkflow,
  macosJobs,
  macosLaneEnds,
  macosLanes,
  selfHostedLaneEnds,
} from "../tools/generate-macos-lanes.ts";
import { macosLaneReport, parseAttempt } from "../tools/macos-lane-report.ts";
import { sanitizerRuntimeCommands } from "../tools/sanitizer-runtime-shard.ts";
import { ownKeyCaseContract } from "../tools/check-property-case-durations.ts";
import type {
  ApiFetch,
  LaneObservation,
} from "../tools/selfhosted-mac/availability.ts";
import {
  defaultRecheckDelayMilliseconds,
  runnerRouting,
  wedged,
} from "../tools/selfhosted-mac/availability.ts";
import {
  configuredSelfHostedLanes,
  selfHostedLaneLabels,
} from "../tools/macos-lane-config.ts";
import {
  hostedFallbackTimeScale,
  hostedUnmeasuredAllowance,
  macosFixedSetupSeconds,
  macosJobCosts,
  measuredHostedJobs,
  selfHostedFamilySpeedRatios,
  selfHostedJobSeconds,
  selfHostedPairSlowdowns,
  selfHostedProbeSeconds,
} from "../tools/macos-job-costs.ts";
import {
  dedicatedSanitizerPropertyFiles,
  selectNativeTestShard,
} from "../tools/native-shard.ts";

/**
 * Whether a Mac lane can run `job`, stated here rather than imported so
 * that the placement assertions below do not restate the generator.
 */
function macLaneEligible(job: MacosLaneJob): boolean {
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

interface Job {
  readonly name?: string;
  readonly "runs-on": string;
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly strategy?: {
    readonly "fail-fast": boolean;
    readonly matrix: Readonly<Record<string, readonly StructuredDataValue[]>>;
  };
  readonly steps: readonly Record<string, StructuredDataValue>[];
  readonly [key: string]: StructuredDataValue | undefined;
}
interface Workflow {
  readonly jobs: Readonly<Record<string, Job>>;
}
interface NameBaseline {
  readonly sourceRun: number;
  readonly checkNamesObserved: readonly string[];
}

const template = readFileSync("tools/main-workflow.template.yaml", "utf8");
const generated = generateMacosWorkflow(template);
// SAFETY: The checked-in workflow schema is validated by jactionlint.
const before = parse(template) as Workflow;
// SAFETY: Generation retains the checked-in workflow schema.
const after = parse(generated) as Workflow;
// SAFETY: This checked-in fixture is the named GitHub run's string name list.
const nameBaseline = JSON.parse(
  readFileSync("docs/evidence/u16/baseline-check-names.json", "utf8"),
) as NameBaseline;

function entries(
  job: Job,
): readonly Readonly<Record<string, StructuredDataValue>>[] {
  const matrix = job.strategy?.matrix;
  if (matrix == null) return [{}];
  if (matrix.include != null) {
    // SAFETY: include entries in this workflow are named matrix records.
    return matrix.include as readonly Readonly<
      Record<string, StructuredDataValue>
    >[];
  }
  let rows: Readonly<Record<string, StructuredDataValue>>[] = [{}];
  for (const [key, values] of Object.entries(matrix)) {
    rows = rows.flatMap((row) =>
      values.map((value) => Object.assign({}, row, { [key]: value })),
    );
  }
  return rows;
}

function expand(
  text: string,
  row: Readonly<Record<string, StructuredDataValue>>,
): string {
  return text.replace(/\$\{\{ matrix\.([\w.]+) }}/g, (_, path: string) => {
    let value: unknown = row;
    for (const key of path.split(".")) {
      // SAFETY: Matrix paths reference objects in this fixed workflow.
      value = (value as Readonly<Record<string, StructuredDataValue>>)[key];
    }
    return String(value);
  });
}

function names(workflow: Workflow): readonly string[] {
  return Object.entries(workflow.jobs)
    .flatMap(([id, job]) =>
      entries(job).map((row) =>
        job.name == null
          ? job.strategy == null
            ? id
            : `${id} (${Object.values(row).join(", ")})`
          : job.strategy != null && !job.name.includes("matrix.")
            ? `${job.name} (${Object.values(row).join(", ")})`
            : expand(job.name, row),
      ),
    )
    .toSorted();
}

function numberFrom(text: string, pattern: RegExp): number {
  const matches = [...text.matchAll(pattern)];
  assert.equal(matches.length, 1);
  return Number(matches[0]![1]!.replaceAll("_", ""));
}

// This evaluator compares observable step inputs independently of the
// generator's textual binding. Its domain is this template's expressions.
function evaluate(
  expression: string,
  row: Readonly<Record<string, StructuredDataValue>>,
): string | number | boolean | undefined {
  const text = expression.trim();
  const equality = /^(.+?)\s*==\s*(.+)$/.exec(text);
  if (equality != null) {
    const left = evaluate(equality[1]!, row);
    const right = evaluate(equality[2]!, row);
    return left == null || right == null ? undefined : left === right;
  }
  const format = /^format\(\s*'([^']+)',([\s\S]+)\)$/.exec(text);
  if (format != null) {
    const args = format[2]!.split(",").map((arg) => evaluate(arg, row));
    assert.ok(args.every((arg) => arg != null));
    return format[1]!.replace(/\{(\d+)}/g, (_, index: string) =>
      String(args[Number(index)]),
    );
  }
  const path = /^matrix\.([\w.]+)$/.exec(text);
  if (path != null) {
    let value: StructuredDataValue | undefined = row;
    for (const key of path[1]!.split(".")) {
      value = parsedMapping(value, "Test matrix")[key];
    }
    assert.ok(isString(value) || isNumber(value));
    return value;
  }
  const quoted = /^'(.*)'$/.exec(text);
  if (quoted != null) return quoted[1]!.replaceAll("''", "'");
  if (/^\d+$/.test(text)) return Number(text);
  return undefined;
}

function normalize(
  value: StructuredDataValue | undefined,
  row: Readonly<Record<string, StructuredDataValue>>,
): StructuredDataValue | undefined {
  if (isString(value)) {
    const wrapped = /^\$\{\{([\s\S]*?)}}$/.exec(value);
    if (wrapped != null) {
      const result = evaluate(wrapped[1]!, row);
      if (result != null) return result;
    }
    const evaluated = evaluate(value, row);
    if (evaluated != null) return evaluated;
    return value.replace(
      /\$\{\{([\s\S]*?)}}/g,
      (whole: string, expression: string) =>
        String(evaluate(expression, row) ?? whole),
    );
  }
  if (Array.isArray(value)) {
    return value.map((entry) => normalize(entry, row) ?? null);
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, normalize(entry, row)]),
    );
  }
  return value;
}

function executedSteps(
  job: Job,
  row: Readonly<Record<string, StructuredDataValue>>,
): readonly StructuredDataRecord[] {
  const steps: StructuredDataRecord[] = [];
  for (const step of job.steps) {
    // A skipped step's other expressions may name keys its row lacks.
    if (normalize(step.if, row) === false) continue;
    const normalized = parsedMapping(normalize(step, row), "Test step");
    const { if: condition, ...unconditional } = normalized;
    if (condition === false) continue;
    steps.push(condition === true ? unconditional : normalized);
  }
  return steps;
}

const fullRunGuard =
  "!(github.event_name == 'push' &&\n" +
  "  github.repository == 'dahlia/oseo' &&\n" +
  "  github.ref == 'refs/heads/release-rehearsal')";

const candidatePush = {
  repository: "dahlia/oseo",
  ref_type: "branch",
  ref: "refs/heads/preview-avrea-macos-pilot",
  event_name: "push",
};

function selectHostedRunner(
  job: Job,
  mode?: string,
  github = candidatePush,
  overflow?: string,
): string {
  const label = job["runs-on"];
  if (!label.includes("vars.OSEO_AVREA_MAC_MODE")) return label;
  const selector = /^\$\{\{ ([\s\S]+) }}$/.exec(label);
  assert.ok(selector);
  const selected: unknown = runInNewContext(selector[1]!, {
    github,
    // GitHub compares these strings without regard to case.
    vars: { OSEO_AVREA_MAC_MODE: mode?.toLowerCase() },
    needs: { mac_ready: { outputs: { avrea_overflow: overflow } } },
  });
  assert.ok(isString(selected));
  return selected;
}

test("rehearsal runs only hosted read-only artifact jobs", () => {
  const artifactJobs = new Set([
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
  for (const lanes of [0, configuredSelfHostedLanes]) {
    const generatedJobs = parsedMapping(
      parse(generateMacosWorkflow(template, lanes)),
      "Workflow",
    ).jobs;
    const jobs = parsedMapping(generatedJobs, "Workflow jobs");
    for (const [id, value] of Object.entries(jobs)) {
      const job = parsedMapping(value, id);
      if (artifactJobs.has(id)) {
        assert.equal(job.if, undefined, id);
        assert.deepEqual(job.permissions, { contents: "read" }, id);
        assert.equal(job.environment, undefined, id);
        assert.ok(job.needs == null || job.needs === "release_identity", id);
        assert.match(String(job["runs-on"]), /^(ubuntu|macos)-/u, id);
      } else if (publicationJobs.has(id)) {
        const original = before.jobs[id]!;
        assert.deepEqual(job, original, id);
        assert.match(String(job.if), /OSEO_ENABLE_PUBLICATION == 'true'/u);
      } else {
        assert.ok(String(job.if).startsWith(fullRunGuard), id);
      }
    }
    const gate = parsedMapping(jobs.release_gate, "Release gate");
    assert.equal(gate.if, `${fullRunGuard} && !cancelled()`);
    assert.deepEqual(
      Array.isArray(gate.needs) ? gate.needs.map(String).toSorted() : [],
      Object.keys(jobs)
        .filter((id) => id !== "release_gate" && !publicationJobs.has(id))
        .toSorted(),
    );
  }
});

test("every check name and concurrency policy is preserved", () => {
  assert.deepEqual(names(after), names(before));
  assert.equal(nameBaseline.sourceRun, 36516215200);
  const existingNames = names(after).filter(
    (name) =>
      !name.startsWith("own-key cases (") && !name.startsWith("release_"),
  );
  assert.deepEqual(
    existingNames,
    [
      // The Linux extended property total rose from five to seven so that
      // no shard sits near the job timeout; see PLAN-GATE.md (U31). The
      // observed baseline keeps the five names that run recorded.
      ...nameBaseline.checkNamesObserved.filter(
        (name: string) =>
          !name.startsWith("native support (linux-x86_64-gnu,") &&
          !name.startsWith("test262 (linux-x86_64-gnu,") &&
          name !== "test (macos-latest, node)" &&
          name !== "test (ubuntu-latest, node)" &&
          name !== "host C sanitizers (Linux)" &&
          name !== "host C sanitizers (macOS, native)",
      ),
      // The macOS native sanitizer suite runs as two round-robin file
      // shards; see docs/evidence/macos-sanitizer-split/README.md.
      ...Array.from(
        { length: 2 },
        (_, index) => `host C sanitizers (macOS, native, ${index + 1}/2)`,
      ),
      ...["Linux", "macOS"].flatMap((host) =>
        [1, 2].map(
          (shard) => `host C sanitizers (${host}, runtime, ${shard}/2)`,
        ),
      ),
      ...["linux-x86_64-gnu", "macos-aarch64"].flatMap((target) =>
        Array.from(
          { length: 3 },
          (_, index) => `native optimized (${target}, ${index + 1}/3)`,
        ),
      ),
      // The dedicated sanitizer property files run in their own job on
      // each host; see docs/evidence/regexp-literal-exhaustive/README.md.
      "host C sanitizers (Linux, property, regexp literals)",
      "host C sanitizers (macOS, property, regexp literals)",
      // The Linux native sanitizer fixtures are partitioned by the
      // round-robin shard flag; see PLAN-GATE.md (U36).
      ...Array.from(
        { length: 3 },
        (_, index) => `host C sanitizers (Linux, ${index + 1}/3)`,
      ),
      // The ordinary Node.js suite is partitioned by measured file
      // weights, after excluding the dedicated Array file on macOS and the
      // dedicated exhaustive RegExp literal file on both hosts. See
      // PLAN-GATE.md (U32, U46), docs/evidence/node-shards/README.md, and
      // docs/evidence/regexp-exhaustive-node/README.md.
      "Array constructor (macos-latest, node)",
      "RegExp literals exhaustive (macos-latest, node)",
      "RegExp literals exhaustive (ubuntu-latest, node)",
      ...Array.from(
        { length: 7 },
        (_, index) => `test (macos-latest, node, ${index + 1}/7)`,
      ),
      ...Array.from(
        { length: 5 },
        (_, index) => `test (ubuntu-latest, node, ${index + 1}/5)`,
      ),
      // The Linux test262 total fell from twelve to eight so that the
      // run's Ubuntu jobs fit the slots it receives; see PLAN-GATE.md
      // (U48). macOS keeps twelve, which U6 chose for timeout margin.
      ...Array.from(
        { length: 8 },
        (_, index) => `test262 (linux-x86_64-gnu, ${index + 1}/8)`,
      ),
      ...Array.from(
        { length: 7 },
        (_, index) => `native support (linux-x86_64-gnu, ${index + 1}/7)`,
      ),
      "Array constructor (linux-x86_64-gnu)",
      ...Array.from(
        { length: 3 },
        (_, index) => `host C sanitizers (Linux, property, ${index + 1}/3)`,
      ),
      // The Reflect namespace property file now runs in dedicated
      // case-shard jobs on both native hosts, outside the file shards;
      // see PLAN-GATE.md (U38).
      ...["linux-x86_64-gnu", "macos-aarch64"].flatMap((target) =>
        Array.from(
          { length: 3 },
          (_, index) => `reflect cases (${target}, ${index + 1}/3)`,
        ),
      ),
      // The exhaustive RegExp literal file does too; see
      // docs/evidence/regexp-literal-exhaustive/README.md.
      ...["linux-x86_64-gnu", "macos-aarch64"].flatMap((target) =>
        Array.from(
          { length: 5 },
          (_, index) => `regexp exhaustive cases (${target}, ${index + 1}/5)`,
        ),
      ),
    ].toSorted(),
  );
  assert.equal(
    names(after).filter((name) => !name.startsWith("release_")).length,
    110,
  );
  const { jobs: _beforeJobs, ...beforeHeader } = before;
  const { jobs: _afterJobs, ...afterHeader } = after;
  assert.deepEqual(afterHeader, beforeHeader);
});

test("case duration contract matches the suite and extended task", () => {
  const source = readFileSync(
    "tests/property/m5-object-own-keys.property.test.ts",
    "utf8",
  );
  const mise = readFileSync("mise.toml", "utf8");
  const header = '[tasks."test:property:extended:native:shard".env]';
  const section = mise.split(header)[1]?.split("\n[")[0];
  assert.ok(section);
  const ordinaryRuns = numberFrom(source, /\bnumRuns:\s*([\d_]+)/gu);
  const ordinaryLimit = numberFrom(
    source,
    /\btimeLimitMilliseconds:\s*([\d_]+)/gu,
  );
  const scale = numberFrom(section, /\bOSEO_PROPERTY_RUN_SCALE = "(\d+)"/gu);
  const seed = numberFrom(section, /\bOSEO_PROPERTY_SEED = "(\d+)"/gu);
  const profile = /\bprofile:\s*"([^"]+)"/u.exec(source)?.[1];
  assert.equal(ordinaryRuns * scale, ownKeyCaseContract.numRuns);
  assert.equal(ordinaryLimit * scale, ownKeyCaseContract.limitMilliseconds);
  assert.equal(seed, ownKeyCaseContract.seed);
  assert.equal(profile, ownKeyCaseContract.profile);
});

test("literal names acquire a suffix when a matrix remains", () => {
  const workflow: Workflow = {
    jobs: {
      sample: {
        name: "host C sanitizers (macOS, native)",
        "runs-on": "macos-15",
        strategy: {
          "fail-fast": false,
          matrix: { include: [{ suite: "native" }] },
        },
        steps: [],
      },
    },
  };
  assert.deepEqual(names(workflow), [
    "host C sanitizers (macOS, native) (native)",
  ]);
});

test("every existing macOS job occurs once in five LPT chains", () => {
  const lanes = macosLanes();
  assert.equal(lanes.length, 5);
  const jobs = lanes.flat();
  assert.equal(jobs.length, 57);
  assert.equal(new Set(jobs.map((job) => job.id)).size, 57);
  assert.deepEqual(
    jobs.map((job) => job.name).toSorted(),
    macosJobs()
      .map((job) => job.name)
      .toSorted(),
  );
  const macIds = Object.entries(after.jobs)
    .filter(
      ([id, job]) =>
        id !== "release_cli_macos" &&
        selectHostedRunner(job).startsWith("macos-"),
    )
    .map(([id]) => id)
    .toSorted();
  assert.deepEqual(macIds, jobs.map((job) => job.id).toSorted());
  for (const lane of lanes) {
    for (const [index, planned] of lane.entries()) {
      const actual = after.jobs[planned.id]!;
      assert.equal(actual.if, `${fullRunGuard} && !cancelled()`);
      assert.equal(actual.needs, lane[index - 1]?.id);
      assert.equal(actual.name, planned.name);
      assert.equal(selectHostedRunner(actual), planned.os);
      assert.equal(
        actual.strategy,
        undefined,
        "macOS jobs must not acquire automatic matrix name suffixes",
      );
      if (index > 0) assert.ok(lane[index - 1]!.seconds >= planned.seconds);
    }
  }
  // Hosted medians of several vintages; U40 refreshed ten entries from
  // twenty-two attempts, then four more from the first run of its
  // placement, U41 refreshed every macos-aarch64 entry observed hosted
  // since b59ac914, U42 refreshed the three its own runs added, U43
  // three after that and three more from its own run, U44 the three its
  // merged main run observed, and U49 the seven whose observed hosted
  // median had moved by at least five percent. See PLAN-GATE.md
  // (U33, U40, U41, U42, U43, U44, U49). The Array ordinary job adds
  // an unmeasured 240-second allowance; see docs/evidence/array-macos.
  // The macOS native sanitizer shards replaced a stale native entry; see
  // docs/evidence/macos-sanitizer-split/README.md. The dedicated sanitizer
  // property job adds a planning allowance; see
  // docs/evidence/regexp-literal-exhaustive/README.md. The weighted
  // Node shards replaced stale positional entries with modeled walls;
  // see docs/evidence/node-shards/README.md. The five exhaustive RegExp
  // literal case shards raised this from 14184 with derived hosted
  // entries; see docs/evidence/regexp-literal-exhaustive/README.md. The
  // dedicated ordinary exhaustive RegExp literal job raised it from 15794
  // with a 2460-second allowance; see
  // docs/evidence/regexp-exhaustive-node/README.md. The seven-shard Node
  // placement with refreshed lane costs modeled at 19160 before the
  // runtime sanitizer split and at 19682 before the residual evidence
  // split accounted for its longer observations.
  assert.equal(
    Math.max(
      ...lanes.map((lane) => lane.reduce((sum, job) => sum + job.seconds, 0)),
    ),
    20010,
  );
});

test("generated macOS jobs preserve their template contract", () => {
  for (const planned of macosJobs()) {
    const original = before.jobs[planned.sourceId]!;
    const actual = after.jobs[planned.id]!;
    const {
      name: _name,
      strategy: _strategy,
      steps: _steps,
      "runs-on": _os,
      ...originalContract
    } = original;
    const {
      name: _newName,
      strategy: _newStrategy,
      steps: _newSteps,
      "runs-on": _newOs,
      if: _if,
      needs: _needs,
      ...actualContract
    } = actual;
    assert.deepEqual(
      normalize(actualContract, {}),
      normalize(originalContract, planned.matrix),
      planned.name,
    );
    assert.deepEqual(actual.steps[0], {
      name: "Record macOS host version",
      run: "sw_vers -productVersion",
    });
    const templateSteps = actual.steps
      .slice(1)
      .filter((step) => step.name !== "Verify Avrea macOS image");
    assert.deepEqual(
      executedSteps({ ...actual, steps: templateSteps }, {}),
      executedSteps(original, planned.matrix),
      planned.name,
    );
    assert.ok(!JSON.stringify(actual).includes("matrix."));
    assert.ok(
      entries(original).some(
        (row) => JSON.stringify(row) === JSON.stringify(planned.matrix),
      ),
    );
  }
  for (const id of [
    "check",
    "test",
    "test_native",
    "test_native_optimized",
    "test_sanitizer",
    "test_sanitizer_property",
    "test_test262",
    "test_native_support",
    "test_property_case",
    "test_array_constructor",
  ]) {
    const original = before.jobs[id]!;
    const actual = after.jobs[id]!;
    const { strategy: _strategy, ...originalContract } = original;
    const { strategy: _newStrategy, if: condition, ...actualContract } = actual;
    assert.equal(condition, fullRunGuard, id);
    assert.deepEqual(actualContract, originalContract, id);
    assert.deepEqual(
      entries(actual),
      entries(original).filter(
        (row) => !expand(original["runs-on"], row).startsWith("macos-"),
      ),
    );
  }
});

test("macOS native sanitizer timeout covers the slow run", () => {
  // Run 41191483370 cancelled the unsplit native suite at 75.5 minutes on
  // commit 216503f8 and passed its rerun at 58.9, so each native shard
  // keeps 90 minutes. The property jobs, including the dedicated RegExp
  // literal job, keep 75. Cases, seeds, and budgets are unchanged. See
  // docs/sanitizer-activity.md.
  const timeouts = new Map(
    macosJobs()
      .filter((job) => job.sourceId === "test_sanitizer_macos")
      .map((job) => [job.id, job.matrix.timeout]),
  );
  assert.deepEqual(Object.fromEntries(timeouts), {
    test_sanitizer_macos_macos_native_1: 90,
    test_sanitizer_macos_macos_native_2: 90,
    test_sanitizer_macos_macos_runtime_1: 90,
    test_sanitizer_macos_macos_runtime_2: 90,
    test_sanitizer_macos_macos_property: 75,
    test_sanitizer_macos_macos_property_regexp_literals: 75,
  });
  for (const [id, timeout] of timeouts) {
    assert.equal(after.jobs[id]!["timeout-minutes"], timeout);
  }
});

test("Array Linux job preserves the full extended invocation", () => {
  const { if: condition, ...job } = after.jobs.test_array_constructor!;
  assert.equal(condition, fullRunGuard);
  assert.deepEqual(job, before.jobs.test_array_constructor);
  assert.equal(job["timeout-minutes"], 45);
  assert.equal(job.env, undefined);
  assert.equal(job.strategy, undefined);
  assert.deepEqual(job.steps.slice(0, 3), [
    { uses: "actions/checkout@v7", with: { "persist-credentials": false } },
    { uses: "./.github/actions/setup-mise", with: { install: true } },
    { uses: "./.github/actions/runtime-archive-cache" },
  ]);
  assert.deepEqual(job.steps[3], {
    run:
      "mise run test:property:extended:native:shard " +
      "tests/property/m5-array-constructor.property.test.ts",
    env: { TMPDIR: "${{ runner.temp }}" },
  });
  assert.deepEqual(job.steps[4], {
    if: "failure() || cancelled()",
    uses: "actions/upload-artifact@v7",
    with: {
      name: "array-constructor-linux-diagnostics",
      path: "${{ runner.temp }}/oseo-native-*",
      "if-no-files-found": "warn",
    },
  });
  // SAFETY: Generation retains the checked-in workflow schema.
  const configured = parse(
    generateMacosWorkflow(template, configuredSelfHostedLanes),
  ) as Workflow;
  assert.deepEqual(configured.jobs.test_array_constructor!.needs, [
    "mac_ready",
  ]);
  assert.equal(
    configured.jobs.test_array_constructor!.if,
    `${fullRunGuard} && !cancelled()`,
  );
});

test("Array runner labels are restricted to trusted repository events", () => {
  const expression = after.jobs.test_array_constructor!["runs-on"];
  assert.equal(
    expression,
    "${{ fromJSON(github.repository == 'dahlia/oseo' && " +
      "(github.event_name == 'push' || " +
      "github.event_name == 'workflow_dispatch') && " +
      "vars.OSEO_ARRAY_RUNNER_LABELS || '[\"ubuntu-latest\"]') }}",
  );
  // This expression uses the shared JavaScript/Actions boolean subset.
  // Execute the actual expression for every event/repository/variable pair.
  for (const repository of ["dahlia/oseo", "contributor/oseo"]) {
    for (const event of [
      "push",
      "workflow_dispatch",
      "pull_request",
      "pull_request_target",
    ]) {
      for (const labels of [undefined, "", '["self-hosted","oseo-array"]']) {
        const actual: unknown = runInNewContext(expression.slice(3, -2), {
          github: { repository, event_name: event },
          vars: { OSEO_ARRAY_RUNNER_LABELS: labels },
          fromJSON: JSON.parse,
        });
        const trusted =
          repository === "dahlia/oseo" &&
          (event === "push" || event === "workflow_dispatch");
        assert.equal(
          JSON.stringify(actual),
          trusted && labels ? labels : '["ubuntu-latest"]',
        );
      }
    }
  }
});

test("only Linux file shards exclude dedicated Linux files", () => {
  for (const planned of macosJobs().filter(
    (job) => job.sourceId === "test_native_support",
  )) {
    const command = executedSteps(after.jobs[planned.id]!, {}).find((step) =>
      String(step.run).includes("--exclude-case-sharded"),
    )?.run;
    assert.ok(isString(command));
    assert.ok(!command.includes("--exclude-dedicated-linux"));
  }
  for (const row of entries(after.jobs.test_native_support!)) {
    const command = executedSteps(after.jobs.test_native_support!, row).find(
      (step) => String(step.run).includes("--exclude-case-sharded"),
    )?.run;
    assert.ok(isString(command));
    assert.ok(command.includes("--exclude-dedicated-linux"));
  }
});

test("Linux sanitizer split retains every suite and its preflight", () => {
  const native = after.jobs.test_sanitizer!;
  const property = after.jobs.test_sanitizer_property!;
  assert.equal(native.name, "host C sanitizers (Linux, ${{ matrix.shard }}/3)");
  assert.equal(
    property.name,
    "host C sanitizers (Linux, property, ${{ matrix.shard }}/3)",
  );
  assert.equal(native["timeout-minutes"], 45);
  assert.equal(property["timeout-minutes"], 60);
  assert.deepEqual(entries(native), [{ shard: 1 }, { shard: 2 }, { shard: 3 }]);
  assert.deepEqual(entries(property), [
    { shard: 1 },
    { shard: 2 },
    { shard: 3 },
  ]);
  assert.deepEqual(
    native.steps.filter((step) => step.run).map((step) => step.run),
    [
      "mise run test:sanitizer:self",
      "mise run test:sanitizer:self",
      "mise run test:sanitizer:native --shard ${{ matrix.shard }}/3",
    ],
  );
  // The GCC preflight runs in one shard.
  assert.deepEqual(
    native.steps.filter((step) => step.run).map((step) => step.if),
    [undefined, "matrix.shard == 1", undefined],
  );
  assert.deepEqual(
    property.steps.filter((step) => step.run).map((step) => step.run),
    [
      "mise run test:sanitizer:self",
      "mise run test:sanitizer:property:shared --shard ${{ matrix.shard }}/3",
    ],
  );
  assert.deepEqual(native.steps.slice(0, 3), property.steps.slice(0, 3));
  assert.equal(native["runs-on"], "ubuntu-latest");
  assert.equal(property["runs-on"], "ubuntu-latest");
  assert.equal(native.env, undefined);
  assert.equal(property.env, undefined);
  for (const job of [native, property]) {
    for (const step of job.steps) {
      assert.deepEqual(
        step.env,
        step.name === "Verify GCC sanitizer instrumentation"
          ? { OSEO_HOST_CC: "gcc" }
          : undefined,
      );
    }
  }
  const nativeUpload = native.steps.at(-1)!;
  const propertyUpload = property.steps.at(-1)!;
  assert.deepEqual(nativeUpload, {
    if: "failure() || cancelled()",
    uses: "actions/upload-artifact@v7",
    with: {
      name: "host-cc-sanitizer-failures-${{ matrix.shard }}-of-3",
      path: "/tmp/oseo-native-*",
      "if-no-files-found": "warn",
    },
  });
  assert.deepEqual(propertyUpload, {
    ...nativeUpload,
    with: {
      ...parsedMapping(nativeUpload.with, "Native sanitizer artifact"),
      name: "host-cc-sanitizer-property-failures-${{ matrix.shard }}-of-3",
    },
  });
  // The dedicated sanitizer property files run every case in one job.
  const dedicated = after.jobs.test_sanitizer_property_dedicated!;
  assert.equal(
    dedicated.name,
    "host C sanitizers (Linux, property, regexp literals)",
  );
  assert.equal(dedicated["runs-on"], "ubuntu-latest");
  assert.equal(dedicated["timeout-minutes"], 45);
  assert.equal(dedicated.strategy, undefined);
  assert.equal(dedicated.env, undefined);
  assert.deepEqual(dedicated.steps.slice(0, 4), property.steps.slice(0, 4));
  assert.deepEqual(
    dedicated.steps.filter((step) => step.run).map((step) => step.run),
    [
      "mise run test:sanitizer:self",
      "mise run test:sanitizer:property:shard " +
        dedicatedSanitizerPropertyFiles.join(" "),
    ],
  );
  assert.deepEqual(dedicated.steps.at(-1), {
    ...nativeUpload,
    with: {
      ...parsedMapping(nativeUpload.with, "Native sanitizer artifact"),
      name: "host-cc-sanitizer-property-regexp-literals-failures",
    },
  });
});

test("runtime sanitizer jobs cover the whole file inventory", () => {
  const linux = after.jobs.test_sanitizer_runtime!;
  assert.equal(linux["runs-on"], "ubuntu-latest");
  assert.equal(linux["timeout-minutes"], 45);
  assert.deepEqual(entries(linux), [{ shard: 1 }, { shard: 2 }]);
  const commands = (job: typeof linux) =>
    job.steps
      .map((step) => step.run)
      .filter(
        (run) => isString(run) && run.startsWith("mise run test:sanitizer:"),
      );
  assert.deepEqual(commands(linux), [
    "mise run test:sanitizer:self",
    "mise run test:sanitizer:runtime --shard ${{ matrix.shard }}/2",
  ]);
  const macJobs = macosJobs().filter(
    (job) =>
      job.sourceId === "test_sanitizer_macos" && job.matrix.suite === "runtime",
  );
  assert.deepEqual(
    macJobs.map((job) => job.matrix.shard),
    [1, 2],
  );
  for (const job of macJobs) {
    const rendered = after.jobs[job.id]!;
    assert.equal(rendered["runs-on"], "macos-15");
    assert.deepEqual(commands(rendered), [
      "mise run test:sanitizer:self",
      `mise run test:sanitizer:runtime --shard ${job.matrix.shard}/2`,
    ]);
  }
  for (const aggregate of ["native", "release_gate"]) {
    const needs = after.jobs[aggregate]!.needs;
    assert.ok(Array.isArray(needs));
    for (const id of [
      "test_sanitizer_runtime",
      ...macJobs.map((job) => job.id),
    ]) {
      assert.ok(needs.includes(id), `${aggregate} requires ${id}`);
    }
  }

  const inventory = readdirSync("tests")
    .filter((file) => /^runtime-.*\.test\.ts$/u.test(file))
    .map((file) => `tests/${file}`)
    .toSorted();
  const unsharded = [
    ["--test", "--test-concurrency=1", ...inventory],
    [
      "--test",
      "--test-name-pattern=composed private FFI",
      "tests/private-runtime-native.test.ts",
    ],
    ["--test", "tests/user-ffi-root.test.ts"],
    ["--test", "tests/user-ffi-approval.test.ts"],
    ["--test", "tests/user-ffi-graph.test.ts"],
    ["--test", "tests/ffi-combinations.test.ts"],
    ["--test", "tests/ffi-symbol-provenance.test.ts"],
  ];
  assert.deepEqual(sanitizerRuntimeCommands(process.cwd()), unsharded);
  const selected = [1, 2].flatMap((index) =>
    sanitizerRuntimeCommands(process.cwd(), { index, total: 2 }),
  );
  assert.deepEqual(
    selected
      .flat()
      .filter((arg) => !arg.startsWith("--"))
      .toSorted(),
    [
      ...inventory,
      "tests/private-runtime-native.test.ts",
      "tests/user-ffi-root.test.ts",
      "tests/user-ffi-approval.test.ts",
      "tests/user-ffi-graph.test.ts",
      "tests/ffi-combinations.test.ts",
      "tests/ffi-symbol-provenance.test.ts",
    ].toSorted(),
  );
  for (const args of selected.filter((call) =>
    call.some((arg) => arg.startsWith("tests/runtime-")),
  )) {
    assert.deepEqual(args.slice(0, 2), ["--test", "--test-concurrency=1"]);
  }
  for (const cmd of unsharded.slice(1)) {
    assert.ok(selected.some((args) => args.join("\n") === cmd.join("\n")));
  }
});

test("native aggregate requires all Node, native, and test262 shards", () => {
  const nativeIds = before.jobs.native!.needs;
  if (nativeIds == null || isString(nativeIds)) {
    throw new Error("Template aggregate requires a dependency list");
  }
  const expected = [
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
  ].toSorted();
  const aggregate = after.jobs.native!;
  assert.equal(aggregate.if, `${fullRunGuard} && always()`);
  const needs = aggregate.needs;
  if (needs == null || isString(needs)) {
    throw new Error("Aggregate requires an explicit dependency list");
  }
  assert.deepEqual(needs.toSorted(), expected);
  assert.ok(needs.includes("test_native_optimized"));
  for (let shard = 1; shard <= 3; shard++) {
    assert.ok(needs.includes(`test_native_optimized_macos_${shard}`));
    // Only these jobs run the FFI fixtures in an optimized macOS build.
    assert.ok(
      after.jobs[`test_native_optimized_macos_${shard}`]!.steps.some(
        ({ run }) =>
          run === `mise run test:runtime:optimized --shard ${shard}/3`,
      ),
    );
  }
  assert.ok(needs.includes("test_sanitizer_property"));
  assert.ok(needs.includes("test_array_constructor"));
  // Every macOS native sanitizer shard is required, and together they
  // cover the whole native suite. Both dedicated sanitizer property jobs
  // are required; the shared macOS property suite is not added here.
  assert.ok(needs.includes("test_sanitizer_macos_macos_native_1"));
  assert.ok(needs.includes("test_sanitizer_macos_macos_native_2"));
  assert.ok(needs.includes("test_sanitizer_property_dedicated"));
  assert.ok(
    needs.includes("test_sanitizer_macos_macos_property_regexp_literals"),
  );
  assert.ok(!needs.includes("test_sanitizer_macos_macos_property"));
  // The exhaustive RegExp literal case shards are required on both hosts.
  assert.ok(needs.includes("test_regexp_exhaustive_case"));
  for (let shard = 1; shard <= 5; shard++) {
    assert.ok(needs.includes(`test_regexp_exhaustive_case_macos_${shard}`));
  }
  // Both dedicated ordinary exhaustive RegExp literal jobs are required.
  assert.ok(needs.includes("test_regexp_exhaustive_linux"));
  assert.ok(needs.includes("test_regexp_exhaustive_macos_macos_node"));
  assert.ok(!needs.includes("test_regexp_exhaustive_macos"));
  assert.ok(needs.includes("test_node_shard_linux"));
  assert.ok(!needs.includes("test_node_shard"));
  for (let shard = 1; shard <= 7; shard++) {
    assert.ok(needs.includes(`test_node_shard_macos_${shard}`));
  }
  assert.equal(expected.length, 68);
  assert.deepEqual(aggregate.steps[0]!.env, {
    RESULTS: "${{ toJSON(needs.*.result) }}",
  });
  const command = String(aggregate.steps[0]!.run);
  const script = /^node -e '([\s\S]*)'\s*$/.exec(command);
  assert.ok(script);
  for (const verdict of ["success", "failure", "skipped", "cancelled"]) {
    const result: SpawnSyncReturns<Buffer> = spawnSync(
      "node",
      ["-e", script[1]!],
      {
        env: {
          ...process.env,
          RESULTS: JSON.stringify(
            needs.map((id) =>
              id === "test_array_constructor_macos_macos_node" ||
              id === "test_regexp_exhaustive_macos_macos_node" ||
              id === "test_regexp_exhaustive_linux" ||
              id === "test_node_shard_macos_7" ||
              id === "test_node_shard_linux"
                ? verdict
                : "success",
            ),
          ),
        },
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status === 0, verdict === "success", verdict);
  }
  const empty = spawnSync("node", ["-e", script[1]!], {
    env: { ...process.env, RESULTS: "[]" },
  });
  assert.equal(empty.status, 1);
  const download = aggregate.steps.find(
    (step) => step.uses === "actions/download-artifact@v7",
  );
  assert.ok(download);
  assert.equal(
    parsedMapping(download.with, "Duration download").pattern,
    "own-key-duration-*",
  );
  assert.match(
    String(aggregate.steps.at(-1)?.run),
    /mise run check:property-case-durations/u,
  );
});

test("aggregate follows additional dependencies in the source template", () => {
  const changed = template.replace(
    "      - test_test262\n",
    "      - test_test262\n      - test_sanitizer\n",
  );
  // SAFETY: This mutation only adds an existing job to a valid needs list.
  const workflow = parse(generateMacosWorkflow(changed)) as Workflow;
  const needs = workflow.jobs.native!.needs;
  assert.ok(needs != null && !isString(needs));
  assert.ok(needs.includes("test_sanitizer"));
  assert.equal(needs.length, 69);
});

test("committed workflow matches generator output exactly", () => {
  assert.equal(
    readFileSync(".github/workflows/main.yaml", "utf8"),
    generateMacosWorkflow(template, configuredSelfHostedLanes),
  );
});

test("zero self-hosted lanes route every macOS job to hosted", () => {
  // SAFETY: The generated workflow schema is checked by jactionlint.
  const zero = parse(generated) as Workflow;
  assert.equal(zero.jobs.mac_ready, undefined);
  for (const job of macosJobs()) {
    assert.equal(selectHostedRunner(zero.jobs[job.id]!), job.os);
  }
});

test("Avrea opt-in keeps four starts and the existing chains", () => {
  // SAFETY: jactionlint validates the generated workflow schema.
  const workflow = parse(
    generateMacosWorkflow(template, configuredSelfHostedLanes),
  ) as Workflow;
  const lanes = macosLanes(configuredSelfHostedLanes);
  const hosted = lanes.slice(0, 5).flat();
  const nodeJobs = hosted
    .filter((job) => job.sourceId === "test_node_shard")
    .toSorted(
      (a, b) =>
        b.seconds - a.seconds ||
        Number(a.matrix.shard) - Number(b.matrix.shard),
    );
  const first = [
    ...nodeJobs.slice(0, 2).map((job) => job.id),
    "test_regexp_exhaustive_macos_macos_node",
    "test_sanitizer_macos_macos_native_1",
  ].toSorted();
  const expanded = [
    ...first,
    ...nodeJobs.slice(2, 6).map((job) => job.id),
  ].toSorted();
  const runner = "avrea-macos-26-8-vcpu";
  const selected = (mode?: string, github = candidatePush, overflow?: string) =>
    hosted
      .filter(({ id, os }) => {
        const label = selectHostedRunner(
          workflow.jobs[id]!,
          mode,
          github,
          overflow,
        );
        assert.ok(label === os || label === runner, id);
        return label === runner;
      })
      .map(({ id }) => id)
      .toSorted();

  assert.deepEqual(selected("four"), first);
  assert.deepEqual(selected("eight"), expanded);
  assert.deepEqual(selected("FOUR"), first);
  assert.deepEqual(selected("auto"), []);
  assert.deepEqual(selected("auto", candidatePush, "false"), []);
  assert.deepEqual(selected("auto", candidatePush, "true"), first);
  assert.deepEqual(selected("off", candidatePush, "true"), []);
  for (const mode of [
    undefined,
    "",
    "off",
    " four ",
    "8",
    "four,eight",
    runner,
  ]) {
    assert.deepEqual(selected(mode), [], mode);
  }
  assert.deepEqual(
    selected("four", { ...candidatePush, event_name: "workflow_dispatch" }),
    first,
  );
  assert.deepEqual(
    selected(
      "auto",
      { ...candidatePush, event_name: "workflow_dispatch" },
      "true",
    ),
    [],
  );
  for (const github of [
    { ...candidatePush, event_name: "pull_request" },
    { ...candidatePush, event_name: "pull_request_target" },
    { ...candidatePush, repository: "fork/oseo" },
    { ...candidatePush, ref_type: "tag", ref: "refs/tags/v0.1.0" },
    { ...candidatePush, ref: "refs/heads/release-rehearsal" },
  ]) {
    assert.deepEqual(selected("eight", github), [], JSON.stringify(github));
    assert.deepEqual(
      selected("auto", github, "true"),
      [],
      JSON.stringify(github),
    );
  }
  for (const id of first) assert.equal(workflow.jobs[id]!.needs, "mac_ready");
  const probes = Object.entries(workflow.jobs).flatMap(([id, job]) =>
    job.steps
      .filter((step) => step.name === "Verify Avrea macOS image")
      .map((step) => ({ id, step })),
  );
  assert.deepEqual(probes.map(({ id }) => id).toSorted(), expanded);
  for (const { step } of probes) {
    assert.equal(step.if, "runner.environment == 'self-hosted'");
    assert.equal(step.shell, "bash");
    assert.match(String(step.run), /sw_vers -productVersion/u);
    assert.match(String(step.run), /uname -m/u);
    assert.match(
      String(step.run),
      /"\$version" == 26\.\* && "\$arch" == arm64/u,
    );
  }
  assert.equal(
    names(workflow).filter((name) => !name.startsWith("release_")).length,
    111,
  );
});

test("lane-count preview leaves the committed workflow alone", () => {
  const beforePreview = readFileSync(".github/workflows/main.yaml", "utf8");
  const preview = spawnSync(
    process.execPath,
    ["tools/generate-macos-lanes.ts", "--self-hosted-lanes", "1"],
    { encoding: "utf8" },
  );
  assert.equal(preview.error, undefined);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.stdout, generateMacosWorkflow(template, 1));
  assert.equal(
    readFileSync(".github/workflows/main.yaml", "utf8"),
    beforePreview,
  );
});

test("one extra lane retains every job and aggregate dependency", () => {
  const lanes = macosLanes(1);
  assert.equal(lanes.length, 6);
  assert.equal(lanes.flat().length, 57);
  assert.equal(new Set(lanes.flat().map((job) => job.id)).size, 57);
  assert.ok(lanes[5]!.length > 0);
  assert.deepEqual(
    lanes[5]!
      .filter((job) => job.family === "own-key cases")
      .map((job) => job.id)
      .toSorted(),
    [
      "test_property_case_macos_1",
      "test_property_case_macos_2",
      "test_property_case_macos_3",
    ],
  );
  assert.ok(
    lanes
      .slice(5)
      .flat()
      .every((job) =>
        [
          "native",
          "native support",
          "test262",
          "own-key cases",
          "reflect cases",
          "regexp exhaustive cases",
        ].includes(job.family),
      ),
  );
  assert.ok(
    lanes
      .slice(0, 5)
      .flat()
      .some((job) => job.family === "test"),
  );
  assert.ok(
    lanes
      .slice(0, 5)
      .flat()
      .some((job) => job.family === "host C sanitizers"),
  );
  assert.throws(() => macosLanes(9));
  const rendered = generateMacosWorkflow(template, 1);
  if (process.platform !== "win32") {
    // Two macOS candidate runs on 2026-10-21 stalled here for over an hour
    // with an orphaned jactionlint and no output, although this whole test
    // normally finishes in about 2.5 seconds. Bound the child so a stall
    // fails this test with ETIMEDOUT instead of holding the job until a
    // person cancels it.
    const lint = spawnSync(
      "jactionlint",
      ["--stdin-filename", ".github/workflows/main.yaml", "-"],
      { input: rendered, timeout: 120_000, killSignal: "SIGKILL" },
    );
    assert.equal(lint.error, undefined);
    assert.equal(lint.status, 0, lint.stderr.toString());
  }
  // SAFETY: jactionlint validates this generated workflow schema.
  const workflow = parse(rendered) as Workflow;
  for (const planned of macosJobs().filter(
    (entry) => entry.family === "test" || entry.family === "host C sanitizers",
  )) {
    const actual = workflow.jobs[planned.id]!;
    assert.equal(selectHostedRunner(actual), planned.os);
    // A hosted job can read the overflow signal. The per-lane outputs
    // belong to the own-Mac jobs.
    assert.doesNotMatch(
      JSON.stringify(actual),
      /mac_ready\.outputs\.(?!avrea_overflow\b)/u,
    );
  }
  assert.deepEqual(
    names(workflow).filter((name) => name !== "macOS self-hosted availability"),
    names(before),
  );
  const aggregate = workflow.jobs.native!;
  assert.deepEqual(aggregate.needs, after.jobs.native!.needs);
  const readiness = workflow.jobs.mac_ready!;
  assert.equal(readiness["timeout-minutes"], 5);
  // Two observations and the delay between them fit the job timeout.
  assert.ok(2 * defaultRecheckDelayMilliseconds + 60_000 <= 5 * 60_000);
  assert.deepEqual(readiness.permissions, {
    contents: "read",
    actions: "read",
  });
  const miseStep = readiness.steps.find(
    (step) => step.uses === "./.github/actions/setup-mise",
  );
  assert.ok(miseStep);
  assert.deepEqual(miseStep.with, {
    install: true,
    install_args: "node",
  });
  const outputs = parsedMapping(readiness.outputs, "Readiness outputs");
  assert.deepEqual(Object.keys(outputs).toSorted(), ["avrea_overflow", "r1"]);
  assert.equal(
    outputs.avrea_overflow,
    "${{ steps.probe.outputs.avrea_overflow }}",
  );
  const probe = readiness.steps.find((step) => step.id === "probe");
  assert.ok(probe);
  const condition = String(probe.if);
  for (const required of [
    "github.event_name == 'push'",
    "github.repository == 'dahlia/oseo'",
  ]) {
    assert.ok(condition.includes(required));
  }
  const probeEnv = parsedMapping(probe.env, "Probe environment");
  assert.equal(probeEnv.OSEO_AVREA_MAC_MODE, "${{ vars.OSEO_AVREA_MAC_MODE }}");
  assert.equal(probeEnv.OSEO_WORKFLOW_TOKEN, "${{ github.token }}");
  assert.equal(
    probeEnv.OSEO_RUNNER_STATUS_TOKEN,
    "${{ secrets.OSEO_RUNNER_STATUS_TOKEN }}",
  );
  for (let index = 5; index < 6; index++) {
    for (const job of lanes[index]!) {
      const actual = workflow.jobs[job.id]!;
      assert.equal(actual.name, job.name);
      assert.match(
        actual["runs-on"],
        new RegExp(`mac_ready\\.outputs\\.r${index - 4}`),
      );
      assert.ok(`    runs-on: ${actual["runs-on"]}`.length <= 80);
      assert.match(actual["runs-on"], /\|\| '"macos-15"'/);
      assert.ok(Array.isArray(actual.needs));
      assert.ok(actual.needs.includes("mac_ready"));
      assert.equal(actual.if, `${fullRunGuard} && !cancelled()`);
    }
  }
});

async function unavailableRunnerApi(): Promise<never> {
  throw new Error("offline");
}

interface FakeJob {
  readonly id: number;
  readonly status: string;
  readonly labels: readonly string[];
}

interface FakeRun {
  readonly id: number;
  readonly status: "queued" | "in_progress";
  readonly createdAt?: string | undefined;
  readonly jobs: readonly FakeJob[];
  readonly jobTotal?: number;
}

interface FakeActions {
  readonly runners: readonly FakeRunner[];
  readonly runnerTotal?: number;
  readonly inProgressTotal?: number;
  readonly runs?: readonly FakeRun[];
}

/**
 * Serve the probe's runner, run, and job requests from one state, or from
 * a state per observation when given a function. Runner requests must
 * carry the administration token and workflow requests the workflow
 * token; `calls` records every request URL.
 */
function fakeActionsApi(
  state: (observation: number) => FakeActions,
  calls: string[] = [],
): ApiFetch {
  let observation = -1;
  return async (url, init) => {
    calls.push(url);
    assert.ok(init.signal instanceof AbortSignal);
    const runners = url.includes("/actions/runners?");
    if (runners) observation++;
    const current = state(Math.max(observation, 0));
    assert.equal(
      init.headers.Authorization,
      runners ? "Bearer test-token" : "Bearer workflow-token",
      url,
    );
    const runs = current.runs ?? [];
    const listed = /\/actions\/runs\?status=(\w+)&/.exec(url);
    const jobs = /\/actions\/runs\/(\d+)\/jobs\?/.exec(url);
    const matchingRuns = runs.filter((run) => run.status === listed?.[1]);
    const jobRun = runs.find((run) => run.id === Number(jobs?.[1]));
    const body = runners
      ? {
          runners: current.runners,
          total_count: current.runnerTotal ?? current.runners.length,
        }
      : listed != null
        ? {
            total_count:
              (listed[1] === "in_progress"
                ? current.inProgressTotal
                : undefined) ?? matchingRuns.length,
            workflow_runs: matchingRuns.map((run) => ({
              id: run.id,
              created_at: run.createdAt,
            })),
          }
        : jobRun != null
          ? {
              jobs: jobRun.jobs,
              total_count: jobRun.jobTotal ?? jobRun.jobs.length,
            }
          : assert.fail(`Unexpected probe request: ${url}`);
    // The real boundary hands the probe parsed JSON; do the same here.
    return { ok: true, json: async () => JSON.parse(JSON.stringify(body)) };
  };
}

async function runnerSelections(...args: Parameters<typeof runnerRouting>) {
  return (await runnerRouting(...args)).selections;
}

const idleRunner = {
  name: "oseo-mac-1",
  status: "online",
  busy: false,
  labels: [{ name: "oseo-mac-1" }],
};

const oneAvailableRunner = fakeActionsApi(() => ({ runners: [idleRunner] }));

/** A probe that must not wait: a second observation would be a bug. */
const noSleep = {
  recheckDelayMilliseconds: 0,
  sleep: async () => assert.fail("The probe waited without a wedge sign"),
};

test("availability fails to hosted without skipping a lane", async () => {
  const eligible = {
    OSEO_SELFHOSTED_LANES: "1",
    OSEO_SELFHOSTED_ENABLED: "true",
    OSEO_EVENT: "push",
    OSEO_REPOSITORY: "dahlia/oseo",
    OSEO_REF: "refs/heads/main",
    OSEO_RUNNER_STATUS_TOKEN: "test-token",
    OSEO_WORKFLOW_TOKEN: "workflow-token",
  };
  const hosted = ['"macos-15"'];
  assert.deepEqual(
    await runnerSelections(eligible, unavailableRunnerApi),
    hosted,
  );
  assert.deepEqual(
    await runnerSelections(
      {
        ...eligible,
        OSEO_EVENT: "pull_request",
      },
      unavailableRunnerApi,
    ),
    hosted,
  );
  assert.deepEqual(
    await runnerSelections(
      {
        ...eligible,
        OSEO_SELFHOSTED_ENABLED: "false",
      },
      oneAvailableRunner,
    ),
    hosted,
  );
  assert.deepEqual(await runnerSelections(eligible, oneAvailableRunner), [
    '["self-hosted","macOS","ARM64","oseo-mac-1"]',
  ]);
  assert.deepEqual(
    await runnerSelections(
      { ...eligible, OSEO_REF: "refs/heads/u22-measurement" },
      oneAvailableRunner,
    ),
    ['["self-hosted","macOS","ARM64","oseo-mac-1"]'],
  );
  const rejectedContexts = [
    { OSEO_REPOSITORY: "someone/oseo" },
    { OSEO_RUNNER_STATUS_TOKEN: "" },
    { OSEO_WORKFLOW_TOKEN: "" },
  ];
  for (const result of await Promise.all(
    rejectedContexts.map((changes) =>
      runnerSelections({ ...eligible, ...changes }, oneAvailableRunner),
    ),
  )) {
    assert.deepEqual(result, hosted);
  }
  // A busy runner is a usable lane: its jobs queue on the runner label.
  assert.deepEqual(
    await runnerSelections(
      eligible,
      fakeActionsApi(() => ({
        runners: [{ ...idleRunner, busy: true }],
        runs: [
          {
            id: 1,
            status: "queued",
            jobs: [
              {
                id: 11,
                status: "in_progress",
                labels: ["self-hosted", "macOS", "ARM64", "oseo-mac-1"],
              },
            ],
          },
        ],
      })),
      noSleep,
    ),
    ['["self-hosted","macOS","ARM64","oseo-mac-1"]'],
  );
  const rejectedRunners = [
    {
      name: "oseo-mac-1",
      status: "offline",
      busy: false,
      labels: [{ name: "oseo-mac-1" }],
    },
    // A runner without a Boolean busy state is a malformed response.
    {
      name: "oseo-mac-1",
      status: "online",
      labels: [{ name: "oseo-mac-1" }],
    },
    {
      name: "oseo-mac-1",
      status: "online",
      busy: "false",
      labels: [{ name: "oseo-mac-1" }],
    },
    {
      name: "oseo-mac-1",
      status: "online",
      busy: false,
      labels: [{ name: "other" }],
    },
    {
      name: "other",
      status: "online",
      busy: false,
      labels: [{ name: "oseo-mac-1" }],
    },
    {
      name: "oseo-mac-1",
      status: "online",
      busy: false,
      labels: [{ name: "oseo-mac-1" }, { name: "oseo-mac-2" }],
    },
  ];
  for (const result of await Promise.all(
    rejectedRunners.map((runner) =>
      runnerSelections(
        eligible,
        fakeActionsApi(() => ({ runners: [runner] })),
      ),
    ),
  )) {
    assert.deepEqual(result, hosted);
  }
  const rejectedResponses = [
    { ok: false, json: async () => ({ runners: [] }) },
    { ok: true, json: async () => ({}) },
  ];
  for (const result of await Promise.all(
    rejectedResponses.map((response) =>
      runnerSelections(eligible, async () => response),
    ),
  )) {
    assert.deepEqual(result, hosted);
  }
  // A usable runner whose queue cannot be read is a hosted decision too.
  for (const result of await Promise.all(
    ["/actions/runs?status=", "/jobs?"].map((failing) =>
      runnerSelections(eligible, async (url, init) => {
        if (url.includes(failing)) return { ok: false, json: async () => ({}) };
        const upstream = fakeActionsApi(() => ({
          runners: [idleRunner],
          runs: [{ id: 1, status: "in_progress", jobs: [] }],
        }));
        return upstream(url, init);
      }),
    ),
  )) {
    assert.deepEqual(result, hosted);
  }
});

test("own-key cases lead the Mac lane with measured Mac seconds", () => {
  const lanes = macosLanes(1);
  const mac = lanes[5]!;
  assert.deepEqual(
    mac.slice(0, 3).map((job) => job.family),
    ["own-key cases", "own-key cases", "own-key cases"],
  );
  // Without the pin, longer jobs would precede them on the Mac lane.
  assert.ok(mac.slice(3).some((job) => job.seconds > mac[0]!.seconds));
  for (const lane of [...lanes.slice(0, 5), mac.slice(3)]) {
    // A hosted lane takes the jobs no Mac lane can run before the rest,
    // and orders each of those two groups by descending hosted median.
    const groups = lane.map((job) => (macLaneEligible(job) ? 1 : 0));
    assert.deepEqual(groups, groups.toSorted());
    for (const [index, job] of lane.entries()) {
      if (index > 0 && groups[index] === groups[index - 1]) {
        assert.ok(lane[index - 1]!.seconds >= job.seconds);
      }
    }
  }
  assert.ok(Object.keys(selfHostedJobSeconds).length > 0);
  for (const name of Object.keys(selfHostedJobSeconds)) {
    const job = macosJobs().find((candidate) => candidate.name === name);
    assert.ok(job != null, name);
    assert.equal(job.os, "macos-15");
    assert.ok(
      [
        "native",
        "native support",
        "test262",
        "own-key cases",
        "reflect cases",
        "regexp exhaustive cases",
      ].includes(job.family),
    );
  }
  // The modeled Mac lane uses the measured seconds where present.
  const modeled = mac.reduce(
    (sum, job) =>
      sum +
      (selfHostedJobSeconds[job.name] ??
        macosFixedSetupSeconds +
          (job.seconds - macosFixedSetupSeconds) /
            selfHostedFamilySpeedRatios[job.family]!),
    selfHostedProbeSeconds,
  );
  // The dedicated ordinary Array allowance also loads a hosted lane.
  // Heavier hosted lanes leave more work to the Mac lane. The refreshed
  // ordinary Node placement raised this from 12608 to 12992. Reserving
  // the native sanitizer lane before placing its shorter shards moves
  // enough work to the Mac lane to raise the model to 13046. The replay
  // of the split residual evidence raises the one-lane model to 13751.
  assert.equal(Math.round(modeled), 13751);
});

test("hosted lanes take the jobs no Mac lane can run first", () => {
  const lanes = macosLanes(configuredSelfHostedLanes);
  const hosted = lanes.slice(0, 5);
  // Every job that needs a hosted runner leads its lane, so no lane holds
  // Mac-eligible work that a hosted-only job then has to wait behind.
  for (const lane of hosted) {
    const leading = lane.findIndex((job) => macLaneEligible(job));
    const boundary = leading === -1 ? lane.length : leading;
    assert.ok(
      lane.slice(boundary).every((job) => macLaneEligible(job)),
      lane.map((job) => job.name).join(" | "),
    );
  }
  const ineligible = macosJobs().filter((job) => !macLaneEligible(job));
  assert.equal(ineligible.length, 16);
  for (const job of ineligible) {
    const lane = hosted.find((candidate) =>
      candidate.some((placed) => placed.id === job.id),
    );
    assert.ok(lane != null, job.name);
    const index = lane.findIndex((placed) => placed.id === job.id);
    assert.ok(
      lane.slice(0, index).every((earlier) => !macLaneEligible(earlier)),
      job.name,
    );
  }
  // Placing them last gave three lanes one Mac-eligible job each, which
  // U40 measured at 3.2 to 4.2 times its Mac wall; see PLAN-GATE.md (U40).
  // U41's refreshed Mac seconds raised this from 2610 by charging the Mac
  // lanes what they measured rather than what stale entries claimed, and
  // U45's refinement pass lowered it from 2928 by moving and exchanging
  // single jobs after the greedy pass; see PLAN-GATE.md (U45). U49's
  // refreshed hosted entries raised it from 2820 by charging the hosted
  // lanes what they measured, which moved a `native support` shard off a
  // hosted lane; see PLAN-GATE.md (U49). The macOS native sanitizer split
  // replaced a stale 2,337-second entry with two shards derived from the
  // current suite; see docs/evidence/macos-sanitizer-split/README.md. The
  // dedicated sanitizer property job then chained a 1,812-second planning
  // allowance on the property lane, which modeled at 4,264 seconds; see
  // docs/evidence/regexp-literal-exhaustive/README.md. The lane with the
  // two native and two runtime sanitizer shards modeled at 6200. The
  // refresh of the ordinary Node costs leaves one of their lanes longest.
  assert.equal(Math.round(Math.max(...macosLaneEnds(macosLanes(6)))), 6468);
  assert.equal(Math.round(Math.max(...macosLaneEnds(lanes))), 6468);
});

test("only a tested hosted entry reaches a hosted lane", () => {
  // The weighted Node shards fill the hosted lanes at the configured
  // count, so the placements with three or more Mac lanes are checked
  // together to keep at least one hosted Mac-eligible job in view.
  const eligible = Array.from(
    { length: Math.max(configuredSelfHostedLanes - 2, 0) },
    (_, index) => macosLanes(index + 3),
  ).flatMap((lanes) =>
    lanes
      .slice(0, 5)
      .flatMap((lane) =>
        lane.filter((job) => selfHostedJobSeconds[job.name] != null),
      ),
  );
  assert.ok(eligible.length > 0, "the placement hosts no Mac-eligible job");
  for (const job of eligible) {
    // The placement minimizes a projected finish, so it may select the
    // hosted entries that understate. Nine runs since b59ac914 observed
    // eight untested entries hosted for the first time, at 0.81 to 1.50
    // times the entry, and the four largest were the four the placement
    // had just chosen; see PLAN-GATE.md (U43).
    assert.ok(
      measuredHostedJobs.includes(job.name),
      `${job.name} has no hosted observation since b59ac914`,
    );
  }
  // Every listed job must still exist and be Mac-lane eligible.
  const current = new Set(macosJobs().map((job) => job.name));
  for (const name of measuredHostedJobs) {
    assert.ok(current.has(name), name);
    assert.ok(selfHostedJobSeconds[name] != null, name);
  }
});

test("the unmeasured allowance prices a decision, not a lane end", () => {
  assert.ok(hostedUnmeasuredAllowance > 1);
  const lanes = macosLanes(configuredSelfHostedLanes);
  const ends = macosLaneEnds(lanes);
  // A hosted lane end is the plain sum of its members' hosted medians, so
  // no reported cost carries the allowance the placement charged when it
  // chose each job.
  for (const [index, lane] of lanes.slice(0, 5).entries()) {
    assert.equal(
      ends[index],
      lane.reduce((sum, job) => sum + macosJobCosts[job.name]!, 0),
      lane.map((job) => job.name).join(" | "),
    );
  }
});

test("no other job follows a macOS sanitizer job on a hosted lane", () => {
  const sanitizers = macosJobs().filter(
    (job) => job.family === "host C sanitizers",
  );
  assert.equal(sanitizers.length, 6);
  const reserved = macosLanes(configuredSelfHostedLanes)
    .slice(0, 5)
    .filter((lane) => lane.some((job) => job.family === "host C sanitizers"));
  // The property job's wall spread by a factor of two over 27
  // observations, so a lane that follows it ends past the makespan
  // whenever it runs long; see PLAN-GATE.md (U41, U42). The native file
  // shards chain on one lane of their own, so the split takes no extra
  // hosted slot; see docs/evidence/macos-sanitizer-split/README.md. The
  // dedicated property files' job chains on the property lane; see
  // docs/evidence/regexp-literal-exhaustive/README.md.
  assert.deepEqual(
    reserved.map((lane) => lane.map((job) => job.name)),
    [
      [
        "host C sanitizers (macOS, property)",
        "host C sanitizers (macOS, property, regexp literals)",
      ],
      [
        "host C sanitizers (macOS, native, 1/2)",
        "host C sanitizers (macOS, native, 2/2)",
        "host C sanitizers (macOS, runtime, 1/2)",
        "host C sanitizers (macOS, runtime, 2/2)",
      ],
    ],
  );
  // With no Mac lane the five hosted lanes must hold all jobs, so the
  // reservation cannot apply and the LPT partition is unchanged.
  const alone = macosLanes().filter((lane) =>
    lane.some((job) => job.family === "host C sanitizers"),
  );
  assert.ok(
    alone.some((lane) => lane.length > 1),
    alone.map((lane) => lane.length).join(" "),
  );
});

test("faster native support work uses additional capacity", () => {
  const lanes = macosLanes(1);
  const hosted = lanes.slice(0, 5).flat();
  const dedicated = lanes.slice(5).flat();
  const dedicatedNative = dedicated.filter(
    (job) => job.family === "native support",
  ).length;
  const hostedNative = hosted.filter(
    (job) => job.family === "native support",
  ).length;
  assert.ok(dedicatedNative > 0);
  assert.ok(dedicatedNative > hostedNative / 5);
  for (const invalid of [-1, 1.5, 9]) {
    assert.throws(() => macosLanes(invalid), /zero to 8/);
  }
});

function selectLaneRunners(
  runners: readonly FakeRunner[],
  laneCount: string,
): Promise<readonly string[]> {
  return runnerSelections(
    { ...twoLaneEnv, OSEO_SELFHOSTED_LANES: laneCount },
    fakeActionsApi(() => ({ runners })),
    noSleep,
  );
}

test("availability decides the second machine's lanes too", async () => {
  const mac3 = '["self-hosted","macOS","ARM64","oseo-mac-3"]';
  const mac4 = '["self-hosted","macOS","ARM64","oseo-mac-4"]';
  assert.deepEqual(await selectLaneRunners(fourRunners, "4"), [
    mac1,
    mac2,
    mac3,
    mac4,
  ]);
  // One unready runner on the second machine sends only its own lane to
  // hosted, including the other lane of the same machine.
  const [one, two, three, four] = fourRunners;
  assert.deepEqual(
    await selectLaneRunners(
      [one!, two!, { ...three!, status: "offline" }, four!],
      "4",
    ),
    [mac1, mac2, hostedSelection, mac4],
  );
  // A machine that is not registered at all falls back on both its lanes.
  assert.deepEqual(await selectLaneRunners([one!, two!], "4"), [
    mac1,
    mac2,
    hostedSelection,
    hostedSelection,
  ]);
  // Three accepted lanes leave the second machine with one runner.
  assert.deepEqual(await selectLaneRunners(fourRunners, "3"), [
    mac1,
    mac2,
    mac3,
  ]);
});

test("three Mac lanes keep every job and the own-key lane", () => {
  const lanes = macosLanes(3);
  assert.equal(lanes.length, 8);
  assert.equal(lanes.flat().length, 57);
  assert.equal(new Set(lanes.flat().map((job) => job.id)).size, 57);
  for (const lane of lanes.slice(5)) assert.ok(lane.length > 0);
  assert.deepEqual(
    lanes
      .flat()
      .filter((job) => job.family === "own-key cases")
      .map((job) => lanes.findIndex((lane) => lane.includes(job))),
    [5, 5, 5],
  );
  // The lone lane on the second machine runs at one-lane speed, so adding
  // it cannot push the makespan above the two-lane arrangement's.
  assert.ok(
    Math.max(...macosLaneEnds(lanes)) <=
      Math.max(...macosLaneEnds(macosLanes(2))),
  );
});

test("availability finds the one runner after a full page", async () => {
  const env = {
    OSEO_SELFHOSTED_LANES: "1",
    OSEO_SELFHOSTED_ENABLED: "true",
    OSEO_EVENT: "push",
    OSEO_REPOSITORY: "dahlia/oseo",
    OSEO_REF: "refs/heads/main",
    OSEO_RUNNER_STATUS_TOKEN: "test-token",
  };
  const filler = Array.from({ length: 100 }, () => ({
    status: "offline",
    busy: false,
    labels: [{ name: "other" }],
  }));
  const pages: string[] = [];
  const selected = await runnerSelections(
    { ...env, OSEO_WORKFLOW_TOKEN: "workflow-token" },
    async (url, init) => {
      if (!url.includes("/actions/runners?")) {
        return fakeActionsApi(() => ({ runners: [] }))(url, init);
      }
      pages.push(url);
      assert.ok(init.signal instanceof AbortSignal);
      return {
        ok: true,
        json: async () => ({
          runners: url.endsWith("&page=1") ? filler : [idleRunner],
        }),
      };
    },
  );
  assert.deepEqual(selected, ['["self-hosted","macOS","ARM64","oseo-mac-1"]']);
  assert.equal(pages.length, 2);
  let calls = 0;
  assert.deepEqual(
    await runnerSelections(
      { ...env, OSEO_WORKFLOW_TOKEN: "workflow-token" },
      async () => {
        calls++;
        return { ok: true, json: async () => ({ runners: filler }) };
      },
    ),
    ['"macos-15"'],
  );
  assert.equal(calls, 10);
  // Without the workflow token the probe asks nothing and stays hosted.
  assert.deepEqual(
    await runnerSelections(env, async () => assert.fail("unexpected call")),
    ['"macos-15"'],
  );
});

test("eight Mac lanes route each label with its own hosted fallback", () => {
  assert.equal(configuredSelfHostedLanes, 8);
  assert.deepEqual(selfHostedLaneLabels, [
    "oseo-mac-1",
    "oseo-mac-2",
    "oseo-mac-3",
    "oseo-mac-4",
    "oseo-mac-5",
    "oseo-mac-6",
    "oseo-macrun-1",
    "oseo-macrun-2",
  ]);
  const lanes = macosLanes(8);
  assert.equal(lanes.length, 13);
  assert.equal(lanes.flat().length, 57);
  assert.equal(new Set(lanes.flat().map((job) => job.id)).size, 57);
  for (const lane of lanes.slice(5)) assert.ok(lane.length > 0);
  // One readiness output, so one runner class, for the shared deadline.
  assert.deepEqual(
    lanes
      .flat()
      .filter((job) => job.family === "own-key cases")
      .map((job) => lanes.findIndex((lane) => lane.includes(job))),
    [5, 5, 5],
  );
  for (const job of lanes.slice(5).flat()) {
    assert.equal(job.os, "macos-15");
    assert.ok(
      [
        "native",
        "native support",
        "test262",
        "own-key cases",
        "reflect cases",
        "regexp exhaustive cases",
      ].includes(job.family),
    );
  }
  const rendered = readFileSync(".github/workflows/main.yaml", "utf8");
  // SAFETY: jactionlint validates this generated workflow schema.
  const workflow = parse(rendered) as Workflow;
  assert.deepEqual(
    names(workflow).filter((name) => name !== "macOS self-hosted availability"),
    names(before),
  );
  assert.deepEqual(workflow.jobs.native!.needs, after.jobs.native!.needs);
  const readiness = workflow.jobs.mac_ready!;
  const outputs = parsedMapping(readiness.outputs, "Readiness outputs");
  assert.deepEqual(Object.keys(outputs).toSorted(), [
    "avrea_overflow",
    "r1",
    "r2",
    "r3",
    "r4",
    "r5",
    "r6",
    "r7",
    "r8",
  ]);
  const probe = readiness.steps.find((step) => step.id === "probe");
  assert.ok(probe);
  assert.equal(
    parsedMapping(probe.env, "Probe environment").OSEO_SELFHOSTED_LANES,
    8,
  );
  assert.match(String(probe.if), /github\.event_name == 'push'/);
  for (const [index, lane] of lanes.entries()) {
    for (const [position, job] of lane.entries()) {
      const actual = workflow.jobs[job.id]!;
      assert.equal(actual.name, job.name);
      if (index < 5) {
        assert.equal(selectHostedRunner(actual), job.os);
        // The head waits for the probe; the rest chain in lane order.
        assert.equal(
          actual.needs,
          position === 0 ? "mac_ready" : lane[position - 1]!.id,
        );
        continue;
      }
      assert.equal(
        actual["runs-on"],
        `\${{ fromJSON(needs.mac_ready.outputs.r${index - 4}` +
          ` || '"macos-15"') }}`,
      );
      assert.deepEqual(actual.needs, ["mac_ready"]);
      assert.equal(actual.if, `${fullRunGuard} && !cancelled()`);
    }
  }
});

/** The environment a Mac-lane property job carries, by lane output. */
function fallbackEnvironment(runnerOutput: string) {
  return {
    OSEO_PROPERTY_TIME_SCALE:
      `\${{ contains(needs.mac_ready.outputs.${runnerOutput},` +
      ` 'self-hosted') && '1' || '${hostedFallbackTimeScale}' }}`,
    MISE_DENO_VERSION:
      `\${{ contains(needs.mac_ready.outputs.${runnerOutput},` +
      " 'self-hosted') && '2.9.7' || '' }}",
  };
}

test("Mac-lane properties scope their deadline and Deno overrides", () => {
  // The scale restores the margin a Mac lane gives the fixed budgets, so
  // it must cover the family ratio the lane model converts walls with.
  assert.ok(Number.isSafeInteger(hostedFallbackTimeScale));
  assert.ok(hostedFallbackTimeScale >= 1);
  assert.ok(
    hostedFallbackTimeScale >= selfHostedFamilySpeedRatios["native support"]!,
  );
  const rendered = readFileSync(".github/workflows/main.yaml", "utf8");
  // SAFETY: jactionlint validates this generated workflow schema.
  const workflow = parse(rendered) as Workflow;
  const lanes = macosLanes(configuredSelfHostedLanes);
  let scaled = 0;
  for (const [index, lane] of lanes.entries()) {
    for (const job of lane) {
      const actual = workflow.jobs[job.id]!;
      if (index >= 5 && job.family === "native support") {
        assert.deepEqual(actual.env, fallbackEnvironment(`r${index - 4}`));
        scaled++;
        continue;
      }
      assert.deepEqual(actual.env, before.jobs[job.sourceId]!.env, job.id);
      // Own-key duration records pin the original limit for the aggregate
      // deadline check, and test262 and native fixtures run no property.
      if (
        ["own-key cases", "test262", "native", "reflect cases"].includes(
          job.family,
        )
      ) {
        assert.ok(
          !JSON.stringify(actual).includes("OSEO_PROPERTY_TIME_SCALE"),
          job.id,
        );
      }
    }
  }
  assert.ok(scaled > 0);
  assert.equal(
    scaled,
    lanes
      .slice(5)
      .flat()
      .filter((job) => job.family === "native support").length,
  );
  // Without a Mac lane every job keeps its normal limit and tool version.
  assert.ok(!generated.includes("OSEO_PROPERTY_TIME_SCALE: >-\n        $"));
  assert.ok(!generated.includes("MISE_DENO_VERSION:"));
  for (const job of macosJobs()) {
    assert.deepEqual(
      after.jobs[job.id]!.env,
      before.jobs[job.sourceId]!.env,
      job.id,
    );
  }
  // SAFETY: jactionlint validates this generated workflow schema.
  const one = parse(generateMacosWorkflow(template, 1)) as Workflow;
  for (const job of macosLanes(1)[5]!) {
    assert.deepEqual(
      one.jobs[job.id]!.env,
      job.family === "native support"
        ? fallbackEnvironment("r1")
        : before.jobs[job.sourceId]!.env,
      job.id,
    );
  }
  for (const line of rendered.split("\n")) {
    if (line.includes("OSEO_PROPERTY_TIME_SCALE") || line.includes("'1' ||")) {
      assert.ok(line.length <= 80, line);
    }
  }
});

function laneJob(family: string, name: string): MacosLaneJob {
  return {
    id: name,
    name,
    sourceId: name,
    matrix: {},
    os: "macos-15",
    seconds: 0,
    family,
  };
}

test("Mac lane overlap applies measured pair slowdowns", () => {
  const t262 = laneJob("test262", "t");
  const support = laneJob("native support", "n");
  const own = laneJob("own-key cases", "o");
  const costs = new Map([
    [t262, 100],
    [support, 300],
    [own, 50],
  ]);
  const seconds = (job: MacosLaneJob): number => costs.get(job)!;
  const probe = selfHostedProbeSeconds;
  // One lane is a plain sum after the readiness allowance.
  assert.deepEqual(selfHostedLaneEnds([[t262, own, support]], seconds), [
    probe + 450,
  ]);
  // Both lanes busy: each runs slower; the survivor then runs alone.
  const ends = selfHostedLaneEnds([[t262], [support]], seconds);
  const shared = 100 * selfHostedPairSlowdowns.test262!["native support"]!;
  const supportDone =
    shared / selfHostedPairSlowdowns["native support"]!.test262!;
  assert.ok(Math.abs(ends[0]! - (probe + shared)) < 1e-6);
  assert.ok(Math.abs(ends[1]! - (probe + shared + 300 - supportDone)) < 1e-6);
  assert.ok(ends[1]! > probe + 300);
  // An empty lane ends with the allowance and slows nothing.
  assert.deepEqual(selfHostedLaneEnds([[own], []], seconds), [
    probe + 50,
    probe,
  ]);
  assert.throws(
    () =>
      selfHostedLaneEnds(
        Array.from({ length: 9 }, () => [own]),
        seconds,
      ),
    /More than 8 Mac lanes/,
  );
  // Lanes three and four sit on the second Mac mini, so a job there neither
  // slows nor is slowed by the first machine's lanes.
  const paired = selfHostedLaneEnds([[t262], [support]], seconds);
  const split = selfHostedLaneEnds([[t262], [], [support], []], seconds);
  assert.ok(Math.abs(split[0]! - (probe + 100)) < 1e-6);
  assert.ok(Math.abs(split[2]! - (probe + 300)) < 1e-6);
  assert.ok(split[0]! < paired[0]! && split[2]! < paired[1]!);
  // Within the second machine the same factors still apply.
  assert.deepEqual(
    selfHostedLaneEnds([[], [], [t262], [support]], seconds).slice(2),
    paired,
  );
  // The rented fourth machine reuses the pair factors without competing
  // with any owned machine. All four pairs advance independently.
  const allMachines = selfHostedLaneEnds(
    Array.from({ length: 8 }, (_, index) =>
      index % 2 === 0 ? [t262] : [support],
    ),
    seconds,
  );
  assert.deepEqual(allMachines, Array.from({ length: 4 }, () => paired).flat());
  // Both machines busy at once: each pair advances exactly as it would
  // alone, so four lanes are two independent two-lane simulations.
  const both = selfHostedLaneEnds(
    [[t262], [support], [t262], [support]],
    seconds,
  );
  for (const [offset, end] of both.entries()) {
    assert.ok(Math.abs(end - paired[offset % 2]!) < 1e-6, `lane ${offset}`);
  }
  for (const [family, partners] of Object.entries(selfHostedPairSlowdowns)) {
    for (const partner of Object.keys(selfHostedPairSlowdowns)) {
      const factor = partners[partner];
      assert.ok(factor != null && factor >= 1 && factor < 2, family);
    }
  }
});

test("four Mac lanes shorten the derived makespan in every attempt", () => {
  const directory = "docs/evidence/u25/model";
  const attempts = readdirSync(directory)
    .filter((name) => /^jobs-\d+-\d+\.tsv$/.test(name))
    .toSorted()
    .map((name) =>
      parseAttempt(name, readFileSync(join(directory, name), "utf8")),
    );
  assert.equal(attempts.length, 10);
  const report = macosLaneReport(attempts);
  const rows = report
    .split("\n")
    .filter((line) => line.startsWith("jobs-"))
    .map((line) => line.split("\t").slice(1).map(Number));
  assert.equal(rows.length, 10);
  for (const [one, two] of rows) assert.ok(two! < one!, report);
  assert.match(report, /^Range\t[\d.]+-[\d.]+\t[\d.]+-[\d.]+$/m);
  const ends = [1, 2, configuredSelfHostedLanes].map((count) =>
    Math.max(...macosLaneEnds(macosLanes(count))),
  );
  // Every added machine shortens the makespan, so the configured count is
  // better than the one-lane and the single-machine arrangements.
  assert.ok(ends[1]! < ends[0]!);
  assert.ok(ends[2]! < ends[1]!);
  assert.throws(
    () => parseAttempt("bad", "name\trunner\tnot-a-date\talso-not\n"),
    /Invalid job wall/,
  );
  assert.throws(() => parseAttempt("bad", "name only\n"), /Malformed/);
});

interface FakeRunner {
  readonly name: string;
  readonly status: string;
  /** A string or a missing value stands in for a malformed API body. */
  readonly busy?: boolean | string;
  readonly labels?: readonly { readonly name?: string }[] | undefined;
}

const twoRunners: readonly FakeRunner[] = [
  {
    name: "oseo-mac-1",
    status: "online",
    busy: false,
    labels: [{ name: "self-hosted" }, { name: "oseo-mac-1" }],
  },
  {
    name: "oseo-mac-2",
    status: "online",
    busy: false,
    labels: [{ name: "self-hosted" }, { name: "oseo-mac-2" }],
  },
];

const allRunners: readonly FakeRunner[] = selfHostedLaneLabels.map((label) => ({
  name: label,
  status: "online",
  busy: false,
  labels: [{ name: "self-hosted" }, { name: label }],
}));
const fourRunners = allRunners.slice(0, 4);

const twoLaneEnv = {
  OSEO_SELFHOSTED_LANES: "2",
  OSEO_SELFHOSTED_ENABLED: "true",
  OSEO_EVENT: "push",
  OSEO_REPOSITORY: "dahlia/oseo",
  OSEO_RUNNER_STATUS_TOKEN: "test-token",
  OSEO_WORKFLOW_TOKEN: "workflow-token",
};
const hostedSelection = '"macos-15"';
const mac1 = '["self-hosted","macOS","ARM64","oseo-mac-1"]';
const mac2 = '["self-hosted","macOS","ARM64","oseo-mac-2"]';

test("Avrea overflow needs backlog and no idle own lane", async () => {
  const env = {
    ...twoLaneEnv,
    OSEO_AVREA_MAC_MODE: "auto",
    GITHUB_REF_TYPE: "branch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "5",
  };
  const [first, second] = twoRunners;
  const busy = { ...first!, busy: true };
  const offline = { ...second!, status: "offline" };
  const stock = { id: 31, status: "queued", labels: ["macos-latest"] };
  const prior = {
    id: 7,
    status: "in_progress",
    createdAt: "2026-11-19T10:00:00Z",
    jobs: [stock, { id: 32, status: "in_progress", labels: ["oseo-mac-1"] }],
  } as const;
  const current = {
    id: 5,
    status: "in_progress",
    createdAt: "2026-11-19T10:00:01Z",
    jobs: [stock],
  } as const;
  const state = { runners: [busy, offline], runs: [prior, current] };
  const probe = (
    changes: FakeActions,
    envChanges: Readonly<Record<string, string | undefined>> = {},
  ) =>
    runnerRouting(
      { ...env, ...envChanges },
      fakeActionsApi(() => changes),
      noSleep,
    );

  assert.deepEqual(await probe(state), {
    selections: [mac1, hostedSelection],
    avreaOverflow: true,
  });
  assert.deepEqual(await probe({ ...state, runners: [] }), {
    selections: [hostedSelection, hostedSelection],
    avreaOverflow: true,
  });
  assert.deepEqual(await probe({ ...state, runners: [], runnerTotal: 1 }), {
    selections: [hostedSelection, hostedSelection],
    avreaOverflow: false,
  });
  assert.deepEqual(await probe({ ...state, inProgressTotal: 3 }), {
    selections: [mac1, hostedSelection],
    avreaOverflow: false,
  });
  assert.deepEqual(await probe({ ...state, runners: [busy, second!] }), {
    selections: [mac1, mac2],
    avreaOverflow: false,
  });
  await Promise.all(
    [
      { ...stock, status: "in_progress" },
      { ...stock, labels: [] },
      { ...stock, labels: ["avrea-macos-26-8-vcpu"] },
      { ...stock, labels: ["self-hosted", "macos-latest"] },
      { ...stock, labels: ["oseo-mac-2"] },
      { ...stock, labels: ["ubuntu-latest"] },
    ].map(async (uncounted) => {
      const ignored = { ...prior, jobs: [uncounted, prior.jobs[1]] };
      const result = await probe({ ...state, runs: [ignored, current] });
      assert.equal(result.avreaOverflow, false, JSON.stringify(uncounted));
    }),
  );
  await Promise.all(
    [
      undefined,
      "invalid",
      "2026-11-19",
      "2026-11-19T10:00:00",
      "2026-09-31T10:00:00Z",
      current.createdAt,
      "2026-11-19T10:00:02Z",
    ].map(async (createdAt) => {
      const unordered = { ...prior, createdAt };
      const result = await probe({ ...state, runs: [unordered, current] });
      assert.equal(result.avreaOverflow, false, createdAt);
    }),
  );
  assert.equal((await probe({ ...state, runs: [prior] })).avreaOverflow, false);
  await Promise.all(
    [
      [offline, offline],
      [{ ...offline, labels: undefined }],
      [{ ...second!, busy: "invalid" }],
      [{ ...offline, labels: [{}] }],
      [{ ...second!, labels: [{ name: "OSEO-MAC-2" }] }],
    ].map(async (runners) => {
      const result = await probe({ ...state, runners: [busy, ...runners] });
      assert.deepEqual(result, {
        selections: [mac1, hostedSelection],
        avreaOverflow: false,
      });
    }),
  );
  const disabled = await Promise.all(
    [
      { OSEO_AVREA_MAC_MODE: "off" },
      { GITHUB_RUN_ID: "invalid" },
      { GITHUB_REF_TYPE: "tag" },
      { GITHUB_REF: "refs/heads/release-rehearsal" },
    ].map((changes) => probe(state, changes)),
  );
  for (const result of disabled) {
    assert.deepEqual(result, {
      selections: [mac1, hostedSelection],
      avreaOverflow: false,
    });
  }
  assert.deepEqual(await runnerRouting(env, unavailableRunnerApi), {
    selections: [hostedSelection, hostedSelection],
    avreaOverflow: false,
  });

  const stuck = queuedLaneJob(33, "queued", 1);
  await Promise.all(
    [true, false].map(async (backlogPersists) => {
      let waits = 0;
      const result = await runnerRouting(
        env,
        fakeActionsApi((observation) => ({
          runners: [first!, offline],
          runs: [
            {
              ...prior,
              jobs:
                observation === 0 || backlogPersists ? [stuck, stock] : [stuck],
            },
            current,
          ],
        })),
        {
          sleep: async () => {
            waits++;
          },
        },
      );
      assert.equal(waits, 1);
      assert.deepEqual(result, {
        selections: [hostedSelection, hostedSelection],
        avreaOverflow: backlogPersists,
      });
    }),
  );
  const completedOwnJob = queuedLaneJob(34, "completed", 1);
  let waits = 0;
  const incompleteQueue = await runnerRouting(
    env,
    fakeActionsApi((observation) => ({
      runners: [first!, offline],
      runs: [
        {
          ...prior,
          jobTotal: 3,
          jobs:
            observation === 0
              ? [stuck, stock]
              : [stuck, stock, completedOwnJob],
        },
        current,
      ],
    })),
    {
      sleep: async () => {
        waits++;
      },
    },
  );
  assert.equal(waits, 1);
  assert.deepEqual(incompleteQueue, {
    selections: [hostedSelection, hostedSelection],
    avreaOverflow: false,
  });
});

test("availability decides each Mac lane independently", async () => {
  const env = twoLaneEnv;
  const hosted = hostedSelection;
  const select = (
    runners: readonly FakeRunner[],
    changes: Readonly<Record<string, string>> = {},
  ) =>
    runnerSelections(
      { ...env, ...changes },
      fakeActionsApi(() => ({ runners })),
      noSleep,
    );
  assert.deepEqual(await select(twoRunners), [mac1, mac2]);
  assert.deepEqual(await select(twoRunners, { OSEO_SELFHOSTED_LANES: "1" }), [
    mac1,
  ]);
  const [first, second] = twoRunners;
  assert.deepEqual(await select([first!, { ...second!, status: "offline" }]), [
    mac1,
    hosted,
  ]);
  // A busy lane with its job running queues the new run's jobs behind it.
  assert.deepEqual(
    await runnerSelections(
      env,
      fakeActionsApi(() => ({
        runners: [{ ...first!, busy: true }, second!],
        runs: [
          {
            id: 7,
            status: "in_progress",
            jobs: [
              { id: 70, status: "in_progress", labels: ["oseo-mac-1"] },
              { id: 71, status: "queued", labels: ["oseo-mac-1"] },
            ],
          },
        ],
      })),
      noSleep,
    ),
    [mac1, mac2],
  );
  assert.deepEqual(await select([first!]), [mac1, hosted]);
  // A second carrier of a label makes that lane's routing ambiguous.
  assert.deepEqual(
    await select([...twoRunners, { ...second!, name: "spare" }]),
    [mac1, hosted],
  );
  // One runner carrying both lane labels could take both lanes' jobs.
  assert.deepEqual(
    await select([
      {
        ...first!,
        labels: [{ name: "oseo-mac-1" }, { name: "oseo-mac-2" }],
      },
    ]),
    [hosted, hosted],
  );
  // A lane needs its runner's name to equal its label.
  assert.deepEqual(await select([first!, { ...second!, name: "oseo-mac-3" }]), [
    mac1,
    hosted,
  ]);
  assert.deepEqual(await select(twoRunners, { OSEO_EVENT: "pull_request" }), [
    hosted,
    hosted,
  ]);
  assert.deepEqual(
    await runnerSelections(env, async () => {
      throw new Error("offline");
    }),
    [hosted, hosted],
  );
  await Promise.all(
    ["0", "9", "1.5", ""].map((lanes) =>
      assert.rejects(
        select(twoRunners, { OSEO_SELFHOSTED_LANES: lanes }),
        /must be 1 to 8/,
      ),
    ),
  );
});

function queuedLaneJob(id: number, status: string, lane: number): FakeJob {
  return {
    id,
    status,
    labels: ["self-hosted", "macOS", "ARM64", selfHostedLaneLabels[lane - 1]!],
  };
}

/** One probe observation of a usable lane, for the wedge rule alone. */
function laneObservation(
  busy: boolean,
  queued: readonly number[],
  running: readonly number[],
): LaneObservation {
  return {
    usable: true,
    busy,
    queued: new Set(queued),
    running: new Set(running),
  };
}

test("a wedged lane goes hosted while a busy lane queues", async () => {
  const [first, second] = twoRunners;
  const stale = queuedLaneJob(100, "queued", 1);
  // An idle runner beside a job queued for its label, in both observations
  // two minutes apart, is not taking work: that lane goes hosted alone.
  let waited: number[] = [];
  const options = {
    recheckDelayMilliseconds: 120_000,
    sleep: async (milliseconds: number) => {
      waited.push(milliseconds);
    },
  };
  const calls: string[] = [];
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi(
        () => ({
          runners: twoRunners,
          runs: [{ id: 1, status: "queued", jobs: [stale] }],
        }),
        calls,
      ),
      options,
    ),
    [hostedSelection, mac2],
  );
  assert.deepEqual(waited, [120_000]);
  // Runs listed as queued and as in progress are both scanned, and the
  // second observation reads runners and jobs again.
  assert.equal(
    calls.filter((url) => url.includes("/actions/runners?")).length,
    2,
  );
  for (const status of ["queued", "in_progress"]) {
    assert.equal(
      calls.filter((url) => url.includes(`/actions/runs?status=${status}&`))
        .length,
      2,
    );
  }
  assert.equal(calls.filter((url) => url.includes("/runs/1/jobs?")).length, 2);
  // A handover: the job the first observation saw queued is running by the
  // second, so the lane is working and keeps its jobs.
  waited = [];
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi((observation) => ({
        runners:
          observation === 0 ? twoRunners : [{ ...first!, busy: true }, second!],
        runs: [
          {
            id: 1,
            status: "in_progress",
            jobs: [
              observation === 0 ? stale : { ...stale, status: "in_progress" },
            ],
          },
        ],
      })),
      options,
    ),
    [mac1, mac2],
  );
  assert.deepEqual(waited, [120_000]);
  // A different job queued by the second observation is not the same wait.
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi((observation) => ({
        runners: twoRunners,
        runs: [
          {
            id: 1,
            status: "in_progress",
            jobs: [observation === 0 ? stale : queuedLaneJob(101, "queued", 1)],
          },
        ],
      })),
      options,
    ),
    [mac1, mac2],
  );
  // A runner busy in both observations with no running job of its label
  // holds its queue as well; one such observation is only a handover.
  waited = [];
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi(() => ({
        runners: [first!, { ...second!, busy: true }],
        runs: [
          {
            id: 2,
            status: "in_progress",
            jobs: [queuedLaneJob(200, "queued", 2)],
          },
        ],
      })),
      options,
    ),
    [mac1, hostedSelection],
  );
  assert.deepEqual(waited, [120_000]);
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi((observation) => ({
        runners: [first!, { ...second!, busy: true }],
        runs: [
          {
            id: 2,
            status: "in_progress",
            jobs: [
              queuedLaneJob(
                200,
                observation === 0 ? "queued" : "in_progress",
                2,
              ),
            ],
          },
        ],
      })),
      options,
    ),
    [mac1, mac2],
  );
  // Jobs of the other lane's label never count against this lane.
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi(() => ({
        runners: [first!, { ...second!, busy: true }],
        runs: [
          {
            id: 3,
            status: "in_progress",
            jobs: [
              queuedLaneJob(300, "in_progress", 2),
              queuedLaneJob(301, "queued", 2),
            ],
          },
        ],
      })),
      noSleep,
    ),
    [mac1, mac2],
  );
  // A lane that went offline between observations is hosted regardless.
  assert.deepEqual(
    await runnerSelections(
      twoLaneEnv,
      fakeActionsApi((observation) => ({
        runners: [
          observation === 0 ? first! : { ...first!, status: "offline" },
          second!,
        ],
        runs: [{ id: 1, status: "queued", jobs: [stale] }],
      })),
      options,
    ),
    [hostedSelection, mac2],
  );
  assert.equal(
    wedged(laneObservation(false, [1], []), laneObservation(false, [1], [])),
    true,
  );
  assert.equal(
    wedged(laneObservation(false, [1], []), laneObservation(false, [2], [])),
    false,
  );
  // A queue that lost a job between the observations advanced.
  assert.equal(
    wedged(laneObservation(false, [1, 2], []), laneObservation(false, [2], [])),
    false,
  );
  assert.equal(
    wedged(
      laneObservation(false, [1, 2], []),
      laneObservation(false, [1, 2, 3], []),
    ),
    true,
  );
  assert.equal(
    wedged(laneObservation(false, [], []), laneObservation(false, [], [])),
    false,
  );
  assert.equal(
    wedged(laneObservation(true, [1], []), laneObservation(true, [1], [])),
    true,
  );
  assert.equal(
    wedged(laneObservation(true, [1], []), laneObservation(true, [1], [1])),
    false,
  );
  assert.equal(
    wedged(laneObservation(false, [1], []), laneObservation(true, [], [1])),
    false,
  );
  assert.equal(
    wedged(laneObservation(true, [1], []), laneObservation(false, [1], [])),
    false,
  );
});

test(
  "Mac installer keeps the oseo-mac-1 plist and names each runner",
  {
    skip: process.platform === "win32" ? "requires Bash" : false,
  },
  () => {
    const installer = "tools/selfhosted-mac/install-service.sh";
    const runners = [
      { label: undefined, fixture: "oseo-mac-1", user: "oseo-runner" },
      { label: "oseo-mac-2", fixture: "oseo-mac-2", user: "oseo-runner2" },
      { label: "oseo-mac-3", fixture: "oseo-mac-3", user: "oseo-runner3" },
      { label: "oseo-mac-4", fixture: "oseo-mac-4", user: "oseo-runner4" },
      { label: "oseo-mac-5", fixture: "oseo-mac-5", user: "oseo-runner5" },
      { label: "oseo-mac-6", fixture: "oseo-mac-6", user: "oseo-runner6" },
      { label: "oseo-macrun-1", fixture: "oseo-macrun-1", user: "oseo-runner" },
      {
        label: "oseo-macrun-2",
        fixture: "oseo-macrun-2",
        user: "oseo-runner2",
      },
    ];
    for (const { label, fixture, user } of runners) {
      const inherited = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) =>
            key !== "OSEO_RUNNER_LABEL" && key !== "OSEO_ZIG_CACHE_CAP_GIB",
        ),
      );
      const base = {
        ...inherited,
        OSEO_RUNNER_ROOT: `/Users/${user}/actions-runner`,
        OSEO_RUNNER_USER: user,
        OSEO_RUNNER_HOME: `/Users/${user}`,
      };
      // The default runner is selected by leaving the label unset.
      const env = label == null ? base : { ...base, OSEO_RUNNER_LABEL: label };
      const printed = spawnSync("bash", [installer, "--print-plist"], {
        env,
      });
      assert.equal(printed.status, 0, printed.stderr.toString());
      assert.equal(
        printed.stdout.toString(),
        readFileSync(`tests/fixtures/selfhosted-mac/${fixture}.plist`, "utf8"),
      );
      const dry = spawnSync("bash", [installer, "--dry-run"], {
        encoding: "utf8",
        env,
      });
      assert.match(
        dry.stdout,
        new RegExp(`org\\.oseo\\.runner\\.${fixture}\\.plist for ${user}`),
      );
      if (process.platform !== "darwin") {
        const health = spawnSync("bash", ["tools/selfhosted-mac/health.sh"], {
          encoding: "utf8",
          env,
        });
        assert.equal(health.status, 2);
        assert.match(health.stderr, /macOS required/u);
      }
    }
    for (const invalid of [
      "oseo-mac-0",
      "oseo-mac-7",
      "oseo-mac-8",
      "oseo-macrun-0",
      "oseo-macrun-3",
      "oseo-macrun-1 ",
      "oseo-macrun-1\nx",
      "oseo-mac-1 ",
      "x",
    ]) {
      const env = {
        ...process.env,
        OSEO_RUNNER_ROOT: "/tmp/oseo-runner",
        OSEO_RUNNER_USER: "oseo-runner",
        OSEO_RUNNER_HOME: "/tmp",
        OSEO_RUNNER_LABEL: invalid,
      };
      for (const args of [
        [installer, "--dry-run"],
        [installer, "--print-plist"],
        ["tools/selfhosted-mac/health.sh"],
      ]) {
        const rejected = spawnSync("bash", args, { encoding: "utf8", env });
        assert.equal(rejected.status, 2, `${invalid}: ${args.join(" ")}`);
        assert.match(rejected.stderr, /must be listed in lane-labels.txt/u);
      }
    }
  },
);

test("macOS extended shard one contains own-keys", () => {
  const files = readdirSync("tests/property")
    .filter((name) => name.endsWith(".property.test.ts"))
    .map((name) => `tests/property/${name}`);
  assert.ok(
    selectNativeTestShard(files, { index: 1, total: 12 }, "darwin").includes(
      "tests/property/m5-object-own-keys.property.test.ts",
    ),
  );
});

test(
  "Mac cleanup clears job files but preserves listener IPC",
  {
    skip: process.platform === "win32" ? "requires Bash" : false,
  },
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "oseo-mac-cleanup-")));
    try {
      const runner = join(root, "runner");
      const bin = join(root, "bin");
      const checkout = join(runner, "_work", "oseo", "oseo");
      const actions = join(runner, "_work", "_actions");
      const temp = join(runner, "_work", "_temp");
      mkdirSync(checkout, { recursive: true });
      mkdirSync(actions);
      mkdirSync(temp);
      mkdirSync(join(runner, "oseo-temp"));
      mkdirSync(bin);
      writeFileSync(join(runner, ".runner"), "registered");
      writeFileSync(join(checkout, "stale"), "stale");
      writeFileSync(join(actions, "action.yml"), "prepared");
      writeFileSync(join(temp, "event.json"), "prepared");
      writeFileSync(join(temp, "duration.json"), "stale");
      writeFileSync(join(runner, "oseo-temp", "listener.pipe"), "live");
      const uname = join(bin, "uname");
      writeFileSync(uname, "#!/bin/sh\necho Darwin\n");
      chmodSync(uname, 0o700);
      const df = join(bin, "df");
      writeFileSync(
        df,
        "#!/bin/sh\n" +
          "echo 'Filesystem Blocks Used Available'\n" +
          "echo 'disk 1 1 50000000'\n",
      );
      chmodSync(df, 0o700);
      const env = {
        ...process.env,
        HOME: root,
        OSEO_RUNNER_ROOT: runner,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      };
      const cleanup = "tools/selfhosted-mac/cleanup.sh";
      symlinkSync(runner, join(root, "linked-root"));
      symlinkSync(root, join(root, "linked-parent"));
      for (const linkedRoot of [
        join(root, "linked-root"),
        join(root, "linked-parent", "runner"),
      ]) {
        const linked = spawnSync("/bin/bash", [cleanup, "started"], {
          env: { ...env, OSEO_RUNNER_ROOT: linkedRoot },
        });
        assert.equal(linked.status, 2);
        assert.match(String(linked.stderr), /linked runner root/u);
        assert.ok(existsSync(join(checkout, "stale")));
      }
      const patternRoot = join(root, "a?c");
      const patternCheckout = join(patternRoot, "_work", "oseo", "oseo");
      mkdirSync(patternCheckout, { recursive: true });
      writeFileSync(join(patternRoot, ".runner"), "registered");
      writeFileSync(join(patternCheckout, "stale"), "stale");
      symlinkSync(patternRoot, join(root, "abc"));
      const patternLink = spawnSync("/bin/bash", [cleanup, "started"], {
        env: { ...env, OSEO_RUNNER_ROOT: join(root, "abc") },
      });
      assert.equal(patternLink.status, 2);
      assert.match(String(patternLink.stderr), /linked runner root/u);
      assert.ok(existsSync(join(patternCheckout, "stale")));
      const parentTraversal = spawnSync("/bin/bash", [cleanup, "started"], {
        env: { ...env, OSEO_RUNNER_ROOT: `${runner}/../runner` },
      });
      assert.equal(parentTraversal.status, 2);
      assert.match(String(parentTraversal.stderr), /linked runner root/u);
      assert.ok(existsSync(join(checkout, "stale")));
      const started = spawnSync("/bin/bash", [cleanup, "started"], { env });
      assert.equal(started.status, 0, String(started.stderr));
      assert.ok(!existsSync(join(checkout, "stale")));
      assert.ok(existsSync(join(actions, "action.yml")));
      assert.ok(existsSync(join(temp, "event.json")));
      assert.ok(!existsSync(join(temp, "duration.json")));
      const completed = spawnSync("/bin/bash", [cleanup, "completed"], { env });
      assert.equal(completed.status, 0, String(completed.stderr));
      assert.ok(!existsSync(actions));
      assert.ok(!existsSync(join(runner, "_work", "oseo")));
      assert.ok(existsSync(temp));
      assert.ok(!existsSync(join(temp, "event.json")));
      assert.ok(existsSync(join(runner, "oseo-temp", "listener.pipe")));
      assert.ok(existsSync(join(runner, ".runner")));
      const trailingSlash = spawnSync("/bin/bash", [cleanup, "started"], {
        env: { ...env, OSEO_RUNNER_ROOT: `${runner}/` },
      });
      assert.equal(trailingSlash.status, 0, String(trailingSlash.stderr));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "Mac cleanup refuses a linked Zig cache parent",
  {
    skip: process.platform === "win32" ? "requires Bash" : false,
  },
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "oseo-mac-cache-")));
    const external = realpathSync(
      mkdtempSync(join(tmpdir(), "oseo-mac-external-")),
    );
    try {
      const runner = join(root, "runner");
      const bin = join(root, "bin");
      mkdirSync(runner);
      mkdirSync(bin);
      writeFileSync(join(runner, ".runner"), "registered");
      for (const [name, body] of [
        ["uname", "#!/bin/sh\necho Darwin\n"],
        ["id", '#!/bin/sh\n[ "$*" = "-un" ] || exit 1\necho oseo-runner\n'],
        [
          "dscl",
          [
            "#!/bin/sh\n",
            '[ "$*" = ". -read /Users/oseo-runner NFSHomeDirectory" ]',
            " || exit 1\n",
            '[ -n "$OSEO_TEST_ACCOUNT_HOME" ] || exit 1\n',
            `printf 'NFSHomeDirectory: %s\\n' "$OSEO_TEST_ACCOUNT_HOME"\n`,
          ].join(""),
        ],
        [
          "df",
          "#!/bin/sh\n" +
            "echo 'Filesystem Blocks Used Available'\n" +
            "echo 'disk 1 1 100'\n",
        ],
      ] as const) {
        const executable = join(bin, name);
        writeFileSync(executable, body);
        chmodSync(executable, 0o700);
      }
      mkdirSync(join(external, "zig"));
      const externalMarker = join(external, "zig", "keep");
      writeFileSync(externalMarker, "keep");
      symlinkSync(external, join(root, ".cache"));
      const env = {
        ...process.env,
        HOME: root,
        OSEO_TEST_ACCOUNT_HOME: root,
        OSEO_RUNNER_ROOT: runner,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      };
      const cleanup = "tools/selfhosted-mac/cleanup.sh";
      const linked = spawnSync("/bin/bash", [cleanup, "completed"], { env });
      assert.equal(linked.status, 0, String(linked.stderr));
      assert.ok(existsSync(externalMarker));
      assert.doesNotMatch(String(linked.stdout), /Pruned Zig cache/u);
      assert.match(String(linked.stderr), /unsafe home or cache path/u);
      const externalCache = join(external, ".cache", "zig");
      mkdirSync(externalCache, { recursive: true });
      const linkedHomeMarker = join(externalCache, "keep-home");
      writeFileSync(linkedHomeMarker, "keep");
      const linkedHome = join(root, "linked-home");
      symlinkSync(external, linkedHome);
      const homeResult = spawnSync("/bin/bash", [cleanup, "completed"], {
        env: {
          ...env,
          HOME: linkedHome,
          OSEO_TEST_ACCOUNT_HOME: external,
        },
      });
      assert.equal(homeResult.status, 0, String(homeResult.stderr));
      assert.ok(existsSync(linkedHomeMarker));
      assert.doesNotMatch(String(homeResult.stdout), /Pruned Zig cache/u);
      assert.match(String(homeResult.stderr), /unsafe home or cache path/u);
      const linkedAccountHome = spawnSync("/bin/bash", [cleanup, "completed"], {
        env: { ...env, OSEO_TEST_ACCOUNT_HOME: linkedHome },
      });
      assert.equal(
        linkedAccountHome.status,
        0,
        String(linkedAccountHome.stderr),
      );
      assert.match(
        String(linkedAccountHome.stderr),
        /account home unavailable or linked/u,
      );
      rmSync(join(root, ".cache"));
      const localCache = join(root, ".cache", "zig");
      mkdirSync(localCache, { recursive: true });
      writeFileSync(join(localCache, "prune"), "prune");
      const local = spawnSync("/bin/bash", [cleanup, "completed"], { env });
      assert.equal(local.status, 0, String(local.stderr));
      assert.ok(!existsSync(localCache));
      assert.match(String(local.stdout), /Pruned Zig cache/u);
      mkdirSync(localCache);
      writeFileSync(join(localCache, "prune-again"), "prune");
      const trailingHome = spawnSync("/bin/bash", [cleanup, "completed"], {
        env: { ...env, HOME: `${root}/` },
      });
      assert.equal(trailingHome.status, 0, String(trailingHome.stderr));
      assert.ok(!existsSync(localCache));
      mkdirSync(localCache);
      writeFileSync(join(localCache, "keep-account"), "keep");
      const otherHome = join(root, "other-home");
      const otherCache = join(otherHome, ".cache", "zig");
      mkdirSync(otherCache, { recursive: true });
      writeFileSync(join(otherCache, "prune"), "prune");
      const mismatched = spawnSync("/bin/bash", [cleanup, "completed"], {
        env: { ...env, HOME: otherHome },
      });
      assert.equal(mismatched.status, 0, String(mismatched.stderr));
      assert.ok(existsSync(otherCache));
      assert.ok(existsSync(join(localCache, "keep-account")));
      assert.match(String(mismatched.stderr), /unsafe home or cache path/u);
      const noAccountHome = spawnSync("/bin/bash", [cleanup, "completed"], {
        env: { ...env, OSEO_TEST_ACCOUNT_HOME: "" },
      });
      assert.equal(noAccountHome.status, 0, String(noAccountHome.stderr));
      assert.ok(existsSync(join(localCache, "keep-account")));
      assert.match(String(noAccountHome.stderr), /account home unavailable/u);
      const matchingAccountHome = spawnSync(
        "/bin/bash",
        [cleanup, "completed"],
        {
          env: {
            ...env,
            HOME: otherHome,
            OSEO_TEST_ACCOUNT_HOME: otherHome,
          },
        },
      );
      assert.equal(
        matchingAccountHome.status,
        0,
        String(matchingAccountHome.stderr),
      );
      assert.ok(!existsSync(otherCache));
      mkdirSync(otherCache);
      writeFileSync(join(otherCache, "keep-on-error"), "keep");
      const failingRm = join(bin, "rm");
      writeFileSync(failingRm, "#!/bin/sh\nexit 1\n");
      chmodSync(failingRm, 0o700);
      const removalFailure = spawnSync("/bin/bash", [cleanup, "completed"], {
        env: {
          ...env,
          HOME: otherHome,
          OSEO_TEST_ACCOUNT_HOME: otherHome,
        },
      });
      assert.equal(removalFailure.status, 0, String(removalFailure.stderr));
      assert.ok(existsSync(join(otherCache, "keep-on-error")));
      assert.match(String(removalFailure.stderr), /removal failed/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(external, { recursive: true, force: true });
    }
  },
);

test(
  "Mac cleanup caps the account Zig cache by size",
  {
    skip: process.platform === "win32" ? "requires Bash" : false,
  },
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "oseo-mac-cap-")));
    const external = realpathSync(
      mkdtempSync(join(tmpdir(), "oseo-mac-cap-external-")),
    );
    try {
      const runner = join(root, "runner");
      const bin = join(root, "bin");
      const duLog = join(root, "du.log");
      mkdirSync(runner);
      mkdirSync(bin);
      writeFileSync(join(runner, ".runner"), "registered");
      for (const [name, body] of [
        ["uname", "#!/bin/sh\necho Darwin\n"],
        ["id", '#!/bin/sh\n[ "$*" = "-un" ] || exit 1\necho oseo-runner\n'],
        [
          "dscl",
          "#!/bin/sh\n" +
            `printf 'NFSHomeDirectory: %s\\n' "$OSEO_TEST_ACCOUNT_HOME"\n`,
        ],
        [
          "df",
          "#!/bin/sh\n" +
            "echo 'Filesystem Blocks Used Available'\n" +
            'echo "disk 1 1 $OSEO_TEST_FREE_KIB"\n',
        ],
        [
          "du",
          [
            "#!/bin/sh\n",
            `printf '%s %s\\n' "$PWD" "$*" >> "$OSEO_TEST_DU_LOG"\n`,
            '[ "$OSEO_TEST_DU_KIB" = fail ] && exit 1\n',
            '[ -n "$OSEO_TEST_DU_KIB" ] || exec /usr/bin/du "$@"\n',
            `printf '%s\\tzig\\n' "$OSEO_TEST_DU_KIB"\n`,
          ].join(""),
        ],
      ] as const) {
        const executable = join(bin, name);
        writeFileSync(executable, body);
        chmodSync(executable, 0o700);
      }
      const cacheParent = join(root, ".cache");
      const cache = join(cacheParent, "zig");
      const marker = join(cache, "entry");
      const fillCache = () => {
        mkdirSync(cache, { recursive: true });
        writeFileSync(marker, "entry");
      };
      const env = {
        ...process.env,
        HOME: root,
        OSEO_TEST_ACCOUNT_HOME: root,
        OSEO_TEST_DU_LOG: duLog,
        OSEO_TEST_FREE_KIB: "100000000",
        OSEO_RUNNER_ROOT: runner,
        OSEO_ZIG_CACHE_CAP_GIB: "2",
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      };
      const cleanup = "tools/selfhosted-mac/cleanup.sh";
      const run = (
        phase: string,
        overrides: Readonly<Record<string, string>>,
      ) => {
        rmSync(duLog, { force: true });
        const result = spawnSync("/bin/bash", [cleanup, phase], {
          encoding: "utf8",
          env: { ...env, ...overrides },
        });
        assert.equal(result.status, 0, result.stderr);
        const duCalls = existsSync(duLog)
          ? readFileSync(duLog, "utf8").trim().split("\n")
          : [];
        return { ...result, duCalls };
      };

      fillCache();
      const real = run("started", {});
      assert.ok(existsSync(marker));
      assert.deepEqual(real.duCalls, [`${cacheParent} -skPx zig`]);
      assert.doesNotMatch(real.stdout, /Pruned Zig cache/u);
      assert.equal(real.stderr, "");

      const atCap = run("completed", { OSEO_TEST_DU_KIB: "2097152" });
      assert.ok(existsSync(marker));
      assert.doesNotMatch(atCap.stdout, /Pruned Zig cache/u);

      for (const phase of ["started", "completed"]) {
        fillCache();
        const over = run(phase, { OSEO_TEST_DU_KIB: "2097153" });
        assert.ok(!existsSync(cache));
        assert.ok(existsSync(cacheParent));
        assert.match(
          over.stdout,
          /Pruned Zig cache because it exceeded the 2 GiB cap/u,
        );
      }

      fillCache();
      const defaultCap = run("completed", {
        OSEO_TEST_DU_KIB: String(30 * 1048576),
        OSEO_ZIG_CACHE_CAP_GIB: "",
      });
      assert.ok(existsSync(marker));
      assert.doesNotMatch(defaultCap.stdout, /Pruned Zig cache/u);
      for (const invalid of ["0", "-1", "1.5", "30GiB", "39", "100"]) {
        fillCache();
        const result = run("completed", {
          OSEO_TEST_DU_KIB: String(30 * 1048576 + 1),
          OSEO_ZIG_CACHE_CAP_GIB: invalid,
        });
        assert.match(result.stderr, /using the 30 GiB default/u);
        assert.match(result.stdout, /exceeded the 30 GiB cap/u);
        assert.ok(!existsSync(cache));
      }

      fillCache();
      const failed = run("completed", { OSEO_TEST_DU_KIB: "fail" });
      assert.ok(existsSync(marker));
      assert.match(failed.stderr, /size measurement failed/u);

      const lowFree = run("completed", {
        OSEO_TEST_DU_KIB: "1",
        OSEO_TEST_FREE_KIB: "100",
      });
      assert.ok(!existsSync(cache));
      assert.deepEqual(lowFree.duCalls, []);
      assert.match(
        lowFree.stdout,
        /Pruned Zig cache because free disk fell below 40 GiB/u,
      );

      const externalCache = join(external, "zig");
      const externalMarker = join(externalCache, "keep");
      mkdirSync(externalCache);
      writeFileSync(externalMarker, "keep");
      symlinkSync(externalCache, cache);
      const linkedCache = run("completed", { OSEO_TEST_DU_KIB: "9999999999" });
      assert.ok(existsSync(externalMarker));
      assert.deepEqual(linkedCache.duCalls, []);
      assert.match(linkedCache.stderr, /unsafe home or cache path/u);
      rmSync(cache);

      rmSync(cacheParent, { recursive: true });
      symlinkSync(external, cacheParent);
      const linkedParent = run("completed", {
        OSEO_TEST_DU_KIB: "9999999999",
      });
      assert.ok(existsSync(externalMarker));
      assert.deepEqual(linkedParent.duCalls, []);
      assert.match(linkedParent.stderr, /unsafe home or cache path/u);
      rmSync(cacheParent);

      const otherHome = join(root, "other-home");
      const otherCache = join(otherHome, ".cache", "zig");
      mkdirSync(otherCache, { recursive: true });
      writeFileSync(join(otherCache, "keep"), "keep");
      fillCache();
      const otherAccount = run("completed", {
        HOME: otherHome,
        OSEO_TEST_DU_KIB: "9999999999",
      });
      assert.ok(existsSync(join(otherCache, "keep")));
      assert.ok(existsSync(marker));
      assert.deepEqual(otherAccount.duCalls, []);
      assert.match(otherAccount.stderr, /unsafe home or cache path/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(external, { recursive: true, force: true });
    }
  },
);

test(
  "Mac service setup repairs parent and credential permissions",
  {
    skip: process.platform === "win32" ? "requires Bash" : false,
  },
  () => {
    const root = mkdtempSync(join(tmpdir(), "oseo-mac-service-"));
    try {
      const home = join(root, "home");
      const runner = join(home, "actions-runner");
      const prefix = join(root, "usr", "local");
      mkdirSync(runner, { recursive: true, mode: 0o755 });
      mkdirSync(prefix, { recursive: true, mode: 0o700 });
      writeFileSync(join(runner, ".credentials"), "token");
      writeFileSync(join(runner, ".credentials_rsaparams"), "key");
      chmodSync(join(runner, ".credentials"), 0o644);
      chmodSync(join(runner, ".credentials_rsaparams"), 0o644);
      const owner = userInfo().username;
      const group = spawnSync("id", ["-gn"], {
        encoding: "utf8",
      }).stdout.trim();
      const args = [
        "tools/selfhosted-mac/prepare-service-files.sh",
        runner,
        home,
        owner,
        group,
        prefix,
        owner,
        group,
        "tools/selfhosted-mac",
      ];
      const result = spawnSync("bash", args, { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      for (const directory of [
        prefix,
        join(prefix, "libexec"),
        join(prefix, "libexec", "oseo-runner"),
      ]) {
        assert.equal(statSync(directory).mode & 0o777, 0o755);
      }
      for (const directory of [home, runner, join(runner, "oseo-temp")]) {
        assert.equal(statSync(directory).mode & 0o777, 0o700);
      }
      for (const name of [".credentials", ".credentials_rsaparams"]) {
        assert.equal(statSync(join(runner, name)).mode & 0o777, 0o600);
      }
      for (const name of ["job-started.sh", "job-completed.sh", "cleanup.sh"]) {
        assert.equal(
          statSync(join(prefix, "libexec", "oseo-runner", name)).mode & 0o777,
          0o555,
        );
      }
      const linkedTarget = join(root, "linked-target");
      mkdirSync(linkedTarget, { mode: 0o755 });
      rmSync(join(runner, "oseo-temp"), { recursive: true });
      symlinkSync(linkedTarget, join(runner, "oseo-temp"));
      const linked = spawnSync("bash", args, { encoding: "utf8" });
      assert.notEqual(linked.status, 0);
      assert.equal(statSync(linkedTarget).mode & 0o777, 0o755);
      const relative = spawnSync(
        "bash",
        [
          "tools/selfhosted-mac/prepare-service-files.sh",
          ".",
          ...args.slice(2),
        ],
        { encoding: "utf8" },
      );
      assert.notEqual(relative.status, 0);
      assert.match(relative.stderr, /absolute non-system roots/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "Mac setup scripts parse and their dry runs avoid macOS changes",
  {
    skip: process.platform === "win32" ? "requires Bash" : false,
  },
  () => {
    const env = {
      ...process.env,
      OSEO_RUNNER_ROOT: "/tmp/oseo-runner",
      OSEO_RUNNER_USER: "oseo-runner",
    };
    for (const name of readdirSync("tools/selfhosted-mac")) {
      if (!name.endsWith(".sh")) continue;
      const path = `tools/selfhosted-mac/${name}`;
      const syntax = spawnSync("bash", ["-n", path]);
      assert.equal(syntax.status, 0, `${path}: ${syntax.stderr}`);
      if (name === "install-service.sh" || name === "measure.sh") {
        const args =
          name === "measure.sh"
            ? [path, "probe", "cold", "--dry-run"]
            : [path, "--dry-run"];
        const dry = spawnSync("bash", args, { env });
        assert.equal(dry.status, 0, `${path}: ${dry.stderr}`);
      }
    }
    const installer = "tools/selfhosted-mac/install-service.sh";
    const defaultCap = spawnSync("bash", [installer, "--dry-run"], {
      encoding: "utf8",
      env,
    });
    assert.match(defaultCap.stdout, /with a 30 GiB Zig cache cap/u);
    const configuredCap = spawnSync("bash", [installer, "--dry-run"], {
      encoding: "utf8",
      env: { ...env, OSEO_ZIG_CACHE_CAP_GIB: "24" },
    });
    assert.match(configuredCap.stdout, /with a 24 GiB Zig cache cap/u);
    for (const invalid of ["0", "1.5", "30GiB", "39", "10000"]) {
      const rejected = spawnSync("bash", [installer, "--dry-run"], {
        encoding: "utf8",
        env: { ...env, OSEO_ZIG_CACHE_CAP_GIB: invalid },
      });
      assert.equal(rejected.status, 2, invalid);
      assert.match(rejected.stderr, /whole number of GiB/u);
    }
  },
);

test("rented Mac lanes select independently and reject ambiguity", async () => {
  const expected = selfHostedLaneLabels.map((label) =>
    JSON.stringify(["self-hosted", "macOS", "ARM64", label]),
  );
  assert.deepEqual(await selectLaneRunners(allRunners, "8"), expected);
  // Landing before registration keeps the six owned lanes and falls back
  // only the rented pair. No API access occurs in these fake responses.
  assert.deepEqual(await selectLaneRunners(allRunners.slice(0, 6), "8"), [
    ...expected.slice(0, 6),
    hostedSelection,
    hostedSelection,
  ]);
  const checks: Promise<void>[] = [];
  for (const index of [6, 7]) {
    for (const change of [
      { status: "offline" },
      { name: "unknown" },
      { labels: [{ name: "oseo-mac-7" }] },
      { labels: [{ name: "oseo-macrun-1" }, { name: "oseo-macrun-2" }] },
      {
        labels: [
          { name: selfHostedLaneLabels[index]! },
          { name: "oseo-mac-1" },
        ],
      },
    ]) {
      const runners = allRunners.map((runner, at) =>
        at === index ? { ...runner, ...change } : runner,
      );
      checks.push(
        selectLaneRunners(runners, "8").then((selected) => {
          assert.equal(selected[index], hostedSelection);
          const other = index === 6 ? 7 : 6;
          const shared = change.labels?.some(
            (label) => label.name === selfHostedLaneLabels[other],
          );
          assert.equal(
            selected[other],
            shared ? hostedSelection : expected[other],
          );
        }),
      );
    }
  }
  await Promise.all(checks);
  const duplicates = await selectLaneRunners(
    [...allRunners, allRunners[6]!],
    "8",
  );
  assert.equal(duplicates[6], hostedSelection);
  assert.equal(duplicates[7], expected[7]);
});

test("job wall reports recognize only known Mac labels", () => {
  const labels = [...selfHostedLaneLabels, "oseo-mac-7", "oseo-macrun-3"];
  const attempt = parseAttempt(
    "labels",
    labels
      .map(
        (label) =>
          `${label}\t${label}\t2026-10-27T00:00:00Z\t2026-10-27T00:01:00Z`,
      )
      .join("\n"),
  );
  for (const label of labels) {
    assert.equal(
      attempt.jobs.get(label)!.selfHosted,
      selfHostedLaneLabels.includes(label),
    );
  }
});

test("ordinary macOS Array keeps one hosted lane and deadline", () => {
  const source = readFileSync(
    "tests/property/m5-array-constructor.property.test.ts",
    "utf8",
  );
  assert.equal(numberFrom(source, /numRuns: ([\d_]+)/gu), 12);
  assert.equal(numberFrom(source, /timeLimitMilliseconds: ([\d_]+)/gu), 180000);
  assert.match(source, /seed: 0x6000_3f00/u);
  const planned = macosJobs().find(
    (job) => job.sourceId === "test_array_constructor_macos",
  );
  assert.ok(planned);
  const job = after.jobs[planned.id]!;
  assert.equal(job["runs-on"], "macos-latest");
  assert.equal(job.env, undefined);
  assert.deepEqual(
    job.steps.filter((step) => step.run).map((step) => step.run),
    [
      "sw_vers -productVersion",
      "mise run test:node --test-concurrency=1 " +
        "tests/property/m5-array-constructor.property.test.ts",
    ],
  );
  assert.equal(after.jobs.test_array_constructor_macos, undefined);
  const needs = after.jobs.native!.needs;
  assert.ok(Array.isArray(needs) && needs.includes(planned.id));
  for (const count of [0, 4, configuredSelfHostedLanes]) {
    const lanes = macosLanes(count);
    assert.equal(lanes.length, 5 + count);
    assert.equal(
      lanes
        .slice(0, 5)
        .flat()
        .filter((entry) => entry.id === planned.id).length,
      1,
    );
    assert.ok(
      !lanes
        .slice(5)
        .flat()
        .some((entry) => entry.id === planned.id),
    );
  }
  for (const shard of macosJobs().filter(
    (entry) => entry.sourceId === "test_node_shard",
  )) {
    const commands = after.jobs[shard.id]!.steps.map((step) => step.run);
    assert.ok(
      commands.includes(
        `mise run test:node:shard --shard=${shard.matrix.shard}/7`,
      ),
    );
  }
});

test("ordinary exhaustive RegExp literals keep one job per host", () => {
  const source = readFileSync(
    "tests/property/m5-regexp-literal-exhaustive.property.test.ts",
    "utf8",
  );
  // Every ordinary case, seed, and limit stays as the file defines it.
  assert.equal(numberFrom(source, /numRuns: ([\d_]+)/gu), 1);
  assert.equal(
    numberFrom(source, /timeLimitMilliseconds: ([\d_]+)/gu),
    600_000,
  );
  assert.deepEqual(
    [...source.matchAll(/seed: (0x[\da-f_]+)/gu)].map((match) => match[1]),
    ["0x6000_9500", "0x6000_9501", "0x6000_9502", "0x6000_9503"],
  );
  const command =
    "mise run test:node --test-concurrency=1 " +
    "tests/property/m5-regexp-literal-exhaustive.property.test.ts";
  const linux = after.jobs.test_regexp_exhaustive_linux!;
  assert.equal(linux["runs-on"], "ubuntu-latest");
  assert.equal(linux.env, undefined);
  assert.equal(linux.strategy, undefined);
  assert.deepEqual(
    linux.steps.filter((step) => step.run).map((step) => step.run),
    [command],
  );
  const planned = macosJobs().find(
    (job) => job.sourceId === "test_regexp_exhaustive_macos",
  );
  assert.ok(planned);
  const job = after.jobs[planned.id]!;
  assert.equal(selectHostedRunner(job), "macos-latest");
  assert.equal(job.env, undefined);
  assert.deepEqual(
    job.steps
      .filter(
        (step) => step.run && step.if !== "runner.environment == 'self-hosted'",
      )
      .map((step) => step.run),
    ["sw_vers -productVersion", command],
  );
  assert.equal(after.jobs.test_regexp_exhaustive_macos, undefined);
  const needs = after.jobs.native!.needs;
  assert.ok(Array.isArray(needs));
  assert.ok(needs.includes(planned.id));
  assert.ok(needs.includes("test_regexp_exhaustive_linux"));
  // The ordinary macOS job stays on a hosted lane, as the shards do.
  for (const count of [0, 4, configuredSelfHostedLanes]) {
    const lanes = macosLanes(count);
    assert.equal(
      lanes
        .slice(0, 5)
        .flat()
        .filter((entry) => entry.id === planned.id).length,
      1,
    );
    assert.ok(
      !lanes
        .slice(5)
        .flat()
        .some((entry) => entry.id === planned.id),
    );
  }
});

test("ordinary Node shards cover five Linux and seven macOS indices", () => {
  const linux = after.jobs.test_node_shard_linux!;
  assert.equal(linux["runs-on"], "ubuntu-latest");
  assert.deepEqual(
    entries(linux),
    Array.from({ length: 5 }, (_, index) => ({ shard: index + 1, total: 5 })),
  );
  assert.ok(
    linux.steps.some(
      (step) =>
        step.run ===
        "mise run test:node:shard " +
          "--shard=${{ matrix.shard }}/${{ matrix.total }}",
    ),
  );
  assert.deepEqual(
    entries(before.jobs.test_node_shard!),
    Array.from({ length: 7 }, (_, index) => ({ shard: index + 1, total: 7 })),
  );
  const macJobs = macosJobs().filter(
    (job) => job.sourceId === "test_node_shard",
  );
  assert.deepEqual(
    macJobs.map((job) => job.matrix),
    Array.from({ length: 7 }, (_, index) => ({ shard: index + 1, total: 7 })),
  );
  for (const aggregate of ["native", "release_gate"]) {
    const needs = after.jobs[aggregate]!.needs;
    assert.ok(Array.isArray(needs));
    for (const id of [
      "test_node_shard_linux",
      ...macJobs.map((job) => job.id),
    ]) {
      assert.ok(needs.includes(id), `${aggregate} requires ${id}`);
    }
  }
});

test("correctness CI executes only on the existing hosted Mac Deno job", () => {
  const mac = after.jobs.test_macos_deno!;
  assert.equal(mac["runs-on"], "macos-latest");
  const additions = mac.steps.filter(
    (step) =>
      String(step.name).includes("performance correctness") ||
      step.name === "Check performance artifact correctness",
  );
  assert.equal(additions.length, 5);
  assert.ok(
    mac.steps.findIndex((step) => step.run === "mise run test:deno") <
      mac.steps.indexOf(additions[0]!),
  );
  for (const step of additions) {
    assert.match(String(step.if), /runner\.os == 'macOS'/u);
    assert.doesNotMatch(String(step.if), /matrix\./u);
  }
  const build = String(additions[0]!.run);
  assert.match(build, /process\.platform !== "darwin"/u);
  assert.match(build, /process\.arch !== "arm64"/u);
  assert.match(build, /mkdir "\$root"/u);
  assert.match(build, /mise run perf:build/u);
  assert.match(String(additions[1]!.run), /mise run perf:correctness/u);
  assert.match(String(additions[2]!.run), /test -s/u);
  assert.match(String(additions[2]!.run), /tar --null -czpPf/u);
  for (const step of additions.slice(2))
    assert.match(String(step.if), /^always\(\)/u);
  for (const step of additions.slice(3)) {
    assert.equal(step.uses, "actions/upload-artifact@v7");
    assert.equal(
      parsedMapping(step.with, "upload")["if-no-files-found"],
      "error",
    );
  }
  assert.equal(mac["timeout-minutes"], undefined);
  assert.equal(mac.permissions, before.jobs.test!.permissions);
  for (const [row, host] of [
    [{ runtime: "deno" }, "Linux"],
    [{ runtime: "deno" }, "Windows"],
    [{ runtime: "node" }, "Windows"],
  ] as const) {
    const remaining = after.jobs.test!;
    for (const step of remaining.steps.filter((entry) =>
      String(entry.name).includes("performance"),
    )) {
      // Evaluate the actual generator output with the concrete runner and
      // matrix row, rather than assuming a label implies the right host.
      const condition = String(step.if)
        .replaceAll("always()", "true")
        .replaceAll("runner.os", JSON.stringify(host))
        .replaceAll("matrix.runtime", JSON.stringify(row.runtime));
      assert.equal(runInNewContext(condition), false);
    }
  }
  assert.equal(mac.if, `${fullRunGuard} && !cancelled()`);
  assert.ok(additions.every((step) => step["continue-on-error"] == null));
});

test(
  "correctness archive preserves bytes, executable modes and path mappings",
  {
    skip: process.platform === "win32" ? "requires Bash and tar" : false,
  },
  () => {
    const directory = realpathSync(
      mkdtempSync(join(tmpdir(), "perf-ci-archive-")),
    );
    try {
      const root = join(directory, "oseo-perf-correctness");
      mkdirSync(join(root, "build"), { recursive: true });
      const engine = join(directory, "engine with spaces");
      const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0xff]);
      writeFileSync(engine, binary);
      chmodSync(engine, 0o755);
      const dispatch = join(directory, "engine-dispatch");
      symlinkSync(engine, dispatch);
      writeFileSync(join(root, "source-host.txt"), "synthetic provenance\n");
      writeFileSync(
        join(root, "build", "built.json"),
        JSON.stringify({
          forms: [
            { run: { command: dispatch }, identities: [{ path: engine }] },
          ],
        }),
      );
      const script = after.jobs.test_macos_deno!.steps.find(
        (step) => step.name === "Archive performance correctness artifacts",
      )!.run;
      assert.ok(isString(script));
      const result = spawnSync("bash", ["-c", script], {
        env: { ...process.env, RUNNER_TEMP: directory },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      const archive = join(directory, "oseo-perf-correctness.tar.gz");
      assert.ok(statSync(archive).size > 0);
      assert.ok(statSync(archive + ".sha256").size > 0);
      const contents = spawnSync("tar", ["-P", "-xOf", archive, engine]);
      assert.equal(contents.status, 0, String(contents.stderr));
      assert.deepEqual(contents.stdout, binary);
      const list = spawnSync("tar", ["-P", "-tvf", archive], {
        encoding: "utf8",
      });
      assert.equal(list.status, 0, list.stderr);
      assert.match(list.stdout, /-rwxr-xr-x.*engine with spaces/u);
      assert.match(list.stdout, /engine-dispatch -> .*engine with spaces/u);
      const bin = join(directory, "bin");
      mkdirSync(bin);
      const tar = join(bin, "tar");
      writeFileSync(
        tar,
        '#!/bin/sh\n/usr/bin/tar "$@"\n' +
          'printf "synthetic tar failure\\n" >&2\nexit 1\n',
      );
      chmodSync(tar, 0o700);
      const failedTar = spawnSync("bash", ["-c", script], {
        env: {
          ...process.env,
          RUNNER_TEMP: directory,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
        },
        encoding: "utf8",
      });
      assert.notEqual(failedTar.status, 0);
      assert.match(
        readFileSync(join(root, "archive.stderr"), "utf8"),
        /synthetic tar failure/u,
      );
      assert.equal(
        readFileSync(join(root, "archive-tar.status"), "utf8").trim(),
        "1",
      );
      assert.ok(statSync(archive + ".sha256").size > 0);
      const partial = join(root, "build", "partial-program");
      writeFileSync(partial, binary);
      chmodSync(partial, 0o700);
      writeFileSync(join(root, "build", "built.json"), "{");
      const malformed = spawnSync("bash", ["-c", script], {
        env: { ...process.env, RUNNER_TEMP: directory },
        encoding: "utf8",
      });
      assert.notEqual(malformed.status, 0);
      assert.ok(statSync(archive + ".sha256").size > 0);
      assert.ok(statSync(join(root, "archive-diagnostics.jsonl")).size > 0);
      const preserved = spawnSync("tar", ["-P", "-xOf", archive, partial]);
      assert.equal(preserved.status, 0, String(preserved.stderr));
      assert.deepEqual(preserved.stdout, binary);
      writeFileSync(join(root, "source-host.txt"), "");
      const empty = spawnSync("bash", ["-c", script], {
        env: { ...process.env, RUNNER_TEMP: directory },
        encoding: "utf8",
      });
      assert.notEqual(empty.status, 0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("profiling capture stays in the existing hosted Mac Deno job", () => {
  const mac = after.jobs.test_macos_deno!;
  assert.equal(mac["runs-on"], "macos-latest");
  const capture = mac.steps.find(
    (step) => step.name === "Capture synthetic native profiling probe",
  );
  assert.ok(capture);
  assert.match(
    readFileSync("tools/perf-profile-smoke.ts", "utf8"),
    /darwin\/arm64/u,
  );
  assert.match(String(capture.run), /perf:profile:smoke/u);
  assert.match(String(capture.run), /RUNNER_TEMP/u);
  const archive = mac.steps.find(
    (step) => step.name === "Archive profiling capture with executable modes",
  );
  assert.match(String(archive?.run), /tar -czf/u);
  const upload = mac.steps.find(
    (step) => step.name === "Retain native profiling capture",
  );
  assert.equal(upload?.if, "always() && runner.os == 'macOS'");
  assert.equal(
    parsedMapping(upload?.with, "Capture upload")["if-no-files-found"],
    "error",
  );
  // The Linux/Windows matrix retains the template's steps, whose conditions
  // exclude Mac operations. The generator strips only false Mac job entries.
  for (const step of after.jobs.test!.steps.filter((candidate) =>
    /profiling (?:probe|capture)/u.test(String(candidate.name)),
  )) {
    assert.ok(
      String(step.if).includes("macos-latest") ||
        String(step.if).includes("runner.os == 'macOS'"),
    );
  }
});
