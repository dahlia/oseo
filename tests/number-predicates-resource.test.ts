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
import { readFile } from "node:fs/promises";
import process from "node:process";
import test from "node:test";

import { runNativeUnits } from "../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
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

async function runResourceFixture() {
  const source = await readFile(
    new URL("fixtures/number-predicates/resource.c", import.meta.url),
    "utf8",
  );
  return await runNativeUnits(
    {
      sources: [{ source, sourceName: "resource.c" }],
      prebuiltObjectPaths: [],
    },
    "resource.c",
    host,
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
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
