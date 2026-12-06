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
const host = process.versions.deno ? createDenoHost() : createNodeHost();
const driverUrl = new URL("fixtures/private-string/builder.c", import.meta.url);

const smallSource = `
import { appendUnit, finishString } from "oseo:private/string";
export function build(unit) {
  appendUnit(unit);
  if (unit === 66) return;
  if (unit === 67) {
    try { return unit; } finally { unit = 0; }
  }
  return finishString();
}
`;

const outlinedSource = `
import { appendUnit, finishString, codeUnitAt } from "oseo:private/string";
export function build(mode, input, observation) {
  if (mode === 3) return finishString();
  if (mode === 0) {
    const count = input.length;
    const first = codeUnitAt(input, 0);
    for (var i = 0; i < count; i += 1) {
      ${"i += 0;\n".repeat(30)}
      appendUnit(codeUnitAt(input, i));
    }
    const result = finishString();
    if (input.length !== count || codeUnitAt(input, 0) !== first) throw input;
    return result;
  }
  appendUnit(65);
  if (mode === 9) return input(observation);
  if (mode === 1) return;
  if (mode === 2) throw observation;
  if (mode === 4) {
    finishString();
    return appendUnit(66);
  }
  if (mode === 5) {
    finishString();
    return finishString();
  }
  if (mode === 8) return appendUnit(66);
  try {
    appendUnit(66);
  } catch (error) {
    observation.caught = error;
    if (mode === 7) appendUnit(67);
    throw error;
  }
  return finishString();
}
`;

async function withRuntime(
  body: (directory: string, runtime: RuntimeInputProvider) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-private-builder-"));
  try {
    const generatedInputs = await Promise.all(
      (["small", "outlined"] as const).map(async (kind) => {
        const url = pathToFileURL(join(directory, `${kind}.ts`));
        // Repeated neutral arithmetic exceeds the backend's chunk threshold.
        await writeFile(url, kind === "small" ? smallSource : outlinedSource);
        return {
          kind: "private-ffi-entry" as const,
          name: `${kind}.c`,
          exportName: "build",
          symbol: `oseo_private_entry_builder_${kind}`,
          specialization: kind === "small" ? "enabled" : "disabled",
          url,
        } as const;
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

function checkCleanup(source: string, outlined: boolean): void {
  const builder = outlined ? "body.string_builder" : "string_builder";
  assert.equal(source.match(/oseo_private_string_release\(/gu)?.length, 1);
  const release = source.indexOf(`oseo_private_string_release(&${builder});`);
  assert.ok(release >= 0);
  assert.match(
    source.slice(release).split("\n")[1] ?? "",
    /oseo_roots_release\(context, &frame\);/u,
  );
  assert.ok(release < source.indexOf("return oseo_call_complete("));
  assert.match(
    source,
    /oseo_private_string_append_unit\(context, &string_builder,/u,
  );
  assert.match(
    source,
    /oseo_private_string_finish\(context, &string_builder\)/u,
  );
  if (outlined) {
    assert.match(source, /result = oseo_tail_call\(context,/u);
    assert.match(source, /OseoPrivateStringBuilder string_builder;/u);
    assert.match(source, /#define string_builder \(body->string_builder\)/u);
    assert.match(
      source.slice(0, release),
      /while \(continuation != SIZE_MAX\) \{[^}]+\}\s*$/u,
    );
  } else {
    const declaration = "OseoPrivateStringBuilder string_builder = {0};";
    const start = source.indexOf(declaration);
    assert.ok(start >= 0);
    const body = source.slice(start, release);
    assert.match(body, /abrupt:;?\s*$/u);
    assert.doesNotMatch(body, /oseo_roots_release\(|return result;/u);
  }
}

async function driverSource(outlined: string): Promise<string> {
  // Compile a second copy so one entry can hit the real limit with two units.
  return `${await readFile(driverUrl, "utf8")}
#define oseo_private_entry_builder_outlined oseo_private_entry_builder_overflow
#define oseo_private_string_append_unit overflow_append
${outlined}`;
}

test("private string builder lifecycle and failures", { skip }, async () => {
  assert.ok(nativeTarget);
  await withRuntime(async (_, runtime) => {
    const prepared = await prepareNativeRuntime(
      host,
      nativeToolchain,
      nativeTarget,
      runtime,
      nativeBuildConfiguration,
    );
    const small = prepared.assets.find(({ name }) => name === "small.c");
    const outlined = prepared.assets.find(({ name }) => name === "outlined.c");
    assert.ok(small && outlined);
    const result = await runNativeUnits(
      {
        sources: [
          {
            source: await driverSource(outlined.contents),
            sourceName: "builder.c",
          },
        ],
        prebuiltObjectPaths: [],
      },
      "builder.c",
      host,
      nativeToolchain,
      "enabled",
      prepared,
      nativeBuildConfiguration,
      undefined,
      runtime,
    );
    assert.equal(result.exitStatus, 0, result.stderr);
    assert.equal(result.stdout, "private string builders ok\n");
    checkCleanup(small.contents, false);
    checkCleanup(outlined.contents, true);
  });
});

test(
  "links the optimized AArch64 Linux builder entries",
  { skip },
  async (t) => {
    if (hostCcLane) {
      t.skip("requires Zig for cross-linking");
      return;
    }
    await withRuntime(async (directory, runtime) => {
      const target = describeTarget("linux-aarch64-musl");
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        runtime,
        "optimized",
      );
      const outlined = prepared.assets.find(
        ({ name }) => name === "outlined.c",
      );
      assert.ok(outlined);
      const sourcePath = join(directory, "builder.c");
      await writeFile(sourcePath, await driverSource(outlined.contents));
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
        "oseo_private_entry_builder_small",
        "oseo_private_entry_builder_outlined",
        "oseo_private_string_append_unit",
        "oseo_private_string_finish",
        "oseo_private_string_release",
      ]) {
        assert.ok(symbols.has(name), name);
      }
    });
  },
);
