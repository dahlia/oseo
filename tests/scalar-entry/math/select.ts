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
import type { CompilerHost } from "../../../packages/compiler/src/index.ts";
import { selectScalar, type Selection } from "../runtime.ts";

function replaceOnce(source: string, from: string, to: string): string {
  assert.equal(source.split(from).length, 2, from);
  return source.replace(from, to);
}

/**
 * Route the `math-scalar` unit to its TypeScript bodies. Only tests and the
 * resource probe can ask for it. The default runtime keeps the C helpers.
 */
export function selectMathScalar(host: CompilerHost): Promise<Selection> {
  return selectScalar(host, {
    declaration: new URL("word.ffi.d.ts", import.meta.url),
    header: "runtime_internal.h",
    provider: "runtime_primitive.c",
    symbol: "oseo_internal_number_to_uint32",
    merged: [
      {
        entry: new URL("unary.ts", import.meta.url),
        exportName: "unary",
        symbol: "oseo_scalar_unary",
        signature: { parameters: ["number", "number"], result: "number" },
      },
      {
        entry: new URL("product.ts", import.meta.url),
        exportName: "product",
        symbol: "oseo_scalar_product",
        signature: { parameters: ["number", "number"], result: "number" },
      },
    ],
    site: "runtime_math.c",
    include(original) {
      const start = original.indexOf("/*\n * Math.round,");
      const end = original.indexOf("/*\n * The realm's xorshift");
      assert.ok(start > 0 && end > start);
      let source =
        original.slice(0, start) +
        '#include "scalar.h"\n\n' +
        original.slice(end);
      const first =
        "    switch ((OseoMathOperation)operation) {\n" +
        "        case OSEO_MATH_ABS:";
      source = replaceOnce(source, first, `    double selector;\n${first}`);
      for (const [index, name] of ["round", "sign", "clz32"].entries()) {
        source = replaceOnce(
          source,
          `return math_${name}(value);`,
          `selector = ${index}.0; break;`,
        );
      }
      const last =
        "        case OSEO_MATH_TRUNC: return trunc(value);\n" +
        "        default: return NAN;\n    }\n";
      source = replaceOnce(
        source,
        last,
        `${last}    return oseo_scalar_unary(selector, value);\n`,
      );
      return replaceOnce(
        source,
        "math_imul(first, second)",
        "oseo_scalar_product(first, second)",
      );
    },
  });
}
