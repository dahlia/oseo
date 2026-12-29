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

import type { FfiLeaseRange } from "@oseo/compiler";
import type { FfiDescriptorEmitter } from "./pilot.ts";

function range({ access, lengthIndex }: FfiLeaseRange, slot: number) {
  const mode = `OSEO_LEASE_${access.toUpperCase()}`;
  return `lease${slot}, ${mode}, (size_t)n${lengthIndex}`;
}

/**
 * A token belongs to the calling activation. Even a reentrant entry
 * presented with that same token cannot borrow through its own frame.
 * No side effects precede the provider call's argument list.
 */
export const leaseRange: FfiDescriptorEmitter<FfiLeaseRange> = {
  kind: "lease",
  rangeError: true,
  preamble: ["    bool lease_seen = false;"],
  cType: ({ width, access }) =>
    `${access === "in" ? "const " : ""}uint${width}_t *`,
  check: ({ width }, slot) => [
    `    OseoPrivateLease *lease${slot} = oseo_internal_ffi_lease_lookup(`,
    `        context, values[${slot}], ${width}u);`,
    `    if (!lease${slot} || frame.previous != &lease${slot}->frame)`,
    "        goto type_error;",
  ],
  bound: (p, slot) => [
    "    if (lease_seen || !oseo_internal_ffi_lease_fits(",
    `        ${range(p, slot)})) goto range_error;`,
    "    lease_seen = true;",
  ],
  argument: (p, slot) => `oseo_internal_ffi_lease_borrow(${range(p, slot)})`,
  after: (_p, slot) => [
    "    if (!oseo_internal_ffi_lease_finish(",
    `        lease${slot}, number_value(result.value)))`,
    "        goto range_error;",
  ],
};
