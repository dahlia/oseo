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
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { cBackend } from "../packages/backend-c/src/index.ts";
import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  admitsFfiBinding,
  describeTarget,
  resolveFfiHeader,
  targetForExecutionHost,
  type CompilerHost,
  type FfiByteRange,
  type PrivateFfiAdapter,
  type ProcessRequest,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { withNativeFixture } from "../packages/testkit/src/index.ts";
import {
  rangesAdapter,
  rangesModule,
  withRangesProgram,
} from "./fixtures/ffi-bytes/program.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const fixtures = new URL("./fixtures/ffi-bytes/", import.meta.url);
const host =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();

const setup = `
import {
  callCount, exchange, fillOutput, invert, sameInput, sumInput,
  touchEmpty, touchTwoEmpty,
} from "./ranges.ffi.js";
function storage(length) {
  const buffer = new ArrayBuffer(length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < length; i++) bytes[i] = i + 1;
  return buffer;
}
function view(buffer, offset, length) {
  return new Uint8Array(buffer, offset, length);
}
function dump(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i++) text += (i ? " " : "") + bytes[i];
  return text;
}
// Reports the outcome with the number of provider calls it took.
function outcome(f) {
  const before = callCount();
  let result;
  try { result = String(f()); } catch (e) { result = e.name; }
  return result + "/" + (callCount() - before);
}
let hooks = 0;
const count = () => { hooks++; return 0; };
class Bytes extends Uint8Array {
  get length() { return count(); }
  get byteLength() { return count(); }
  get byteOffset() { return count(); }
  get buffer() { return count(); }
}
const s = storage(16);
const detached = storage(8);
const detachedView = view(detached, 2, 4);
const moved = detached.transfer();
const resizable = new ArrayBuffer(8, {maxByteLength: 16});
const fixed = resizable.transferToFixedLength();
const growable = new ArrayBuffer(8, {maxByteLength: 16});
const shared = new SharedArrayBuffer(8);
const growableShared = new SharedArrayBuffer(8, {maxByteLength: 16});
`;

/** Each expression runs in order against the storage the setup created. */
const cases: readonly (readonly [string, string])[] = [
  // Reads start at the view's offset and stop at the bound.
  ["outcome(() => sumInput(s, 16))", "136/1"],
  ["outcome(() => sumInput(s, 3))", "6/1"],
  ["outcome(() => sumInput(view(s, 8, 8), 4))", "42/1"],
  ["outcome(() => sumInput(view(s, 15, 1), 1))", "16/1"],
  ["outcome(() => sumInput(view(storage(24), 8, 16), 16))", "264/1"],
  ["outcome(() => sumInput(new Uint8Array(s), 16))", "136/1"],
  ["outcome(() => sumInput(moved, 8))", "36/1"],
  ["outcome(() => sumInput(fixed, 8))", "0/1"],
  // Writes leave the neighboring bytes alone.
  ["outcome(() => fillOutput(view(s, 4, 8), 6, 252))", "6/1"],
  ["dump(s)", "1 2 3 4 252 253 254 255 0 1 11 12 13 14 15 16"],
  ["outcome(() => invert(view(s, 6, 4), 3))", "undefined/1"],
  ["dump(s)", "1 2 3 4 252 253 1 0 255 1 11 12 13 14 15 16"],
  ["outcome(() => invert(s, 2))", "undefined/1"],
  ["dump(s)", "254 253 3 4 252 253 1 0 255 1 11 12 13 14 15 16"],
  // Views of one buffer may touch but not share a byte.
  [
    "outcome(() => exchange(2, view(s,2,2), view(s,4,2), view(s,6,2), 2))",
    "7/1",
  ],
  ["dump(s)", "254 253 3 4 8 11 164 166 255 1 11 12 13 14 15 16"],
  // The bounds decide, not the views they came from.
  ["outcome(() => exchange(1, s, view(s, 1, 15), view(s, 2, 14), 1))", "254/1"],
  ["dump(s)", "254 255 166 4 8 11 164 166 255 1 11 12 13 14 15 16"],
  [
    "outcome(() => exchange(3, view(s, 2, 4), view(s, 4, 2), storage(2), 2))",
    "RangeError/0",
  ],
  [
    "outcome(() => exchange(3, view(s, 4, 3), view(s, 3, 2), storage(2), 2))",
    "RangeError/0",
  ],
  [
    "outcome(() => exchange(3, view(s, 2, 4), storage(2), view(s, 4, 2), 2))",
    "RangeError/0",
  ],
  [
    "outcome(() => exchange(0, s, view(s, 2, 2), view(s, 3, 2), 2))",
    "RangeError/0",
  ],
  ["outcome(() => exchange(0, s, s, s, 1))", "RangeError/0"],
  [
    "outcome(() => exchange(1, s, new Uint8Array(s), moved, 1))",
    "RangeError/0",
  ],
  ["outcome(() => exchange(1, moved, s, s, 1))", "RangeError/0"],
  ["dump(s)", "254 255 166 4 8 11 164 166 255 1 11 12 13 14 15 16"],
  ["outcome(() => sameInput(s, s, 16))", "1/1"],
  ["outcome(() => sameInput(view(s, 4, 8), view(s, 6, 8), 8))", "0/1"],
  // An empty range conflicts with nothing and never exposes the storage.
  ["outcome(() => exchange(0, view(s, 2, 0), s, moved, 4))", "0/1"],
  ["outcome(() => exchange(4, s, view(s, 2, 0), s, 0))", "22/1"],
  ["outcome(() => touchEmpty(new ArrayBuffer(0), 0))", "90/1"],
  ["outcome(() => touchEmpty(s, 0))", "90/1"],
  ["outcome(() => touchEmpty(view(s, 3, 0), 0))", "90/1"],
  ["outcome(() => touchEmpty(view(s, 16, 0), 0))", "90/1"],
  ["outcome(() => touchTwoEmpty(s, s, 0))", "1/1"],
  ["outcome(() => sumInput(new Uint8Array(0), 0))", "0/1"],
  ["dump(s)", "1 4 7 10 8 11 164 166 255 1 11 12 13 14 15 16"],
  // The bound is checked against the view, not against its buffer.
  ["outcome(() => sumInput(view(s, 8, 4), 5))", "RangeError/0"],
  ["outcome(() => fillOutput(view(s, 0, 0), 1, 0))", "RangeError/0"],
  ["outcome(() => fillOutput(s, 17, 0))", "RangeError/0"],
  ["outcome(() => sumInput(view(s, 1, 15), 4294967296))", "RangeError/0"],
  ["outcome(() => sumInput(view(s, 1, 15), 4294967297))", "RangeError/0"],
  ["outcome(() => sumInput(view(s, 1, 15), 2 ** 53 - 1))", "RangeError/0"],
  ["outcome(() => sumInput(view(s, 1, 15), 2 ** 53))", "RangeError/0"],
  ["outcome(() => sumInput(view(s, 1, 15), 2 ** 64))", "RangeError/0"],
  ["outcome(() => sumInput(s, -1))", "RangeError/0"],
  ["outcome(() => sumInput(s, 0.5))", "RangeError/0"],
  ["outcome(() => sumInput(s, NaN))", "RangeError/0"],
  ["outcome(() => sumInput(s, 1n))", "TypeError/0"],
  // Storage another operation can move, resize, or share is refused.
  ...[
    "detached",
    "detachedView",
    "growable",
    "view(growable, 0, 4)",
    "new Uint8Array(growable)",
    "new Uint8Array(growable, 2)",
    "shared",
    "view(shared, 0, 4)",
    "growableShared",
    "new Uint8Array(growableShared)",
    "new DataView(s)",
    "new Uint16Array(s)",
    "new Int8Array(s)",
    "new Uint8ClampedArray(s)",
    "new Proxy(new Uint8Array(s), {})",
    "Object.create(new Uint8Array(s))",
    "[1, 2]",
    "'bytes'",
    "null",
    "undefined",
  ].flatMap((operand) =>
    [
      `outcome(() => sumInput(${operand}, 0))`,
      `outcome(() => fillOutput(${operand}, 0, 0))`,
      `outcome(() => invert(${operand}, 0))`,
    ].map((expression) => [expression, "TypeError/0"] as const),
  ),
  ["outcome(() => sumInput())", "TypeError/0"],
  // Every argument check runs in order before any bound.
  ["outcome(() => exchange(-1, null, s, s, 1))", "RangeError/0"],
  ["outcome(() => exchange(99, s, null, s, 1))", "TypeError/0"],
  ["outcome(() => exchange(99, s, s, s, null))", "TypeError/0"],
  // Replaceable accessors play no part.
  ["outcome(() => sumInput(new Bytes(storage(8), 2, 4), 4))", "18/1"],
  ["hooks", "0"],
];

test("the inventory pins the access, pointee, and bound", async () => {
  const { declaration } = await rangesModule();
  const url = new URL("ranges.ffi.d.ts", fixtures);
  const registration: PrivateFfiAdapter = {
    kind: "ffi-adapter",
    name: "internal_ffi_0.c",
    moduleIndex: 0,
    url,
    logicalHeader: "ranges.h",
    header: "ranges.h",
    provider: "ranges.c",
    trustedEntries: [],
  };
  const changes: readonly Partial<FfiByteRange>[] = [
    { access: "in" },
    { access: "out" },
    { access: "inout" },
    { pointer: "bytes" },
    { pointer: "ubytes" },
    { lengthIndex: 9 },
  ];
  for (const target of [
    "linux-x86_64-gnu",
    "linux-aarch64-musl",
    "macos-aarch64",
  ] as const) {
    const header = resolveFfiHeader(target, registration, [
      { kind: "header", name: "ranges.h", url },
      { kind: "source", name: "ranges.c", url },
    ])!;
    for (const binding of declaration.bindings) {
      assert.ok(admitsFfiBinding(header, binding), binding.symbol);
      for (const [index, range] of binding.parameters.entries()) {
        if (range.kind !== "range") continue;
        for (const change of changes) {
          const changed: FfiByteRange = { ...range, ...change };
          const parameters = binding.parameters.with(index, changed);
          const same: boolean =
            changed.access === range.access &&
            changed.pointer === range.pointer &&
            changed.lengthIndex === range.lengthIndex;
          assert.equal(
            admitsFfiBinding(header, { ...binding, parameters }),
            same,
            `${binding.symbol} ${JSON.stringify(change)}`,
          );
        }
      }
    }
  }
});

test("no data address exists before the provider call", async () => {
  const adapters = rangesAdapter(await rangesModule())
    .split(/^OseoResult /mu)
    .slice(1);
  assert.equal(adapters.length, 10);
  for (const adapter of adapters) {
    const [before, after, ...rest] = adapter.split(/^.*_target\(.*$/mu);
    assert.ok(before != null && after != null && rest.length === 0);
    assert.doesNotMatch(before + after, /->data/u);
    // The only collection precedes the first look at a buffer.
    const [, checked] = before.split("oseo_collect(context);");
    assert.ok(checked != null);
    assert.doesNotMatch(checked, /oseo_(?!undefined)\w+\(|alloc/u);
    if (/OseoArrayBuffer/u.test(adapter)) {
      assert.match(adapter, /^.*_target\(.*->data \+ o\d+ : &e\d+/mu);
    }
  }
});

test(
  "borrows byte ranges by access mode under forced collection",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const source =
      setup + cases.map(([text]) => `console.log(${text});`).join("\n");
    await withRangesProgram(source, async (input, runtime) => {
      const base = {
        backend: cBackend,
        host,
        input,
        runtime,
        toolchain: nativeToolchain,
      };
      for (const buildConfiguration of hostCcLane
        ? (["checked"] as const)
        : (["checked", "optimized"] as const)) {
        for (const variables of [{}, { OSEO_GC_EVERY_SAFEPOINT: "1" }]) {
          // eslint-disable-next-line no-await-in-loop -- Ordered builds.
          await withNativeFixture(
            {
              ...base,
              buildConfiguration,
              execution: { environment: { variables } },
              operation: "execute",
              target: nativeTarget!,
            },
            (observed) => {
              assert.equal(observed.exitStatus, 0, observed.stderr);
              const lines = observed.stdout.trimEnd().split("\n");
              assert.deepEqual(
                cases.map(([text], index) => [text, lines[index]]),
                cases,
              );
              assert.equal(lines.length, cases.length);
            },
          );
        }
      }
    });
  },
);

test(
  "the header must agree with the access mode and the pointee",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "ffi-bytes-header-"));
    try {
      await Promise.all(
        defaultComponents.runtime
          .getRuntimeInput()
          .assets.filter((asset) => asset.kind === "header")
          .map((asset) => copyFile(asset.url, join(directory, asset.name))),
      );
      const source = join(directory, "internal_ffi_0.c");
      await writeFile(source, rangesAdapter(await rangesModule()));
      const environment = await host.captureEnvironment!(
        nativeToolchain.environment!,
      );
      const plan = nativeToolchain.createBuildPlan({
        environment: environment ?? { variables: {} },
        generatedSourcePath: source,
        runtimeDirectory: directory,
        runtimeSourcePaths: [source],
        target: nativeTarget!,
        workingDirectory: directory,
      });
      const header = await readFile(new URL("ranges.h", fixtures), "utf8");
      for (const [prototype, replacement, accepted] of [
        ["void *output,", "void *output,", true],
        ["void *output,", "void *restrict output,", true],
        ["void *output,", "const void *output,", false],
        ["void *output,", "unsigned char *output,", false],
        ["const unsigned char *input,", "unsigned char *input,", false],
        ["const unsigned char *input,", "const char *input,", false],
        ["unsigned char *bytes,", "void *bytes,", false],
        ["unsigned char *bytes,", "volatile unsigned char *bytes,", false],
      ] as const) {
        const text = header.replace(prototype, replacement);
        assert.ok(header.includes(prototype), prototype);
        // eslint-disable-next-line no-await-in-loop -- One header path.
        await writeFile(join(directory, "ranges.h"), text);
        // eslint-disable-next-line no-await-in-loop -- Compile that revision.
        const observed = await host.run(plan.requests[0]!);
        assert.equal(
          observed.exitStatus === 0,
          accepted,
          `${replacement}\n${observed.stderr}`,
        );
      }
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);

/* eslint-disable no-await-in-loop -- Input mutations and builds are ordered. */
test(
  "byte range adapters reuse and guard one prepared archive",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "ffi-bytes-archive-"));
    const url = (name: string) => pathToFileURL(join(directory, name));
    const requests: ProcessRequest[] = [];
    const published: string[] = [];
    const recording: CompilerHost = {
      ...host,
      cache: {
        ...host.cache!,
        async getDirectory(name) {
          const path = join(directory, "cache", name);
          await mkdir(path, { recursive: true });
          return path;
        },
        async publishFile(source, destination) {
          await host.cache!.publishFile(source, destination);
          published.push(destination);
        },
      },
      run(request) {
        requests.push(request);
        return host.run(request);
      },
    };
    const inputs = ["ranges.ffi.d.ts", "ranges.h", "ranges.c", "entry.ts"];
    const compiles = (name: string) =>
      requests.some((r) => r.args.some((arg) => arg.endsWith(name)));
    try {
      for (const name of inputs) {
        await copyFile(new URL(name, fixtures), url(name));
      }
      const original = defaultComponents.runtime.getRuntimeInput();
      const runtime: RuntimeInputProvider = {
        getRuntimeInput: () => ({
          ...original,
          assets: [
            ...original.assets,
            { kind: "source", name: "ranges.c", url: url("ranges.c") },
            { kind: "header", name: "ranges.h", url: url("ranges.h") },
          ],
          generatedInputs: [
            {
              kind: "ffi-adapter",
              name: "internal_ffi_0.c",
              moduleIndex: 0,
              url: url("ranges.ffi.d.ts"),
              logicalHeader: "ranges.h",
              header: "ranges.h",
              provider: "ranges.c",
              trustedEntries: [url("entry.ts").href],
            },
            {
              kind: "private-ffi-entry",
              name: "ranges_entry.c",
              url: url("entry.ts"),
              exportName: "ranges",
              symbol: "oseo_private_entry_ffi_bytes_ranges",
            },
          ],
        }),
      };
      const prepare = () =>
        prepareNativeRuntime(
          recording,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
      const prepared = await prepare();
      const driver = await readFile(new URL("driver.c", fixtures), "utf8");
      const run = (source = driver) =>
        runNativeUnits(
          {
            prebuiltObjectPaths: [],
            sources: [{ source, sourceName: "driver.c" }],
          },
          "driver.c",
          recording,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          runtime,
        );
      const cold = await run();
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(cold.stdout, "byte ranges ok\n");
      assert.ok(compiles("internal_ffi_0.c"));
      assert.equal(published.length, 1);
      requests.length = 0;
      const warm = await run();
      assert.equal(warm.stdout, "byte ranges ok\n", warm.stderr);
      assert.ok(!compiles("internal_ffi_0.c"));

      const program = join(directory, "main.js");
      await writeFile(program, "console.log(42);");
      const cli = (args: readonly string[]) =>
        runNativeCli(
          { args, version: "0.0.0" },
          recording,
          undefined,
          undefined,
          { runtime },
        );
      const emitted = await cli(["build", "--emit-c", program]);
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.doesNotMatch(emitted.stdout, /oseo_ffi_|oseo_private_entry_/u);
      assert.equal((await run(emitted.stdout)).stdout, "42\n");

      if (!hostCcLane) {
        const cross = describeTarget("linux-aarch64-musl");
        const output = join(directory, "cross");
        const linked = join(directory, "cross-driver");
        const built = await cli([
          "build",
          program,
          "--target",
          cross.name,
          "--build-config",
          "optimized",
          "-o",
          output,
        ]);
        assert.equal(built.exitStatus, 0, built.stderr);
        const assets = await prepareNativeRuntime(
          recording,
          nativeToolchain,
          cross,
          runtime,
          "optimized",
        );
        const archive = published.at(-1)!;
        assert.ok(archive.includes(assets.archiveKey));
        await mkdir(linked);
        for (const asset of assets.assets) {
          if (asset.kind !== "header") continue;
          await writeFile(join(linked, asset.name), asset.contents);
        }
        await writeFile(join(linked, "driver.c"), driver);
        const plan = nativeToolchain.createBuildPlan({
          buildConfiguration: "optimized",
          compilerPath: assets.compilerPath,
          environment: assets.toolchainEnvironment,
          generatedSourcePath: join(linked, "driver.c"),
          prebuiltRuntimeArchivePath: archive,
          runtimeDirectory: linked,
          runtimeSourcePaths: [],
          target: cross,
          workingDirectory: linked,
        });
        for (const request of plan.requests) {
          const observed = await host.run(request);
          assert.equal(observed.exitStatus, 0, observed.stderr);
        }
        const image = await readFile(plan.executablePath);
        assert.equal(image.readUInt16LE(18), 183);
        const symbols = elfSymbols(image);
        assert.ok(symbols.has("fill_output") && symbols.has("exchange"));
        for (let i = 0; i < image.readUInt16LE(56); i++) {
          const offset =
            Number(image.readBigUInt64LE(32)) + i * image.readUInt16LE(54);
          assert.ok(
            ![2, 3].includes(image.readUInt32LE(offset)),
            "Static AArch64 profile has no PT_DYNAMIC or PT_INTERP",
          );
        }
      }

      requests.length = 0;
      for (const name of inputs) {
        const old = await readFile(url(name), "utf8");
        await writeFile(url(name), old + "\n");
        await assert.rejects(run(), /generated runtime input/u);
        assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
        await writeFile(url(name), old);
      }
      // Another access mode is a prototype the inventory does not list.
      const declaration = await readFile(url("ranges.ffi.d.ts"), "utf8");
      const edited = declaration.replace("(out bytes", "(inout bytes");
      assert.notEqual(edited, declaration);
      await writeFile(url("ranges.ffi.d.ts"), edited);
      await assert.rejects(run(), /generated runtime input/u);
      await assert.rejects(prepare(), /provider, or prototype/u);
      await writeFile(url("ranges.ffi.d.ts"), declaration);
      assert.ok(!requests.some((r) => r.args.includes("-o")));
      assert.equal((await prepare()).archiveKey, prepared.archiveKey);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  },
);
