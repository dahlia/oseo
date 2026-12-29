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

import { privateBigIntModule } from "./private-modules/bigint.ts";
import type {
  PrivateIntrinsicActivation,
  PrivateIntrinsicExport,
  PrivateIntrinsicModuleDefinition,
  PrivateIntrinsicModuleId,
} from "./private-modules/definition.ts";
import { privateArenaModule } from "./private-modules/arena.ts";
import { privateLeaseModule } from "./private-modules/lease.ts";
import { privateOperationModule } from "./private-modules/operation.ts";
import { privateRealmModule } from "./private-modules/realm.ts";
import { privateRecordModule } from "./private-modules/record.ts";
import {
  privateStringModule,
  privateStringModuleId,
} from "./private-modules/string.ts";
import { privateTableModule } from "./private-modules/table.ts";

export type {
  PrivateIntrinsicActivation,
  PrivateIntrinsicExport,
  PrivateIntrinsicModuleDefinition,
  PrivateIntrinsicModuleId,
} from "./private-modules/definition.ts";
export { privateStringModuleId } from "./private-modules/string.ts";

/** An export name. It selects one export of the whole table. */
export type PrivateIntrinsicName = string;

/** An export together with the module that must be authorized to use it. */
export interface PrivateIntrinsic extends PrivateIntrinsicExport {
  readonly module: PrivateIntrinsicModuleDefinition;
}

interface PrivateIntrinsicIndex {
  readonly modules: ReadonlyMap<string, PrivateIntrinsicModuleDefinition>;
  readonly intrinsics: ReadonlyMap<PrivateIntrinsicName, PrivateIntrinsic>;
}

/**
 * Index definitions by module ID and by export name. A call target carries
 * only the export name, so names are unique across modules, and one entry
 * can use several modules, so their C locals are too.
 */
export function indexPrivateIntrinsics(
  definitions: readonly PrivateIntrinsicModuleDefinition[],
): PrivateIntrinsicIndex {
  const modules = new Map<string, PrivateIntrinsicModuleDefinition>();
  const intrinsics = new Map<PrivateIntrinsicName, PrivateIntrinsic>();
  const activations = new Map<string, PrivateIntrinsicActivation>();
  for (const module of definitions) {
    if (modules.has(module.id)) {
      throw new Error(`Private module ${module.id} is defined twice.`);
    }
    modules.set(module.id, module);
    for (const [name, definition] of Object.entries(module.exports)) {
      if (intrinsics.has(name)) {
        throw new Error(`Private intrinsic ${name} is defined twice.`);
      }
      intrinsics.set(name, { ...definition, module });
      const { activation } = definition;
      if (activation == null) continue;
      const { variable } = activation;
      if ((activations.get(variable) ?? activation) !== activation) {
        throw new Error(`Private activation ${variable} is defined twice.`);
      }
      activations.set(variable, activation);
    }
  }
  return { modules, intrinsics };
}

type PrivateIntrinsicModules = readonly PrivateIntrinsicModuleDefinition[];

/** The module table. A new module adds its own file and one line here. */
export const privateIntrinsicModules: PrivateIntrinsicModules = [
  // Keep one module on each line so that parallel additions merge easily.
  privateStringModule,
  privateRealmModule,
  privateLeaseModule,
  privateArenaModule,
  privateTableModule,
  privateBigIntModule,
  privateRecordModule,
  privateOperationModule,
];

const table = indexPrivateIntrinsics(privateIntrinsicModules);

/** Find a module definition by its canonical ID. */
export function findPrivateIntrinsicModule(
  id: string | undefined,
): PrivateIntrinsicModuleDefinition | undefined {
  return id == null ? undefined : table.modules.get(id);
}

/** Test for a module that user code must never reach. */
export function isPrivateIntrinsicModuleId(
  id: string | undefined,
): id is PrivateIntrinsicModuleId {
  return findPrivateIntrinsicModule(id) != null;
}

/** Find an export of any table module by its source name. */
export function findPrivateIntrinsic(
  name: string | undefined,
): PrivateIntrinsic | undefined {
  return name == null ? undefined : table.intrinsics.get(name);
}

/** Short module name for diagnostics and provenance, such as `string`. */
export function privateIntrinsicModuleLabel(id: string): string {
  return id.replace(/^oseo:private\//u, "");
}

/** The composing runtime authorizes specific canonical entry URLs. */
export interface RegisteredPrivateIntrinsicModule {
  readonly canonicalId: PrivateIntrinsicModuleId;
  readonly trustedImporters: readonly string[];
}

/** One authorized module, or a list with at most one record per module. */
export type PrivateIntrinsicRegistration =
  | RegisteredPrivateIntrinsicModule
  | readonly RegisteredPrivateIntrinsicModule[];

/** List the records of a registration in the order they were given. */
export function privateIntrinsicRegistrations(
  registration: PrivateIntrinsicRegistration | undefined,
): readonly RegisteredPrivateIntrinsicModule[] {
  if (registration == null) return [];
  return "canonicalId" in registration ? [registration] : registration;
}

/** Test whether a registration lets one entry import one module. */
export function trustsPrivateIntrinsicImporter(
  registration: PrivateIntrinsicRegistration | undefined,
  moduleId: string | undefined,
  importerId: string,
): boolean {
  return privateIntrinsicRegistrations(registration).some(
    ({ canonicalId, trustedImporters }) =>
      canonicalId === moduleId && trustedImporters.includes(importerId),
  );
}

/** Scan sites have no callable runtime binding or generic lowering. */
export const uriScanArities = {
  codeUnitAt: 2,
  appendKept: 1,
  appendTriplet: 3,
  unpairedSurrogate: 0,
} as const;

const scanModules = new WeakSet<RegisteredPrivateIntrinsicModule>();

/** Create the virtual import map for one trusted scan source snapshot. */
export function registerUriScanImports(
  canonicalId: string,
): RegisteredPrivateIntrinsicModule {
  const registration = Object.freeze({
    canonicalId: privateStringModuleId,
    trustedImporters: Object.freeze([canonicalId]),
  });
  scanModules.add(registration);
  return registration;
}

/** Export arities by name. Only the scan's registry sees its extra exports. */
export function privateIntrinsicArities(
  registration: RegisteredPrivateIntrinsicModule,
): ReadonlyMap<string, number> {
  if (scanModules.has(registration)) {
    return new Map(Object.entries(uriScanArities));
  }
  const module = findPrivateIntrinsicModule(registration.canonicalId);
  return new Map(
    Object.entries(module?.exports ?? {}).map(([name, { arity }]) => [
      name,
      arity,
    ]),
  );
}
