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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const baseHost = process.versions.deno ? createDenoHost() : createNodeHost();
const nativeTarget = targetForExecutionHost(baseHost.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
const fixture = (name: string) =>
  new URL("ffi-probes/unicode/" + name, import.meta.url);
const entry = fixture("uppercase.ts");
const header = "runtime_unicode_table_views.h";
const symbol = "oseo_private_entry_ffi_unicode_uppercase";
const trustedEntries = [entry.href];

const runtime: RuntimeInputProvider = {
  getRuntimeInput: () => ({
    ...cRuntimeProvider.getRuntimeInput(),
    generatedInputs: [
      {
        kind: "private-ffi-entry",
        name: "unicode_probe.c",
        exportName: "uppercase",
        symbol,
        url: entry,
      },
    ],
    privateIntrinsicModule: {
      canonicalId: "oseo:private/table",
      trustedImporters: trustedEntries,
    },
    ffiCapabilities: [
      {
        id: "uppercase",
        trustedEntries,
        nativeInputs: [header, "runtime_string.c", "runtime_unicode_tables.h"],
        capability: {
          kind: "table",
          table: {
            name: "oseo_unicode_uppercase",
            element: {
              kind: "record",
              record: {
                name: "OseoUnicodeMapping",
                size: 12,
                alignment: 4,
                fields: [
                  { name: "code_point", offset: 0, bits: 32, signed: false },
                  { name: "offset", offset: 4, bits: 32, signed: false },
                  { name: "length", offset: 8, bits: 8, signed: false },
                ],
              },
            },
          },
        },
      },
      {
        id: "mapping_values",
        trustedEntries,
        nativeInputs: [header, "runtime_string.c", "runtime_unicode_tables.h"],
        capability: {
          kind: "table",
          table: {
            name: "oseo_unicode_mapping_values",
            element: { kind: "scalar", scalar: { bits: 32, signed: false } },
          },
        },
      },
    ],
  }),
};

/** Inspect both symbols by name, counting repeated local definitions too. */
function requireSingleTables(symbols: string): void {
  for (const table of [
    "oseo_unicode_uppercase",
    "oseo_unicode_mapping_values",
  ]) {
    const name = new RegExp(
      `^[0-9a-f]+\\s+[a-zA-Z]\\s+_?${table}(?:\\.[^\\s]+)?$`,
      "u",
    );
    const definitions = symbols.split("\n").filter((line) => name.test(line));
    assert.equal(definitions.length, 1, definitions.join("\n") || table);
  }
}

test(
  "private Unicode lookup shares the native case tables",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-unicode-probe-"));
    const cache = baseHost.cache!;
    const archives: string[] = [];
    const reused: string[] = [];
    const failures: string[] = [];
    const images: string[] = [];
    const host: CompilerHost = {
      ...baseHost,
      cache: {
        acquireFileLock: (path) => cache.acquireFileLock(path),
        getDirectory: async () => directory,
        async publishFile(from, to) {
          await cache.publishFile(from, to);
          archives.push(to);
        },
        async hasFile(path) {
          const exists = await cache.hasFile(path);
          if (exists) reused.push(path);
          return exists;
        },
      },
      async run(request) {
        // The executable only exists until the native workflow cleans up.
        if (
          request.args.length === 0 &&
          request.command.includes("oseo-cli-")
        ) {
          images.push(
            execFileSync("nm", ["-a", request.command], {
              encoding: "utf8",
            }),
          );
        }
        const attempt = await baseHost.run(request);
        if (attempt.exitStatus !== 0) failures.push(attempt.stderr);
        return attempt;
      },
    };
    try {
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
      assert.ok(
        prepared.assets.some(
          ({ name, contents }) =>
            name === "unicode_probe.c" &&
            contents.includes(
              "oseo_private_table_data_oseo_unicode_uppercase",
            ) &&
            !contents.includes('#include "runtime_unicode_tables.h"'),
        ),
      );
      const run = (source: string) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "unicode_driver.c" }],
            prebuiltObjectPaths: [],
          },
          "unicode_driver.c",
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          runtime,
        );
      const result = await run(await readFile(fixture("driver.c"), "utf8"));
      assert.equal(
        result.exitStatus,
        0,
        [result.stderr, ...failures].join("\n"),
      );
      assert.equal(images.length, 1);
      requireSingleTables(images[0]!);
      assert.equal(result.stdout, "Compared 1114112 Unicode code points\n");

      if (!hostCcLane) {
        assert.equal(archives.length, 1);
        assert.ok(archives[0]!.includes(prepared.archiveKey));
        const program = join(directory, "program.js");
        await writeFile(program, 'console.log("ß".toUpperCase());\n');
        const emitted = await runNativeCli(
          { version: "0.0.0", args: ["build", "--emit-c", program] },
          host,
          undefined,
          undefined,
          { runtime },
        );
        assert.equal(emitted.exitStatus, 0, emitted.stderr);
        assert.ok(!emitted.stdout.includes(symbol));
        const linked = await run(emitted.stdout);
        assert.equal(linked.exitStatus, 0, linked.stderr);
        assert.equal(linked.stdout, "SS\n");
        assert.equal(images.length, 2);
        requireSingleTables(images[1]!);
        assert.ok(reused.includes(archives[0]!));
        assert.equal(archives.length, 1);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "Unicode probe cross-links statically for AArch64",
  { skip: crossSkip },
  async () => {
    const target = describeTarget("linux-aarch64-musl");
    const directory = await mkdtemp(join(tmpdir(), "oseo-unicode-cross-"));
    try {
      const prepared = await prepareNativeRuntime(
        baseHost,
        nativeToolchain,
        target,
        runtime,
        "optimized",
      );
      const sourcePath = join(directory, "driver.c");
      const driver = await readFile(fixture("driver.c"), "utf8");
      await Promise.all([
        writeFile(sourcePath, driver),
        ...prepared.assets.map(({ name, contents }) =>
          writeFile(join(directory, name), contents),
        ),
      ]);
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: "optimized",
        workingDirectory: directory,
        generatedSourcePath: sourcePath,
        runtimeDirectory: directory,
        runtimeSourcePaths: prepared.assets
          .filter(({ kind }) => kind === "source")
          .map(({ name }) => join(directory, name)),
        target,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
        const result = await baseHost.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
      const headers = Number(image.readBigUInt64LE(32));
      for (let index = 0; index < image.readUInt16LE(56); index++) {
        const type = image.readUInt32LE(headers + index * 56);
        assert.ok(type !== 2 && type !== 3, "no dynamic loader");
      }
      requireSingleTables(
        execFileSync("nm", ["-a", plan.executablePath], {
          encoding: "utf8",
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
