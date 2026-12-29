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
import vm from "node:vm";
import { runNativeUnits } from "../../../packages/cli/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
  runNativeCli,
} from "../../native-toolchain.ts";
import { selectMathControl } from "./control.ts";
import { mathProgram } from "./program.ts";

type Control = Awaited<ReturnType<typeof selectMathControl>>;

function createHost() {
  return process.versions.deno ? createDenoHost() : createNodeHost();
}

/** Compile one program to C, with or without specialization. */
async function emit(file: string, ...options: readonly string[]) {
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", ...options, file], version: "0.0.0" },
    createHost(),
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  return emitted.stdout;
}

/** Run C with the default runtime, or with the unit's C helpers. */
async function execute(source: string, control?: Control): Promise<string> {
  const result = await runNativeUnits(
    {
      sources: [{ source, sourceName: "math.c" }],
      prebuiltObjectPaths: [],
    },
    "math.c",
    control?.host ?? createHost(),
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
    undefined,
    control?.runtime,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  return result.stdout;
}

/**
 * Run one program on the host, and under both specialization policies on the
 * default runtime and on the C helpers.
 */
export async function compareMathScalar(
  pairs: readonly (readonly [number, number])[],
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "math-scalar-"));
  try {
    const script = mathProgram(pairs);
    const lines: string[] = [];
    vm.runInNewContext(script, {
      console: { log: (line: string) => lines.push(line) },
    });
    assert.equal(lines.length, pairs.length);
    const expected = `${lines.join("\n")}\n`;
    const file = join(directory, "math.js");
    await writeFile(file, script);
    const control = await selectMathControl(createHost());
    for (const options of [[], ["--no-specialization"]]) {
      // eslint-disable-next-line no-await-in-loop -- Bound native work.
      const source = await emit(file, ...options);
      // eslint-disable-next-line no-await-in-loop -- Bound native work.
      assert.equal(await execute(source), expected);
      // eslint-disable-next-line no-await-in-loop -- Bound native work.
      assert.equal(await execute(source, control), expected);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Compare every resource limit and allocation count with the C helpers. */
export async function compareMathLimits(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "math-limits-"));
  try {
    const file = join(directory, "operand.js");
    await writeFile(
      file,
      "globalThis.operand = { valueOf() { return -1; } };\n",
    );
    const driver = await readFile(
      new URL("../../../docs/evidence/scalar-entry/limits.c", import.meta.url),
      "utf8",
    );
    const source = `${driver}\n${await emit(file)}`;
    const actual = await execute(source);
    assert.equal(actual.trimEnd().split("\n").length, 108);
    const control = await selectMathControl(createHost());
    assert.equal(actual, await execute(source, control));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
