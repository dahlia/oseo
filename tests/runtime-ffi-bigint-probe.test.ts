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
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import {
  arithmeticRow,
  entryName,
  entrySymbol,
  fixture,
  host,
  withBigIntWorkspace,
} from "./ffi-probes/bigint/workspace.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const target = targetForExecutionHost(host.executionHost!);
const skip = target == null ? "requires a supported native host" : false;

test(
  "the private arithmetic matches native and host BigInt",
  { skip },
  async () => {
    const [entry, driver] = await Promise.all([
      readFile(fixture("arithmetic.ts"), "utf8"),
      readFile(fixture("driver.c"), "utf8"),
    ]);
    const limb = (1n << 30n) - 1n;
    const many = (1n << 180n) - 1n;
    const full = (1n << 65536n) - 1n;
    const allLowLimbs = (1n << 65520n) - 1n;
    const signedPairs = [
      [limb, limb],
      [many, limb],
      [1n << 180n, many],
      [many, 1n << 180n],
      [0n, many],
    ].flatMap(([left, right]) => [
      [left!, right!],
      [-left!, right!],
      [left!, -right!],
      [-left!, -right!],
    ]);
    const rows = signedPairs.flatMap(([left, right]) => [
      arithmeticRow(false, left!, right!),
      arithmeticRow(true, left!, right!),
    ]);
    rows.push(
      arithmeticRow(false, 0n, 0n),
      arithmeticRow(true, 0n, 0n),
      arithmeticRow(false, allLowLimbs, 1n),
      arithmeticRow(false, full, -full),
      arithmeticRow(false, full, 1n),
      arithmeticRow(false, -full, -1n),
      arithmeticRow(true, full, -1n),
      arithmeticRow(true, full, 0n),
      arithmeticRow(true, full, 2n),
    );
    await withBigIntWorkspace(entry, "arithmetic", async ({ runtime }) => {
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target!,
        runtime,
        nativeBuildConfiguration,
      );
      const generated = prepared.assets.find(({ name }) => name === entryName);
      assert.ok(generated);
      assert.doesNotMatch(
        generated.contents,
        /\boseo_(?:internal_)?bigint_\w+\s*\(/u,
      );
      assert.match(generated.contents, /\boseo_private_bigint_publish\(/u);
      assert.match(generated.contents, /\boseo_private_lease_write\(/u);
      const result = await runNativeUnits(
        {
          sources: [{ source: driver, sourceName: "driver.c" }],
          prebuiltObjectPaths: [],
        },
        "driver.c",
        host,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        {
          input: rows.join(""),
          environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
        },
        runtime,
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      assert.equal(result.stdout, "ok\n".repeat(rows.length));
    });
  },
);

test(
  "the private arithmetic links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    const [entry, driver] = await Promise.all([
      readFile(fixture("arithmetic.ts"), "utf8"),
      readFile(fixture("driver.c"), "utf8"),
    ]);
    await withBigIntWorkspace(
      entry,
      "arithmetic",
      async ({ runtime, directory }) => {
        const crossTarget = describeTarget("linux-aarch64-musl");
        const prepared = await prepareNativeRuntime(
          host,
          nativeToolchain,
          crossTarget,
          runtime,
          nativeBuildConfiguration,
        );
        const generatedSourcePath = join(directory, "driver.c");
        await writeFile(generatedSourcePath, driver);
        await Promise.all(
          prepared.assets.map(({ name, contents }) =>
            writeFile(join(directory, name), contents),
          ),
        );
        const plan = nativeToolchain.createBuildPlan({
          target: crossTarget,
          compilerPath: prepared.compilerPath,
          environment: prepared.toolchainEnvironment,
          buildConfiguration: nativeBuildConfiguration,
          workingDirectory: directory,
          generatedSourcePath,
          runtimeDirectory: directory,
          runtimeSourcePaths: prepared.assets
            .filter(({ kind }) => kind === "source")
            .map(({ name }) => join(directory, name)),
        });
        for (const request of plan.requests) {
          // eslint-disable-next-line no-await-in-loop -- Ordered build steps.
          const result = await host.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
        }
        const image = await readFile(plan.executablePath);
        assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
        assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
        const table = Number(image.readBigUInt64LE(32));
        for (let i = 0; i < image.readUInt16LE(56); i++) {
          const type = image.readUInt32LE(table + i * image.readUInt16LE(54));
          assert.notEqual(type, 2, "no PT_DYNAMIC");
          assert.notEqual(type, 3, "no PT_INTERP");
        }
        const symbols = elfSymbols(image);
        assert.ok(symbols.has(entrySymbol));
        assert.ok(symbols.has("oseo_private_bigint_publish"));
      },
    );
  },
);
