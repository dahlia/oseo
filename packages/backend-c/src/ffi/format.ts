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
import type { SpecialCall } from "./cstring.ts";
import { leaseRange } from "./lease.ts";
import { pilotDouble, pilotInt, pilotSize } from "./pilot.ts";

/** Use only reviewed literals, even when the caller supplies a binding. */
export function formatCall(binding: FfiBinding, name: string): SpecialCall {
  const [lease] = binding.parameters;
  if (lease?.kind !== "lease" || binding.call?.kind !== "format")
    throw new Error("Invalid formatter destination.");
  const { literal } = binding.call;
  const lines = [
    ...leaseRange.check(lease, 0),
    ...pilotSize.check({ kind: "size_t" }, 1),
  ];
  let tail: string;
  if (literal === "%.*g" || literal === "%.*e") {
    const max = literal === "%.*g" ? 17 : 16;
    lines.push(
      ...pilotInt.check({ kind: "int" }, 2),
      `    if (n2 < 0 || n2 > ${max}) goto range_error;`,
      ...pilotDouble.check({ kind: "double" }, 3),
    );
    tail = `"${literal}", (int)n2, n3`;
  } else if (literal === "%.17g") {
    lines.push(...pilotDouble.check({ kind: "double" }, 2));
    tail = '"%.17g", n2';
  } else if (literal === "e%+ld") {
    lines.push(
      ...pilotInt.check({ kind: "int" }, 2),
      "    if (n2 < -324 || n2 > 309) goto range_error;",
    );
    tail = '"e%+ld", (long)n2';
  } else throw new Error("Invalid constant format.");
  lines.push(
    "    size_t capacity = (size_t)n1;",
    "    char *dst = oseo_internal_ffi_lease_borrow(",
    "        lease0, OSEO_LEASE_OUT, capacity);",
    "    if (!dst) goto range_error;",
    // A zero-filled destination cannot distinguish a missing terminator.
    "    memset(dst, 0xff, capacity);",
    `    int written = ${name}_target(dst, capacity, ${tail});`,
    "    if (written < 0) {",
    "        oseo_internal_ffi_lease_finish(lease0, 0);",
    "    } else if ((size_t)written >= capacity) {",
    "        oseo_internal_ffi_lease_finish(lease0, 0);",
    "    } else {",
    "        bool valid = written > 0 && dst[written] == 0;",
    "        for (int i = 0; valid && i < written; ++i)",
    "            valid = dst[i] != 0 && (unsigned char)dst[i] <= 127;",
    "        if (!oseo_internal_ffi_lease_finish(",
    "                lease0, valid ? written : 0) || !valid)",
    "            goto range_error;",
    "    }",
    "    result = normal(oseo_number(written));",
  );
  return { types: "char *, size_t, const char *, ...", lines };
}
