/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * The fixed C templates incorporated into compiled programs are under
 * the MIT license. The GPL notice covers the surrounding code. See
 * docs/runtime-support-surface.md for the licensing boundary.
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

import type { FfiInteger } from "@oseo/compiler";
import type { FfiDescriptorEmitter, FfiResultEmitter } from "./pilot.ts";

const safeLimit = "9007199254740991";

function declarations(integer: FfiInteger): readonly string[] {
  const { cType, bits, signed } = integer;
  if (
    !/^(?:[A-Za-z_][A-Za-z0-9_]*|unsigned int)$/u.test(cType) ||
    ![8, 16, 32, 64].includes(bits)
  ) {
    throw new Error("Invalid C integer descriptor.");
  }
  const width = `sizeof(${cType}) * CHAR_BIT == ${bits}`;
  // Check the compatible integer type, including target-dependent char.
  const sign = signed
    ? "char: CHAR_MIN < 0, signed char: 1, short: 1, int: 1, " +
      "long: 1, long long: 1,"
    : "unsigned char: 1, unsigned short: 1, unsigned int: 1, " +
      "unsigned long: 1, unsigned long long: 1, char: CHAR_MIN == 0,";
  const max = (1n << BigInt(bits - Number(signed))) - 1n;
  const maximum = signed
    ? [
        "    char: CHAR_MAX, signed char: SCHAR_MAX, short: SHRT_MAX,",
        "    int: INT_MAX, long: LONG_MAX, long long: LLONG_MAX,",
        `    default: 0) == INT64_C(${max}), "FFI scalar maximum");`,
      ]
    : [
        "    char: CHAR_MAX, unsigned char: UCHAR_MAX, " +
          "unsigned short: USHRT_MAX,",
        "    unsigned int: UINT_MAX, unsigned long: ULONG_MAX,",
        "    unsigned long long: ULLONG_MAX,",
        `    default: 0) == UINT64_C(${max}), "FFI scalar maximum");`,
      ];
  return [
    `_Static_assert(${width} && _Generic((${cType})0,`,
    `    ${sign}`,
    `    default: 0), "FFI scalar width or signedness: ${cType}");`,
    `_Static_assert(_Generic((${cType})0,`,
    ...maximum,
    ...(signed
      ? [
          `_Static_assert(_Generic((${cType})0,`,
          "    char: CHAR_MIN, signed char: SCHAR_MIN, short: SHRT_MIN,",
          "    int: INT_MIN, long: LONG_MIN, long long: LLONG_MIN,",
          `    default: 0) == -INT64_C(${max}) - 1, "FFI scalar minimum");`,
        ]
      : []),
  ];
}

function exclusiveUpper({ bits, signed }: FfiInteger): string {
  // An exclusive power-of-two bound is exact as binary64, including 2**64.
  return `0x1p${bits - Number(signed)}`;
}

function numberCheck(integer: FfiInteger, slot: number): readonly string[] {
  const name = `n${slot}`;
  const limit = exclusiveUpper(integer);
  const wide = integer.bits === 64;
  const min = integer.signed ? (wide ? `-${safeLimit}.0` : `-${limit}`) : "0";
  const max = wide ? `<= ${safeLimit}.0` : `< ${limit}`;
  return [
    `    if (!is_number(values[${slot}])) goto type_error;`,
    `    double ${name} = number_value(values[${slot}]);`,
    `    if (!(${name} >= ${min} && ${name} ${max}) ||`,
    `        trunc(${name}) != ${name}) goto range_error;`,
  ];
}

function bigintCheck(integer: FfiInteger, slot: number): readonly string[] {
  const value = `values[${slot}]`;
  const compare = `oseo_internal_bigint_compare_number(${value}`;
  const limit = exclusiveUpper(integer);
  const min = integer.signed ? `-${limit}` : "0";
  const raw = `raw${slot}`;
  const lines = [
    `    if (!is_bigint(${value})) goto type_error;`,
    `    if (${compare}, ${min}) < 0 ||`,
    `        ${compare}, ${limit}) >= 0) goto range_error;`,
    `    uint64_t ${raw} = oseo_internal_bigint_to_raw_uint64(${value});`,
  ];
  if (!integer.signed) return [...lines, `    uint64_t n${slot} = ${raw};`];
  // Decode the negative half without an out-of-range unsigned-to-signed cast.
  return [
    ...lines,
    `    int64_t n${slot} = ${raw} <= INT64_MAX ? (int64_t)${raw}`,
    `        : -1 - (int64_t)(UINT64_MAX - ${raw});`,
  ];
}

/** Integer arguments are checked completely before the first C cast. */
export const scalarParameter: FfiDescriptorEmitter<FfiInteger> = {
  kind: "integer",
  rangeError: true,
  declarations,
  cType: ({ cType }) => cType,
  check: (integer, slot) =>
    integer.carrier === "number"
      ? numberCheck(integer, slot)
      : bigintCheck(integer, slot),
  bound: () => [],
  argument: ({ cType }, slot) => `(${cType})n${slot}`,
};

function resultHasBounds({ bits, carrier }: FfiInteger): boolean {
  return bits === 64 && carrier === "number";
}

function numberResult(integer: FfiInteger): readonly string[] {
  const lines: string[] = [];
  if (resultHasBounds(integer)) {
    const max = `${integer.signed ? "INT64_C" : "UINT64_C"}(${safeLimit})`;
    const tooSmall = integer.signed ? ` || value < -${max}` : "";
    lines.push(
      `    if (value > ${max}${tooSmall})`,
      "        goto result_range_error;",
    );
  }
  lines.push("    result = normal(oseo_number((double)value));");
  return lines;
}

function bigintResult(integer: FfiInteger): readonly string[] {
  const sign = integer.signed ? "value < 0" : "false";
  const magnitude = integer.signed
    ? "        negative ? UINT64_C(0) - raw : raw, negative);"
    : "        raw, negative);";
  return [
    `    bool negative = ${sign};`,
    "    uint64_t raw = (uint64_t)value;",
    "    result = oseo_internal_bigint_from_uint64(context,",
    magnitude,
  ];
}

/** Retain the native result until its exact representation is checked. */
export const scalarResult: FfiResultEmitter<FfiInteger> = {
  declarations,
  cType: ({ cType }) => cType,
  rangeError: resultHasBounds,
  convert: (integer, call) => [
    `    ${integer.cType} value = ${call};`,
    ...(integer.carrier === "number"
      ? numberResult(integer)
      : bigintResult(integer)),
  ],
};
