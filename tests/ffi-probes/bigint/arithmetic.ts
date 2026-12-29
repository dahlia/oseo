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

import {
  openBigIntView,
  bigintLimbCount,
  bigintLimbAt,
  bigintIsNegative,
  publishBigInt,
  // @ts-expect-error Only the composed runtime resolves this private module.
} from "oseo:private/bigint";
// @ts-expect-error Only the composed runtime resolves this private module.
import { acquireU32, readLease, writeLease } from "oseo:private/lease";

export function arithmetic(
  multiply: boolean,
  left: bigint,
  right: bigint,
): bigint {
  let a: symbol = openBigIntView(left);
  let b: symbol = openBigIntView(right);
  let aLength: number = bigintLimbCount(a);
  let bLength: number = bigintLimbCount(b);
  let aNegative: boolean = bigintIsNegative(a);
  const bNegative: boolean = bigintIsNegative(b);
  const base = 1073741824;
  const halfBase = 32768;
  const halfMask = halfBase - 1;

  if (multiply) {
    const length = aLength + bLength;
    const output = acquireU32(length);
    for (var zero = 0; zero < length; zero++) writeLease(output, zero, 0);
    var productCarry = 0;
    for (var i = 0; i < aLength; i++) {
      var x: number = bigintLimbAt(a, i);
      var xLow = x & halfMask;
      var xHigh = x >>> 15;
      productCarry = 0;
      for (var j = 0; j < bLength; j++) {
        var y: number = bigintLimbAt(b, j);
        var yLow = y & halfMask;
        var yHigh = y >>> 15;
        var index = i + j;
        var previous: number = readLease(output, index);
        // Split each 30-bit limb in half. Each intermediate fits in u32,
        // so unsigned right shifts divide it exactly, rounding down.
        var low = xLow * yLow + previous + productCarry;
        var middle = xHigh * yLow + xLow * yHigh + (low >>> 15);
        productCarry = xHigh * yHigh + (middle >>> 15);
        writeLease(
          output,
          index,
          (low & halfMask) + (middle & halfMask) * halfBase,
        );
      }
      writeLease(output, i + bLength, productCarry);
    }
    return publishBigInt(output, length, aNegative !== bNegative);
  }

  const subtract = aNegative !== bNegative;
  if (subtract) {
    let swap = aLength < bLength;
    if (aLength === bLength) {
      for (var compare = aLength - 1; compare >= 0; compare--) {
        var first: number = bigintLimbAt(a, compare);
        var second: number = bigintLimbAt(b, compare);
        if (first !== second) {
          swap = first < second;
          break;
        }
      }
    }
    if (swap) {
      const oldA = a;
      a = b;
      b = oldA;
      const oldLength = aLength;
      aLength = bLength;
      bLength = oldLength;
      aNegative = bNegative;
    }
  }
  const length = aLength > bLength ? aLength : bLength;
  const output = acquireU32(length + 1);
  let carry = 0;
  for (var limb = 0; limb < length; limb++) {
    var augend: number = limb < aLength ? bigintLimbAt(a, limb) : 0;
    var addend: number = limb < bLength ? bigintLimbAt(b, limb) : 0;
    if (subtract) {
      var difference = augend - addend - carry;
      carry = difference < 0 ? 1 : 0;
      writeLease(output, limb, difference + carry * base);
    } else {
      var sum = augend + addend + carry;
      carry = sum >>> 30;
      writeLease(output, limb, sum - carry * base);
    }
  }
  writeLease(output, length, subtract ? 0 : carry);
  return publishBigInt(output, length + 1, aNegative);
}
