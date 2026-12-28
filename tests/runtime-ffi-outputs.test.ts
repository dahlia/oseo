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
import { statSync } from "node:fs";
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
  resolveFfiHeader,
  buildModuleGraph,
  compileModuleGraph,
  createFfiModuleLoader,
  type RegisteredFfiModule,
  describeTarget,
  ffiAdapterName,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { cBackend } from "../packages/backend-c/src/index.ts";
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
  new URL("fixtures/ffi-outputs/" + name, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();
const entryUrl = fixture("entry.ts");
function outputsRuntime(header: URL): RuntimeInputProvider {
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "outputs.h", url: header },
        { kind: "source", name: "outputs.c", url: fixture("outputs.c") },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "math.h",
          header: "math.h",
          url: fixture("math.ffi.d.ts"),
          trustedEntries: [entryUrl.href],
        },
        {
          kind: "ffi-adapter",
          moduleIndex: 1,
          name: "internal_ffi_1.c",
          logicalHeader: "outputs.h",
          header: "outputs.h",
          provider: "outputs.c",
          url: fixture("outputs.ffi.d.ts"),
          trustedEntries: [entryUrl.href],
        },
        {
          kind: "private-ffi-entry",
          url: entryUrl,
          name: "outputs_entry.c",
          exportName: "probe",
          symbol: "oseo_private_entry_ffi_outputs_probe",
        },
      ],
    }),
  };
}

async function driverSource() {
  const driver = await readFile(fixture("driver.c"), "utf8");
  return driver.replaceAll(
    "OUTPUT_ADAPTER",
    ffiAdapterName(original.abiVersion, 1, 0),
  );
}

const parse = (source: string) =>
  parseFfiDeclaration({ source, sourceId: "outputs.ffi.d.ts" });

test("outputs take C positions and require exact tuple types", async () => {
  const source = await readFile(fixture("outputs.ffi.d.ts"), "utf8");
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const parameters = parsed.declaration!.bindings[0]!.parameters;
  assert.deepEqual(parameters[0], {
    kind: "output",
    scalar: "int",
    rangeIndex: 1,
  });
  assert.deepEqual(parameters[1], {
    kind: "range",
    access: "out",
    pointer: "ubytes",
    lengthIndex: 3,
    exclusive: [1],
  });
  for (const [before, after] of [
    ["version 2", "version 1"],
    ["out int[b]", "out int[n]"],
    ["out int[b]", "out int[missing]"],
    ["out int[b]", "out double[b]"],
    ["out int[b]", "out void"],
    ["out ubytes", "in ubytes"],
    ["out uint64_t", "out uint64_t as safe"],
    ["-> status", "-> int"],
    ["-> int", "-> status"],
    ["mode: number", "mode: number, extra: bigint"],
    ["mode: number,", ""],
    ["[status: number] | ", ""],
    ["value: bigint", "value?: bigint"],
    ["[number, bigint]", "number[]"],
    ["[number, bigint]", "[bigint, number]"],
    ["[number, bigint]", "[number, ...bigint[]]"],
    ["[number, bigint]", "[number]"],
  ] as const) {
    const bad = parse(source.replace(before, after));
    assert.equal(bad.declaration, undefined, after);
    assert.ok(bad.diagnostics[0]!.range.start.line > 1);
  }
});

test("the inventory requires both status and length checks", async () => {
  const source = await readFile(fixture("outputs.ffi.d.ts"), "utf8");
  const runtime = outputsRuntime(fixture("outputs.h")).getRuntimeInput();
  const input = runtime.generatedInputs![1]!;
  assert.ok(input.kind === "ffi-adapter");
  const header = resolveFfiHeader("linux-x86_64-gnu", input, runtime.assets);
  assert.ok(header);
  for (const text of [
    source,
    source.replace("out int[b]", "out int"),
    source.replace("-> status", "-> int").replace("[status: number] | ", ""),
  ]) {
    const parsed = parse(text);
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(
      admitsFfiBinding(header, parsed.declaration!.bindings[0]!),
      text === source,
    );
  }
});

const consumer = `
import { frexp } from "./math.ffi.js";
import { write, pair, safePair, calls } from "./outputs.ffi.js";
let hooks = 0;
Array.prototype[Symbol.iterator] = function () { hooks++; throw 1; };
Object.defineProperty(Array.prototype, "0", {
  set() { hooks++; throw 2; }
});
function check(ok) { if (!ok) throw "bad outputs"; }
check(frexp.length === 1 && write.length === 3 && pair.length === 0);
const x = frexp(6);
const y = frexp(6, "ignored");
check(x !== y && Array.isArray(x) && x.length === 2);
check(x[0] === 0.75 && x[1] === 3 && y[0] === 0.75 && y[1] === 3);
x[0] = 4;
check(y[0] === 0.75 && Object.keys(y).join(",") === "0,1");
check(Object.is(frexp(-0)[0], -0) && frexp(-0)[1] === 0);
check(frexp(Infinity)[1] === 0 && Number.isNaN(frexp(NaN)[0]));
check(frexp(Number.MIN_VALUE)[1] === -1073);
const b = new ArrayBuffer(8);
for (let mode = 1; mode <= 2; mode++) {
  const r = write(b, 3, mode);
  check(r.length === 1 && r[0] === (mode === 1 ? -1 : 7));
  check(!(1 in r) && !(2 in r));
}
check(calls() === 2);
let refused = 0;
try { write(b, 9, 0); } catch (e) { if (e instanceof RangeError) refused++; }
try { write(b, 3); } catch (e) { if (e instanceof TypeError) refused++; }
check(refused === 2 && calls() === 2);
const ok = write(b, 3, 0);
check(ok.length === 3 && ok[0] === 0 && ok[1] === 3);
check(ok[2] === 18446744073709551615n && new Uint8Array(b)[2] === 10);
check(write(b, 0, 0)[1] === 0);
const p = pair();
check(p.length === 2 && Object.is(p[0], -0) && p[1] === -9223372036854775808n);
try { safePair(); } catch (e) { if (e instanceof RangeError) refused++; }
check(refused === 3 && calls() === 6 && hooks === 0);
console.log("outputs ok");
`;

/** Exercise ordinary module wrappers against the same prepared adapters. */
async function consumerSource() {
  const entry = fixture("trusted.js").href;
  const modules = await Promise.all(
    ["math", "outputs"].map(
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

function inspectProvider(path: string, executable: string, log: string) {
  const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 } as const;
  if (nativeTarget?.operatingSystem === "linux") {
    const versions = execFileSync(
      "readelf",
      ["-W", "--dyn-syms", "-V", path],
      options,
    );
    const index = /UND frexp@GLIBC_2\.2\.5 \((\d+)\)/u.exec(versions)?.[1];
    assert.ok(index);
    const math = versions.split("File: libm.so.6")[1]?.split("File:")[0];
    assert.ok(
      math
        ?.split("\n")
        .some(
          (line) =>
            line.includes("Name: GLIBC_2.2.5 ") &&
            line.trimEnd().endsWith("Version: " + index),
        ),
    );
    const binding = log
      .split("\n")
      .find(
        (line) =>
          line.includes("binding file " + executable + " ") &&
          line.includes("symbol `frexp'"),
      );
    assert.match(binding ?? "", /to .*\/libm\.so\.6 .*GLIBC_2\.2\.5/u);
  } else {
    const symbols = execFileSync("nm", ["-m", path], options);
    assert.match(
      symbols,
      /\(undefined\) external _frexp \(from libSystem\)$/mu,
    );
    assert.match(log, /libSystem\.B\.dylib/u);
  }
}

test(
  "structured outputs survive collection and allocation failure",
  { skip },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-outputs-"));
    try {
      const header = pathToFileURL(join(directory, "outputs.h"));
      await copyFile(fixture("outputs.h"), header);
      const runtime = outputsRuntime(header);
      const cache = concrete.cache!;
      const published: string[] = [];
      const compiled: string[] = [];
      let links = 0;
      let executable = "";
      const saved = join(directory, "cold");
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
            compiled.push(
              ...request.args.filter((arg) => /internal_ffi_\d\.c$/u.test(arg)),
            );
          }
          if (
            request.args.some((arg) => arg.endsWith(".a")) &&
            request.args.includes("-o")
          )
            links++;
          if (
            !hostCcLane &&
            links === 1 &&
            request.command.includes("/fixture-") &&
            !request.args.length
          ) {
            executable = request.command;
            await copyFile(executable, saved);
          }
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
      const adapter = prepared.assets.find(
        (a) => a.name === "internal_ffi_1.c",
      )!.contents;
      const [before, after] = adapter.split(/^.*_target\(&out0,.*$/mu);
      assert.match(before!, /int out0 = 0;/u);
      assert.match(before!, /uint64_t out2 = 0;/u);
      const [guarded, success] = after!.split("if (returned != 0) goto done;");
      assert.ok(success);
      const lengthGuard = /if \(returned == 0\) \{[^]*?\n    \}/u;
      const check = guarded!.match(lengthGuard)?.[0];
      assert.match(check ?? "", /out0 < 0 \|\| \(uint64_t\)out0 > s1/u);
      assert.doesNotMatch(check!, /out2/u);
      assert.doesNotMatch(guarded!.replace(lengthGuard, ""), /out[02]/u);
      const variables = hostCcLane
        ? {}
        : nativeTarget!.operatingSystem === "linux"
          ? { LD_DEBUG: "bindings" }
          : { DYLD_PRINT_LIBRARIES: "1" };
      const run = (source: string, trace = false) =>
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
              variables: trace
                ? { ...variables, OSEO_GC_EVERY_SAFEPOINT: "1" }
                : { OSEO_GC_EVERY_SAFEPOINT: "1" },
            },
          },
          runtime,
        );
      const cold = await run(driver, true);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.match(cold.stdout, /^swept [1-9]\d* allocations/mu);
      t.diagnostic(cold.stdout.trim());
      assert.equal(compiled.length, 2);
      assert.equal(published.length, 1);
      assert.ok(published[0]!.includes(prepared.archiveKey));
      if (!hostCcLane) {
        assert.ok(executable);
        inspectProvider(saved, executable, cold.stderr);
        const symbols = execFileSync("nm", ["-A", "-g", published[0]!], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });
        assert.match(symbols, /internal_ffi_0-.*\bU _?frexp$/mu);
        assert.match(symbols, /internal_ffi_1-.*\bU _?write_probe$/mu);
        assert.match(symbols, /outputs-.*\bT _?write_probe$/mu);
      }
      const warm = await run(await consumerSource());
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "outputs ok\n");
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
      const linked = await run(emitted.stdout);
      assert.equal(linked.stdout, "42\n", linked.stderr);
      assert.equal(compiled.length, 2);
      assert.equal(links, 3);
      await writeFile(header, (await readFile(header, "utf8")) + "\n");
      await assert.rejects(run(driver), /generated runtime input/u);
      assert.equal(links, 3);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "Zig supplies frexp to the static AArch64 link",
  { skip: crossSkip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo.a musl outputs-"));
    try {
      const target = describeTarget("linux-aarch64-musl");
      const prepared = await prepareNativeRuntime(
        concrete,
        nativeToolchain,
        target,
        outputsRuntime(fixture("outputs.h")),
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
      const requests = [...plan.requests];
      const link = requests.pop()!;
      for (const request of requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const result = await concrete.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const built = await concrete.run({ ...link, args: [...link.args, "-v"] });
      assert.equal(built.exitStatus, 0, built.stderr);
      const image = await readFile(plan.executablePath);
      assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
      assert.equal(image.readUInt16LE(18), 183);
      const symbols = elfSymbols(image);
      assert.ok(symbols.has(ffiAdapterName(original.abiVersion, 0, 0)));
      assert.ok(symbols.has("frexp") && symbols.has("write_probe"));
      // Zig cc does not forward --trace-symbol. Repeat its LLD invocation
      // with tracing and compare every loadable segment with the original.
      const invocation = built.stderr
        .split("\n")
        .find((line) => line.startsWith("ld.lld "));
      assert.ok(invocation, built.stderr);
      // Zig prints unquoted paths, including its cache directories.
      // After the output, this static link takes object files, archives
      // and single-word flags. Keep spaces inside each input path.
      const [flags, inputs] = invocation.split(` -o ${plan.executablePath} `);
      assert.ok(flags && inputs);
      const archive = plan.runtimeArchivePath!;
      const { variables } = prepared.toolchainEnvironment;
      const paths = [
        archive,
        variables.ZIG_GLOBAL_CACHE_DIR,
        variables.ZIG_LOCAL_CACHE_DIR,
        variables.XDG_CACHE_HOME,
        variables.HOME,
      ];
      const files: string[] = [];
      let path = "";
      for (const word of inputs.split(" ")) {
        if (!path && (word === "--as-needed" || word === "-L/")) {
          files.push(word);
          continue;
        }
        path = path ? path + " " + word : word;
        if (!/\.[oa]$/u.test(path)) continue;
        // A shorter prefix can itself be an unrelated existing file.
        if (paths.some((input) => input?.startsWith(path + " "))) continue;
        if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
        files.push(path);
        path = "";
      }
      assert.equal(path, "", "unrecognized Zig linker input");
      assert.ok(files.includes(archive));
      const traced = await concrete.run({
        ...link,
        args: [
          ...flags.split(" "),
          "-o",
          plan.executablePath,
          ...files,
          "--trace-symbol=frexp",
          "--trace-symbol=write_probe",
        ],
      });
      assert.equal(traced.exitStatus, 0, traced.stderr);
      const trace = traced.stdout + traced.stderr;
      assert.match(trace, /internal_ffi_0-.*: reference to frexp/u);
      assert.match(
        trace,
        /\/libzigc\.a\(.*\/zigc_zcu\.o\): definition of frexp/u,
      );
      assert.match(trace, /outputs-.*: definition of write_probe/u);
      const replay = await readFile(plan.executablePath);
      assert.equal(elfSymbols(replay).get("frexp"), symbols.get("frexp"));
      for (let i = 0; i < image.readUInt16LE(56); i++) {
        const entry =
          Number(image.readBigUInt64LE(32)) + i * image.readUInt16LE(54);
        const type = image.readUInt32LE(entry);
        assert.ok(type !== 2 && type !== 3, "no dynamic loader");
        if (type !== 1) continue;
        const start = Number(image.readBigUInt64LE(entry + 8));
        const end = start + Number(image.readBigUInt64LE(entry + 32));
        assert.ok(
          image.subarray(start, end).equals(replay.subarray(start, end)),
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
