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

import type { FfiBinding } from "@oseo/compiler";

const directive = /^@oseo-ffi-format\s+"([^"]+)"\s+\(([^()]*)\)$/u;
const destination = /^out lease u8\[([^\s,\]]+)\]\s*,\s*size_t\s*,\s*format$/u;
const precision = /^(int|u?int8_t) in 0\.\.(1[67])\s*,\s*double$/u;

interface FormatSignature {
  readonly signature: string;
  readonly call: Extract<NonNullable<FfiBinding["call"]>, { kind: "format" }>;
}

/**
 * The four literal spellings determine the complete variadic tail. The
 * admitted eight-bit integers promote to int on every target. The exponent
 * fits the checked int carrier and is widened to long at the call site.
 */
export function parseFormat(
  text: string,
  abi: string,
): FormatSignature | undefined {
  const match = directive.exec(text);
  const output = destination.exec(abi.trim());
  if (!match || !output) return undefined;
  const literal = match[1];
  const args = match[2]!.trim();
  const prefix = `out lease u8[${output[1]}], size_t, `;
  if (literal === "%.*g" || literal === "%.*e") {
    const expected = literal === "%.*g" ? 17 : 16;
    const actual = precision.exec(args);
    if (!actual || Number(actual[2]) !== expected) return undefined;
    return {
      signature: prefix + "int, double",
      call: { kind: "format", literal },
    };
  }
  if (literal === "%.17g" && args === "double")
    return { signature: prefix + "double", call: { kind: "format", literal } };
  if (literal === "e%+ld" && args === "long")
    return { signature: prefix + "int", call: { kind: "format", literal } };
  return undefined;
}
