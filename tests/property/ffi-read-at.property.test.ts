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

import test from "node:test";
import fc from "fast-check";
import { targetForExecutionHost } from "../../packages/compiler/src/index.ts";
import { host, withReadProbe } from "../native-io/probes/read-at/runtime.ts";

const { assertAsyncProperty } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const nativeTarget = targetForExecutionHost(host.executionHost!);

// Generate the distance to EOF as well as independent absolute positions.
// Shrinking a file then preserves the selected short-read or EOF boundary.
const reads = fc
  .record({
    size: fc.nat(8192),
    relative: fc.boolean(),
    position: fc.oneof(fc.nat(8192), fc.constantFrom(0, 1, 2, 2 ** 32)),
    length: fc.integer({ min: 1, max: 8192 }),
    seed: fc.nat(255),
  })
  .map(({ size, relative, position, length, seed }) => ({
    size,
    offset: relative ? Math.max(0, size - position) : position,
    length,
    seed,
  }));

test(
  "readAt matches positioned file reads across short files and offsets",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async (t) => {
    await withReadProbe(false, async (compare, report) => {
      t.diagnostic(report);
      await assertAsyncProperty(
        "same count and bytes as FileHandle.read",
        fc.asyncProperty(reads, compare),
        {
          domain: "regular files, byte patterns, positions and lengths",
          numRuns: 64,
          profile: "F4-11 private positioned read",
          seed: 0x6000_be00,
          sizeLimit: "8192 bytes, positions through 2^32",
          timeLimitMilliseconds: 180_000,
        },
      );
    });
  },
);
