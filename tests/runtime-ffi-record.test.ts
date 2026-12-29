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
  targetForExecutionHost,
  type CompilerHost,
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
  new URL(`./fixtures/ffi-record/${name}`, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();
const names = ["visit", "wide", "both"] as const;

interface Workspace {
  readonly directory: string;
  /** Edited by a test before it prepares the runtime again. */
  readonly capabilities: RegisteredFfiCapability[];
  readonly runtime: RuntimeInputProvider;
}

async function withWorkspace(
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-record-"));
  const url = (name: string) => pathToFileURL(join(directory, name));
  const entryUrl = (name: (typeof names)[number]) => url(`${name}.ts`);
  const hook = (
    name: (typeof names)[number],
    values: number,
  ): RegisteredFfiCapability => ({
    id: `${name}_hook`,
    capability: {
      kind: "hook",
      site: { source: "record_site.c", name },
      contract: { values, result: { kind: "value" } },
    },
    trustedEntries: [entryUrl(name).href],
  });
  const capabilities: RegisteredFfiCapability[] = [
    {
      id: "fields",
      capability: { kind: "record", slots: ["key", "value", "callable"] },
      trustedEntries: [entryUrl("visit").href],
    },
    {
      id: "wide",
      capability: {
        kind: "record",
        slots: Array.from({ length: 64 }, () => "value" as const),
      },
      trustedEntries: [entryUrl("wide").href],
    },
    {
      id: "pair",
      capability: { kind: "record", slots: ["value"] },
      trustedEntries: [entryUrl("both").href],
    },
    {
      id: "scratch",
      capability: { kind: "lease", width: 8 },
      trustedEntries: [entryUrl("both").href],
    },
    hook("visit", 3),
    hook("wide", 2),
    {
      ...hook("both", 2),
      capability: {
        kind: "hook",
        site: { source: "record_site.c", name: "both" },
        contract: {
          values: 2,
          lease: { access: "in", width: 8 },
          result: { kind: "value" },
        },
      },
    },
  ];
  const runtime: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "record_site.h", url: url("record_site.h") },
        { kind: "source", name: "record_site.c", url: url("record_site.c") },
      ],
      privateIntrinsicModule: [
        {
          canonicalId: "oseo:private/record",
          trustedImporters: names.map((name) => entryUrl(name).href),
        },
        {
          canonicalId: "oseo:private/lease",
          trustedImporters: [entryUrl("both").href],
        },
      ],
      ffiCapabilities: [...capabilities],
      generatedInputs: names.map((name): GeneratedRuntimeInput => ({
        kind: "private-ffi-entry",
        name: `${name}.c`,
        url: entryUrl(name),
        exportName: name,
        symbol: `oseo_private_entry_ffi_record_${name}`,
      })),
    }),
  };
  try {
    await Promise.all([
      ...["record_site.h", "record_site.c"].map(async (name) =>
        writeFile(url(name), await readFile(fixture(name))),
      ),
      ...names.map(async (name) =>
        writeFile(entryUrl(name), await readFile(fixture(`${name}.ts.txt`))),
      ),
    ]);
    await body({ directory, capabilities, runtime });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("an entry needs its own grant to use a value record", async () => {
  await withWorkspace(async ({ directory, capabilities, runtime }) => {
    const prepare = () =>
      prepareNativeRuntime(
        compilerHost,
        nativeToolchain,
        nativeTarget ?? describeTarget("linux-x86_64-gnu"),
        runtime,
        nativeBuildConfiguration,
      );
    const unit = async (name: string) =>
      (await prepare()).assets.find((asset) => asset.name === name)!.contents;
    // The unit of the trusted entry holds the only definition of a layout.
    const visit = await unit("visit.c");
    assert.match(
      visit,
      /oseo_ffi_record_fields = \{3u, \{\n    OSEO_RECORD_KEY,/u,
    );
    assert.doesNotMatch(visit, /oseo_ffi_record_(?:wide|pair)/u);
    const [fields, wide] = capabilities;
    capabilities[0] = {
      ...fields!,
      trustedEntries: [...fields!.trustedEntries, ...wide!.trustedEntries],
    };
    await assert.rejects(prepare(), /fields needs exactly one entry/u);
    capabilities.splice(0, 1);
    await assert.rejects(prepare(), /private\/record requires a record grant/u);
    capabilities.unshift(fields!);

    const path = join(directory, "visit.ts");
    const source = await readFile(path, "utf8");
    for (const [text, reason] of [
      ["return openRecord;", /private intrinsic|direct call/iu],
      ["return recordValue(token);", /argument/iu],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- One entry at a time.
      await writeFile(path, source.replace("return 0;", text));
      // oxlint-disable-next-line no-await-in-loop -- One entry at a time.
      await assert.rejects(prepare(), reason);
    }
  });
});

test(
  "a hook lends a value record to its entry, cold and warm",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, capabilities, runtime }) => {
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
            request.args.some((part) => part.endsWith("record_site.c"))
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
        /^(?:record|visit) .+\n(?:(?:record|visit) .+\n){2}record ok\n$/u,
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
      assert.doesNotMatch(emitted.stdout, /oseo_ffi_site_|oseo_ffi_record_/u);
      const standalone = await run(emitted.stdout, true);
      assert.equal(standalone.stdout, "1,2,3\n", standalone.stderr);
      assert.equal(sites, 1);

      const issued = requests;
      const [fields] = capabilities;
      capabilities[0] = {
        ...fields!,
        capability: { kind: "record", slots: ["key", "value", "value"] },
      };
      await assert.rejects(run(driver), /capability registration/iu);
      capabilities[0] = fields!;
      const site = join(directory, "record_site.c");
      const siteSource = await readFile(site, "utf8");
      await writeFile(site, siteSource + "\n");
      await assert.rejects(run(driver), /native input/iu);
      await writeFile(site, siteSource);
      assert.equal(requests, issued);

      // A record that no registration covers does not link.
      const { archiveKey } = prepared;
      const pair = capabilities.splice(2, 1);
      capabilities.push({ ...pair[0]!, id: "renamed" });
      prepared = await prepare();
      assert.notEqual(prepared.archiveKey, archiveKey);
      const unregistered = await run(driver);
      assert.notEqual(unregistered.exitStatus, 0);
      assert.match(unregistered.stderr, /oseo_ffi_record_pair|toolchain/u);
    });
  },
);

test(
  "a value record cross-links into a static AArch64 Linux ELF",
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
      for (const id of ["fields", "wide", "pair"]) {
        assert.ok(symbols.has(`oseo_ffi_record_${id}`));
      }
    });
  },
);
