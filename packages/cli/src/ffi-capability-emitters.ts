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

import { emitFfiTables } from "@oseo/backend-c";
import {
  findPrivateIntrinsic,
  type FfiCapability,
  type MirProgram,
  type PrivateIntrinsicModuleId,
  type RegisteredFfiCapability,
  type RuntimeInput,
} from "@oseo/compiler";

interface FfiCapabilityEmitter {
  /**
   * Emit only for entries that call the named module. An emitter without a
   * module runs for every entry with a grant of the corresponding kind.
   */
  readonly module?: PrivateIntrinsicModuleId;
  readonly emit: (
    grants: readonly RegisteredFfiCapability[],
    assets: RuntimeInput["assets"],
  ) => string;
}

/** One native owner and one ordered list of record arrays per activation. */
function emitArena(
  grants: readonly RegisteredFfiCapability[],
  assets: RuntimeInput["assets"],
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
  const owner = `oseo_arena_owner_${grant.id}`;
  return `#include "runtime_private_arena.h"
#include "${header}"
${checks.join("\n")}
extern const struct OseoArenaOwner ${owner};
static const OseoArenaLayout oseo_arena_layouts[] = {
    ${layouts.join(",\n    ")}
};
#define oseo_private_arena_define(c, a, i, n, s) \\
    oseo_private_arena_array(c, a, i, n, s, &${owner}, \\
        oseo_arena_layouts, ${records.length})

`;
}

const emitters = {
  arena: { module: "oseo:private/arena", emit: emitArena },
  table: { module: "oseo:private/table", emit: emitFfiTables },
  // The native header supplies all declarations. Require the per-entry grant.
  "bigint-limb": { module: "oseo:private/bigint", emit: () => "" },
} satisfies Partial<Record<FfiCapability["kind"], FfiCapabilityEmitter>>;

/** Emit declarations private to one generated entry's translation unit. */
export function emitFfiCapabilityDeclarations(
  mir: MirProgram,
  grants: readonly RegisteredFfiCapability[],
  assets: RuntimeInput["assets"],
): string {
  const modules = new Set<PrivateIntrinsicModuleId>();
  for (const fn of mir.functions) {
    for (const block of fn.blocks) {
      for (const { target } of block.operations) {
        if (target?.kind !== "private-intrinsic") continue;
        const intrinsic = findPrivateIntrinsic(target.name);
        if (intrinsic != null) modules.add(intrinsic.module.id);
      }
    }
  }
  return Object.entries<FfiCapabilityEmitter>(emitters)
    .map(([kind, emitter]) => {
      if (emitter.module != null && !modules.has(emitter.module)) return "";
      const matching = grants.filter(
        ({ capability }) => capability.kind === kind,
      );
      if (matching.length > 0) return emitter.emit(matching, assets);
      if (emitter.module != null) {
        throw new Error(
          `Private module ${emitter.module} requires a ${kind} grant.`,
        );
      }
      return "";
    })
    .join("");
}
