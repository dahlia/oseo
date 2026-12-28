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

import type { FfiParameter } from "@oseo/compiler";
import type { FfiDescriptorEmitter } from "./pilot.ts";

/** Pass the checked prefix without retaining its address in the adapter. */
export const utf16Parameter: FfiDescriptorEmitter<
  Extract<FfiParameter, { readonly kind: "utf16" }>
> = {
  kind: "utf16",
  preamble: ["    const uint16_t empty_utf16 = 0;"],
  rangeError: true,
  cType: () => "const uint16_t *",
  check: (_parameter, slot) => [
    `    if (!is_string(values[${slot}])) goto type_error;`,
  ],
  bound: ({ lengthIndex }, slot) => [
    `    if ((size_t)n${lengthIndex} > string_object(values[${slot}])->length)`,
    "        goto range_error;",
  ],
  argument: ({ lengthIndex }, slot) =>
    `n${lengthIndex} == 0 ? &empty_utf16 : ` +
    `string_object(values[${slot}])->units`,
};
