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
  PreparedNativeRuntimeMismatchError,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";
import {
  compareMathLimits,
  compareMathScalar,
} from "./scalar-entry/math/compare.ts";
import { mathEdges } from "./scalar-entry/math/program.ts";
import { selectScalar } from "./scalar-entry/runtime.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);

const declarationText = `// @oseo-ffi-version 1
// @oseo-ffi-include "runtime_internal.h"
// @oseo-ffi oseo_internal_number_exponentiate
// @oseo-ffi-abi (double, double) -> double
export function power(x: number, y: number): number;
`;
const entryText = `import { power as pow } from "./power.ffi.js";
export function scalar(x: boolean, y, enabled) {
  let exponent = 0;
  for (let i = 0; i < 3; i++) {
    exponent = exponent + 1;
  }
  if (enabled) return pow(x, exponent);
  return x ** y;
}
`;

// Count calls at the only entry edge. A Boolean must take generic
// ToNumeric even when the source gives the parameter a misleading hint.
const site = `#include "scalar.h"
static unsigned hits;
static unsigned misses;
static OseoResult guarded(OseoContext *ctx, OseoValue value) {
    if (!is_number(value)) {
        ++misses;
        return oseo_exponentiate(ctx, value, oseo_number(3));
    }
    ++hits;
    return normal(oseo_number(oseo_scalar(number_value(value), 0, true)));
}

int scalar_probe(OseoContext *ctx) {
    OseoResult fallback = guarded(ctx, oseo_boolean(true));
    if (fallback.status != OSEO_STATUS_NORMAL ||
        fallback.value != oseo_number(1) || hits || misses != 1) return 1;
    const size_t slots[] = {0, 65535, 65536};
    const size_t depths[] = {0, 254, 255, 256};
    for (size_t i = 0; i < 3; ++i) {
        for (size_t j = 0; j < 4; ++j) {
            ctx->active_frame_slots = slots[i];
            ctx->call_depth = depths[j];
            OseoRootFrame *roots = ctx->roots;
            size_t allocations = ctx->allocation_attempts;
            size_t collections = ctx->collections;
            OseoResult result = guarded(ctx, oseo_number(-0.5));
            if (result.status != OSEO_STATUS_NORMAL ||
                result.value != oseo_number(-0.125) ||
                ctx->active_frame_slots != slots[i] ||
                ctx->call_depth != depths[j] || ctx->roots != roots ||
                ctx->allocation_attempts != allocations ||
                ctx->collections != collections) return 2;
        }
    }
    ctx->active_frame_slots = 0;
    ctx->call_depth = 0;
    return hits != 12 || misses != 1 || oseo_scalar(2, 5, false) != 32;
}
`;
const source = `#include "oseo_runtime.h"
int scalar_probe(OseoContext *);
int main(void) {
    OseoContext ctx;
    oseo_context_init(&ctx, "probe", 5);
    int result = scalar_probe(&ctx);
    oseo_context_destroy(&ctx);
    return result;
}
`;

test(
  "scalar entries keep the generic miss and reject stale archives",
  {
    skip: nativeTarget == null ? "requires a supported native host" : false,
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "scalar-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const entry = pathToFileURL(join(directory, "entry.ts"));
    const declaration = pathToFileURL(join(directory, "power.ffi.d.ts"));
    await writeFile(entry, entryText);
    await writeFile(declaration, declarationText);
    const concrete = process.versions.deno
      ? createDenoHost()
      : createNodeHost();
    const cache = concrete.cache;
    assert.ok(cache);
    const published: string[] = [];
    const isolated = {
      ...concrete,
      cache: {
        acquireFileLock: cache.acquireFileLock,
        hasFile: cache.hasFile,
        async getDirectory(name: string) {
          const path = join(directory, name);
          await mkdir(path, { recursive: true });
          return path;
        },
        async publishFile(from: string, to: string) {
          await cache.publishFile(from, to);
          published.push(to);
        },
      },
    };
    const select = () =>
      selectScalar(isolated, {
        entry,
        declaration,
        signature: {
          parameters: ["number", "number", "boolean"],
          result: "number",
        },
        header: "runtime_internal.h",
        provider: "runtime_primitive.c",
        symbol: "oseo_internal_number_exponentiate",
        site: "scalar_probe.c",
        include: () => site,
      });
    await writeFile(
      declaration,
      declarationText.replace("version 1", "version 2"),
    );
    await assert.rejects(select(), /version 1 scalar fixture/u);
    await writeFile(declaration, declarationText);
    const { runtime, host, header } = await select();
    assert.match(header, /_Generic\(&oseo_internal_number_exponentiate/u);
    assert.doesNotMatch(header, /OseoContext|OseoResult|oseo_collect/u);
    const prepared = await prepareNativeRuntime(
      host,
      nativeToolchain,
      nativeTarget!,
      runtime,
      nativeBuildConfiguration,
    );
    const run = (forced: boolean) =>
      runNativeUnits(
        {
          sources: [{ source, sourceName: "probe.c" }],
          prebuiltObjectPaths: [],
        },
        "probe.c",
        host,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        {
          environment: {
            variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
          },
        },
        runtime,
      );
    const cold = await run(false);
    assert.equal(cold.exitStatus, 0, cold.stderr);
    assert.equal(published.length, 1);
    assert.ok(published[0]!.includes(prepared.archiveKey));
    assert.deepEqual(await run(true), cold);
    assert.equal(published.length, 1);
    await writeFile(entry, entryText + "\n");
    await assert.rejects(run(false), PreparedNativeRuntimeMismatchError);
    const changed = await select();
    const next = await prepareNativeRuntime(
      changed.host,
      nativeToolchain,
      nativeTarget!,
      changed.runtime,
      nativeBuildConfiguration,
    );
    assert.notEqual(next.archiveKey, prepared.archiveKey);
    await writeFile(entry, entryText);
    await writeFile(declaration, declarationText + "\n");
    await assert.rejects(run(false), PreparedNativeRuntimeMismatchError);
    await writeFile(declaration, declarationText);
    const shadow = join(directory, "power.ffi.js");
    await writeFile(shadow, "");
    await assert.rejects(run(false), PreparedNativeRuntimeMismatchError);
    await rm(shadow);

    if (hostCcLane || nativeBuildConfiguration !== "checked") return;
    const program = join(directory, "program.js");
    const output = join(directory, "musl");
    await writeFile(program, "console.log(1);\n");
    const built = await runNativeCli(
      {
        args: [
          "build",
          program,
          "--target",
          "linux-aarch64-musl",
          "--build-config",
          "optimized",
          "-o",
          output,
        ],
        version: "0.0.0",
      },
      {
        ...host,
        // Use the same native caller so the static linker must extract the
        // scalar member, even though no JavaScript import can name it.
        writeTextFile: (path, text) =>
          host.writeTextFile(
            path,
            path.endsWith("/generated.c") ? source : text,
          ),
      },
      undefined,
      undefined,
      { runtime },
    );
    assert.equal(built.exitStatus, 0, built.stderr);
    const image = await readFile(output);
    assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
    assert.equal(image.readUInt16LE(18), 183);
    assert.ok(elfSymbols(image).has("scalar_probe"));
    const offset = Number(image.readBigUInt64LE(32));
    for (let i = 0; i < image.readUInt16LE(56); i++) {
      assert.notEqual(
        image.readUInt32LE(offset + i * image.readUInt16LE(54)),
        3,
      );
    }
  },
);

test(
  "scalar Math functions match the C helpers and the host",
  {
    skip: nativeTarget == null ? "requires a supported native host" : false,
  },
  () =>
    compareMathScalar(
      mathEdges.flatMap((x, i) => [
        [x, mathEdges[(i * 7 + 3) % mathEdges.length]!] as const,
        [mathEdges[(i * 11 + 5) % mathEdges.length]!, x] as const,
      ]),
    ),
);

test(
  "scalar Math functions keep the resource limits of the C helpers",
  {
    skip: nativeTarget == null ? "requires a supported native host" : false,
  },
  compareMathLimits,
);
