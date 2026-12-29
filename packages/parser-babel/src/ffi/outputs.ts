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

import type { FfiOutput, FfiParameter } from "@oseo/compiler";
import { node, nodes, type BabelNode } from "../babel.ts";
import { typeKey } from "./handles.ts";
import type { FfiDescriptorContext, FfiParsedResult } from "./pilot.ts";

const slot = /^out\s+([^[]+)(?:\[([^\]]+)\])?$/u;

/** Writable ranges consume an argument. Scalar slots never do. */
export function isOutput(part: string): boolean {
  return (
    /^out\s+/u.test(part) && !/^out\s+(?:u?bytes\s*\[|lease\s)/u.test(part)
  );
}

/** Only integer slots can name a range for a length check. */
export function parseOutput(
  part: string,
  parseScalar: (text: string) => FfiParsedResult | undefined,
  context: FfiDescriptorContext,
): FfiOutput | undefined {
  const match = slot.exec(part);
  if (!match) return undefined;
  const scalar = parseScalar(match[1]!.trim())?.kind;
  if (scalar == null || scalar === "void") return undefined;
  if (match[2] == null) return { kind: "output", scalar };
  if (scalar === "double") return undefined;
  if (scalar !== "int" && scalar.kind === "handle") return undefined;
  const rangeIndex = context.names.indexOf(match[2].trim());
  if (!/^(out|inout)\s+u?bytes\s*\[/u.test(context.parts[rangeIndex] ?? "")) {
    return undefined;
  }
  return { kind: "output", scalar, rangeIndex };
}

function matchesTuple(
  type: BabelNode | undefined,
  expected: readonly string[],
) {
  if (type?.type !== "TSTupleType") return false;
  const elements = nodes(type.elementTypes);
  return (
    elements.length === expected.length &&
    elements.every((item, i) => {
      if (item.type !== "TSNamedTupleMember")
        return typeKey(item) === expected[i];
      return !item.optional && typeKey(node(item.elementType)) === expected[i];
    })
  );
}

/** An owning slot needs a status, because a null slot has no other meaning. */
function slotKey(
  scalar: FfiOutput["scalar"],
  status: boolean,
): string | undefined {
  if (scalar === "int" || scalar === "double") return "TSNumberKeyword";
  if (scalar.kind === "handle") {
    return status ? `handle ${scalar.name}` : undefined;
  }
  return scalar.carrier === "bigint" ? "TSBigIntKeyword" : "TSNumberKeyword";
}

/** The return precedes slots in C order. A failure carries only its status. */
export function matchesResult(
  type: BabelNode | undefined,
  result: FfiParsedResult,
  parameters: readonly FfiParameter[],
  status: boolean,
): boolean {
  const outputs = parameters.filter((p) => p.kind === "output");
  if (!outputs.length) return !status && typeKey(type) === result.type;
  const expected = result.kind === "void" ? [] : [result.type];
  for (const { scalar } of outputs) {
    const key = slotKey(scalar, status);
    if (key == null) return false;
    expected.push(key);
  }
  if (!status) return matchesTuple(type, expected);
  if (type?.type !== "TSUnionType") return false;
  const members = nodes(type.types);
  return (
    members.length === 2 &&
    members.some((t) => matchesTuple(t, [result.type])) &&
    members.some((t) => matchesTuple(t, expected))
  );
}
