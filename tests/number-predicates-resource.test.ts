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
import process from "node:process";
import test from "node:test";
import type { TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import type { PreparedNativeRuntime } from "../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import type { RuntimeInputProvider } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const host = process.versions.deno ? createDenoHost() : createNodeHost();
const names = ["isFinite", "isInteger", "isSafeInteger", "isNaN"];
const depths = [0, 255, 256];
const slots = [0, 65_535, 65_536];
const depthError = "OSEO2001: Maximum call depth exceeded.";

const fixture = new URL("fixtures/number-predicates/", import.meta.url);

async function runResourceFixture(
  runtime?: RuntimeInputProvider,
  prepared?: PreparedNativeRuntime,
) {
  const source = await readFile(new URL("resource.c", fixture), "utf8");
  return await runNativeUnits(
    {
      sources: [{ source, sourceName: "resource.c" }],
      prebuiltObjectPaths: [],
    },
    "resource.c",
    host,
    nativeToolchain,
    "enabled",
    prepared,
    nativeBuildConfiguration,
    undefined,
    runtime,
  );
}

test(
  "C Number predicates preserve the public resource limits",
  { skip },
  async () => {
    const result = await runResourceFixture();
    assert.equal(result.exitStatus, 0, result.stderr);
    assert.equal(result.stderr, "");
    const expected = names.flatMap((name) =>
      depths.flatMap((depth) =>
        slots.map(
          (used) =>
            `${name} ${depth} ${used} 0 ${depth === 256 ? depthError : "true"}`,
        ),
      ),
    );
    assert.deepEqual(result.stdout.trimEnd().split("\n"), expected);
  },
);

const entryName = "runtime_number_predicate_entry.c";
const entrySymbol = "oseo_private_entry_number_predicate";

const bridge = `OseoResult ${entrySymbol}(OseoContext *, OseoValue,
    size_t, const OseoValue *);

static OseoResult number_predicate(
    OseoContext *context,
    size_t argument_count,
    const OseoValue *arguments,
    double predicate
) {
    const OseoValue operands[] = {
        argument_count == 0u ? oseo_undefined() : arguments[0],
        oseo_number(predicate),
    };
    return ${entrySymbol}(context, oseo_undefined(), 2u, operands);
}

`;

/** Route the four predicate dispatch arms to the private entry. */
async function privateRuntime(
  directory: URL,
  entry: "predicate.ts" | "constant.ts",
): Promise<RuntimeInputProvider> {
  const input = cRuntimeProvider.getRuntimeInput();
  const asset = input.assets.find(({ name }) => name === "runtime_number.c");
  assert.equal(asset?.kind, "source");
  const original = await readFile(asset.url, "utf8");
  const first = original.indexOf("static OseoResult number_is_finite(");
  const end = original.indexOf("/*\n * The global isFinite", first);
  assert.ok(first >= 0 && end > first);
  let source = original.slice(0, first) + bridge + original.slice(end);
  const calls = [
    "number_is_finite(argument_count, arguments)",
    "number_is_integer(argument_count, arguments, false)",
    "number_is_integer(argument_count, arguments, true)",
    "number_is_nan(argument_count, arguments)",
  ];
  for (const [predicate, call] of calls.entries()) {
    const oldReturn = `return ${call};`;
    assert.equal(source.split(oldReturn).length, 2, call);
    source = source.replace(
      oldReturn,
      "return number_predicate(\n" +
        `            context, argument_count, arguments, ${predicate}.0\n` +
        "        );",
    );
  }
  const url = new URL(asset.name, directory);
  await writeFile(url, source);
  const replacement = { ...asset, url };
  return {
    getRuntimeInput: () => ({
      ...input,
      assets: input.assets.map((item) => (item === asset ? replacement : item)),
      generatedInputs: [
        {
          kind: "private-entry",
          name: entryName,
          url: new URL(entry, fixture),
          exportName: "numberPredicate",
          symbol: entrySymbol,
        },
      ],
    }),
  };
}

const frameError = "OSEO2001: Maximum active native frame budget exceeded.";

async function replayPrivateEntry(
  t: TestContext,
  entry: "predicate.ts" | "constant.ts",
) {
  assert.ok(nativeTarget != null);
  const path = await host.makeTemporaryDirectory("oseo-number-predicate-");
  try {
    const runtime = await privateRuntime(pathToFileURL(`${path}/`), entry);
    const prepared = await prepareNativeRuntime(
      host,
      nativeToolchain,
      nativeTarget,
      runtime,
      nativeBuildConfiguration,
    );
    const unit = prepared.assets.find(({ name }) => name === entryName);
    assert.ok(unit != null);
    const entryStart = unit.contents.lastIndexOf(`OseoResult ${entrySymbol}(`);
    assert.ok(entryStart >= 0);
    const wrapper = unit.contents.slice(entryStart);
    const frame =
      /oseo_frame_enter\(context, (OSEO_CALLABLE_FRAME_COST\(\d+u\))\)/u.exec(
        wrapper,
      );
    assert.ok(frame != null, wrapper);
    assert.match(wrapper, /oseo_environment_create\(context,/u);
    assert.match(wrapper, /oseo_function_create\(context, SIZE_MAX,/u);
    t.diagnostic(`${entry}: ${frame[1]}`);

    const result = await runResourceFixture(runtime, prepared);
    assert.equal(result.exitStatus, 0, result.stderr);
    assert.equal(result.stderr, "");
    const allocated = new Set<number>();
    const rows = result.stdout
      .trimEnd()
      .split("\n")
      .map((row) => {
        const parts = /^(\S+ \d+ \d+) (\d+) (.+)$/u.exec(row);
        assert.ok(parts != null, row);
        const count = Number(parts[2]);
        if (parts[3] === "true") {
          assert.ok(count >= 2, row);
          allocated.add(count);
        } else {
          assert.equal(count, 0, row);
        }
        return `${parts[1]} ${parts[3]}`;
      });
    const expected = names.flatMap((name) =>
      depths.flatMap((depth) =>
        slots.map((used) => {
          const completion =
            depth === 256 ? depthError : used === 0 ? "true" : frameError;
          return `${name} ${depth} ${used} ${completion}`;
        }),
      ),
    );
    assert.deepEqual(rows, expected);
    t.diagnostic(
      `${entry}: allocation attempts per roomy call = ${[...allocated]}`,
    );
  } finally {
    await host.remove(path);
  }
}

test(
  "Private Number predicates reproduce the frame mismatch",
  { skip },
  async (t) => {
    await replayPrivateEntry(t, "predicate.ts");
  },
);

test(
  "A constant private entry reproduces the frame mismatch",
  { skip },
  async (t) => {
    await replayPrivateEntry(t, "constant.ts");
  },
);
