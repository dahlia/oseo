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

import type { FfiDescriptorParser } from "./pilot.ts";

/** Primitive String prefix bounded by a Number carried as size_t. */
export const utf16Descriptor: FfiDescriptorParser = {
  name: "utf16",
  since: 2,
  parameter(suffix, type, { names, parts }) {
    const match = /^\s*\[\s*([$\p{ID_Start}_][$\p{ID_Continue}_]*)\s*\]$/u.exec(
      suffix,
    );
    if (match == null || type?.type !== "TSStringKeyword") return undefined;
    const lengthIndex = names.indexOf(match[1]);
    const count = parts[lengthIndex];
    if (count == null || !/^size_t(?:\s+as\s+safe)?$/u.test(count)) {
      return undefined;
    }
    return { kind: "utf16", lengthIndex };
  },
};
