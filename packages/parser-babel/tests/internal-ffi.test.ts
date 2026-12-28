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
import { createFfiDeclarationParser } from "../src/ffi/table.ts";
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

test("version 2 accepts pilot descriptors and checks the size_t width", () => {
  const pilot = [
    source,
    "// @oseo-ffi convert",
    "// @oseo-ffi-abi (int, double) -> double",
    "export function convert(n: number, x: number): number;",
    "// @oseo-ffi reset",
    "// @oseo-ffi-abi () -> void",
    "export function reset(): void;",
  ].join("\n");
  const version1 = parse(pilot);
  assert.deepEqual(version1.diagnostics, []);
  const version2 = parse(pilot.replace("version 1", "version 2"));
  assert.deepEqual(version2.diagnostics, []);
  assert.deepEqual(version2.declaration?.bindings[0]?.parameters, [
    { kind: "bytes", lengthIndex: 1 },
    {
      kind: "integer",
      cType: "size_t",
      bits: 64,
      signed: false,
      carrier: "number",
    },
  ]);
  assert.deepEqual(
    version2.declaration?.bindings.slice(1),
    version1.declaration?.bindings.slice(1),
  );
});

test("rejects an unknown declaration version at the directive", () => {
  const unknown = parse(source.replace("version 1", "version 3"));
  assert.equal(unknown.declaration, undefined);
  assert.equal(unknown.diagnostics[0]?.range.start.line, 1);
  assert.match(unknown.diagnostics[0]?.message ?? "", /version/u);
});

test("version 1 rejects a version 2 descriptor", () => {
  const parseWithV2 = createFfiDeclarationParser([
    {
      name: "void",
      since: 1,
      result: { kind: "void", type: "TSVoidKeyword" },
    },
    {
      name: "int32_t",
      since: 2,
      parameter: (suffix, type) =>
        suffix === "" && type?.type === "TSNumberKeyword"
          ? { kind: "int" }
          : undefined,
    },
  ]);
  const text = [
    "// @oseo-ffi-version 1",
    '// @oseo-ffi-include "probe.h"',
    "// @oseo-ffi recorded",
    "// @oseo-ffi-abi (int32_t) -> void",
    "export function check(n: number): void;",
  ].join("\n");
  const input = { sourceId: "probe.ffi.d.ts", source: text };
  const rejected = parseWithV2(input);
  assert.equal(rejected.declaration, undefined);
  assert.equal(rejected.diagnostics[0]?.range.start.line, 5);

  const version2 = text.replace("version 1", "version 2");
  const admitted = parseWithV2({ ...input, source: version2 });
  assert.deepEqual(admitted.diagnostics, []);
  assert.deepEqual(admitted.declaration?.bindings[0]?.parameters, [
    { kind: "int" },
  ]);
  assert.equal(parse(text).declaration, undefined);
  assert.deepEqual(parse(version2).diagnostics, []);
});

test("rejects repeated descriptor names when building the table", () => {
  assert.throws(
    () =>
      createFfiDeclarationParser([
        { name: "int32_t", since: 1 },
        { name: "int32_t", since: 1 },
      ]),
    /duplicate FFI descriptor: int32_t/u,
  );
});

test("rejects incomplete directives and unsupported declaration shapes", () => {
  for (const [original, invalid] of [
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
