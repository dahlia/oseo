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
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  checkDemoCounters,
  checkDemoExecution,
  comparisonCases,
  demoCommand,
  demoContractSha256,
  demoMethod,
  demoVariants,
  sampleDemoTiming,
  startupCases,
} from "../tools/perf/demo-comparison.ts";
import {
  checkDemos,
  demoRssCommand,
  fingerprintDemoCheckout,
  measureDemos,
  verifyDemoRssFiles,
  verifyDemoRssTools,
} from "../tools/perf/demo-driver.ts";
import type { DemoExecutionSource } from "../tools/perf/demo-driver.ts";
import {
  bindDemoMachine,
  demoCheckout,
  demoHostMetadata,
  DemoRunJournal,
  isolatedDemoGitEnv,
  seaEntry,
  stageDemoInput,
  verifyDemoMachine,
  verifyDemoMatrix,
} from "../tools/perf/demo-build.ts";
import type { DemoForm, DemoManifest } from "../tools/perf/demo-build.ts";
import { artifact } from "../tools/perf/evidence.ts";
import { Journal, verifyJournal } from "../tools/perf/journal.ts";
import type { RawExecutor } from "../tools/perf/journal.ts";
import { perfHost } from "../tools/perf/plan.ts";
import {
  allDemoCases,
  demoCases,
  demoSources,
  numericForms,
} from "./preview-demos-cases.ts";
import type { DemoCase } from "./preview-demos-cases.ts";
import type { RawExecution } from "../tools/perf/observation.ts";

function result(stdout: string, stderr = ""): RawExecution {
  return {
    stdout: new TextEncoder().encode(stdout),
    stderr: new TextEncoder().encode(stderr),
    status: 0,
    signal: null,
    error: null,
    startedAt: "2026-01-01T00:00:00Z",
    finishedAt: "2026-01-01T00:00:00Z",
    monotonicStartMs: 0,
    monotonicEndMs: 1,
    wallMs: 1,
  };
}

test("preview pins documented workloads and startup inputs", () => {
  assert.deepEqual(
    comparisonCases.map(({ source, args }) => [source, args]),
    [
      ["ray-tracer.ts", ["160", "120"]],
      ["line-match.ts", ["^눈|error", "selected"]],
      ["numeric-hinted.ts", ["100000"]],
      ["numeric-unhinted.ts", ["100000"]],
      ["numeric-wrong-hints.ts", ["100000"]],
    ],
  );
  assert.deepEqual(
    startupCases.map(({ source, args }) => [source, args]),
    [
      ["ray-tracer.ts", ["1", "1"]],
      ["line-match.ts", ["^$"]],
      ["numeric-hinted.ts", ["2"]],
      ["numeric-unhinted.ts", ["2"]],
      ["numeric-wrong-hints.ts", ["2"]],
    ],
  );
  const base = {
    command: "/engine",
    args: ["demo.ts"],
    cwd: "/work",
    env: { DEMO_LABEL: "ambient" },
  };
  const line = comparisonCases[1]!;
  const command = demoCommand(base, line);
  assert.deepEqual(command.args, ["demo.ts", "^눈|error", "selected"]);
  assert.deepEqual(command.env, { DEMO_LABEL: "ignored" });
  assert.deepEqual(command.stdin, new TextEncoder().encode(line.input));
  assert.deepEqual(demoCommand(base, startupCases[1]!).env, {});
  assert.equal(base.env.DEMO_LABEL, "ambient");
});

test("preview byte oracle rejects transport and output errors", () => {
  const demo = startupCases[0]!;
  const stdout = "P3\n1 1\n255\n127 127 255\n";
  const valid = result(stdout);
  checkDemoExecution(demo, valid, "ray");
  assert.throws(() => checkDemoExecution(demo, result(stdout.trim()), "ray"));
  assert.throws(() =>
    checkDemoExecution(demo, result(stdout, "OSEO_OBSERVATIONS {}\n"), "ray"),
  );
  assert.throws(() => checkDemoExecution(demo, { ...valid, status: 2 }, "ray"));
  assert.throws(() =>
    checkDemoExecution(demo, { ...valid, signal: "SIGTERM" }, "ray"),
  );
  assert.throws(() =>
    checkDemoExecution(demo, { ...valid, error: "spawn error" }, "ray"),
  );
  const negative: DemoCase = {
    ...demo,
    expected: { stdout: "", stderr: "usage\n", status: 2 },
  };
  checkDemoExecution(negative, { ...result("", "usage\n"), status: 2 }, "ray");
});

test("preview sampler rotates forms and checks warmups", () => {
  const demo = startupCases[0]!;
  const valid = result("P3\n1 1\n255\n127 127 255\n");
  const launched: string[] = [];
  const samples = sampleDemoTiming(demo, (variant, round, retained) => {
    assert.equal(retained, round >= 0);
    launched.push(variant);
    return { result: valid, launchId: launched.length };
  });
  const width = demoVariants.length;
  assert.equal(
    launched.length,
    width * (demoMethod.warmups + demoMethod.repetitions),
  );
  assert.deepEqual(launched.slice(0, width), demoVariants);
  assert.deepEqual(launched.slice(width, width * 2), [
    ...demoVariants.slice(1),
    demoVariants[0],
  ]);
  assert.equal(samples.length, width * demoMethod.repetitions);
  assert.deepEqual(samples[0], {
    variant: demoVariants[demoMethod.warmups],
    round: 0,
    processMs: 1,
    launchId: width * demoMethod.warmups + 1,
  });
  assert.throws(() =>
    sampleDemoTiming(demo, () => ({
      result: result("wrong warmup"),
      launchId: 1,
    })),
  );
});

test("preview observations require exactly one separate counter record", () => {
  const demo = demoCases.numericEdges[0]!;
  assert.ok("stdout" in demo.expected);
  const counters = {
    guardHits: 1,
    guardMisses: 0,
    overflowMisses: 0,
    genericAdditionCalls: 0,
    allocations: 1,
    collections: 0,
  };
  const record = `OSEO_OBSERVATIONS ${JSON.stringify(counters)}\n`;
  const stdout = demo.expected.stdout;
  assert.deepEqual(
    checkDemoCounters(demo, result(stdout, record), "numeric"),
    counters,
  );
  for (const stderr of [
    "",
    record + record,
    record + "warning\n",
    record.trim(),
  ]) {
    assert.throws(() =>
      checkDemoCounters(demo, result(stdout, stderr), "numeric"),
    );
  }
});

test("SEA preparation erases hints and handles builtin imports", () => {
  const entry = seaEntry(
    [
      'import { readFileSync } from "node:fs";',
      'import process from "node:process";',
      "const value: number = 1;",
    ].join("\n"),
  );
  assert.match(entry, /const \{ readFileSync \} = require\("node:fs"\)/u);
  assert.match(entry, /const process = require\("node:process"\)/u);
  assert.doesNotMatch(entry, /:\s*number/u);
  assert.throws(() => seaEntry('import "./dependency.ts";'));
});

test("preview RSS passes exact workload bytes and argv", () => {
  const input = new TextEncoder().encode("눈\n");
  const command = {
    command: "/bin/demo with spaces",
    args: ["^눈|error", "", "a b"],
    stdin: input,
    env: { DEMO_LABEL: "ignored" },
    cwd: "/working directory",
  };
  const auxiliaryPath = "/scratch/work files";
  const linux = demoRssCommand("linux-x86_64-gnu", command, auxiliaryPath);
  const mac = demoRssCommand("macos-aarch64", command, auxiliaryPath);
  assert.deepEqual(linux.args, [
    "-o",
    auxiliaryPath,
    "-f",
    "PERF_RSS_KIB %M",
    command.command,
    ...command.args,
  ]);
  assert.deepEqual(mac.args.slice(-5), [
    auxiliaryPath,
    command.command,
    ...command.args,
  ]);
  for (const wrapped of [linux, mac]) {
    assert.equal(wrapped.command, "/usr/bin/time");
    assert.equal(wrapped.cwd, command.cwd);
    assert.equal(wrapped.stdin, input);
    assert.equal(wrapped.env?.DEMO_LABEL, "ignored");
  }
});

function scratch(context: TestContext): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "perf-demo-")));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fixtureFile(path: string, text = "fixture") {
  writeFileSync(path, text);
  return artifact(path);
}

function fixtureMatrix(directory: string): DemoManifest {
  const target = perfHost(platform(), arch());
  const interpreter = fixtureFile(join(directory, "interpreter"));
  const c = fixtureFile(join(directory, "generated.c"));
  const forms: DemoForm[] = [];
  for (const source of demoSources) {
    const sourceFile = fixtureFile(join(directory, source));
    for (const variant of demoVariants) {
      const interpreted = ["node", "deno", "bun"].includes(variant);
      const native = variant.startsWith("oseo-");
      const roles = ["timed", "observe"] as const;
      for (const role of roles) {
        if (
          role === "observe" &&
          (!native || !numericForms.some((form) => form === source))
        )
          continue;
        const launcher = interpreted
          ? interpreter
          : fixtureFile(join(directory, `${source}-${variant}-${role}`));
        const generatedC = native ? [c] : [];
        forms.push({
          source,
          variant,
          role,
          launcher,
          sourceFile,
          generatedC,
          run: {
            command: launcher.path,
            args: interpreted ? [sourceFile.path] : [],
            cwd: directory,
            env: {},
            stdin: [],
          },
          executable: interpreted ? null : launcher,
          identities: [launcher, sourceFile, ...generatedC],
        });
      }
    }
  }
  const journal = new Journal(join(directory, "builds"), () =>
    result("build output"),
  );
  journal.run(forms[0]!.run, {
    phase: "build",
    role: "build",
    artifactId: "fixture",
    round: null,
    retained: false,
    reason: "fixture",
    identities: [],
  });
  return {
    schema: "preview-demo-build-v1",
    machine: bindDemoMachine("fixture-builder"),
    contractSha256: demoContractSha256(),
    forms,
    buildTools: [],
    buildLogs: ["requests.jsonl", "launches.jsonl"].map((name) =>
      artifact(join(journal.directory, name)),
    ),
    host: {
      target,
      os: `${platform()} fixture`,
      architecture: arch(),
      cpu: "build cpu",
      logicalCpus: 1,
      memoryBytes: 1,
      commit: "a".repeat(40),
      dirty: true,
      node: "fixture",
      deno: "fixture",
      bun: "fixture",
      zig: "fixture",
      postject: "fixture",
      pinsSha256: "b".repeat(64),
      lockSha256: "c".repeat(64),
    },
  };
}

const nativePreviewHost =
  (platform() === "linux" && arch() === "x64") ||
  (platform() === "darwin" && arch() === "arm64");
const previewHostGuard = {
  skip: nativePreviewHost ? false : "requires a supported preview host",
};

test(
  "demo audit follows the sealed build request log and streams",
  previewHostGuard,
  (context) => {
    const directory = scratch(context);
    const manifest = fixtureMatrix(directory);
    verifyDemoMatrix(manifest);
    const [requests, launches] = manifest.buildLogs;
    const text = readFileSync(requests!.path, "utf8");
    const alternate = fixtureFile(join(directory, "requests.jsonl"), text);
    assert.throws(() =>
      verifyDemoMatrix({ ...manifest, buildLogs: [alternate, launches!] }),
    );
    const broken = fixtureFile(
      requests!.path,
      text.replace('"reason":"fixture"', '"reason":"other"'),
    );
    assert.throws(
      () => verifyDemoMatrix({ ...manifest, buildLogs: [broken, launches!] }),
      /Raw request\/launch mismatch/u,
    );
    writeFileSync(requests!.path, text);
    rmSync(join(directory, "builds", "000000.stdout"));
    assert.throws(() => verifyDemoMatrix(manifest), /ENOENT.*000000\.stdout/u);
  },
);

function fixtureExecutor(manifest: DemoManifest): () => RawExecutor {
  const ordinary = new Map<DemoCase, RawExecution>(
    allDemoCases.map((demo) => {
      const expected = demo.expected;
      const observed = result(
        "stdout" in expected ? expected.stdout : "",
        expected.stderr,
      );
      if ("stdoutBytes" in expected) {
        const path = fileURLToPath(
          new URL(`../examples/${demo.source}`, import.meta.url),
        );
        return [
          demo,
          {
            ...observed,
            stdout: execFileSync(process.execPath, [path, ...demo.args]),
          },
        ] as const;
      }
      return [demo, { ...observed, status: expected.status }] as const;
    }),
  );
  const timed = manifest.forms
    .filter(({ role }) => role === "timed")
    .flatMap(({ source }) =>
      allDemoCases
        .filter((demo) => demo.source === source)
        .map((demo) => ordinary.get(demo)!),
    );
  const observed = manifest.forms
    .filter(({ role }) => role === "observe")
    .map((form) => {
      const demo = demoCases.numericEdges.find(
        ({ source }) => source === form.source,
      )!;
      const specialized =
        form.source === "numeric-hinted.ts" && form.variant === "oseo-enabled";
      const counters = {
        guardHits: specialized ? 2 : 0,
        guardMisses: specialized ? 14 : 0,
        overflowMisses: specialized ? 4 : 0,
        genericAdditionCalls: specialized ? 18 : 20,
        allocations: 0,
        collections: 0,
      };
      assert.ok("stdout" in demo.expected);
      return result(
        demo.expected.stdout,
        `OSEO_OBSERVATIONS ${JSON.stringify(counters)}\n`,
      );
    });
  const responses = [...timed, ...observed];
  return () => {
    let index = 0;
    return () => {
      const response = responses[index++];
      assert.ok(response);
      return response;
    };
  };
}

test(
  "demo correctness records its own stable checkout and host",
  previewHostGuard,
  (context) => {
    const directory = scratch(context);
    const manifest = fixtureMatrix(directory);
    const executor = fixtureExecutor(manifest);
    const execution: DemoExecutionSource = {
      host: { ...manifest.host, commit: "d".repeat(40), cpu: "execution cpu" },
      hostname: "execution-host",
      checkout: "/execution/checkout",
      checkoutSha256: "e".repeat(64),
    };
    const stable = join(directory, "stable");
    const destination = relative(process.cwd(), stable);
    assert.equal(isAbsolute(destination), false);
    checkDemos(manifest, destination, {
      source: () => execution,
      executor: executor(),
    });
    const evidence = JSON.parse(
      readFileSync(join(stable, "correctness.json"), "utf8"),
    );
    assert.deepEqual(evidence.manifest.host, manifest.host);
    assert.deepEqual(evidence.execution, execution);
    const raw = join(stable, "raw");
    const launches = join(raw, "launches.jsonl");
    assert.deepEqual(evidence.rawLogs, [
      artifact(join(raw, "requests.jsonl")),
      artifact(launches),
    ]);
    for (const record of verifyJournal(launches)) {
      assert.equal(record.stdin.path, join(raw, `${record.id}.stdin`));
      assert.equal(record.stdout.path, join(raw, `${record.id}.stdout`));
      assert.equal(record.stderr.path, join(raw, `${record.id}.stderr`));
    }

    const changed = join(directory, "changed");
    let snapshots = 0;
    assert.throws(
      () =>
        checkDemos(manifest, changed, {
          source: () =>
            snapshots++ === 0
              ? execution
              : { ...execution, checkout: "/new/checkout" },
          executor: executor(),
        }),
      /Demo correctness execution host or checkout changed/u,
    );
    assert.equal(snapshots, 2);
    assert.ok(!existsSync(join(changed, "correctness.json")));
  },
);

test("demo RSS audit rechecks Linux and macOS auxiliary bytes", (context) => {
  const directory = scratch(context);
  const journalFile = fixtureFile(join(directory, "000000.stderr"));
  const time = fixtureFile(
    join(directory, "linux.rss.time"),
    "PERF_RSS_KIB 99\n",
  );
  const stderr = fixtureFile(join(directory, "mac.rss.stderr"), "");
  const linux = [{ timeReport: time, programStderr: journalFile }];
  const mac = [{ timeReport: journalFile, programStderr: stderr }];
  verifyDemoRssFiles("linux-x86_64-gnu", linux);
  verifyDemoRssFiles("macos-aarch64", mac);
  writeFileSync(time.path, "PERF_RSS_KIB 98\n");
  rmSync(stderr.path);
  assert.throws(
    () => verifyDemoRssFiles("linux-x86_64-gnu", linux),
    /Changed demo RSS file/u,
  );
  assert.throws(
    () => verifyDemoRssFiles("macos-aarch64", mac),
    /ENOENT.*mac\.rss\.stderr/u,
  );
});

function fixtureGit(checkout: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
    {
      cwd: checkout,
      env: isolatedDemoGitEnv(),
      stdio: "pipe",
    },
  );
}

function fixtureCheckout(checkout: string): string {
  const git = (...args: string[]) => fixtureGit(checkout, ...args);
  git("init", "-q", "--template=");
  const tracked = join(checkout, "tracked.ts");
  writeFileSync(tracked, "original\n");
  git("add", "tracked.ts");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "Fixture",
  );
  return git("rev-parse", "HEAD").toString("utf8").trimEnd();
}

test("demo fingerprint checks dirty file contents", (context) => {
  const checkout = scratch(context);
  fixtureCheckout(checkout);
  const tracked = join(checkout, "tracked.ts");
  const git = (...args: string[]) => fixtureGit(checkout, ...args);
  const output = join(checkout, "reports");
  const fingerprint = () => fingerprintDemoCheckout(checkout, output);
  const clean = fingerprint();
  assert.equal(clean.dirty, false);
  mkdirSync(output);
  writeFileSync(join(output, "launch.log"), "runner output\n");
  assert.deepEqual(fingerprint(), clean);
  const filename = platform() === "win32" ? "new source.ts" : "new\nsource.ts";
  const untracked = join(checkout, filename);
  writeFileSync(tracked, "first\n");
  writeFileSync(untracked, "first\n");
  const original = fingerprint();
  assert.equal(original.dirty, true);
  const porcelain = git("status", "--porcelain=v1", "-z");
  writeFileSync(tracked, "second\n");
  assert.deepEqual(git("status", "--porcelain=v1", "-z"), porcelain);
  const changedTracked = fingerprint();
  assert.notEqual(changedTracked.sha256, original.sha256);
  writeFileSync(untracked, "second\n");
  assert.deepEqual(git("status", "--porcelain=v1", "-z"), porcelain);
  assert.notEqual(fingerprint().sha256, changedTracked.sha256);
});

test(
  "demo Git fixture preserves an external index",
  previewHostGuard,
  (context) => {
    const external = scratch(context);
    const externalCommit = fixtureCheckout(external);
    const selected = demoHostMetadata();
    assert.notEqual(selected.commit, externalCommit);
    const index = join(external, ".git", "index");
    const original = readFileSync(index);
    const checkout = scratch(context);
    const hooks = join(external, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\ntouch hook-ran\n", {
      mode: 0o755,
    });
    const config = join(external, "config");
    writeFileSync(config, `[core]\n\thooksPath = ${JSON.stringify(hooks)}\n`);

    const inherited = {
      GIT_INDEX_FILE: index,
      GIT_DIR: join(external, ".git"),
      GIT_CONFIG_GLOBAL: config,
      GIT_OPTIONAL_LOCKS: "1",
    };
    const saved = Object.entries(inherited).map(([key, value]) => {
      const previous = process.env[key];
      process.env[key] = value;
      return [key, previous] as const;
    });
    try {
      const commit = fixtureCheckout(checkout);
      const output = join(checkout, "staged.ts");
      const source = pathToFileURL(join(checkout, "tracked.ts"));
      stageDemoInput(checkout, source, output, commit);
      assert.equal(fingerprintDemoCheckout(checkout, output).dirty, false);
      assert.equal(existsSync(join(checkout, "hook-ran")), false);
      const probed = demoHostMetadata();
      assert.equal(probed.commit, selected.commit);
      assert.equal(probed.dirty, selected.dirty);
      assert.equal(
        probed.commit,
        fixtureGit(demoCheckout, "rev-parse", "HEAD")
          .toString("utf8")
          .trimEnd(),
      );
      assert.deepEqual(readFileSync(index), original);
    } finally {
      for (const [key, previous] of saved) {
        if (previous == null) delete process.env[key];
        else process.env[key] = previous;
      }
    }
  },
);

test(
  "demo metadata includes hidden untracked files",
  previewHostGuard,
  (context) => {
    const checkout = scratch(context);
    const commit = fixtureCheckout(checkout);
    fixtureGit(
      checkout,
      "config",
      "--local",
      "status.showUntrackedFiles",
      "no",
    );
    assert.equal(demoHostMetadata(checkout).dirty, false);
    writeFileSync(join(checkout, "untracked.ts"), "fixture\n");
    assert.equal(fixtureGit(checkout, "status", "--porcelain").toString(), "");
    assert.equal(
      fixtureGit(checkout, "status", "--porcelain", "--untracked-files=all")
        .toString()
        .trimEnd(),
      "?? untracked.ts",
    );
    const metadata = demoHostMetadata(checkout);
    assert.equal(metadata.commit, commit);
    assert.equal(metadata.dirty, true);
  },
);

test("demo RSS audit detects changed tool bytes", (context) => {
  const directory = scratch(context);
  const time = fixtureFile(join(directory, "time"), "original");
  verifyDemoRssTools([time.path], [time]);
  writeFileSync(time.path, "modified");
  assert.throws(
    () => verifyDemoRssTools([time.path], [time]),
    /Demo RSS tools changed/u,
  );
});

test(
  "demo RSS audit detects retargeted file symlinks",
  { skip: platform() === "win32" && "requires POSIX file symlinks" },
  (context) => {
    const directory = scratch(context);
    const shell = fixtureFile(join(directory, "shell"), "shell");
    const replacement = fixtureFile(join(directory, "replacement"), "shell");
    const shellLink = join(directory, "sh");
    symlinkSync(shell.path, shellLink);
    const paths = [shellLink];
    const identities = [shell];
    verifyDemoRssTools(paths, identities);
    rmSync(shellLink);
    symlinkSync(replacement.path, shellLink);
    assert.throws(
      () => verifyDemoRssTools(paths, identities),
      /Demo RSS tools changed/u,
    );
  },
);

test("demo build cannot seal a truncated journal", (context) => {
  const directory = join(scratch(context), "builds");
  const journal = new DemoRunJournal(directory, () => result("fixture"));
  for (const round of [0, 1, 2]) {
    journal.run(
      { command: "/fixture", args: [], cwd: directory, env: {}, stdin: [] },
      {
        phase: "build",
        role: "build",
        artifactId: "fixture",
        round,
        retained: false,
        reason: "fixture",
        identities: [],
      },
    );
  }
  journal.verify();
  for (const name of ["requests.jsonl", "launches.jsonl"]) {
    const path = join(directory, name);
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    writeFileSync(path, lines.slice(0, -1).join("\n") + "\n");
  }
  assert.equal(verifyJournal(join(directory, "launches.jsonl")).length, 2);
  assert.throws(() => journal.verify(), /request journal differs/u);
});

test("demo journal rejects changes to an issued wall time", (context) => {
  const directory = join(scratch(context), "raw");
  const journal = new DemoRunJournal(directory, () => result("fixture"));
  journal.run(
    { command: "/fixture", args: [], cwd: directory, env: {}, stdin: [] },
    {
      phase: "runtime",
      role: "timed",
      artifactId: "fixture",
      round: 0,
      retained: true,
      reason: "fixture",
      identities: [],
    },
  );
  journal.verify();
  const path = join(directory, "launches.jsonl");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace('"wallMs":1', '"wallMs":2'),
  );
  assert.equal(verifyJournal(path)[0]?.wallMs, 2);
  assert.throws(() => journal.verify(), /launch journal differs/u);
});

test("demo staging checks the commit before accepting inputs", (context) => {
  const checkout = scratch(context);
  const commit = fixtureCheckout(checkout);
  const tracked = join(checkout, "tracked.ts");
  const original = pathToFileURL(tracked);
  const changed = join(checkout, "changed.ts");
  writeFileSync(tracked, "transient edit\n");
  assert.throws(
    () => stageDemoInput(checkout, original, changed, commit),
    /Demo build input differs.*tracked\.ts/u,
  );
  assert.equal(existsSync(changed), false);
  stageDemoInput(checkout, original, changed, null);
  assert.equal(readFileSync(changed, "utf8"), "transient edit\n");
  writeFileSync(tracked, "original\n");
  const restored = join(checkout, "restored.ts");
  stageDemoInput(checkout, original, restored, commit);
  assert.equal(readFileSync(restored, "utf8"), "original\n");
});

test(
  "demo measurement requires the machine that built the matrix",
  previewHostGuard,
  (context) => {
    const directory = scratch(context);
    const manifest = fixtureMatrix(directory);
    verifyDemoMachine(manifest.machine, "fixture-builder");
    assert.notEqual(
      bindDemoMachine("fixture-builder").fingerprint,
      manifest.machine.fingerprint,
    );
    assert.doesNotMatch(JSON.stringify(manifest.machine), /fixture-builder/u);
    const destination = join(directory, "measure");
    assert.throws(
      () =>
        measureDemos(
          { ...manifest, host: { ...manifest.host, dirty: false } },
          destination,
          {
            runId: "machine-test",
            conditions: {
              power: "fixture",
              backgroundLoad: "fixture",
              cachePolicy: "warm-process-launch",
              notes: "",
            },
          },
        ),
      /Demo build belongs to a different machine/u,
    );
    assert.equal(existsSync(destination), false);
  },
);
