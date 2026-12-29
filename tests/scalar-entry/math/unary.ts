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

import { toUint32 } from "./word.ffi.js";

/** `Math.round()` for 0, `Math.sign()` for 1, and `Math.clz32()` for 2. */
export function unary(op: number, x: number): number {
  if (op === 0) {
    // Subtraction leaves zero for every finite Number and NaN otherwise.
    if (x - x !== 0) return x;
    if (x === 0) return x;
    // Next to 2^52, binary64 has no fraction bits left. Adding it rounds
    // to the nearest integer, with ties to even, and subtracting is exact.
    if (x > 0) {
      if (x < 0.5) return 0;
      if (x >= 4503599627370496) return x;
      const nearest = x + 4503599627370496 - 4503599627370496;
      if (x - nearest === 0.5) return nearest + 1;
      return nearest;
    }
    if (x >= -0.5) return -0;
    if (x <= -4503599627370496) return x;
    const nearest = x - 4503599627370496 + 4503599627370496;
    if (x - nearest === 0.5) return nearest + 1;
    return nearest;
  }
  if (op === 1) {
    if (x !== x) return x;
    if (x === 0) return x;
    if (x < 0) return -1;
    return 1;
  }
  let word = toUint32(x);
  if (word === 0) return 32;
  let zeros = 0;
  if (word < 65536) {
    zeros = 16;
    word = word * 65536;
  }
  if (word < 16777216) {
    zeros = zeros + 8;
    word = word * 256;
  }
  if (word < 268435456) {
    zeros = zeros + 4;
    word = word * 16;
  }
  if (word < 1073741824) {
    zeros = zeros + 2;
    word = word * 4;
  }
  if (word < 2147483648) return zeros + 1;
  return zeros;
}
