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

import {
  ffiAdapterName,
  type FfiBinding,
  type FfiFeatureMacro,
  type FfiParameter,
  type RegisteredFfiModule,
} from "@oseo/compiler";
import { emittedCNotice } from "../emitted-c.ts";
import { outputFrame, outputSlot, structuredResult } from "./outputs.ts";
import { formatCall } from "./format.ts";
import { cstringCall } from "./cstring.ts";
import { leaseRange } from "./lease.ts";
import { byteRange } from "./bytes.ts";
import {
  pilotBytes,
  pilotDouble,
  pilotInt,
  pilotNumberResult,
  pilotSize,
  pilotVoidResult,
  type FfiDescriptorEmitter,
  type FfiResultDescriptor,
  type FfiResultEmitter,
} from "./pilot.ts";
import { scalarParameter, scalarResult } from "./scalars.ts";
import { utf16Parameter } from "./utf16.ts";

type EmitterTable = {
  readonly [K in FfiParameter["kind"]]: FfiDescriptorEmitter<
    FfiParameter & { readonly kind: K }
  >;
};

const emitters: EmitterTable = {
  int: pilotInt,
  double: pilotDouble,
  size_t: pilotSize,
  bytes: pilotBytes,
  integer: scalarParameter,
  range: byteRange,
  output: outputSlot,
  utf16: utf16Parameter,
  lease: leaseRange,
};

type ResultEmitterTable = {
  readonly [K in FfiResultDescriptor["kind"]]: FfiResultEmitter<
    FfiResultDescriptor & { readonly kind: K }
  >;
};

const resultEmitters: ResultEmitterTable = {
  int: pilotNumberResult,
  double: pilotNumberResult,
  void: pilotVoidResult,
  integer: scalarResult,
};

function emitter<K extends FfiParameter["kind"]>(
  parameter: FfiParameter & { readonly kind: K },
): FfiDescriptorEmitter<FfiParameter & { readonly kind: K }> {
  return emitters[parameter.kind];
}

function resultEmitter<K extends FfiResultDescriptor["kind"]>(
  result: FfiResultDescriptor & { readonly kind: K },
): FfiResultEmitter<FfiResultDescriptor & { readonly kind: K }> {
  return resultEmitters[result.kind];
}

function isLegacyResult(
  result: FfiBinding["result"],
): result is Extract<FfiBinding["result"], string> {
  return typeof result === "string";
}

function adapterSource(name: string, binding: FfiBinding): string {
  const { parameters, symbol } = binding;
  const result = isLegacyResult(binding.result)
    ? { kind: binding.result }
    : binding.result;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(symbol)) {
    throw new Error("Invalid C function identifier.");
  }
  const special =
    binding.call?.kind === "cstring"
      ? cstringCall(binding, name)
      : binding.call?.kind === "format"
        ? formatCall(binding, name)
        : undefined;
  const types =
    special?.types ??
    (parameters.map((p) => emitter(p).cType(p)).join(", ") || "void");
  const bounds = parameters.some((p) => emitters[p.kind].rangeError);
  const output = resultEmitter(result);
  const returnType = output.cType(result);
  const slots = parameters.filter((p) => p.kind === "output");
  const hasInputs = parameters.length > slots.length;
  const resultBounds =
    output.rangeError?.(result) ||
    slots.some(
      ({ scalar }) =>
        scalar !== "int" &&
        scalar !== "double" &&
        scalarResult.rangeError?.(scalar),
    );
  const declarations = parameters.map((p) => emitter(p).declarations?.(p));
  declarations.push(output.declarations?.(result));
  const declarationBlocks = declarations.flatMap((block) =>
    block == null || block.length === 0 ? [] : [block.join("\n")],
  );
  const otherArity = parameters.length > 0 ? "void" : "int";
  // In C11 a declaration without a prototype can match the expected
  // pointer type. It also matches this different arity, which a
  // prototyped function cannot. Check the header even for system includes.
  const lines = [
    ...new Set(declarationBlocks),
    `_Static_assert(!_Generic(&${symbol},`,
    `    ${returnType} (*)(${otherArity}): 1, default: 0),`,
    '    "FFI target requires a prototype");',
    `static ${returnType} (*const ${name}_target)(${types}) =`,
    `    _Generic(&${symbol}, ${returnType} (*)(${types}): &${symbol});`,
    `OseoResult ${name}(`,
    "    OseoContext *context, const OseoValue *args, size_t argc",
    ") {",
    "    OseoResult result;",
  ];
  if (slots.length) lines.push(...outputFrame(binding));
  else {
    lines.push(
      `    OseoValue values[${Math.max(1, parameters.length)}];`,
      `    OseoRootFrame frame = { NULL, values, ${parameters.length} };`,
    );
    if (parameters.length) {
      lines.push(
        `    for (size_t i = 0; i < ${parameters.length}; ++i)`,
        "        values[i] = i < argc ? args[i] : oseo_undefined();",
      );
    } else lines.push("    (void)args;", "    (void)argc;");
  }
  lines.push(
    "    oseo_roots_push(context, &frame);",
    "    if (context->collect_every_safepoint) oseo_collect(context);",
  );
  if (special) lines.push(...special.lines);
  else {
    const preamble = parameters.flatMap((p) => emitters[p.kind].preamble ?? []);
    lines.push(...new Set(preamble));
    for (const [slot, parameter] of parameters.entries()) {
      lines.push(...emitter(parameter).check(parameter, slot));
    }
    for (const [slot, parameter] of parameters.entries()) {
      lines.push(...emitter(parameter).bound(parameter, slot));
    }
    const args = parameters.map((p, slot) => emitter(p).argument(p, slot));
    const call = `${name}_target(${args.join(", ")})`;
    if (slots.length)
      lines.push(...structuredResult(binding, returnType, call));
    else lines.push(...output.convert(result, call));
    for (const [slot, parameter] of parameters.entries()) {
      const after = emitter(parameter).after?.(parameter, slot);
      if (after != null) lines.push(...after);
    }
  }
  if (hasInputs) {
    lines.push(
      "    goto done;",
      "type_error:",
      "    result = oseo_internal_throw_error(context, OSEO_ERROR_TYPE,",
      '        "Invalid internal FFI argument.");',
    );
    if (bounds)
      lines.push(
        "    goto done;",
        "range_error:",
        "    result = oseo_internal_throw_error(context, OSEO_ERROR_RANGE,",
        '        "Internal FFI argument is outside its range.");',
      );
  }
  if (resultBounds) {
    lines.push(
      "    goto done;",
      "result_range_error:",
      "    result = oseo_internal_throw_error(context, OSEO_ERROR_RANGE,",
      '        "Internal FFI result is outside its range.");',
    );
  }
  if (parameters.length > 0 || resultBounds) lines.push("done:");
  lines.push("    oseo_roots_pop(context, &frame);", "    return result;", "}");
  return lines.join("\n");
}

/** A C source staged beside the runtime headers in the archive snapshot. */
export interface FfiAdapterSource {
  readonly name: string;
  readonly source: string;
}

/** Resolve a logical header against the target's closed header inventory. */
export function emitFfiAdapter(
  module: RegisteredFfiModule,
  headers: ReadonlyMap<string, string>,
  featureMacros: readonly FfiFeatureMacro[] = [],
): FfiAdapterSource {
  const header = headers.get(module.declaration.header);
  if (header == null || !/^[A-Za-z0-9_]+\.h$/u.test(header)) {
    throw new Error("Unregistered FFI target header.");
  }
  const adapters = module.declaration.bindings.map((binding, index) =>
    adapterSource(
      ffiAdapterName(module.abiVersion, module.moduleIndex, index),
      binding,
    ),
  );
  return {
    name: `internal_ffi_${module.moduleIndex}.c`,
    source: [
      emittedCNotice,
      ...featureMacros.map((macro) => {
        if (macro !== "_POSIX_C_SOURCE") {
          throw new Error("Unknown FFI feature-test macro.");
        }
        return "#define _POSIX_C_SOURCE 200809L";
      }),
      '#include "runtime_internal.h"',
      "#include <limits.h>",
      "#include <math.h>",
      `#include <${header}>`,
      "_Static_assert(INT_MIN >= -9007199254740991LL &&",
      '    INT_MAX <= 9007199254740991LL, "int must fit JS safe integers");',
      ...adapters,
      "",
    ].join("\n"),
  };
}
