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

import { emittedCNotice } from "./emitted-c.ts";
import {
  ffiAdapterName,
  type FfiBinding,
  type FfiParameter,
  type RegisteredFfiModule,
} from "@oseo/compiler";

function cType(parameter: FfiParameter): string {
  return parameter.kind === "bytes" ? "const void *" : parameter.kind;
}

function adapterSource(name: string, binding: FfiBinding): string {
  const { parameters, result, symbol } = binding;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(symbol)) {
    throw new Error("Invalid C function identifier.");
  }
  const types = parameters.map(cType).join(", ") || "void";
  const buffer = parameters.some((p) => p.kind === "bytes");
  const bounds = parameters.some((p) => p.kind !== "double");
  // In C11 a declaration without a prototype can match the expected
  // pointer type. It also matches this different arity, which a
  // prototyped function cannot. Check the header even for system includes.
  const lines = [
    `_Static_assert(!_Generic(&${symbol},`,
    `    ${result} (*)(${parameters.length ? "void" : "int"}): 1, default: 0),`,
    '    "FFI target requires a prototype");',
    `static ${result} (*const ${name}_target)(${types}) =`,
    `    _Generic(&${symbol}, ${result} (*)(${types}): &${symbol});`,
    `OseoResult ${name}(`,
    "    OseoContext *context, const OseoValue *args, size_t argc",
    ") {",
    "    OseoResult result;",
    `    OseoValue values[${Math.max(1, parameters.length)}];`,
    `    OseoRootFrame frame = { NULL, values, ${parameters.length} };`,
  ];
  if (parameters.length) {
    lines.push(
      `    for (size_t i = 0; i < ${parameters.length}; ++i)`,
      "        values[i] = i < argc ? args[i] : oseo_undefined();",
    );
  } else lines.push("    (void)args;", "    (void)argc;");
  lines.push(
    "    oseo_roots_push(context, &frame);",
    "    if (context->collect_every_safepoint) oseo_collect(context);",
  );
  if (buffer) lines.push("    const unsigned char empty = 0;");
  for (const [i, p] of parameters.entries()) {
    if (p.kind === "bytes") {
      lines.push(
        `    if (!is_array_buffer(values[${i}])) goto type_error;`,
        `    OseoArrayBuffer *b${i} = array_buffer_object(values[${i}]);`,
        `    if (b${i}->shared || b${i}->detached || b${i}->resizable)`,
        "        goto type_error;",
      );
    } else {
      lines.push(
        `    if (!is_number(values[${i}])) goto type_error;`,
        `    double n${i} = number_value(values[${i}]);`,
      );
      if (p.kind === "int" || p.kind === "size_t") {
        const [min, max] =
          p.kind === "int"
            ? ["INT_MIN", "INT_MAX"]
            : ["0", "9007199254740991.0"];
        lines.push(
          `    if (!(n${i} >= ${min} && n${i} <= ${max}) ||`,
          `        trunc(n${i}) != n${i}) goto range_error;`,
        );
        if (p.kind === "size_t") {
          lines.push(`    if ((uint64_t)n${i} > SIZE_MAX) goto range_error;`);
        }
      }
    }
  }
  for (const [i, p] of parameters.entries()) {
    if (p.kind === "bytes") {
      lines.push(
        `    if ((size_t)n${p.lengthIndex} > b${i}->byte_length)`,
        "        goto range_error;",
      );
    }
  }
  const args = parameters.map((p, i) =>
    p.kind === "bytes"
      ? `b${i}->byte_length ? b${i}->data : &empty`
      : `(${p.kind})n${i}`,
  );
  const call = `${name}_target(${args.join(", ")})`;
  lines.push(
    ...(result === "void"
      ? [`    ${call};`, "    result = normal(oseo_undefined());"]
      : [`    result = normal(oseo_number(${call}));`]),
  );
  if (parameters.length > 0) {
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
    lines.push("done:");
  }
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
