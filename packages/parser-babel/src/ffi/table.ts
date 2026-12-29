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
  FfiHandle,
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
import { isOutput, matchesResult, parseOutput } from "./outputs.ts";
import { parseFormat } from "./format.ts";
import { parseCString } from "./cstring.ts";
import { leaseRanges, validLeaseResult } from "./lease.ts";
import { byteRanges } from "./bytes.ts";
import { handleDescriptors, isResource, parseResource } from "./handles.ts";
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
import {
  scalarDescriptors,
  scalarTypedefDescriptors,
  type FfiTypedefWidth,
} from "./scalars.ts";
import { utf16Descriptor } from "./utf16.ts";

function parameterDescriptors(
  signature: string,
  formals: readonly BabelNode[],
  descriptors: readonly FfiDescriptorParser[],
  version: FfiDeclarationVersion,
): readonly FfiParameter[] | undefined {
  const parts =
    signature.trim() === ""
      ? []
      : signature.split(",").map((part) => part.trim());
  const names = formals.map((param) => param.name);
  if (new Set(names).size !== names.length) return undefined;
  const scalar = (text: string) => parseResult(text, descriptors, version);
  // Resolve forward references in C positions, including hidden slots.
  const slots = parts.map((part) => version === 2 && isOutput(part));
  let next = 0;
  const inputs = slots.map((slot) => (slot ? undefined : formals[next++]));
  if (next !== formals.length) return undefined;
  const context = { names: inputs.map((input) => input?.name), parts };
  const parameters: FfiParameter[] = [];
  for (const [index, text] of parts.entries()) {
    if (slots[index]) {
      const output = parseOutput(text, scalar, context);
      if (!output) return undefined;
      parameters.push(output);
      continue;
    }
    const formal = inputs[index];
    if (
      formal?.type !== "Identifier" ||
      formal.optional ||
      formal.name === "this"
    )
      return undefined;
    const type = node(node(formal.typeAnnotation)?.typeAnnotation);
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
  descriptors: readonly FfiDescriptorParser[],
  version: FfiDeclarationVersion,
): FfiParameter | undefined {
  for (const descriptor of descriptors) {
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
  descriptors: readonly FfiDescriptorParser[],
  version: FfiDeclarationVersion,
): FfiParsedResult | undefined {
  for (const descriptor of descriptors) {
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
  standard: readonly FfiDescriptorParser[],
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
  const resources = new Map<string, FfiHandle>();
  const descriptors = [...handleDescriptors(resources), ...standard];
  let previousEnd = directives[1]!.end!;
  let cursor = 2;
  for (const statement of nodes(file.program.body)) {
    const next = directives[cursor];
    const comment = next?.value.trim() ?? "";
    if (version === 2 && isResource(comment)) {
      const resource = parseResource(comment, statement);
      if (
        resource == null ||
        resources.has(resource.name) ||
        next!.start! < previousEnd ||
        next!.end! > statement.start!
      ) {
        return fail(
          "Expected one directed interface per FFI resource.",
          statement.start,
        );
      }
      resources.set(resource.name, resource);
      previousEnd = statement.end!;
      cursor++;
      continue;
    }
    const symbolComment = directives[cursor++];
    const format =
      version === 2 &&
      directives[cursor]?.value.trim().startsWith("@oseo-ffi-format")
        ? directives[cursor++]!.value.trim()
        : undefined;
    const abiComment = directives[cursor++];
    const symbol = symbolDirective.exec(symbolComment?.value.trim() ?? "")?.[1];
    const abi = abiDirective.exec(abiComment?.value.trim() ?? "");
    const formatted =
      format && abi?.[2] === "written int"
        ? parseFormat(format, abi[1]!)
        : undefined;
    if (format && !formatted)
      return fail("Invalid FFI format or argument list.", statement.start);
    const status = version === 2 && abi?.[2] === "status";
    const result =
      abi == null
        ? undefined
        : parseResult(
            status || formatted ? "int" : abi[2]!,
            descriptors,
            version,
          );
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
    const formals = nodes(declaration.params);
    const special =
      formatted ??
      (version === 2 && result.kind === "double"
        ? parseCString(abi[1]!, formals)
        : undefined);
    const parameters = parameterDescriptors(
      special?.signature ?? abi[1]!,
      formals,
      descriptors,
      version,
    );
    const returnType = node(node(declaration.returnType)?.typeAnnotation);
    if (
      parameters == null ||
      (!special && !validLeaseResult(parameters, result)) ||
      !matchesResult(returnType, result, parameters, status)
    ) {
      return fail("FFI signature and declaration disagree.", statement.start);
    }
    const binding: FfiBinding = {
      name,
      symbol,
      parameters,
      ...(special && { call: special.call }),
      result: result.kind,
      sourceId: input.sourceId,
      range: sourceRange(index, statement),
      byteRange: bytes(index, statement),
    };
    bindings.push(status ? { ...binding, success: "zero" } : binding);
    previousEnd = statement.end!;
  }
  if (bindings.length === 0 || cursor !== directives.length) {
    return fail("Expected a complete FFI binding.", directives[cursor]?.start);
  }
  return { diagnostics: [], declaration: { header, bindings } };
}

/** A newer version may extend a spelling from an older version. */
export function createFfiDeclarationParser(
  descriptors: readonly FfiDescriptorParser[],
): (input: SourceInput) => FfiParseResult {
  const keys = new Set<string>();
  for (const descriptor of descriptors) {
    const key = `${descriptor.since}:${descriptor.name}`;
    if (keys.has(key)) {
      throw new Error(`duplicate FFI descriptor: ${descriptor.name}`);
    }
    keys.add(key);
  }
  const table = descriptors.toSorted((a, b) => b.since - a.since);
  return (input) => parseDeclaration(input, table);
}

/** Default spellings before applying a selected header's typedef inventory. */
export const standardFfiDescriptors: readonly FfiDescriptorParser[] = [
  pilotInt,
  pilotDouble,
  pilotSize,
  pilotBytes,
  pilotVoid,
  ...scalarDescriptors,
  ...byteRanges,
  utf16Descriptor,
  ...leaseRanges,
];

const parseStandard = createFfiDeclarationParser(standardFfiDescriptors);

/** A caller without a selected target header admits no typedef aliases. */
export function parseFfiDeclaration(
  input: SourceInput,
  aliases?: ReadonlyMap<string, FfiTypedefWidth>,
): FfiParseResult {
  if (!aliases?.size) return parseStandard(input);
  return createFfiDeclarationParser([
    ...standardFfiDescriptors,
    ...scalarTypedefDescriptors(aliases),
  ])(input);
}
