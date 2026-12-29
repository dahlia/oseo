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

import type { FfiScalarBits } from "../ffi-capabilities.ts";
import type { PrivateIntrinsicModuleDefinition } from "./definition.ts";

const activation = {
  type: "OseoPrivateLease",
  variable: "scratch_lease",
  release: "oseo_private_lease_release",
};

function operation(name: string, arity: number) {
  return { arity, helper: `oseo_private_lease_${name}`, activation };
}

/** The constructor fixes the width for every access in this activation. */
export const privateLeaseModule: PrivateIntrinsicModuleDefinition = {
  id: "oseo:private/lease",
  header: "runtime_private_lease.h",
  exports: {
    acquireU8: operation("u8", 1),
    acquireU16: operation("u16", 1),
    acquireU32: operation("u32", 1),
    acquireU64: operation("u64", 1),
    openLease: operation("open", 1),
    readLease: operation("read", 2),
    writeLease: operation("write", 3),
    releaseLease: operation("close", 1),
  },
};

/** Accessors also check the activation and its unique token at run time. */
export function admitsLeaseIntrinsic(
  name: string,
  widths: ReadonlySet<FfiScalarBits>,
): boolean {
  return name.startsWith("acquire")
    ? [...widths].some((width) => name === `acquireU${width}`)
    : widths.size > 0 && Object.hasOwn(privateLeaseModule.exports, name);
}
