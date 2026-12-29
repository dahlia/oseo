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

import type { FfiBinding, FfiOutput } from "@oseo/compiler";
import {
  adoptHandles,
  handleValue,
  ownedHandles,
  ownedResult,
} from "./handles.ts";
import { pilotNumberResult, type FfiDescriptorEmitter } from "./pilot.ts";
import { scalarResult } from "./scalars.ts";

function nativeType({ scalar }: FfiOutput) {
  if (scalar === "int" || scalar === "double") return scalar;
  return scalar.kind === "handle" ? scalar.cType : scalarResult.cType(scalar);
}

/** Initialize every private slot even if the provider leaves it untouched. */
export const outputSlot: FfiDescriptorEmitter<FfiOutput> = {
  kind: "output",
  cType: (p) => nativeType(p) + " *",
  declarations: ({ scalar }) =>
    scalar === "int" || scalar === "double" || scalar.kind === "handle"
      ? []
      : scalarResult.declarations!(scalar),
  check: (p, i) => [`    ${nativeType(p)} out${i} = 0;`],
  bound: () => [],
  argument: (_, i) => `&out${i}`,
};

/** Keep existing argument and bound references in C parameter order. */
export function outputFrame(binding: FfiBinding): readonly string[] {
  const { parameters } = binding;
  const count = parameters.length + (ownedResult(binding) == null ? 2 : 3);
  const lines = [
    `    OseoValue values[${count}];`,
    `    OseoRootFrame frame = { NULL, values, ${count} };`,
    `    for (size_t i = 0; i < ${count}; ++i) values[i] = oseo_undefined();`,
  ];
  let index = 0;
  for (const [slot, parameter] of parameters.entries()) {
    if (parameter.kind === "output") continue;
    lines.push(`    if (argc > ${index}) values[${slot}] = args[${index}];`);
    index++;
  }
  if (!index) lines.push("    (void)args;", "    (void)argc;");
  return lines;
}

function checkLength({ scalar, rangeIndex }: FfiOutput, i: number) {
  if (rangeIndex == null) return [];
  const signed =
    scalar === "int" ||
    (scalar !== "double" && scalar.kind === "integer" && scalar.signed);
  const negative = signed ? `out${i} < 0 || ` : "";
  return [
    `    if (${negative}(uint64_t)out${i} > s${rangeIndex}) {`,
    '        result = failure(context, "OSEO2001",',
    '            "Invalid internal FFI output length.");',
    "        goto done;",
    "    }",
  ];
}

/** Success with a null pointer breaks the provider's side of the contract. */
function checkOwned({ native }: { readonly native: string }) {
  return [
    `    if (${native} == NULL) {`,
    '        result = failure(context, "OSEO2001",',
    '            "Internal FFI success returned no resource.");',
    "        goto done;",
    "    }",
  ];
}

/** Check all successful lengths before allocating or converting any value. */
export function structuredResult(
  binding: FfiBinding,
  returnType: string,
  call: string,
): readonly string[] {
  const { parameters, result, success } = binding;
  const lines = [
    result === "void"
      ? `    ${call};`
      : `    ${returnType} returned = ${call};`,
  ];
  const owned = ownedHandles(binding);
  const checks = [
    ...adoptHandles(owned),
    ...(success ? owned.flatMap(checkOwned) : []),
    ...parameters.flatMap((p, i) =>
      p.kind === "output" ? checkLength(p, i) : [],
    ),
  ];
  if (success && checks.length) {
    lines.push(
      "    if (returned == 0) {",
      ...checks.map((line) => "    " + line),
      "    }",
    );
  } else lines.push(...checks);
  return [...lines, ...publishOutputs(binding)];
}

/** Publish only after the call has released every borrowed address. */
export function publishOutputs(binding: FfiBinding): readonly string[] {
  const { parameters, result, success } = binding;
  const array = `values[${parameters.length}]`;
  const value = `values[${parameters.length + 1}]`;
  const owned = ownedHandles(binding);
  const lines: string[] = [];
  lines.push(
    "    result = oseo_array_create(context, 0);",
    "    if (result.status != OSEO_STATUS_NORMAL) goto done;",
    `    ${array} = result.value;`,
  );

  // Each conversion has its own locals. Both the partial array and the
  // converted element must survive key allocation inside oseo_array_append.
  function append(scalar: FfiOutput["scalar"], expression: string) {
    const convert =
      scalar === "int" || scalar === "double"
        ? pilotNumberResult.convert({ kind: scalar }, expression)
        : scalar.kind === "handle"
          ? [handleValue(owned.find((o) => o.native === expression)!)]
          : scalarResult.convert(scalar, expression);
    lines.push(
      "    {",
      ...convert.map((line) => "    " + line),
      "    }",
      "    if (result.status != OSEO_STATUS_NORMAL) goto done;",
      `    ${value} = result.value;`,
      `    result = oseo_array_append(context, ${array}, ${value});`,
      "    if (result.status != OSEO_STATUS_NORMAL) goto done;",
    );
  }
  if (result !== "void") append(result, "returned");
  if (success) lines.push("    if (returned != 0) goto done;");
  for (const [i, p] of parameters.entries()) {
    if (p.kind !== "output") continue;
    // C leaves frexp's exponent unspecified for nonfinite inputs.
    const expression =
      binding.symbol === "frexp" && i === 1
        ? "isfinite(returned) ? out1 : 0"
        : `out${i}`;
    append(p.scalar, expression);
  }
  return lines;
}
