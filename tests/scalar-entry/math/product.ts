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

/** `Math.imul()`, from half words whose products binary64 holds exactly. */
export function product(x: number, y: number): number {
  const left = toUint32(x);
  const right = toUint32(y);
  const low = left & 65535;
  const middle = (left >>> 16) * (right & 65535) + low * (right >>> 16);
  return (low * (right & 65535) + (middle & 65535) * 65536) | 0;
}
