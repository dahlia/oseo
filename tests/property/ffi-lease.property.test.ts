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
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
import { cRuntimeProvider } from "../../packages/runtime-c/src/index.ts";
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

const driver = String.raw`
#include "runtime_internal.h"
#undef NDEBUG
#include <assert.h>
#include <stdio.h>

int main(void) {
    OseoContext ctx;
    oseo_context_init(&ctx, "model", 5u);
    OseoPrivateLease lease = {0};
    unsigned width, capacity;
    if (scanf("%u%u", &width, &capacity) != 2) return 1;
    OseoResult opened = oseo_internal_ffi_lease_acquire(
        &ctx, &lease, width, capacity);
    assert(opened.status == OSEO_STATUS_NORMAL);
    int op, index;
    double value;
    while (scanf("%d%d%lf", &op, &index, &value) == 3) {
        oseo_collect(&ctx);
        OseoResult result = op == 0
            ? oseo_private_lease_read(
                &ctx, &lease, opened.value, oseo_number(index))
            : oseo_private_lease_write(
                &ctx, &lease, opened.value, oseo_number(index),
                oseo_number(value));
        assert(!ctx.has_diagnostic);
        if (result.status == OSEO_STATUS_THROW) puts("refused");
        else if (op == 0) printf("%.0f\n", number_value(result.value));
        else puts("ok");
    }
    oseo_private_lease_release(&lease);
    assert(ctx.ffi_lease == NULL && ctx.roots == NULL);
    oseo_context_destroy(&ctx);
}
`;

const limit = propertySize() === "large" ? 80 : 24;
const scenario = fc.record({
  width: fc.constantFrom(8, 16, 32, 64),
  capacity: fc.nat(8),
  commands: fc.array(
    fc.record({
      write: fc.boolean(),
      position: fc.constantFrom("last", "end", "absolute"),
      index: fc.integer({ min: -1, max: 9 }),
      value: fc.oneof(
        fc.nat(255),
        fc.constantFrom(
          -1,
          0.5,
          256,
          65535,
          65536,
          2 ** 32 - 1,
          2 ** 32,
          Number.MAX_SAFE_INTEGER,
          2 ** 53,
        ),
      ),
    }),
    { minLength: 1, maxLength: limit },
  ),
});

test(
  "scratch access agrees with a bounded list of unsigned integers",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "lease-model-"));
    try {
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        cRuntimeProvider,
        nativeBuildConfiguration,
      );
      const generatedSourcePath = join(directory, "model.c");
      await writeFile(generatedSourcePath, driver);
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
        "native scratch lease",
        fc.asyncProperty(scenario, async ({ width, capacity, commands }) => {
          const list: number[] = [];
          const input = [`${width} ${capacity}`];
          const expected = commands.map(({ write, position, index, value }) => {
            const i =
              position === "absolute"
                ? index
                : position === "end"
                  ? list.length
                  : list.length - 1;
            input.push(`${Number(write)} ${i} ${value}`);
            if (!write) return list[i]?.toString() ?? "refused";
            if (
              i < 0 ||
              i >= capacity ||
              i > list.length ||
              !Number.isSafeInteger(value) ||
              value < 0 ||
              value >= 2 ** width
            )
              return "refused";
            list[i] = value;
            return "ok";
          });
          const observed = await host.run({
            command: plan.executablePath,
            cwd: directory,
            args: [],
            input: input.join("\n") + "\n",
            environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
          });
          assert.equal(observed.exitStatus, 0, observed.stderr);
          assert.deepEqual(observed.stdout.trimEnd().split("\n"), expected);
        }),
        {
          domain: "indexed scratch reads, appends and replacements",
          numRuns: 120,
          profile: "ffi-lease-v2",
          seed: 0x6000b500,
          sizeLimit: `8 elements and ${limit} commands`,
          timeLimitMilliseconds: 120_000,
        },
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
