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
import type {
  Diagnostic,
  FfiBinding,
  FfiDeclaration,
  FfiParameter,
  SourceInput,
} from "@oseo/compiler";
import { isNumber, isString, node, nodes, type BabelNode } from "../babel.ts";
import {
  bytes,
  createSourceIndex,
  diagnosticAt,
  sourceRange,
} from "../locations.ts";
import {
  pilotBytes,
  pilotDouble,
  pilotInt,
  pilotSize,
  pilotVoid,
  type FfiDeclarationVersion,
  type FfiDescriptorContext,
  type FfiDescriptorParser,
  type FfiParsedResult,
} from "./pilot.ts";

function parameterDescriptors(
  signature: string,
  formals: readonly BabelNode[],
  descriptors: ReadonlyMap<string, FfiDescriptorParser>,
  version: FfiDeclarationVersion,
): readonly FfiParameter[] | undefined {
  const parts =
    signature.trim() === ""
      ? []
      : signature.split(",").map((part) => part.trim());
  if (parts.length !== formals.length) return undefined;
  const names = formals.map((param) => param.name);
  if (new Set(names).size !== names.length) return undefined;
  const context = { names, parts };
  const parameters: FfiParameter[] = [];
  for (const [index, formal] of formals.entries()) {
    if (
      formal.type !== "Identifier" ||
      formal.optional ||
      formal.name === "this"
    )
      return undefined;
    const type = node(node(formal.typeAnnotation)?.typeAnnotation);
    const text = parts[index]!;
    const parameter = parseParameter(text, type, context, descriptors, version);
    if (parameter == null) return undefined;
    parameters.push(parameter);
  }
  return parameters;
}

function parseParameter(
  text: string,
  type: BabelNode | undefined,
  context: FfiDescriptorContext,
  descriptors: ReadonlyMap<string, FfiDescriptorParser>,
  version: FfiDeclarationVersion,
): FfiParameter | undefined {
  for (const descriptor of descriptors.values()) {
    if (descriptor.since > version || !text.startsWith(descriptor.name))
      continue;
    const parameter = descriptor.parameter?.(
      text.slice(descriptor.name.length),
      type,
      context,
    );
    if (parameter != null) return parameter;
  }
  return undefined;
}

function parseResult(
  text: string,
  descriptors: ReadonlyMap<string, FfiDescriptorParser>,
  version: FfiDeclarationVersion,
): FfiParsedResult | undefined {
  for (const descriptor of descriptors.values()) {
    const { name, since, result } = descriptor;
    if (since > version || !text.startsWith(name)) continue;
    const suffix = text.slice(name.length);
    const parsed =
      descriptor.parseResult?.(suffix) ?? (suffix === "" ? result : undefined);
    if (parsed != null) return parsed;
  }
  return undefined;
}

/** Diagnostics preclude using even the declarations preceding an error. */
export interface FfiParseResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly declaration?: FfiDeclaration;
}

const symbolDirective = /^@oseo-ffi\s+([A-Za-z_][A-Za-z0-9_]*)$/u;
const abiDirective = /^@oseo-ffi-abi\s+\(([^()]*)\)\s*->\s*(.+)$/u;
const headerDirective = /^@oseo-ffi-include\s+"([A-Za-z0-9_]+\.h)"$/u;

/** Read directives only from a declaration selected by the closed registry. */
function parseDeclaration(
  input: SourceInput,
  descriptors: ReadonlyMap<string, FfiDescriptorParser>,
): FfiParseResult {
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
  const marker = first?.value.trim();
  if (marker !== "@oseo-ffi-version 1" && marker !== "@oseo-ffi-version 2") {
    return fail("Expected FFI declaration version 1 or 2.", first?.start);
  }
  const version = marker === "@oseo-ffi-version 1" ? 1 : 2;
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
    const result =
      abi == null ? undefined : parseResult(abi[2]!, descriptors, version);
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
      result == null ||
      symbolComment!.start! < previousEnd ||
      abiComment!.end! > statement.start! ||
      bindings.some((binding) => binding.name === name)
    ) {
      return fail(
        "Expected one directed export function per FFI binding.",
        statement.start,
      );
    }
    const parameters = parameterDescriptors(
      abi[1]!,
      nodes(declaration.params),
      descriptors,
      version,
    );
    const returnType = node(node(declaration.returnType)?.typeAnnotation)?.type;
    if (parameters == null || returnType !== result.type) {
      return fail("FFI signature and declaration disagree.", statement.start);
    }
    bindings.push({
      name,
      symbol,
      parameters,
      result: result.kind,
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

/** Reject duplicate spellings before parsing any registered declaration. */
export function createFfiDeclarationParser(
  descriptors: readonly FfiDescriptorParser[],
): (input: SourceInput) => FfiParseResult {
  const table = new Map<string, FfiDescriptorParser>();
  for (const descriptor of descriptors) {
    if (table.has(descriptor.name)) {
      throw new Error(`duplicate FFI descriptor: ${descriptor.name}`);
    }
    table.set(descriptor.name, descriptor);
  }
  return (input) => parseDeclaration(input, table);
}

/** Read directives only from a declaration selected by the closed registry. */
export const parseFfiDeclaration: (input: SourceInput) => FfiParseResult =
  createFfiDeclarationParser([
    pilotInt,
    pilotDouble,
    pilotSize,
    pilotBytes,
    pilotVoid,
  ]);
