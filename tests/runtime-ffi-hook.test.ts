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
import { ffiHookName } from "../packages/backend-c/src/index.ts";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type FfiHookContract,
  type GeneratedRuntimeInput,
  type RegisteredFfiCapability,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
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
  new URL(`./fixtures/ffi-hook/${name}`, import.meta.url);
const leaseFixture = (name: string) =>
  new URL(`./fixtures/ffi-lease/${name}`, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();

const contracts = {
  text: {
    values: 2,
    lease: { access: "inout", width: 8 },
    result: { kind: "status", failures: 3 },
  },
  limbs: {
    values: 1,
    lease: { access: "in", width: 32 },
    result: { kind: "value" },
  },
  digits: {
    values: 1,
    lease: { access: "out", width: 8 },
    result: { kind: "status", failures: 1 },
  },
  convert: { values: 1, result: { kind: "number" } },
} as const satisfies Readonly<Record<string, FfiHookContract>>;
type HookName = keyof typeof contracts;
const names = ["text", "limbs", "digits", "convert"] as const;

interface Workspace {
  readonly directory: string;
  readonly runtime: RuntimeInputProvider;
  /** Contracts of the next preparation. Absent ones drop their adapter. */
  readonly registered: Partial<Record<HookName, FfiHookContract>>;
  readonly leases: (readonly [8 | 32, readonly HookName[]])[];
}

async function withWorkspace(
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-hook-"));
  const url = (name: string) => pathToFileURL(join(directory, name));
  const entryUrl = (name: HookName) => url(`${name}.ts`);
  const registered: Workspace["registered"] = { ...contracts };
  const leases: Workspace["leases"] = [
    [8, ["text", "digits"]],
    [32, ["limbs"]],
  ];
  // Nothing in a collection calls out, so a probe has to be put there.
  const collector = original.assets.find(
    (asset) => asset.name === "runtime_memory.c",
  )!;
  const opening = "static void collect(OseoContext *context) {\n";
  const source = await readFile(collector.url, "utf8");
  assert.equal(source.split(opening).length, 2);
  await writeFile(
    url("runtime_memory.c"),
    source.replace(
      opening,
      "extern void (*hook_collection_probe)(OseoContext *);\n" +
        opening +
        "    if (hook_collection_probe) hook_collection_probe(context);\n",
    ),
  );
  const runtime: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets.map((asset) =>
          asset === collector
            ? { ...asset, url: url("runtime_memory.c") }
            : asset,
        ),
        {
          kind: "header",
          name: "lease_probe.h",
          url: leaseFixture("lease_probe.h"),
        },
        {
          kind: "source",
          name: "lease_probe.c",
          url: leaseFixture("lease_probe.c"),
        },
        { kind: "header", name: "hook_site.h", url: url("hook_site.h") },
        { kind: "source", name: "hook_site.c", url: url("hook_site.c") },
      ],
      privateIntrinsicModule: {
        canonicalId: "oseo:private/lease",
        trustedImporters: (["text", "limbs", "digits"] as const).map(
          (name) => entryUrl(name).href,
        ),
      },
      ffiCapabilities: [
        ...leases.map(([width, importers]): RegisteredFfiCapability => ({
          id: `scratch${width}`,
          capability: { kind: "lease", width },
          trustedEntries: importers.map((name) => entryUrl(name).href),
        })),
        ...names.map((name): RegisteredFfiCapability => ({
          id: `${name}_hook`,
          capability: {
            kind: "hook",
            site: { source: "hook_site.c", name },
            ...(registered[name] && { contract: registered[name] }),
          },
          trustedEntries: [entryUrl(name).href],
          nativeInputs: ["runtime_ffi_hook.c"],
        })),
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          name: "internal_ffi_0.c",
          url: url("lease.ffi.d.ts"),
          moduleIndex: 0,
          logicalHeader: "lease_probe.h",
          header: "lease_probe.h",
          provider: "lease_probe.c",
          trustedEntries: [entryUrl("text").href, entryUrl("limbs").href],
        },
        ...names.map((name): GeneratedRuntimeInput => ({
          kind: "private-ffi-entry",
          name: `${name}.c`,
          url: entryUrl(name),
          exportName: name,
          symbol: `oseo_private_entry_ffi_hook_${name}`,
        })),
      ],
    }),
  };
  try {
    await writeFile(
      url("lease.ffi.d.ts"),
      await readFile(leaseFixture("lease.ffi.d.ts")),
    );
    await Promise.all(
      ["hook_site.h", "hook_site.c"].map(async (name) =>
        writeFile(url(name), await readFile(fixture(name))),
      ),
    );
    await Promise.all(
      names.map(async (name) =>
        writeFile(entryUrl(name), await readFile(fixture(`${name}.ts.txt`))),
      ),
    );
    await body({ directory, runtime, registered, leases });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test(
  "a hook must agree with its entry's grants and parameters",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, runtime, registered, leases }) => {
      const prepare = () =>
        prepareNativeRuntime(
          compilerHost,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
      const convert = join(directory, "convert.ts");
      const source = await readFile(convert, "utf8");
      const unit = async () =>
        (await prepare()).assets.find((asset) => asset.name === "convert.c")!
          .contents;
      const name = ffiHookName(original.abiVersion, "convert_hook");
      assert.ok((await unit()).includes(`OseoHookResult ${name}(`));
      // A site without a contract gets no adapter and no declaration.
      delete registered.convert;
      const bare = await unit();
      assert.ok(!bare.includes("OseoHookResult"));
      assert.match(bare, /ffi capability convert_hook registration/u);
      registered.convert = { ...contracts.convert, values: 2 };
      await assert.rejects(prepare(), /does not match its entry's param/u);
      registered.convert = contracts.convert;
      await writeFile(
        convert,
        source.replace("convert(value)", "convert(value, more)"),
      );
      await assert.rejects(prepare(), /does not match its entry's param/u);
      await writeFile(convert, source);
      registered.limbs = {
        ...contracts.limbs,
        lease: { access: "in", width: 16 },
      };
      await assert.rejects(prepare(), /no grant for/u);
      registered.limbs = contracts.limbs;
      // Without any lease grant the entry cannot import the opener.
      leases[0] = [8, ["text"]];
      await assert.rejects(prepare(), /own parameters and locals|no grant/u);
    });
  },
);

test(
  "a hook enters its private entry from a native site, cold and warm",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, runtime, registered }) => {
      const cache = compilerHost.cache!;
      let sites = 0;
      let requests = 0;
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
          requests++;
          if (
            request.args.includes("-c") &&
            request.args.some((part) => part.endsWith("hook_site.c"))
          ) {
            sites++;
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
      let prepared = await prepare();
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
      const driver = await readFile(fixture("driver.c"), "utf8");
      const cold = await run(driver, true);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      const warm = await run(driver);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      // Slot and allocation costs do not depend on when collections run.
      assert.equal(cold.stdout, warm.stdout);
      assert.match(
        warm.stdout,
        /^hook slots \d+\nhook allocations \d+\nhook ok\n$/u,
      );
      assert.equal(sites, 1);

      const program = join(directory, "user.js");
      await writeFile(program, "console.log([3, 1, 2].sort().join());\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.doesNotMatch(emitted.stdout, /oseo_ffi_site_|_hconvert/u);
      const standalone = await run(emitted.stdout, true);
      assert.equal(standalone.stdout, "1,2,3\n", standalone.stderr);
      assert.equal(sites, 1);

      const issued = requests;
      registered.text = {
        ...contracts.text,
        result: { kind: "status", failures: 4 },
      };
      await assert.rejects(run(driver), /capability registration/iu);
      registered.text = contracts.text;
      const site = join(directory, "hook_site.c");
      const siteSource = await readFile(site, "utf8");
      await writeFile(site, siteSource + "\n");
      await assert.rejects(run(driver), /native input/iu);
      await writeFile(site, siteSource);
      assert.equal(requests, issued);

      // A site that no contract covers does not link.
      const { archiveKey } = prepared;
      delete registered.convert;
      prepared = await prepare();
      assert.notEqual(prepared.archiveKey, archiveKey);
      const unregistered = await run(driver);
      assert.notEqual(unregistered.exitStatus, 0);
      assert.match(unregistered.stderr, /oseo_ffi_site_convert|toolchain/u);
    });
  },
);

test(
  "a hook cross-links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    await withWorkspace(async ({ directory, runtime }) => {
      const target = describeTarget("linux-aarch64-musl");
      const prepared = await prepareNativeRuntime(
        compilerHost,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      const work = join(directory, "cross");
      await mkdir(work);
      const generatedSourcePath = join(work, "driver.c");
      await writeFile(generatedSourcePath, await readFile(fixture("driver.c")));
      await Promise.all(
        prepared.assets.map((asset) =>
          writeFile(join(work, asset.name), asset.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: nativeBuildConfiguration,
        workingDirectory: work,
        generatedSourcePath,
        runtimeDirectory: work,
        runtimeSourcePaths: prepared.assets
          .filter((asset) => asset.kind === "source")
          .map((asset) => join(work, asset.name)),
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
      for (const name of names) {
        assert.ok(symbols.has(`oseo_ffi_site_${name}`));
      }
      assert.ok(symbols.has(ffiHookName(original.abiVersion, "text_hook")));
    });
  },
);
