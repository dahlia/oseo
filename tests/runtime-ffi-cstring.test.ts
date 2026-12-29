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
import test from "node:test";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import { registerDecimalTests } from "./fixtures/ffi-cstring/decimal.ts";

const root = new URL("./fixtures/ffi-cstring/", import.meta.url);
test("C strings need a byte source, encoding, bound and offset", async () => {
  const sourceId = "stdlib.ffi.d.ts";
  const source = await readFile(new URL(sourceId, root), "utf8");
  assert.deepEqual(parseFfiDeclaration({ source, sourceId }).diagnostics, []);
  for (const invalid of [
    source.replace("version 2", "version 1"),
    source.replace("ascii", "utf8"),
    source.replace("Lease", "Uint8Array"),
    source.replace("Uint8Array", "ArrayBuffer"),
    source.replace("lease[n]", "lease[data]"),
    source.replace("size_t", "int"),
    source.replace("out end", "out int"),
    source.replace("end: number", "end: bigint"),
    source.replace("-> double", "-> int"),
  ]) {
    assert.equal(
      parseFfiDeclaration({ source: invalid, sourceId }).declaration,
      undefined,
      invalid,
    );
  }
});

registerDecimalTests(root, "cstring", "stdlib", "strtod", "scan_probe");
