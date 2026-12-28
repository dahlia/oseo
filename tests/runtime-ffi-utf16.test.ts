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
  admitsFfiBinding,
  describeTarget,
  ffiAdapterName,
  privateStringModuleId,
  resolveFfiHeader,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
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

const declaration = `
// @oseo-ffi-version 2
// @oseo-ffi-include "utf16_probe.h"
// @oseo-ffi utf16_checksum
// @oseo-ffi-abi (utf16[count], size_t) -> double
export function checksum(text: string, count: number): number;
// @oseo-ffi utf16_checksum_count_first
// @oseo-ffi-abi (size_t, utf16[count]) -> double
export function checksumCountFirst(count: number, text: string): number;
`;
const entry = `
import { length as unitCount, codeUnitAt } from "oseo:private/string";
import { checksum, checksumCountFirst } from "./utf16_probe.ffi.js";
export function probe(text: string, index: number, operation: number) {
  if (operation === 0) return unitCount(text);
  if (operation === 1) return codeUnitAt(text, index);
  if (operation === 3) return checksumCountFirst(index, text);
  return checksum(text, index);
}
`;
const header = `
#include <stddef.h>
#include <stdint.h>
extern size_t utf16_calls;
double utf16_checksum(const uint16_t *units, size_t count);
double utf16_checksum_count_first(size_t count, const uint16_t *units);
`;
const provider = `
#include "utf16_probe.h"
#undef NDEBUG
#include <assert.h>
size_t utf16_calls;
double utf16_checksum(const uint16_t *units, size_t count) {
    ++utf16_calls;
    assert(units != NULL);
    uint32_t hash = 0;
    for (size_t i = 0; i < count; ++i) hash = hash * 31u + units[i];
    return (double)hash;
}
double utf16_checksum_count_first(size_t count, const uint16_t *units) {
    return utf16_checksum(units, count);
}
`;
const driver = `
#include "runtime_internal.h"
#include "utf16_probe.h"
#undef NDEBUG
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

OseoResult oseo_private_entry_ffi_utf16_probe(
    OseoContext *, OseoValue, size_t, const OseoValue *);
OseoResult UTF16_ADAPTER(OseoContext *, const OseoValue *, size_t);

static OseoValue checked(OseoResult result) {
    assert(result.status == OSEO_STATUS_NORMAL);
    return result.value;
}

static void expect_number(OseoResult result, double expected) {
    OseoValue value = checked(result);
    assert(is_number(value) && number_value(value) == expected);
}

static OseoResult probe(
    OseoContext *context, OseoValue text, OseoValue index, int operation
) {
    const OseoValue args[] = {text, index, oseo_number(operation)};
    return oseo_private_entry_ffi_utf16_probe(
        context, oseo_undefined(), 3u, args);
}

static void reject(
    OseoContext *context, OseoValue text, OseoValue count, int operation,
    OseoIntrinsic kind
) {
    size_t before = utf16_calls;
    OseoValue prototype = checked(oseo_intrinsic(context, kind));
    OseoResult result = probe(context, text, count, operation);
    assert(utf16_calls == before);
    assert(result.status == OSEO_STATUS_THROW && !context->has_diagnostic);
    assert(checked(oseo_internal_get_prototype(context, result.value)) ==
        prototype);
}

static void bad_index(OseoContext *context, OseoValue text, OseoValue index) {
    assert(probe(context, text, index, 1).status == OSEO_STATUS_THROW);
    assert(context->has_diagnostic);
    assert(strcmp(context->error_code, "OSEO2001") == 0);
    context->has_diagnostic = false;
}

static OseoValue patch_methods(OseoContext *context) {
    OseoValue prototype =
        checked(oseo_intrinsic(context, OSEO_INTRINSIC_STRING_PROTOTYPE));
    const char *names[] = {"charCodeAt", "at", "codePointAt"};
    const OseoPropertyAttributes attributes = {true, false, true, false};
    for (size_t i = 0; i < sizeof(names) / sizeof(names[0]); ++i) {
        OseoValue key = checked(oseo_internal_ascii_string(context, names[i]));
        checked(oseo_object_define(
            context, prototype, key, oseo_undefined(), attributes));
    }
    OseoValue iterator = checked(
        oseo_internal_well_known_symbol(context, OSEO_WELL_KNOWN_ITERATOR));
    checked(oseo_object_define(
        context, prototype, iterator, oseo_undefined(), attributes));
    return prototype;
}

static void check_maximum(OseoContext *context, OseoValue *text) {
    size_t count = OSEO_MAX_STRING_LENGTH;
    uint16_t *units = calloc(count, sizeof(*units));
    assert(units != NULL);
    units[count - 1u] = 0xdc00u;
    *text = checked(oseo_string_from_units(context, units, count));
    free(units);
    expect_number(probe(context, *text, oseo_undefined(), 0), (double)count);
    expect_number(probe(context, *text, oseo_number((double)(count - 1u)), 1),
        0xdc00);
    expect_number(probe(context, *text, oseo_number((double)count), 2), 0xdc00);
    bad_index(context, *text, oseo_number((double)count));
    reject(context, *text, oseo_number((double)(count + 1u)), 2,
        OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE);
}

int main(int argc, char **argv) {
    (void)argv;
    OseoContext context;
    oseo_context_init(&context, "utf16.c", 7u);
    OseoValue wrapper = patch_methods(&context);
    assert(ordinary_object(wrapper)->primitive_data);
    OseoValue text = oseo_undefined();
    OseoRootFrame frame = {NULL, &text, 1u};
    oseo_roots_push(&context, &frame);

    const OseoValue zero = oseo_number(0);
    text = checked(oseo_string_from_units(&context, NULL, 0));
    expect_number(probe(&context, text, zero, 0), 0);
    expect_number(probe(&context, text, zero, 2), 0);
    bad_index(&context, text, zero);

    const uint16_t one[] = {0xd800};
    text = checked(oseo_string_from_units(&context, one, 1));
    assert(text == checked(oseo_string_from_units(&context, one, 1)));
    expect_number(probe(&context, text, zero, 0), 1);
    expect_number(probe(&context, text, oseo_number(-0.0), 1), 0xd800);
    expect_number(probe(&context, text, oseo_number(1), 2), 0xd800);
    expect_number(probe(&context, text, zero, 2), 0);

    const uint16_t mixed[] = {0xd800, 0, 0xdc00, 0xffff};
    text = checked(oseo_string_from_units(&context, mixed, 4));
    expect_number(probe(&context, text, oseo_number(2), 1), 0xdc00);
    expect_number(probe(&context, text, oseo_number(3), 2), 53195776);
    expect_number(probe(&context, text, oseo_number(4), 2), 1649134591);
    expect_number(probe(&context, text, oseo_number(3), 3), 53195776);
    reject(&context, text, oseo_number(5), 3,
        OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE);
    /* The seven code units of the URI baseline, repeated 512 times. */
    const uint16_t uri[] = {'a', ' ', '/', 0xe9, 0x4e2d, 0xd83d, 0xde00};
    uint16_t long_units[3584];
    for (size_t i = 0; i < 3584u; ++i) long_units[i] = uri[i % 7u];
    text = checked(oseo_string_from_units(&context, long_units, 3584));
    expect_number(probe(&context, text, zero, 0), 3584);
    expect_number(probe(&context, text, oseo_number(3584), 2), 3714588672);

    const double invalid[] = {-1, 0.5, 3585, NAN, INFINITY, 0x1p64};
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); ++i) {
        OseoValue index = oseo_number(invalid[i]);
        bad_index(&context, text, index);
        reject(&context, text, index, 2, OSEO_INTRINSIC_RANGE_ERROR_PROTOTYPE);
    }
    reject(&context, text, oseo_undefined(), 2,
        OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE);
    reject(&context, wrapper, zero, 2, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE);
    reject(&context, zero, zero, 2, OSEO_INTRINSIC_TYPE_ERROR_PROTOTYPE);
    assert(probe(&context, wrapper, zero, 0).status == OSEO_STATUS_THROW);
    assert(context.has_diagnostic);
    context.has_diagnostic = false;

    if (argc > 1) {
        assert(context.collect_every_safepoint);
        check_maximum(&context, &text);
        puts("maximum String checked");
    }
    oseo_roots_pop(&context, &frame);

    // Give the adapter the only live reference to an unshared String.
    context.observe_specialization = true;
    const uint16_t unshared[] = {0xe000};
    OseoValue value = checked(
        oseo_internal_allocate_uninterned_string(&context, unshared, 1));
    OseoValue args[] = {value, oseo_number(1)};
    size_t collections = context.collections;
    size_t allocations = context.allocation_attempts;
    size_t calls = utf16_calls;
    expect_number(UTF16_ADAPTER(&context, args, 2), 0xe000);
    size_t expected = collections + context.collect_every_safepoint;
    assert(context.collections == expected);
    assert(context.allocation_attempts == allocations);
    assert(utf16_calls == calls + 1);
    oseo_collect(&context);
    oseo_context_destroy(&context);
    puts("private UTF-16 reads ok");
    return 0;
}
`;

const parse = (source: string) =>
  parseFfiDeclaration({ sourceId: "utf16_probe.ffi.d.ts", source });

test("UTF-16 descriptors require a v2 primitive and safe size_t count", () => {
  for (const count of ["size_t", "size_t as safe"]) {
    const result = parse(declaration.replaceAll("size_t", count));
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.declaration?.bindings[0]?.parameters[0], {
      kind: "utf16",
      lengthIndex: 1,
    });
    assert.deepEqual(result.declaration?.bindings[1]?.parameters[1], {
      kind: "utf16",
      lengthIndex: 0,
    });
  }
  for (const source of [
    declaration.replace("version 2", "version 1"),
    declaration.replace("text: string", "text: String"),
    declaration.replace("count: number", "count: string"),
    declaration.replace("utf16[count]", "utf16[missing]"),
    declaration.replace("utf16[count]", "utf16[text]"),
    declaration.replace("size_t", "int"),
    declaration
      .replace("size_t", "size_t as bigint")
      .replace("count: number", "count: bigint"),
    declaration.replace("-> double", "-> utf16[count]"),
  ]) {
    assert.equal(parse(source).declaration, undefined, source);
  }
});

interface Workspace {
  readonly directory: string;
  readonly declarationPath: string;
  readonly program: string;
  readonly runtime: RuntimeInputProvider;
  readonly driverSource: string;
  readonly adapter: string;
}

async function withWorkspace(
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-ffi-utf16-"));
  const url = (name: string) => pathToFileURL(join(directory, name));
  const declarationPath = join(directory, "utf16_probe.ffi.d.ts");
  const program = join(directory, "user.js");
  const original = cRuntimeProvider.getRuntimeInput();
  const adapter = ffiAdapterName(original.abiVersion, 0, 0);
  const runtime: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "utf16_probe.h", url: url("utf16_probe.h") },
        { kind: "source", name: "utf16_probe.c", url: url("utf16_probe.c") },
      ],
      privateIntrinsicModule: {
        canonicalId: privateStringModuleId,
        trustedImporters: [url("entry.ts").href],
      },
      generatedInputs: [
        {
          kind: "ffi-adapter",
          name: "internal_ffi_0.c",
          url: url("utf16_probe.ffi.d.ts"),
          moduleIndex: 0,
          logicalHeader: "utf16_probe.h",
          header: "utf16_probe.h",
          provider: "utf16_probe.c",
          trustedEntries: [url("entry.ts").href],
        },
        {
          kind: "private-ffi-entry",
          name: "entry.c",
          url: url("entry.ts"),
          exportName: "probe",
          symbol: "oseo_private_entry_ffi_utf16_probe",
        },
      ],
    }),
  };
  try {
    await Promise.all([
      writeFile(declarationPath, declaration),
      writeFile(url("entry.ts"), entry),
      writeFile(url("utf16_probe.h"), header),
      writeFile(url("utf16_probe.c"), provider),
    ]);
    await body({
      directory,
      declarationPath,
      program,
      runtime,
      adapter,
      driverSource: `#define UTF16_ADAPTER ${adapter}\n${driver}`,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("the UTF-16 inventory refuses an unreviewed count index", async () => {
  await withWorkspace(async ({ runtime }) => {
    const { assets, generatedInputs } = runtime.getRuntimeInput();
    const registration = generatedInputs?.find((i) => i.kind === "ffi-adapter");
    assert.ok(registration);
    const inventoryEntry = resolveFfiHeader(
      "linux-x86_64-gnu",
      registration,
      assets,
    );
    assert.ok(inventoryEntry);
    const { declaration: parsed } = parse(declaration);
    assert.ok(parsed);
    assert.equal(inventoryEntry.prototypes.size, parsed.bindings.length);
    for (const binding of parsed.bindings) {
      assert.ok(admitsFfiBinding(inventoryEntry, binding));
      const parameters = binding.parameters.map((parameter) =>
        parameter.kind === "utf16"
          ? { ...parameter, lengthIndex: 1 - parameter.lengthIndex }
          : parameter,
      );
      assert.equal(
        admitsFfiBinding(inventoryEntry, { ...binding, parameters }),
        false,
      );
    }
  });
});

test("user modules cannot import UTF-16 reads", async () => {
  await withWorkspace(async ({ program, runtime }) => {
    const refusals = [
      [
        'import { length } from "oseo:private/string"; length("x");',
        /OSEO1001/u,
      ],
      [
        'import { checksum } from "./utf16_probe.ffi.js"; checksum("x", 1);',
        /OSEO3001/u,
      ],
    ] as const;
    for (const [source, diagnostic] of refusals) {
      /* eslint-disable no-await-in-loop -- One user file, two imports. */
      await writeFile(program, source);
      const result = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        compilerHost,
        undefined,
        undefined,
        { runtime },
      );
      /* eslint-enable no-await-in-loop */
      assert.equal(result.exitStatus, 1);
      assert.match(result.stderr, diagnostic);
      assert.equal(result.stdout, "");
    }
  });
});

test(
  "the UTF-16 probe links cold and warm and reads through GC",
  { skip },
  async () => {
    await withWorkspace(async (workspace) => {
      const { directory, declarationPath, runtime, driverSource, program } =
        workspace;
      const cache = compilerHost.cache!;
      const adapterCompilations: string[] = [];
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
            adapterCompilations.push(
              ...request.args.filter((part) =>
                part.endsWith("internal_ffi_0.c"),
              ),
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
                args: ["maximum"],
                environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
              }
            : undefined,
          runtime,
        );

      const cold = await run(driverSource, true);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(
        cold.stdout,
        "maximum String checked\nprivate UTF-16 reads ok\n",
      );
      assert.equal(adapterCompilations.length, 1);
      const warm = await run(driverSource);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, "private UTF-16 reads ok\n");
      assert.equal(adapterCompilations.length, 1);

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
      assert.equal(adapterCompilations.length, 1);

      await writeFile(declarationPath, declaration + "\n");
      const before = builds;
      await assert.rejects(run(driverSource), /generated runtime input/iu);
      assert.equal(builds, before);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    });
  },
);

test(
  "the UTF-16 probe cross-links into a static AArch64 Linux ELF",
  { skip },
  async (context) => {
    if (hostCcLane) {
      context.skip("requires Zig for cross-linking");
      return;
    }
    await withWorkspace(
      async ({ directory, runtime, driverSource, adapter }) => {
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
        assert.ok(symbols.has(adapter));
        assert.ok(symbols.has("utf16_checksum"));
      },
    );
  },
);
