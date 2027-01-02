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

import { elfSymbols } from "./helpers/elf-symbols.ts";
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { cBackend, emitFfiAdapter } from "../packages/backend-c/src/index.ts";
import {
  buildModuleGraph,
  compileModuleGraph,
  compilePrivateFfiEntry,
  createFfiModuleLoader,
  describeTarget,
  ffiAdapterName,
  targetForExecutionHost,
  type CompilerHost,
  type ModuleLoadResult,
  type RegisteredFfiModule,
  type RuntimeAsset,
} from "../packages/compiler/src/index.ts";
import {
  createNodeHost,
  fileModuleResolver,
  hashModuleSource,
} from "../packages/host/src/index.ts";
import {
  babelModuleFrontend,
  createBabelFrontend,
  inspectPrivateFfiEntry,
  parseFfiDeclaration,
} from "../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { withNativeFixture } from "../packages/testkit/src/index.ts";
import { hostCcLane, nativeToolchain } from "./native-toolchain.ts";

const host = createNodeHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);
const runtime = cRuntimeProvider.getRuntimeInput();
const fixtures = new URL("./fixtures/internal-ffi/", import.meta.url);
const entry = new URL("trusted.js", fixtures).href;
const headers = new Map([
  ["string.h", "string.h"],
  ["probe.h", "probe.h"],
]);

async function registration(
  name: string,
  moduleIndex: number,
): Promise<RegisteredFfiModule> {
  const url = new URL(name + ".ffi.d.ts", fixtures);
  const source = await readFile(url, "utf8");
  const parsed = parseFfiDeclaration({ sourceId: url.href, source });
  assert.deepEqual(parsed.diagnostics, []);
  return {
    abiVersion: runtime.abiVersion,
    canonicalId: new URL(name + ".ffi.js", fixtures).href,
    declaration: parsed.declaration!,
    moduleIndex,
    sourceHash: hashModuleSource(source),
    trustedImporters: new Set([entry]),
  };
}

function sourceRecord(sourceId: string, source: string): ModuleLoadResult {
  return {
    diagnostics: [],
    source: {
      sourceId,
      source,
      sourceHash: hashModuleSource(source),
    },
  };
}

test("rejects invalid registrations before module discovery", async () => {
  const bytes = await registration("bytes", 0);
  const probe = await registration("probe", 0);
  const sources = new Map<string, ModuleLoadResult>();
  const register = (...modules: RegisteredFfiModule[]) =>
    createFfiModuleLoader(sources, modules);
  assert.throws(() => register(bytes, probe), /registration/u);
  assert.throws(
    () => register({ ...bytes, declaration: probe.declaration }),
    /registration/u,
  );
  assert.throws(
    () => register({ ...bytes, declaration: { header: "x.h", bindings: [] } }),
    /registration/u,
  );
  assert.throws(
    () => register({ ...bytes, abiVersion: "M5.160" }),
    /adapter identity/u,
  );
  assert.throws(() => register({ ...bytes, moduleIndex: -1 }), /identity/u);
});

test("requires a registered target header name", async () => {
  const probe = await registration("probe", 0);
  assert.throws(() => emitFfiAdapter(probe, new Map()), /target header/u);
  assert.throws(
    () => emitFfiAdapter(probe, new Map([["probe.h", "../probe.h"]])),
    /target header/u,
  );
});

test("checks FFI trust again on a cached module", async () => {
  const ffi = await registration("bytes", 0);
  const user = new URL("user.js", fixtures).href;
  const sources = new Map([
    [
      entry,
      sourceRecord(entry, 'import "./bytes.ffi.js"; import "./user.js";'),
    ],
    [
      user,
      sourceRecord(user, 'export { compare } from "./sub/../bytes.ffi.js";'),
    ],
  ]);
  const discover = (id: string) =>
    buildModuleGraph(
      babelModuleFrontend,
      createFfiModuleLoader(sources, [ffi]),
      fileModuleResolver,
      id,
    );
  const denied = await discover(entry);
  assert.match(denied.diagnostics[0]!.message, /trusted module/u);
  assert.equal(denied.diagnostics[0]!.sourceId, user);
  assert.match(
    (await discover(ffi.canonicalId)).diagnostics[0]!.message,
    /trusted module/u,
  );
  sources.set(
    entry,
    sourceRecord(entry, 'import "./bytes.ffi.js" with { type: "json" };'),
  );
  const attributed = await discover(entry);
  assert.match(attributed.diagnostics[0]!.message, /import attributes/u);
  assert.equal(attributed.diagnostics[0]!.sourceId, entry);
  sources.set(entry, sourceRecord(entry, 'import "./bytes.ffi.js";'));
  const script = createBabelFrontend({ staticSpecifierImports: true }).parse({
    sourceId: entry,
    source: 'import("./bytes.ffi.js");',
  });
  assert.deepEqual(script.diagnostics, []);
  const sharedId = await buildModuleGraph(
    babelModuleFrontend,
    createFfiModuleLoader(sources, [ffi]),
    fileModuleResolver,
    entry,
    {
      scripts: [{ canonicalId: entry, program: script.program! }],
    },
  );
  assert.match(sharedId.diagnostics[0]!.message, /trusted module/u);
  sources.set(ffi.canonicalId, sourceRecord(ffi.canonicalId, ""));
  assert.throws(() => createFfiModuleLoader(sources, [ffi]), /occupies/u);
});

test("private imports admit direct calls only", async () => {
  const ffi = await registration("bytes", 0);
  const inspect = async (body: string, alias = "b", parameter = "arg") => {
    const source =
      `import {compare as ${alias}} from "./bytes.ffi.js";\n` +
      `export function f(${parameter}){${body}}`;
    const inspected = inspectPrivateFfiEntry({ source, sourceId: entry }, "f");
    if (inspected.diagnostics.length) return inspected;
    const graph = await buildModuleGraph(
      babelModuleFrontend,
      createFfiModuleLoader(new Map([[entry, sourceRecord(entry, source)]]), [
        ffi,
      ]),
      fileModuleResolver,
      entry,
    );
    if (!graph.graph) return { diagnostics: graph.diagnostics };
    return compilePrivateFfiEntry(graph.graph, [ffi], inspected.calls);
  };
  for (const body of [
    "return b;",
    "return typeof b;",
    "return {b};",
    "b++;",
    "b = arg;",
    "({b} = arg);",
    "return b.call(arg);",
    "return new b();",
    "return b`x`;",
    "return (0,b)();",
    "return b?.();",
    "return b(...arg);",
    "return arg(b);",
    "return (b as any)();",
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Each source is a named case.
    const result = await inspect(body);
    assert.ok(result.diagnostics.length, body);
    assert.equal(result.diagnostics[0]?.sourceId, entry, body);
    assert.equal(result.diagnostics[0]?.range.start.line, 2, body);
  }
  const defaultCall = await inspect("return arg;", "b", "arg=b()");
  assert.deepEqual(defaultCall.diagnostics, []);
  for (const alias of ["b", "setTimeout", "Function", "Infinity"]) {
    // eslint-disable-next-line no-await-in-loop -- Each source is a named case.
    const result = await inspect(`return (${alias})(arg,arg,0);`, alias);
    assert.deepEqual(result.diagnostics, [], alias);
  }
});

test("an outlined body declares every adapter that it calls", async () => {
  const probe = await registration("probe", 0);
  const module = { ...probe, trustedImporters: new Set([entry]) };
  // Line numbers are part of the emitted C, so blank lines move the cuts
  // that divide the body by a byte or more for each call.
  for (let lines = 0; lines < 100; lines += 1) {
    const source =
      `import {count} from "./probe.ffi.js";${"\n".repeat(lines)}\n` +
      `export function f() {\n${"count();\n".repeat(150)}}`;
    const inspected = inspectPrivateFfiEntry({ source, sourceId: entry }, "f");
    assert.deepEqual(inspected.diagnostics, []);
    // eslint-disable-next-line no-await-in-loop -- Each offset is one case.
    const graph = await buildModuleGraph(
      babelModuleFrontend,
      createFfiModuleLoader(new Map([[entry, sourceRecord(entry, source)]]), [
        module,
      ]),
      fileModuleResolver,
      entry,
    );
    assert.deepEqual(graph.diagnostics, []);
    const { diagnostics, mir } = compilePrivateFfiEntry(
      graph.graph!,
      [module],
      inspected.calls,
    );
    assert.deepEqual(diagnostics, []);
    const helpers = cBackend
      .emit(mir!)
      .source.split(/^(?=(?:static )?size_t \w+\()/mu)
      .filter((text) => text.includes("result = oseo_ffi_"));
    assert.ok(helpers.length > 1);
    for (const helper of helpers) {
      assert.match(
        helper.slice(0, helper.indexOf("result = oseo_ffi_")),
        /extern OseoResult oseo_ffi_/u,
        `${lines} blank lines`,
      );
    }
  }
});

const program = `
import {compare} from "./bytes.ffi.js";
import {record, count, reset} from "./probe.ffi.js";
const a = new ArrayBuffer(1);
const b = new ArrayBuffer(1);
const z = new ArrayBuffer(0);
const resizable = new ArrayBuffer(1, {maxByteLength: 2});
const shared = new SharedArrayBuffer(1);
const detached = new ArrayBuffer(1);
detached.transfer();
new Uint8Array(a)[0] = 7;
new Uint8Array(b)[0] = 8;
console.log(compare(a,b,1) < 0, compare(b,a,1) > 0, compare(a,a,1));
console.log(compare(z,z,0), reset() === undefined);
console.log(Object.is(record(7,a,1,a,-0), -0));
console.log(Number.isNaN(record(0,z,0,z,NaN)));
console.log(record(0,z,0,z,Infinity) === Infinity, count());
function error(f) {
  try { f(); return "returned"; } catch (e) { return e.name; }
}
let hooks = 0;
const object = {valueOf() { hooks++; return 1; }};
console.log(error(() => record(object,a,0,a,0)));
console.log(error(() => record(1.5,null,0,a,0)));
console.log(error(() => record(2147483648,a,0,a,0)));
console.log(error(() => record(-2147483649,a,0,a,0)));
console.log(error(() => record(0,shared,-1,a,0)));
console.log(error(() => record(0,resizable,0,a,0)));
console.log(error(() => record(0,detached,0,a,0)));
console.log(error(() => record(0,a,-1,null,0)));
console.log(error(() => record(0,a,0.5,a,0)));
console.log(error(() => record(0,a,9007199254740992,a,0)));
console.log(error(() => record(0,z,1,a,object)));
console.log(error(() => record(0,z,1,a,0)));
console.log(error(() => record(0,a,1,z,0)));
console.log(error(() => record()));
console.log(count(), hooks);
reset();
console.log(count());
`;

const expected = [
  "true true 0",
  "0 true",
  "true",
  "true",
  "true 3",
  "TypeError",
  "RangeError",
  "RangeError",
  "RangeError",
  "TypeError",
  "TypeError",
  "TypeError",
  "RangeError",
  "RangeError",
  "RangeError",
  "TypeError",
  "RangeError",
  "RangeError",
  "TypeError",
  "3 0",
  "0",
  "",
].join("\n");

test(
  "calls recorded C and target memcmp through the runtime archive",
  {
    skip: nativeTarget == null ? "requires a supported native host" : false,
  },
  async () => {
    const modules = await Promise.all([
      registration("bytes", 0),
      registration("probe", 1),
    ]);
    const loader = createFfiModuleLoader(
      new Map([[entry, sourceRecord(entry, program)]]),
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
    const input = compiled.mir!;
    const directory = await mkdtemp(join(tmpdir(), "ffi-sources-"));
    try {
      const assets: RuntimeAsset[] = [
        ...runtime.assets,
        { kind: "header", name: "probe.h", url: new URL("probe.h", fixtures) },
        { kind: "source", name: "probe.c", url: new URL("probe.c", fixtures) },
      ];
      assets.push(
        ...(await Promise.all(
          modules.map(async (module) => {
            const { name, source } = emitFfiAdapter(module, headers);
            const url = pathToFileURL(join(directory, name));
            await writeFile(url, source);
            return { name, url, kind: "source" as const };
          }),
        )),
      );
      const gc = { OSEO_GC_EVERY_SAFEPOINT: "1" };
      const variables = hostCcLane
        ? gc
        : nativeTarget!.operatingSystem === "linux"
          ? { ...gc, LD_DEBUG: "bindings" }
          : { ...gc, DYLD_PRINT_LIBRARIES: "1" };
      let linkedArchive: string | undefined;
      const observingHost: CompilerHost = {
        ...host,
        run(request) {
          if (request.args.includes("-o") && !request.args.includes("-c")) {
            linkedArchive = request.args.find((arg) => arg.endsWith(".a"));
          }
          return host.run(request);
        },
      };
      const options = {
        backend: cBackend,
        host: observingHost,
        input,
        toolchain: nativeToolchain,
        runtime: { getRuntimeInput: () => ({ ...runtime, assets }) },
      };
      await withNativeFixture(
        {
          ...options,
          operation: "execute",
          target: nativeTarget!,
          buildConfiguration: hostCcLane ? "checked" : "optimized",
          execution: { environment: { variables } },
        },
        (observed) => {
          assert.equal(observed.stdout, expected);
          if (!hostCcLane) {
            assert.ok(linkedArchive);
            const archive = execFileSync("nm", ["-A", "-g", linkedArchive], {
              encoding: "utf8",
              maxBuffer: 16 * 1024 * 1024,
            });
            assert.match(archive, /internal_ffi_0-.*\bU _?memcmp$/mu);
            for (const symbol of ["recorded", "result", "reset_calls"]) {
              assert.ok(
                archive
                  .split("\n")
                  .some(
                    (line) =>
                      line.includes("probe-") &&
                      line.match(/\bT /u) &&
                      (line.endsWith(" " + symbol) ||
                        line.endsWith(" _" + symbol)),
                  ),
              );
            }
          }
          if (!hostCcLane && nativeTarget!.operatingSystem === "linux") {
            const executableBinding = observed.stderr
              .split("\n")
              .find(
                (line) =>
                  line.includes(
                    "binding file " + observed.executablePath + " ",
                  ) && line.includes("symbol `memcmp'"),
              );
            assert.match(executableBinding ?? "", /to .*libc\.so\.6 .*GLIBC_/u);
          } else if (!hostCcLane) {
            const symbols = execFileSync(
              "nm",
              ["-m", observed.executablePath],
              { encoding: "utf8" },
            );
            assert.match(
              symbols,
              /^[ \t]*\(undefined\) external _memcmp \(from libSystem\)$/mu,
            );
            assert.match(observed.stderr, /libSystem\.B\.dylib/u);
          }
          assert.match(observed.emittedC, /extern OseoResult oseo_ffi_/u);
        },
      );
      if (!hostCcLane) {
        await withNativeFixture(
          {
            ...options,
            operation: "compile",
            target: describeTarget("linux-aarch64-musl"),
          },
          async (observed) => {
            const image = await readFile(observed.executablePath);
            assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
            assert.equal(image.readUInt16LE(18), 183);
            const symbols = elfSymbols(image);
            assert.ok(symbols.has("memcmp"));
            assert.equal(
              symbols.get("memcmp"),
              symbols.get("compiler_rt.memcmp"),
            );
            assert.ok(symbols.has("recorded"));
            for (let i = 0; i < image.readUInt16LE(56); i++) {
              const offset =
                Number(image.readBigUInt64LE(32)) + i * image.readUInt16LE(54);
              assert.ok(
                ![2, 3].includes(image.readUInt32LE(offset)),
                "Static AArch64 profile has no PT_DYNAMIC or PT_INTERP",
              );
            }
          },
        );
      }
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);

/** Read defined ELF64 symbols to identify the static memcmp provider. */

test(
  "compiles the expected prototype and rejects incompatible target headers",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const module = await registration("probe", 1);
    const directory = await mkdtemp(join(tmpdir(), "ffi-header-"));
    try {
      await Promise.all(
        runtime.assets
          .filter((a) => a.kind === "header")
          .map((a) => copyFile(a.url, join(directory, a.name))),
      );
      const adapter = emitFfiAdapter(module, headers);
      const source = join(directory, adapter.name);
      await writeFile(source, adapter.source);
      const environment = await host.captureEnvironment!(
        nativeToolchain.environment!,
      );
      const plan = nativeToolchain.createBuildPlan({
        generatedSourcePath: source,
        workingDirectory: directory,
        runtimeDirectory: directory,
        runtimeSourcePaths: [source],
        target: nativeTarget!,
        environment: environment ?? { variables: {} },
      });
      const header = await readFile(new URL("probe.h", fixtures), "utf8");
      for (const [replacement, status] of [
        ["int result(void);", 0],
        ["double result(void);", 1],
        ["int result();", 1],
        ["", 1],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- One header path.
        await writeFile(
          join(directory, "probe.h"),
          header.replace("int result(void);", replacement),
        );
        // eslint-disable-next-line no-await-in-loop -- Compile that revision.
        const observation = await host.run(plan.requests[0]!);
        assert.equal(
          observation.exitStatus === 0,
          status === 0,
          replacement + "\n" + observation.stderr,
        );
        if (status) assert.match(observation.stderr, /result|prototype/u);
      }
      await writeFile(join(directory, "probe.h"), header);
      const oldName = ffiAdapterName(module.abiVersion + "-old", 1, 0);
      const caller = join(directory, "stale.c");
      await writeFile(
        caller,
        [
          '#include "oseo_runtime.h"',
          `extern OseoResult ${oldName}(OseoContext *, const OseoValue *,`,
          "    size_t);",
          `int main(void) { return ${oldName}(NULL, NULL, 0).status; }`,
        ].join("\n"),
      );
      const stale = nativeToolchain.createBuildPlan({
        generatedSourcePath: caller,
        workingDirectory: directory,
        runtimeDirectory: directory,
        runtimeSourcePaths: [source],
        target: nativeTarget!,
        environment: environment ?? { variables: {} },
      });
      // Build the real adapter archive; the stale reference cannot select it.
      for (const request of stale.requests.slice(0, -1)) {
        // eslint-disable-next-line no-await-in-loop -- Archive follows compile.
        const result = await host.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const rejected = await host.run(stale.requests.at(-1)!);
      assert.notEqual(rejected.exitStatus, 0);
      assert.ok(rejected.stderr.includes(oldName), rejected.stderr);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);
