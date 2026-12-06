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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  privateStringModuleId,
  targetForExecutionHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const driverUrl = new URL("fixtures/private-string/read.c", import.meta.url);
const entrySource = `
import { codeUnitAt as read } from "oseo:private/string";
export function entry(text: string, index: number) {
  return read(text, index);
}
`;

async function withRuntime(
  body: (directory: string, runtime: RuntimeInputProvider) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-private-string-"));
  try {
    const generatedInputs = await Promise.all(
      (["enabled", "disabled"] as const).map(async (specialization) => {
        const url = pathToFileURL(join(directory, `${specialization}.ts`));
        await writeFile(url, entrySource);
        return {
          kind: "private-ffi-entry" as const,
          name: `read_${specialization}.c`,
          exportName: "entry",
          symbol: `oseo_private_entry_read_${specialization}`,
          specialization,
          url,
        };
      }),
    );
    await body(directory, {
      getRuntimeInput: () => ({
        ...defaultComponents.runtime.getRuntimeInput(),
        generatedInputs,
        privateIntrinsicModule: {
          canonicalId: privateStringModuleId,
          trustedImporters: generatedInputs.map((entry) => entry.url.href),
        },
      }),
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function compilerHost() {
  return Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
}

test(
  "trusted code-unit reads preserve raw UTF-16 units",
  { skip },
  async () => {
    await withRuntime(async (_, runtime) => {
      const result = await runNativeUnits(
        {
          sources: [
            {
              source: await readFile(driverUrl, "utf8"),
              sourceName: "read.c",
            },
          ],
          prebuiltObjectPaths: [],
        },
        "read.c",
        compilerHost(),
        nativeToolchain,
        "enabled",
        undefined,
        nativeBuildConfiguration,
        undefined,
        runtime,
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      assert.equal(result.stdout, "private string reads ok\n");
    });
  },
);

test(
  "links and inspects the optimized AArch64 Linux private string unit",
  { skip },
  async (testContext) => {
    if (hostCcLane || nativeBuildConfiguration !== "optimized") {
      testContext.skip("requires the optimized Zig build");
      return;
    }
    await withRuntime(async (directory, runtime) => {
      const target = describeTarget("linux-aarch64-musl");
      const host = compilerHost();
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        "optimized",
      );
      const sourcePath = join(directory, "read.c");
      await writeFile(sourcePath, await readFile(driverUrl, "utf8"));
      await Promise.all(
        prepared.assets.map((asset) =>
          writeFile(join(directory, asset.name), asset.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: "optimized",
        workingDirectory: directory,
        generatedSourcePath: sourcePath,
        runtimeDirectory: directory,
        runtimeSourcePaths: prepared.assets
          .filter((asset) => asset.kind === "source")
          .map((asset) => join(directory, asset.name)),
        target,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
        const result = await host.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
      const symbols = elfSymbols(image);
      for (const name of [
        "oseo_private_entry_read_enabled",
        "oseo_private_entry_read_disabled",
        "oseo_private_string_code_unit",
      ]) {
        assert.ok(symbols.has(name), name);
      }
    });
  },
);
