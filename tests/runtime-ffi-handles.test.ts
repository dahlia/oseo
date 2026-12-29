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
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  admitsFfiBinding,
  buildModuleGraph,
  compileModuleGraph,
  createFfiModuleLoader,
  describeTarget,
  ffiAdapterName,
  resolveFfiHeader,
  targetForExecutionHost,
  type CompilerHost,
  type RegisteredFfiModule,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { cBackend, emitFfiAdapter } from "../packages/backend-c/src/index.ts";
import {
  babelModuleFrontend,
  parseFfiDeclaration,
} from "../packages/parser-babel/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  fileModuleResolver,
  hashModuleSource,
} from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
const fixture = (name: string) =>
  new URL("fixtures/ffi-handles/" + name, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();
const entryUrl = fixture("entry.ts");

function handlesRuntime(header: URL): RuntimeInputProvider {
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "handles.h", url: header },
        { kind: "source", name: "handles.c", url: fixture("handles.c") },
        {
          kind: "header",
          name: "handles_other.h",
          url: fixture("handles_other.h"),
        },
        {
          kind: "source",
          name: "handles_other.c",
          url: fixture("handles_other.c"),
        },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "handles.h",
          header: "handles.h",
          provider: "handles.c",
          url: fixture("handles.ffi.d.ts"),
          trustedEntries: [entryUrl.href],
        },
        {
          kind: "ffi-adapter",
          moduleIndex: 1,
          name: "internal_ffi_1.c",
          logicalHeader: "handles_other.h",
          header: "handles_other.h",
          provider: "handles_other.c",
          url: fixture("other.ffi.d.ts"),
          trustedEntries: [entryUrl.href],
        },
        {
          kind: "private-ffi-entry",
          url: entryUrl,
          name: "handles_entry.c",
          exportName: "probe",
          symbol: "oseo_private_entry_ffi_handles_probe",
        },
      ],
    }),
  };
}

async function driverSource() {
  const driver = await readFile(fixture("driver.c"), "utf8");
  return ["CREATE", "MEASURE", "READ", "", "OPEN"].reduce(
    (text, name, index) =>
      name === ""
        ? text
        : text.replaceAll(
            `${name}_ADAPTER`,
            ffiAdapterName(original.abiVersion, 0, index),
          ),
    driver,
  );
}

const parse = (source: string) =>
  parseFfiDeclaration({ source, sourceId: "handles.ffi.d.ts" });

test("a declared resource types its parameters and owners", async () => {
  const source = await readFile(fixture("handles.ffi.d.ts"), "utf8");
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const context = {
    kind: "handle",
    name: "Context",
    cType: "probe_context *",
    release: "context_free",
  };
  const session = {
    kind: "handle",
    name: "Session",
    cType: "probe_session",
    release: "session_close",
  };
  const { bindings } = parsed.declaration!;
  assert.deepEqual(bindings[0]!.result, context);
  assert.deepEqual(bindings[2]!.parameters, [context]);
  assert.deepEqual(bindings[4]!.parameters, [
    { kind: "int" },
    { kind: "output", scalar: session },
    { kind: "output", scalar: context },
    { kind: "output", scalar: "int" },
  ]);
  for (const [before, after] of [
    ["version 2", "version 1"],
    ["probe_context * release", "probe_context ** release"],
    ["probe_context * release", "struct probe_context * release"],
    ["release context_free", "release context_free()"],
    [" release context_free", ""],
    ["close(): boolean", "close(): void"],
    ["close(): boolean", "close?(): boolean"],
    ["close(): boolean", "close(force: boolean): boolean"],
    ["close(): boolean", "close: () => boolean"],
    ["close(): boolean;", "close(): boolean; seed: number;"],
    ["interface Context", "interface Context<T>"],
    ["interface Context", "interface Context extends Session"],
    ["interface Context", "interface Session"],
    ["export interface Context", "interface Context"],
    ["-> own Context", "-> own Missing"],
    ["-> own Context", "-> handle Context"],
    ["-> own Context", "-> own Session"],
    ["Context | null;", "Context;"],
    ["Context | null;", "Context | undefined;"],
    ["(handle Context) -> int", "(own Context) -> int"],
    ["(handle Context) -> int", "(handle Session) -> int"],
    ["read(context: Context)", "read(context: number)"],
    ["read(context: Context)", "read(context: Context | null)"],
    ["read(context: Context)", "read(context: Context<number>)"],
    ["out own Session", "out handle Session"],
    ["out own Session", "out own Session[mode]"],
    ["session: Session, context", "session: Session | null, context"],
    ["out own Context, out int) -> status", "out own Context, out int) -> int"],
  ] as const) {
    assert.ok(source.includes(before), before);
    const bad = parse(source.replace(before, after));
    assert.equal(bad.declaration, undefined, after);
    assert.equal(bad.diagnostics.length, 1);
  }
  // An owning slot without a status cannot say whether it was filled.
  const unowned = `// @oseo-ffi-version 2
// @oseo-ffi-include "handles.h"
// @oseo-ffi-resource probe_session release session_close
export interface Session { close(): boolean }
// @oseo-ffi session_open
// @oseo-ffi-abi (out own Session) -> `;
  for (const tail of [
    "void\nexport function open(): [Session];",
    "void\nexport function open(): [Session | null];",
    "int\nexport function open(): [number, Session];",
  ]) {
    assert.equal(parse(unowned + tail).declaration, undefined, tail);
  }
  const status =
    "status\nexport function open(): [number] | [number, Session];";
  assert.deepEqual(parse(unowned + status).diagnostics, []);
});

test("the inventory fixes the pointer type and the release", async () => {
  const source = await readFile(fixture("handles.ffi.d.ts"), "utf8");
  const runtime = handlesRuntime(fixture("handles.h")).getRuntimeInput();
  const input = runtime.generatedInputs![0]!;
  assert.ok(input.kind === "ffi-adapter");
  const header = resolveFfiHeader("linux-x86_64-gnu", input, runtime.assets);
  assert.ok(header);
  const admitted = (text: string) => {
    const parsed = parse(text);
    assert.deepEqual(parsed.diagnostics, []);
    return parsed.declaration!.bindings.map((b) => admitsFfiBinding(header, b));
  };
  assert.ok(admitted(source).every(Boolean));
  for (const text of [
    source.replace("release context_free", "release free"),
    source.replace("probe_context *", "other_context *"),
  ]) {
    assert.deepEqual(admitted(text), [
      false,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
  }
});

/** Names what is refused, so a failure reports the broken case. */
const consumer = `
import {
  create, measure, read, sum, open, readSession, calls, created, released,
} from "./handles.ffi.js";
import { create as createOther } from "./other.ffi.js";
function check(ok, name) { if (!ok) throw "bad handles: " + name; }
function refused(call, name) {
  const before = calls();
  let error;
  try { call(); } catch (caught) { error = caught; }
  check(error instanceof TypeError, name);
  check(calls() === before, name + " reached the provider");
}
const live = () => created() - released();

const a = create(5);
const b = create(6);
check(typeof a === "object" && a !== b && read(a) === 5, "read");
check(sum(a, b) === 11 && sum(a, a) === 10, "two handles");
check(Object.getPrototypeOf(a) === null, "prototype");
check(!Object.isExtensible(a) && Object.keys(a).length === 0, "sealed");
check(Reflect.ownKeys(a).join() === "close", "own keys");
refused(() => { a.close = 1; }, "assignment");
refused(() => { a.extra = 1; }, "extension");
check(create(-1) === null && live() === 2, "null result");

const measured = measure(8);
check(measured[1] === 8 && read(measured[0]) === 8, "result and slot");
check(measured[0].close() && live() === 2, "measured close");
let range = 0;
try { measure(-1); } catch (e) { if (e instanceof RangeError) range = 1; }
check(range === 1 && live() === 2, "failed transfer");

for (let mode = 1; mode <= 2; mode++) {
  const failed = open(mode);
  check(failed.length === 1 && failed[0] === mode + 4, "status");
}
check(live() === 2, "failed open");
const opened = open(0);
check(opened.length === 4 && opened[0] === 0 && opened[3] === 7, "open");
const session = opened[1];
check(readSession(session) === 40 && read(opened[2]) === 2, "slots");

const other = createOther(9);
refused(() => read(session), "another type");
refused(() => readSession(a), "another type reversed");
refused(() => read(other), "another provider");
refused(() => sum(a, other), "another provider second");
for (const value of [undefined, null, 5, "a", {}, { close() {} }, [a],
  Object.create(a), new Proxy(a, {}), a.close]) {
  refused(() => read(value), "not a handle");
}
refused(() => read(), "missing argument");
const { close } = a;
refused(() => close(), "detached close");
refused(() => close.call({}), "foreign close");
refused(() => new a.close(), "constructed close");

const alias = a;
const before = released();
check(alias.close() === true && released() === before + 1, "close");
check(a.close() === false && alias.close() === false, "repeated close");
check(released() === before + 1, "one release");
refused(() => read(a), "use after close");
refused(() => sum(b, a), "use after close second");
check(read(b) === 6, "other handle stays open");
check(close.call(b) && !b.close(), "borrowed close");
check(session.close() && opened[2].close() && other.close(), "rest");
check(live() === 0, "all released");

function abandon() { create(7); }
abandon();
const collected = released();
const last = create(1);
const again = create(2);
console.log("handles ok", released() - collected);
`;

/** Exercise ordinary module wrappers against the same prepared adapters. */
async function consumerSource() {
  const entry = fixture("trusted.js").href;
  const modules = await Promise.all(
    ["handles", "other"].map(
      async (name, moduleIndex): Promise<RegisteredFfiModule> => {
        const url = fixture(name + ".ffi.d.ts");
        const source = await readFile(url, "utf8");
        const parsed = parseFfiDeclaration({ source, sourceId: url.href });
        assert.deepEqual(parsed.diagnostics, []);
        return {
          declaration: parsed.declaration!,
          canonicalId: fixture(name + ".ffi.js").href,
          moduleIndex,
          abiVersion: original.abiVersion,
          trustedImporters: new Set([entry]),
          sourceHash: hashModuleSource(source),
        };
      },
    ),
  );
  const loader = createFfiModuleLoader(
    new Map([
      [
        entry,
        {
          diagnostics: [],
          source: {
            sourceId: entry,
            source: consumer,
            sourceHash: hashModuleSource(consumer),
          },
        },
      ],
    ]),
    modules,
  );
  const graph = await buildModuleGraph(
    babelModuleFrontend,
    loader,
    fileModuleResolver,
    entry,
  );
  assert.deepEqual(graph.diagnostics, []);
  const compiled = compileModuleGraph(graph.graph!);
  assert.deepEqual(compiled.diagnostics, []);
  return cBackend.emit(compiled.mir!).source;
}

test("resource names cannot collide in the generated unit", async () => {
  const source = await readFile(fixture("handles.ffi.d.ts"), "utf8");
  for (const name of ["Context_target", "target_Context", "release_Context"]) {
    const parsed = parse(source.replaceAll(/\bSession\b/gu, name));
    assert.deepEqual(parsed.diagnostics, []);
    const emitted = emitFfiAdapter(
      {
        declaration: parsed.declaration!,
        canonicalId: "handles.ffi.js",
        moduleIndex: 0,
        abiVersion: original.abiVersion,
        trustedImporters: new Set(),
        sourceHash: hashModuleSource(source),
      },
      new Map([["handles.h", "handles.h"]]),
    );
    const names = [
      ...emitted.source.matchAll(
        /^static .*?\b(ffi_(?:target|release|type)_\w+)/gmu,
      ),
    ].map((match) => match[1]);
    assert.equal(names.length, 6, name);
    assert.equal(new Set(names).size, 6, name);
  }
});

test("a native resource is released exactly once", { skip }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-handles-"));
  try {
    const header = pathToFileURL(join(directory, "handles.h"));
    await copyFile(fixture("handles.h"), header);
    const runtime = handlesRuntime(header);
    const cache = concrete.cache!;
    const published: string[] = [];
    let compiled = 0;
    let links = 0;
    const host: CompilerHost = {
      ...concrete,
      cache: {
        acquireFileLock: (path) => cache.acquireFileLock(path),
        hasFile: (path) => cache.hasFile(path),
        async getDirectory(name) {
          const path = join(directory, name);
          await mkdir(path, { recursive: true });
          return path;
        },
        async publishFile(source, destination) {
          await cache.publishFile(source, destination);
          published.push(destination);
        },
      },
      async run(request) {
        if (request.args.includes("-c")) {
          compiled += request.args.filter((arg) =>
            /internal_ffi_\d\.c$/u.test(arg),
          ).length;
        }
        if (
          request.args.some((arg) => arg.endsWith(".a")) &&
          request.args.includes("-o")
        )
          links++;
        return concrete.run(request);
      },
    };
    const prepare = () =>
      prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
    const prepared = await prepare();
    const driver = await driverSource();
    const run = (source: string, collect: boolean) =>
      runNativeUnits(
        {
          sources: [{ source, sourceName: "driver.c" }],
          prebuiltObjectPaths: [],
        },
        "driver.c",
        host,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        {
          environment: {
            variables: collect ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
          },
        },
        runtime,
      );
    const cold = await run(driver, true);
    assert.equal(cold.exitStatus, 0, cold.stderr);
    const swept = cold.stdout.trim().split("\n");
    assert.equal(swept.length, 3);
    assert.match(swept[0]!, /^create: 0 of \d+ after the provider call$/u);
    for (const line of swept) t.diagnostic(line);
    assert.equal(compiled, 2);
    assert.equal(published.length, 1);
    const relaxed = await run(driver, false);
    assert.equal(relaxed.exitStatus, 0, relaxed.stderr);
    if (!hostCcLane) {
      const symbols = execFileSync("nm", ["-A", "-g", published[0]!], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      assert.match(symbols, /internal_ffi_0-.*\bU _?context_free$/mu);
      assert.match(symbols, /internal_ffi_1-.*\bU _?context_free$/mu);
      assert.match(symbols, /handles-.*\bT _?context_free$/mu);
    }
    const source = await consumerSource();
    const forced = await run(source, true);
    assert.equal(forced.exitStatus, 0, forced.stderr);
    assert.equal(forced.stdout, "handles ok 1\n");
    const ordinary = await run(source, false);
    assert.equal(ordinary.exitStatus, 0, ordinary.stderr);
    assert.equal(ordinary.stdout, "handles ok 0\n");
    const program = join(directory, "main.js");
    await writeFile(program, "console.log(42);");
    const emitted = await runNativeCli(
      { version: "0.0.0", args: ["build", "--emit-c", program] },
      host,
      undefined,
      undefined,
      { runtime },
    );
    assert.equal(emitted.exitStatus, 0, emitted.stderr);
    assert.doesNotMatch(emitted.stdout, /oseo_ffi_|oseo_private_entry_/u);
    const linked = await run(emitted.stdout, false);
    assert.equal(linked.stdout, "42\n", linked.stderr);
    assert.equal(compiled, 2);
    const before = links;
    await writeFile(header, (await readFile(header, "utf8")) + "\n");
    await assert.rejects(run(driver, true), /generated runtime input/u);
    assert.equal(links, before);
    assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test(
  "the handle probe links for static AArch64",
  { skip: crossSkip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-musl-handles-"));
    try {
      const target = describeTarget("linux-aarch64-musl");
      const prepared = await prepareNativeRuntime(
        concrete,
        nativeToolchain,
        target,
        handlesRuntime(fixture("handles.h")),
        "optimized",
      );
      const source = join(directory, "driver.c");
      await writeFile(source, await driverSource());
      await Promise.all(
        prepared.assets.map((a) =>
          writeFile(join(directory, a.name), a.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: "optimized",
        compilerPath: prepared.compilerPath,
        environment: prepared.toolchainEnvironment,
        generatedSourcePath: source,
        runtimeDirectory: directory,
        runtimeSourcePaths: prepared.assets
          .filter((a) => a.kind === "source")
          .map((a) => join(directory, a.name)),
        target,
        workingDirectory: directory,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const result = await concrete.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
      assert.equal(image.readUInt16LE(18), 183);
      for (let i = 0; i < image.readUInt16LE(56); i++) {
        const entry =
          Number(image.readBigUInt64LE(32)) + i * image.readUInt16LE(54);
        const type = image.readUInt32LE(entry);
        assert.ok(type !== 2 && type !== 3, "no dynamic loader");
      }
      const symbols = elfSymbols(image);
      assert.ok(symbols.has(ffiAdapterName(original.abiVersion, 0, 0)));
      assert.ok(symbols.has("oseo_internal_ffi_handles_drain"));
      assert.ok(symbols.has("context_free") && symbols.has("session_close"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
