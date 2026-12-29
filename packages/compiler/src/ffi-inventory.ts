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

import type { FfiBinding, FfiHandle, FfiInteger } from "./internal-ffi.ts";
import type { PrivateFfiAdapter, RuntimeAsset, TargetName } from "./native.ts";

/** Only the adapter prelude supplies the corresponding C definition. */
export type FfiFeatureMacro = "_POSIX_C_SOURCE";

/** Target libraries are already link inputs. A binding adds no flags. */
type Library = "c" | "m" | "System";

interface TargetLibraries {
  readonly string: Library;
  readonly math: Library;
}

const libraries = {
  "linux-x86_64-gnu": { string: "c", math: "m" },
  "linux-aarch64-musl": { string: "c", math: "c" },
  "macos-aarch64": { string: "System", math: "System" },
} satisfies Record<TargetName, TargetLibraries>;

/** One reviewed mapping. A caller cannot extend the next lookup's tables. */
export interface FfiHeaderEntry {
  readonly include: string;
  readonly featureMacros: readonly FfiFeatureMacro[];
  readonly provider:
    | { readonly kind: "system"; readonly library: Library }
    | { readonly kind: "bundled"; readonly source: string };
  readonly typedefs: ReadonlyMap<string, Pick<FfiInteger, "bits" | "signed">>;
  readonly prototypes: ReadonlyMap<string, string>;
}

/**
 * The three targets agree on both fixture typedefs. Prototypes retain
 * the zero-based bound of each span as well as its pointer type, and
 * the access mode of each borrowed range.
 */
function headers(target: TargetLibraries): ReadonlyMap<string, FfiHeaderEntry> {
  return new Map<string, FfiHeaderEntry>([
    [
      "string.h",
      {
        include: "string.h",
        featureMacros: [],
        provider: { kind: "system", library: target.string },
        typedefs: new Map(),
        prototypes: new Map([["memcmp", "int(bytes[2],bytes[2],size_t)"]]),
      },
    ],
    [
      "math.h",
      {
        include: "math.h",
        featureMacros: [],
        provider: { kind: "system", library: target.math },
        typedefs: new Map(),
        prototypes: new Map([
          ["ldexp", "double(double,int)"],
          ["frexp", "double(double,out int)"],
        ]),
      },
    ],
    [
      "probe.h",
      {
        include: "probe.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "probe.c" },
        typedefs: new Map([["probe_count_t", { bits: 16, signed: true }]]),
        prototypes: new Map([
          ["recorded", "double(int,bytes[2],size_t,bytes[2],double)"],
          ["result", "int()"],
          ["reset_calls", "void()"],
          ["scalar_calls", "int()"],
          ["scalar_put_u64", "void(uint64_t)"],
          ["scalar_last_u64", "uint64_t()"],
          ["scalar_min_u64", "uint64_t()"],
          ["scalar_max_u64", "uint64_t()"],
          ["scalar_put_alias", "void(probe_count_t)"],
        ]),
      },
    ],
    [
      "gated.h",
      {
        include: "gated.h",
        featureMacros: ["_POSIX_C_SOURCE"],
        provider: { kind: "bundled", source: "gated.c" },
        typedefs: new Map([["inventory_count_t", { bits: 16, signed: true }]]),
        prototypes: new Map([
          ["inventory_exponent", "inventory_count_t(inventory_count_t)"],
        ]),
      },
    ],
    [
      "outputs.h",
      {
        include: "outputs.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "outputs.c" },
        typedefs: new Map(),
        prototypes: new Map([
          [
            "write_probe",
            "status(out int[1],out ubytes[3],out uint64_t,size_t,int)",
          ],
          ["pair_probe", "void(out double,out int64_t)"],
          ["output_calls", "int()"],
        ]),
      },
    ],
    [
      "handles.h",
      {
        include: "handles.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "handles.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["context_create", "own probe_context * release context_free(int)"],
          [
            "context_measure",
            "own probe_context * release context_free(int,out int64_t)",
          ],
          ["context_read", "int(handle probe_context * release context_free)"],
          [
            "context_sum",
            "int(handle probe_context * release context_free," +
              "handle probe_context * release context_free)",
          ],
          [
            "session_open",
            "status(int,out own probe_session release session_close," +
              "out own probe_context * release context_free,out int)",
          ],
          ["session_read", "int(handle probe_session release session_close)"],
          ["handle_calls", "int()"],
          ["handles_created", "int()"],
          ["handles_released", "int()"],
        ]),
      },
    ],
    [
      "handles_other.h",
      {
        include: "handles_other.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "handles_other.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["other_create", "own probe_context * release context_free(int)"],
        ]),
      },
    ],
    [
      "ranges.h",
      {
        include: "ranges.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "ranges.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["sum_input", "int(in ubytes[1],size_t)"],
          ["fill_output", "int(out bytes[1],size_t,int)"],
          ["invert", "void(inout ubytes[1],size_t)"],
          [
            "exchange",
            "int(size_t,in bytes[0],out ubytes[4],inout bytes[4],size_t)",
          ],
          ["same_input", "int(in bytes[2],in bytes[2],size_t)"],
          ["touch_empty", "int(out bytes[1],size_t)"],
          ["touch_two_empty", "int(out ubytes[2],inout ubytes[2],size_t)"],
          ["call_count", "int()"],
          ["reset_count", "void()"],
          ["next_number", "double()"],
        ]),
      },
    ],
    [
      "utf16_probe.h",
      {
        include: "utf16_probe.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "utf16_probe.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["utf16_checksum", "double(utf16[1],size_t)"],
          ["utf16_checksum_count_first", "double(size_t,utf16[0])"],
        ]),
      },
    ],
    [
      "stdlib.h",
      {
        include: "stdlib.h",
        featureMacros: [],
        provider: { kind: "system", library: target.string },
        typedefs: new Map(),
        prototypes: new Map([["strtod", "double(cstring ascii,out end)"]]),
      },
    ],
    [
      "cstring_probe.h",
      {
        include: "cstring_probe.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "cstring_probe.c" },
        typedefs: new Map(),
        prototypes: new Map([["scan_probe", "double(cstring ascii,out end)"]]),
      },
    ],
    [
      "stdio.h",
      {
        include: "stdio.h",
        featureMacros: [],
        provider: { kind: "system", library: target.string },
        typedefs: new Map(),
        prototypes: new Map([
          ["snprintf", "written int(out lease,size_t,format)"],
        ]),
      },
    ],
    [
      "format_probe.h",
      {
        include: "format_probe.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "format_probe.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["print_probe", "written int(out lease,size_t,format)"],
        ]),
      },
    ],
    [
      "lease_probe.h",
      {
        include: "lease_probe.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "lease_probe.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["lease_shift", "int(inout lease u8[1],size_t,int)"],
          ["lease_pair", "int(out lease u8[2],out lease u8[2],size_t)"],
          ["lease_fill", "int(out lease u32[1],size_t)"],
          ["lease_first", "int(in lease u32[1],size_t)"],
        ]),
      },
    ],
    [
      "digest_bridge.h",
      {
        include: "digest_bridge.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "digest_bridge.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["digest_create", "own digest_context * release digest_free()"],
          [
            "digest_update",
            "int(handle digest_context * release digest_free," +
              "in ubytes[2],size_t)",
          ],
          [
            "digest_final",
            "status(handle digest_context * release digest_free," +
              "out ubytes[2],size_t,out int[1])",
          ],
          [
            "digest_start",
            "int(handle digest_context * release digest_free," +
              "in ubytes[2],size_t,int)",
          ],
          ["digest_failed", "void()"],
        ]),
      },
    ],
    [
      "read_bridge.h",
      {
        include: "read_bridge.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "read_bridge.c" },
        typedefs: new Map(),
        prototypes: new Map([
          ["read_open", "own read_file * release read_close()"],
          [
            "read_reserve",
            "int(handle read_file * release read_close,off_t,size_t)",
          ],
          ["read_publish", "void()"],
        ]),
      },
    ],
    [
      "completion_bridge.h",
      {
        include: "completion_bridge.h",
        featureMacros: [],
        provider: { kind: "bundled", source: "deterministic-completion.c" },
        typedefs: new Map(),
        prototypes: new Map([
          [
            "completion_reserve",
            "status(int,in ubytes[2],size_t,out uint64_t)",
          ],
          ["completion_publish", "void(uint64_t)"],
          ["completion_start", "int(int,in ubytes[2],size_t)"],
          ["completion_cancel", "int(uint64_t)"],
          ["completion_last_tag", "int()"],
        ]),
      },
    ],
  ]);
}

/**
 * Resolve both sides of the trusted registration before parsing any alias.
 * Even a bundled adapter includes math.h and indirectly includes string.h.
 * A staged file must never intercept either system include.
 */
export function resolveFfiHeader(
  target: TargetName,
  input: PrivateFfiAdapter,
  assets: readonly RuntimeAsset[],
): FfiHeaderEntry | undefined {
  if (!Object.hasOwn(libraries, target)) return undefined;
  const inventory = headers(libraries[target]);
  const entry = inventory.get(input.logicalHeader);
  if (!entry || input.header !== entry.include) return undefined;
  for (const header of inventory.values()) {
    if (
      header.provider.kind === "system" &&
      assets.some((a) => a.name.toLowerCase() === header.include)
    )
      return undefined;
  }
  const { provider } = entry;
  if (provider.kind === "system") {
    return input.provider === undefined ? entry : undefined;
  }
  if (
    provider.source !== input.provider ||
    !assets.some((a) => a.kind === "header" && a.name === entry.include) ||
    !assets.some((a) => a.kind === "source" && a.name === provider.source)
  )
    return undefined;
  return entry;
}

/** The release function is part of the reviewed prototype. */
function handleSpelling(mode: "handle" | "own", handle: FfiHandle): string {
  return `${mode} ${handle.cType} release ${handle.release}`;
}

/** Check the declared ABI before C checks the actual header's prototype. */
export function admitsFfiBinding(
  header: FfiHeaderEntry,
  binding: FfiBinding,
): boolean {
  const { result } = binding;
  if (binding.call?.kind === "cstring") {
    return (
      header.prototypes.get(binding.symbol) === "double(cstring ascii,out end)"
    );
  }
  if (binding.call?.kind === "format") {
    return (
      header.prototypes.get(binding.symbol) ===
      "written int(out lease,size_t,format)"
    );
  }
  const returnType =
    result === "void" || result === "int" || result === "double"
      ? result
      : result.kind === "handle"
        ? handleSpelling("own", result)
        : result.cType;
  const parameters = binding.parameters.map((parameter) => {
    if (parameter.kind === "output") {
      const { scalar, rangeIndex } = parameter;
      const type =
        scalar === "int" || scalar === "double"
          ? scalar
          : scalar.kind === "handle"
            ? handleSpelling("own", scalar)
            : scalar.cType;
      const bound = rangeIndex == null ? "" : `[${rangeIndex}]`;
      return `out ${type}${bound}`;
    }
    if (parameter.kind === "integer") return parameter.cType;
    if (parameter.kind === "handle") return handleSpelling("handle", parameter);
    if (parameter.kind === "bytes" || parameter.kind === "utf16") {
      return `${parameter.kind}[${parameter.lengthIndex}]`;
    }
    if (parameter.kind === "lease") {
      const { access, width, lengthIndex } = parameter;
      return `${access} lease u${width}[${lengthIndex}]`;
    }
    if (parameter.kind === "range") {
      const { access, pointer, lengthIndex } = parameter;
      return `${access} ${pointer}[${lengthIndex}]`;
    }
    return parameter.kind;
  });
  if (binding.success && result !== "int") return false;
  const rule = binding.success ? "status" : returnType;
  return (
    header.prototypes.get(binding.symbol) === `${rule}(${parameters.join(",")})`
  );
}
