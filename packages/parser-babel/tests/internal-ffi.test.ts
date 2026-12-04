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
import test from "node:test";
import { inspectPrivateFfiEntry, parseFfiDeclaration } from "../src/index.ts";

const signature = "(bytes[n], size_t) -> int";
const prototype = "export function check(a: ArrayBuffer, n: number): number;";
const source = [
  "// @oseo-ffi-version 1",
  '// @oseo-ffi-include "probe.h"',
  "// @oseo-ffi recorded",
  "// @oseo-ffi-abi " + signature,
  prototype,
].join("\n");
const parse = (text: string) =>
  parseFfiDeclaration({
    source: text,
    sourceId: "probe.ffi.d.ts",
  });

test("parses byte bounds and retains declaration coordinates", () => {
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const [binding] = parsed.declaration!.bindings;
  assert.equal(binding!.range.start.line, 5);
  assert.equal(binding!.byteRange.start, source.indexOf("export"));
  assert.deepEqual(binding!.parameters, [
    { kind: "bytes", lengthIndex: 1 },
    { kind: "size_t" },
  ]);
  assert.equal(binding!.name, "check");
  assert.equal(binding!.symbol, "recorded");
});

test("rejects incomplete directives and unsupported declaration shapes", () => {
  for (const [original, invalid] of [
    ["version 1", "version 2"],
    ["probe.h", "../probe.h"],
    ["recorded", "x();"],
    ["recorded", "recorded\n// @oseo-ffi other"],
    ["bytes[n]", "bytes[absent]"],
    ["size_t", "int"],
    ["-> int", "-> size_t"],
    ["ArrayBuffer", "string"],
    ["a:", "a?:"],
    ["a:", "{a}:"],
    ["n: number", "...n: number[]"],
    ["n: number", "n = 1"],
    ["n: number", "n: number, extra: number"],
    ["check(", "check<T>("],
    [prototype, prototype + "\n" + prototype],
    ["// @oseo-ffi recorded", "/* @oseo-ffi recorded */"],
  ] as const) {
    const parsed = parse(source.replace(original, invalid));
    assert.equal(parsed.declaration, undefined, invalid);
    assert.ok(parsed.diagnostics[0]!.range.start.line >= 1, invalid);
  }
});

test("private FFI admission preserves original call and export forms", () => {
  const sourceId = "file:///entry.ts";
  const inspect = (text: string) =>
    inspectPrivateFfiEntry({ source: text, sourceId }, "f");
  const prefix = 'import {compare as b} from "./bytes.ffi.js"; ';
  const accepted = inspect(prefix + "export function f(a) { return (b)(a); }");
  assert.deepEqual(accepted.diagnostics, []);
  assert.deepEqual([...accepted.calls.values()], ["b"]);
  for (const text of [
    'import type {X} from "./bytes.ffi.js"; export function f() {}',
    'import * as b from "./bytes.ffi.js"; export function f() {}',
    prefix + "function f() {} export { f };",
    prefix + "export function f() {} export {};",
  ]) {
    assert.equal(inspect(text).diagnostics[0]?.sourceId, "file:///entry.ts");
  }
});
