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

/*
 * Step 2 of PLAN-RUNTIME-MIGRATION.md: a test-only private TypeScript entry,
 * compiled by the host compiler into runtime C before the runtime archive is
 * assembled, then linked and called from a native driver.
 */

import { execFileSync } from "node:child_process";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import assert from "node:assert/strict";
import {
  copyFile,
  link,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Buffer } from "node:buffer";
import process from "node:process";
import { pathToFileURL } from "node:url";
import test from "node:test";

import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import type {
  CompilerHost,
  PrivateRuntimeEntry,
  ProcessRequest,
  RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const fixture = new URL(
  "fixtures/private-runtime/test-entry.ts",
  import.meta.url,
);

/** One scratch directory, a private archive cache, and observed commands. */
interface Workspace {
  readonly directory: string;
  readonly entryPath: string;
  readonly host: CompilerHost;
  /** Archive paths the cache published during the workspace's lifetime. */
  readonly published: string[];
  readonly requests: ProcessRequest[];
}

/*
 * Every test shares one archive cache that starts empty for each file run,
 * so each archive key is built once. The first test below runs against the
 * empty cache and asserts that its first build is cold.
 */
const sharedCache = await mkdtemp(join(tmpdir(), "oseo-private-cache-"));
test.after(() => rm(sharedCache, { recursive: true, force: true }));

async function withWorkspace(
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-private-runtime-"));
  const cacheDirectory = sharedCache;
  const entryPath = join(directory, "test-entry.ts");
  await copyFile(fixture, entryPath);
  // The compiler host that runs this file is the one that generates the
  // private unit, so the same test proves the Node.js and Deno hosts.
  const concrete =
    Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
      ? createNodeHost()
      : createDenoHost();
  assert.ok(concrete.cache != null);
  const cache = concrete.cache;
  const requests: ProcessRequest[] = [];
  const published: string[] = [];
  const host: CompilerHost = {
    ...concrete,
    cache: {
      acquireFileLock: (path) => cache.acquireFileLock(path),
      getDirectory: async (name) => {
        const path = join(cacheDirectory, name);
        const { mkdir } = await import("node:fs/promises");
        await mkdir(path, { recursive: true });
        return path;
      },
      hasFile: (path) => cache.hasFile(path),
      publishFile: async (source, destination) => {
        await cache.publishFile(source, destination);
        published.push(destination);
      },
    },
    run: (request) => {
      requests.push(request);
      return concrete.run(request);
    },
  };
  try {
    await body({ directory, entryPath, host, published, requests });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function privateEntry(
  path: string,
  overrides: Partial<PrivateRuntimeEntry> = {},
): PrivateRuntimeEntry {
  return {
    kind: "private-entry",
    name: "runtime_private_test_entry.c",
    exportName: "oseoPrivateTestEntry",
    symbol: "oseo_private_entry_test",
    url: pathToFileURL(path),
    ...overrides,
  };
}

function runtimeWith(entry: PrivateRuntimeEntry): RuntimeInputProvider {
  return {
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      generatedInputs: [entry],
    }),
  };
}

/*
 * A trusted native caller standing in for runtime C. It installs a
 * dispatcher that runs no user code, calls the generated entry directly, and
 * logs each completion through the ordinary console path.
 */
const driver = `#include "oseo_runtime.h"
#include <stddef.h>
#include <stdio.h>

OseoResult oseo_private_entry_test(OseoContext *, OseoValue, size_t,
    const OseoValue *);

static OseoResult dispatch(OseoContext *context, OseoValue callee,
    OseoValue receiver, size_t argument_count, const OseoValue *arguments,
    OseoValue new_target) {
    size_t code_id = 0u;
    OseoResult result = oseo_function_code_id(context, callee, &code_id);
    (void)receiver; (void)argument_count; (void)arguments; (void)new_target;
    if (result.status != OSEO_STATUS_NORMAL) return result;
    return oseo_unknown_function(context, code_id);
}

static int report(OseoContext *context, OseoResult result) {
    if (result.status != OSEO_STATUS_NORMAL) {
        fputs("thrown: ", stdout);
        result = oseo_console_log(context, 1u, &result.value);
    } else {
        result = oseo_console_log(context, 1u, &result.value);
    }
    return result.status == OSEO_STATUS_NORMAL ? 0 : 1;
}

int main(int argc, char **argv) {
    OseoContext context;
    OseoValue pair[2];
    OseoResult callee;
    int failed = 0;
    oseo_context_init(&context, "driver.c", 8u);
    oseo_process_start(&context, argc, argv);
    oseo_context_set_function_dispatcher(&context, dispatch);
    pair[0] = oseo_number(20.5);
    pair[1] = oseo_boolean(1);
    failed |= report(&context, oseo_private_entry_test(&context,
        oseo_undefined(), 2u, pair));
    failed |= report(&context, oseo_private_entry_test(&context,
        oseo_undefined(), 0u, NULL));
    pair[0] = oseo_number(7.0);
    pair[1] = oseo_boolean(0);
    failed |= report(&context, oseo_private_entry_test(&context,
        oseo_undefined(), 2u, pair));
    /* %Function.prototype% is callable and returns undefined; the entry
     * calls it in tail position. */
    callee = oseo_intrinsic(&context, OSEO_INTRINSIC_FUNCTION_PROTOTYPE);
    if (callee.status != OSEO_STATUS_NORMAL) return 1;
    pair[1] = callee.value;
    failed |= report(&context, oseo_private_entry_test(&context,
        oseo_undefined(), 2u, pair));
    fflush(stdout);
    if (oseo_process_finish(&context) != 0) failed = 1;
    oseo_context_destroy(&context);
    return failed;
}
`;

const driverOutput = "42\nNaN\nthrown: 7\nundefined\n";

function runDriver(
  host: CompilerHost,
  runtime: RuntimeInputProvider,
  options: {
    readonly archiveReuse?: "enabled" | "disabled";
    readonly prepared?: Awaited<ReturnType<typeof prepareNativeRuntime>>;
  } = {},
) {
  return runNativeUnits(
    {
      prebuiltObjectPaths: [],
      sources: [{ source: driver, sourceName: "driver.c" }],
    },
    "driver.c",
    host,
    nativeToolchain,
    options.archiveReuse ?? "enabled",
    options.prepared,
    nativeBuildConfiguration,
    undefined,
    runtime,
  );
}

function compiledGeneratedUnit(requests: readonly ProcessRequest[]): boolean {
  return requests.some((request) =>
    request.args.some((argument) =>
      argument.endsWith("runtime_private_test_entry.c"),
    ),
  );
}

test(
  "a private entry reaches a native caller through cold and warm reuse",
  { skip },
  async () => {
    await withWorkspace(async ({ entryPath, host, requests }) => {
      const runtime = runtimeWith(privateEntry(entryPath));
      const target = nativeTarget ?? describeTarget("linux-x86_64-gnu");
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      const generated = prepared.assets.filter(
        (asset) => asset.generated != null,
      );
      assert.equal(generated.length, 1);
      const [unit] = generated;
      assert.equal(unit?.name, "runtime_private_test_entry.c");
      assert.equal(unit?.location, pathToFileURL(entryPath).href);
      assert.equal(unit?.generated?.target, target.name);
      assert.equal(unit?.generated?.generator, "oseo-private-runtime-entry/1");
      assert.match(unit?.generated?.compiler ?? "", /^(?:Node\.js|Deno) /u);
      assert.match(unit?.generated?.inputDigest ?? "", /^[0-9a-f]{64}$/u);
      assert.match(unit?.generated?.digest ?? "", /^[0-9a-f]{64}$/u);
      assert.match(
        unit?.contents ?? "",
        /OseoResult oseo_private_entry_test\(/u,
      );
      assert.ok(
        unit?.contents.includes(
          `input sha256 ${unit.generated?.inputDigest ?? ""}`,
        ),
      );

      requests.length = 0;
      const cold = await runDriver(host, runtime, { prepared });
      assert.equal(cold.stdout, driverOutput);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.ok(compiledGeneratedUnit(requests), "cold build compiles it");

      requests.length = 0;
      const warm = await runDriver(host, runtime, { prepared });
      assert.equal(warm.stdout, driverOutput);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.ok(!compiledGeneratedUnit(requests), "warm build reuses it");
    });
  },
);

test(
  "an unprepared private runtime build with reuse disabled",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, entryPath, host, requests }) => {
      const runtime = runtimeWith(privateEntry(entryPath));
      const driven = await runDriver(host, runtime, {
        archiveReuse: "disabled",
      });
      assert.equal(driven.stdout, driverOutput);
      assert.equal(driven.exitStatus, 0, driven.stderr);
      assert.ok(compiledGeneratedUnit(requests));

      // An unprepared user program generates the same unit for itself.
      const program = join(directory, "program.ts");
      await writeFile(program, "console.log(6 * 7);\n");
      const ran = await runNativeCli(
        { args: ["run", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(ran.stdout, "42\n");
      assert.equal(ran.exitStatus, 0, ran.stderr);
    });
  },
);

test(
  "a generated input change invalidates reuse even when the body is equal",
  { skip },
  async () => {
    await withWorkspace(async ({ entryPath, host, requests }) => {
      const runtime = runtimeWith(privateEntry(entryPath));
      const target = nativeTarget ?? describeTarget("linux-x86_64-gnu");
      const before = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      const first = await runDriver(host, runtime, { prepared: before });
      assert.equal(first.stdout, driverOutput);

      // A comment changes the input but not the compiled body.
      const original = await readFile(entryPath, "utf8");
      await writeFile(entryPath, `${original}// edited\n`);

      // The earlier preparation now describes a different input at the
      // same location, so it is refused before anything is linked.
      requests.length = 0;
      await assert.rejects(runDriver(host, runtime, { prepared: before }), {
        message: /generated runtime input/u,
        name: "PreparedNativeRuntimeMismatchError",
      });
      assert.ok(!requests.some((request) => request.args.includes("-o")));

      const after = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      assert.notEqual(after.archiveKey, before.archiveKey);
      requests.length = 0;
      const second = await runDriver(host, runtime, { prepared: after });
      assert.equal(second.stdout, driverOutput);
      assert.ok(compiledGeneratedUnit(requests), "a new key rebuilds");
    });
  },
);

test(
  "prepared runtimes with mismatched generated inputs are refused",
  { skip },
  async () => {
    await withWorkspace(async ({ entryPath, host }) => {
      const entry = privateEntry(entryPath);
      const runtime = runtimeWith(entry);
      const target = nativeTarget ?? describeTarget("linux-x86_64-gnu");
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      const plain = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        defaultComponents.runtime,
        nativeBuildConfiguration,
      );
      assert.equal(plain.generatedInputs, undefined);
      const refusals: [RuntimeInputProvider, typeof prepared, string][] = [
        [defaultComponents.runtime, prepared, "runtime asset set"],
        [runtime, plain, "runtime asset set"],
        [
          runtimeWith({ ...entry, symbol: "oseo_private_entry_other" }),
          prepared,
          "generated runtime input",
        ],
        [
          runtimeWith({ ...entry, exportName: "other" }),
          prepared,
          "generated runtime input",
        ],
        [
          runtimeWith({ ...entry, name: "runtime_private_other.c" }),
          prepared,
          "runtime asset set",
        ],
      ];
      for (const [active, held, subject] of refusals) {
        // eslint-disable-next-line no-await-in-loop -- One shared cache.
        await assert.rejects(runDriver(host, active, { prepared: held }), {
          message: new RegExp(subject, "u"),
          name: "PreparedNativeRuntimeMismatchError",
        });
      }
    });
  },
);

test(
  "user modules cannot import a registered private entry",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, entryPath, host, requests }) => {
      const runtime = runtimeWith(privateEntry(entryPath));
      // Other names for the same file must be refused as well.
      await symlink(entryPath, join(directory, "symbolic-link.ts"));
      await link(entryPath, join(directory, "hard-link.ts"));
      for (const [name, source] of [
        ["static.mjs", 'import "./test-entry.ts";\n'],
        ["alias.mjs", 'import "./nested/../test-entry.ts";\n'],
        ["dynamic.mjs", 'await import("./test-entry.ts");\n'],
        ["query.mjs", 'import "./test-entry.ts?copy";\n'],
        ["symbolic.mjs", 'import "./symbolic-link.ts";\n'],
        ["hard.mjs", 'import "./hard-link.ts";\n'],
        ["script.js", 'import("./test-entry.ts");\n'],
      ] as const) {
        const program = join(directory, name);
        // eslint-disable-next-line no-await-in-loop -- Ordered cases.
        await writeFile(program, source);
        // eslint-disable-next-line no-await-in-loop -- Ordered cases.
        const refused = await runNativeCli(
          { args: ["run", program], version: "0.0.0" },
          host,
          undefined,
          undefined,
          { runtime },
        );
        assert.equal(refused.exitStatus, 1, name);
        assert.match(
          refused.stderr,
          /error\[OSEO3001\]: A private runtime entry cannot be imported/u,
          name,
        );
      }
      const bare = join(directory, "bare.mjs");
      await writeFile(bare, 'import "oseo:runtime/test-entry";\n');
      const refused = await runNativeCli(
        { args: ["run", bare], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(refused.exitStatus, 1);
      assert.match(refused.stderr, /Unsupported module specifier/u);
      assert.ok(!compiledGeneratedUnit(requests), "nothing was built");
    });
  },
);

test(
  "--emit-c prints one user unit that links against the private runtime",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, entryPath, host }) => {
      const runtime = runtimeWith(privateEntry(entryPath));
      const program = join(directory, "program.js");
      await writeFile(program, "console.log(6 * 7);\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.equal(emitted.stdout.match(/\nint main\(/gu)?.length, 1);
      assert.doesNotMatch(emitted.stdout, /oseo_private_/u);
      const plain = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        host,
      );
      assert.equal(emitted.stdout, plain.stdout);

      const target = nativeTarget ?? describeTarget("linux-x86_64-gnu");
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      const linked = await runNativeUnits(
        {
          prebuiltObjectPaths: [],
          sources: [{ source: emitted.stdout, sourceName: "generated.c" }],
        },
        program,
        host,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        undefined,
        runtime,
      );
      assert.equal(linked.stdout, "42\n");
      assert.equal(linked.exitStatus, 0, linked.stderr);
      // The same archive also serves the entry's own caller.
      const driven = await runDriver(host, runtime, { prepared });
      assert.equal(driven.stdout, driverOutput);
    });
  },
);

/**
 * Return the first member of a System V or GNU `ar` archive whose name
 * matches. Each member
 * has a 60-byte header whose first 16 bytes hold the name, either ending in
 * `/` or as `/OFFSET` into the `//` long-name table, and whose bytes 48–57
 * hold the decimal size; members are padded to an even offset.
 */
function archiveMember(
  archive: Buffer,
  matches: (name: string) => boolean,
): Buffer | undefined {
  assert.equal(archive.subarray(0, 8).toString("latin1"), "!<arch>\n");
  let longNames = "";
  let offset = 8;
  while (offset + 60 <= archive.length) {
    const rawName = archive
      .subarray(offset, offset + 16)
      .toString("latin1")
      .trimEnd();
    const size = Number(
      archive
        .subarray(offset + 48, offset + 58)
        .toString("latin1")
        .trim(),
    );
    const data = archive.subarray(offset + 60, offset + 60 + size);
    let memberName = rawName.replace(/\/$/u, "");
    if (rawName === "//") {
      longNames = data.toString("latin1");
    } else if (/^\/\d+$/u.test(rawName)) {
      const start = Number(rawName.slice(1));
      const end = longNames.indexOf("/\n", start);
      memberName = longNames.slice(start, end < 0 ? undefined : end);
    }
    if (matches(memberName)) return data;
    offset += 60 + size + (size % 2);
  }
  return undefined;
}

// The ordinary cross-link tests cover both configurations; one is enough to
// show that the generated unit enters a static cross-linked archive.
for (const buildConfiguration of ["optimized"] as const) {
  test(
    `private runtime Linux AArch64 cross-link (${buildConfiguration})`,
    {
      // The host sanitizer compiler does not cross-link.
      skip:
        nativeTarget == null || hostCcLane
          ? "requires a supported native host"
          : false,
    },
    async () => {
      await withWorkspace(async (workspace) => {
        const { directory, entryPath, host, published, requests } = workspace;
        const runtime = runtimeWith(privateEntry(entryPath));
        const program = join(directory, "program.js");
        const output = join(directory, "program-linux-aarch64-musl");
        await writeFile(program, "console.log(42);\n");
        const built = await runNativeCli(
          {
            args: [
              "build",
              program,
              "--target",
              "linux-aarch64-musl",
              "--build-config",
              buildConfiguration,
              "-o",
              output,
            ],
            version: "0.0.0",
          },
          host,
          undefined,
          undefined,
          { runtime },
        );
        assert.deepEqual(built, { exitStatus: 0, stderr: "", stdout: "" });
        assert.ok(compiledGeneratedUnit(requests));
        // The user program never calls the entry, so the linker leaves the
        // member out of the executable. The published archive must still
        // hold it as an AArch64 object that defines the wrapper.
        assert.equal(published.length, 1);
        const archive = await readFile(published[0] ?? "");
        // The Zig adapter names objects STEM-INDEX-TARGET.o.
        const member = archiveMember(archive, (name) =>
          /^runtime_private_test_entry-\d+-.*\.o$/u.test(name),
        );
        assert.ok(member != null, "the generated object is an archive member");
        assert.equal(member.subarray(0, 4).toString("hex"), "7f454c46");
        assert.equal(member.readUInt16LE(18), 183, "EM_AARCH64");
        assert.ok(member.includes("oseo_private_entry_test"));
        const bytes = await readFile(output);
        assert.equal(bytes.subarray(0, 4).toString("hex"), "7f454c46");
        assert.equal(bytes.readUInt16LE(18), 183);
        // The static profile has no program interpreter segment.
        const headerOffset = Number(bytes.readBigUInt64LE(32));
        const headerSize = bytes.readUInt16LE(54);
        const headerCount = bytes.readUInt16LE(56);
        for (let index = 0; index < headerCount; index++) {
          const type = bytes.readUInt32LE(headerOffset + index * headerSize);
          assert.notEqual(type, 3, "PT_INTERP");
        }
      });
    },
  );
}

const ffiFixture = new URL("fixtures/internal-ffi/", import.meta.url);
const compareSource = `import { compare as b } from "./bytes.ffi.js";
export function comparePrefix(l, r, n) { return (b)(l, r, n); }`;
const probeSource = `import { record } from "./probe.ffi.js";
export function probe(mode, arg) {
  if (mode === 1) return record();
  if (mode === 2) return record(7, arg, 0, arg, 42);
  return record(arg(0), arg(1), arg(2), arg(3), arg(4), arg(5));
}`;

/* eslint-disable no-await-in-loop -- Input mutations and builds are ordered. */
test(
  "composed private FFI entries use the pinned runtime archive",
  { skip },
  async () => {
    await withWorkspace(
      async ({ directory, requests, published, host: baseHost }) => {
        let linuxSymbols: ReadonlyMap<string, bigint> | undefined;
        let macSymbols = "";
        let afterStage: (() => Promise<void>) | undefined;
        const host: CompilerHost = {
          ...baseHost,
          async writeTextFile(path, contents) {
            await baseHost.writeTextFile(path, contents);
            if (path.endsWith("/probe.h") && afterStage != null) {
              const mutate = afterStage;
              afterStage = undefined;
              await mutate();
            }
          },
          async run(request) {
            if (
              !hostCcLane &&
              request.command.includes("/fixture-") &&
              request.args.length === 0
            ) {
              if (nativeTarget?.operatingSystem === "linux") {
                linuxSymbols = elfSymbols(await readFile(request.command));
              } else {
                macSymbols = execFileSync("nm", ["-m", request.command], {
                  encoding: "utf8",
                  maxBuffer: 16 * 1024 * 1024,
                });
              }
            }
            return baseHost.run(request);
          },
        };
        const url = (name: string) => pathToFileURL(join(directory, name));
        for (const name of [
          "probe.ffi.d.ts",
          "bytes.ffi.d.ts",
          "probe.h",
          "probe.c",
        ]) {
          await copyFile(new URL(name, ffiFixture), url(name));
        }
        await writeFile(url("compare.ts"), compareSource);
        await writeFile(url("probe.ts"), probeSource);
        const original = defaultComponents.runtime.getRuntimeInput();
        const runtime: RuntimeInputProvider = {
          getRuntimeInput: () => ({
            ...original,
            assets: [
              ...original.assets,
              { kind: "source", name: "probe.c", url: url("probe.c") },
              { kind: "header", name: "probe.h", url: url("probe.h") },
            ],
            generatedInputs: [
              {
                kind: "ffi-adapter",
                name: "internal_ffi_0.c",
                moduleIndex: 0,
                url: url("bytes.ffi.d.ts"),
                logicalHeader: "string.h",
                header: "string.h",
                trustedEntries: [url("compare.ts").href],
              },
              {
                kind: "ffi-adapter",
                name: "internal_ffi_1.c",
                moduleIndex: 1,
                url: url("probe.ffi.d.ts"),
                logicalHeader: "probe.h",
                header: "probe.h",
                provider: "probe.c",
                trustedEntries: [url("probe.ts").href],
              },
              {
                kind: "private-ffi-entry",
                name: "compare.c",
                url: url("compare.ts"),
                exportName: "comparePrefix",
                symbol: "oseo_private_entry_compare",
              },
              {
                kind: "private-ffi-entry",
                name: "probe_entry.c",
                url: url("probe.ts"),
                exportName: "probe",
                symbol: "oseo_private_entry_probe",
              },
            ],
          }),
        };
        const target = nativeTarget ?? describeTarget("linux-x86_64-gnu");
        const prepare = () =>
          prepareNativeRuntime(
            host,
            nativeToolchain,
            target,
            runtime,
            nativeBuildConfiguration,
          );
        const prepared = await prepare();
        for (const { name, contents } of prepared.assets) {
          if (name.startsWith("internal_ffi_")) {
            assert.match(contents, /SPDX-License-Identifier: MIT/u);
          }
        }
        const source = await readFile(
          new URL("private-driver.c", ffiFixture),
          "utf8",
        );
        const run = (reuse: "enabled" | "disabled", pinned = true) =>
          runNativeUnits(
            {
              prebuiltObjectPaths: [],
              sources: [{ source, sourceName: "d.c" }],
            },
            "d.c",
            host,
            nativeToolchain,
            reuse,
            pinned ? prepared : undefined,
            nativeBuildConfiguration,
            {
              environment: {
                variables: hostCcLane
                  ? {}
                  : target.operatingSystem === "linux"
                    ? { LD_DEBUG: "bindings" }
                    : { DYLD_PRINT_LIBRARIES: "1" },
              },
            },
            runtime,
          );
        const cold = await run("enabled");
        assert.equal(cold.exitStatus, 0, cold.stderr);
        assert.equal(cold.stdout, "private FFI ok\n");
        assert.ok(published.length);
        if (!hostCcLane) {
          const symbols = execFileSync("nm", ["-A", "-g", published[0]!], {
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
          });
          assert.match(symbols, /internal_ffi_0-.*\bU _?memcmp$/mu);
          assert.match(symbols, /probe-.*\bT _?recorded$/mu);
          if (target.operatingSystem === "linux") {
            const executable = requests.at(-1)!.command;
            const binding = cold.stderr
              .split("\n")
              .find(
                (line) =>
                  line.includes("binding file " + executable + " ") &&
                  line.includes("symbol `memcmp'"),
              );
            if (binding != null) {
              assert.match(binding, /to .*libc\.so\.6 .*GLIBC_/u);
            } else {
              assert.ok(linuxSymbols);
              assert.ok(
                linuxSymbols.has("memcmp"),
                "defined memcmp in executable",
              );
              assert.equal(
                linuxSymbols.get("memcmp"),
                linuxSymbols.get("compiler_rt.memcmp"),
              );
            }
          } else {
            if (nativeBuildConfiguration === "checked") {
              const alias = /^([0-9a-f]+) \(__TEXT,__text\) non-external /mu;
              const definitions = macSymbols.split("\n");
              const implementation = definitions.find((line) =>
                line.endsWith(" _compiler_rt.memcmp"),
              );
              const address = alias.exec(implementation ?? "")?.[1];
              assert.ok(address, "expected compiler_rt.memcmp in Mach-O text");
              assert.ok(
                definitions.includes(
                  address +
                    " (__TEXT,__text) non-external " +
                    "(was a private external) _memcmp",
                ),
                "expected _memcmp at the compiler-rt address",
              );
            } else {
              assert.match(
                macSymbols,
                /^[ \t]*\(undefined\) external _memcmp \(from libSystem\)$/mu,
              );
            }
            assert.match(cold.stderr, /libSystem\.B\.dylib/u);
          }
        }
        requests.length = 0;
        const warm = await run("enabled");
        assert.equal(warm.exitStatus, 0, warm.stderr);
        assert.ok(
          !requests.some((r) =>
            r.args.some((a) => a.endsWith("internal_ffi_1.c")),
          ),
        );
        const disabledHost: CompilerHost = {
          ...host,
          get cache(): never {
            throw new Error("Disabled FFI build accessed cache.");
          },
        };
        const disabled = await runNativeUnits(
          {
            prebuiltObjectPaths: [],
            sources: [{ source, sourceName: "driver.c" }],
          },
          "driver.c",
          disabledHost,
          nativeToolchain,
          "disabled",
          undefined,
          nativeBuildConfiguration,
          undefined,
          runtime,
        );
        assert.equal(disabled.exitStatus, 0, disabled.stderr);
        const program = join(directory, "main.js");
        for (const args of [
          ["run", join(directory, "probe.ts")],
          ["build", "--emit-c", url("compare.ts").href],
        ]) {
          const denied = await runNativeCli(
            { args, version: "0.0.0", source: "console.log(42);" },
            host,
            undefined,
            undefined,
            { runtime },
          );
          assert.equal(denied.exitStatus, 1);
          assert.match(denied.stderr, /private runtime entry/u);
        }
        for (const specifier of [
          "./probe.ts",
          "./bytes.ffi.js",
          "./probe.ffi.d.ts",
        ]) {
          await writeFile(program, `export * from "${specifier}";`);
          for (const args of [
            ["run", program],
            ["build", "--emit-c", program],
          ]) {
            const denied = await runNativeCli(
              { args, version: "0.0.0" },
              host,
              undefined,
              undefined,
              { runtime },
            );
            assert.equal(denied.exitStatus, 1);
            assert.match(
              denied.stderr,
              /private (?:FFI binding|runtime entry)/u,
            );
          }
        }
        await writeFile(program, "console.log(42);");
        const emitted = await runNativeCli(
          { args: ["build", "--emit-c", program], version: "0.0.0" },
          host,
          undefined,
          undefined,
          { runtime },
        );
        assert.equal(emitted.exitStatus, 0, emitted.stderr);
        assert.doesNotMatch(emitted.stdout, /oseo_ffi_|oseo_private_entry_/u);
        const linked = await runNativeUnits(
          {
            prebuiltObjectPaths: [],
            sources: [{ source: emitted.stdout, sourceName: "generated.c" }],
          },
          program,
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          runtime,
        );
        assert.equal(linked.stdout, "42\n");
        if (!hostCcLane && nativeBuildConfiguration === "checked") {
          const crossTarget = describeTarget("linux-aarch64-musl");
          const cross = await prepareNativeRuntime(
            host,
            nativeToolchain,
            crossTarget,
            runtime,
            "optimized",
          );
          const output = join(directory, "cross");
          const built = await runNativeCli(
            {
              version: "0.0.0",
              args: [
                "build",
                program,
                "--target",
                crossTarget.name,
                "--build-config",
                "optimized",
                "-o",
                output,
              ],
            },
            host,
            undefined,
            undefined,
            { runtime },
          );
          assert.equal(built.exitStatus, 0, built.stderr);
          const archive = published.at(-1)!;
          assert.ok(archive.includes(cross.archiveKey));
          for (const asset of cross.assets.filter((a) => a.kind === "header")) {
            await writeFile(join(directory, asset.name), asset.contents);
          }
          const driverPath = join(directory, "driver.c");
          await writeFile(driverPath, source);
          const plan = nativeToolchain.createBuildPlan({
            buildConfiguration: "optimized",
            compilerPath: cross.compilerPath,
            environment: cross.toolchainEnvironment,
            generatedSourcePath: driverPath,
            prebuiltRuntimeArchivePath: archive,
            runtimeDirectory: directory,
            runtimeSourcePaths: [],
            target: crossTarget,
            workingDirectory: directory,
          });
          for (const request of plan.requests) {
            const response = await host.run(request);
            assert.equal(response.exitStatus, 0, response.stderr);
          }
          const image = await readFile(plan.executablePath);
          assert.equal(image.readUInt16LE(18), 183);
          const symbols = elfSymbols(image);
          assert.ok(symbols.has("recorded") && symbols.has("memcmp"));
          assert.equal(
            symbols.get("memcmp"),
            symbols.get("compiler_rt.memcmp"),
          );
          for (let j = 0; j < image.readUInt16LE(56); j++) {
            const offset =
              Number(image.readBigUInt64LE(32)) + j * image.readUInt16LE(54);
            assert.ok(![2, 3].includes(image.readUInt32LE(offset)));
          }
        }
        for (const name of [
          "probe.h",
          "probe.c",
          "probe.ffi.d.ts",
          "probe.ts",
        ]) {
          const old = await readFile(url(name), "utf8");
          await writeFile(url(name), old + "\n");
          await assert.rejects(run("enabled"), /generated runtime input/u);
          assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
          await writeFile(url(name), old);
        }
        const header = await readFile(url("probe.h"), "utf8");
        afterStage = () => writeFile(url("probe.h"), header + "\n");
        await assert.rejects(run("enabled"), /generated runtime input/u);
        assert.equal(afterStage, undefined);
        await writeFile(url("probe.h"), header);
        const input = runtime.getRuntimeInput();
        const [first, ...rest] = input.generatedInputs!;
        assert.ok(first?.kind === "ffi-adapter");
        for (const [asset, expected] of [
          [input.assets[0]!, /duplicate runtime asset name/iu],
          [
            { kind: "header", name: "string.h", url: url("probe.h") },
            /unregistered FFI target header/iu,
          ],
        ] as const) {
          await assert.rejects(
            prepareNativeRuntime(
              host,
              nativeToolchain,
              target,
              {
                getRuntimeInput: () => ({
                  ...input,
                  assets: [...input.assets, asset],
                }),
              },
              nativeBuildConfiguration,
            ),
            expected,
          );
        }
        const reindexed: RuntimeInputProvider = {
          getRuntimeInput: () => ({
            ...input,
            generatedInputs: [
              { ...first, moduleIndex: 2, name: "internal_ffi_2.c" },
              ...rest,
            ],
          }),
        };
        const changed = await prepareNativeRuntime(
          host,
          nativeToolchain,
          target,
          reindexed,
          nativeBuildConfiguration,
        );
        assert.notEqual(changed.archiveKey, prepared.archiveKey);
        await assert.rejects(
          runNativeUnits(
            {
              prebuiltObjectPaths: [],
              sources: [{ source, sourceName: "d.c" }],
            },
            "d.c",
            host,
            nativeToolchain,
            "enabled",
            prepared,
            nativeBuildConfiguration,
            undefined,
            reindexed,
          ),
          /asset set|generated runtime input/u,
        );
        await writeFile(url("bytes.ffi.js"), "export {};");
        await assert.rejects(prepare(), /virtual FFI identity/u);
        await assert.rejects(run("enabled"), /virtual FFI identity/u);
        await rm(url("bytes.ffi.js"));
        await rm(url("probe.ffi.d.ts"));
        await assert.rejects(prepare());
        await assert.rejects(run("enabled"));
      },
    );
  },
);
/* eslint-enable no-await-in-loop */
