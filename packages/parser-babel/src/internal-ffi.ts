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
import { privateStringModuleId } from "@oseo/compiler";
import type {
  Diagnostic,
  FfiBinding,
  FfiDeclaration,
  FfiParameter,
  SourceInput,
} from "@oseo/compiler";
import { isNumber, isString, node, nodes, type BabelNode } from "./babel.ts";
import { staticImportSpecifier } from "./import-calls.ts";
import {
  bytes,
  createSourceIndex,
  diagnosticAt,
  sourceRange,
} from "./locations.ts";

/** Diagnostics preclude using even the declarations preceding an error. */
export interface FfiParseResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly declaration?: FfiDeclaration;
}

const symbolDirective = /^@oseo-ffi\s+([A-Za-z_][A-Za-z0-9_]*)$/u;
const abiDirective = /^@oseo-ffi-abi\s+\(([^()]*)\)\s*->\s*(int|double|void)$/u;
const headerDirective = /^@oseo-ffi-include\s+"([A-Za-z0-9_]+\.h)"$/u;

function parameterDescriptors(
  signature: string,
  formals: readonly BabelNode[],
): readonly FfiParameter[] | undefined {
  const parts =
    signature.trim() === ""
      ? []
      : signature.split(",").map((part) => part.trim());
  if (parts.length !== formals.length) return undefined;
  const descriptors: FfiParameter[] = [];
  const names = formals.map((param) => param.name);
  if (new Set(names).size !== names.length) return undefined;
  for (const [index, formal] of formals.entries()) {
    if (
      formal.type !== "Identifier" ||
      formal.optional ||
      formal.name === "this"
    )
      return undefined;
    const type = node(node(formal.typeAnnotation)?.typeAnnotation);
    const kind = parts[index];
    if (kind === "int" || kind === "double" || kind === "size_t") {
      if (type?.type !== "TSNumberKeyword") return undefined;
      descriptors.push({ kind });
    } else {
      const match =
        /^bytes\s*\[\s*([$\p{ID_Start}_][$\p{ID_Continue}_]*)\s*\]$/u.exec(
          kind ?? "",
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
      descriptors.push({ kind: "bytes", lengthIndex });
    }
  }
  return descriptors;
}

/** Read directives only from a declaration selected by the closed registry. */
export function parseFfiDeclaration(input: SourceInput): FfiParseResult {
  const index = createSourceIndex(input.source);
  const fail = (message: string, offset = 0): FfiParseResult => ({
    diagnostics: [{ ...diagnosticAt(input, index, offset), message }],
  });
  if (!input.sourceId.endsWith(".ffi.d.ts")) {
    return fail("Expected a registered .ffi.d.ts declaration.");
  }
  let file;
  try {
    file = parse(input.source, {
      plugins: [["typescript", { dts: true }]],
      sourceType: "module",
    });
  } catch (error) {
    const position = node(error)?.pos;
    return fail(
      "Invalid FFI declaration syntax.",
      isNumber(position) ? position : 0,
    );
  }
  const directives = (file.comments ?? []).filter((comment) =>
    comment.value.trimStart().startsWith("@oseo-ffi"),
  );
  const nonLine = directives.find((comment) => comment.type !== "CommentLine");
  if (nonLine != null) {
    return fail("FFI directives require line comments.", nonLine.start);
  }
  const first = directives[0];
  if (first?.value.trim() !== "@oseo-ffi-version 1") {
    return fail("Expected FFI declaration version 1.", first?.start);
  }
  const header = headerDirective.exec(directives[1]?.value.trim() ?? "")?.[1];
  if (header == null)
    return fail("Expected a logical FFI header.", directives[1]?.start);
  if (file.program.directives.length || file.program.interpreter != null) {
    return fail("Only FFI function declarations are admitted.");
  }
  const bindings: FfiBinding[] = [];
  let previousEnd = directives[1]!.end!;
  let cursor = 2;
  for (const statement of nodes(file.program.body)) {
    const symbolComment = directives[cursor++];
    const abiComment = directives[cursor++];
    const symbol = symbolDirective.exec(symbolComment?.value.trim() ?? "")?.[1];
    const abi = abiDirective.exec(abiComment?.value.trim() ?? "");
    const declaration = node(statement.declaration);
    const name = node(declaration?.id)?.name;
    if (
      statement.type !== "ExportNamedDeclaration" ||
      declaration?.type !== "TSDeclareFunction" ||
      declaration.typeParameters != null ||
      declaration.async ||
      declaration.generator ||
      declaration.declare ||
      !isString(name) ||
      symbol == null ||
      abi == null ||
      symbolComment!.start! < previousEnd ||
      abiComment!.end! > statement.start! ||
      bindings.some((binding) => binding.name === name)
    ) {
      return fail(
        "Expected one directed export function per FFI binding.",
        statement.start,
      );
    }
    const parameters = parameterDescriptors(abi[1]!, nodes(declaration.params));
    const result = abi[2];
    const returnType = node(node(declaration.returnType)?.typeAnnotation)?.type;
    if (
      parameters == null ||
      (result !== "void" && result !== "int" && result !== "double") ||
      returnType !== (result === "void" ? "TSVoidKeyword" : "TSNumberKeyword")
    ) {
      return fail("FFI signature and declaration disagree.", statement.start);
    }
    bindings.push({
      name,
      symbol,
      parameters,
      result,
      sourceId: input.sourceId,
      range: sourceRange(index, statement),
      byteRange: bytes(index, statement),
    });
    previousEnd = statement.end!;
  }
  if (bindings.length === 0 || cursor !== directives.length) {
    return fail("Expected a complete FFI binding.", directives[cursor]?.start);
  }
  return { diagnostics: [], declaration: { header, bindings } };
}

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
      if (specifier?.value === privateStringModuleId) {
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
  }
  return found ? { calls, diagnostics: [] } : refuse(0);
}
