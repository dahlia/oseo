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
import { join } from "node:path";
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
import {
  emitProgram,
  entrySymbol,
  fixture,
  host,
  withReentrantWorkspace,
} from "./ffi-probes/reentrant/workspace.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const target = targetForExecutionHost(host.executionHost!);
const skip = target == null ? "requires a supported native host" : false;

/** Cost lines differ by design. The evidence record reports them. */
const behavior = (output: string) =>
  output
    .split("\n")
    .filter((line) => !line.startsWith("cost "))
    .join("\n");

/** What the program prints in the host that runs this test. */
async function printed(): Promise<readonly string[]> {
  const lines: string[] = [];
  const source = await readFile(fixture("program.js"), "utf8");
  // The program sets a few properties for the driver on its global object.
  // oxlint-disable-next-line no-implied-eval -- A reviewed fixture.
  const run = new Function("console", "globalThis", source);
  run({ log: (line: string) => lines.push(line) }, {});
  return lines.filter((line) => !line.startsWith("message "));
}

test(
  "class fields initialize through a value record as they do in C",
  { skip },
  async () => {
    await withReentrantWorkspace(async (workspace) => {
      const { directory, reentrant, control } = workspace;
      let compilations = 0;
      let builds = 0;
      const archive: CompilerHost = {
        ...host,
        cache: {
          ...host.cache!,
          async getDirectory(name) {
            const path = join(directory, "cache", name);
            await mkdir(path, { recursive: true });
            return path;
          },
        },
        async run(request) {
          if (request.args.includes("-o")) builds++;
          if (
            request.args.includes("-c") &&
            request.args.some((arg) => arg.endsWith("initialize.c"))
          ) {
            compilations++;
          }
          return await host.run(request);
        },
      };
      const prepare = (runtime: RuntimeInputProvider) =>
        prepareNativeRuntime(
          archive,
          nativeToolchain,
          target!,
          runtime,
          nativeBuildConfiguration,
        );
      const program = await emitProgram(directory);
      const driver = await readFile(fixture("driver.c"), "utf8");
      const execute = async (
        runtime: RuntimeInputProvider,
        prepared: Awaited<ReturnType<typeof prepare>>,
        source: string,
        forced: boolean,
      ) => {
        const result = await runNativeUnits(
          {
            sources: [{ source, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          archive,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          forced
            ? {
                args: [],
                environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
              }
            : undefined,
          runtime,
        );
        assert.equal(result.exitStatus, 0, result.stderr);
        return result.stdout;
      };
      const inC = await prepare(control);
      const throughHelper = await prepare(reentrant);
      const helperDriver = `#define REENTRANT 1\n${driver}${program}`;
      const outputs: string[] = [];
      for (const forced of [false, true]) {
        // oxlint-disable-next-line no-await-in-loop -- One build at a time.
        const expected = await execute(control, inC, driver + program, forced);
        // oxlint-disable-next-line no-await-in-loop -- One build at a time.
        const actual = await execute(
          reentrant,
          throughHelper,
          helperDriver,
          forced,
        );
        assert.equal(behavior(actual), behavior(expected));
        outputs.push(behavior(expected));
      }
      assert.equal(outputs[0], outputs[1]);
      const native = outputs[0]!.split("\n");
      for (const line of [
        "array of the class realm: 1",
        "error of the class realm: 1",
        "thrown value: 1",
      ]) {
        assert.ok(native.includes(line), line);
      }
      const reference = await printed();
      assert.ok(reference.length > 20);
      const comparable = native.filter((line) => !line.startsWith("message "));
      assert.deepEqual(comparable.slice(0, reference.length), reference);
      assert.equal(compilations, 1);

      // The program needs no helper of its own to link with either runtime.
      const standalone = await execute(reentrant, throughHelper, program, true);
      assert.ok(outputs[0]!.startsWith(standalone));

      const helper = join(directory, "initialize.ts");
      const source = await readFile(helper, "utf8");
      const issued = builds;
      await writeFile(helper, source.replace("index + 2", "index + 4"));
      await assert.rejects(
        execute(reentrant, throughHelper, program, false),
        /generated runtime input/u,
      );
      await writeFile(helper, source);
      assert.equal(builds, issued);
    });
  },
);

test(
  "the reentrant probe cross-links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    await withReentrantWorkspace(async ({ directory, reentrant }) => {
      const cross = describeTarget("linux-aarch64-musl");
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        cross,
        reentrant,
        nativeBuildConfiguration,
      );
      const work = join(directory, "cross");
      await mkdir(work);
      const generatedSourcePath = join(work, "driver.c");
      const driver = await readFile(fixture("driver.c"), "utf8");
      await writeFile(
        generatedSourcePath,
        `#define REENTRANT 1\n${driver}${await emitProgram(directory)}`,
      );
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
        target: cross,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
        const result = await host.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const image = await readFile(plan.executablePath);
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
      for (const name of [
        "oseo_ffi_record_elements",
        "oseo_ffi_site_elements",
        entrySymbol,
      ]) {
        assert.ok(symbols.has(name), name);
      }
    });
  },
);
