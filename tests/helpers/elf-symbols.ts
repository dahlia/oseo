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

import assert from "node:assert/strict";
import type { Buffer } from "node:buffer";

/** Inspect defined static symbols in a little-endian 64-bit ELF image. */
export function elfSymbols(image: Buffer): ReadonlyMap<string, bigint> {
  const sections = Number(image.readBigUInt64LE(40));
  const stride = image.readUInt16LE(58);
  const symbols = new Map<string, bigint>();
  for (let i = 0; i < image.readUInt16LE(60); i++) {
    const section = sections + i * stride;
    if (image.readUInt32LE(section + 4) !== 2) continue;
    const strings = sections + image.readUInt32LE(section + 40) * stride;
    const names = Number(image.readBigUInt64LE(strings + 24));
    const offset = Number(image.readBigUInt64LE(section + 24));
    const size = Number(image.readBigUInt64LE(section + 32));
    const entrySize = Number(image.readBigUInt64LE(section + 56));
    assert.ok(entrySize >= 24);
    for (
      let symbolOffset = offset;
      symbolOffset < offset + size;
      symbolOffset += entrySize
    ) {
      if (!image.readUInt16LE(symbolOffset + 6)) continue;
      const name = names + image.readUInt32LE(symbolOffset);
      symbols.set(
        image.toString("utf8", name, image.indexOf(0, name)),
        image.readBigUInt64LE(symbolOffset + 8),
      );
    }
  }
  return symbols;
}
