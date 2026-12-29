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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import fc from "fast-check";

import { prepareNativeRuntime } from "../../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../packages/host/src/index.ts";
import { regexpRuntime } from "../ffi-probes/regexp/runtime.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../native-toolchain.ts";

const { assertAsyncProperty, propertySize } = await import(
  ["../../packages/testkit/tests/", "property-support.ts"].join("")
);
const host =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);

const limit = propertySize() === "large" ? 24 : 10;
const atom = fc.constantFrom("a", "b", "c", "[a-c]");
const sequence = fc.array(atom, { maxLength: limit });
const scenario = fc.record({
  prefix: sequence,
  repeated: fc.option(
    fc.record({
      atom,
      min: fc.nat(2),
      extra: fc.nat(4),
    }),
  ),
  suffix: sequence,
  alternative: fc.option(sequence),
  capture: fc.boolean(),
  subject: fc.array(fc.constantFrom("a", "b", "c", "d"), {
    maxLength: 3 * limit,
  }),
});

test(
  "arena programs agree with native compilation on spans and work",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "regexp-model-"));
    try {
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        await regexpRuntime(directory),
        nativeBuildConfiguration,
      );
      const generatedSourcePath = join(directory, "model.c");
      await writeFile(
        generatedSourcePath,
        await readFile(
          new URL("../ffi-probes/regexp/driver.c", import.meta.url),
        ),
      );
      await Promise.all(
        prepared.assets.map((asset) =>
          writeFile(join(directory, asset.name), asset.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        compilerPath: prepared.compilerPath,
        environment: prepared.toolchainEnvironment,
        target: nativeTarget!,
        buildConfiguration: nativeBuildConfiguration,
        workingDirectory: directory,
        generatedSourcePath,
        runtimeDirectory: directory,
        runtimeSourcePaths: prepared.assets
          .filter((asset) => asset.kind === "source")
          .map((asset) => join(directory, asset.name)),
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Ordered build steps.
        const result = await host.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      await assertAsyncProperty(
        "private arena RegExp compiler",
        fc.asyncProperty(scenario, async (sample) => {
          const { prefix, repeated, suffix, alternative, capture, subject } =
            sample;
          let pattern = prefix.join("");
          if (repeated) {
            const { atom: unit, min, extra } = repeated;
            pattern += `${unit}{${min},${min + extra}}`;
          }
          pattern += suffix.join("");
          if (alternative) pattern += "|" + alternative.join("");
          if (capture) pattern = `(${pattern})`;
          const observed = await host.run({
            command: plan.executablePath,
            cwd: directory,
            args: [pattern, subject.join("")],
            environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
          });
          assert.equal(observed.exitStatus, 0, observed.stderr);
        }),
        {
          domain: "literal, class, choice, capture and bounded repetition",
          numRuns: 100,
          profile: "ffi-regexp",
          seed: 0x6000bc00,
          sizeLimit: `three sequences of ${limit} atoms and one repeat`,
          timeLimitMilliseconds: 120_000,
        },
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
