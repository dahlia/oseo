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
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import fc from "fast-check";

import { prepareNativeRuntime } from "../../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../../packages/compiler/src/index.ts";
import {
  arithmeticRow,
  fixture,
  host,
  withBigIntWorkspace,
} from "../ffi-probes/bigint/workspace.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../native-toolchain.ts";

const { assertAsyncProperty, propertySize } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const nativeTarget = targetForExecutionHost(host.executionHost!);
const size = propertySize() === "large" ? 16 : 8;
const digits = fc.array(
  fc.oneof(fc.nat(1073741823), fc.constantFrom(0, 1, 32767, 32768, 1073741823)),
  { maxLength: size },
);

function signedMagnitude(limbs: readonly number[], negative: boolean): bigint {
  let value = 0n;
  // Generate in most-significant-first order. Zero padding shrinks normally.
  for (const limb of limbs) value = value * 1073741824n + BigInt(limb);
  return negative ? -value : value;
}

test(
  "generated signed limb arithmetic agrees with native and host BigInt",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const [entry, driver] = await Promise.all([
      readFile(fixture("arithmetic.ts"), "utf8"),
      readFile(fixture("driver.c"), "utf8"),
    ]);
    await withBigIntWorkspace(
      entry,
      "arithmetic",
      async ({ runtime, directory }) => {
        const prepared = await prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
        const generatedSourcePath = join(directory, "driver.c");
        await writeFile(generatedSourcePath, driver);
        await Promise.all(
          prepared.assets.map(({ name, contents }) =>
            writeFile(join(directory, name), contents),
          ),
        );
        const plan = nativeToolchain.createBuildPlan({
          target: nativeTarget!,
          compilerPath: prepared.compilerPath,
          environment: prepared.toolchainEnvironment,
          buildConfiguration: nativeBuildConfiguration,
          workingDirectory: directory,
          generatedSourcePath,
          runtimeDirectory: directory,
          runtimeSourcePaths: prepared.assets
            .filter(({ kind }) => kind === "source")
            .map(({ name }) => join(directory, name)),
        });
        for (const request of plan.requests) {
          // eslint-disable-next-line no-await-in-loop -- Ordered build steps.
          const result = await host.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
        }
        const checkPair = async (left: bigint, right: bigint) => {
          const result = await host.run({
            command: plan.executablePath,
            cwd: directory,
            args: [],
            input:
              arithmeticRow(false, left, right) +
              arithmeticRow(true, left, right),
            environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
          });
          assert.equal(result.exitStatus, 0, result.stderr);
          assert.equal(result.stdout, "ok\nok\n");
        };

        await assertAsyncProperty(
          "signed limb arithmetic",
          fc.asyncProperty(
            digits,
            digits,
            fc.boolean(),
            fc.boolean(),
            async (left, right, leftNegative, rightNegative) => {
              await checkPair(
                signedMagnitude(left, leftNegative),
                signedMagnitude(right, rightNegative),
              );
            },
          ),
          {
            domain: "paired signed 30-bit limbs, including zero and padding",
            seed: 0x6000b800,
            numRuns: 64,
            profile: "ffi-bigint-probe",
            sizeLimit: `${size} limbs per operand`,
            timeLimitMilliseconds: 120_000,
          },
        );

        await assertAsyncProperty(
          "limb arithmetic at the implementation limit",
          fc.asyncProperty(
            fc.constantFrom(65520n, 65535n, 65536n),
            fc.boolean(),
            fc.integer({ min: -2, max: 2 }),
            async (bits, negative, scalar) => {
              const magnitude = (1n << bits) - 1n;
              await checkPair(
                negative ? -magnitude : magnitude,
                BigInt(scalar),
              );
            },
          ),
          {
            domain: "near-limit carry chains and small signed scalars",
            seed: 0x6000b801,
            numRuns: 8,
            profile: "ffi-bigint-probe",
            sizeLimit: "65,536-bit magnitude paired with a one-limb scalar",
            timeLimitMilliseconds: 120_000,
          },
        );
      },
    );
  },
);
