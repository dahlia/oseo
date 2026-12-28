/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * The fixed C templates incorporated into compiled programs are under
 * the MIT license. The GPL notice covers the surrounding code. See
 * docs/runtime-support-surface.md for the licensing boundary.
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

import type { FfiBinding, FfiHandle } from "@oseo/compiler";
import type { FfiDescriptorEmitter } from "./pilot.ts";

/** One owning position of a call: its rooted slot and its C variable. */
interface OwnedHandle {
  readonly handle: FfiHandle;
  readonly root: string;
  readonly native: string;
}

const typeName = ({ name }: FfiHandle) => `ffi_type_${name}`;

/** The runtime refuses any value but an open handle of this exact type. */
export const handleParameter: FfiDescriptorEmitter<FfiHandle> = {
  kind: "handle",
  cType: ({ cType }) => cType,
  check: (handle, slot) => [
    `    void *h${slot} = oseo_internal_ffi_handle_address(`,
    `        values[${slot}], &${typeName(handle)});`,
    `    if (h${slot} == NULL) goto type_error;`,
  ],
  bound: () => [],
  argument: ({ cType }, slot) => `(${cType})h${slot}`,
};

/** The handle a binding returns as its C result, if it returns one. */
export function ownedResult({ result }: FfiBinding): FfiHandle | undefined {
  if (result === "int" || result === "double" || result === "void") return;
  return result.kind === "handle" ? result : undefined;
}

/** An output keeps its handle in the root slot its C position leaves free. */
export function ownedHandles(binding: FfiBinding): readonly OwnedHandle[] {
  const { parameters } = binding;
  const owned: OwnedHandle[] = [];
  const returned = ownedResult(binding);
  if (returned != null) {
    const root = `values[${parameters.length + 2}]`;
    owned.push({ handle: returned, root, native: "returned" });
  }
  for (const [slot, parameter] of parameters.entries()) {
    if (parameter.kind !== "output") continue;
    const { scalar } = parameter;
    if (scalar === "int" || scalar === "double" || scalar.kind !== "handle")
      continue;
    const root = `values[${slot}]`;
    owned.push({ handle: scalar, root, native: `out${slot}` });
  }
  return owned;
}

/**
 * File-scope records shared by the adapters of one module. The address of a
 * record identifies both the type and the provider, and its function is
 * always called through the type the header declares.
 */
export function handleTypes(bindings: readonly FfiBinding[]): string[] {
  const handles = new Map<string, FfiHandle>();
  for (const binding of bindings) {
    for (const parameter of binding.parameters) {
      if (parameter.kind === "handle") handles.set(parameter.name, parameter);
    }
    for (const { handle } of ownedHandles(binding)) {
      handles.set(handle.name, handle);
    }
  }
  return [...handles.values()].map((handle) => {
    const { name, cType, release } = handle;
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/u;
    if (
      !identifier.test(name) ||
      !identifier.test(release) ||
      !identifier.test(cType.replace(/ \*$/u, ""))
    ) {
      throw new Error("Invalid C resource descriptor.");
    }
    return [
      `_Static_assert(!_Generic(&${release},`,
      "    void (*)(void): 1, default: 0),",
      '    "FFI target requires a prototype");',
      `static void (*const ffi_release_${name}_target)(${cType}) =`,
      `    _Generic(&${release}, void (*)(${cType}): &${release});`,
      `static void ffi_release_${name}(void *address) {`,
      `    ffi_release_${name}_target((${cType})address);`,
      "}",
      `static const OseoNativeResourceType ${typeName(handle)} = {`,
      `    ffi_release_${name}`,
      "};",
    ].join("\n");
  });
}

/** Reserve every handle after the last check and before the provider runs. */
export function prepareHandles(owned: readonly OwnedHandle[]): string[] {
  return owned.flatMap(({ handle, root }) => [
    "    result = oseo_internal_ffi_handle_prepare(",
    `        context, &${typeName(handle)});`,
    "    if (result.status != OSEO_STATUS_NORMAL) goto done;",
    `    ${root} = result.value;`,
  ]);
}

/** Nothing can fail between the provider's return and these statements. */
export function adoptHandles(owned: readonly OwnedHandle[]): string[] {
  return owned.map(
    ({ native, root }) =>
      `    oseo_internal_ffi_handle_adopt(${root}, ${native});`,
  );
}

/** A null pointer leaves the reserved handle empty and unreachable. */
export function handleValue({ native, root }: OwnedHandle): string {
  return `    result = normal(${native} == NULL ? oseo_null() : ${root});`;
}

/** The caller never saw a handle whose call failed after the adoption. */
export function closeHandles(owned: readonly OwnedHandle[]): string[] {
  if (!owned.length) return [];
  return [
    "    if (result.status != OSEO_STATUS_NORMAL) {",
    ...owned.map(
      ({ root }) =>
        `        (void)oseo_internal_ffi_handle_close(context, ${root});`,
    ),
    "    }",
  ];
}
