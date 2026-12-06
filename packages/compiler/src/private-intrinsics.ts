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

/** Virtual module identity reserved for the runtime's string intrinsics. */
export const privateStringModuleId = "oseo:private/string";

/** A compiler-known intrinsic callable only through a trusted import. */
export type PrivateIntrinsicName = "codeUnitAt";

/** The composing runtime authorizes specific canonical entry URLs. */
export interface RegisteredPrivateIntrinsicModule {
  readonly canonicalId: typeof privateStringModuleId;
  readonly trustedImporters: readonly string[];
}
