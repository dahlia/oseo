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

// @ts-expect-error Only the composed runtime resolves this private module.
import { tableLength, tableRead } from "oseo:private/table";

export function uppercase(codePoint: number, component: number): number {
  if (component === -2) return tableRead("lowercase", 0, 0);
  if (codePoint < 0 || codePoint > 0x10ffff || codePoint >>> 0 !== codePoint) {
    return -2;
  }

  let low = 0;
  let high = tableLength("uppercase");
  let middle = 0;
  let candidate = 0;
  let length = 0;
  let offset = 0;
  while (low < high) {
    middle = low + ((high - low) >>> 1);
    candidate = tableRead("uppercase", middle, 0);
    if (candidate < codePoint) {
      low = middle + 1;
    } else if (candidate > codePoint) {
      high = middle;
    } else {
      length = tableRead("uppercase", middle, 2);
      if (component === -1) return length;
      if (
        component < 0 ||
        component >= length ||
        component >>> 0 !== component
      ) {
        return -2;
      }
      offset = tableRead("uppercase", middle, 1);
      return tableRead("mapping_values", offset + component, 0);
    }
  }
  if (component === -1) return 1;
  return component === 0 ? codePoint : -2;
}
