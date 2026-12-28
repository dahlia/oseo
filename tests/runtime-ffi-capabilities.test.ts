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
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  targetForExecutionHost,
  type CompilerHost,
  type FfiRecordLayout,
  type RegisteredFfiCapability,
  type RuntimeInput,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
const fixture = (name: string) =>
  new URL("fixtures/ffi-capabilities/" + name, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();
const trustedEntries = [fixture("entry.ts").href];

const caseRecord: FfiRecordLayout = {
  name: "CapabilityCase",
  size: 8,
  alignment: 4,
  fields: [
    { name: "code", bits: 32, signed: false, offset: 0 },
    { name: "delta", bits: 16, signed: true, offset: 4 },
    { name: "flags", bits: 8, signed: false, offset: 6 },
  ],
};

interface RegistryChoice {
  readonly record?: FfiRecordLayout;
  readonly site?: string;
  readonly width?: 8 | 16 | 32 | 64;
}

/** One capability of each kind, granted to the fixture entry. */
function registry(choice: RegistryChoice): readonly RegisteredFfiCapability[] {
  return [
    {
      id: "scratch",
      capability: { kind: "lease", width: choice.width ?? 16 },
      trustedEntries,
    },
    {
      id: "work",
      capability: { kind: "arena", records: [caseRecord] },
      trustedEntries,
    },
    {
      id: "case_table",
      capability: {
        kind: "table",
        table: {
          name: "capability_cases",
          element: { kind: "record", record: choice.record ?? caseRecord },
        },
      },
      trustedEntries,
      nativeInputs: ["capability_table.h"],
    },
    {
      id: "convert",
      capability: {
        kind: "hook",
        site: { source: "capability_site.c", name: choice.site ?? "convert" },
      },
      trustedEntries,
    },
    {
      id: "fields",
      capability: { kind: "record", slots: ["key", "callable"] },
      trustedEntries,
    },
  ];
}

function capabilityRuntime(
  header: URL,
  ffiCapabilities?: readonly RegisteredFfiCapability[],
): RuntimeInputProvider {
  const composed: RuntimeInput = {
    ...original,
    assets: [
      ...original.assets,
      { kind: "header", name: "capability_table.h", url: header },
      {
        kind: "source",
        name: "capability_site.c",
        url: fixture("capability_site.c"),
      },
    ],
    generatedInputs: [
      {
        kind: "private-ffi-entry",
        url: fixture("entry.ts"),
        name: "capability_entry.c",
        exportName: "probe",
        symbol: "oseo_private_entry_ffi_capabilities_probe",
      },
    ],
  };
  if (ffiCapabilities == null) return { getRuntimeInput: () => composed };
  return { getRuntimeInput: () => ({ ...composed, ffiCapabilities }) };
}

/**
 * State a registered record layout as C assertions. F5-04 owns the
 * generated form; this shows that the record carries enough to check one.
 */
function layoutAssertions(record: FfiRecordLayout): string {
  const { name } = record;
  return [
    `_Static_assert(sizeof(${name}) == ${record.size}, "size");`,
    `_Static_assert(_Alignof(${name}) == ${record.alignment}, "alignment");`,
    ...record.fields.flatMap((field) => [
      `_Static_assert(offsetof(${name}, ${field.name}) == ${field.offset},`,
      '    "offset");',
      `_Static_assert(_Generic(((${name} *)0)->${field.name},`,
      `    ${field.signed ? "" : "u"}int${field.bits}_t: 1, default: 0),`,
      '    "width or signedness");',
    ]),
  ].join("\n");
}

test(
  "registered capabilities reach the archive key and stale checks",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-capabilities-"));
    try {
      const header = pathToFileURL(join(directory, "capability_table.h"));
      await copyFile(fixture("capability_table.h"), header);
      const runtime = capabilityRuntime(header, registry({}));
      const cache = concrete.cache!;
      const published: string[] = [];
      const requests: string[][] = [];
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
          requests.push([request.command, ...request.args]);
          return await concrete.run(request);
        },
      };
      const siteCompiles = () =>
        requests.filter(
          (request) =>
            request.includes("-c") &&
            request.some((word) => word.endsWith("capability_site.c")),
        ).length;
      const prepare = (provider: RuntimeInputProvider) =>
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget!,
          provider,
          nativeBuildConfiguration,
        );
      const prepared = await prepare(runtime);
      const unit = prepared.assets.find((a) => a.name === "capability_entry.c");
      assert.deepEqual(
        [
          ...unit!.contents.matchAll(/; ffi capability (\w+) registration/gu),
        ].map((match) => match[1]),
        ["scratch", "work", "case_table", "convert", "fields"],
      );
      const driver = await readFile(fixture("driver.c"), "utf8");
      const source = (record: FfiRecordLayout) =>
        driver.replace("/* LAYOUT */", layoutAssertions(record));
      const run = (text: string, provider = runtime) =>
        runNativeUnits(
          {
            sources: [{ source: text, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          provider,
        );
      const cold = await run(source(caseRecord));
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(siteCompiles(), 1);
      assert.equal(published.length, 1);
      assert.ok(published[0]!.includes(prepared.archiveKey));
      const warm = await run(source(caseRecord));
      assert.equal(warm.exitStatus, 0, warm.stderr);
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
      assert.doesNotMatch(emitted.stdout, /oseo_private_entry_/u);
      const linked = await run(emitted.stdout);
      assert.equal(linked.stdout, "42\n", linked.stderr);
      assert.equal(siteCompiles(), 1);
      assert.equal(published.length, 1);
      // A layout that disagrees with the header stops at the compiler.
      const moved: FfiRecordLayout = {
        ...caseRecord,
        fields: caseRecord.fields.map((field) =>
          field.name === "flags" ? { ...field, offset: 7 } : field,
        ),
      };
      const disagreed = await run(source(moved));
      assert.equal(disagreed.exitStatus, 1);
      assert.match(disagreed.stderr, /native toolchain .* failed/u);
      const changes: readonly RegistryChoice[] = [
        { record: moved },
        { site: "format" },
        { width: 32 },
      ];
      for (const choice of changes) {
        const changed = capabilityRuntime(header, registry(choice));
        const issued = requests.length;
        // oxlint-disable-next-line no-await-in-loop -- Check in order.
        await assert.rejects(run(source(caseRecord), changed), {
          name: "PreparedNativeRuntimeMismatchError",
          message: /FFI capability registration/u,
        });
        // No C tool ran, so nothing was compiled or linked.
        assert.equal(requests.length, issued);
        // oxlint-disable-next-line no-await-in-loop -- Check in order.
        const again = await prepare(changed);
        assert.notEqual(again.archiveKey, prepared.archiveKey);
      }
      // A runtime without capabilities is keyed as it was before them.
      const absent = await prepare(capabilityRuntime(header));
      const empty = await prepare(capabilityRuntime(header, []));
      assert.equal(absent.archiveKey, empty.archiveKey);
      assert.notEqual(absent.archiveKey, prepared.archiveKey);
      const before = requests.length;
      await writeFile(header, (await readFile(header, "utf8")) + "\n");
      await assert.rejects(run(source(caseRecord)), {
        name: "PreparedNativeRuntimeMismatchError",
        message: /FFI capability native input/u,
      });
      assert.equal(requests.length, before);
      assert.notEqual((await prepare(runtime)).archiveKey, prepared.archiveKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
