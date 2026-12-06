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

/** The complete set of private string exports and their direct call arities. */
export const privateStringArities = {
  codeUnitAt: 2,
  appendUnit: 1,
  finishString: 0,
} as const;

/** A compiler-known intrinsic callable only through a trusted import. */
export type PrivateIntrinsicName = keyof typeof privateStringArities;

/** Test a source export name against the private string module's exports. */
export function isPrivateStringIntrinsic(
  name: string | undefined,
): name is PrivateIntrinsicName {
  return name != null && Object.hasOwn(privateStringArities, name);
}

/** The composing runtime authorizes specific canonical entry URLs. */
export interface RegisteredPrivateIntrinsicModule {
  readonly canonicalId: typeof privateStringModuleId;
  readonly trustedImporters: readonly string[];
}
