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
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";
import {
  entryName,
  host,
  withBigIntWorkspace,
} from "./ffi-probes/bigint/workspace.ts";

const target = targetForExecutionHost(host.executionHost!);
const skip = target == null ? "requires a supported native host" : false;
const entrySource = `
import {
  openBigIntView, bigintLimbCount, bigintLimbAt, bigintIsNegative,
  publishBigInt,
} from "oseo:private/bigint";
import { acquireU32, writeLease } from "oseo:private/lease";
export function copy(value, mode, index) {
  // Exercise both acquisition orders. A view cannot be a scratch token.
  const early = mode === 8 ? acquireU32(4) : null;
  const view = openBigIntView(value);
  if (mode === 1) return bigintLimbAt(view, index);
  const count = bigintLimbCount(view);
  const negative = bigintIsNegative(view);
  const output = early === null ? acquireU32(count + 1) : early;
  if (mode === 2) return writeLease(view, 0, 42);
  if (mode === 3) return publishBigInt(view, count, negative);
  for (var i = 0; i < count; i++) {
    writeLease(output, i, bigintLimbAt(view, i));
  }
  writeLease(output, count, mode === 4 ? 1073741824 : 0);
  const result = publishBigInt(
    output, count + (mode === 5 ? 2 : 1), negative || mode === 6,
  );
  if (mode === 7) return bigintLimbAt(view, 0);
  return result;
}
`;

const driver = String.raw`
#include "runtime_internal.h"
#include "runtime_private_bigint.h"

#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

OseoResult oseo_private_entry_ffi_bigint_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static OseoValue checked(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static void rejected(OseoContext *ctx, OseoResult result, OseoIntrinsic proto) {
    assert(result.status == OSEO_STATUS_THROW && !ctx->has_diagnostic);
    OseoValue expected = checked(oseo_intrinsic(ctx, proto));
    assert(checked(oseo_internal_get_prototype(ctx, result.value)) == expected);
}

static OseoResult copy(
    OseoContext *ctx, OseoValue value, int mode, double idx
) {
    OseoValue args[] = {value, oseo_number(mode), oseo_number(idx)};
    OseoRootFrame *frame = ctx->roots;
    OseoPrivateLease *lease = ctx->ffi_lease;
    OseoResult result = oseo_private_entry_ffi_bigint_probe(
        ctx, oseo_undefined(), 3u, args);
    assert(ctx->roots == frame && ctx->ffi_lease == lease);
    return result;
}

static void copy_checks(void) {
    OseoContext ctx;
    oseo_context_init(&ctx, "copy", 4u);
    OseoValue roots[] = {0, 0};
    OseoRootFrame frame = {NULL, roots, 2u};
    oseo_roots_push(&ctx, &frame);
    // Little-endian base-2^30 digits: 0x123, 0, 1.
    roots[0] = checked(oseo_bigint_literal(&ctx, "1000000000000123", 16));
    roots[0] = checked(oseo_negate(&ctx, roots[0]));
    roots[1] = checked(oseo_bigint_literal(&ctx, "0", 16));
    assert(checked(copy(&ctx, roots[0], 1, 0)) == oseo_number(0x123));
    assert(checked(copy(&ctx, roots[0], 1, 1)) == oseo_number(0));
    assert(checked(copy(&ctx, roots[0], 1, 2)) == oseo_number(1));

    assert(oseo_internal_bigint_equal(
        checked(copy(&ctx, roots[0], 0, 0)), roots[0]));
    assert(oseo_internal_bigint_equal(
        checked(copy(&ctx, roots[0], 8, 0)), roots[0]));
    OseoValue zero = checked(copy(&ctx, roots[1], 6, 0));
    assert(oseo_internal_bigint_equal(zero, roots[1]));
    assert(!bigint_object(zero)->negative && bigint_object(zero)->length == 1u);

    const OseoIntrinsic type = OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE;
    const OseoIntrinsic range = OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE;
    rejected(&ctx, copy(&ctx, oseo_number(1), 0, 0), type);
    rejected(&ctx, copy(&ctx, roots[0], 2, 0), type);
    rejected(&ctx, copy(&ctx, roots[0], 3, 0), type);
    rejected(&ctx, copy(&ctx, roots[0], 4, 0), range);
    rejected(&ctx, copy(&ctx, roots[0], 5, 0), range);
    rejected(&ctx, copy(&ctx, roots[0], 7, 0), type);
    const double invalid[] = {-1, 3, 4, 0.5, NAN, INFINITY, 0x1p64};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); i++) {
        rejected(&ctx, copy(&ctx, roots[0], 1, invalid[i]), range);
    }
    oseo_roots_pop(&ctx, &frame);
    oseo_context_destroy(&ctx);
}

static void native_checks(void) {
    OseoContext ctx;
    oseo_context_init(&ctx, "native", 6u);
    OseoPrivateBigIntViews views = {0}, other = {0};
    OseoPrivateLease output = {0};
    OseoValue root = checked(oseo_bigint_literal(&ctx, "40000001", 16));
    OseoRootFrame frame = {NULL, &root, 1u};
    oseo_roots_push(&ctx, &frame);
    OseoValue view = checked(oseo_private_bigint_open(&ctx, &views, root));
    oseo_roots_pop(&ctx, &frame);
    // The view is now the only owner rooting the operand and the token.
    oseo_collect(&ctx);
    assert(checked(oseo_private_bigint_limb_at(
        &ctx, &views, view, oseo_number(1))) == oseo_number(1));
    OseoValue token = checked(oseo_private_lease_u16(
        &ctx, &output, oseo_number(1)));
    const OseoIntrinsic type = OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE;
    rejected(&ctx, oseo_private_bigint_limb_at(
        &ctx, &other, view, oseo_number(0)), type);
    rejected(&ctx, oseo_private_bigint_publish(
        &ctx, &views, token, oseo_number(0), oseo_boolean(false)), type);
    assert(ctx.ffi_lease == &output);
    checked(oseo_private_lease_close(&ctx, &output, token));

    token = checked(oseo_private_lease_u32(&ctx, &output, oseo_number(1)));
    oseo_roots_push(&ctx, &frame);
    rejected(&ctx, oseo_private_bigint_publish(
        &ctx, &views, token, oseo_number(0), oseo_boolean(false)), type);
    oseo_roots_pop(&ctx, &frame);
    assert(ctx.ffi_lease == &output);
    OseoValue zero = checked(oseo_private_bigint_publish(
        &ctx, &views, token, oseo_number(0), oseo_boolean(true)));
    assert(oseo_internal_bigint_is_zero(zero));
    assert(!bigint_object(zero)->negative);
    assert(ctx.ffi_lease == NULL && ctx.roots == NULL);
    rejected(&ctx, oseo_private_bigint_publish(
        &ctx, &views, token, oseo_number(0), oseo_boolean(false)), type);
    rejected(&ctx, oseo_private_bigint_limb_at(
        &ctx, &views, view, oseo_number(0)), type);
    oseo_context_destroy(&ctx);
}

static void sweep(void) {
    size_t attempts = 0u;
    bool reached_publication = false;
    for (size_t i = 0; i <= attempts; i++) {
        OseoContext ctx;
        oseo_context_init(&ctx, "sweep", 5u);
        OseoValue value = checked(oseo_bigint_literal(&ctx, "3fffffff", 16));
        OseoRootFrame frame = {NULL, &value, 1u};
        oseo_roots_push(&ctx, &frame);
        oseo_context_fail_allocation_at(&ctx, i);
        OseoResult result = copy(&ctx, value, 0, 0);
        if (i == 0) {
            assert(oseo_internal_bigint_equal(checked(result), value));
            attempts = ctx.allocation_attempts;
        } else {
            assert(result.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
            assert(strcmp(ctx.error_code, "OSEO2001") == 0);
            if (strcmp(ctx.error_message, "BigInt allocation failed.") == 0) {
                reached_publication = true;
                assert(i == attempts);
            }
            oseo_context_clear_language_error(&ctx);
            oseo_context_fail_allocation_at(&ctx, 0);
            assert(oseo_internal_bigint_equal(
                checked(copy(&ctx, value, 0, 0)), value));
        }
        oseo_roots_pop(&ctx, &frame);
        oseo_context_destroy(&ctx);
    }
    assert(reached_publication);
}

int main(void) {
    copy_checks();
    native_checks();
    sweep();
    puts("limbs ok");
}
`;

test("limb views require an entry grant and expose no writes", async () => {
  await withBigIntWorkspace(entrySource, "copy", async ({ input, entry }) => {
    const prepare = (runtime: typeof input) =>
      prepareNativeRuntime(
        host,
        nativeToolchain,
        target ?? describeTarget("linux-x86_64-gnu"),
        { getRuntimeInput: () => runtime },
        nativeBuildConfiguration,
      );
    await assert.rejects(
      prepare({ ...input, ffiCapabilities: input.ffiCapabilities!.slice(1) }),
      /requires a bigint-limb grant/u,
    );
    await writeFile(
      entry,
      `
      import { writeBigIntLimb } from "oseo:private/bigint";
      export function copy(value) { return writeBigIntLimb(value, 0, 1); }
    `,
    );
    await assert.rejects(prepare(input), /Unknown private bigint intrinsic/u);
  });
});

test(
  "rooted views publish normalized copies through the archive",
  { skip },
  async () => {
    await withBigIntWorkspace(entrySource, "copy", async (workspace) => {
      const { directory, runtime, input } = workspace;
      const cache = host.cache!;
      let builds = 0;
      const failures: string[] = [];
      const archiveHost = {
        ...host,
        cache: {
          ...cache,
          async getDirectory(name: string) {
            const path = join(directory, "cache", name);
            await mkdir(path, { recursive: true });
            return path;
          },
        },
        async run(request: Parameters<typeof host.run>[0]) {
          if (
            request.args.includes("-c") &&
            request.args.some((arg) => arg.endsWith(entryName))
          ) {
            builds++;
          }
          const result = await host.run(request);
          if (result.exitStatus !== 0) failures.push(result.stderr);
          return result;
        },
      };
      const prepared = await prepareNativeRuntime(
        archiveHost,
        nativeToolchain,
        target!,
        runtime,
        nativeBuildConfiguration,
      );
      const run = (source: string, gc: boolean, provider = runtime) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "limb_driver.c" }],
            prebuiltObjectPaths: [],
          },
          "limb_driver.c",
          archiveHost,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          gc
            ? {
                args: [],
                environment: {
                  variables: { OSEO_GC_EVERY_SAFEPOINT: "1" },
                },
              }
            : undefined,
          provider,
        );
      const cold = await run(driver, true);
      assert.equal(cold.exitStatus, 0, [cold.stderr, ...failures].join("\n"));
      assert.equal(cold.stdout, "limbs ok\n");
      assert.equal(builds, 1);
      const warm = await run(driver, false);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "limbs ok\n");
      assert.equal(builds, 1);
      const program = join(directory, "program.js");
      await writeFile(program, "console.log(1n + 2n);\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        archiveHost,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      const standalone = await run(emitted.stdout, true);
      assert.equal(standalone.exitStatus, 0, standalone.stderr);
      assert.equal(standalone.stdout, "3\n");
      assert.equal(builds, 1);
      await assert.rejects(
        run(driver, false, {
          getRuntimeInput: () => ({
            ...input,
            ffiCapabilities: input.ffiCapabilities!.slice(1),
          }),
        }),
        /capability registration/iu,
      );
      assert.equal(builds, 1);
    });
  },
);
