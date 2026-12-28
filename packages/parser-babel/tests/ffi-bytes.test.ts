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
import { parseFfiDeclaration } from "../src/index.ts";

const source = [
  "// @oseo-ffi-version 2",
  '// @oseo-ffi-include "ranges.h"',
  "// @oseo-ffi exchange",
  "// @oseo-ffi-abi (size_t, in ubytes[n], out bytes [ m ], size_t," +
    " inout ubytes[n], in bytes[m]) -> int",
  "export function exchange(",
  "  n: number, a: ArrayBuffer, b: Uint8Array, m: number,",
  "  c: ArrayBuffer | Uint8Array, d: Uint8Array | ArrayBuffer): number;",
].join("\n");
const parse = (text: string) =>
  parseFfiDeclaration({ source: text, sourceId: "ranges.ffi.d.ts" });

test("byte ranges record access, pointee, bound, and conflicts", () => {
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const range = { kind: "range" } as const;
  const { parameters } = parsed.declaration!.bindings[0]!;
  assert.deepEqual(
    [parameters[1], parameters[2], ...parameters.slice(4)],
    [
      {
        ...range,
        access: "in",
        pointer: "ubytes",
        lengthIndex: 0,
        exclusive: [2, 4],
      },
      {
        ...range,
        access: "out",
        pointer: "bytes",
        lengthIndex: 3,
        exclusive: [1, 2, 4, 5],
      },
      {
        ...range,
        access: "inout",
        pointer: "ubytes",
        lengthIndex: 0,
        exclusive: [1, 2, 4, 5],
      },
      {
        ...range,
        access: "in",
        pointer: "bytes",
        lengthIndex: 3,
        exclusive: [2, 4],
      },
    ],
  );
});

test("version 1 refuses byte range descriptors", () => {
  const rejected = parse(source.replace("version 2", "version 1"));
  assert.equal(rejected.declaration, undefined);
  assert.equal(rejected.diagnostics[0]?.range.start.line, 5);
});

test("rejects malformed ranges and disagreeing storage types", () => {
  for (const [original, invalid] of [
    ["in ubytes[n]", "inubytes[n]"],
    ["in ubytes[n]", "in ubytes"],
    ["in ubytes[n]", "in ubytes[]"],
    ["in ubytes[n]", "in ubytes[absent]"],
    ["in ubytes[n]", "in ubytes[a]"],
    ["in ubytes[n]", "in ubytes[n+1]"],
    ["in ubytes[n]", "in ubytes[n] x"],
    ["in ubytes[n]", "in chars[n]"],
    ["in ubytes[n]", "const ubytes[n]"],
    ["(size_t", "(int"],
    ["(size_t", "(double"],
    ["(size_t", "(size_t as safe"],
    ["(size_t", "(uint32_t"],
    ["-> int", "-> out bytes[n]"],
    ["-> int", "-> in"],
    ["a: ArrayBuffer", "a: string"],
    ["a: ArrayBuffer", "a: SharedArrayBuffer"],
    ["a: ArrayBuffer", "a: DataView"],
    ["a: ArrayBuffer", "a: Uint8ClampedArray"],
    ["a: ArrayBuffer", "a: Uint8Array<ArrayBuffer>"],
    ["a: ArrayBuffer", "a: Uint8Array | null"],
    ["a: ArrayBuffer", "a: Uint8Array | Uint8Array"],
    ["a: ArrayBuffer", "a: any"],
    ["a: ArrayBuffer", "a?: ArrayBuffer"],
  ] as const) {
    assert.ok(source.includes(original), original);
    const parsed = parse(source.replace(original, invalid));
    assert.equal(parsed.declaration, undefined, invalid);
    assert.equal(parsed.diagnostics[0]?.range.start.line, 5, invalid);
  }
});

test("a writable range refuses a version 1 borrow in its signature", () => {
  const mixed = source.replace("in ubytes[n]", "bytes[n]");
  assert.equal(parse(mixed).declaration, undefined);
  const readOnly = parse(
    mixed.replace("out bytes", "in bytes").replace("inout", "in"),
  );
  assert.deepEqual(readOnly.diagnostics, []);
});
