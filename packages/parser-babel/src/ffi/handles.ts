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

import type { FfiHandle } from "@oseo/compiler";
import { isString, node, nodes, type BabelNode } from "../babel.ts";
import type { FfiDescriptorParser } from "./pilot.ts";

const directive =
  /^@oseo-ffi-resource\s+([^\W\d]\w*)\s*(\*?)\s+release\s+([^\W\d]\w*)$/u;

/** A resource directive takes the place of a binding's two directives. */
export function isResource(comment: string): boolean {
  return /^@oseo-ffi-resource(?:\s|$)/u.test(comment);
}

/** The interface has one member because the runtime handle has one. */
export function parseResource(
  comment: string,
  statement: BabelNode,
): FfiHandle | undefined {
  const match = directive.exec(comment);
  const declaration = node(statement.declaration);
  const name = node(declaration?.id)?.name;
  const members = nodes(node(declaration?.body)?.body);
  const close = members[0];
  if (
    match == null ||
    statement.type !== "ExportNamedDeclaration" ||
    declaration?.type !== "TSInterfaceDeclaration" ||
    declaration.declare ||
    declaration.typeParameters != null ||
    nodes(declaration.extends).length > 0 ||
    !isString(name) ||
    !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) ||
    members.length !== 1 ||
    close?.type !== "TSMethodSignature" ||
    close.kind !== "method" ||
    close.computed ||
    close.optional ||
    close.typeParameters != null ||
    node(close.key)?.name !== "close" ||
    nodes(close.params).length > 0 ||
    node(node(close.returnType)?.typeAnnotation)?.type !== "TSBooleanKeyword"
  )
    return undefined;
  const cType = match[2] ? `${match[1]} *` : match[1]!;
  return { kind: "handle", name, cType, release: match[3]! };
}

/** Comparable spelling of a keyword, a handle type, or a nullable type. */
export function typeKey(type: BabelNode | undefined): string | undefined {
  if (type?.type === "TSTypeReference") {
    const name = node(type.typeName)?.name;
    return type.typeArguments == null && isString(name)
      ? `handle ${name}`
      : undefined;
  }
  if (type?.type === "TSUnionType") {
    const keys = nodes(type.types).map(typeKey);
    const other = keys.find((key) => key !== "TSNullKeyword");
    return keys.length === 2 && keys.includes("TSNullKeyword") && other
      ? `${other} | null`
      : undefined;
  }
  return type?.type;
}

/** Both spellings resolve against resources declared earlier in the file. */
export function handleDescriptors(
  resources: ReadonlyMap<string, FfiHandle>,
): readonly FfiDescriptorParser[] {
  const find = (suffix: string) =>
    /^\s/u.test(suffix) ? resources.get(suffix.trim()) : undefined;
  return [
    {
      name: "handle",
      since: 2,
      parameter(suffix, type) {
        const handle = find(suffix);
        return handle && typeKey(type) === `handle ${handle.name}`
          ? handle
          : undefined;
      },
    },
    {
      name: "own",
      since: 2,
      // C reports a failed creation with a null pointer.
      parseResult(suffix) {
        const handle = find(suffix);
        return handle && { kind: handle, type: `handle ${handle.name} | null` };
      },
    },
  ];
}
