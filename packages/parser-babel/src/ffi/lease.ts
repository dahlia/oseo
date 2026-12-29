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

import type { FfiParameter, FfiRangeAccess } from "@oseo/compiler";
import { node } from "../babel.ts";
import type { FfiDescriptorParser, FfiParsedResult } from "./pilot.ts";

const prefix = /^\s+u(8|16|32|64)\s*\[\s*([^\s\]]+)\s*\]$/u;

function lease(access: FfiRangeAccess): FfiDescriptorParser {
  return {
    name: `${access} lease`,
    since: 2,
    parameter(suffix, type, { names, parts }) {
      const match = prefix.exec(suffix);
      const lengthIndex = names.indexOf(match?.[2]);
      if (
        match == null ||
        parts[lengthIndex] !== "size_t" ||
        type?.type !== "TSTypeReference" ||
        type.typeArguments != null ||
        node(type.typeName)?.name !== "Lease"
      )
        return undefined;
      const bits = Number(match[1]);
      if (bits !== 8 && bits !== 16 && bits !== 32 && bits !== 64)
        return undefined;
      return { kind: "lease", access, width: bits, lengthIndex };
    },
  };
}

/** Version 2 scratch prefixes have a distinct TypeScript token. */
export const leaseRanges: readonly FfiDescriptorParser[] = [
  lease("in"),
  lease("out"),
  lease("inout"),
];

/** An int reports the written count before any fallible result conversion. */
export function validLeaseResult(
  parameters: readonly FfiParameter[],
  result: FfiParsedResult,
): boolean {
  return (
    !parameters.some((p) => p.kind === "lease") ||
    (result.kind === "int" && parameters.every((p) => p.kind !== "output"))
  );
}
