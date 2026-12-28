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

import type { FfiInteger } from "@oseo/compiler";
import type { FfiDescriptorParser } from "./pilot.ts";

/** Expected integer representation supplied by a trusted target inventory. */
export interface FfiTypedefWidth {
  readonly bits: FfiInteger["bits"];
  readonly signed: boolean;
}

type Carrier = FfiInteger["carrier"];

function scalarDescriptor(
  name: string,
  bits: FfiInteger["bits"],
  signed: boolean,
  defaultCarrier?: Carrier,
): FfiDescriptorParser {
  function describe(suffix: string) {
    const explicit = /^\s+as\s+(bigint|safe)$/u.exec(suffix)?.[1];
    if (suffix !== "" && (defaultCarrier == null || explicit == null)) {
      return undefined;
    }
    const carrier =
      explicit === "bigint"
        ? "bigint"
        : explicit === "safe"
          ? "number"
          : (defaultCarrier ?? "number");
    const kind: FfiInteger = {
      kind: "integer",
      cType: name,
      bits,
      signed,
      carrier,
    };
    const type = carrier === "bigint" ? "TSBigIntKeyword" : "TSNumberKeyword";
    return { kind, type };
  }
  return {
    name,
    since: 2,
    parameter(suffix, type) {
      const parsed = describe(suffix);
      return parsed?.type === type?.type ? parsed?.kind : undefined;
    },
    parseResult: describe,
  };
}

/** Version 2 integer spellings and the ABI of the three admitted targets. */
export const scalarDescriptors: readonly FfiDescriptorParser[] = [
  scalarDescriptor("int8_t", 8, true),
  scalarDescriptor("uint8_t", 8, false),
  scalarDescriptor("int16_t", 16, true),
  scalarDescriptor("uint16_t", 16, false),
  scalarDescriptor("int32_t", 32, true),
  scalarDescriptor("uint32_t", 32, false),
  scalarDescriptor("unsigned int", 32, false),
  scalarDescriptor("int64_t", 64, true, "bigint"),
  scalarDescriptor("uint64_t", 64, false, "bigint"),
  scalarDescriptor("size_t", 64, false, "number"),
  scalarDescriptor("ssize_t", 64, true, "number"),
  scalarDescriptor("off_t", 64, true, "number"),
];

/** Build descriptors from aliases in the selected header's inventory. */
export function scalarTypedefDescriptors(
  aliases: ReadonlyMap<string, FfiTypedefWidth>,
): readonly FfiDescriptorParser[] {
  return Array.from(aliases, ([name, { bits, signed }]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
      throw new Error("Invalid FFI typedef name.");
    }
    return scalarDescriptor(
      name,
      bits,
      signed,
      bits === 64 ? "bigint" : undefined,
    );
  });
}
