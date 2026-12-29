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
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { mathProgram } from "./program.ts";
import { selectMathScalar } from "./select.ts";

/** Run one program on the host, the C helpers, and the generated entries. */
export async function compareMathScalar(
  pairs: readonly (readonly [number, number])[],
): Promise<void> {
  const concrete = process.versions.deno ? createDenoHost() : createNodeHost();
  const directory = await mkdtemp(join(tmpdir(), "math-scalar-"));
  try {
    const script = mathProgram(pairs);
    const expected: string[] = [];
    vm.runInNewContext(script, {
      console: { log: (line: string) => expected.push(line) },
    });
    assert.equal(expected.length, pairs.length);
    const file = join(directory, "math.js");
    await writeFile(file, script);
    const emitted = await runNativeCli(
      { args: ["build", "--emit-c", file], version: "0.0.0" },
      concrete,
    );
    assert.equal(emitted.exitStatus, 0, emitted.stderr);
    const selected = await selectMathScalar(concrete);
    for (const selection of [undefined, selected]) {
      // eslint-disable-next-line no-await-in-loop -- Bound native work.
      const result = await runNativeUnits(
        {
          sources: [{ source: emitted.stdout, sourceName: "math.c" }],
          prebuiltObjectPaths: [],
        },
        "math.c",
        selection?.host ?? concrete,
        nativeToolchain,
        "enabled",
        undefined,
        nativeBuildConfiguration,
        undefined,
        selection?.runtime,
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      assert.deepEqual(result.stdout.trimEnd().split("\n"), expected);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
