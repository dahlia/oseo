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
import { dirname } from "node:path";
import test from "node:test";
import fc from "fast-check";

import { targetForExecutionHost } from "../../packages/compiler/src/index.ts";
import { withNativeFixture } from "../../packages/testkit/src/index.ts";
import {
  scalarCases,
  scalarHost,
  withScalarInputs,
} from "../fixtures/ffi-scalars/fixture.ts";
import { nativeToolchain } from "../native-toolchain.ts";

const { assertAsyncProperty } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const nativeTarget = targetForExecutionHost(scalarHost.executionHost!);

test(
  "native scalar carriers agree with host integer truncation",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    await withScalarInputs(nativeTarget!.name, (inputs) =>
      withNativeFixture(
        {
          ...inputs,
          toolchain: nativeToolchain,
          operation: "compile",
          target: nativeTarget!,
        },
        async ({ executablePath }) => {
          // Mix the full carrier domain with neighborhoods of native limits.
          // Shrinking keeps both the projection and the boundary offset.
          const magnitude = fc.bigInt({
            min: -(1n << 65n),
            max: (1n << 65n) - 1n,
          });
          await assertAsyncProperty(
            "native scalar fit and exact readback",
            fc.asyncProperty(
              magnitude,
              fc.integer({ min: -2, max: 2 }),
              async (raw, offset) => {
                const args: string[] = [];
                const expected: string[] = [];
                for (const [index, scalar] of scalarCases.entries()) {
                  const asWidth = scalar.signed
                    ? BigInt.asIntN
                    : BigInt.asUintN;
                  const candidates = [
                    raw,
                    asWidth(scalar.bits, raw),
                    asWidth(scalar.bits, -1n) + BigInt(offset),
                  ];
                  for (const candidate of candidates) {
                    const isNumber = scalar.carrier === "number";
                    const tag = isNumber ? "n" : "b";
                    const value = isNumber
                      ? BigInt(Number(candidate))
                      : candidate;
                    args.push(String(index), tag, String(value));
                    const fits =
                      asWidth(scalar.bits, value) === value &&
                      (!isNumber || Number.isSafeInteger(Number(value)));
                    expected.push(
                      fits ? `undefined 1 ${value}` : "RangeError 0 true",
                    );
                  }
                }
                const observed = await scalarHost.run({
                  command: executablePath,
                  args,
                  cwd: dirname(executablePath),
                });
                assert.equal(observed.exitStatus, 0, observed.stderr);
                assert.deepEqual(
                  observed.stdout.trimEnd().split("\n"),
                  expected,
                );
              },
            ),
            {
              domain: "all FFI integer carriers and C widths",
              profile: "internal-ffi-v2",
              numRuns: 20,
              seed: 0x6000b200,
              sizeLimit: "signed 66-bit integers and offsets from -2 to 2",
              timeLimitMilliseconds: 20_000,
            },
          );
        },
      ),
    );
  },
);
