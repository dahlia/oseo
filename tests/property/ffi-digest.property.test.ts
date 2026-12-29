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
import {
  compareDigest,
  host,
  missingHeaders,
  withDigestProbe,
} from "../ffi-probes/digest/runtime.ts";

const { assertAsyncProperty } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const nativeTarget = targetForExecutionHost(host.executionHost!);

// Keep alignments valid under shrinking. Seed and step describe the bytes
// of the whole backing store, including the prefix and suffix of a view.
const inputs = fc
  .record({
    kind: fc.constantFrom("buffer", "uint8", "uint16", "data"),
    state: fc.constantFrom("ordinary", "ordinary", "detached", "shared"),
    offset: fc.nat(31),
    length: fc.oneof(
      fc.constantFrom(0, 1, 55, 56, 63, 64, 65, 127, 128, 4096),
      fc.nat(4096),
    ),
    seed: fc.nat(255),
    step: fc.nat(255),
  } as const)
  .map((input) => ({
    kind: input.kind,
    state: input.state,
    seed: input.seed,
    step: input.step,
    offset:
      input.kind === "buffer"
        ? 0
        : input.kind === "uint16"
          ? input.offset * 2
          : input.offset,
    length: input.kind === "uint16" ? input.length * 2 : input.length,
  }));

// Deno's node:test shim counts a skip inside the callback as a pass.
if (missingHeaders) test.skip(missingHeaders);
else
  test(
    "native SHA-256 matches Web Crypto across BufferSource ranges",
    { skip: nativeTarget == null ? "requires a supported native host" : false },
    async () => {
      await withDigestProbe(false, async (run) => {
        await assertAsyncProperty(
          "exact SHA-256 bytes or shared buffer rejection",
          fc.asyncProperty(inputs, (input) => compareDigest(run, input)),
          {
            domain:
              "byte patterns, offsets, views, detach, share and overwrite",
            numRuns: 64,
            profile: "F4-10 private digest",
            seed: 0x6000_bd00,
            sizeLimit: "4096 elements, offset up to 31 elements",
            timeLimitMilliseconds: 180_000,
          },
        );
      });
    },
  );
