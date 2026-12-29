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
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import test from "node:test";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
} from "../packages/compiler/src/index.ts";
import {
  decimalRow,
  entryNames,
  fixture,
  host,
  withDecimalWorkspace,
} from "./ffi-probes/decimal/workspace.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(host.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const boundary = [
  0,
  -0,
  NaN,
  Infinity,
  -Infinity,
  Number.MIN_VALUE,
  2 ** -1022 - Number.MIN_VALUE,
  2 ** -1022,
  2 ** -1022 + Number.MIN_VALUE,
  Number.MAX_VALUE,
  0.1,
  1 + Number.EPSILON,
  2 ** -24,
  2 ** -77,
  2 ** 53 - 1,
  2 ** 53,
  2 ** 53 + 2,
  1e-7,
  1e-6,
  1e20,
  1e21,
  ...Array.from({ length: 17 }, (_, p) => 1 + 2 ** -(p + 1)),
];
const texts = [
  "",
  "+.1",
  "+Infinity",
  "-0e999",
  "-1e-999",
  "1e999",
  "2.4703282292062327e-324",
  "2.4703282292062328e-324",
  "1.7976931348623158e308",
  "1.7976931348623159e308",
  "1.00000000000000011102230246251565404236316680908203125",
  "1.00000000000000011102230246251565404236316680908203126",
];
const rows = [
  ...boundary.flatMap((value) => [decimalRow(value), decimalRow(-value)]),
  ...texts.map((value) => decimalRow(Number(value), value)),
];

test(
  "decimal hooks agree with the shipped C conversions",
  { skip },
  async (t) => {
    await withDecimalWorkspace(async ({ directory, runtime, site }) => {
      const entryCompilations: string[] = [];
      const cache = host.cache!;
      let published = 0;
      let builds = 0;
      const observed: CompilerHost = {
        ...host,
        cache: {
          ...cache,
          async getDirectory(name) {
            const path = join(directory, "cache", name);
            await mkdir(path, { recursive: true });
            return path;
          },
          async publishFile(from, to) {
            await cache.publishFile(from, to);
            published++;
          },
        },
        async run(request) {
          if (request.args.includes("-o")) builds++;
          if (request.args.includes("-c")) {
            for (const entry of entryNames) {
              if (request.args.some((arg) => basename(arg) === entry + ".c")) {
                entryCompilations.push(entry);
              }
            }
          }
          return await host.run(request);
        },
      };
      const prepared = await prepareNativeRuntime(
        observed,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
      const driver = await readFile(fixture("driver.c"), "utf8");
      const run = (
        source: string,
        execution?: Parameters<typeof runNativeUnits>[7],
      ) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "decimal_driver.c" }],
            prebuiltObjectPaths: [],
          },
          "decimal_driver.c",
          observed,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          execution,
          runtime,
        );
      const check = (forced: boolean, trace = false) =>
        run(driver, {
          args: [forced ? "forced" : "ordinary"],
          input: rows.join(""),
          environment: {
            variables: {
              LC_ALL: "de_DE.UTF-8",
              ...(forced && { OSEO_GC_EVERY_SAFEPOINT: "1" }),
              ...(trace && { LD_DEBUG: "bindings" }),
            },
          },
        });
      const cold = await check(false);
      assert.equal(cold.exitStatus, 0, cold.stderr || cold.stdout);
      assert.deepEqual(
        entryCompilations.toSorted(),
        [...entryNames].toSorted(),
      );
      const summary = new RegExp(
        "^parse slots \\d+ allocations \\d+\\n" +
          "format slots \\d+ allocations \\d+\\n" +
          "decimal rows " +
          rows.length +
          "\\n$",
        "u",
      );
      assert.match(cold.stdout, summary);
      t.diagnostic("ordinary\n" + cold.stdout.trim());

      const glibc = !hostCcLane && nativeTarget!.operatingSystem === "linux";
      const warm = await check(true, glibc);
      assert.equal(warm.exitStatus, 0, warm.stderr || warm.stdout);
      assert.match(warm.stdout, summary);
      t.diagnostic("forced\n" + warm.stdout.trim());
      if (glibc) {
        for (const name of ["strtod", "snprintf"]) {
          assert.ok(
            warm.stderr
              .split("\n")
              .some(
                (line) =>
                  /binding file .*oseo-cli-.* to .*\/libc\.so\.6/u.test(line) &&
                  line.includes("symbol `" + name + "' [GLIBC_2.2.5]"),
              ),
            "missing glibc binding for " + name,
          );
        }
      }
      if (hostCcLane) return;
      assert.equal(published, 1, "cold archive only");

      const user = join(directory, "user.js");
      await writeFile(user, 'console.log(Number("-0"), String(0.1));\n');
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", user], version: "0.0.0" },
        observed,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.doesNotMatch(emitted.stdout, /oseo_ffi_site_decimal_/u);
      const standalone = await run(emitted.stdout);
      assert.equal(standalone.exitStatus, 0, standalone.stderr);
      assert.equal(standalone.stdout, "0 0.1\n");
      assert.equal(published, 1);
      assert.deepEqual(
        entryCompilations.toSorted(),
        [...entryNames].toSorted(),
      );

      // Staging must refuse a changed input before another build request.
      const issued = builds;
      await writeFile(site, (await readFile(site, "utf8")) + "\n");
      await assert.rejects(run(driver), /native input/iu);
      assert.equal(builds, issued);
    });
  },
);

test("decimal hooks link to static AArch64 musl", { skip }, async (t) => {
  if (hostCcLane) {
    t.skip("requires Zig");
    return;
  }
  await withDecimalWorkspace(async ({ directory, runtime }) => {
    const target = describeTarget("linux-aarch64-musl");
    const prepared = await prepareNativeRuntime(
      host,
      nativeToolchain,
      target,
      runtime,
      "optimized",
    );
    const generatedSourcePath = join(directory, "driver.c");
    await writeFile(generatedSourcePath, await readFile(fixture("driver.c")));
    await Promise.all(
      prepared.assets.map(({ name, contents }) =>
        writeFile(join(directory, name), contents),
      ),
    );
    const plan = nativeToolchain.createBuildPlan({
      target,
      compilerPath: prepared.compilerPath,
      environment: prepared.toolchainEnvironment,
      buildConfiguration: "optimized",
      workingDirectory: directory,
      generatedSourcePath,
      runtimeDirectory: directory,
      runtimeSourcePaths: prepared.assets
        .filter(({ kind }) => kind === "source")
        .map(({ name }) => join(directory, name)),
    });
    for (const request of plan.requests) {
      // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
      const result = await host.run(request);
      assert.equal(result.exitStatus, 0, result.stderr);
    }
    const image = await readFile(plan.executablePath);
    assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
    assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
    const table = Number(image.readBigUInt64LE(32));
    for (let i = 0; i < image.readUInt16LE(56); i++) {
      const type = image.readUInt32LE(table + i * image.readUInt16LE(54));
      assert.ok(type !== 2 && type !== 3, "no dynamic loader");
    }
    const symbols = elfSymbols(image);
    for (const name of [
      ...entryNames.map((entry) => "oseo_ffi_site_" + entry),
      "strtod",
      "snprintf",
    ]) {
      assert.ok(symbols.has(name), "missing definition for " + name);
    }
  });
});
