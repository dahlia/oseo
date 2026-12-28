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

/** Canonical identity of a module that only trusted entries may import. */
export type PrivateIntrinsicModuleId = `oseo:private/${string}`;

/**
 * Native state that one activation of a compiled entry owns. The backend
 * declares it zeroed beside the entry's roots, passes its address to each
 * helper that names it, and releases it once on every exit. The release takes
 * only that address, so state that needs its context must record it.
 */
export interface PrivateIntrinsicActivation {
  /** C type, declared by the module's header. */
  readonly type: string;
  /** C local that holds the state, unique across the table. */
  readonly variable: string;
  /** C function that accepts the state's address in every state. */
  readonly release: string;
}

/**
 * One export and the C helper that implements it. The helper takes the
 * context, the activation's address if there is one, then each argument as a
 * rooted value, and returns an `OseoResult`.
 */
export interface PrivateIntrinsicExport {
  readonly arity: number;
  readonly helper: string;
  /** Exports that share state name the same record. */
  readonly activation?: PrivateIntrinsicActivation;
}

/** Everything the compiler, backend, and composer know about one module. */
export interface PrivateIntrinsicModuleDefinition {
  readonly id: PrivateIntrinsicModuleId;
  /** Staged runtime header that declares every helper and activation type. */
  readonly header: string;
  readonly exports: Readonly<Record<string, PrivateIntrinsicExport>>;
}
