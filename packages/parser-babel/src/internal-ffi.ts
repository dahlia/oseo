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

import { parse } from "@babel/parser";
import {
  isPrivateIntrinsicModuleId,
  type Diagnostic,
  type SourceInput,
} from "@oseo/compiler";
import { type BabelNode, isNumber, isString, node, nodes } from "./babel.ts";
import { staticImportSpecifier } from "./import-calls.ts";
import {
  bytes,
  createSourceIndex,
  diagnosticAt,
  sourceRange,
} from "./locations.ts";

export { parseFfiDeclaration, type FfiParseResult } from "./ffi/table.ts";

/** The source spans of plain calls in an admitted private module entry. */
interface PrivateEntryAdmission {
  readonly calls: ReadonlyMap<string, string>;
  readonly diagnostics: readonly Diagnostic[];
}

/** Private module admission retains call syntax before frontend rewrites. */
export function inspectPrivateFfiEntry(
  input: SourceInput,
  exportName: string,
): PrivateEntryAdmission {
  const index = createSourceIndex(input.source);
  const calls = new Map<string, string>();
  const refuse = (offset: number) => ({
    calls,
    diagnostics: [
      {
        ...diagnosticAt(input, index, offset),
        message: "Expected named FFI imports and one private entry function.",
      },
    ],
  });
  let file;
  try {
    file = parse(input.source, {
      createImportExpressions: true,
      plugins: ["typescript"],
      sourceType: "module",
    });
  } catch (error) {
    const offset = node(error)?.pos;
    return refuse(isNumber(offset) ? offset : 0);
  }
  let found = false;
  for (const item of file.program.body) {
    if (
      item.type === "ImportDeclaration" &&
      item.importKind !== "type" &&
      item.specifiers.length > 0 &&
      item.specifiers.every(
        (s) => s.type === "ImportSpecifier" && s.importKind !== "type",
      ) &&
      !item.attributes?.length
    )
      continue;
    if (
      found ||
      item.type !== "ExportNamedDeclaration" ||
      item.declaration?.type !== "FunctionDeclaration" ||
      item.declaration.id?.name !== exportName ||
      item.declaration.async ||
      item.declaration.generator
    )
      return refuse(item.start ?? 0);
    found = true;
    const pending = [node(item.declaration)!];
    while (pending.length > 0) {
      const current = pending.pop()!;
      const specifier = staticImportSpecifier(current);
      if (
        isString(specifier?.value) &&
        isPrivateIntrinsicModuleId(specifier.value)
      ) {
        return {
          calls,
          diagnostics: [
            {
              code: "OSEO1001",
              sourceId: input.sourceId,
              byteRange: bytes(index, current),
              range: sourceRange(index, current),
              message: "Module absent from the closed source snapshot.",
            },
          ],
        };
      }
      collectCall(current, index, calls, pending);
    }
  }
  return found ? { calls, diagnostics: [] } : refuse(0);
}

function collectCall(
  current: BabelNode,
  index: ReturnType<typeof createSourceIndex>,
  calls: Map<string, string>,
  pending: BabelNode[],
): void {
  const callee = node(current.callee);
  if (
    current.type === "CallExpression" &&
    callee?.type === "Identifier" &&
    isString(callee.name) &&
    !nodes(current.arguments).some((a) => a.type === "SpreadElement")
  ) {
    const { start, end } = bytes(index, current);
    calls.set(`${start}:${end}`, callee.name);
  }
  for (const value of Object.values(current)) {
    if (Array.isArray(value)) pending.push(...nodes(value));
    else {
      const child = node(value);
      if (child?.type != null) pending.push(child);
    }
  }
}

interface UserFfiSource {
  readonly calls: ReadonlyMap<string, string>;
  /** Byte offsets of module specifiers in all-type import declarations. */
  readonly typeOnly: ReadonlySet<number>;
}

/** Preserve plain calls and inline type-only requests before erasure. */
export function inspectUserFfiSource(input: SourceInput): UserFfiSource {
  const calls = new Map<string, string>();
  const index = createSourceIndex(input.source);
  const file = parse(input.source, {
    createParenthesizedExpressions: true,
    errorRecovery: true,
    plugins: ["typescript"],
    sourceType: "module",
  });
  const typeOnly = new Set<number>();
  for (const item of file.program.body) {
    if (
      item.type === "ImportDeclaration" &&
      item.specifiers.length > 0 &&
      item.specifiers.every(
        (s) => s.type === "ImportSpecifier" && s.importKind === "type",
      )
    )
      typeOnly.add(bytes(index, node(item.source)!).start);
  }
  const pending = [node(file.program)!];
  while (pending.length > 0) {
    collectCall(pending.pop()!, index, calls, pending);
  }
  return { calls, typeOnly };
}
