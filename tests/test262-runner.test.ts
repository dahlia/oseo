// Copyright (C) 2016 Michael Ficarra. All rights reserved.
// The Test262 portions follow the BSD license in
// test262/harness/LICENSE.

/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * This notice covers Oseo-authored code. Material derived from
 * Test262 retains its BSD license.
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
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createContext, runInContext, runInNewContext } from "node:vm";

import type { CliResult } from "../packages/cli/src/index.ts";
import { summarizeTest262 } from "../packages/testkit/src/index.ts";
import type { Test262Case } from "../packages/testkit/src/index.ts";
import {
  assembleTest262Source,
  asyncCompletionMarker,
  createReviewedManifest,
  executeTest262Case,
  parseHarnessDefinitions,
  parseHarnessObjectMembers,
  parseTest262Arguments,
  parseReviewedSubset,
  parseTest262Case,
  readSerializedManifestPartitions,
  ReviewedTest262RunError,
  rewriteReviewedPromotions,
  selectManifestShard,
  stripReviewedHarnessNotice,
  test262ModuleHarnessScript,
  unresolvedReferenceNames,
  validateReviewedResults,
} from "../tools/test262.ts";
import {
  normalizeReviewedManifestText,
  parseReviewedManifest,
  serializeTargetParity,
  serializeTest262Manifest,
  test262ManifestDigest,
  validateReviewedManifestFileSet,
} from "../tools/test262-manifest.ts";
import type {
  ReviewedTest262Entry,
  ReviewedTest262Subset,
  Test262ExecutionRequest,
  Test262Executor,
} from "../tools/test262.ts";
import type {
  Test262Classification,
  Test262Result,
} from "../packages/testkit/src/index.ts";
import { canonicalizeFileModuleUrl } from "../packages/host/src/index.ts";
import { isString } from "../tools/value-kinds.ts";

const revision = "f2d1435644797268dca1f7988cad5a4e89ccd8d2";
const harnesses = {
  base: "function assert() {}",
  done: "function $DONE() {}",
  includes: new Map([["propertyHelper.js", "function verifyProperty() {}"]]),
};

interface ReportedDescriptor {
  readonly configurable: boolean;
  readonly enumerable: boolean;
  readonly writable: boolean;
}

interface PropertyHelperOwner {
  readonly name?: unknown;
}

function successfulResult(): CliResult {
  return { exitStatus: 0, stderr: "", stdout: "" };
}

function propertyHelperGetter(): number {
  return 1;
}

function compileSourceText(): never {
  throw new Error("the helper must not compile source text");
}

test("parses test262 frontmatter and derives strictness", () => {
  const parsed = parseTest262Case(
    `/*---
features: [const]
includes: [propertyHelper.js]
negative:
  phase: runtime
  type: TypeError
flags: [onlyStrict]
---*/
throw 1;
`,
    "test/example.js",
    revision,
  );
  assert.deepEqual(parsed, {
    case: {
      async: false,
      expectedErrorType: "TypeError",
      expectedFailurePhase: "runtime",
      features: ["const"],
      flags: ["onlyStrict"],
      includes: ["propertyHelper.js"],
      mode: "script",
      path: "test/example.js",
      strictness: ["strict"],
      suiteRevision: revision,
    },
    flags: ["onlyStrict"],
  });
});

test("normalizes legacy test262 frontmatter line endings", () => {
  const parsed = parseTest262Case(
    "/*---\rfeatures: []\rflags: [noStrict]\rincludes: []\r---*/\r",
    "test/cr-only.js",
    revision,
  );
  assert.deepEqual(parsed.case.strictness, ["non-strict"]);
  assert.deepEqual(parsed.flags, ["noStrict"]);
});

test("rejects contradictory strictness flags", () => {
  assert.throws(
    () =>
      parseTest262Case(
        "/*---\nflags: [onlyStrict, noStrict]\n---*/\n",
        "test/invalid.js",
        revision,
      ),
    /cannot combine onlyStrict and noStrict/u,
  );
});

test("requires sorted and unique reviewed paths", () => {
  assert.throws(
    () =>
      parseReviewedSubset(
        JSON.stringify({
          suiteRevision: revision,
          supportedFeatures: [],
          tests: [
            {
              dependencies: ["functions"],
              expectedClassification: "pass",
              path: "test/z.js",
            },
            {
              dependencies: ["functions"],
              expectedClassification: "pass",
              path: "test/a.js",
            },
          ],
        }),
      ),
    /must be sorted/u,
  );
});

test("admits only reviewed dependency tags from the vocabulary", () => {
  assert.throws(
    () =>
      parseReviewedSubset(
        JSON.stringify({
          suiteRevision: revision,
          supportedFeatures: [],
          tests: [{ expectedClassification: "pass", path: "test/a.js" }],
        }),
      ),
    /at least one dependency tag/u,
  );
  const admitted = parseReviewedSubset(
    JSON.stringify({
      suiteRevision: revision,
      supportedFeatures: [],
      tests: [
        {
          dependencies: ["regular-expressions"],
          expectedClassification: "pass",
          path: "test/a.js",
        },
      ],
    }),
  );
  assert.deepEqual(admitted.tests[0]?.dependencies, ["regular-expressions"]);
  assert.throws(
    () =>
      parseReviewedSubset(
        JSON.stringify({
          suiteRevision: revision,
          supportedFeatures: [],
          tests: [
            {
              dependencies: ["regular-expression"],
              expectedClassification: "pass",
              path: "test/a.js",
            },
          ],
        }),
      ),
    /unreviewed dependency tag regular-expression\./u,
  );
  assert.throws(
    () =>
      parseReviewedSubset(
        JSON.stringify({
          suiteRevision: revision,
          supportedFeatures: [],
          tests: [
            {
              dependencies: ["functions", "functions"],
              expectedClassification: "pass",
              path: "test/a.js",
            },
          ],
        }),
      ),
    /repeats a dependency tag/u,
  );
});

test("admits lexical-grammar beside other reviewed dependency tags", () => {
  const admitted = parseReviewedSubset(
    JSON.stringify({
      suiteRevision: revision,
      supportedFeatures: [],
      tests: [
        {
          dependencies: ["control-flow", "lexical-grammar"],
          expectedClassification: "pass",
          path: "test/a.js",
        },
      ],
    }),
  );
  assert.deepEqual(admitted.tests[0]?.dependencies, [
    "control-flow",
    "lexical-grammar",
  ]);
  for (const dependency of ["lexical", "lexical-grammars", "Lexical-Grammar"]) {
    assert.throws(
      () =>
        parseReviewedSubset(
          JSON.stringify({
            suiteRevision: revision,
            supportedFeatures: [],
            tests: [
              {
                dependencies: [dependency],
                expectedClassification: "pass",
                path: "test/a.js",
              },
            ],
          }),
        ),
      new RegExp(`unreviewed dependency tag ${dependency}\\.`, "u"),
    );
  }
});

function reviewedSubset(paths: readonly string[]): ReviewedTest262Subset {
  return {
    suiteRevision: revision,
    supportedFeatures: [],
    tests: paths.map((path): ReviewedTest262Entry => ({
      dependencies: ["functions"],
      expectedClassification: "pass",
      path,
    })),
  };
}

function passingTest262Result(path: string): Test262Result {
  return {
    case: {
      async: false,
      features: [],
      flags: ["noStrict"],
      includes: [],
      mode: "script",
      path,
      strictness: ["non-strict"],
      suiteRevision: revision,
    },
    classification: "pass",
    dependencies: ["functions"],
    observation: { passed: true },
    unsupportedFeatures: [],
  };
}

function classifiedTest262Result(
  path: string,
  classification: Test262Classification,
): Test262Result {
  return {
    ...passingTest262Result(path),
    classification,
    observation: {
      passed:
        classification === "pass" || classification === "expected-negative",
    },
  };
}

function classifiedSubset(
  path: string,
  expectedClassification: Test262Classification,
): ReviewedTest262Subset {
  return {
    suiteRevision: revision,
    supportedFeatures: [],
    tests: [
      {
        dependencies: ["functions"],
        expectedClassification,
        path,
      },
    ],
  };
}

test("accepts and rewrites a reviewed promotion without reformatting", () => {
  const path = "test/a.js";
  const source = `# retained header
suiteRevision: ${revision}
supportedFeatures: []
tests:
  - path: ${path}
    expectedClassification: unsupported-profile-feature # retained comment
    dependencies: [functions]
`;
  const promotedPaths = validateReviewedResults(
    parseReviewedSubset(source),
    [passingTest262Result(path)],
    true,
  );
  assert.deepEqual(promotedPaths, [path]);
  assert.equal(
    rewriteReviewedPromotions(source, promotedPaths),
    source.replace("unsupported-profile-feature", "pass"),
  );
});

test("rejects a reviewed demotion when promotions are accepted", () => {
  const path = "test/a.js";
  assert.throws(
    () =>
      validateReviewedResults(
        classifiedSubset(path, "pass"),
        [classifiedTest262Result(path, "unsupported-profile-feature")],
        true,
      ),
    /expected pass, received unsupported-profile-feature/u,
  );
});

test("rejects a semantic failure even when it matches the expectation", () => {
  const path = "test/a.js";
  assert.throws(
    () =>
      validateReviewedResults(
        classifiedSubset(path, "semantic-failure"),
        [classifiedTest262Result(path, "semantic-failure")],
        true,
      ),
    /Reviewed failures: semantic=1 harness=0 infrastructure=0/u,
  );
});

test("rejects a reviewed promotion when promotion acceptance is absent", () => {
  const path = "test/a.js";
  assert.throws(
    () =>
      validateReviewedResults(
        classifiedSubset(path, "unsupported-profile-feature"),
        [passingTest262Result(path)],
      ),
    /expected unsupported-profile-feature, received pass/u,
  );
});

test("parses promotion acceptance only beside update", () => {
  assert.deepEqual(parseTest262Arguments(["--update", "--accept-promotions"]), {
    acceptPromotions: true,
    changed: false,
    help: false,
    reindex: false,
    update: true,
  });
  assert.throws(
    () => parseTest262Arguments(["--accept-promotions"]),
    /accept-promotions requires update/u,
  );
});

test("validates each reviewed result path at the same index", () => {
  const subset = reviewedSubset(["test/a.js", "test/b.js"]);
  assert.throws(
    () =>
      validateReviewedResults(subset, [
        passingTest262Result("test/b.js"),
        passingTest262Result("test/a.js"),
      ]),
    /index 0.*expected path test\/a\.js.*received test\/b\.js/u,
  );
});

test("bounds reviewed workers and retains subset result order", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-pool-"));
  const paths = ["a.js", "b.js", "c.js"];
  let active = 0;
  let maximumActive = 0;
  let releaseFirst: (() => void) | undefined;
  const firstBlocked = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let markFirstStarted: (() => void) | undefined;
  const firstStarted = new Promise<void>((resolve) => {
    markFirstStarted = resolve;
  });
  let thirdStarted: (() => void) | undefined;
  const thirdStart = new Promise<void>((resolve) => {
    thirdStarted = resolve;
  });
  try {
    await Promise.all(
      paths.map(async (path) => {
        const sourcePath = join(directory, path);
        await writeFile(sourcePath, "/*---\nflags: [noStrict]\n---*/\n");
      }),
    );
    const calls = new Map<string, number>();
    const executor: Test262Executor = {
      async execute(request): Promise<CliResult> {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        const call = (calls.get(request.sourceId) ?? 0) + 1;
        calls.set(request.sourceId, call);
        try {
          if (request.sourceId === "a.js" && call === 1) {
            markFirstStarted?.();
            await firstBlocked;
          }
          if (request.sourceId === "c.js" && call === 1) {
            await firstStarted;
            thirdStarted?.();
          }
          return successfulResult();
        } finally {
          active -= 1;
        }
      },
    };
    const runPromise = createReviewedManifest(
      reviewedSubset(paths),
      directory,
      harnesses,
      executor,
      { poolLimit: 2 },
    );
    await thirdStart;
    releaseFirst?.();
    const run = await runPromise;
    assert.equal(maximumActive, 2);
    assert.equal(run.metadata.poolLimit, 2);
    assert.deepEqual(
      run.manifest.results.map((result) => result.case.path),
      paths,
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("retries only named temporary process exhaustion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-retry-"));
  const path = "retry.js";
  const sourcePath = join(directory, path);
  try {
    await writeFile(sourcePath, "/*---\nflags: [noStrict]\n---*/\n");
    let calls = 0;
    const executor: Test262Executor = {
      execute(): Promise<CliResult> {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            exitStatus: 1,
            stderr:
              `${path}:1:1: error[OSEO3001]: The native toolchain for ` +
              "target 'linux-x86_64-gnu' " +
              "could not be started because the host temporarily " +
              "exhausted process resources.\n",
            stdout: "",
          });
        }
        return Promise.resolve(successfulResult());
      },
    };
    const run = await createReviewedManifest(
      reviewedSubset([path]),
      directory,
      harnesses,
      executor,
      { poolLimit: 1 },
    );
    assert.equal(calls, 3);
    assert.equal(run.metadata.retries, 1);
    assert.equal(run.manifest.results[0]?.classification, "pass");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

for (const deterministicFailure of [
  "The native toolchain for target 'linux-x86_64-gnu' failed (exit 1).",
  "The native temporary directory could not be created.",
  "The native executable could not be started.",
  "The native temporary directory could not be removed.",
] as const) {
  test(`does not retry ${deterministicFailure}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-test262-no-retry-"));
    const path = "no-retry.js";
    try {
      await writeFile(
        join(directory, path),
        "/*---\nflags: [noStrict]\n---*/\n",
      );
      const attempts: string[] = [];
      const executor: Test262Executor = {
        execute(request: Test262ExecutionRequest): Promise<CliResult> {
          attempts.push(request.specialization);
          return Promise.resolve({
            exitStatus: 1,
            stderr: `${path}:1:1: error[OSEO3001]: ${deterministicFailure}\n`,
            stdout: "",
          });
        },
      };
      await assert.rejects(
        createReviewedManifest(
          reviewedSubset([path]),
          directory,
          harnesses,
          executor,
          { poolLimit: 1 },
        ),
        (cause: unknown) => {
          assert.ok(cause instanceof ReviewedTest262RunError);
          assert.equal(cause.metadata.poolLimit, 1);
          assert.equal(cause.metadata.retries, 0);
          return true;
        },
      );
      // The probe decides the result, so it is the only combination that
      // executes, and a deterministic failure adds no retry to it.
      assert.deepEqual(attempts, ["disabled"]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
}

test("runs a path's remaining variants as concurrent work items", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-variant-"));
  const paths = ["a.js", "b.js", "c.js"];
  const active = new Map<string, number>();
  let concurrentSource: string | undefined;
  let releaseAll: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    releaseAll = resolve;
  });
  let markSaturated: (() => void) | undefined;
  const saturated = new Promise<void>((resolve) => {
    markSaturated = resolve;
  });
  try {
    await Promise.all(
      paths.map(async (path) => {
        await writeFile(join(directory, path), "/*---\n---*/\n");
      }),
    );
    const probed = new Set<string>();
    const executor: Test262Executor = {
      async execute(request: Test262ExecutionRequest): Promise<CliResult> {
        // The probe runs alone, so it must not block or the remaining
        // variants would never start.
        if (!probed.has(request.sourceId)) {
          probed.add(request.sourceId);
          return successfulResult();
        }
        const running = (active.get(request.sourceId) ?? 0) + 1;
        active.set(request.sourceId, running);
        if (running === 3) {
          concurrentSource = request.sourceId;
          markSaturated?.();
        }
        try {
          await held;
          return successfulResult();
        } finally {
          active.set(request.sourceId, (active.get(request.sourceId) ?? 1) - 1);
        }
      },
    };
    const runPromise = createReviewedManifest(
      reviewedSubset(paths),
      directory,
      harnesses,
      executor,
      { poolLimit: 4 },
    );
    await saturated;
    releaseAll?.();
    const run = await runPromise;
    // One path held all three of its remaining variants at once, which
    // only happens when they are separate pool work items.
    assert.ok(paths.includes(concurrentSource ?? ""));
    assert.deepEqual(
      [...active.values()].filter((count) => count !== 0),
      [],
    );
    assert.equal(run.metadata.poolLimit, 4);
    assert.deepEqual(
      run.manifest.results.map((result) => result.case.path),
      paths,
    );
    assert.deepEqual(run.manifest.results[0]?.execution?.variants, [
      { specialization: "disabled", strictness: "non-strict" },
      { specialization: "enabled", strictness: "non-strict" },
      { specialization: "disabled", strictness: "strict" },
      { specialization: "enabled", strictness: "strict" },
    ]);
  } finally {
    releaseAll?.();
    await rm(directory, { force: true, recursive: true });
  }
});

test("clamps the reviewed pool against variant work items", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-clamp-"));
  const path = "clamp.js";
  let active = 0;
  let maximumActive = 0;
  try {
    await writeFile(join(directory, path), "/*---\n---*/\n");
    const executor: Test262Executor = {
      async execute(): Promise<CliResult> {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        try {
          await Promise.resolve();
          await Promise.resolve();
          return successfulResult();
        } finally {
          active -= 1;
        }
      },
    };
    // One reviewed path contributes four variant work items, so a limit
    // of three stays three rather than collapsing to the path count.
    const run = await createReviewedManifest(
      reviewedSubset([path]),
      directory,
      harnesses,
      executor,
      { poolLimit: 3 },
    );
    assert.equal(run.metadata.poolLimit, 3);
    assert.equal(maximumActive, 3);
    assert.equal(active, 0);
    assert.equal(run.manifest.results[0]?.classification, "pass");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("aggregates variants in specification order, not completion", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const completed: string[] = [];
  const ticks = new Map<string, number>([
    ["non-strict enabled", 2],
    ["strict disabled", 3],
    ["strict enabled", 0],
  ]);
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      const strictness = request.source.startsWith('"use strict";')
        ? "strict"
        : "non-strict";
      const label = `${strictness} ${request.specialization}`;
      for (let step = 0; step < (ticks.get(label) ?? 0); step += 1) {
        // eslint-disable-next-line no-await-in-loop -- Ordered ticks.
        await Promise.resolve();
      }
      completed.push(label);
      return successfulResult();
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // The probe settles first, then the three remaining observations
  // settle in a deliberately reversed order, and the recorded variant
  // list stays in specification order.
  assert.deepEqual(completed, [
    "non-strict disabled",
    "strict enabled",
    "non-strict enabled",
    "strict disabled",
  ]);
  assert.equal(result.classification, "pass");
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
    { specialization: "enabled", strictness: "non-strict" },
    { specialization: "disabled", strictness: "strict" },
    { specialization: "enabled", strictness: "strict" },
  ]);
});

test("starts no variant beyond a probe that decides the result", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const started: string[] = [];
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      started.push(request.specialization);
      await Promise.resolve();
      return {
        exitStatus: 1,
        stderr:
          "test/example.js:1:1: error[OSEO2001]: " +
          "RegExp prototype execution is not admitted yet.\n",
        stdout: "",
      };
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(
    result.observation.unsupportedCapability,
    "regexp-prototype-execution",
  );
  // The probe decided the result, so no further combination executed and
  // the evidence lists exactly the one that did.
  assert.deepEqual(started, ["disabled"]);
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
  ]);
});

test("fails on a rejection from a variant after the probe", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  let settled = 0;
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      await Promise.resolve();
      settled += 1;
      if (request.specialization === "enabled") {
        throw new Error("the executor could not start");
      }
      return successfulResult();
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // A rejection after the deciding-looking probe must still decide the
  // result rather than be awaited and discarded.
  assert.equal(result.classification, "infrastructure-failure");
  assert.match(
    result.observation.detail ?? "",
    /the executor could not start/u,
  );
  assert.equal(settled, 4);
  // The rejecting combinations produced no observation, so the evidence
  // lists the two that did.
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
    { specialization: "disabled", strictness: "strict" },
  ]);
});

test("fails on a divergence from a variant after the probe", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const executor: Test262Executor = {
    execute(request: Test262ExecutionRequest): Promise<CliResult> {
      if (
        request.specialization === "enabled" &&
        request.source.startsWith('"use strict";')
      ) {
        return Promise.resolve({
          exitStatus: 0,
          stderr: "",
          stdout: "specialized\n",
        });
      }
      return Promise.resolve(successfulResult());
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // A late specialization divergence must not be masked by the probe.
  assert.equal(result.classification, "semantic-failure");
  assert.match(
    result.observation.detail ?? "",
    /observations diverge between non-strict disabled and strict enabled/u,
  );
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
    { specialization: "enabled", strictness: "non-strict" },
    { specialization: "disabled", strictness: "strict" },
    { specialization: "enabled", strictness: "strict" },
  ]);
});

test("reports a late variant failure as a divergence", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const started: string[] = [];
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      const strictness = request.source.startsWith('"use strict";')
        ? "strict"
        : "non-strict";
      started.push(`${strictness} ${request.specialization}`);
      await Promise.resolve();
      if (strictness === "strict" && request.specialization === "disabled") {
        return {
          exitStatus: 1,
          stderr:
            "test/example.js:1:1: error[OSEO2001]: " +
            "RegExp prototype execution is not admitted yet.\n",
          stdout: "",
        };
      }
      return successfulResult();
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // One executed combination failing while the others succeeded is a
  // divergence, not an honest unsupported result, and every executed
  // combination is listed.
  assert.equal(result.classification, "semantic-failure");
  assert.match(
    result.observation.detail ?? "",
    /observations diverge between non-strict disabled and strict disabled/u,
  );
  assert.equal(started.length, 4);
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
    { specialization: "enabled", strictness: "non-strict" },
    { specialization: "disabled", strictness: "strict" },
    { specialization: "enabled", strictness: "strict" },
  ]);
});

test("a rejection outranks another variant's failure", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      const strictness = request.source.startsWith('"use strict";')
        ? "strict"
        : "non-strict";
      await Promise.resolve();
      if (strictness === "non-strict" && request.specialization === "enabled") {
        return {
          exitStatus: 1,
          stderr:
            "test/example.js:1:1: error[OSEO2001]: " +
            "RegExp prototype execution is not admitted yet.\n",
          stdout: "",
        };
      }
      if (strictness === "strict" && request.specialization === "enabled") {
        throw new Error("the executor could not start");
      }
      return successfulResult();
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // The rejecting combination runs after one that would classify the
  // case on its own, and the rejection must still not be masked.
  assert.equal(result.classification, "infrastructure-failure");
  assert.match(
    result.observation.detail ?? "",
    /the executor could not start/u,
  );
});

test("reports a late compile-stage rejection as a divergence", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      const strictness = request.source.startsWith('"use strict";')
        ? "strict"
        : "non-strict";
      await Promise.resolve();
      if (strictness === "strict" && request.specialization === "disabled") {
        return {
          exitStatus: 1,
          stderr:
            "test/example.js:1:1: error[OSEO1001]: " +
            "Unsupported syntax in the reviewed profile.\n",
          stdout: "",
        };
      }
      return successfulResult();
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // One specialization compiled and ran while another did not, which is
  // a divergence rather than an honest unsupported result.
  assert.equal(result.classification, "semantic-failure");
  assert.match(
    result.observation.detail ?? "",
    /observations diverge between non-strict disabled and strict disabled/u,
  );
  // The compile-stage variant ran no native program, so it is absent
  // from the evidence, but the three that did run are still listed
  // rather than dropped with it.
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
    { specialization: "enabled", strictness: "non-strict" },
    { specialization: "enabled", strictness: "strict" },
  ]);
});

test("a late host diagnostic outranks the divergence it causes", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const executor: Test262Executor = {
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      const strictness = request.source.startsWith('"use strict";')
        ? "strict"
        : "non-strict";
      await Promise.resolve();
      if (strictness === "strict" && request.specialization === "enabled") {
        return {
          exitStatus: 1,
          stderr:
            "test/example.js:1:1: error[OSEO3001]: " +
            "The native executable could not be started.\n",
          stdout: "",
        };
      }
      return successfulResult();
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  // A host diagnostic is not a semantic observation, so it must be
  // reported as an infrastructure failure rather than as the exit-status
  // divergence it also produces.
  assert.equal(result.classification, "infrastructure-failure");
  assert.match(
    result.observation.detail ?? "",
    /The native executable could not be started/u,
  );
});

test("keeps a compile-stage probe free of execution evidence", async () => {
  const source = "/*---\n---*/\nconst value = 1;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const started: string[] = [];
  const executor: Test262Executor = {
    execute(request: Test262ExecutionRequest): Promise<CliResult> {
      started.push(request.specialization);
      return Promise.resolve({
        exitStatus: 1,
        stderr:
          "test/example.js:1:1: error[OSEO1001]: " +
          "Unsupported syntax in the reviewed profile.\n",
        stdout: "",
      });
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(result.observation.unsupportedCapability, "profile-syntax");
  // No native program ran, so the result carries no execution evidence
  // and the probe decided without starting another combination.
  assert.equal(result.execution, undefined);
  assert.deepEqual(started, ["disabled"]);
});

test("separates infrastructure failures from missing includes", async () => {
  const infrastructureSource = "/*---\nflags: [noStrict]\n---*/\n";
  const infrastructure = await executeTest262Case(
    infrastructureSource,
    parseTest262Case(infrastructureSource, "test/failure.js", revision),
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/failure.js:1:1: error[OSEO3001]: " +
        "The native executable could not be started.\n",
    ),
  );
  assert.equal(infrastructure.classification, "infrastructure-failure");
  assert.equal(infrastructure.observation.failureKind, "infrastructure");

  const harnessSource =
    "/*---\nflags: [noStrict]\nincludes: [missing.js]\n---*/\n";
  const harness = await executeTest262Case(
    harnessSource,
    parseTest262Case(harnessSource, "test/failure.js", revision),
    new Set<string>(),
    harnesses,
    { execute: () => Promise.resolve(successfulResult()) },
  );
  assert.equal(harness.classification, "unsupported-profile-feature");
  assert.equal(harness.observation.unsupportedCapability, "harness-include");
  assert.equal(harness.observation.failureKind, undefined);
});

test("stops assigning reviewed work after a worker failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-abort-"));
  const paths = ["a.js", "b.js", "c.js"];
  try {
    await Promise.all(
      paths.slice(1).map(async (path) => {
        await writeFile(
          join(directory, path),
          "/*---\nflags: [noStrict]\n---*/\n",
        );
      }),
    );
    let calls = 0;
    const executor: Test262Executor = {
      execute(): Promise<CliResult> {
        calls += 1;
        return Promise.resolve(successfulResult());
      },
    };
    await assert.rejects(
      createReviewedManifest(
        reviewedSubset(paths),
        directory,
        harnesses,
        executor,
        { poolLimit: 1 },
      ),
      /ENOENT/u,
    );
    assert.equal(calls, 0);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("assembles strict source with reviewed includes in order", () => {
  const testCase: Test262Case = {
    async: false,
    features: [],
    flags: ["onlyStrict"],
    includes: ["propertyHelper.js"],
    mode: "script",
    path: "test/example.js",
    strictness: ["strict"],
    suiteRevision: revision,
  };
  assert.equal(
    assembleTest262Source(
      "const value = 1;",
      "strict",
      testCase,
      harnesses,
      false,
    ),
    '"use strict";\n' +
      "function assert() {}\n" +
      "function verifyProperty() {}\n" +
      "const value = 1;\n",
  );
});

test("reviewed harness notices preserve source coordinates", async () => {
  const marked = await readFile(
    new URL("test262/harness/base.js", import.meta.url),
    "utf8",
  );
  const source = stripReviewedHarnessNotice("base.js", marked);
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    "50331feeca513cb2e2354e05e7c68f82d5aeccd9b766d6c88438c5ef118075f6",
  );

  const path = "test/language/white-space/comment-single-vertical-tab.js";
  const upstream = await readFile(
    new URL(path, import.meta.resolve("test262/package.json")),
    "utf8",
  );
  const parsed = parseTest262Case(upstream, path, revision);
  const assembled = assembleTest262Source(
    upstream,
    "non-strict",
    parsed.case,
    { base: source, done: "", includes: new Map() },
    false,
  );
  const firstEval = assembled
    .split("\n")
    .findIndex((line) => line.startsWith('eval("//\\u000B'));
  assert.equal(firstEval + 1, 86);
});

test("reviewed harness loading removes only the exact notice", async () => {
  const marked = await readFile(
    new URL("test262/harness/base.js", import.meta.url),
    "utf8",
  );
  const source = stripReviewedHarnessNotice("base.js", marked);
  const marker = "/* Oseo source license\n";
  const start = marked.indexOf(marker);
  assert.ok(start >= 0);
  const closing = marked.indexOf("*/", start + marker.length);
  assert.ok(closing > start);
  for (const variant of [
    "\n" + marked,
    marked.slice(0, closing),
    marked.replace(marker, "/* Oseo license lookalike\n"),
    marked.replace("GNU General Public License", "GNU license"),
    marked.replace("Harness globals are used", "Harness names are used"),
    marked.slice(0, closing) + marked.slice(closing + 2),
    source + marked.slice(start, closing + 2),
  ]) {
    assert.equal(stripReviewedHarnessNotice("base.js", variant), variant);
  }
  assert.equal(stripReviewedHarnessNotice("unreviewed.js", marked), marked);
  assert.equal(stripReviewedHarnessNotice("deepEqual.js", marked), marked);
  assert.equal(
    stripReviewedHarnessNotice("base.js", marked + "\n/* Body comment. */\n"),
    source + "\n/* Body comment. */\n",
  );
});

test("native matcher enforces the reviewed source grammar", async () => {
  const helper = await readFile(
    new URL("test262/harness/nativeFunctionMatcher.js", import.meta.url),
    "utf8",
  );
  // SAFETY: the helper defines `validateNativeFunctionSource` as a function
  // that throws `SyntaxError` and returns nothing.
  const validate = runInNewContext(`${helper}\nvalidateNativeFunctionSource;`, {
    SyntaxError,
  }) as (source: string) => void;
  const accepted = [
    "function(){[native code]}",
    "function ( ) { [ native code ] }",
    "function get value() { [native code] }",
    "function set [Symbol.value](next) { [native code] }",
    "function \u03bb(a, b = function() { []; }) { [native code] }",
    "/* before */ function() { [native code] } // after",
  ];
  const nearMisses = [
    "native code",
    "function() {}",
    'function(){ "native code" }',
    "function(){ [] native code }",
    "function()) { [native code] }",
    "function []] () { [native code] }",
    "function() { [native code] /* }",
    "function() { [native code] } trailing",
    "// function() { [native code] }",
  ];
  for (const source of accepted) {
    assert.doesNotThrow(() => validate(source), source);
  }
  for (const source of nearMisses) {
    assert.throws(() => validate(source), SyntaxError, source);
  }
});

test("global object helper avoids compiling source text", async () => {
  const helper = await readFile(
    new URL("test262/harness/fnGlobalObject.js", import.meta.url),
    "utf8",
  );
  for (const prologue of ["", '"use strict";\n']) {
    // SAFETY: the script evaluates to a tuple of two global object reads
    // and the helper's result after a case overwrites `globalThis`.
    const [initial, beforeWrite, afterWrite] = runInNewContext(
      `${prologue}${helper}
var initial = globalThis;
var beforeWrite = fnGlobalObject();
globalThis = undefined;
[initial, beforeWrite, fnGlobalObject()];`,
      { Function: compileSourceText, eval: compileSourceText },
    ) as readonly [object, unknown, unknown];
    assert.equal(beforeWrite, initial, prologue);
    assert.equal(afterWrite, initial, prologue);
  }
});

test("property helper checks behavior beyond reported flags", async () => {
  const helper = await readFile(
    new URL("test262/harness/propertyHelper.js", import.meta.url),
    "utf8",
  );
  const verify = (reported: ReportedDescriptor): void => {
    const target = {};
    Object.defineProperty(target, "name", {
      configurable: true,
      enumerable: true,
      value: "fn",
      writable: true,
    });
    const harnessAssert = Object.assign(
      (value: boolean) => assert.equal(value, true),
      {
        sameValue<Actual, Expected>(actual: Actual, expected: Expected): void {
          assert.ok(Object.is(actual, expected));
        },
      },
    );
    runInNewContext(`${helper}\nverifyProperty(target, "name", reported);`, {
      assert: harnessAssert,
      Object: {
        defineProperty: Object.defineProperty,
        getOwnPropertyDescriptor(
          object: PropertyHelperOwner,
          name: PropertyKey,
        ): PropertyDescriptor | undefined {
          const actual = Object.getOwnPropertyDescriptor(object, name);
          return actual == null ? undefined : { ...reported, value: "fn" };
        },
        keys: Object.keys,
      },
      reported: { ...reported, value: "fn" },
      target,
    });
  };
  assert.throws(() =>
    verify({ configurable: true, enumerable: true, writable: false }),
  );
  assert.throws(() =>
    verify({ configurable: true, enumerable: false, writable: true }),
  );
  assert.throws(() =>
    verify({ configurable: false, enumerable: true, writable: true }),
  );
});

test("property helper exposes legacy verification APIs", async () => {
  const helper = await readFile(
    new URL("test262/harness/propertyHelper.js", import.meta.url),
    "utf8",
  );
  interface PropertyHelperTarget {
    [name: string]: number | string;
    writable: number;
  }
  const target: PropertyHelperTarget = { writable: 1 };
  Object.defineProperty(target, "fixed", {
    configurable: false,
    enumerable: false,
    value: "unlikelyValue",
    writable: false,
  });
  Object.defineProperty(target, "removable", {
    configurable: true,
    enumerable: true,
    value: 2,
  });
  const harnessAssert = Object.assign(
    (value: boolean) => assert.equal(value, true),
    {
      sameValue<Actual, Expected>(actual: Actual, expected: Expected): void {
        assert.ok(Object.is(actual, expected));
      },
    },
  );
  runInNewContext(
    `${helper}\n` +
      'verifyEqualTo(target, "writable", 1);\n' +
      'verifyWritable(target, "writable");\n' +
      'verifyNotWritable(target, "fixed");\n' +
      'verifyEnumerable(target, "removable");\n' +
      'verifyNotEnumerable(target, "fixed");\n' +
      'verifyConfigurable(target, "removable");\n' +
      'verifyNotConfigurable(target, "fixed");',
    {
      assert: harnessAssert,
      Object,
      target,
      Test262Error: Error,
    },
  );
  assert.equal(target.writable, 1);
  assert.equal(target.fixed, "unlikelyValue");
  assert.equal("removable" in target, false);
});

test("property helper verifies accessors and rejects extra keys", async () => {
  const helper = await readFile(
    new URL("test262/harness/propertyHelper.js", import.meta.url),
    "utf8",
  );
  const target = {};
  Object.defineProperty(target, "accessor", {
    configurable: true,
    get: propertyHelperGetter,
  });
  const harnessAssert = Object.assign(
    (value: boolean) => assert.equal(value, true),
    {
      sameValue<Actual, Expected>(actual: Actual, expected: Expected): void {
        assert.ok(Object.is(actual, expected));
      },
    },
  );
  const context = {
    assert: harnessAssert,
    getter: propertyHelperGetter,
    Object,
    target,
    Test262Error: Error,
  };
  runInNewContext(
    `${helper}\n` +
      'verifyProperty(target, "accessor", { get: getter, set: undefined });',
    context,
  );
  assert.throws(() =>
    runInNewContext(
      `${helper}\n` +
        'verifyProperty(target, "accessor", { unexpected: true });',
      context,
    ),
  );
  assert.throws(() =>
    runInNewContext(
      `${helper}\n` +
        'verifyProperty(target, "accessor", { get: function () {} });',
      context,
    ),
  );
});

test("leaves raw source unchanged and omits every harness", async () => {
  const source =
    "/*---\nflags: [raw]\nincludes: [missing.js]\n---*/\n" +
    "$DONOTEVALUATE();";
  const parsed = parseTest262Case(source, "test/raw.js", revision);
  const requests: Test262ExecutionRequest[] = [];
  const executor: Test262Executor = {
    execute(request: Test262ExecutionRequest): Promise<CliResult> {
      requests.push(request);
      return Promise.resolve(successfulResult());
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
  );
  assert.equal(result.classification, "pass");
  assert.equal(requests.length, 2);
  assert.ok(requests.every((request) => request.source === source));
});

test("executes every strictness and specialization variant", async () => {
  const parsed = parseTest262Case(
    "/*---\n---*/\nconst value = 1;\n",
    "test/example.js",
    revision,
  );
  const requests: Test262ExecutionRequest[] = [];
  const executor: Test262Executor = {
    execute(request: Test262ExecutionRequest): Promise<CliResult> {
      requests.push(request);
      return Promise.resolve(successfulResult());
    },
  };
  const result = await executeTest262Case(
    "/*---\n---*/\nconst value = 1;\n",
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["lexical-bindings"],
  );
  assert.equal(result.classification, "pass");
  assert.deepEqual(
    requests.map((request) => request.specialization),
    ["disabled", "enabled", "disabled", "enabled"],
  );
  assert.deepEqual(result.dependencies, ["lexical-bindings"]);
  assert.deepEqual(result.execution, {
    harnessIncludes: ["base.js"],
    target: "linux-x86_64-gnu",
    variants: [
      { specialization: "disabled", strictness: "non-strict" },
      { specialization: "enabled", strictness: "non-strict" },
      { specialization: "disabled", strictness: "strict" },
      { specialization: "enabled", strictness: "strict" },
    ],
  });
});

test("rejects specialization observation differences", async () => {
  const parsed = parseTest262Case(
    "/*---\nflags: [noStrict]\n---*/\n",
    "test/example.js",
    revision,
  );
  let calls = 0;
  const executor: Test262Executor = {
    execute(): Promise<CliResult> {
      calls += 1;
      return Promise.resolve({
        exitStatus: 0,
        stderr: "",
        stdout: calls === 1 ? "disabled" : "enabled",
      });
    },
  };
  const result = await executeTest262Case(
    "/*---\nflags: [noStrict]\n---*/\n",
    parsed,
    new Set<string>(),
    harnesses,
    executor,
  );
  assert.equal(result.classification, "semantic-failure");
  assert.match(
    result.observation.detail ?? "",
    /diverge between non-strict disabled and non-strict enabled/u,
  );
});

function respondStderr(stderr: string): Test262Executor {
  return {
    execute(): Promise<CliResult> {
      return Promise.resolve({ exitStatus: 1, stderr, stdout: "" });
    },
  };
}

test("executes runtime negatives and compares the thrown type", async () => {
  const source = `/*---
negative:
  phase: runtime
  type: TypeError
flags: [noStrict]
---*/
null.item;
`;
  const parsed = parseTest262Case(source, "test/runtime-negative.js", revision);
  const matched = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: TypeError: " +
        "Cannot read properties of a nullish value.\nOSEO_THROWN TypeError\n",
    ),
    ["error-intrinsics"],
  );
  assert.equal(matched.classification, "expected-negative");
  assert.equal(matched.observation.errorType, "TypeError");
  assert.equal(matched.observation.failedPhase, "runtime");
  assert.deepEqual(
    matched.execution?.variants.map((variant) => variant.specialization),
    ["disabled", "enabled"],
  );
  // The type comes from the stable marker, not the rendered name, so a
  // mutated empty name whose diagnostic is just the message still
  // reports the intrinsic TypeError identity.
  const mutatedName = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: body\n" +
        "OSEO_THROWN TypeError\n",
    ),
    ["error-intrinsics"],
  );
  assert.equal(mutatedName.classification, "expected-negative");
  assert.equal(mutatedName.observation.errorType, "TypeError");
  const mismatched = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: RangeError: bad.\n" +
        "OSEO_THROWN RangeError\n",
    ),
  );
  assert.equal(mismatched.classification, "semantic-failure");
  assert.equal(mismatched.observation.errorType, "RangeError");
  // A thrown message that embeds an owned diagnostic code must not be
  // mistaken for a compile-stage rejection.
  const embeddedCode = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: TypeError: " +
        "error[OSEO1001] in message\nOSEO_THROWN TypeError\n",
    ),
    ["error-intrinsics"],
  );
  assert.equal(embeddedCode.classification, "expected-negative");
  assert.equal(embeddedCode.observation.errorType, "TypeError");
  const unobservable = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: " +
        "Unhandled JavaScript throw.\n",
    ),
  );
  assert.equal(unobservable.classification, "unsupported-profile-feature");
  assert.equal(
    unobservable.observation.unsupportedCapability,
    "runtime-error-observation",
  );
  const completed = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      execute(): Promise<CliResult> {
        return Promise.resolve(successfulResult());
      },
    },
  );
  assert.equal(completed.classification, "semantic-failure");
  assert.match(
    completed.observation.detail ?? "",
    /completed without the expected runtime error/u,
  );
  // A parse-phase OSEO0001 rejection is not an unhandled throw, so a
  // runtime negative rejected before execution is a phase mismatch
  // recorded as a parse phase with no execution evidence, not an
  // unsupported runtime observation.
  const parseRejected = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO0001]: " +
        "Unsupported syntax.\n",
    ),
  );
  assert.equal(parseRejected.classification, "semantic-failure");
  assert.equal(parseRejected.observation.failedPhase, "parse");
  assert.equal(parseRejected.observation.errorType, undefined);
  assert.equal(parseRejected.execution, undefined);
  assert.notEqual(
    parseRejected.observation.unsupportedCapability,
    "runtime-error-observation",
  );
  // A non-catchable resource diagnostic is OSEO2001 but not a thrown
  // value, so it stays a semantic failure rather than disappearing as an
  // unsupported runtime observation.
  const resourceLimit = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: " +
        "Maximum call depth exceeded.\n",
    ),
  );
  assert.equal(resourceLimit.classification, "semantic-failure");
  assert.equal(resourceLimit.observation.failedPhase, "runtime");
  assert.notEqual(
    resourceLimit.observation.unsupportedCapability,
    "runtime-error-observation",
  );

  const primitiveWrapper = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: " +
        "Primitive wrapper objects are not admitted yet.\n",
    ),
  );
  assert.equal(
    primitiveWrapper.observation.unsupportedCapability,
    "primitive-wrapper",
  );
  assert.equal(primitiveWrapper.classification, "unsupported-profile-feature");

  const deferredObjectStatic = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: " +
        "Object static method is not admitted in this M5b node.\n",
    ),
  );
  assert.equal(
    deferredObjectStatic.observation.unsupportedCapability,
    "object-static-method",
  );
  assert.equal(
    deferredObjectStatic.classification,
    "unsupported-profile-feature",
  );

  const deferredStringPrototype = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/runtime-negative.js:8:1: error[OSEO2001]: " +
        "String prototype method is not admitted in this M5b node.\n",
    ),
  );
  assert.equal(
    deferredStringPrototype.observation.unsupportedCapability,
    "string-prototype-method",
  );
  assert.equal(
    deferredStringPrototype.classification,
    "unsupported-profile-feature",
  );

  await Promise.all(
    [
      [
        "RegExp prototype execution is not admitted yet.",
        "regexp-prototype-execution",
      ],
      [
        "Regular expression pattern extension is not admitted yet.",
        "regexp-pattern-extension",
      ],
      [
        "Regular expression pattern exceeds the reviewed matcher limit.",
        "regexp-matcher-limit",
      ],
      ["RegExp String dispatch is not admitted yet.", "regexp-string-dispatch"],
      [
        "Branded RegExp String protocol fallback is not admitted yet.",
        "regexp-string-dispatch",
      ],
    ].map(async ([message, capability]) => {
      const deferredRegExp = await executeTest262Case(
        source,
        parsed,
        new Set<string>(),
        harnesses,
        respondStderr(
          `test/runtime-negative.js:8:1: error[OSEO2001]: ${message}\n`,
        ),
      );
      assert.equal(
        deferredRegExp.observation.unsupportedCapability,
        capability,
      );
      assert.equal(
        deferredRegExp.classification,
        "unsupported-profile-feature",
      );
    }),
  );
});

test("observes a thrown value with no intrinsic error identity", async () => {
  const source = `/*---
negative:
  phase: runtime
  type: Test262Error
flags: [noStrict]
---*/
throw new Test262Error("value is not 1");
`;
  const parsed = parseTest262Case(
    source,
    "test/user-error-negative.js",
    revision,
  );
  // The runtime renders the constructor name of a value with no intrinsic
  // error identity, so a harness Test262Error becomes an observable
  // negative rather than an unsupported runtime observation.
  const observed = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/user-error-negative.js:8:1: error[OSEO2001]: " +
        "Test262Error: value is not 1\nOSEO_THROWN Test262Error\n",
    ),
    ["error-intrinsics"],
  );
  assert.equal(observed.classification, "expected-negative");
  assert.equal(observed.observation.errorType, "Test262Error");
  assert.equal(observed.observation.failedPhase, "runtime");
  // A marker-shaped line inside the rendered message never displaces the
  // runtime-appended final marker.
  const injected = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/user-error-negative.js:8:1: error[OSEO2001]: " +
        "Test262Error: first\nOSEO_THROWN Injected\n" +
        "OSEO_THROWN Test262Error\n",
    ),
    ["error-intrinsics"],
  );
  assert.equal(injected.classification, "expected-negative");
  assert.equal(injected.observation.errorType, "Test262Error");
  // A different user identity is a type mismatch, not an unsupported
  // observation.
  const mismatched = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/user-error-negative.js:8:1: error[OSEO2001]: Other: bad\n" +
        "OSEO_THROWN Other\n",
    ),
  );
  assert.equal(mismatched.classification, "semantic-failure");
  assert.equal(mismatched.observation.errorType, "Other");
  // A thrown value the identity rules do not reach keeps the narrower
  // runtime-error-observation gap.
  const unreachable = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/user-error-negative.js:8:1: error[OSEO2001]: " +
        "Unhandled JavaScript throw.\n",
    ),
  );
  assert.equal(unreachable.classification, "unsupported-profile-feature");
  assert.equal(
    unreachable.observation.unsupportedCapability,
    "runtime-error-observation",
  );
  // Only the terminal marker is the runtime's. A marker-shaped line a
  // program printed on its own before an untyped throw is program
  // output, so it must not be read as an observed identity.
  const forged = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "OSEO_THROWN Test262Error\n" +
        "test/user-error-negative.js:8:1: error[OSEO2001]: " +
        "Unhandled JavaScript throw.\n",
    ),
  );
  assert.equal(forged.observation.errorType, undefined);
  assert.equal(forged.classification, "unsupported-profile-feature");
  assert.equal(
    forged.observation.unsupportedCapability,
    "runtime-error-observation",
  );
});

test("keeps user-thrown runtime-boundary text as a failure", async () => {
  const source = `/*---
---*/
throw new Error("Primitive wrapper objects are not admitted yet.");
`;
  const parsed = parseTest262Case(source, "test/user-throw.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respondStderr(
      "test/user-throw.js:3:1: error[OSEO2001]: Error: " +
        "Primitive wrapper objects are not admitted yet.\n" +
        "OSEO_THROWN Error\n",
    ),
    ["error-intrinsics"],
  );
  assert.equal(result.classification, "semantic-failure");
  assert.equal(result.observation.failedPhase, "runtime");
  assert.equal(result.observation.unsupportedCapability, undefined);
});

test("classifies unsupported features without native execution", async () => {
  const parsed = parseTest262Case(
    "/*---\nfeatures: [default-parameters]\n---*/\n",
    "test/example.js",
    revision,
  );
  const executor: Test262Executor = {
    execute(): Promise<CliResult> {
      throw new Error("must not execute");
    },
  };
  const result = await executeTest262Case(
    "/*---\nfeatures: [default-parameters]\n---*/\n",
    parsed,
    new Set<string>(),
    harnesses,
    executor,
  );
  assert.equal(result.classification, "unsupported-profile-feature");
});

test("an unsupported import() form keeps its profile diagnostic", async () => {
  const source =
    '/*---\nfeatures: [dynamic-import]\n---*/\nvar name = "x";\nimport(name);';
  const parsed = parseTest262Case(source, "test/import.js", revision);
  let executions = 0;
  const result = await executeTest262Case(
    source,
    parsed,
    new Set(["dynamic-import"]),
    harnesses,
    {
      async execute() {
        executions += 1;
        return {
          exitStatus: 1,
          stdout: "",
          stderr:
            "test/import.js:2:1: error[OSEO1001]: " +
            "ImportExpression is outside the M1 profile.\n",
        };
      },
    },
    ["dynamic-source"],
  );
  assert.ok(executions > 0);
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(result.observation.unsupportedCapability, "profile-syntax");
  assert.match(result.observation.detail!, /ImportExpression/u);
  assert.deepEqual(result.unsupportedFeatures, []);
});

test("dynamic import is an admitted feature", async () => {
  const subset = parseReviewedSubset(
    await readFile(new URL("./test262/subset.yaml", import.meta.url), "utf8"),
  );
  assert.ok(subset.supportedFeatures.includes("dynamic-import"));
  const source =
    "/*---\nfeatures: [dynamic-import, unsupported-example]\n---*/\n1;";
  const parsed = parseTest262Case(source, "test/import.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set(["dynamic-import"]),
    harnesses,
    {
      async execute() {
        return assert.fail("the other unadmitted feature must block execution");
      },
    },
  );
  assert.deepEqual(result.unsupportedFeatures, ["unsupported-example"]);
});

test("a refused import() request is never an expected negative", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-import-"));
  try {
    const source =
      "/*---\nflags: [module]\nnegative:\n  phase: resolution\n" +
      "  type: SyntaxError\nfeatures: [dynamic-import]\n---*/\n" +
      'import "./missing-static.mjs";\nimport("./missing-dynamic.mjs");\n';
    const sourcePath = join(directory, "case.js");
    await writeFile(sourcePath, source);
    const parsed = parseTest262Case(source, "case.js", revision);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set(["dynamic-import"]),
      harnesses,
      {
        async execute() {
          return assert.fail("a refused build runs no variant");
        },
      },
      [],
      { rootPath: directory, sourcePath },
    );
    // The static failure comes first, but the refused request still
    // makes the build a subset boundary.
    assert.equal(result.classification, "unsupported-profile-feature");
    assert.equal(
      result.observation.unsupportedCapability,
      "static-specifier-import-build",
    );
    const detail = result.observation.detail!;
    assert.match(detail, /^case\.js:9:8: error\[OSEO3001\]/u);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("a target shared with a static import is still a boundary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-import-"));
  try {
    const source =
      "/*---\nflags: [module]\nnegative:\n  phase: resolution\n" +
      "  type: SyntaxError\nfeatures: [dynamic-import]\n---*/\n" +
      'import "./missing.mjs";\nimport("./missing.mjs");\n';
    const sourcePath = join(directory, "case.js");
    await writeFile(sourcePath, source);
    const parsed = parseTest262Case(source, "case.js", revision);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set(["dynamic-import"]),
      harnesses,
      {
        async execute() {
          return assert.fail("a refused build runs no variant");
        },
      },
      [],
      { rootPath: directory, sourcePath },
    );
    assert.equal(result.classification, "unsupported-profile-feature");
    assert.equal(
      result.observation.unsupportedCapability,
      "static-specifier-import-build",
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("a target's Function call keeps its profile classification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-import-"));
  try {
    const source =
      "/*---\nflags: [module, async]\nfeatures: [dynamic-import]\n---*/\n" +
      'import("./target.mjs").then(() => $DONE(), $DONE);\n';
    const sourcePath = join(directory, "case.js");
    await writeFile(sourcePath, source);
    await writeFile(
      join(directory, "target.mjs"),
      "export const global = Function('return this;')();\n",
    );
    const parsed = parseTest262Case(source, "case.js", revision);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set(["dynamic-import"]),
      harnesses,
      {
        async execute() {
          return assert.fail("a rejected build runs no variant");
        },
      },
      [],
      { rootPath: directory, sourcePath },
    );
    assert.equal(result.classification, "unsupported-profile-feature");
    assert.equal(result.observation.unsupportedCapability, "profile-syntax");
    assert.match(result.observation.detail!, /Function constructor/u);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("admitted super tag exposes the global-code parse negatives", async () => {
  const subset = parseReviewedSubset(
    await readFile(new URL("./test262/subset.yaml", import.meta.url), "utf8"),
  );
  const supported = new Set(subset.supportedFeatures);
  const suite = new URL("./", import.meta.resolve("test262/package.json"));
  const entries = subset.tests.filter((entry) =>
    entry.path.startsWith("test/language/global-code/super-"),
  );
  assert.deepEqual(
    entries.map((entry) => entry.path),
    [
      "test/language/global-code/super-call-arrow.js",
      "test/language/global-code/super-call.js",
      "test/language/global-code/super-prop-arrow.js",
      "test/language/global-code/super-prop.js",
    ],
  );
  await Promise.all(
    entries.map(async (entry) => {
      const source = await readFile(new URL(entry.path, suite), "utf8");
      const parsed = parseTest262Case(source, entry.path, subset.suiteRevision);
      assert.ok(parsed.case.features.includes("super"));
      const result = await executeTest262Case(
        source,
        parsed,
        supported,
        harnesses,
        {
          async execute() {
            return assert.fail("a parse negative must not execute");
          },
        },
        entry.dependencies,
      );
      assert.equal(result.classification, "expected-negative", entry.path);
      assert.equal(result.classification, entry.expectedClassification);
      assert.deepEqual(result.observation, {
        errorType: "SyntaxError",
        failedPhase: "parse",
        passed: false,
      });
      assert.deepEqual(result.unsupportedFeatures, []);
    }),
  );
});

type ComparedValue = number | readonly number[];

/** Run a harness, then a probe Script in the same realm, as a test body. */
function probeResizableBufferHarness(harness: string, probe: string): string {
  const context = createContext({
    assert: Object.assign(
      (value: boolean, message: string) => assert.ok(value, message),
      {
        compareArray(
          actual: readonly ComparedValue[],
          expected: readonly ComparedValue[],
          message: string,
        ): void {
          assert.deepEqual(actual, expected, message);
        },
        sameValue(actual: string, expected: string): void {
          assert.equal(actual, expected);
        },
      },
    ),
  });
  runInContext(harness, context);
  const observed: unknown = runInContext(probe, context);
  assert.ok(isString(observed));
  return observed;
}

async function resizableBufferHarnesses(): Promise<{
  readonly reviewed: string;
  readonly upstream: string;
}> {
  return {
    reviewed: await readFile(
      new URL("test262/harness/resizableArrayBufferUtils.js", import.meta.url),
      "utf8",
    ),
    upstream: await readFile(
      new URL(
        "harness/resizableArrayBufferUtils.js",
        import.meta.resolve("test262/package.json"),
      ),
      "utf8",
    ),
  };
}

test("resizable-buffer harness keeps the upstream bindings", async () => {
  const { reviewed, upstream } = await resizableBufferHarnesses();
  const constantNames = [
    "MyUint8Array",
    "MyFloat32Array",
    "MyBigInt64Array",
    "builtinCtors",
    "floatCtors",
    "ctors",
  ];
  // Each probe runs as a separate Script in the harness's realm, so it sees
  // the harness's top-level lexical bindings as a test body does.
  const probe = `JSON.stringify({
    ctors: ctors.map((C) => [C.name, C === globalThis[C.name]]),
    floatCtors: floatCtors.map((C) => [C.name, C === globalThis[C.name]]),
    subclasses: [MyUint8Array, MyFloat32Array, MyBigInt64Array].map((C) => [
      C.name,
      Object.getPrototypeOf(C) === globalThis[C.name.slice(2)],
      Object.getPrototypeOf(C.prototype) ===
        globalThis[C.name.slice(2)].prototype,
      new C(1) instanceof C,
    ]),
    subclassMembers: [
      ctors.includes(MyUint8Array),
      ctors.includes(MyFloat32Array),
      ctors.includes(MyBigInt64Array),
      floatCtors.includes(MyFloat32Array),
    ],
    buffers: ctors.map((C) => {
      const rab = CreateRabForTest(C);
      return [rab.resizable, rab.byteLength, rab.maxByteLength,
        ToNumbers(new C(rab))];
    }),
    collected: (() => {
      const rab = CreateResizableArrayBuffer(4, 8);
      const values = [];
      CollectValuesAndResize(1n, values, rab, 2, 6);
      CollectValuesAndResize(2, values, rab, 2, 6);
      return [values, rab.byteLength];
    })(),
    iterated: (() => {
      const rab = CreateRabForTest(Uint8Array);
      TestIterationAndResize(new Uint8Array(rab).entries(),
        [[0, 0], [1, 2], [2, 4], [3, 6], [4, 0], [5, 0]], rab, 2, 6);
      return rab.byteLength;
    })(),
  })`;
  assert.equal(
    probeResizableBufferHarness(reviewed, probe),
    probeResizableBufferHarness(upstream, probe),
  );
  // Every upstream binding is a constant, and the reviewed copy keeps it so.
  const constants = constantNames
    .map(
      (name) =>
        `(() => { try { ${name} = null; return "written"; } ` +
        `catch (error) { return error.constructor.name; } })()`,
    )
    .join(" + ',' + ");
  for (const harness of [reviewed, upstream]) {
    assert.equal(
      probeResizableBufferHarness(harness, constants),
      constantNames.map(() => "TypeError").join(","),
    );
    // The pinned host defines Float16Array, so both probes select it.
    assert.equal(
      probeResizableBufferHarness(
        harness,
        "floatCtors.map((C) => C.name).join()",
      ),
      "Float32Array,Float64Array,MyFloat32Array,Float16Array",
    );
  }
  // Upstream's internal factory is the one binding the adaptation drops.
  assert.equal(
    probeResizableBufferHarness(upstream, "typeof subClass"),
    "function",
  );
  assert.equal(
    probeResizableBufferHarness(reviewed, "typeof subClass"),
    "undefined",
  );
  assert.doesNotMatch(reviewed, /\bFunction\s*\(/u);
});

test("admits the reviewed resizable-buffer harness", async () => {
  const { reviewed, upstream } = await resizableBufferHarnesses();
  const definitions = parseHarnessDefinitions(
    upstream,
    "resizableArrayBufferUtils.js",
  );
  const admitted = {
    ...harnesses,
    includes: new Map([["resizableArrayBufferUtils.js", reviewed]]),
    upstreamDefinitions: new Map([
      ["resizableArrayBufferUtils.js", definitions],
    ]),
  };
  const source = `/*---
includes: [resizableArrayBufferUtils.js]
---*/
[${definitions.join(", ")}];
`;
  const parsed = parseTest262Case(source, "test/harness-rab.js", revision);
  const requests: string[] = [];
  const result = await executeTest262Case(
    source,
    parsed,
    new Set(),
    admitted,
    {
      async execute(request) {
        requests.push(request.source);
        return await Promise.resolve(successfulResult());
      },
    },
    ["functions"],
  );
  assert.equal(result.classification, "pass");
  assert.ok(requests.length > 0);
  for (const request of requests) assert.ok(request.includes(reviewed));
});

async function temporalHelpersHarnesses(): Promise<{
  readonly reviewed: string;
  readonly upstream: string;
}> {
  return {
    reviewed: await readFile(
      new URL("test262/harness/temporalHelpers.js", import.meta.url),
      "utf8",
    ),
    upstream: await readFile(
      new URL(
        "harness/temporalHelpers.js",
        import.meta.resolve("test262/package.json"),
      ),
      "utf8",
    ),
  };
}

/** Run a harness, then a probe Script in the same fresh realm. */
function probeTemporalHelpersHarness(harness: string, probe: string): string {
  const context = createContext({});
  runInContext(harness, context);
  const observed: unknown = runInContext(probe, context);
  assert.ok(isString(observed));
  return observed;
}

test("temporal helpers harness keeps the upstream observers", async () => {
  const { reviewed, upstream } = await temporalHelpersHarnesses();
  // Every key branch of formatPropertyName, primitive and object values,
  // skipToPrimitive, each trap, observeMethod's receiver and arguments, and
  // observeProperty's accessors with and without an object name.
  const probe = `(() => {
    const calls = [];
    const local = Symbol("local");
    const registered = Symbol.for("registered");
    const nested = {};
    function method() {}
    const bag = TemporalHelpers.propertyBagObserver(calls, {
      plain: 1, "two words": "x", 3: 2, "it's": 7, [local]: 4,
      [registered]: 5, [Symbol.iterator]: 6, nested, method,
      missing: undefined, skipped: "kept", nil: null,
    }, "bag", ["skipped"]);
    const reads = [
      +bag.plain, \`\${bag["two words"]}\`, +bag[3], +bag["it's"],
      +bag[local], +bag[registered], +bag[Symbol.iterator],
      bag.nested === nested, bag.method === method, bag.missing,
      bag.skipped, (() => {
        try { return String(bag.nil); }
        catch (error) { return error.constructor.name; }
      })(), "plain" in bag, local in bag,
      Object.keys(bag),
    ];
    const unnamed = TemporalHelpers.propertyBagObserver(calls, { a: 1 });
    reads.push(String(unnamed.a));
    reads.push(String(TemporalHelpers.toPrimitiveObserver(calls, undefined,
      "empty")));
    const target = {
      value: 2,
      add(left, right) { return [this === target, left + right + this.value]; },
    };
    TemporalHelpers.observeMethod(calls, target, "add", "target");
    TemporalHelpers.observeMethod(calls, target, "add");
    reads.push(target.add(3, 4));
    const observed = {};
    TemporalHelpers.observeProperty(calls, observed, "plain", 8, "observed");
    TemporalHelpers.observeProperty(calls, observed, local, 9);
    TemporalHelpers.observeProperty(calls, observed, 2, 10, "observed");
    observed.plain = 0;
    reads.push(observed.plain, observed[local], observed[2],
      Object.getOwnPropertyDescriptor(observed, "plain").enumerable);
    return JSON.stringify({ calls, reads });
  })()`;
  const observed = probeTemporalHelpersHarness(reviewed, probe);
  assert.equal(observed, probeTemporalHelpersHarness(upstream, probe));
  assert.match(observed, /get bag\[Symbol\.for\('registered'\)\]/u);
  assert.match(observed, /call target\.add/u);
  // The reviewed object keeps exactly the four generic observers, and the
  // copy reads no global outside the standard ones they need.
  assert.deepEqual(parseHarnessObjectMembers(reviewed).get("TemporalHelpers"), [
    "observeProperty",
    "observeMethod",
    "propertyBagObserver",
    "toPrimitiveObserver",
  ]);
  const upstreamMembers =
    parseHarnessObjectMembers(upstream).get("TemporalHelpers") ?? [];
  assert.ok(upstreamMembers.includes("substituteMethod"));
  assert.ok(upstreamMembers.includes("assertDuration"));
  assert.deepEqual(
    [...unresolvedReferenceNames(reviewed, "script")].toSorted(),
    [
      "Number",
      "Object",
      "Proxy",
      "Reflect",
      "String",
      "Symbol",
      "arguments",
      "undefined",
    ],
  );
  assert.ok(unresolvedReferenceNames(upstream, "script").has("Temporal"));
});

test("parses only literal keys of harness object literals", () => {
  const members = parseHarnessObjectMembers(`
var Listed = { a: 1, "b c": 2, ["d"]: 3, e() {}, get f() { return 1; } };
const Spread = { ...Listed, g: 1 };
let Computed = { [Symbol.iterator]: 1 };
var Numbered = { 1: 1 };
var Plain = 1, Second = { h: 1 };
function Declared() {}
{ var Nested = { i: 1 }; }
`);
  assert.deepEqual(
    [...members],
    [
      ["Listed", ["a", "b c", "d", "e", "f"]],
      ["Second", ["h"]],
    ],
  );
});

test("builds a case that reads $262.agent with the test262 host", async () => {
  const agentHarnesses = {
    ...harnesses,
    includes: new Map([
      ...harnesses.includes,
      ["atomicsHelper.js", "$262.agent.timeouts = {};"],
    ]),
  };
  const cases = [
    "/*---\nincludes: [atomicsHelper.js]\n---*/\n",
    "/*---\nfeatures: [Atomics]\n---*/\n$262.agent.start('');\n",
    '/*---\nfeatures: [Atomics]\n---*/\n$262["agent"].sleep(1);\n',
    "/*---\nfeatures: [Atomics]\n---*/\n$262.agent ??= 1;\n",
    "/*---\nfeatures: [Atomics]\n---*/\n[x = $262.agent] = [];\n",
  ] as const;
  await Promise.all(
    cases.map(async (source) => {
      const parsed = parseTest262Case(source, "test/agent-case.js", revision);
      const hosts: (boolean | undefined)[] = [];
      const result = await executeTest262Case(
        source,
        parsed,
        new Set(["Atomics"]),
        agentHarnesses,
        {
          async execute(request) {
            hosts.push(request.test262Host);
            return successfulResult();
          },
        },
        ["atomics-single-agent", "atomics-and-shared-memory"],
      );
      assert.equal(result.classification, "pass");
      assert.ok(hosts.length > 0);
      assert.ok(hosts.every((host) => host === true));
    }),
  );
});

test("builds a realm case with the test262 host", async () => {
  const cases = [
    "/*---\nfeatures: [cross-realm]\n---*/\n$262.createRealm().global;\n",
    '/*---\nfeatures: [cross-realm]\n---*/\n$262["createRealm"]();\n',
    "/*---\nfeatures: [cross-realm]\n---*/\n$262.global.Array;\n",
    "/*---\nfeatures: [cross-realm]\n---*/\n$262?.createRealm();\n",
  ] as const;
  await Promise.all(
    cases.map(async (source) => {
      const parsed = parseTest262Case(source, "test/realm-case.js", revision);
      const hosts: (boolean | undefined)[] = [];
      const result = await executeTest262Case(
        source,
        parsed,
        new Set(["cross-realm"]),
        harnesses,
        {
          async execute(request) {
            hosts.push(request.test262Host);
            return successfulResult();
          },
        },
        ["functions"],
      );
      assert.equal(result.classification, "pass");
      assert.ok(hosts.length > 0);
      assert.ok(hosts.every((host) => host === true));
    }),
  );
  // Without the admitted feature, the frontmatter still withholds the case.
  const source = "/*---\nfeatures: [cross-realm]\n---*/\n$262.createRealm();\n";
  const parsed = parseTest262Case(source, "test/realm-gap.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      async execute() {
        return assert.fail("an unadmitted realm case must not execute");
      },
    },
    ["functions"],
  );
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.deepEqual(result.unsupportedFeatures, ["cross-realm"]);
});

test("records a deterministic scheduler outside the agent host", async () => {
  const cases = [
    ["/*---\nflags: [async]\n---*/\n$DONE();\n", "deterministic-logical-clock"],
    [
      "/*---\nflags: [async]\n---*/\n$262.agent.sleep(1);\n$DONE();\n",
      undefined,
    ],
  ] as const;
  for (const [source, scheduler] of cases) {
    const parsed = parseTest262Case(source, "test/async-case.js", revision);
    // eslint-disable-next-line no-await-in-loop -- Cases run in order.
    const result = await executeTest262Case(
      source,
      parsed,
      new Set(),
      harnesses,
      {
        async execute() {
          return {
            exitStatus: 0,
            stderr: "",
            stdout: `${asyncCompletionMarker}\n`,
          };
        },
      },
      ["atomics-and-shared-memory"],
    );
    assert.equal(result.classification, "pass");
    assert.ok(result.execution != null);
    assert.equal(result.execution.scheduler, scheduler);
    assert.equal("scheduler" in result.execution, scheduler != null);
  }
});

test("selects the observing rejection policy for every request", async () => {
  // ADR 0030: the runner always observes unhandled rejections, whatever
  // the goal, strictness, completion contract, or test262 host selection.
  const cases = [
    { flags: "", completion: "" },
    { flags: "async", completion: `${asyncCompletionMarker}\n` },
    { flags: "CanBlockIsFalse", completion: "" },
    { flags: "onlyStrict", completion: "" },
    { flags: "raw", completion: "" },
  ];
  await Promise.all(
    cases.map(async ({ flags, completion }) => {
      const source = `/*---\nflags: [${flags}]\n---*/\nAtomics.wait;\n`;
      const parsed = parseTest262Case(source, "test/policy.js", revision);
      const requests: Test262ExecutionRequest[] = [];
      const result = await executeTest262Case(
        source,
        parsed,
        new Set(["Atomics"]),
        harnesses,
        {
          async execute(request) {
            requests.push(request);
            return { exitStatus: 0, stderr: "", stdout: completion };
          },
        },
        ["atomics-single-agent"],
      );
      assert.equal(result.classification, "pass", flags);
      assert.ok(requests.length > 0);
      for (const request of requests) {
        assert.equal(request.unhandledRejectionPolicy, "observe", flags);
      }
    }),
  );
  const directory = await mkdtemp(join(tmpdir(), "oseo-rejection-policy-"));
  try {
    const source = "/*---\nflags: [module]\n---*/\nexport {};\n";
    const parsed = parseTest262Case(source, "test/policy.js", revision);
    const requests: Test262ExecutionRequest[] = [];
    await writeFile(join(directory, "policy.js"), source);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set<string>(),
      harnesses,
      {
        async execute(request) {
          requests.push(request);
          return await Promise.resolve(successfulResult());
        },
      },
      ["module-linking"],
      { rootPath: directory, sourcePath: join(directory, "policy.js") },
    );
    assert.equal(result.classification, "pass");
    assert.ok(requests.length > 0);
    for (const request of requests) {
      assert.equal(request.mode, "module");
      assert.equal(request.unhandledRejectionPolicy, "observe");
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("selects the agent policy for every reviewed variant", async () => {
  await Promise.all(
    ["CanBlockIsFalse", "CanBlockIsTrue", ""].map(async (flag) => {
      const source = `/*---\nflags: [${flag}]\n---*/\nAtomics.wait;\n`;
      const parsed = parseTest262Case(source, "test/agent-policy.js", revision);
      const requests: Test262ExecutionRequest[] = [];
      const result = await executeTest262Case(
        source,
        parsed,
        new Set(["Atomics"]),
        harnesses,
        {
          async execute(request) {
            requests.push(request);
            assert.equal(
              request.mainAgentCanBlock,
              flag === "CanBlockIsFalse" ? false : undefined,
            );
            assert.equal(
              request.test262Host,
              flag === "CanBlockIsFalse" ? true : undefined,
            );
            return successfulResult();
          },
        },
        ["atomics-single-agent"],
      );
      assert.equal(result.classification, "pass");
      assert.equal(requests.length, 4);
      assert.deepEqual(
        new Set(requests.map((r) => r.specialization)),
        new Set(["disabled", "enabled"]),
      );
      assert.equal(
        requests.filter((r) => r.fragment?.strict === true).length,
        2,
      );
    }),
  );
});

test("builds a case that only names $262.agent in text plainly", async () => {
  const source =
    "/*---\nfeatures: [Atomics]\n---*/\n" +
    "// $262.agent is not read here.\n" +
    'const label = "$262.agent";\n';
  const parsed = parseTest262Case(source, "test/agent-text.js", revision);
  let executions = 0;
  const result = await executeTest262Case(
    source,
    parsed,
    new Set(["Atomics"]),
    harnesses,
    {
      async execute(request) {
        executions += 1;
        assert.equal(request.test262Host, undefined);
        return { exitStatus: 0, stderr: "", stdout: "" };
      },
    },
    ["atomics-single-agent"],
  );
  assert.ok(executions > 0);
  assert.equal(result.classification, "pass");
});

test("builds a case that writes or deletes a host member", async () => {
  // Each form evaluates `$262` before it writes or deletes the member, so
  // the case needs the host that installs the binding.
  const bodies = [
    "$262.agent = undefined;\n",
    "delete $262.agent;\n",
    "({ value: $262.agent } = { value: 1 });\n",
    "[$262.agent, ...$262.agent] = [1];\n",
    "for ($262.agent of []) {}\n",
    "$262.global = undefined;\n",
    "delete $262.createRealm;\n",
  ] as const;
  await Promise.all(
    bodies.map(async (body) => {
      const source = `/*---\nfeatures: [Atomics]\n---*/\n${body}`;
      const parsed = parseTest262Case(source, "test/host-write.js", revision);
      const hosts: (boolean | undefined)[] = [];
      const result = await executeTest262Case(
        source,
        parsed,
        new Set(["Atomics"]),
        harnesses,
        {
          async execute(request) {
            hosts.push(request.test262Host);
            return successfulResult();
          },
        },
        ["atomics-single-agent"],
      );
      assert.equal(result.classification, "pass");
      assert.ok(hosts.length > 0);
      assert.ok(hosts.every((host) => host === true));
    }),
  );
});

test("withholds a case that references the $262 host binding", async () => {
  const cases = [
    "assert.throws(ReferenceError, () => { $262.gc(); });\n",
    "const host = $262;\n",
    "$262.agent.start(''); $262.detachArrayBuffer;\n",
    // A declaration in another scope does not shadow the reference.
    "function local($262) {}\nassert.throws(Error, () => $262.gc());\n",
    "{ let $262; }\n$262.gc();\n",
    "function withDefault(value = $262) {}\n",
    // A parameter default, a computed key, and a discriminant do not see
    // the declarations of the body they precede, and a strict block
    // function stays inside its block.
    "function shadowed(value = $262) { var $262; }\n",
    "({ [$262]($262) {} });\n",
    "switch ($262) { case 1: let $262; }\n",
    '"use strict";\n{ function $262() {} }\n$262.gc();\n',
    "class Leak { static { var $262; } }\n$262.gc();\n",
    // A `with` object is evaluated outside its own object environment,
    // which reaches no reference after the statement.
    "with ($262) {}\n",
    "with ({ $262: 1 }) {}\n$262.gc();\n",
  ];
  await Promise.all(
    cases.map(async (body) => {
      const source = `/*---\n---*/\n${body}`;
      const parsed = parseTest262Case(source, "test/host.js", revision);
      const result = await executeTest262Case(
        source,
        parsed,
        new Set<string>(),
        harnesses,
        {
          async execute() {
            return assert.fail("a host-binding case must not execute");
          },
        },
        ["functions"],
      );
      assert.equal(result.classification, "unsupported-profile-feature");
      // The native test262 host provides only `agent`, `createRealm`, and
      // `global`, so a case that also reads another member is withheld.
      assert.equal(result.observation.unsupportedCapability, "host-binding");
    }),
  );
});

test("executes a case that names $262 without referencing it", async () => {
  const source =
    "/*---\n---*/\n" +
    "// $262.evalScript is not called here.\n" +
    'const label = "$262";\n' +
    "const object = { $262: 1 };\n" +
    "object.$262;\n" +
    "typeof $262;\n" +
    "function local($262) { return $262; }\n" +
    "function hoisted() { { var $262; } return $262; }\n" +
    "try {} catch ($262) { $262; }\n" +
    "class Static { static { { var $262 = 1; } $262; } }\n";
  const parsed = parseTest262Case(source, "test/host-text.js", revision);
  let executions = 0;
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      async execute() {
        executions += 1;
        return successfulResult();
      },
    },
    ["functions"],
  );
  assert.ok(executions > 0);
  assert.equal(result.classification, "pass");
});

test("executes a case whose with object may provide $262", async () => {
  const cases = [
    "with ({ $262: { gc() {} } }) { $262.gc(); }\n",
    // A function inside the body keeps the object environment.
    "var host = { $262: { gc() {} } };\n" +
      "with (host) { (function () { return $262.gc(); })(); }\n",
  ];
  await Promise.all(
    cases.map(async (body) => {
      const source = `/*---\nflags: [noStrict]\n---*/\n${body}`;
      const parsed = parseTest262Case(source, "test/host-with.js", revision);
      let executions = 0;
      const result = await executeTest262Case(
        source,
        parsed,
        new Set<string>(),
        harnesses,
        {
          async execute() {
            executions += 1;
            return successfulResult();
          },
        },
        ["functions"],
      );
      assert.ok(executions > 0);
      assert.equal(result.classification, "pass");
    }),
  );
});

test("executes a module that only re-exports $262", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-host-"));
  try {
    await writeFile(
      join(directory, "host_FIXTURE.js"),
      "export const $262 = 1;\n",
    );
    const run = async (body: string): Promise<Test262Result> => {
      const source = `/*---\nflags: [module]\n---*/\n${body}`;
      const parsed = parseTest262Case(source, "test/host-export.js", revision);
      await writeFile(join(directory, "host-export.js"), source);
      return await executeTest262Case(
        source,
        parsed,
        new Set<string>(),
        harnesses,
        { execute: async () => await Promise.resolve(successfulResult()) },
        ["module-linking"],
        {
          rootPath: directory,
          sourcePath: join(directory, "host-export.js"),
        },
      );
    };
    // A re-export names another module's export, so the case executes.
    const reexported = await run(
      'export { $262 } from "./host_FIXTURE.js";\n' +
        'export { $262 as host } from "./host_FIXTURE.js";\n',
    );
    assert.equal(reexported.classification, "pass");
    // A re-export declares no local binding, so a read still references
    // the unresolved host binding.
    const read = await run(
      'export { $262 } from "./host_FIXTURE.js";\n$262.gc();\n',
    );
    assert.equal(read.classification, "unsupported-profile-feature");
    assert.equal(read.observation.unsupportedCapability, "host-binding");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("withholds missing includes but executes admitted/raw cases", async () => {
  let executions = 0;
  const run = async (
    include: string,
    flags: string = "",
  ): Promise<Test262Result> => {
    const source = `/*---
includes: [${include}]
${flags}---*/
assert(true);
`;
    return await executeTest262Case(
      source,
      parseTest262Case(source, "test/missing-include.js", revision),
      new Set<string>(),
      harnesses,
      {
        execute: async (request) => {
          executions += 1;
          if (include === "propertyHelper.js") {
            assert.match(request.source, /function verifyProperty/u);
          } else {
            assert.equal(request.source, source);
          }
          return await Promise.resolve(successfulResult());
        },
      },
      ["iterator-protocol"],
    );
  };
  const withheld = await Promise.all(
    ["testIntl.js", "unknownHelper.js"].map((include) => run(include)),
  );
  for (const result of withheld) {
    assert.equal(result.classification, "unsupported-profile-feature");
    assert.equal(result.observation.unsupportedCapability, "harness-include");
    assert.equal(
      result.observation.detail,
      "Not executed: the case requires the unadmitted harness " +
        `${result.case.includes[0]}.`,
    );
    assert.deepEqual(result.dependencies, ["iterator-protocol"]);
    assert.equal(result.observation.failureKind, undefined);
  }
  assert.equal(executions, 0);
  assert.equal((await run("propertyHelper.js")).classification, "pass");
  const admittedExecutions = executions;
  assert.ok(admittedExecutions > 0);
  assert.equal(
    (await run("unknownHelper.js", "flags: [raw]\n")).classification,
    "pass",
  );
  assert.ok(executions > admittedExecutions);
});

test("withholds a case that reads an omitted harness definition", async () => {
  const omitting = {
    ...harnesses,
    includes: new Map([
      ...harnesses.includes,
      ["regExpUtils.js", "function matchValidator() {}\nconst shared = 1;"],
    ]),
    upstreamDefinitions: new Map([
      ["regExpUtils.js", ["buildString", "matchValidator", "shared"]],
    ]),
  };
  const run = async (body: string): Promise<Test262Result> => {
    const flags = body.includes("with") ? "flags: [noStrict]\n" : "";
    const source = `/*---\n${flags}includes: [regExpUtils.js]\n---*/\n` + body;
    const parsed = parseTest262Case(source, "test/harness.js", revision);
    return await executeTest262Case(
      source,
      parsed,
      new Set<string>(),
      omitting,
      { execute: async () => await Promise.resolve(successfulResult()) },
      ["functions"],
    );
  };
  const withheld = await Promise.all(
    [
      "function local(buildString) {}\nbuildString({ loneCodePoints: [] });\n",
      // A reference outside the `with` body still reaches no object
      // environment.
      "with (buildString) {}\n",
      "with ({ buildString() {} }) {}\nbuildString();\n",
    ].map(run),
  );
  for (const omitted of withheld) {
    assert.equal(omitted.classification, "unsupported-profile-feature");
    assert.equal(
      omitted.observation.unsupportedCapability,
      "harness-definition",
    );
    assert.match(omitted.observation.detail ?? "", /omits buildString\./u);
  }
  // A provided definition, a name only in text, and a local declaration
  // of the omitted name all execute as usual.
  const executed = await Promise.all(
    [
      "matchValidator([], 0, '');\n",
      "// buildString\nconst text = 'buildString';\n",
      "function buildString() {}\nbuildString();\n",
      "const buildString = () => 1;\nbuildString();\n",
      // The `with` object may provide the omitted name.
      "with ({ buildString() {} }) { buildString({ loneCodePoints: [] }); }\n",
    ].map(run),
  );
  for (const result of executed) assert.equal(result.classification, "pass");
});

test("names an unavailable host binding as a capability boundary", async () => {
  const source = "/*---\n---*/\nArray.print = globalThis.print;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      async execute(): Promise<CliResult> {
        return await Promise.resolve({
          exitStatus: 1,
          stderr:
            "test/example.js:3:1: error[OSEO2001]: " +
            "ReferenceError: print is not defined.\n" +
            "OSEO_THROWN ReferenceError\n",
          stdout: "",
        });
      },
    },
    ["functions"],
  );
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(result.observation.unsupportedCapability, "host-binding");
});

test("keeps an ordinary unresolvable reference a failure", async () => {
  const source = "/*---\n---*/\nmissingName;\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      async execute(): Promise<CliResult> {
        return await Promise.resolve({
          exitStatus: 1,
          stderr:
            "test/example.js:3:1: error[OSEO2001]: " +
            "ReferenceError: missingName is not defined.\n" +
            "OSEO_THROWN ReferenceError\n",
          stdout: "",
        });
      },
    },
    ["functions"],
  );
  // Only the reviewed host-binding names are a capability boundary; every
  // other unresolvable reference stays an observed disagreement.
  assert.equal(result.classification, "semantic-failure");
  assert.equal(result.observation.unsupportedCapability, undefined);
});

test("names an unhandled rejection with a typed reason", async () => {
  const source = "/*---\n---*/\nPromise.reject(new TypeError('r'));\n";
  const parsed = parseTest262Case(source, "test/example.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      async execute(): Promise<CliResult> {
        return await Promise.resolve({
          exitStatus: 1,
          stderr:
            "test/example.js:3:1: error[OSEO2001]: " +
            "Unhandled promise rejection.\nOSEO_THROWN TypeError\n",
          stdout: "",
        });
      },
    },
    ["functions"],
  );
  // The reason's kind marker still follows the boundary text, so the
  // rejection is recognized before the uncaught-throw bail to stay
  // symmetric with a rejection whose reason is an ordinary value.
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(
    result.observation.unsupportedCapability,
    "unhandled-rejection-policy",
  );
});

test("recognizes strict early errors as expected parse failures", async () => {
  const source = `/*---
negative:
  phase: parse
  type: SyntaxError
flags: [onlyStrict]
---*/
(function (value, value) {});
`;
  const parsed = parseTest262Case(source, "test/negative.js", revision);
  const executor: Test262Executor = {
    execute(): Promise<CliResult> {
      throw new Error("must not execute");
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
  );
  assert.equal(result.classification, "expected-negative");
  assert.equal(result.observation.errorType, "SyntaxError");
});

test("uses the pinned resolver for RegExp parse negatives", async () => {
  const source = `/*---
features: [regexp-unicode-property-escapes]
negative:
  phase: parse
  type: SyntaxError
---*/
const value = /\\p{ASCII=Y}/u;
`;
  const parsed = parseTest262Case(source, "test/regexp-negative.js", revision);
  const executor: Test262Executor = {
    execute(): Promise<CliResult> {
      throw new Error("must not execute");
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set(["regexp-unicode-property-escapes"]),
    harnesses,
    executor,
  );
  assert.equal(result.classification, "expected-negative");
  assert.equal(result.observation.errorType, "SyntaxError");
});

test("serializes reviewed manifests without volatile metadata", () => {
  const serialized = serializeTest262Manifest({
    results: [],
    suiteRevision: revision,
    summary: {
      dependencies: [],
      expectedNegatives: 0,
      groups: [],
      harnessFailures: 0,
      infrastructureFailures: 0,
      passes: 0,
      semanticFailures: 0,
      unsupportedProfileFeatures: 0,
    },
  });
  assert.doesNotMatch(serialized.indexText, /timestamp|generatedAt/u);
  assert.ok(serialized.indexText.endsWith("\n"));
  assert.deepEqual(serialized.partitions, []);
  const parity = serializeTargetParity(serialized, revision);
  assert.match(parity, /canonicalDigest: >-/u);
  assert.ok(parity.split("\n").every((line) => line.length <= 80));
});

test("partitions reviewed records by deterministic group and hash", () => {
  const results = [
    passingTest262Result("test/built-ins/Object/a.js"),
    passingTest262Result("test/language/expressions/a.js"),
    passingTest262Result("test/language/expressions/b.js"),
  ];
  const manifest = {
    results,
    suiteRevision: revision,
    summary: summarizeTest262(results),
  };
  const serialized = serializeTest262Manifest(manifest);
  assert.deepEqual(
    serialized.partitions.map(({ group, key, path }) => ({
      group,
      key,
      path,
    })),
    [
      {
        group: "built-ins/Object",
        key: "de",
        path: "results/built-ins/Object/de.yaml",
      },
      {
        group: "language/expressions",
        key: "1c",
        path: "results/language/expressions/1c.yaml",
      },
      {
        group: "language/expressions",
        key: "a7",
        path: "results/language/expressions/a7.yaml",
      },
    ],
  );
  const texts = new Map(
    serialized.partitions.map((partition) => [partition.path, partition.text]),
  );
  assert.deepEqual(
    parseReviewedManifest(
      serialized.indexText,
      (path) => texts.get(path) ?? assert.fail(`missing ${path}`),
    ),
    manifest,
  );

  assert.throws(
    () =>
      serializeTest262Manifest({
        ...manifest,
        results: [results[0]!, results[0]!],
      }),
    /result paths must be unique/u,
  );
});

test("target parity covers every record partition", () => {
  const firstResult = passingTest262Result(
    "test/language/expressions/example.js",
  );
  const secondResult: Test262Result = {
    ...firstResult,
    observation: { detail: "partition changed", passed: true },
  };
  const first = serializeTest262Manifest({
    results: [firstResult],
    suiteRevision: revision,
    summary: summarizeTest262([firstResult]),
  });
  const second = serializeTest262Manifest({
    results: [secondResult],
    suiteRevision: revision,
    summary: summarizeTest262([secondResult]),
  });
  assert.equal(first.indexText, second.indexText);
  assert.notEqual(test262ManifestDigest(first), test262ManifestDigest(second));
});

test("requires the manifest index to name every partition file", () => {
  const result = passingTest262Result("test/language/expressions/example.js");
  const serialized = serializeTest262Manifest({
    results: [result],
    suiteRevision: revision,
    summary: summarizeTest262([result]),
  });
  const paths = serialized.partitions.map(({ path }) => path);
  validateReviewedManifestFileSet(serialized.indexText, paths);
  assert.throws(
    () =>
      validateReviewedManifestFileSet(serialized.indexText, [
        ...paths,
        "results/language/expressions/ff.yaml",
      ]),
    /unexpected=.*ff\.yaml/u,
  );
  assert.throws(
    () => validateReviewedManifestFileSet(serialized.indexText, []),
    /missing=.*\.yaml/u,
  );
});

test("round-trips and shards the checked-in reviewed manifest", async () => {
  const indexText = await readFile(
    new URL("test262/results.yaml", import.meta.url),
    "utf8",
  );
  const canonicalIndex = normalizeReviewedManifestText(indexText);
  let activeReads = 0;
  let peakReads = 0;
  const partitions = await readSerializedManifestPartitions(
    canonicalIndex,
    async (path) => {
      activeReads += 1;
      peakReads = Math.max(peakReads, activeReads);
      try {
        return await readFile(
          new URL(`test262/${path}`, import.meta.url),
          "utf8",
        );
      } finally {
        activeReads -= 1;
      }
    },
  );
  assert.equal(peakReads, 1);
  const partitionTexts = new Map(
    partitions.map(({ path, text }) => [path, text]),
  );
  const reparsed = parseReviewedManifest(canonicalIndex, (path) => {
    const text = partitionTexts.get(path);
    if (text == null) throw new Error(`partition ${path} was not loaded`);
    return text;
  });
  assert.equal(serializeTest262Manifest(reparsed).indexText, canonicalIndex);
  assert.deepEqual(serializeTest262Manifest(reparsed).partitions, partitions);

  const shards = Array.from({ length: 12 }, (_, index) =>
    selectManifestShard(reparsed, { index: index + 1, total: 12 }),
  );
  assert.deepEqual(
    shards
      .flatMap((shard) => shard.results)
      .map((result) => result.case.path)
      .toSorted(),
    reparsed.results.map((result) => result.case.path).toSorted(),
  );
  assert.equal(
    new Set(
      shards.flatMap((shard) =>
        shard.results.map((result) => result.case.path),
      ),
    ).size,
    reparsed.results.length,
  );
  assert.equal(
    shards.reduce((total, shard) => total + shard.summary.passes, 0),
    reparsed.summary.passes,
  );
});

test("rejects malformed reviewed manifest entries", () => {
  assert.throws(
    () =>
      parseReviewedManifest(
        `partitions:
  - group: language/expressions
    key: 0a
    path: results/language/expressions/0a.yaml
suiteRevision: ${revision}
summary: {}
`,
        () => `group: language/expressions
key: 0a
results:
  - case: {}
    classification: pass
    dependencies: []
suiteRevision: ${revision}
`,
      ),
    /test262 result 0 path must be a non-empty string/u,
  );
  assert.throws(
    () =>
      parseReviewedManifest(
        `partitions:
  - group: language/expressions
    key: 0a
    path: results/language/expressions/0a.yaml
suiteRevision: ${revision}
summary: {}
`,
        () => `group: language/expressions
key: 0a
results:
  - case:
      path: test/language/expressions/example.js
    classification: pass
suiteRevision: ${revision}
`,
      ),
    /test262 result 0 dependencies must be an array/u,
  );
  assert.throws(
    () =>
      parseReviewedManifest(
        `partitions:
  - group: language/expressions
    key: 0a
    path: results/language/expressions/0a.yaml
suiteRevision: ${revision}
summary: {}
`,
        () => `group: language/expressions
key: 0a
results:
  - case:
      path: test/language/expressions/example.js
    classification: pass
    dependencies: []
    observation:
      failureKind: infrastructure
      passed: false
suiteRevision: ${revision}
`,
      ),
    /failure kind does not match/u,
  );
});

function respond(stdout: string): Test262Executor {
  return {
    execute(request: Test262ExecutionRequest): Promise<CliResult> {
      assert.ok(request.source.includes("function $DONE() {}"));
      return Promise.resolve({ exitStatus: 0, stderr: "", stdout });
    },
  };
}

test("classifies compile-stage OSEO1001 exits as unsupported", async () => {
  const source = "/*---\n---*/\nconst tagged = value?.tag;\n";
  const parsed = parseTest262Case(source, "test/unsupported.js", revision);
  const executor: Test262Executor = {
    execute(): Promise<CliResult> {
      return Promise.resolve({
        exitStatus: 1,
        stderr:
          "test/unsupported.js:1:1: error[OSEO1001]: " +
          "Optional chaining is outside the current profile.\n",
        stdout: "",
      });
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["functions"],
  );
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(result.observation.unsupportedCapability, "profile-syntax");
  assert.deepEqual(result.dependencies, ["functions"]);
  assert.equal(result.execution, undefined);
});

test("keeps execution evidence for a runtime OSEO1001 boundary", async () => {
  const source = "/*---\n---*/\nassert(true);\nnew AsyncFunction();\n";
  const parsed = parseTest262Case(source, "test/boundary.js", revision);
  const started: string[] = [];
  const executor: Test262Executor = {
    execute(request: Test262ExecutionRequest): Promise<CliResult> {
      started.push(request.specialization);
      // The program ran its earlier statements and then reached the
      // ADR 0016 boundary that the runtime reports with the owned code.
      return Promise.resolve({
        executed: true,
        exitStatus: 1,
        stderr:
          "test/boundary.js:4:1: error[OSEO1001]: AsyncFunction compiles " +
          "source text at run time, which is outside the admitted profile.\n",
        stdout: "",
      });
    },
  };
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    executor,
    ["dynamic-source"],
  );
  // The classification is the same as a compile-stage rejection's, but
  // the variant that ran is execution evidence rather than omitted.
  assert.equal(result.classification, "unsupported-profile-feature");
  assert.equal(result.observation.unsupportedCapability, "profile-syntax");
  assert.deepEqual(result.dependencies, ["dynamic-source"]);
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
  ]);
  assert.deepEqual(started, ["disabled"]);
});

test("an executed program cannot print a compile-stage rejection", async () => {
  const source = "/*---\n---*/\nprint(1);\n";
  const parsed = parseTest262Case(source, "test/forged.js", revision);
  const result = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    {
      execute(): Promise<CliResult> {
        return Promise.resolve({
          executed: true,
          exitStatus: 1,
          stderr: "test/forged.js:1:1: error[OSEO0001]: printed text\n",
          stdout: "",
        });
      },
    },
    ["functions"],
  );
  assert.equal(result.observation.failedPhase, "runtime");
  assert.deepEqual(result.execution?.variants, [
    { specialization: "disabled", strictness: "non-strict" },
  ]);
});

test("requires the asynchronous completion marker", async () => {
  const source = "/*---\nflags: [async]\n---*/\n$DONE();\n";
  const parsed = parseTest262Case(source, "test/async-case.js", revision);
  const completed = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respond("Test262:AsyncTestComplete\n"),
    ["async-functions"],
  );
  assert.equal(completed.classification, "pass");
  assert.equal(completed.execution?.scheduler, "deterministic-logical-clock");
  assert.deepEqual(completed.execution?.harnessIncludes, [
    "base.js",
    "doneprintHandle.js",
  ]);
  const silent = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respond(""),
    ["async-functions"],
  );
  assert.equal(silent.classification, "semantic-failure");
  assert.match(silent.observation.detail ?? "", /without printing/u);
  const failed = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respond("Test262:AsyncTestFailure:\n"),
    ["async-functions"],
  );
  assert.equal(failed.classification, "semantic-failure");
  const failedThenCompleted = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respond("Test262:AsyncTestFailure:\nTest262:AsyncTestComplete\n"),
    ["async-functions"],
  );
  assert.equal(failedThenCompleted.classification, "semantic-failure");
  const doubleCompleted = await executeTest262Case(
    source,
    parsed,
    new Set<string>(),
    harnesses,
    respond("Test262:AsyncTestComplete\nTest262:AsyncTestComplete\n"),
    ["async-functions"],
  );
  assert.equal(doubleCompleted.classification, "semantic-failure");
});

test("executes module cases with explicit module intent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-module-"));
  try {
    await writeFile(
      join(directory, "dep_FIXTURE.js"),
      "export const answer = 42;\n",
    );
    const source =
      "/*---\nflags: [module]\n---*/\n" +
      'import { answer } from "./dep_FIXTURE.js";\n' +
      "assert(answer === 42);\n";
    const parsed = parseTest262Case(source, "test/module-case.js", revision);
    const requests: Test262ExecutionRequest[] = [];
    const executor: Test262Executor = {
      execute(request: Test262ExecutionRequest): Promise<CliResult> {
        requests.push(request);
        return Promise.resolve(successfulResult());
      },
    };
    await writeFile(join(directory, "module-case.js"), source);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set<string>(),
      harnesses,
      executor,
      ["module-linking"],
      {
        rootPath: directory,
        sourcePath: join(directory, "module-case.js"),
      },
    );
    assert.equal(result.classification, "pass");
    assert.deepEqual(
      requests.map((request) => request.mode),
      ["module", "module"],
    );
    assert.ok(
      requests.every(
        (request) =>
          request.sourcePath === join(directory, "module-case.js") &&
          !request.source.startsWith('"use strict";'),
      ),
    );
    // The harness is a Script of its own, so the module body is the
    // unmodified upstream source and imported modules see its globals.
    assert.ok(
      requests.every(
        (request) =>
          request.source === source && request.script === `${harnesses.base}\n`,
      ),
    );
    assert.deepEqual(result.execution?.variants, [
      { specialization: "disabled", strictness: "strict" },
      { specialization: "enabled", strictness: "strict" },
    ]);
    assert.deepEqual(
      result.execution?.moduleGraph?.map((node) => ({
        dependencies: node.dependencies,
        id: node.id,
      })),
      [
        { dependencies: ["dep_FIXTURE.js"], id: "test/module-case.js" },
        { dependencies: [], id: "dep_FIXTURE.js" },
      ],
    );
    assert.ok(
      result.execution?.moduleGraph?.every(
        (node) => isString(node.sourceHash) && node.sourceHash !== "",
      ),
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("records portable module runtime diagnostic locations", async () => {
  const roots = await Promise.all(
    ["first #", "second %"].map((name) =>
      // A native build reports real paths, which the runner makes portable.
      mkdtemp(join(tmpdir(), `oseo-test262-${name}-`)).then((path) =>
        realpath(path),
      ),
    ),
  );
  try {
    const source = `/*---
flags: [module]
---*/
import "./dep_FIXTURE.js";
`;
    const path = "test/module-case.js";
    const parsed = parseTest262Case(source, path, revision);
    // Path-looking payload is program data, even when it names a module.
    const payload = pathToFileURL(join(roots[0]!, "module-case.js")).href;
    await Promise.all(
      roots.map((root) =>
        writeFile(join(root, "dep_FIXTURE.js"), "export {};\n"),
      ),
    );
    await Promise.all(
      [
        "module-case.js",
        "dep_FIXTURE.js",
        "oseo:test262-harness.js",
        "outside/module-case.js",
      ].map(async (diagnosticId) => {
        const results = await Promise.all(
          roots.map(async (root) => {
            // Diagnostics name the graph's canonical identity. Windows
            // percent-encodes the ~ of 8.3 short names in pathToFileURL,
            // which canonicalization decodes as an unreserved byte.
            const canonical = diagnosticId.startsWith("oseo:")
              ? diagnosticId
              : canonicalizeFileModuleUrl(
                  pathToFileURL(join(root, diagnosticId)),
                );
            const message = `kept ${payload}:1:2: error[OSEO1001]: payload`;
            const stderr =
              `${canonical}:98:3: error[OSEO1001]: ${message}\n` +
              `${payload}:4:5: error[OSEO2001]: message continuation\n`;
            const observed: CliResult = {
              executed: true,
              exitStatus: 7,
              stderr,
              stdout: `${payload}\n`,
            };
            await writeFile(join(root, "module-case.js"), source);
            const result = await executeTest262Case(
              source,
              parsed,
              new Set<string>(),
              harnesses,
              { execute: async () => observed },
              ["module-linking"],
              { rootPath: root, sourcePath: join(root, "module-case.js") },
            );
            const display =
              diagnosticId === "module-case.js"
                ? path
                : diagnosticId === "dep_FIXTURE.js"
                  ? diagnosticId
                  : canonical;
            assert.deepEqual(result.observation, {
              detail:
                `${path} strict disabled failed (7): ` +
                `stdout=${JSON.stringify(observed.stdout)} ` +
                `stderr=${JSON.stringify(stderr.replace(canonical, display))}`,
              passed: false,
              unsupportedCapability: "profile-syntax",
            });
            assert.equal(result.classification, "unsupported-profile-feature");
            assert.deepEqual(result.execution?.variants, [
              { specialization: "disabled", strictness: "strict" },
            ]);
            assert.equal(observed.stderr, stderr);
            return result;
          }),
        );
        // Unknown sources are preserved instead of guessed from a basename.
        if (diagnosticId !== "outside/module-case.js") {
          assert.deepEqual(results[0], results[1]);
        }
      }),
    );
  } finally {
    await Promise.all(roots.map((root) => rm(root, { recursive: true })));
  }
});

test("omits package locations from recorded build diagnostics", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-test262-notes-")),
  );
  try {
    const source =
      '/*---\nflags: [module]\n---*/\nimport "./dep_FIXTURE.js";\n';
    const path = "test/module-case.js";
    const parsed = parseTest262Case(source, path, revision);
    const sourcePath = join(root, "module-case.js");
    await writeFile(sourcePath, source);
    await writeFile(join(root, "dep_FIXTURE.js"), "export {};\n");
    const dependency = canonicalizeFileModuleUrl(
      pathToFileURL(join(root, "dep_FIXTURE.js")),
    );
    const primary = ":7:1: error[OSEO1001]: Unsupported syntax.\n";
    const notes =
      "  note: language finding: compile\n" +
      `  note: package test262@5.0.0 at ${pathToFileURL(root).href}/\n`;
    const observe = (observed: CliResult) =>
      executeTest262Case(
        source,
        parsed,
        new Set<string>(),
        harnesses,
        { execute: async () => observed },
        ["module-linking"],
        { rootPath: root, sourcePath },
      );
    const failed = {
      exitStatus: 1,
      // Every failing module prints its own diagnostic and notes.
      stderr: (dependency + primary + notes).repeat(2),
      stdout: "",
    };
    const built = await observe(failed);
    assert.equal(built.classification, "unsupported-profile-feature");
    assert.equal(
      built.observation.detail,
      `${path} strict disabled failed (1): stdout="" stderr=` +
        JSON.stringify("dep_FIXTURE.js" + primary + dependency + primary),
    );
    // Text that a running program wrote is its own output.
    const ran = await observe({ ...failed, executed: true });
    assert.ok(ran.observation.detail?.includes("  note: package test262"));
  } finally {
    await rm(root, { recursive: true });
  }
});

test("runs a module case's harness as one Script before its graph", () => {
  const testCase: Test262Case = {
    async: true,
    features: [],
    flags: ["module", "async"],
    includes: ["propertyHelper.js"],
    mode: "module",
    path: "test/module-harness.js",
    strictness: ["strict"],
    suiteRevision: revision,
  };
  assert.equal(
    test262ModuleHarnessScript(testCase, harnesses, false),
    "function assert() {}\n" +
      "function $DONE() {}\n" +
      "function verifyProperty() {}\n",
  );
  assert.equal(
    test262ModuleHarnessScript(testCase, harnesses, true),
    undefined,
  );
  assert.throws(
    () =>
      test262ModuleHarnessScript(
        { ...testCase, includes: ["missing.js"] },
        harnesses,
        false,
      ),
    /requires unsupported missing\.js/u,
  );
});

test("classifies a module harness rejection under its virtual id", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-prelude-"));
  try {
    const source = "/*---\nflags: [module]\n---*/\nexport {};\n";
    const parsed = parseTest262Case(source, "test/module-case.js", revision);
    await writeFile(join(directory, "module-case.js"), source);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set<string>(),
      { ...harnesses, base: "with ({}) { console = 1; }" },
      {
        execute(): Promise<CliResult> {
          return Promise.reject(new Error("unexpected execution"));
        },
      },
      ["module-linking"],
      {
        rootPath: directory,
        sourcePath: join(directory, "module-case.js"),
      },
    );
    // A harness diagnostic is a harness failure, reported at the harness
    // rather than aborting the reviewed run.
    assert.equal(result.classification, "harness-failure");
    assert.match(
      result.observation.detail ?? "",
      /^oseo:test262-harness\.js:1:1: .*may initialize console/u,
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("never matches a harness parse failure as a module negative", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-test262-prelude-"));
  try {
    const source =
      "/*---\nflags: [module]\nnegative:\n  phase: resolution\n" +
      "  type: SyntaxError\n---*/\nexport {};\n";
    const parsed = parseTest262Case(source, "test/module-case.js", revision);
    await writeFile(join(directory, "module-case.js"), source);
    const result = await executeTest262Case(
      source,
      parsed,
      new Set<string>(),
      { ...harnesses, base: "var 1;" },
      {
        execute(): Promise<CliResult> {
          return Promise.reject(new Error("unexpected execution"));
        },
      },
      ["module-linking"],
      {
        rootPath: directory,
        sourcePath: join(directory, "module-case.js"),
      },
    );
    assert.equal(result.classification, "harness-failure");
    assert.equal(result.observation.failedPhase, undefined);
    assert.match(
      result.observation.detail ?? "",
      /^oseo:test262-harness\.js:1:5: error\[OSEO0001\]/u,
    );
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("classifies module negatives by owned diagnostic phase", async () => {
  const temp = await mkdtemp(join(tmpdir(), "oseo-test262-negative-"));
  const directory = join(temp, "node_modules", "test262");
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "dep_FIXTURE.js"),
      "export const present = 1;\n",
    );
    const executor: Test262Executor = {
      execute(): Promise<CliResult> {
        throw new Error("must not execute");
      },
    };
    const run = async (
      body: string,
      phase: string,
    ): Promise<ReturnType<typeof executeTest262Case>> => {
      const source =
        `/*---\nflags: [module]\nnegative:\n  phase: ${phase}\n` +
        `  type: SyntaxError\n---*/\n${body}`;
      const parsed = parseTest262Case(source, "test/negative.js", revision);
      await writeFile(join(directory, "negative.js"), source);
      return await executeTest262Case(
        source,
        parsed,
        new Set<string>(),
        harnesses,
        executor,
        ["module-linking"],
        {
          rootPath: directory,
          sourcePath: join(directory, "negative.js"),
        },
      );
    };
    const parse = await run("import { broken } from;\n", "parse");
    assert.equal(parse.classification, "expected-negative");
    assert.equal(parse.observation.failedPhase, "parse");
    const missingExport = await run(
      'import { missing } from "./dep_FIXTURE.js";\n',
      "resolution",
    );
    assert.equal(missingExport.classification, "expected-negative");
    assert.equal(missingExport.observation.failedPhase, "resolution");
    const missingFile = await run(
      'import { gone } from "./absent_FIXTURE.js";\n',
      "resolution",
    );
    assert.equal(missingFile.classification, "expected-negative");
    assert.equal(missingFile.observation.failedPhase, "resolution");
    const bareSpecifier = await run(
      'import { gone } from "package-name";\n',
      "resolution",
    );
    // A missing installation supplies no SyntaxError phase evidence.
    assert.equal(bareSpecifier.classification, "semantic-failure");
    assert.equal(bareSpecifier.observation.failedPhase, undefined);
    assert.match(
      bareSpecifier.observation.detail ?? "",
      /Package not found: package-name\./u,
    );
    const dynamic = await run('import("package-name");\n', "resolution");
    assert.equal(dynamic.classification, "unsupported-profile-feature");
    assert.equal(
      dynamic.observation.unsupportedCapability,
      "static-specifier-import-build",
    );
    assert.match(
      dynamic.observation.detail ?? "",
      /Package not found: package-name\./u,
    );
    const unsupported = await run(
      'import "https://example.org/dep.js";\n',
      "resolution",
    );
    assert.equal(unsupported.classification, "unsupported-profile-feature");
    assert.equal(
      unsupported.observation.unsupportedCapability,
      "module-resolution-profile",
    );
  } finally {
    await rm(temp, { force: true, recursive: true });
  }
});

test("executes Script bindings with the native test262 host", async () => {
  // Each case uses an isolated fake executor.

  for (const body of [
    "$262.evalScript('1;');",
    "$262.createRealm().global; $262.evalScript('1;');",
    "Array.print = print;",
  ]) {
    const source = `/*---\n---*/\n${body}`;
    const parsed = parseTest262Case(source, "test/host.js", revision);
    const hosts: boolean[] = [];
    // eslint-disable-next-line no-await-in-loop
    const result = await executeTest262Case(
      source,
      parsed,
      new Set(),
      harnesses,
      {
        async execute(request) {
          hosts.push(request.test262Host === true);
          return { exitStatus: 0, stdout: "", stderr: "" };
        },
      },
      [],
    );
    assert.equal(result.classification, "pass");
    assert.equal(hosts.length, 4);
    assert.ok(hosts.every(Boolean));
  }
});
