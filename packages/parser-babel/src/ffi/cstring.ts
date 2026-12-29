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

import type { FfiBinding } from "@oseo/compiler";
import { node, type BabelNode } from "../babel.ts";

const span = /^cstring ascii (lease|append|view)\[([^\s,\]]+)\]$/u;

/**
 * Reuse normal formal and tuple validation. The size is adapter-only and
 * the hidden double holds a checked offset, never the native pointer.
 */
export function parseCString(
  signature: string,
  formals: readonly BabelNode[],
):
  | {
      readonly signature: string;
      readonly call: NonNullable<FfiBinding["call"]>;
    }
  | undefined {
  const parts = signature.split(",").map((part) => part.trim());
  if (parts.length !== 3 || parts[1] !== "size_t" || parts[2] !== "out end")
    return undefined;
  const match = span.exec(parts[0]!);
  if (!match) return undefined;
  const view = match[1] === "view";
  const type = node(node(formals[0]?.typeAnnotation)?.typeAnnotation);
  if (view && node(type?.typeName)?.name !== "Uint8Array") return undefined;
  const source = view ? "in ubytes" : "in lease u8";
  return {
    signature: `${source}[${match[2]}], size_t, out double`,
    call: {
      kind: "cstring",
      termination: match[1] === "append" ? "append" : "verify",
    },
  };
}
