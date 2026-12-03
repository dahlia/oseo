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
import fc from "fast-check";

import { emitFfiAdapter } from "../../packages/backend-c/src/index.ts";
import { parseFfiDeclaration } from "../../packages/parser-babel/src/index.ts";
import type { FfiParameter } from "../../packages/compiler/src/index.ts";

const { assertProperty, propertySize } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);

const parse = (text: string) =>
  parseFfiDeclaration({
    sourceId: "fixture.ffi.d.ts",
    source: text,
  });

const maxLength = propertySize() === "large" ? 24 : 8;
const scalar = fc.constantFrom(
  "int" as const,
  "double" as const,
  "size_t" as const,
);
const parameters = fc.array(fc.oneof(scalar, fc.nat(255)), { maxLength });

test("FFI declarations retain scalar order and byte bounds", () => {
  assertProperty(
    "FFI C parameter types and byte bound positions",
    fc.property(
      parameters,
      fc.nat(255),
      fc.constantFrom("void", "int", "double"),
      (parts, position, result) => {
        const lengthIndex = position % (parts.length + 1);
        const ordered = parts.toSpliced(lengthIndex, 0, "size_t");
        const counts = ordered.flatMap((kind, index) =>
          kind === "size_t" ? [index] : [],
        );
        const model: FfiParameter[] = ordered.map((kind) =>
          kind !== "int" && kind !== "double" && kind !== "size_t"
            ? { kind: "bytes", lengthIndex: counts[kind % counts.length]! }
            : { kind },
        );
        const abi = model.map((p) =>
          p.kind === "bytes" ? `bytes[p${p.lengthIndex}]` : p.kind,
        );
        const formals = model.map(
          (p, i) => `p${i}: ${p.kind === "bytes" ? "ArrayBuffer" : "number"}`,
        );
        const source = [
          "// @oseo-ffi-version 1",
          '// @oseo-ffi-include "probe.h"',
          "// @oseo-ffi external",
          `// @oseo-ffi-abi (${abi}) -> ${result}`,
          `export function fn(${formals}): ` +
            (result === "void" ? "void;" : "number;"),
        ].join("\n");
        const parsed = parse(source);
        assert.deepEqual(parsed.diagnostics, []);
        assert.deepEqual(parsed.declaration!.bindings[0]!.parameters, model);
        const { source: adapter } = emitFfiAdapter(
          {
            declaration: parsed.declaration!,
            canonicalId: "fixture.ffi.js",
            moduleIndex: 0,
            abiVersion: "1",
            sourceHash: "property",
            trustedImporters: new Set(),
          },
          new Map([["probe.h", "probe.h"]]),
        );
        const types = model
          .map((p) => (p.kind === "bytes" ? "const void *" : p.kind))
          .join(", ");
        assert.ok(adapter.includes(`${result} (*)(${types}): &external`));
        assert.equal(
          parse(
            source.replace(
              `p${lengthIndex}: number`,
              `p${lengthIndex}: ArrayBuffer`,
            ),
          ).declaration,
          undefined,
        );
      },
    ),
    {
      profile: "internal-ffi-v1",
      domain: "FFI scalar and byte signatures",
      numRuns: 32,
      seed: 0x6000b100,
      sizeLimit: `${maxLength} + 1 parameters`,
      timeLimitMilliseconds: 10_000,
    },
  );
});
