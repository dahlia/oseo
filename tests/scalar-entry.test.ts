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
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import {
  compileMergedScalars,
  compileScalar,
  ScalarError,
} from "./scalar-entry/compile.ts";

const signature = { parameters: ["number"], result: "number" } as const;
const compile = (body: string, parameter = "x") =>
  compileScalar(
    {
      sourceId: "file:///entry.ts",
      source: `export function scalar(${parameter}) {\n${body}\n}`,
    },
    signature,
  );

test("scalar admission ignores hints and emits no managed frame", async () => {
  const body = "let n = x; if (x < 0) n = -x; return n;";
  const plain = await compile(body);
  assert.equal(await compile(body, "x: boolean"), plain);
  assert.match(plain, /static double oseo_scalar\(double /u);
  assert.doesNotMatch(plain, /Oseo|oseo_(?:roots|collect|frame|alloc)/u);
  assert.match(
    await compileScalar(
      {
        sourceId: "file:///entry.ts",
        source: "export function scalar(x: number) { return !x; }",
      },
      { parameters: ["boolean"], result: "boolean" },
    ),
    /static bool oseo_scalar\(bool /u,
  );
});

test("scalar admission fails closed at the offending source", async () => {
  for (const body of [
    "return scalar(x);",
    "return x.value;",
    "return x + true;",
    "return x == 0;",
    "return y; let y = 1;",
    "return arguments[0];",
    "if (x) return 1; return 2;",
    "if (true) return x;",
    "return x; return false;",
    "let y = 0; y = false; return y;",
    "const y = 0; y = 1; return y;",
    "while (true) {} return 0;",
    "for (let i=0;i<33;i++) {} return x;",
    "for (let i=0;i<32;i++) { i = 0; } return x;",
    "for (let i=0;i<2;i++) for (let j=0;j<2;j++) {} return x;",
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Identify each refusal.
    await assert.rejects(
      compile(body),
      (error) => {
        assert.ok(error instanceof ScalarError, body);
        assert.equal(error.diagnostic.code, "OSEO1001", body);
        assert.equal(error.diagnostic.sourceId, "file:///entry.ts");
        assert.ok(error.diagnostic.range.start.column >= 1);
        return true;
      },
      body,
    );
  }
  await assert.rejects(compile("return x;", "x = 1"), ScalarError);
});

test("scalar calls require trust and a total ABI", async () => {
  const sourceId = "file:///entry.ts";
  const call = (expr: string, type = "double", trusted = true) => {
    const parsed = parseFfiDeclaration({
      sourceId: "file:///probe.ffi.d.ts",
      source: `// @oseo-ffi-version 1
// @oseo-ffi-include "provider.h"
// @oseo-ffi internal_probe
// @oseo-ffi-abi (${type}) -> double
export function probe(n: number): number;
`,
    });
    assert.ok(parsed.declaration);
    return compileScalar(
      {
        sourceId,
        source: `import { probe as f } from "./probe.ffi.js";
export function scalar(x) { return ${expr}; }`,
      },
      signature,
      {
        declaration: parsed.declaration,
        canonicalId: "file:///probe.ffi.js",
        moduleIndex: 0,
        abiVersion: "test",
        sourceHash: "test",
        trustedImporters: new Set(trusted ? [sourceId] : []),
      },
    );
  };
  const header = await call("f(f(x))");
  assert.match(header, /_Generic\(&internal_probe,/u);
  assert.match(header, /double \(\*\)\(void\): 1, default: 0/u);
  assert.match(header, /double \(\*\)\(double\): &internal_probe/u);
  await assert.rejects(call("f(x)", "int"), ScalarError);
  await assert.rejects(call("f(x)", "size_t"), ScalarError);
  await assert.rejects(call("f(x)", "double", false), ScalarError);
  await assert.rejects(call("f(true)"), ScalarError);
  await assert.rejects(call("f(x,x)"), ScalarError);
  await assert.rejects(call("f()"), ScalarError);
  await assert.rejects(call("f?.(x)"), ScalarError);
  await assert.rejects(call("f"), ScalarError);
});

test("merged entries convert known integers without a provider", async () => {
  const sourceId = "file:///entry.ts";
  const merge = (body: string, type = "uint32_t") => {
    const parsed = parseFfiDeclaration({
      sourceId: "file:///probe.ffi.d.ts",
      source: `// @oseo-ffi-version 2
// @oseo-ffi-include "provider.h"
// @oseo-ffi internal_probe
// @oseo-ffi-abi (double) -> ${type}
export function probe(n: number): number;
`,
    });
    assert.ok(parsed.declaration, parsed.diagnostics[0]?.message);
    return compileMergedScalars(
      ["first", "second"].map((exportName) => ({
        exportName,
        input: {
          sourceId: `${sourceId}?${exportName}`,
          source: `import { probe as f } from "./probe.ffi.js";
export function ${exportName}(x) { ${body} }`,
        },
        signature,
        symbol: `oseo_scalar_${exportName}`,
      })),
      {
        declaration: parsed.declaration,
        canonicalId: "file:///probe.ffi.js",
        moduleIndex: 0,
        abiVersion: "test",
        sourceHash: "test",
        trustedImporters: new Set([`${sourceId}?first`, `${sourceId}?second`]),
      },
    );
  };
  const generic = /oseo_internal_number_to_uint32\(/u;
  const header = await merge("const n = f(x) * 3; return (n & 65535) | 0;");
  assert.equal(header.split("_scalar(double a0)").length, 2);
  assert.match(header, /uint32_t \(\*\)\(double\): &internal_probe/u);
  assert.match(header, /^static double oseo_scalar_first\(double /mu);
  assert.match(header, /^static double oseo_scalar_second\(double /mu);
  assert.doesNotMatch(header, /volatile|noinline/u);
  assert.doesNotMatch(header, generic);

  // Each of these can hold a value that no exact integer bounds describe.
  for (const body of [
    "return x & 1;",
    "let n = f(x); n = n / 3; return n | 0;",
    "return (f(x) / 3) | 0;",
    "return (f(x) * f(x)) | 0;",
    "const n = f(x) * 4194304; return (n + n) | 0;",
    "return f(x) % 3 | 0;",
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Identify each body.
    assert.match(await merge(body), generic, body);
  }
  await assert.rejects(merge("return f(x);", "int64_t as safe"), ScalarError);
  await assert.rejects(merge("return f(x);", "size_t"), ScalarError);
  assert.doesNotMatch(await merge("return f(x) >>> 0;", "int16_t"), generic);
  for (const symbol of ["oseo_scalar_signed", "oseo_scalar", "main"]) {
    // eslint-disable-next-line no-await-in-loop -- Identify each name.
    await assert.rejects(
      compileMergedScalars([
        {
          exportName: "entry",
          input: {
            sourceId,
            source: "export function entry(x) { return x; }",
          },
          signature,
          symbol,
        },
      ]),
      /unique scalar entry symbol/u,
      symbol,
    );
  }
});
