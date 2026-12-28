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
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { describeTarget } from "@oseo/compiler";

import { zigToolchain } from "../src/index.ts";

const mutableCompilerEnvironment = [
  "CC",
  "C_INCLUDE_PATH",
  "CPLUS_INCLUDE_PATH",
  "CPATH",
  "HOMEBREW_PREFIX",
  "LIBRARY_PATH",
  "NIX_CFLAGS_COMPILE",
  "NIX_CFLAGS_LINK",
  "NIX_LDFLAGS",
  "SDKROOT",
  "ZIG_BUILD_RUNNER",
  "ZIG_IS_DETECTING_LIBC_PATHS",
  "ZIG_IS_TRYING_TO_NOT_CALL_ITSELF",
  "ZIG_LIBC",
  "ZIG_LIB_DIR",
] as const;

async function buildSanitizedArchive(root: string): Promise<Uint8Array> {
  const runtimeDirectory = join(root, "runtime");
  const workingDirectory = join(root, "build");
  await Promise.all([mkdir(runtimeDirectory), mkdir(workingDirectory)]);
  const headerPath = join(runtimeDirectory, "runtime_internal.h");
  const sourcePath = join(runtimeDirectory, "runtime_core.c");
  await Promise.all([
    writeFile(
      headerPath,
      "static inline int oseo_divide(int left, int right) {\n" +
        "  return left / right;\n" +
        "}\n",
    ),
    writeFile(
      sourcePath,
      '#include "runtime_internal.h"\n' +
        "int oseo_runtime(int value) {\n" +
        "  return oseo_divide(value, value - value);\n" +
        "}\n",
    ),
  ]);
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: join(root, "generated.c"),
    runtimeDirectory,
    runtimeSourcePaths: [sourcePath],
    target: describeTarget(
      process.platform === "darwin" ? "macos-aarch64" : "linux-x86_64-gnu",
    ),
    workingDirectory,
  });
  for (const request of plan.requests.slice(0, -1)) {
    const result = spawnSync(request.command, request.args, {
      cwd: request.cwd,
      encoding: "utf8",
      env: request.environment?.variables,
    });
    assert.equal(
      result.status,
      0,
      `${result.error?.message ?? ""}\n${result.stderr}`,
    );
  }
  assert.ok(plan.runtimeArchivePath != null);
  const archive = await readFile(plan.runtimeArchivePath);
  assert.ok(!archive.includes(Buffer.from(runtimeDirectory)));
  return archive;
}

test("excludes mutable compiler inputs from the Zig environment", () => {
  const environment = zigToolchain.environment;
  assert.ok(environment != null);
  for (const name of mutableCompilerEnvironment) {
    assert.ok(!environment.inherit.includes(name));
  }
});

test("rejects compiler environment outside the Zig policy", async () => {
  const environment = {
    variables: {
      C_INCLUDE_PATH: "/tmp/mutable-headers",
      PATH: "/opt/zig/bin",
    },
  } as const;
  assert.throws(
    () =>
      zigToolchain.createBuildPlan({
        environment,
        generatedSourcePath: "/tmp/generated.c",
        runtimeDirectory: "/tmp/runtime",
        runtimeSourcePaths: ["/tmp/runtime/runtime.c"],
        target: describeTarget("linux-x86_64-gnu"),
        workingDirectory: "/tmp/build",
      }),
    /not admitted by the Zig environment policy/u,
  );
  const reuse = zigToolchain.runtimeArchiveReuse;
  assert.ok(reuse != null);
  await assert.rejects(
    async () =>
      await reuse.createKey({
        runtimeAbiVersion: "m5",
        runtimeAssets: [
          {
            contents: "int oseo_runtime(void) { return 1; }\n",
            kind: "source",
            name: "runtime.c",
          },
        ],
        target: describeTarget("linux-x86_64-gnu"),
        toolchainEnvironment: environment,
        toolchainIdentity: "zig_exe=/opt/zig/bin/zig",
      }),
    /not admitted by the Zig environment policy/u,
  );
});

for (const [target, zigTarget] of [
  ["linux-x86_64-gnu", "x86_64-linux-gnu"],
  ["macos-aarch64", "aarch64-macos"],
  ["linux-aarch64-musl", "aarch64-linux-musl"],
] as const) {
  test(`maps deterministic ${target} compiler requests`, () => {
    const plan = zigToolchain.createBuildPlan({
      generatedSourcePath: "/tmp/generated.c",
      runtimeDirectory: "/tmp/runtime",
      runtimeSourcePaths: ["/tmp/runtime/runtime.c"],
      target: describeTarget(target),
      workingDirectory: "/tmp/build",
    });
    assert.ok(
      plan.requests.every((request) =>
        request.command === "zig" && request.args[0] === "ar"
          ? true
          : request.args.includes(zigTarget),
      ),
    );
    assert.match(plan.executablePath, new RegExp(target, "u"));
    const sanitizer = plan.target.sanitizers.join(",");
    const compilerRequests = plan.requests.filter(
      (request) => request.args[0] === "cc",
    );
    const requiredFlags = ["-Wall", "-Wextra", "-Werror", "-pedantic"];
    assert.ok(
      compilerRequests.every((request) =>
        requiredFlags.every((flag) => request.args.includes(flag)),
      ),
    );
    const runtimeCompileRequests = compilerRequests.filter((request) =>
      request.args.includes("-c"),
    );
    assert.ok(
      runtimeCompileRequests.every((request) => request.args.includes("-O2")),
    );
    assert.ok(
      compilerRequests
        .filter((request) => !request.args.includes("-c"))
        .every((request) => !request.args.includes("-O2")),
    );
    if (sanitizer === "") {
      assert.ok(
        compilerRequests.every((request) =>
          request.args.every((arg) => !arg.startsWith("-fsanitize=")),
        ),
      );
    } else {
      assert.ok(
        compilerRequests.every((request) =>
          request.args.includes(`-fsanitize=${sanitizer}`),
        ),
      );
    }
  });
}

test("compiles and archives multiple runtime sources in input order", () => {
  const environment = {
    variables: {
      HOME: "/home/compiler",
      PATH: "/opt/zig/bin",
    },
  } as const;
  const plan = zigToolchain.createBuildPlan({
    environment,
    generatedSourcePath: "/tmp/generated.c",
    runtimeDirectory: "/tmp/runtime",
    runtimeSourcePaths: [
      "/tmp/runtime/runtime_core.c",
      "/tmp/runtime/runtime_memory.c",
    ],
    target: describeTarget("linux-x86_64-gnu"),
    workingDirectory: "/tmp/build",
  });
  const compileRequests = plan.requests.filter(
    (request) => request.args[0] === "cc" && request.args.includes("-c"),
  );
  assert.ok(
    compileRequests.every((request) =>
      request.args.includes("-fdebug-compilation-dir=/oseo/runtime"),
    ),
  );
  assert.ok(
    compileRequests.every(
      (request) => request.cwd === "/tmp/runtime" && request.args.includes("."),
    ),
  );
  assert.ok(
    compileRequests.every((request) => request.environment === environment),
  );
  assert.deepEqual(
    compileRequests.map((request) => request.args.at(-3)),
    ["runtime_core.c", "runtime_memory.c"],
  );
  assert.deepEqual(
    compileRequests.map((request) => request.args.at(-1)),
    [
      "/tmp/build/runtime_core-0-linux-x86_64-gnu.o",
      "/tmp/build/runtime_memory-1-linux-x86_64-gnu.o",
    ],
  );
  const archive = plan.requests.find((request) => request.args[0] === "ar");
  assert.ok(archive != null);
  assert.deepEqual(archive.args, [
    "ar",
    "rcs",
    "/tmp/build/liboseo_runtime-linux-x86_64-gnu.a",
    "/tmp/build/runtime_core-0-linux-x86_64-gnu.o",
    "/tmp/build/runtime_memory-1-linux-x86_64-gnu.o",
  ]);
  const archiveIndex = plan.requests.indexOf(archive);
  assert.ok(
    compileRequests.every(
      (request) => plan.requests.indexOf(request) < archiveIndex,
    ),
  );
  const link = plan.requests.at(-1);
  assert.ok(link != null);
  assert.ok(
    link.args.includes("/tmp/build/liboseo_runtime-linux-x86_64-gnu.a"),
  );
  assert.ok(link.args.every((arg) => !arg.startsWith("-ffile-prefix-map=")));
});

test("normalizes runtime paths before deriving source arguments", () => {
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: "generated.c",
    runtimeDirectory: "./runtime/../runtime",
    runtimeSourcePaths: ["runtime/nested/../runtime_core.c"],
    target: describeTarget("linux-x86_64-gnu"),
    workingDirectory: "build",
  });
  const compile = plan.requests.find(
    (request) => request.args[0] === "cc" && request.args.includes("-c"),
  );
  assert.ok(compile != null);
  assert.equal(compile.args.at(-3), "runtime_core.c");
});

test("preserves explicit POSIX paths on Windows hosts", () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    "platform",
  );
  assert.ok(platformDescriptor != null);
  Object.defineProperty(process, "platform", {
    configurable: true,
    enumerable: platformDescriptor.enumerable ?? false,
    value: "win32",
  });
  try {
    const plan = zigToolchain.createBuildPlan({
      generatedSourcePath: "/tmp/generated.c",
      runtimeDirectory: "/tmp/runtime",
      runtimeSourcePaths: ["/tmp/runtime/runtime_core.c"],
      target: describeTarget("linux-x86_64-gnu"),
      workingDirectory: "/tmp/build",
    });
    const compile = plan.requests.find(
      (request) => request.args[0] === "cc" && request.args.includes("-c"),
    );
    assert.ok(compile != null);
    assert.equal(
      compile.args.at(-1),
      "/tmp/build/runtime_core-0-linux-x86_64-gnu.o",
    );
    assert.equal(plan.executablePath, "/tmp/build/fixture-linux-x86_64-gnu");
  } finally {
    Object.defineProperty(process, "platform", platformDescriptor);
  }
});

test("derives Windows runtime paths without embedding the source root", () => {
  const runtimeDirectory = String.raw`C:\oseo\runtime`;
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: String.raw`C:\oseo\generated.c`,
    runtimeDirectory,
    runtimeSourcePaths: [String.raw`C:\oseo\runtime\nested\..\runtime_core.c`],
    target: describeTarget("linux-x86_64-gnu"),
    workingDirectory: String.raw`C:\oseo\build`,
  });
  const compile = plan.requests.find(
    (request) => request.args[0] === "cc" && request.args.includes("-c"),
  );
  assert.ok(compile != null);
  assert.equal(compile.args.at(-3), "runtime_core.c");
  assert.ok(
    !compile.args.some((argument) => argument.includes(runtimeDirectory)),
  );
  assert.equal(
    compile.args.at(-1),
    String.raw`C:\oseo\build\runtime_core-0-linux-x86_64-gnu.o`,
  );
});

test("derives relative Windows runtime paths on Windows hosts", () => {
  if (process.platform !== "win32") return;
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: String.raw`generated.c`,
    runtimeDirectory: String.raw`runtime`,
    runtimeSourcePaths: [String.raw`runtime\nested\..\runtime_core.c`],
    target: describeTarget("linux-x86_64-gnu"),
    workingDirectory: String.raw`build`,
  });
  const compile = plan.requests.find(
    (request) => request.args[0] === "cc" && request.args.includes("-c"),
  );
  assert.ok(compile != null);
  assert.equal(compile.args.at(-3), "runtime_core.c");
  assert.equal(
    compile.args.at(-1),
    String.raw`build\runtime_core-0-linux-x86_64-gnu.o`,
  );
});

test("produces path-stable sanitized runtime archives", async () => {
  const firstRoot = await mkdtemp(join(tmpdir(), "oseo-runtime-first-"));
  const secondRoot = await mkdtemp(join(tmpdir(), "oseo-runtime-second-"));
  try {
    assert.deepEqual(
      await buildSanitizedArchive(firstRoot),
      await buildSanitizedArchive(secondRoot),
    );
  } finally {
    await Promise.all([
      rm(firstRoot, { force: true, recursive: true }),
      rm(secondRoot, { force: true, recursive: true }),
    ]);
  }
});

test("rejects a build plan without runtime sources", () => {
  assert.throws(
    () =>
      zigToolchain.createBuildPlan({
        generatedSourcePath: "/tmp/generated.c",
        runtimeDirectory: "/tmp/runtime",
        runtimeSourcePaths: [],
        target: describeTarget("linux-x86_64-gnu"),
        workingDirectory: "/tmp/build",
      }),
    /at least one runtime source/u,
  );
});

test("keeps object names distinct for same-named sources", () => {
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: "/tmp/generated.c",
    runtimeDirectory: "/tmp/runtime",
    runtimeSourcePaths: ["/tmp/runtime/runtime.c", "/tmp/other/runtime.c"],
    target: describeTarget("linux-x86_64-gnu"),
    workingDirectory: "/tmp/build",
  });
  const compileRequests = plan.requests.filter(
    (request) => request.args[0] === "cc" && request.args.includes("-c"),
  );
  assert.deepEqual(
    compileRequests.map((request) => request.args.at(-1)),
    [
      "/tmp/build/runtime-0-linux-x86_64-gnu.o",
      "/tmp/build/runtime-1-linux-x86_64-gnu.o",
    ],
  );
});

test("links a prebuilt runtime archive without rebuilding it", () => {
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: "/tmp/generated.c",
    prebuiltRuntimeArchivePath: "/cache/runtime.a",
    runtimeDirectory: "/tmp/runtime",
    runtimeSourcePaths: [],
    target: describeTarget("linux-x86_64-gnu"),
    workingDirectory: "/tmp/build",
  });
  assert.equal(plan.runtimeArchivePath, undefined);
  assert.equal(plan.requests.length, 1);
  assert.deepEqual(plan.requests[0]?.args.slice(-4), [
    "/tmp/generated.c",
    "/cache/runtime.a",
    "-o",
    "/tmp/build/fixture-linux-x86_64-gnu",
  ]);
});

test("rejects sources beside a prebuilt runtime archive", () => {
  assert.throws(
    () =>
      zigToolchain.createBuildPlan({
        generatedSourcePath: "/tmp/generated.c",
        prebuiltRuntimeArchivePath: "/cache/runtime.a",
        runtimeDirectory: "/tmp/runtime",
        runtimeSourcePaths: ["/tmp/runtime/runtime.c"],
        target: describeTarget("linux-x86_64-gnu"),
        workingDirectory: "/tmp/build",
      }),
    /cannot be combined/u,
  );
});

test("changes the archive key when a runtime source changes", async () => {
  const reuse = zigToolchain.runtimeArchiveReuse;
  assert.ok(reuse != null);
  const input = {
    runtimeAbiVersion: "m5",
    runtimeAssets: [
      {
        contents: "#define OSEO_ABI 5\n",
        kind: "header",
        name: "oseo_runtime.h",
      },
      {
        contents: "int oseo_runtime(void) { return 1; }\n",
        kind: "source",
        name: "runtime.c",
      },
    ],
    target: describeTarget("linux-x86_64-gnu"),
    toolchainEnvironment: {
      variables: { HOME: "/home/compiler", PATH: "/opt/zig/bin" },
    },
    toolchainIdentity: "zig_exe=/opt/zig-0.16.0/zig\nZIG_LIBC=null",
  } as const;
  const original = await reuse.createKey(input);
  const changed = await reuse.createKey({
    ...input,
    runtimeAssets: [
      input.runtimeAssets[0],
      {
        ...input.runtimeAssets[1],
        contents: "int oseo_runtime(void) { return 2; }\n",
      },
    ],
  });
  assert.match(original, /^[0-9a-f]{64}$/u);
  assert.notEqual(changed, original);
  assert.equal(await reuse.createKey(input), original);
});

test("covers archive inputs and toolchain identity", async () => {
  const reuse = zigToolchain.runtimeArchiveReuse;
  assert.ok(reuse != null);
  const environment = {
    variables: { HOME: "/home/compiler", PATH: "/opt/zig/bin" },
  } as const;
  assert.deepEqual(reuse.createIdentityRequest("/tmp/build", environment), {
    args: ["env"],
    command: "zig",
    cwd: "/tmp/build",
    environment,
  });
  const input = {
    runtimeAbiVersion: "m5",
    runtimeAssets: [
      {
        contents: "#define OSEO_ABI 5\n",
        kind: "header",
        name: "oseo_runtime.h",
      },
      {
        contents: "int oseo_runtime(void) { return 1; }\n",
        kind: "source",
        name: "runtime.c",
      },
    ],
    target: describeTarget("linux-x86_64-gnu"),
    toolchainEnvironment: {
      variables: { HOME: "/home/compiler", PATH: "/opt/zig/bin" },
    },
    toolchainIdentity: "zig_exe=/opt/zig-0.16.0/zig\nZIG_LIBC=null",
  } as const;
  const original = await reuse.createKey(input);
  assert.equal(
    await reuse.createKey({
      ...input,
      toolchainEnvironment: {
        variables: {
          PATH: input.toolchainEnvironment.variables.PATH,
          HOME: input.toolchainEnvironment.variables.HOME,
        },
      },
    }),
    original,
  );
  const changedKeys = await Promise.all([
    reuse.createKey({ ...input, runtimeAbiVersion: "m6" }),
    reuse.createKey({
      ...input,
      runtimeAssets: [
        { ...input.runtimeAssets[0], contents: "#define OSEO_ABI 6\n" },
        input.runtimeAssets[1],
      ],
    }),
    reuse.createKey({
      ...input,
      target: describeTarget("linux-aarch64-musl"),
    }),
    reuse.createKey({
      ...input,
      toolchainIdentity: "zig_exe=/other/zig-0.16.0/zig\nZIG_LIBC=null",
    }),
    reuse.createKey({
      ...input,
      toolchainIdentity:
        "zig_exe=/opt/zig-0.16.0/zig\nZIG_LIBC=/target/libc.txt",
    }),
    reuse.createKey({
      ...input,
      toolchainEnvironment: {
        variables: {
          HOME: "/home/compiler",
          PATH: "/other/zig/bin",
        },
      },
    }),
  ]);
  assert.equal(new Set([original, ...changedKeys]).size, 7);
});

test("links fragment units and compiles a normalized standalone object", () => {
  const target = describeTarget("linux-x86_64-gnu");
  const plan = zigToolchain.createBuildPlan({
    generatedSourcePath: "/work/launcher.c",
    additionalGeneratedSourcePaths: ["/work/case.c"],
    prebuiltObjectPaths: ["/cache/harness.o"],
    prebuiltRuntimeArchivePath: "/cache/runtime.a",
    runtimeSourcePaths: [],
    runtimeDirectory: "/runtime",
    workingDirectory: "/work",
    target,
  });
  assert.equal(plan.requests.length, 1);
  assert.ok(plan.requests[0]!.args.includes("/work/case.c"));
  assert.ok(plan.requests[0]!.args.includes("/cache/harness.o"));
  const request = zigToolchain.harnessObjectReuse!.createBuildRequest({
    workingDirectory: "/different/build",
    target,
    environment: { variables: {} },
  });
  assert.ok(request.args.includes("harness.c"));
  assert.ok(request.args.includes("-fdebug-compilation-dir=/oseo/harness"));
  assert.ok(
    request.args.includes("-ffile-prefix-map=/different/build=/oseo/harness"),
  );
});

test("reports the executable and library its identity names", () => {
  const reuse = zigToolchain.runtimeArchiveReuse!;
  const identity = [
    ".{",
    '    .zig_exe = "/opt/zig/zig",',
    '    .lib_dir = "/opt/zig/lib",',
    '    .version = "0.16.0",',
    "}",
  ].join("\n");
  assert.deepEqual(reuse.pinToolchain!(identity), {
    compilerPath: "/opt/zig/zig",
    watchedPaths: ["/opt/zig/zig", "/opt/zig/lib"],
  });
  // Zig writes a path's bytes, so a non-ASCII path arrives as one escape per
  // UTF-8 byte and must be decoded as a sequence, not character by character.
  const escaped = [
    ".{",
    '    .zig_exe = "/opt/\\xc3\\xa9/a\\"b\\\\c/zig",',
    '    .lib_dir = "/opt/\\u{e9}/lib",',
    "}",
  ].join("\n");
  assert.deepEqual(reuse.pinToolchain!(escaped), {
    compilerPath: '/opt/é/a"b\\c/zig',
    watchedPaths: ['/opt/é/a"b\\c/zig', "/opt/é/lib"],
  });
  // Without a library directory only the executable is watched, and without
  // an executable the adapter reports that it cannot be pinned.
  assert.deepEqual(reuse.pinToolchain!('.{ .zig_exe = "/opt/zig/zig" }'), {
    compilerPath: "/opt/zig/zig",
    watchedPaths: ["/opt/zig/zig"],
  });
  assert.equal(reuse.pinToolchain!('.{ .version = "0.16.0" }'), undefined);
  assert.equal(reuse.pinToolchain!(""), undefined);
});

test("probes and builds through a pinned executable", () => {
  const reuse = zigToolchain.runtimeArchiveReuse!;
  const environment = { variables: { PATH: "/opt/zig/bin" } };
  assert.equal(
    reuse.createIdentityRequest("/work", environment).command,
    "zig",
  );
  assert.equal(
    reuse.createIdentityRequest("/work", environment, "/opt/zig/zig").command,
    "/opt/zig/zig",
  );
  const target = describeTarget("linux-x86_64-gnu");
  const plan = zigToolchain.createBuildPlan({
    compilerPath: "/opt/zig/zig",
    environment,
    generatedSourcePath: "/work/case.c",
    prebuiltRuntimeArchivePath: "/cache/runtime.a",
    runtimeSourcePaths: [],
    runtimeDirectory: "/runtime",
    workingDirectory: "/work",
    target,
  });
  for (const request of plan.requests) {
    assert.equal(request.command, "/opt/zig/zig");
  }
  assert.equal(
    zigToolchain.harnessObjectReuse!.createBuildRequest({
      compilerPath: "/opt/zig/zig",
      workingDirectory: "/work",
      target,
      environment,
    }).command,
    "/opt/zig/zig",
  );
});

for (const name of [
  "linux-x86_64-gnu",
  "macos-aarch64",
  "linux-aarch64-musl",
] as const) {
  test(`optimized ${name} flags cover every source and harness object`, () => {
    const target = describeTarget(name);
    const plan = zigToolchain.createBuildPlan({
      buildConfiguration: "optimized",
      generatedSourcePath: "/work/main.c",
      additionalGeneratedSourcePaths: ["/work/agent.c"],
      prebuiltObjectPaths: ["/cache/harness.o"],
      runtimeDirectory: "/runtime",
      runtimeSourcePaths: ["/runtime/a.c", "/runtime/b.c"],
      target,
      workingDirectory: "/work",
    });
    assert.equal(plan.buildConfiguration, "optimized");
    const harness = zigToolchain.harnessObjectReuse!.createBuildRequest({
      buildConfiguration: "optimized",
      workingDirectory: "/work",
      target,
      environment: { variables: {} },
    });
    for (const request of [
      ...plan.requests.filter((r) => r.args[0] === "cc"),
      harness,
    ]) {
      for (const flag of ["-O2", "-fno-sanitize=all", "-ffp-contract=off"]) {
        assert.ok(request.args.includes(flag));
      }
      for (const flag of [
        "-g",
        "-O3",
        "-flto",
        "-s",
        "-ffast-math",
        "-fno-strict-aliasing",
        "-fwrapv",
      ]) {
        assert.ok(!request.args.includes(flag));
      }
      assert.ok(request.args.every((arg) => !arg.startsWith("-fsanitize=")));
    }
    assert.ok(plan.requests.at(-1)!.args.includes("-fno-lto"));
    const checked = zigToolchain.createBuildPlan({
      generatedSourcePath: "/work/main.c",
      runtimeDirectory: "/runtime",
      runtimeSourcePaths: ["/runtime/a.c"],
      target,
      workingDirectory: "/work",
    });
    assert.equal(checked.buildConfiguration, "checked");
    assert.ok(
      checked.requests
        .filter((r) => r.args[0] === "cc")
        .every((r) => r.args.includes("-ffp-contract=off")),
    );
    assert.ok(!checked.requests.at(-1)!.args.includes("-O2"));
  });
}

test("configuration separates runtime and harness cache keys", async () => {
  const input = {
    runtimeAbiVersion: "fixture",
    runtimeAssets: [],
    target: describeTarget("linux-x86_64-gnu"),
    toolchainEnvironment: { variables: {} },
    toolchainIdentity: "zig 0.16.0",
  };
  const reuse = zigToolchain.runtimeArchiveReuse!;
  assert.equal(
    await reuse.createKey(input),
    await reuse.createKey({ ...input, buildConfiguration: "checked" }),
  );
  assert.notEqual(
    await reuse.createKey(input),
    await reuse.createKey({ ...input, buildConfiguration: "optimized" }),
  );
  const harness = {
    ...input,
    fragmentAbiVersion: "fixture",
    harnessSources: [],
    strict: false,
    specialization: "enabled" as const,
    observeSpecialization: false,
    frontendIdentity: "frontend",
    compilerIdentity: "compiler",
    backendIdentity: "backend",
    generatedSource: "int harness(void) { return 0; }",
  };
  const objects = zigToolchain.harnessObjectReuse!;
  assert.equal(
    await objects.createKey(harness),
    await objects.createKey({ ...harness, buildConfiguration: "checked" }),
  );
  assert.notEqual(
    await objects.createKey(harness),
    await objects.createKey({ ...harness, buildConfiguration: "optimized" }),
  );
});

test(
  "optimized executable has no sanitizer symbols and preserves rounding",
  {
    skip: !(
      (process.platform === "linux" && process.arch === "x64") ||
      (process.platform === "darwin" && process.arch === "arm64")
    ),
  },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-optimized-symbols-"));
    try {
      await writeFile(
        join(directory, "runtime.c"),
        "double multiply_add(double a, double b, double c) {\n" +
          "  return a * b + c;\n}\n",
      );
      await writeFile(
        join(directory, "main.c"),
        [
          "#include <stdio.h>",
          "double multiply_add(double, double, double);",
          "int main(void) {",
          "  volatile double a = 1.0000000000000002;",
          "  volatile double b = 0.9999999999999998;",
          '  printf("%.0f\\n", multiply_add(a, b, -1.0));',
          "  return 0;",
          "}",
        ].join("\n") + "\n",
      );
      const plan = zigToolchain.createBuildPlan({
        buildConfiguration: "optimized",
        generatedSourcePath: join(directory, "main.c"),
        runtimeSourcePaths: [join(directory, "runtime.c")],
        runtimeDirectory: directory,
        workingDirectory: directory,
        target: describeTarget(
          process.platform === "darwin" ? "macos-aarch64" : "linux-x86_64-gnu",
        ),
      });
      for (const request of plan.requests) {
        const built = spawnSync(request.command, request.args, {
          cwd: request.cwd,
          encoding: "utf8",
        });
        assert.equal(built.status, 0, built.stderr);
      }
      const executable = await readFile(plan.executablePath);
      const markers = [
        ...executable
          .toString("latin1")
          .matchAll(
            /_?__(?:asan|ubsan|tsan|msan|sanitizer)_[A-Za-z0-9_.$]+(?=\0)/g,
          ),
      ].map((match) => match[0]);
      assert.deepEqual(markers, []);
      const result = spawnSync(plan.executablePath, [], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "0\n");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

for (const target of ["macos-aarch64", "linux-aarch64-musl"] as const) {
  test(`keeps AArch64 multiply-add separate (${target})`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-optimized-fp-"));
    try {
      const sourcePath = join(directory, "rounding.c");
      await writeFile(
        sourcePath,
        "double multiply_add(double a, double b, double c) {\n" +
          "  return a * b + c;\n}\n",
      );
      const plan = zigToolchain.createBuildPlan({
        buildConfiguration: "optimized",
        generatedSourcePath: join(directory, "entry.c"),
        runtimeSourcePaths: [sourcePath],
        runtimeDirectory: directory,
        workingDirectory: directory,
        target: describeTarget(target),
      });
      const request = plan.requests.find((step) => step.args.includes("-c"));
      assert.ok(request != null);
      const args = [...request.args];
      args[args.indexOf("-c")] = "-S";
      const assemblyPath = join(directory, "rounding.s");
      args[args.lastIndexOf("-o") + 1] = assemblyPath;
      // Zig 0.16 adds -c to -S jobs. Only this probe permits that driver's
      // redundant-argument warning; actual builds keep every warning fatal.
      args.push("-Wno-error=unused-command-line-argument");
      const compiled = spawnSync(request.command, args, {
        cwd: request.cwd,
        encoding: "utf8",
      });
      assert.equal(compiled.status, 0, compiled.stderr);
      const driverWarning =
        "zig: warning: argument unused during compilation: '-c' " +
        "[-Wunused-command-line-argument]";
      assert.ok(
        compiled.stderr.trim() === "" ||
          compiled.stderr.trim() === driverWarning,
        compiled.stderr,
      );
      const assembly = await readFile(assemblyPath, "utf8");
      assert.match(assembly, /\bfmul\s/u);
      assert.match(assembly, /\bfadd\s/u);
      assert.doesNotMatch(
        assembly,
        /\b(?:f(?:n?madd|n?msub|mla|mls)|vf(?:n?madd|n?msub))[a-z0-9.]*\s/u,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("keys and links the staged SDK in approval order", async () => {
  const target = describeTarget("linux-x86_64-gnu");
  const environment = { variables: {} };
  const input = {
    generatedSourcePath: "/work/main.c",
    runtimeDirectory: "/work",
    runtimeSourcePaths: ["/work/runtime.c"],
    workingDirectory: "/work",
    target,
    environment,
  };
  const linkInputs = {
    target: target.name,
    sdkDigest: "a".repeat(64),
    archives: ["z.a", "a.a"],
  };
  const plan = zigToolchain.createBuildPlan({ ...input, linkInputs });
  const requests = plan.requests;
  for (const request of [requests[0]!, requests[2]!]) {
    assert.ok(request.args.includes("-iquote"));
    assert.ok(request.args.includes("oseo-sdk"));
  }
  assert.deepEqual(requests[2]!.args.slice(-4, -2), [
    "oseo-sdk/z.a",
    "oseo-sdk/a.a",
  ]);
  assert.ok(!requests[0]!.args.includes("oseo-sdk/z.a"));
  assert.ok(!requests[1]!.args.includes("oseo-sdk"));
  for (const invalid of [
    { ...linkInputs, target: describeTarget("macos-aarch64").name },
    { ...linkInputs, archives: ["../bad.a"] },
    { ...linkInputs, archives: ["-lbad"] },
  ]) {
    assert.throws(() =>
      zigToolchain.createBuildPlan({ ...input, linkInputs: invalid }),
    );
  }
  const key = zigToolchain.runtimeArchiveReuse!.createKey;
  const base = {
    runtimeAbiVersion: "test",
    runtimeAssets: [],
    target,
    toolchainEnvironment: environment,
    toolchainIdentity: "version",
  };
  assert.equal(
    await key(base),
    "34504df4e65ee0b6d9cd31ae6b88e264922162473918fca4a2350d2f9922780f",
  );
  const sdkKey = await key({ ...base, linkInputs });
  assert.notEqual(sdkKey, await key(base));
  assert.notEqual(
    sdkKey,
    await key({
      ...base,
      linkInputs: { ...linkInputs, sdkDigest: "b".repeat(64) },
    }),
  );
});
