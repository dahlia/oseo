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

import type { FfiRangeAccess } from "@oseo/compiler";
import { node, nodes, type BabelNode } from "../babel.ts";
import type { FfiDescriptorParser } from "./pilot.ts";

const spelling =
  /^\s+(bytes|ubytes)\s*\[\s*([$\p{ID_Start}_][$\p{ID_Continue}_]*)\s*\]$/u;
const anyRange = /^(in|out|inout)\s+u?bytes\s*\[/u;
const pilotRange = /^bytes\s*\[/u;

function isStorageType(type: BabelNode | undefined): boolean {
  if (type?.type === "TSUnionType") {
    const members = nodes(type.types);
    const names = members.map((member) => node(member.typeName)?.name);
    return members.every(isStorageType) && new Set(names).size === names.length;
  }
  const name = node(type?.typeName)?.name;
  return (
    type?.type === "TSTypeReference" &&
    type.typeArguments == null &&
    (name === "ArrayBuffer" || name === "Uint8Array")
  );
}

function byteRange(access: FfiRangeAccess): FfiDescriptorParser {
  return {
    name: access,
    since: 2,
    parameter(suffix, type, { names, parts }) {
      const match = spelling.exec(suffix);
      const lengthIndex = names.indexOf(match?.[2]);
      if (
        match == null ||
        parts[lengthIndex] !== "size_t" ||
        !isStorageType(type) ||
        // A version 1 borrow cannot take part in the overlap check.
        (access !== "in" && parts.some((part) => pilotRange.test(part)))
      )
        return undefined;
      const exclusive = parts.flatMap((part, index) => {
        const other = anyRange.exec(part)?.[1];
        return other != null && (access !== "in" || other !== "in")
          ? [index]
          : [];
      });
      return {
        kind: "range",
        access,
        pointer: match[1] === "ubytes" ? "ubytes" : "bytes",
        lengthIndex,
        exclusive,
      };
    },
  };
}

/** Borrowed ranges, one descriptor per access mode. */
export const byteRanges: readonly FfiDescriptorParser[] = [
  byteRange("in"),
  byteRange("out"),
  byteRange("inout"),
];
