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

import type { FfiValueSlot, RegisteredFfiCapability } from "@oseo/compiler";

const slotKinds = {
  key: "OSEO_RECORD_KEY",
  value: "OSEO_RECORD_VALUE",
  callable: "OSEO_RECORD_CALLABLE",
} as const satisfies Readonly<Record<FfiValueSlot, string>>;

/** C name of the layout that a native site lends a value record under. */
export function ffiRecordLayoutName(id: string): string {
  if (!/^[a-z][a-z0-9_]*$/u.test(id)) {
    throw new Error("Invalid FFI record identity.");
  }
  return `oseo_ffi_record_${id}`;
}

/**
 * Emit the layout of each value record granted to one entry, and the entry's
 * own opener over them. The entry's unit is the only definition of a layout,
 * so a site that lends an unregistered record fails to link, and the address
 * of a layout tells its entry from every other one.
 */
export function emitFfiRecords(
  grants: readonly RegisteredFfiCapability[],
): string {
  const names: string[] = [];
  const layouts: string[] = [];
  for (const { id, capability, trustedEntries } of grants) {
    if (capability.kind !== "record") continue;
    if (trustedEntries.length !== 1) {
      throw new Error(`FFI value record ${id} needs exactly one entry.`);
    }
    const { slots } = capability;
    const name = ffiRecordLayoutName(id);
    names.push(name);
    layouts.push(`const OseoRecordLayout ${name} = {${slots.length}u, {
${slots.map((slot) => `    ${slotKinds[slot]},`).join("\n")}
}};`);
  }
  return `#include "runtime_private_record.h"

${layouts.join("\n")}

static OseoResult oseo_private_record_open(OseoContext *context,
    OseoPrivateRecordView *view, OseoValue token) {
    static const OseoRecordLayout *const granted[] = {
        ${names.map((name) => `&${name}`).join(",\n        ")}
    };
    return oseo_private_record_adopt(context, view, token, granted,
        ${names.length}u);
}

`;
}
