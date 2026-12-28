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

import type { FfiByteRange } from "@oseo/compiler";
import type { FfiDescriptorEmitter } from "./pilot.ts";

/**
 * A borrowed range of an ArrayBuffer or a Uint8Array.
 *
 * The locals hold the buffer object, the storage offset and byte length of
 * the argument, and the span the call borrows. The data address appears
 * only in the argument expression, so no interior pointer exists at a
 * safepoint. The offset plus the length cannot wrap: a fixed-length view
 * lies inside its buffer.
 */
export const byteRange: FfiDescriptorEmitter<FfiByteRange> = {
  kind: "range",
  rangeError: true,
  cType: ({ access, pointer }) =>
    (access === "in" ? "const " : "") +
    (pointer === "ubytes" ? "unsigned char *" : "void *"),
  check: (_parameter, slot) => [
    `    OseoArrayBuffer *b${slot};`,
    `    size_t o${slot} = 0, l${slot};`,
    `    if (is_typed_array(values[${slot}])) {`,
    `        OseoTypedArray *view = typed_array_object(values[${slot}]);`,
    "        if (view->element_kind != OSEO_TYPED_ARRAY_UINT8 ||",
    "            view->array_length == SIZE_MAX ||",
    "            !is_array_buffer(view->viewed_buffer)) goto type_error;",
    `        b${slot} = array_buffer_object(view->viewed_buffer);`,
    `        o${slot} = view->byte_offset;`,
    `        l${slot} = view->array_length;`,
    "    } else {",
    `        if (!is_array_buffer(values[${slot}])) goto type_error;`,
    `        b${slot} = array_buffer_object(values[${slot}]);`,
    `        l${slot} = b${slot}->byte_length;`,
    "    }",
    `    if (b${slot}->shared || b${slot}->detached || b${slot}->resizable)`,
    "        goto type_error;",
  ],
  bound: ({ exclusive, lengthIndex }, slot) => [
    `    size_t s${slot} = (size_t)n${lengthIndex};`,
    // A zero-length range passes its own temporary, never the storage.
    `    unsigned char e${slot} = 0;`,
    `    if (s${slot} > l${slot}) goto range_error;`,
    // Each pair is checked once, at its later position.
    ...exclusive.flatMap((other) =>
      other < slot
        ? [
            `    if (b${slot} == b${other} && s${slot} && s${other} &&`,
            `        o${slot} < o${other} + s${other} &&`,
            `        o${other} < o${slot} + s${slot}) goto range_error;`,
          ]
        : [],
    ),
  ],
  argument: (_parameter, slot) =>
    `s${slot} ? b${slot}->data + o${slot} : &e${slot}`,
};
