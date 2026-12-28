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
import { runNativeUnits } from "../../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../../packages/host/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../native-toolchain.ts";
import { compileScalar } from "../scalar-entry/compile.ts";

const { assertAsyncProperty } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);

const operators = [
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  ">>>",
  "**",
];
const originals = [
  "add",
  "subtract",
  "multiply",
  "divide",
  "remainder",
  "bitwise_and",
  "bitwise_or",
  "bitwise_xor",
  "shift_left",
  "shift_right",
  "shift_right_unsigned",
  "exponentiate",
];

function literal(n: number): string {
  if (Number.isNaN(n)) return "NAN";
  if (!Number.isFinite(n)) return n < 0 ? "-INFINITY" : "INFINITY";
  return Object.is(n, -0) ? "-0.0" : n.toExponential();
}

// Compare the same scalar computation with each host and the generic C ABI.
// Restrict the host power oracle to exact cases. The C comparison covers
// every pair, including implementation-dependent rounded libm results.
function rows(x: number, y: number): string {
  const results = [
    x + y,
    x - y,
    x * y,
    x / y,
    x % y,
    x & y,
    x | y,
    x ^ y,
    x << y,
    x >> y,
    x >>> y,
    x ** y,
  ];
  const exact =
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    (Math.abs(x) <= 1 && Number.isInteger(x)) ||
    y === 0;
  const values = results.map(literal).join(",");
  return `{${literal(x)},${literal(y)},${exact},{${values}}}`;
}

const edges = [
  0,
  -0,
  1,
  -1,
  Infinity,
  -Infinity,
  NaN,
  Number.MIN_VALUE,
  Number.MAX_VALUE,
  2 ** 31,
  2 ** 32 - 1,
  2 ** 32 + 1,
  -3.5,
  31,
  32,
  63,
];
const operand = fc.oneof(fc.double(), fc.constantFrom(...edges));

test(
  "scalar binary64 operations match generic C and host arithmetic",
  {
    skip: nativeTarget == null ? "requires a supported native host" : false,
  },
  async () => {
    const host = process.versions.deno ? createDenoHost() : createNodeHost();
    const header = await compileScalar(
      {
        sourceId: "file:///operators.ts",
        source: `export function scalar(i, x, y) {
  ${operators.map((op, i) => `if (i === ${i}) return x ${op} y;`).join("\n")}
      if (i === 12) return ~x;
      return -x;
    }`,
      },
      { parameters: ["number", "number", "number"], result: "number" },
    );
    await assertAsyncProperty(
      "scalar arithmetic",
      fc.asyncProperty(
        fc.array(fc.tuple(operand, operand), {
          minLength: 1,
          maxLength: 32,
        }),
        async (pairs) => {
          const source = `${header}
#include <stdio.h>
static OseoResult (*const original[])(OseoContext *, OseoValue, OseoValue) = {
    ${originals.map((name) => "oseo_" + name).join(",\n    ")}
};
static const struct {
    double x, y;
    bool exact;
    double expected[12];
} cases[] = {
${[
  ...edges.flatMap((x) => edges.map((y) => rows(x, y))),
  ...pairs.map(([x, y]) => rows(x, y)),
].join(",\n")}
};
int main(void) {
    OseoContext ctx;
    oseo_context_init(&ctx, "scalar", 6);
    for (size_t j = 0; j < sizeof cases / sizeof *cases; ++j) {
        double x = cases[j].x, y = cases[j].y;
        OseoResult complement = oseo_bitwise_not(&ctx, oseo_number(x));
        if (complement.status != OSEO_STATUS_NORMAL ||
            complement.value != oseo_number(oseo_scalar(12, x, y)) ||
            oseo_number(-x) != oseo_number(oseo_scalar(13, x, y))) return 2;
        for (size_t i = 0; i < 12; ++i) {
            double n = oseo_scalar((double)i, x, y);
            OseoResult c = original[i](&ctx, oseo_number(x), oseo_number(y));
            if (c.status != OSEO_STATUS_NORMAL || c.value != oseo_number(n)
                || ((i != 11 || cases[j].exact) &&
                    oseo_number(cases[j].expected[i]) != oseo_number(n))) {
                fprintf(stderr, "case %zu op %zu: %a %a -> %a\\n",
                        j, i, x, y, n);
                return 1;
            }
        }
    }
    oseo_context_destroy(&ctx);
    return 0;
}
`;
          const result = await runNativeUnits(
            {
              sources: [{ source, sourceName: "operators.c" }],
              prebuiltObjectPaths: [],
            },
            "operators.c",
            host,
            nativeToolchain,
            "enabled",
            undefined,
            nativeBuildConfiguration,
          );
          assert.equal(result.exitStatus, 0, result.stderr);
        },
      ),
      {
        domain: "binary64 pairs and masked shifts",
        profile: "scalar-entry",
        numRuns: 6,
        seed: 0x6000ae00,
        sizeLimit: "32 pairs plus the fixed edge matrix",
        timeLimitMilliseconds: 240000,
      },
    );
  },
);
