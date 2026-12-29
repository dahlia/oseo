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

import type { RegisteredFfiCapability, RuntimeInput } from "@oseo/compiler";

/**
 * Check the grant's native layout even for entries that only read or
 * publish an empty arena. Only a call to defineArray needs the storage
 * descriptor and a reference to the native owner.
 */
export function emitFfiArena(
  grants: readonly RegisteredFfiCapability[],
  assets: RuntimeInput["assets"],
  calls: ReadonlySet<string>,
): string {
  const grant = grants[0];
  const header = grant?.nativeInputs?.[0];
  if (
    grants.length !== 1 ||
    grant?.capability.kind !== "arena" ||
    !grant.capability.records.length ||
    !header ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.h$/u.test(header) ||
    !assets.some((asset) => asset.kind === "header" && asset.name === header)
  ) {
    throw new Error("An arena needs one grant, records and a native header.");
  }
  const { records } = grant.capability;
  const checks: string[] = [];
  const layouts = records.map(({ name, size, alignment, fields }) => {
    checks.push(`OSEO_ARENA_RECORD(${name}, ${size}, ${alignment});`);
    const columns = fields.map(({ name: field, offset, bits, signed }) => {
      const type = `${signed ? "int" : "uint"}${bits}_t`;
      checks.push(`OSEO_ARENA_FIELD(${name}, ${field}, ${offset}, ${type});`);
      return `{${offset}, ${bits}, ${signed}}`;
    });
    return `{${size}, ${fields.length}, (const OseoArenaField[]){
        ${columns.join(",\n        ")}
    }}`;
  });
  const declarations = `#include "runtime_private_arena.h"
#include "${header}"
${checks.join("\n")}
`;
  if (!calls.has("defineArray")) return declarations;
  const owner = `oseo_arena_owner_${grant.id}`;
  return `${declarations}extern const struct OseoArenaOwner ${owner};
static const OseoArenaLayout oseo_arena_layouts[] = {
    ${layouts.join(",\n    ")}
};
#define oseo_private_arena_define(c, a, i, n, s) \\
    oseo_private_arena_array(c, a, i, n, s, &${owner}, \\
        oseo_arena_layouts, ${records.length})

`;
}
