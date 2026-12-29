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
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  ffiAdapterName,
  type FfiScalarBits,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const compilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const nativeTarget = targetForExecutionHost(compilerHost.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;

const fixture = (name: string) =>
  new URL(`./fixtures/ffi-lease/${name}`, import.meta.url);
const declaration = await readFile(fixture("lease.ffi.d.ts"), "utf8");
const parse = (source: string) =>
  parseFfiDeclaration({ sourceId: "lease.ffi.d.ts", source });

test("only version 2 leases with a known count and int result", () => {
  assert.deepEqual(parse(declaration).diagnostics, []);
  for (const source of [
    declaration.replace("version 2", "version 1"),
    declaration.replace("u8", "u9"),
    declaration.replace("Lease", "Lease<number>"),
    declaration.replace("Lease", "number"),
    declaration.replace("u8[n]", "u8[data]"),
    declaration.replace("size_t", "int"),
    declaration.replace("-> int", "-> double"),
    declaration.replace("inout", "other"),
  ]) {
    assert.equal(parse(source).declaration, undefined, source);
  }
});

interface Workspace {
  readonly directory: string;
  readonly declarationPath: string;
  readonly program: string;
  readonly runtime: RuntimeInputProvider;
  readonly driverSource: string;
  readonly adapter: string;
  readonly widths: FfiScalarBits[];
}

async function withWorkspace(
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-lease-"));
  const url = (name: string) => pathToFileURL(join(directory, name));
  const declarationPath = join(directory, "lease.ffi.d.ts");
  const program = join(directory, "user.js");
  const original = cRuntimeProvider.getRuntimeInput();
  const adapter = ffiAdapterName(original.abiVersion, 0, 0);
  const widths: FfiScalarBits[] = [8, 16, 32, 64];
  const primary = url("entry.ts");
  const secondary = url("other.ts");
  const trustedEntries = [primary.href, secondary.href];
  const runtime: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        {
          kind: "header",
          name: "lease_probe.h",
          url: fixture("lease_probe.h"),
        },
        {
          kind: "source",
          name: "lease_probe.c",
          url: fixture("lease_probe.c"),
        },
      ],
      privateIntrinsicModule: {
        canonicalId: "oseo:private/lease",
        trustedImporters: trustedEntries,
      },
      ffiCapabilities: widths.map((width) => ({
        id: `scratch${width}`,
        capability: { kind: "lease", width },
        trustedEntries: width === 16 ? trustedEntries : [primary.href],
        nativeInputs: ["runtime_private_lease.h", "runtime_ffi_lease.c"],
      })),
      generatedInputs: [
        {
          kind: "ffi-adapter",
          name: "internal_ffi_0.c",
          url: url("lease.ffi.d.ts"),
          moduleIndex: 0,
          logicalHeader: "lease_probe.h",
          header: "lease_probe.h",
          provider: "lease_probe.c",
          trustedEntries,
        },
        {
          kind: "private-ffi-entry",
          name: "entry.c",
          url: primary,
          exportName: "probe",
          symbol: "oseo_private_entry_ffi_lease_probe",
        },
        {
          kind: "private-ffi-entry",
          name: "other.c",
          url: secondary,
          exportName: "other",
          symbol: "oseo_private_entry_ffi_lease_other",
        },
      ],
    }),
  };
  try {
    await writeFile(declarationPath, declaration);
    await writeFile(primary, await readFile(fixture("entry.ts.txt")));
    await writeFile(
      secondary,
      `import { acquireU16 } from "oseo:private/lease";
       export function other() { return acquireU16(0); }`,
    );
    await body({
      directory,
      declarationPath,
      program,
      runtime,
      adapter,
      driverSource: await readFile(fixture("driver.c"), "utf8"),
      widths,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test(
  "lease grants cover constructors and adapter calls",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, runtime, widths }) => {
      const prepare = () =>
        prepareNativeRuntime(
          compilerHost,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
      // Both entries may import the adapter. Only the primary has a
      // byte grant. Pooling their grants would admit both calls below.
      await prepare();
      const other = join(directory, "other.ts");
      const original = await readFile(other, "utf8");
      await writeFile(other, original.replaceAll("acquireU16", "acquireU8"));
      await assert.rejects(prepare(), /own parameters and locals/u);
      await writeFile(
        other,
        `import { shift } from "./lease.ffi.js";
         export function other(token) { return shift(token, 0, 0); }`,
      );
      await assert.rejects(prepare(), /own parameters and locals/u);
      await writeFile(other, original);
      widths.pop();
      await assert.rejects(prepare(), /own parameters and locals/u);
      widths.shift();
      await writeFile(
        join(directory, "entry.ts"),
        `
      import { shift } from "./lease.ffi.js";
      export function probe(token) { return shift(token, 0, 0); }
    `,
      );
      await assert.rejects(prepare(), /own parameters and locals/u);
    });
  },
);

test(
  "the scratch lease links cold and warm and reads through GC",
  { skip },
  async () => {
    await withWorkspace(async (workspace) => {
      const { directory, declarationPath, runtime, driverSource, program } =
        workspace;
      const cache = compilerHost.cache!;
      const adapterCompilations: string[] = [];
      let builds = 0;
      const host: CompilerHost = {
        ...compilerHost,
        cache: {
          ...cache,
          async getDirectory(name) {
            const path = join(directory, "cache", name);
            await mkdir(path, { recursive: true });
            return path;
          },
        },
        run(request) {
          if (request.args.includes("-o")) builds++;
          if (request.args.includes("-c")) {
            adapterCompilations.push(
              ...request.args.filter((part) =>
                part.endsWith("internal_ffi_0.c"),
              ),
            );
          }
          return compilerHost.run(request);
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
      const run = (source: string, forceCollection = false) =>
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
          forceCollection
            ? {
                args: [],
                environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
              }
            : undefined,
          runtime,
        );

      const entry = prepared.assets.find((asset) => asset.name === "entry.c");
      assert.ok(entry);
      assert.match(entry.contents, /oseo_tail_call\(context,/u);
      assert.equal(
        entry.contents.match(/oseo_private_lease_release\(/gu)?.length,
        1,
      );
      const cold = await run(driverSource, true);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(cold.stdout, "lease ok\n");
      assert.equal(adapterCompilations.length, 1);
      const warm = await run(driverSource);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "lease ok\n");
      assert.equal(adapterCompilations.length, 1);

      await writeFile(program, "console.log(encodeURIComponent('a b'));\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      const standalone = await run(emitted.stdout);
      assert.equal(standalone.exitStatus, 0, standalone.stderr);
      assert.equal(standalone.stdout, "a%20b\n");
      assert.equal(adapterCompilations.length, 1);

      const before = builds;
      workspace.widths.pop();
      await assert.rejects(run(driverSource), /capability registration/iu);
      assert.equal(builds, before);
      workspace.widths.push(64);
      await writeFile(declarationPath, declaration + "\n");
      await assert.rejects(run(driverSource), /generated runtime input/iu);
      assert.equal(builds, before);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    });
  },
);

test(
  "the scratch lease cross-links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    await withWorkspace(
      async ({ directory, runtime, driverSource, adapter }) => {
        const target = describeTarget("linux-aarch64-musl");
        const prepared = await prepareNativeRuntime(
          compilerHost,
          nativeToolchain,
          target,
          runtime,
          nativeBuildConfiguration,
        );
        const generatedSourcePath = join(directory, "driver.c");
        await writeFile(generatedSourcePath, driverSource);
        await Promise.all(
          prepared.assets.map((asset) =>
            writeFile(join(directory, asset.name), asset.contents),
          ),
        );
        const plan = nativeToolchain.createBuildPlan({
          buildConfiguration: nativeBuildConfiguration,
          workingDirectory: directory,
          generatedSourcePath,
          runtimeDirectory: directory,
          runtimeSourcePaths: prepared.assets
            .filter((asset) => asset.kind === "source")
            .map((asset) => join(directory, asset.name)),
          target,
        });
        for (const request of plan.requests) {
          // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
          const result = await compilerHost.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
        }
        const image = await readFile(plan.executablePath);
        assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
        assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
        const tableOffset = Number(image.readBigUInt64LE(32));
        for (let i = 0; i < image.readUInt16LE(56); i++) {
          const type = image.readUInt32LE(
            tableOffset + i * image.readUInt16LE(54),
          );
          assert.notEqual(type, 2, "no PT_DYNAMIC");
          assert.notEqual(type, 3, "no PT_INTERP");
        }
        const symbols = elfSymbols(image);
        assert.ok(symbols.has(adapter));
        assert.ok(symbols.has("lease_shift"));
      },
    );
  },
);
