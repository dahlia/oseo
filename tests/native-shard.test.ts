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
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { parse } from "yaml";

import {
  nativeShardCosts,
  ownKeyCaseShardCosts,
  reflectCaseShardCosts,
} from "../tools/native-shard-costs.ts";

import {
  caseShardedNativeFiles,
  dedicatedLinuxNativeFiles,
  dedicatedMacosNodeFiles,
  dedicatedNodeFiles,
  nativeShardModel,
  nativeTestArguments,
  selectNativeTestShard,
} from "../tools/native-shard.ts";

test("native property shards cover every file exactly once", async () => {
  const files = (await readdir(new URL("property/", import.meta.url)))
    .filter((path) => path.endsWith(".property.test.ts"))
    .map((path) => `tests/property/${path}`);
  for (const table of Object.values(nativeShardCosts)) {
    for (const path of Object.keys(table))
      assert.ok(files.includes(path), path);
  }
  // Include new files absent from the checked-in measurements.
  files.push("tests/property/unknown.property.test.ts");
  for (const platform of ["darwin", "linux"]) {
    for (const inventory of [
      files,
      files.filter(
        (path) => path !== "tests/property/m5-object-own-keys.property.test.ts",
      ),
    ]) {
      for (const total of [1, 2, 4, 5, 12, inventory.length + 1]) {
        const partitions = Array.from({ length: total }, (_, index) =>
          selectNativeTestShard(
            inventory,
            { index: index + 1, total },
            platform,
          ),
        );
        assert.deepEqual(partitions.flat().toSorted(), inventory.toSorted());
        assert.equal(new Set(partitions.flat()).size, inventory.length);
        for (let index = 1; index <= total; index++) {
          assert.deepEqual(
            selectNativeTestShard(
              inventory.toReversed(),
              { index, total },
              platform,
            ),
            partitions[index - 1],
          );
        }
      }
    }
  }
});

test("optimized CI isolates files with exact property coverage", async () => {
  const files = (await readdir(new URL("property/", import.meta.url)))
    .filter((path) => path.endsWith(".property.test.ts"))
    .map((path) => `tests/property/${path}`);
  // SAFETY: The assertions below validate the workflow fields used here.
  const workflow = parse(
    await readFile(
      new URL("../.github/workflows/native-optimized.yaml", import.meta.url),
      "utf8",
    ),
  ) as {
    readonly env: Readonly<Record<string, string>>;
    readonly jobs: Readonly<
      Record<
        string,
        {
          readonly strategy: {
            readonly matrix: {
              readonly os: readonly string[];
              readonly shard?: readonly number[];
              readonly file?: readonly string[];
            };
          };
          readonly steps: readonly {
            readonly run?: string;
            readonly env?: Readonly<Record<string, string>>;
          }[];
        }
      >
    >;
  };
  assert.deepEqual(workflow.env, { OSEO_NATIVE_BUILD_CONFIG: "optimized" });
  const shared = workflow.jobs.properties!;
  const dedicated = workflow.jobs["dedicated-properties"]!;
  const hosts = ["ubuntu-latest", "macos-15"];
  assert.deepEqual(shared.strategy.matrix.os, hosts);
  assert.deepEqual(dedicated.strategy.matrix.os, hosts);
  assert.deepEqual(shared.strategy.matrix.shard, [1, 2, 3, 4, 5, 6, 7]);
  // Array has dedicated ordinary macOS and extended Linux placement too.
  const isolated = new Set([
    ...caseShardedNativeFiles,
    ...dedicatedLinuxNativeFiles,
    ...dedicatedMacosNodeFiles,
  ]);
  const dedicatedFiles = dedicated.strategy.matrix.file!;
  assert.deepEqual(dedicatedFiles.toSorted(), [...isolated].toSorted());
  const sharedRun = shared.steps.find((step) => step.run != null)!;
  const dedicatedRun = dedicated.steps.find((step) => step.run != null)!;
  for (const step of [sharedRun, dedicatedRun]) {
    assert.deepEqual(step.env, { TMPDIR: "${{ runner.temp }}" });
  }
  const task = "test:property:native:optimized:shard";
  const taskHeader = `[tasks."${task}"]`;
  const mise = await readFile(new URL("../mise.toml", import.meta.url), "utf8");
  const definition = mise.split(taskHeader)[1]?.split("\n[")[0];
  assert.ok(definition);
  assert.match(definition, /^raw_args = true$/mu);
  assert.match(definition, /^run = "node tools\/run-native-tests.ts"$/mu);
  assert.match(definition, /^env\.OSEO_NATIVE_BUILD_CONFIG = "optimized"$/mu);
  for (const platform of ["linux", "darwin"]) {
    const indices = shared.strategy.matrix.shard!;
    const selected: string[] = indices.flatMap((index) => {
      const args = sharedRun
        .run!.replace("${{ matrix.shard }}", String(index))
        .trim()
        .split(/\s+/u);
      assert.deepEqual(args.slice(0, 3), ["mise", "run", task]);
      return nativeTestArguments(
        args
          .slice(3)
          .flatMap((arg) =>
            arg === "tests/property/*.property.test.ts" ? files : [arg],
          ),
        platform,
      );
    });
    assert.ok(selected.every((file) => !isolated.has(file)));
    for (const file of dedicatedFiles) {
      const args = dedicatedRun
        .run!.replace("${{ matrix.file }}", file)
        .trim()
        .split(/\s+/u);
      assert.deepEqual(args.slice(0, 3), ["mise", "run", task]);
      const single = nativeTestArguments(args.slice(3), platform);
      assert.deepEqual(single, [file]);
      selected.push(...single);
    }
    assert.deepEqual(selected.toSorted(), files.toSorted());
    assert.equal(new Set(selected).size, selected.length);
  }
});

test("Linux isolates own-key properties from every other file", async () => {
  const files = (await readdir(new URL("property/", import.meta.url)))
    .filter((path) => path.endsWith(".property.test.ts"))
    .map((path) => `tests/property/${path}`);
  const ownKeys = "tests/property/m5-object-own-keys.property.test.ts";
  assert.deepEqual(nativeTestArguments(["--shard=1/5", ...files], "linux"), [
    ownKeys,
  ]);
  for (let index = 2; index <= 5; index++) {
    assert.ok(
      !selectNativeTestShard(files, { index, total: 5 }, "linux").includes(
        ownKeys,
      ),
    );
  }
});

test("case-sharded files leave both CI file partitions", async () => {
  const files = (await readdir(new URL("property/", import.meta.url)))
    .filter((path) => path.endsWith(".property.test.ts"))
    .map((path) => `tests/property/${path}`);
  // These files have dedicated case-shard jobs; see PLAN-GATE.md (U38)
  // and docs/evidence/regexp-literal-exhaustive/README.md.
  assert.deepEqual(caseShardedNativeFiles.toSorted(), [
    "tests/property/m5-object-own-keys.property.test.ts",
    "tests/property/m5-reflect-namespace.property.test.ts",
    "tests/property/m5-regexp-literal-exhaustive.property.test.ts",
  ]);
  for (const path of caseShardedNativeFiles) assert.ok(files.includes(path));
  for (const [platform, total] of [
    ["linux", 5],
    ["darwin", 12],
  ] as const) {
    const selected = Array.from({ length: total }, (_, offset) =>
      nativeTestArguments(
        [`--shard=${offset + 1}/${total}`, "--exclude-case-sharded", ...files],
        platform,
      ),
    ).flat();
    assert.deepEqual(
      selected.toSorted(),
      files.filter((path) => !caseShardedNativeFiles.includes(path)).toSorted(),
    );
    assert.equal(
      new Set(selected).size,
      files.length - caseShardedNativeFiles.length,
    );
  }
  assert.equal(ownKeyCaseShardCosts["linux-x86_64-gnu"], 1109);
  assert.equal(ownKeyCaseShardCosts["macos-aarch64"], 1189);
  assert.equal(reflectCaseShardCosts["linux-x86_64-gnu"], 767);
  assert.equal(reflectCaseShardCosts["macos-aarch64"], 761);
});

test("Linux jobs cover the real property inventory exactly once", async () => {
  const files = (await readdir(new URL("property/", import.meta.url)))
    .filter((path) => path.endsWith(".property.test.ts"))
    .map((path) => `tests/property/${path}`);
  const array = "tests/property/m5-array-constructor.property.test.ts";
  const { costs, width } = nativeShardModel("linux");
  assert.equal(width, 4);
  assert.deepEqual(dedicatedLinuxNativeFiles, [array]);
  assert.deepEqual(dedicatedMacosNodeFiles, [array]);
  assert.notStrictEqual(dedicatedMacosNodeFiles, dedicatedLinuxNativeFiles);
  // The ordinary Node rule leaves extended placement alone: the exhaustive
  // RegExp file stays in its extended case shards.
  const exhaustive =
    "tests/property/m5-regexp-literal-exhaustive.property.test.ts";
  assert.deepEqual(dedicatedNodeFiles, [exhaustive]);
  assert.ok(caseShardedNativeFiles.includes(exhaustive));
  assert.ok(!dedicatedLinuxNativeFiles.includes(exhaustive));
  const linux = Array.from({ length: 7 }, (_, index) =>
    nativeTestArguments(
      [
        `--shard=${index + 1}/7`,
        "--exclude-case-sharded",
        "--exclude-dedicated-linux",
        ...files,
      ],
      "linux",
    ),
  );
  const remaining = files.filter(
    (path) =>
      !caseShardedNativeFiles.includes(path) &&
      !dedicatedLinuxNativeFiles.includes(path),
  );
  for (const [index, shard] of linux.entries()) {
    assert.ok(shard.length > 0);
    assert.ok(!shard.includes(array));
    for (const path of shard) {
      assert.ok(!caseShardedNativeFiles.includes(path));
      assert.ok(costs[path]! > 0, path);
    }
    assert.deepEqual(
      shard,
      selectNativeTestShard(remaining, { index: index + 1, total: 7 }, "linux"),
    );
  }
  const all = [
    ...linux.flat(),
    ...dedicatedLinuxNativeFiles,
    ...caseShardedNativeFiles,
  ];
  assert.deepEqual(all.toSorted(), files.toSorted());
  assert.equal(new Set(all).size, all.length);
  const macos = Array.from({ length: 12 }, (_, index) =>
    nativeTestArguments(
      [`--shard=${index + 1}/12`, "--exclude-case-sharded", ...files],
      "darwin",
    ),
  ).flat();
  assert.equal(macos.filter((path) => path === array).length, 1);
  assert.deepEqual(
    [...macos, ...caseShardedNativeFiles].toSorted(),
    files.toSorted(),
  );
  assert.equal(new Set(macos).size, macos.length);
  // The dedicated invocation has no wrapper filter and keeps the full file.
  assert.deepEqual(nativeTestArguments([array], "linux"), [array]);
});

test("Linux weights match the three-run median case sums", async () => {
  const evidence = await readFile(
    new URL("../docs/evidence/u6/linux-shard-weights.tsv", import.meta.url),
    "utf8",
  );
  const rows = evidence.trimEnd().split("\n").slice(1);
  const { costs: registeredCosts } = nativeShardModel("linux");
  // TypeScript and the preview process file have no extended measurement.
  // Their explicit placeholders keep the previous unknown-file assignment,
  // outside the measured TSV.
  const typescript = "tests/property/erasable-typescript.property.test.ts";
  const processFile = "tests/property/preview-process.property.test.ts";
  const {
    [typescript]: placeholder,
    [processFile]: processPlaceholder,
    ["tests/property/internal-ffi.property.test.ts"]: ffiWeight,
    // Provisional weights without an extended CI measurement either.
    ["tests/property/ffi-bigint-probe.property.test.ts"]: ffiBigintWeight,
    ["tests/property/ffi-bytes.property.test.ts"]: ffiBytesWeight,
    ["tests/property/ffi-completion.property.test.ts"]: ffiCompletionWeight,
    ["tests/property/ffi-decimal-probe.property.test.ts"]: ffiDecimalWeight,
    ["tests/property/ffi-digest.property.test.ts"]: ffiDigestWeight,
    ["tests/property/ffi-read-at.property.test.ts"]: ffiReadAtWeight,
    ["tests/property/ffi-lease.property.test.ts"]: ffiLeaseWeight,
    ["tests/property/ffi-regexp.property.test.ts"]: ffiRegexpWeight,
    ["tests/property/ffi-scalars.property.test.ts"]: ffiScalarsWeight,
    ["tests/property/scalar-entry.property.test.ts"]: scalarEntryWeight,
    ...costs
  } = registeredCosts;
  assert.equal(ffiWeight, 1);
  assert.equal(ffiBigintWeight, 90);
  assert.equal(ffiBytesWeight, 206);
  assert.equal(ffiCompletionWeight, 45);
  assert.equal(ffiDecimalWeight, 90);
  assert.equal(ffiDigestWeight, 45);
  assert.equal(ffiReadAtWeight, 45);
  assert.equal(ffiLeaseWeight, 90);
  assert.equal(ffiRegexpWeight, 90);
  assert.equal(ffiScalarsWeight, 60);
  assert.equal(scalarEntryWeight, 103);
  const measured = Object.values(costs).toSorted((a, b) => a - b);
  assert.equal(placeholder, measured[Math.floor(measured.length / 2)]);
  assert.equal(placeholder, 423);
  assert.equal(processPlaceholder, placeholder);
  // An unknown file weighs the median of the whole table. The provisional
  // entries are light and move it below the measured median, so the two
  // placeholders no longer equal it. No current file relies on it.
  assert.equal(
    Object.values(registeredCosts).toSorted((a, b) => a - b)[
      Math.floor(Object.keys(registeredCosts).length / 2)
    ],
    414,
  );
  // Added after the three source runs; they keep their earlier weights.
  // The module, with-var and module driver files use one candidate run
  // each (see U6).
  // Primitive with boxing, the non-blocking agent, the legacy caller suite,
  // the Annex B escape, String, Date, Object accessor, and function
  // declaration files, the ECMAScript 2026 built-in files, and the two
  // explicit resource management files use later local Linux extended runs.
  const retained = [
    "tests/property/es2026-iterator-zip.property.test.ts",
    "tests/property/es2026-json-parse-source.property.test.ts",
    "tests/property/es2026-array-from-async.property.test.ts",
    "tests/property/es2026-uint8array-base64.property.test.ts",
    "tests/property/annexb-function-declarations.property.test.ts",
    "tests/property/es2026-iterator-concat.property.test.ts",
    "tests/property/es2027-disposal-intrinsics.property.test.ts",
    "tests/property/es2027-using-declarations.property.test.ts",
    "tests/property/es2026-upsert.property.test.ts",
    "tests/property/es2026-math-sum-precise.property.test.ts",
    "tests/property/es2026-error-is-error.property.test.ts",
    "tests/property/m5-host-script-bindings.property.test.ts",
    "tests/property/m5-module-namespace-uninitialized.property.test.ts",
    "tests/property/m5-module-prelude-script.property.test.ts",
    "tests/property/m5-proper-tail-calls.property.test.ts",
    "tests/property/m5-with-var-loop-head.property.test.ts",
    "tests/property/m5-with-primitive-boxing.property.test.ts",
    "tests/property/m5-non-blocking-agent.property.test.ts",
    "tests/property/module-evaluation-driver.property.test.ts",
    "tests/property/legacy-caller.property.test.ts",
    "tests/property/import-operation.property.test.ts",
    "tests/property/m5-annexb-escape.property.test.ts",
    "tests/property/m5-annexb-string-methods.property.test.ts",
    "tests/property/m5-annexb-date-methods.property.test.ts",
    "tests/property/m5-annexb-object-accessors.property.test.ts",
    "tests/property/m5-annexb-regexp-compile.property.test.ts",
    "tests/property/m5-annexb-regexp-syntax.property.test.ts",
  ];
  assert.deepEqual(
    rows.map((row) => row.split("\t")[0]).toSorted(),
    Object.keys(costs).toSorted(),
  );
  for (const row of rows) {
    const [path, old, ...values] = row.split("\t");
    const samples = values.slice(0, 3);
    if (samples.includes("-")) {
      assert.ok(
        [
          ...caseShardedNativeFiles,
          ...dedicatedLinuxNativeFiles,
          ...retained,
        ].includes(path!),
      );
      assert.deepEqual(samples, ["-", "-", "-"]);
      assert.equal(costs[path!], Number(old));
    } else {
      const median = samples.map(Number).toSorted((a, b) => a - b)[1]!;
      assert.equal(costs[path!], Math.ceil(median / 1000), path);
    }
    assert.equal(costs[path!], Number(values[3]), path);
  }
});

test("native shards start the measured expensive batch first", () => {
  const files = [
    "tests/property/m5-object-own-keys.property.test.ts",
    "tests/property/m5-reflect-namespace.property.test.ts",
    "tests/property/m5-proxy-exotic-object.property.test.ts",
    "tests/property/unicode-tables.property.test.ts",
  ];
  assert.deepEqual(
    selectNativeTestShard(files, { index: 1, total: 12 }, "darwin"),
    files.slice(0, 3),
  );
});

test(
  "Linux singleton runs only own-key with one worker",
  { skip: process.platform !== "linux" ? "Linux shard policy" : false },
  async () => {
    const { execFile } = await import("node:child_process");
    const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { promisify } = await import("node:util");
    const execute = promisify(execFile);
    const root = await mkdtemp(join(tmpdir(), "oseo-shard-singleton-"));
    const environment = { ...process.env };
    delete environment.NODE_TEST_CONTEXT;
    try {
      await mkdir(join(root, "tests/property"), { recursive: true });
      const ownKeys = "tests/property/m5-object-own-keys.property.test.ts";
      const peer = "tests/property/m5-reflect-namespace.property.test.ts";
      await writeFile(
        join(root, ownKeys),
        'import test from "node:test"; test("passes", () => {});\n',
      );
      await writeFile(join(root, peer), 'throw new Error("must not run");\n');
      const runner = fileURLToPath(
        new URL("../tools/run-native-tests.ts", import.meta.url),
      );
      const { stdout } = await execute(
        process.execPath,
        [runner, "--shard=1/5", ownKeys, peer],
        { cwd: root, env: environment },
      );
      const marker = stdout
        .split("\n")
        .find((row) => row.startsWith("native-shard "));
      assert.ok(marker);
      assert.deepEqual(JSON.parse(marker.slice("native-shard ".length)), {
        workers: 1,
        files: [ownKeys],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("native wrapper translates shards and rejects ambiguous input", () => {
  const files = ["tests/property/unknown.property.test.ts"];
  assert.deepEqual(
    nativeTestArguments(["--shard", "1/12", ...files], "darwin"),
    files,
  );
  assert.deepEqual(
    nativeTestArguments(["--shard=12/12", ...files], "darwin"),
    [],
  );
  const largest = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(
    nativeTestArguments([`--shard=${largest}/${largest}`, ...files], "darwin"),
    [],
  );
  assert.deepEqual(
    nativeTestArguments([`--shard=1/${largest}`, ...files], "darwin"),
    files,
  );
  assert.strictEqual(nativeTestArguments(files, "darwin"), files);
  for (const args of [
    ["--shard=0/12", ...files],
    ["--shard=1/12", "--shard=2/12", ...files],
    ["--shard=1/12", "--test-shard=1/12", ...files],
    ["--exclude-case-sharded", ...files],
    ["--exclude-case-sharded=true", ...files],
    ["--exclude-dedicated-linux", ...files],
    ["--exclude-dedicated-linux=true", ...files],
    ["--shard=1/7", "--exclude-dedicated-linux=true", ...files],
    [
      "--shard=1/7",
      "--exclude-dedicated-linux",
      "--exclude-dedicated-linux",
      ...files,
    ],
    [
      "--shard=1/12",
      "--exclude-case-sharded",
      "--exclude-case-sharded",
      ...files,
    ],
    ["--shard=1/12"],
    ["--shard=1/12", "tests/property/*.property.test.ts"],
    ["--shard=1/12", ...files, ...files],
  ])
    assert.throws(() => nativeTestArguments(args, "darwin"));
});

test("native shard preserves order and reports failures", async () => {
  const { execFile } = await import("node:child_process");
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { promisify } = await import("node:util");
  const execute = promisify(execFile);
  const environment = { ...process.env };
  delete environment.NODE_TEST_CONTEXT;
  const root = await mkdtemp(join(tmpdir(), "oseo-shard-order-"));
  try {
    const log = join(root, "order.txt");
    const runner = fileURLToPath(
      new URL("../tools/run-native-shard.ts", import.meta.url),
    );
    const files = ["z.test.mjs", "a.test.mjs"];
    await Promise.all(
      files.map((file) =>
        writeFile(
          join(root, file),
          'import { appendFileSync } from "node:fs";\n' +
            `appendFileSync(${JSON.stringify(log)},` +
            `${JSON.stringify(file)});\n` +
            'import test from "node:test";\n' +
            'test("passes", () => {});\n',
        ),
      ),
    );
    await execute(
      process.execPath,
      [runner, "1", ...files.map((file) => join(root, file))],
      { env: environment },
    );
    assert.equal(await readFile(log, "utf8"), files.join(""));
    const failure = join(root, "failure.test.mjs");
    await writeFile(
      failure,
      'import test from "node:test";\n' +
        'test("fails", () => { throw new Error("intentional"); });\n',
    );
    await assert.rejects(
      execute(process.execPath, [runner, "1", failure], { env: environment }),
      { code: 1 },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
