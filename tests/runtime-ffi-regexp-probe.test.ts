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
import process from "node:process";
import test from "node:test";
import { regexpRuntime } from "./ffi-probes/regexp/runtime.ts";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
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

const driverSource = await readFile(
  new URL("./ffi-probes/regexp/driver.c", import.meta.url),
  "utf8",
);

test(
  "published programs match the native compiler at its limits",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-regexp-"));
    try {
      const runtime = await regexpRuntime(directory);
      const cache = compilerHost.cache!;
      const compilations: string[] = [];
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
            compilations.push(
              ...request.args.filter((part) => part.endsWith("probe.c")),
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
      const limits =
        process.env.OSEO_FFI_REGEXP_SLOW_CONTROL === "1"
          ? "all-limits"
          : "limits";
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
            : { args: [limits] },
          runtime,
        );

      const cold = await run(driverSource, true);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(cold.stdout, "regexp ok\n");
      assert.equal(compilations.length, 1);
      const warm = await run(driverSource);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "limits ok\nregexp ok\n");
      assert.equal(compilations.length, 1);

      const program = join(directory, "user.js");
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
      assert.equal(compilations.length, 1);

      const before = builds;
      await writeFile(join(directory, "runtime_regexp.c"), "\n");
      await assert.rejects(run(driverSource), /capability native input/iu);
      assert.equal(builds, before);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "the RegExp probe cross-links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    const directory = await mkdtemp(join(tmpdir(), "regexp-musl-"));
    try {
      const runtime = await regexpRuntime(directory);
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
      assert.ok(symbols.has("oseo_private_entry_compile"));
      assert.ok(symbols.has("oseo_private_arena_publish"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
