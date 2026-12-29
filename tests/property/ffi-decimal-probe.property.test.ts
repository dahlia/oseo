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
  decimalRow,
  fixture,
  host,
  withDecimalWorkspace,
} from "../ffi-probes/decimal/workspace.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../native-toolchain.ts";

const { assertAsyncProperty } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const nativeTarget = targetForExecutionHost(host.executionHost!);

const number = fc.oneof(
  fc.double(),
  fc
    .tuple(fc.boolean(), fc.integer({ min: -1074, max: 1023 }))
    .map(([negative, power]) => (negative ? -1 : 1) * 2 ** power),
);
const decimal = fc
  .tuple(
    fc.constantFrom("", "-", "+"),
    fc.array(fc.nat(9), { minLength: 1, maxLength: 24 }),
    fc.integer({ min: -365, max: 310 }),
  )
  .map(
    ([sign, digits, exponent]) =>
      sign + digits[0] + "." + digits.slice(1).join("") + "e" + exponent,
  );

test(
  "generated binary64 values and decimal texts agree with C and the host",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    await withDecimalWorkspace(async ({ directory, runtime }) => {
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
      const generatedSourcePath = join(directory, "driver.c");
      await writeFile(generatedSourcePath, await readFile(fixture("driver.c")));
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
      await assertAsyncProperty(
        "decimal conversion through both hook sites",
        fc.asyncProperty(number, decimal, async (value, input) => {
          const result = await host.run({
            command: plan.executablePath,
            cwd: directory,
            args: [],
            input: decimalRow(value, input),
            environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
          });
          assert.equal(result.exitStatus, 0, result.stderr);
          assert.equal(result.stdout, "decimal rows 1\n");
        }),
        {
          domain: "binary64 with signed powers of two and bounded decimals",
          seed: 0x6000b900,
          numRuns: 64,
          profile: "ffi-decimal-probe",
          sizeLimit: "24 decimal digits and exponents from -365 to 310",
          timeLimitMilliseconds: 120_000,
        },
      );
    });
  },
);
