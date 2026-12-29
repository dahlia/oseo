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

import {
  isPrivateIntrinsicModuleId,
  type PrivateIntrinsicRegistration,
  privateIntrinsicRegistrations,
} from "./private-intrinsics.ts";
import type { ByteRange, SourceRange } from "./source.ts";
import type { ModuleLoader, ModuleLoadResult, SyntaxModule } from "./syntax.ts";

/** A closed C integer type with a separate ECMAScript carrier. */
export interface FfiInteger {
  readonly kind: "integer";
  readonly cType: string;
  readonly bits: 8 | 16 | 32 | 64;
  readonly signed: boolean;
  readonly carrier: "number" | "bigint";
}

/** What the callee may do with a borrowed range during one call. */
export type FfiRangeAccess = "in" | "out" | "inout";

/**
 * A borrow of bytes from an ArrayBuffer or a Uint8Array, bounded by the
 * indexed size_t parameter. `pointer` selects the C pointee: `void` for
 * `bytes`, `unsigned char` for `ubytes`.
 */
export interface FfiByteRange {
  readonly kind: "range";
  readonly access: FfiRangeAccess;
  readonly pointer: "bytes" | "ubytes";
  readonly lengthIndex: number;
  /**
   * Positions of the ranges in this signature that may not share a byte
   * with this one: every range for a writable access, itself included, and
   * the writable ranges for a read-only access.
   */
  readonly exclusive: readonly number[];
}

/** One exclusive, synchronous prefix. Its size_t bound counts elements. */
export interface FfiLeaseRange {
  readonly kind: "lease";
  readonly access: FfiRangeAccess;
  readonly width: 8 | 16 | 32 | 64;
  readonly lengthIndex: number;
}

/**
 * A native resource behind an opaque object. The name identifies the type
 * within its declaration, and the generated type record adds the provider.
 * A parameter lends an open handle to one call. A result or an output slot
 * transfers ownership, and `release` ends it.
 */
export interface FfiHandle {
  readonly kind: "handle";
  readonly name: string;
  /** Pointer type spelled as in the header, such as `probe_context *`. */
  readonly cType: string;
  readonly release: string;
}

/** A private C slot. A length names its writable range by C position. */
export interface FfiOutput {
  readonly kind: "output";
  readonly scalar: "int" | "double" | FfiInteger | FfiHandle;
  readonly rangeIndex?: number;
}

/** Borrowed spans use a prefix bounded by the indexed size_t parameter. */
export type FfiParameter =
  | FfiInteger
  | { readonly kind: "int" | "double" | "size_t" }
  | { readonly kind: "bytes"; readonly lengthIndex: number }
  | FfiByteRange
  | FfiOutput
  | { readonly kind: "utf16"; readonly lengthIndex: number }
  | FfiLeaseRange
  | FfiHandle;

/** One checked declaration, retaining its original diagnostic location. */
export interface FfiBinding {
  readonly name: string;
  readonly symbol: string;
  readonly parameters: readonly FfiParameter[];
  /** Special calls reuse checked inputs but have a distinct C prototype. */
  readonly call?:
    | {
        readonly kind: "cstring";
        readonly termination: "verify" | "append";
      }
    | {
        readonly kind: "format";
        readonly literal: "%.*g" | "%.*e" | "%.17g" | "e%+ld";
      };
  readonly result: "int" | "double" | "void" | FfiInteger | FfiHandle;
  /** A nonzero int return suppresses all output reads. */
  readonly success?: "zero";
  readonly sourceId: string;
  readonly range: SourceRange;
  readonly byteRange: ByteRange;
}

/** Registered declaration input for a virtual module. */
export interface FfiDeclaration {
  readonly header: string;
  readonly bindings: readonly FfiBinding[];
}

/** The composition root supplies the canonical identity and trust list. */
export interface RegisteredFfiModule {
  readonly declaration: FfiDeclaration;
  readonly canonicalId: string;
  readonly trustedImporters: ReadonlySet<string>;
  readonly sourceHash: string;
  readonly abiVersion: string;
  /** Root adapters must never satisfy a reference from the runtime. */
  readonly adapterScope?: "user";
  /** Unique within this scope and snapshot. */
  readonly moduleIndex: number;
}

/** Name shared by the generated call site and its adapter definition. */
export function ffiAdapterName(
  abiVersion: string,
  moduleIndex: number,
  bindingIndex: number,
  scope?: "user",
): string {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(abiVersion) ||
    !Number.isSafeInteger(moduleIndex) ||
    moduleIndex < 0 ||
    !Number.isSafeInteger(bindingIndex) ||
    bindingIndex < 0
  ) {
    throw new Error("Invalid internal FFI adapter identity.");
  }
  const version = abiVersion.replaceAll("-", "_");
  // A runtime ABI cannot contain consecutive separators.
  const prefix = scope === "user" ? "oseo_ffi_user__" : "oseo_ffi_";
  return `${prefix}${version}_m${moduleIndex}_b${bindingIndex}`;
}

/** Construct wrappers directly from records, outside the source grammar. */
export function ffiModuleSyntax(module: RegisteredFfiModule): SyntaxModule {
  const bindings = module.declaration.bindings;
  return {
    kind: "module",
    range: bindings[0]!.range,
    sourceId: module.canonicalId,
    imports: [],
    varNames: [],
    exports: bindings.map(({ name, range }) => ({
      kind: "local",
      localName: name,
      exportedName: name,
      range,
    })),
    body: bindings.map(({ name, parameters, range }, index) => {
      const formals = parameters
        .filter((p) => p.kind !== "output")
        .map((_, i) => ({
          name: `p${i}`,
          hints: [],
          range,
        }));
      return {
        kind: "function",
        name,
        parameters: formals,
        returnHints: [],
        strict: true,
        range,
        body: [
          {
            kind: "return",
            range,
            expression: {
              kind: "call",
              range,
              arguments: formals.map((p) => ({
                kind: "identifier",
                name: p.name,
                range,
              })),
              target: {
                kind: "internal-ffi",
                range,
                adapter: ffiAdapterName(
                  module.abiVersion,
                  module.moduleIndex,
                  index,
                  module.adapterScope,
                ),
              },
            },
          },
        ],
      };
    }),
  };
}

/** Compose the virtual bindings with an immutable, closed source snapshot. */
export function createFfiModuleLoader(
  sources: ReadonlyMap<string, ModuleLoadResult>,
  modules: readonly RegisteredFfiModule[],
  privateIntrinsicModule?: PrivateIntrinsicRegistration,
): ModuleLoader {
  const records = new Map(sources);
  const indexes = new Set<number>();
  for (const module of modules) {
    const { bindings } = module.declaration;
    const id = module.canonicalId;
    ffiAdapterName(module.abiVersion, module.moduleIndex, 0);
    if (
      !bindings.length ||
      !id.endsWith(".ffi.js") ||
      bindings.some((b) => b.sourceId !== id.slice(0, -2) + "d.ts") ||
      indexes.has(module.moduleIndex)
    ) {
      throw new Error("Invalid or duplicated internal FFI registration.");
    }
    if (records.has(id)) {
      throw new Error(
        `A module already occupies the internal FFI identity: ${id}`,
      );
    }
    indexes.add(module.moduleIndex);
    records.set(id, { diagnostics: [], internalFfi: module });
  }
  for (const intrinsic of privateIntrinsicRegistrations(
    privateIntrinsicModule,
  )) {
    const id = intrinsic.canonicalId;
    if (!isPrivateIntrinsicModuleId(id) || records.has(id)) {
      throw new Error("Invalid or duplicated private intrinsic registration.");
    }
    records.set(id, { diagnostics: [], privateIntrinsicModule: intrinsic });
  }
  return {
    async load(id, referrer) {
      const site = isPrivateIntrinsicModuleId(id) ? referrer : undefined;
      return (
        records.get(id) ?? {
          diagnostics: [
            {
              code: "OSEO1001",
              sourceId: site?.importerId ?? id,
              byteRange: site?.specifier.byteRange ?? { start: 0, end: 0 },
              range: site?.specifier.range ?? {
                start: { line: 1, column: 1 },
                end: { line: 1, column: 1 },
              },
              message: "Module absent from the closed source snapshot.",
            },
          ],
        }
      );
    },
  };
}
