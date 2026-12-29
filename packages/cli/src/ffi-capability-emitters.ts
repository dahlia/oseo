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

import {
  emitFfiArena,
  emitFfiHooks,
  emitFfiRecords,
  emitFfiTables,
  type FfiHookedEntry,
} from "@oseo/backend-c";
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
    entry: FfiHookedEntry,
    calls: ReadonlySet<string>,
  ) => string;
}

const emitters = {
  arena: {
    module: "oseo:private/arena",
    emit: (grants, assets, _entry, calls) =>
      emitFfiArena(grants, assets, calls),
  },
  table: { module: "oseo:private/table", emit: emitFfiTables },
  // The native header supplies all declarations. Require the per-entry grant.
  "bigint-limb": { module: "oseo:private/bigint", emit: () => "" },
  hook: { emit: (grants, _assets, entry) => emitFfiHooks(grants, entry) },
  record: { module: "oseo:private/record", emit: emitFfiRecords },
} satisfies Partial<Record<FfiCapability["kind"], FfiCapabilityEmitter>>;

/** Emit declarations private to one generated entry's translation unit. */
export function emitFfiCapabilityDeclarations(
  mir: MirProgram,
  grants: readonly RegisteredFfiCapability[],
  assets: RuntimeInput["assets"],
  entry: FfiHookedEntry,
): string {
  const modules = new Set<PrivateIntrinsicModuleId>();
  const calls = new Set<string>();
  for (const fn of mir.functions) {
    for (const block of fn.blocks) {
      for (const { target } of block.operations) {
        if (target?.kind !== "private-intrinsic") continue;
        calls.add(target.name);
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
      if (matching.length > 0) {
        return emitter.emit(matching, assets, entry, calls);
      }
      if (emitter.module != null) {
        throw new Error(
          `Private module ${emitter.module} requires a ${kind} grant.`,
        );
      }
      return "";
    })
    .join("");
}
