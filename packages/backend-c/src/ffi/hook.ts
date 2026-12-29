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

import type {
  FfiHookContract,
  FfiScalarBits,
  RegisteredFfiCapability,
} from "@oseo/compiler";

/** What the composer knows about the entry that a reverse adapter calls. */
export interface FfiHookedEntry {
  /** External C symbol of the entry's call wrapper. */
  readonly symbol: string;
  readonly parameterCount: number;
  readonly abiVersion: string;
  /** Widths of the scratch leases that the registry grants to the entry. */
  readonly leaseWidths: ReadonlySet<FfiScalarBits>;
}

/** Versioned C name of one reverse adapter. */
export function ffiHookName(abiVersion: string, id: string): string {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(abiVersion) ||
    !/^[a-z][a-z0-9_]*$/u.test(id)
  ) {
    throw new Error("Invalid FFI hook identity.");
  }
  return `oseo_ffi_${abiVersion.replaceAll("-", "_")}_h${id}`;
}

const accesses = {
  in: "OSEO_LEASE_IN",
  out: "OSEO_LEASE_OUT",
  inout: "OSEO_LEASE_INOUT",
};

function contractFields(contract: FfiHookContract): readonly string[] {
  const { lease, result, values } = contract;
  return [
    `.values = ${values}u,`,
    ...(lease == null
      ? []
      : [`.width = ${lease.width}u, .access = ${accesses[lease.access]},`]),
    result.kind === "status"
      ? `.result = OSEO_HOOK_STATUS, .failures = ${result.failures}u,`
      : `.result = OSEO_HOOK_${result.kind.toUpperCase()},`,
  ];
}

/**
 * Emit the adapter for one site. Its argument vector is also its root
 * frame, so every managed input and the lease token stay rooted for the
 * whole call. The site reaches it only through the constant pointer that
 * carries the site's name, so a site without a registration fails to link.
 * No address is a parameter or a result: a site has to end its borrow before
 * the call and borrow again after it.
 */
function reverseAdapter(
  id: string,
  site: string,
  contract: FfiHookContract,
  entry: FfiHookedEntry,
): string {
  const name = ffiHookName(entry.abiVersion, id);
  const count = contract.values + (contract.lease == null ? 0 : 1);
  return `
OseoHookResult ${name}(OseoContext *context, const OseoValue *values,
    size_t count, OseoPrivateLease *lease) {
    static const OseoHookContract contract = {
        ${contractFields(contract).join("\n        ")}
    };
    OseoValue roots[${Math.max(1, count)}];
    OseoHookCall call;
    OseoHookResult refused;
    if (!oseo_internal_ffi_hook_enter(context, &contract, &call, roots,
            values, count, lease, &refused)) return refused;
    return oseo_internal_ffi_hook_leave(context, &contract, &call,
        ${entry.symbol}(context, oseo_undefined(), ${count}u, roots));
}
extern const OseoHookEntry oseo_ffi_site_${site};
const OseoHookEntry oseo_ffi_site_${site} = ${name};
`;
}

/** Emit the reverse adapters that enter one trusted entry. */
export function emitFfiHooks(
  grants: readonly RegisteredFfiCapability[],
  entry: FfiHookedEntry,
): string {
  const adapters = grants.flatMap(({ id, capability }) => {
    // A site without a contract is a record only. It gets no adapter.
    if (capability.kind !== "hook" || capability.contract == null) return [];
    const { contract, site } = capability;
    const { lease } = contract;
    if (lease != null && !entry.leaseWidths.has(lease.width)) {
      throw new Error(
        `FFI hook ${id} lends a ${lease.width}-bit lease that its entry ` +
          "has no grant for.",
      );
    }
    if (entry.parameterCount !== contract.values + (lease == null ? 0 : 1)) {
      throw new Error(`FFI hook ${id} does not match its entry's parameters.`);
    }
    return [reverseAdapter(id, site.name, contract, entry)];
  });
  if (adapters.length === 0) return "";
  if (!/^oseo_private_entry_[a-z0-9_]+$/u.test(entry.symbol)) {
    throw new Error("Invalid hooked entry symbol.");
  }
  return `#include "runtime_internal.h"

OseoResult ${entry.symbol}(OseoContext *context, OseoValue receiver,
    size_t argument_count, const OseoValue *arguments);
${adapters.join("")}
`;
}
