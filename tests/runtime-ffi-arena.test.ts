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
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type FfiRecordLayout,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const compilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const nativeTarget = targetForExecutionHost(compilerHost.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;

const entrySource = `
import {
  defineArray, reserveNext, writeField, readField, publishArena,
} from "oseo:private/arena";

export function build(mode, n, value) {
  if (mode === -1) return 0;
  defineArray(0, n, 2);
  if (mode === 13) return defineArray(1, value, 1);
  if (mode === 14) return reserveNext(value);
  if (mode === 15) return reserveNext(false);
  defineArray(1, 8, 1);
  if (mode === 1) return readField(0, 0, 0);
  if (mode === 2) return writeField(0, 1, 0, 1);
  if (mode === 3) return writeField(0, 0, 1, 1);
  writeField(0, 0, 0, value);
  if (mode === 4) return publishArena();
  if (mode === 5) return readField(0, 0, 0);
  writeField(0, 0, 1, -32768);
  writeField(0, 0, 2, 255);
  writeField(0, 0, 3, 0);
  writeField(0, 0, 4, 0);
  let i = 1;
  while (i < 5) {
    writeField(0, i, 0, i);
    writeField(0, i, 1, -i);
    writeField(0, i, 2, i);
    writeField(0, i, 3, i * 2);
    writeField(0, i, 4, i + 1);
    i++;
  }
  writeField(1, 0, 0, readField(0, 0, 1));
  writeField(1, 1, 0, readField(0, 0, 0));
  writeField(1, 1, 0, -9007199254740991);
  if (mode === 16) return reserveNext(0);
  if (mode === 6) throw value;
  if (mode === 7) return writeField(1, 0, 0, 9007199254740992);
  if (mode === 8) return readField(1, 0, 1);
  if (mode === 9) return writeField(1, 0, 0, false);
  const artifact = publishArena();
  if (mode === 10) return publishArena();
  if (mode === 11) return readField(0, 0, 0);
  if (mode === 12) return writeField(0, 0, 0, 0);
  if (mode === 17) return reserveNext(1);
  return artifact;
}
`;

const header = `
#include <stdint.h>
typedef struct {
    uint32_t pc;
    int16_t change;
    uint8_t op;
    uint64_t input, trail;
} Frame;
typedef struct { int64_t slot; } Register;
`;
const records: readonly FfiRecordLayout[] = [
  {
    name: "Frame",
    size: 24,
    alignment: 8,
    fields: [
      { name: "pc", bits: 32, signed: false, offset: 0 },
      { name: "change", bits: 16, signed: true, offset: 4 },
      { name: "op", bits: 8, signed: false, offset: 6 },
      { name: "input", bits: 64, signed: false, offset: 8 },
      { name: "trail", bits: 64, signed: false, offset: 16 },
    ],
  },
  {
    name: "Register",
    size: 8,
    alignment: 8,
    fields: [{ name: "slot", bits: 64, signed: true, offset: 0 }],
  },
];

const owner = `
#include "runtime_internal.h"
#include "runtime_private_arena.h"
#include "rows.h"
#include <stdlib.h>
typedef struct { Frame *frames; Register *registers; } Artifact;
size_t releases;
static void destroy(void *address) {
    Artifact *object = address;
    free(object->frames);
    free(object->registers);
    free(object);
    ++releases;
}
static OseoResult finish(
    OseoContext *ctx, OseoPrivateArena *arena, void **out
) {
    if (arena->count != 2 || arena->arrays[0].length != 5 ||
        arena->arrays[1].length != 2) {
        return failure(ctx, "OSEO2001", "Incomplete artifact.");
    }
    Artifact *object = oseo_internal_allocate_work_bytes(ctx, sizeof *object);
    if (!object) return failure(ctx, "OSEO2001", "Publication failed.");
    object->frames = oseo_private_arena_take(arena, 0);
    object->registers = oseo_private_arena_take(arena, 1);
    *out = object;
    return normal(oseo_undefined());
}
const struct OseoArenaOwner oseo_arena_owner_rows = {{destroy}, finish};
`;

const driverSource = String.raw`
#include "runtime_internal.h"
#include "runtime_private_arena.h"
#include "rows.h"
#include <stdlib.h>
#include <stdio.h>
#include <math.h>
#undef NDEBUG
#include <assert.h>

extern const struct OseoArenaOwner oseo_arena_owner_rows;
extern size_t releases;
typedef struct { Frame *frames; Register *registers; } Artifact;
OseoResult oseo_private_entry_arena(
    OseoContext *, OseoValue, size_t, const OseoValue *);

OseoResult oseo_private_entry_publish_empty(
    OseoContext *, OseoValue, size_t, const OseoValue *);

static OseoResult build(OseoContext *ctx, int mode, double n, double value) {
    OseoValue args[] = {oseo_number(mode), oseo_number(n), oseo_number(value)};
    OseoResult result = oseo_private_entry_arena(
        ctx, oseo_undefined(), 3, args);
    assert(!ctx->roots);
    return result;
}

static OseoResult control(OseoContext *ctx) {
    OseoResult result = build(ctx, -1, 5, 42);
    if (result.status != OSEO_STATUS_NORMAL) return result;
    void *frames = NULL, *registers = NULL;
    size_t sizes[] = {2, 4, 5};
    for (size_t i = 0; i < 3; ++i) {
        void *next = oseo_internal_reallocate_work_bytes(
            ctx, frames, sizes[i] * sizeof(Frame));
        if (!next) goto failed;
        frames = next;
    }
    for (size_t i = 1; i <= 2; ++i) {
        void *next = oseo_internal_reallocate_work_bytes(
            ctx, registers, i * sizeof(Register));
        if (!next) goto failed;
        registers = next;
    }
    result = oseo_internal_ffi_handle_prepare(ctx, &oseo_arena_owner_rows.type);
    if (result.status == OSEO_STATUS_NORMAL) {
        void *artifact = oseo_internal_allocate_work_bytes(
            ctx, sizeof(Artifact));
        if (!artifact) goto failed;
        free(artifact);
    }
    free(frames);
    free(registers);
    return result;

failed:
    free(frames);
    free(registers);
    return failure(ctx, "OSEO2001", "Control allocation failed.");
}

static size_t budget(size_t fail) {
    OseoContext ctx;
    oseo_context_init(&ctx, "arena", 5);
    oseo_context_fail_allocation_at(&ctx, fail);
    OseoResult result = control(&ctx);
    size_t attempts = ctx.allocation_attempts;
    if (fail) {
        assert(attempts >= fail && result.status == OSEO_STATUS_THROW);
        assert(ctx.has_diagnostic && !strcmp(ctx.error_code, "OSEO2001"));
    } else {
        assert(result.status == OSEO_STATUS_NORMAL);
    }
    oseo_context_destroy(&ctx);
    return attempts;
}

int main(void) {
    OseoContext ctx;
    size_t attempts = budget(0);
    for (size_t i = 0; i <= attempts; ++i) {
        oseo_context_init(&ctx, "arena", 5);
        oseo_context_fail_allocation_at(&ctx, i);
        OseoResult result = build(&ctx, 0, 5, UINT32_MAX);
        if (i) {
            assert(ctx.allocation_attempts == budget(i));
            assert(result.status == OSEO_STATUS_THROW && ctx.has_diagnostic);
            assert(strcmp(ctx.error_code, "OSEO2001") == 0);
        } else {
            assert(result.status == OSEO_STATUS_NORMAL);
            assert(ctx.allocation_attempts == attempts);
            OseoValue handle = result.value;
            OseoRootFrame frame = {NULL, &handle, 1};
            oseo_roots_push(&ctx, &frame);
            oseo_collect(&ctx);
            const OseoNativeResourceType *type = &oseo_arena_owner_rows.type;
            OseoNativeResourceType other = *type;
            assert(!oseo_internal_ffi_handle_address(handle, &other));
            const Artifact *a = oseo_internal_ffi_handle_address(handle, type);
            assert(a && a->frames[0].pc == UINT32_MAX);
            assert(a->frames[0].op == 255 && a->registers[0].slot == -32768);
            assert(a->registers[1].slot == -9007199254740991LL);
            for (int j = 1; j < 5; ++j) {
                assert(a->frames[j].change == -j && a->frames[j].op == j);
                assert(a->frames[j].input == (uint64_t)j * 2);
                assert(a->frames[j].trail == (uint64_t)j + 1);
            }
            assert(oseo_internal_ffi_handle_close(&ctx, handle));
            assert(!oseo_internal_ffi_handle_address(handle, type));
            assert(!oseo_internal_ffi_handle_close(&ctx, handle));
            assert(releases == 1);
            oseo_roots_pop(&ctx, &frame);
        }
        oseo_context_destroy(&ctx);
    }
    oseo_context_init(&ctx, "arena", 5);
    OseoResult empty = oseo_private_entry_publish_empty(
        &ctx, oseo_undefined(), 0, NULL);
    assert(empty.status == OSEO_STATUS_THROW && !ctx.has_diagnostic);
    assert(!ctx.roots);
    for (int mode = 1; mode <= 12; ++mode) {
        OseoResult bad = build(&ctx, mode, 5, 42);
        assert(bad.status == OSEO_STATUS_THROW && !ctx.has_diagnostic);
        if (mode == 6) assert(bad.value == oseo_number(42));
    }
    /* Undefined array, invalid indexes, zero bound, full and consumed. */
    OseoResult range = oseo_intrinsic(
        &ctx, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE);
    assert(range.status == OSEO_STATUS_NORMAL);
    const struct { int mode, bound, value; } refused[] = {
        {14, 5, 1}, {14, 5, -1}, {14, 5, 2}, {15, 5, 0},
        {14, 0, 0}, {16, 5, 42}, {17, 5, 42}
    };
    for (size_t i = 0; i < sizeof refused / sizeof *refused; ++i) {
        OseoResult bad = build(
            &ctx, refused[i].mode, refused[i].bound, refused[i].value);
        assert(bad.status == OSEO_STATUS_THROW && !ctx.has_diagnostic);
        OseoResult proto = oseo_internal_get_prototype(&ctx, bad.value);
        assert(proto.status == OSEO_STATUS_NORMAL);
        assert(proto.value == range.value);
    }
    /* The byte cap binds first for frames, the row cap for registers. */
    assert(build(&ctx, 13, 2796202, 4194304).status == OSEO_STATUS_NORMAL);
    assert(build(&ctx, 13, 2796203, 4194304).status == OSEO_STATUS_THROW);
    assert(build(&ctx, 13, 2796202, 4194305).status == OSEO_STATUS_THROW);
    assert(!ctx.has_diagnostic);
    double invalid[] = {-1, 0, 4, NAN, 0.5, INFINITY, 0x1p64};
    for (size_t i = 0; i < sizeof invalid / sizeof *invalid; ++i) {
        assert(build(&ctx, 0, invalid[i], 0).status == OSEO_STATUS_THROW);
    }
    assert(build(&ctx, 0, 5, 0x1p32).status == OSEO_STATUS_THROW);
    assert(build(&ctx, 0, 5, -1).status == OSEO_STATUS_THROW);
    oseo_context_destroy(&ctx);
    assert(releases == 5);
    puts("arena ok");
}
`;
async function withWorkspace(
  body: (workspace: {
    readonly directory: string;
    readonly runtime: RuntimeInputProvider;
    readonly layouts: FfiRecordLayout[];
  }) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-arena-"));
  const url = (name: string) => pathToFileURL(join(directory, name));
  const original = cRuntimeProvider.getRuntimeInput();
  const primary = url("entry.ts");
  const secondary = url("empty.ts");
  const trustedEntries = [primary.href, secondary.href];
  const layouts = [...records];
  const runtime: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "rows.h", url: url("rows.h") },
        { kind: "source", name: "rows.c", url: url("rows.c") },
      ],
      privateIntrinsicModule: {
        canonicalId: "oseo:private/arena",
        trustedImporters: trustedEntries,
      },
      ffiCapabilities: layouts.length
        ? [
            {
              id: "rows",
              capability: { kind: "arena", records: layouts },
              trustedEntries,
              nativeInputs: [
                "rows.h",
                "rows.c",
                "runtime_private_arena.h",
                "runtime_ffi_arena.c",
              ],
            },
          ]
        : [],
      generatedInputs: [
        {
          kind: "private-ffi-entry",
          name: "entry.c",
          url: primary,
          exportName: "build",
          symbol: "oseo_private_entry_arena",
        },
        {
          kind: "private-ffi-entry",
          name: "empty.c",
          url: secondary,
          exportName: "empty",
          symbol: "oseo_private_entry_publish_empty",
        },
      ],
    }),
  };
  try {
    await writeFile(primary, entrySource);
    await writeFile(
      secondary,
      `import { publishArena } from "oseo:private/arena";
export function empty() { return publishArena(); }
`,
    );
    await writeFile(url("rows.h"), header);
    await writeFile(url("rows.c"), owner);
    await body({ directory, runtime, layouts });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test(
  "a generated arena publishes a typed artifact exactly once",
  { skip },
  async () => {
    await withWorkspace(async ({ directory, runtime, layouts }) => {
      const cache = compilerHost.cache!;
      const compilations: string[] = [];
      let builds = 0;
      const host: CompilerHost = {
        ...compilerHost,
        cache: {
          ...cache,
          async getDirectory(name) {
            const path = join(directory, "cache", name);
            await mkdir(path, { recursive: true });
            return path;
          },
        },
        run(request) {
          if (request.args.includes("-o")) builds++;
          if (request.args.includes("-c")) {
            compilations.push(
              ...request.args.filter((part) => part.endsWith("entry.c")),
            );
          }
          return compilerHost.run(request);
        },
      };
      const prepare = () =>
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
      const prepared = await prepare();
      const run = (source: string, forceCollection = false) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          forceCollection
            ? {
                args: [],
                environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
              }
            : undefined,
          runtime,
        );

      const cold = await run(driverSource, true);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(cold.stdout, "arena ok\n");
      assert.equal(compilations.length, 1);
      const warm = await run(driverSource);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "arena ok\n");
      assert.equal(compilations.length, 1);

      const program = join(directory, "user.js");
      await writeFile(program, "console.log(encodeURIComponent('a b'));\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      const standalone = await run(emitted.stdout);
      assert.equal(standalone.exitStatus, 0, standalone.stderr);
      assert.equal(standalone.stdout, "a%20b\n");
      assert.equal(compilations.length, 1);

      const before = builds;
      layouts.splice(0);
      await assert.rejects(run(driverSource), /capability registration/iu);
      assert.equal(builds, before);
      await assert.rejects(prepare(), /requires an? arena grant/u);
      layouts.push(...records);
      await writeFile(join(directory, "rows.h"), header + "\n");
      await assert.rejects(run(driverSource), /capability native input/iu);
      assert.equal(builds, before);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    });
  },
);

test(
  "the work arena cross-links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    await withWorkspace(async ({ directory, runtime }) => {
      const target = describeTarget("linux-aarch64-musl");
      const prepared = await prepareNativeRuntime(
        compilerHost,
        nativeToolchain,
        target,
        runtime,
        nativeBuildConfiguration,
      );
      const generatedSourcePath = join(directory, "driver.c");
      await writeFile(generatedSourcePath, driverSource);
      await Promise.all(
        prepared.assets.map((asset) =>
          writeFile(join(directory, asset.name), asset.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: nativeBuildConfiguration,
        workingDirectory: directory,
        generatedSourcePath,
        runtimeDirectory: directory,
        runtimeSourcePaths: prepared.assets
          .filter((asset) => asset.kind === "source")
          .map((asset) => join(directory, asset.name)),
        target,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
        const result = await compilerHost.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.deepEqual([...image.subarray(0, 4)], [127, 69, 76, 70]);
      assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
      const tableOffset = Number(image.readBigUInt64LE(32));
      for (let i = 0; i < image.readUInt16LE(56); i++) {
        const type = image.readUInt32LE(
          tableOffset + i * image.readUInt16LE(54),
        );
        assert.notEqual(type, 2, "no PT_DYNAMIC");
        assert.notEqual(type, 3, "no PT_INTERP");
      }
      const symbols = elfSymbols(image);
      assert.ok(symbols.has("oseo_private_entry_arena"));
      assert.ok(symbols.has("oseo_private_arena_publish"));
    });
  },
);
