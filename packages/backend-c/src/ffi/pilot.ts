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

import type { FfiBinding, FfiHandle, FfiParameter } from "@oseo/compiler";

/** One descriptor family on the generator side. */
export interface FfiDescriptorEmitter<P extends FfiParameter> {
  readonly kind: P["kind"];
  /** Shared local declarations placed before argument checks. */
  readonly preamble?: readonly string[];
  /** At least one check can branch to the adapter's range error. */
  readonly rangeError?: boolean;
  /** File-scope statements before the prototype check. */
  declarations?(parameter: P): readonly string[];
  /** Spelling used in the single-association function pointer type. */
  cType(parameter: P): string;
  /** First pass, in declaration order: type and scalar range. */
  check(parameter: P, slot: number): readonly string[];
  /** Second pass: bounds that depend on another parameter. */
  bound(parameter: P, slot: number): readonly string[];
  /** Argument expression evaluated after every check and allocation. */
  argument(parameter: P, slot: number): string;
  /** Output checks after the call and before any value leaves the adapter. */
  after?(parameter: P, slot: number): readonly string[];
}

/** The generator normalizes legacy result strings for emitter dispatch. */
export type FfiResultDescriptor =
  | { readonly kind: Extract<FfiBinding["result"], string> }
  | Exclude<FfiBinding["result"], string | FfiHandle>;

/** Defines the C prototype and how its result reaches the runtime. */
export interface FfiResultEmitter<R extends FfiResultDescriptor> {
  /** File-scope statements before the prototype check. */
  declarations?(result: R): readonly string[];
  cType(result: R): string;
  /** The result conversion may jump to the shared result_range_error. */
  rangeError?(result: R): boolean;
  convert(result: R, call: string): readonly string[];
}

type Scalar = "int" | "double" | "size_t";

function numberCheck(slot: number): readonly string[] {
  return [
    `    if (!is_number(values[${slot}])) goto type_error;`,
    `    double n${slot} = number_value(values[${slot}]);`,
  ];
}

function integerCheck(
  slot: number,
  min: string,
  max: string,
): readonly string[] {
  return [
    ...numberCheck(slot),
    `    if (!(n${slot} >= ${min} && n${slot} <= ${max}) ||`,
    `        trunc(n${slot}) != n${slot}) goto range_error;`,
  ];
}

function scalarEmitter<K extends Scalar>(
  kind: K,
  check: (slot: number) => readonly string[],
  rangeError = false,
): FfiDescriptorEmitter<{ readonly kind: K }> {
  return {
    kind,
    cType: () => kind,
    check: (_parameter, slot) => check(slot),
    bound: () => [],
    argument: (_parameter, slot) => `(${kind})n${slot}`,
    rangeError,
  };
}

/** C int with integrality and signed range checks. */
export const pilotInt: FfiDescriptorEmitter<{ readonly kind: "int" }> =
  scalarEmitter(
    "int",
    (slot) => integerCheck(slot, "INT_MIN", "INT_MAX"),
    true,
  );

/** C double preserves the incoming Number without a range check. */
export const pilotDouble: FfiDescriptorEmitter<{ readonly kind: "double" }> =
  scalarEmitter("double", numberCheck);

/** C size_t with checks for both the safe integer and target ranges. */
export const pilotSize: FfiDescriptorEmitter<{ readonly kind: "size_t" }> =
  scalarEmitter(
    "size_t",
    (slot) => [
      ...integerCheck(slot, "0", "9007199254740991.0"),
      `    if ((uint64_t)n${slot} > SIZE_MAX) goto range_error;`,
    ],
    true,
  );

/** A borrowed fixed-length byte span checked before reading its address. */
export const pilotBytes: FfiDescriptorEmitter<
  Extract<FfiParameter, { readonly kind: "bytes" }>
> = {
  kind: "bytes",
  preamble: ["    const unsigned char empty = 0;"],
  rangeError: true,
  cType: () => "const void *",
  check: (_parameter, slot) => [
    `    if (!is_array_buffer(values[${slot}])) goto type_error;`,
    `    OseoArrayBuffer *b${slot} = array_buffer_object(values[${slot}]);`,
    `    if (b${slot}->shared || b${slot}->detached || b${slot}->resizable)`,
    "        goto type_error;",
  ],
  bound: ({ lengthIndex }, slot) => [
    `    if ((size_t)n${lengthIndex} > b${slot}->byte_length)`,
    "        goto range_error;",
  ],
  argument: (_parameter, slot) =>
    `b${slot}->byte_length ? b${slot}->data : &empty`,
};

/** Existing Number results and their original C type spellings. */
export const pilotNumberResult: FfiResultEmitter<{
  readonly kind: "int" | "double";
}> = {
  cType: ({ kind }) => kind,
  convert: (_result, call) => [`    result = normal(oseo_number(${call}));`],
};

/** A C void return completes with undefined. */
export const pilotVoidResult: FfiResultEmitter<{ readonly kind: "void" }> = {
  cType: () => "void",
  convert: (_result, call) => [
    `    ${call};`,
    "    result = normal(oseo_undefined());",
  ],
};
