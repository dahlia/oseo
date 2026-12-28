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

import type { FfiBinding, FfiParameter } from "@oseo/compiler";
import { node, type BabelNode } from "../babel.ts";

/** Declaration versions supported by the closed parser. */
export type FfiDeclarationVersion = 1 | 2;

/** Parameter positions and their raw descriptors for resolving bounds. */
export interface FfiDescriptorContext {
  readonly names: readonly BabelNode["name"][];
  readonly parts: readonly string[];
}

/** A closed ABI spelling with a minimum declaration version. */
export interface FfiDescriptorParser {
  readonly name: string;
  readonly since: FfiDeclarationVersion;
  readonly result?: FfiParsedResult;
  parseResult?(suffix: string): FfiParsedResult | undefined;
  parameter?(
    suffix: string,
    type: BabelNode | undefined,
    context: FfiDescriptorContext,
  ): FfiParameter | undefined;
}

/** A result descriptor and its required TypeScript type keyword. */
export interface FfiParsedResult {
  readonly kind: FfiBinding["result"];
  readonly type: string;
}

function numberParameter(
  kind: "int" | "double" | "size_t",
): NonNullable<FfiDescriptorParser["parameter"]> {
  return (suffix, type) =>
    suffix === "" && type?.type === "TSNumberKeyword" ? { kind } : undefined;
}

/** Signed C int carried by a TypeScript number. */
export const pilotInt: FfiDescriptorParser = {
  name: "int",
  since: 1,
  parameter: numberParameter("int"),
  result: { kind: "int", type: "TSNumberKeyword" },
};

/** C double carried by a TypeScript number. */
export const pilotDouble: FfiDescriptorParser = {
  name: "double",
  since: 1,
  parameter: numberParameter("double"),
  result: { kind: "double", type: "TSNumberKeyword" },
};

/** A buffer length carried by a TypeScript number. */
export const pilotSize: FfiDescriptorParser = {
  name: "size_t",
  since: 1,
  parameter: numberParameter("size_t"),
};

/** A borrowed ArrayBuffer prefix with a length in the same declaration. */
export const pilotBytes: FfiDescriptorParser = {
  name: "bytes",
  since: 1,
  parameter(suffix, type, { names, parts }) {
    const match = /^\s*\[\s*([$\p{ID_Start}_][$\p{ID_Continue}_]*)\s*\]$/u.exec(
      suffix,
    );
    const lengthIndex = names.indexOf(match?.[1]);
    if (
      match == null ||
      parts[lengthIndex] !== "size_t" ||
      type?.type !== "TSTypeReference" ||
      type.typeArguments != null ||
      node(type.typeName)?.name !== "ArrayBuffer"
    )
      return undefined;
    return { kind: "bytes", lengthIndex };
  },
};

/** The result descriptor for a C function that returns no value. */
export const pilotVoid: FfiDescriptorParser = {
  name: "void",
  since: 1,
  result: { kind: "void", type: "TSVoidKeyword" },
};
