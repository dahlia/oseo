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

import type { FfiBinding } from "@oseo/compiler";
import { byteRange } from "./bytes.ts";
import { leaseRange } from "./lease.ts";
import { publishOutputs } from "./outputs.ts";
import { pilotSize } from "./pilot.ts";

/** Native prototype and body within the shared adapter frame. */
export interface SpecialCall {
  readonly types: string;
  readonly lines: readonly string[];
}

/**
 * The provider returns a pointer into the input or a foreign pointer.
 * Equality with a known byte needs no subtraction or ordering of pointers
 * from potentially unrelated objects. End the borrow before allocating.
 */
export function cstringCall(binding: FfiBinding, name: string): SpecialCall {
  const [source] = binding.parameters;
  const append =
    binding.call?.kind === "cstring" && binding.call.termination === "append";
  if (source?.kind !== "lease" && source?.kind !== "range")
    throw new Error("Invalid C string source.");
  const lease = source.kind === "lease";
  const lines = [
    ...(lease
      ? leaseRange.check(source, 0)
      : [
          "    if (!is_typed_array(values[0])) goto type_error;",
          ...byteRange.check(source, 0),
        ]),
    ...pilotSize.check({ kind: "size_t" }, 1),
    "    size_t count = (size_t)n1;",
  ];
  if (append) {
    lines.push(
      "    if (count != lease0->written || count >= lease0->capacity)",
      "        goto range_error;",
      "    size_t length = count;",
      "    result = oseo_private_lease_write(context, lease0, values[0],",
      "        values[1], oseo_number(0));",
      "    if (result.status != OSEO_STATUS_NORMAL) goto done;",
      "    ++count;",
    );
  } else
    lines.push(
      "    if (!count) goto range_error;",
      "    size_t length = count - 1;",
    );
  lines.push(
    "    double returned, out2;",
    "    {",
    ...(lease
      ? [
          "        const char *text = oseo_internal_ffi_lease_borrow(",
          "            lease0, OSEO_LEASE_IN, count);",
          "        if (!text) goto range_error;",
        ]
      : [
          "        if (count > l0) goto range_error;",
          "        const char *text = (const char *)(b0->data + o0);",
        ]),
    "        bool valid = text[length] == 0;",
    "        for (size_t i = 0; valid && i < length; ++i)",
    "            valid = text[i] != 0 && (unsigned char)text[i] <= 127;",
    "        size_t offset = 0;",
    "        if (valid) {",
    "            char *end = NULL;",
    `            returned = ${name}_target(text, &end);`,
    "            while (offset < count && end != text + offset) ++offset;",
    "        }",
    ...(lease ? ["        oseo_internal_ffi_lease_finish(lease0, 0);"] : []),
    "        if (!valid) goto range_error;",
    "        if (offset == count) {",
    '            result = failure(context, "OSEO2001",',
    '                "Invalid internal FFI end pointer.");',
    "            goto done;",
    "        }",
    "        out2 = (double)offset;",
    "    }",
    ...publishOutputs(binding),
  );
  return { types: "const char *, char **", lines };
}
