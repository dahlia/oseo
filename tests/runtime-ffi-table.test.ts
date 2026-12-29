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
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type FfiRecordLayout,
  type RuntimeInput,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const host = process.versions.deno ? createDenoHost() : createNodeHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const tableModule = "oseo:private/table";

const record: FfiRecordLayout = {
  name: "table",
  size: 8,
  alignment: 4,
  fields: [
    { name: "code", bits: 32, signed: false, offset: 0 },
    { name: "delta", bits: 16, signed: true, offset: 4 },
    { name: "flags", bits: 8, signed: false, offset: 6 },
  ],
};

async function withTables(
  body: (runtime: RuntimeInput) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-static-table-"));
  try {
    const entry = "table-entry.ts";
    const other = "other-table-entry.ts";
    const inputs = "fixture_table.h";
    const owner = "fixture_table.c";
    const url = (name: string) => pathToFileURL(join(directory, name));
    await Promise.all([
      writeFile(
        url(entry),
        `
import { tableLength, tableRead } from "oseo:private/table";
export function read(
  mode: number, table: string, index: number, field: number,
) {
  if (mode === 0) return tableLength(table);
  const value = tableRead(table, index, field);
  if (mode === 2) return value === -9223372036854775808n ? 1 : 0;
  if (mode === 3) return value === 18446744073709551615n ? 1 : 0;
  return value;
}
`,
      ),
      writeFile(
        url(other),
        `
import { tableRead } from "oseo:private/table";
export function readOther() { return tableRead("other", 0, 0); }
`,
      ),
      writeFile(
        url(inputs),
        `
#include "runtime_private_table.h"
typedef struct {
    uint32_t code;
    int16_t delta;
    uint8_t flags;
} table;
typedef struct {
    uint32_t value;
} OseoPrivateTableElement_0;
OSEO_PRIVATE_TABLE_DECLARE(key, table);
OSEO_PRIVATE_TABLE_DECLARE(fixture_other, OseoPrivateTableElement_0);
OSEO_PRIVATE_TABLE_DECLARE(fixture_signed, int64_t);
OSEO_PRIVATE_TABLE_DECLARE(count, uint64_t);
OSEO_PRIVATE_TABLE_DECLARE(fixture_empty, uint32_t);
`,
      ),
      writeFile(
        url(owner),
        `
#include "fixture_table.h"
static const table key[] = {
    {0u, INT16_MIN, UINT8_MAX},
    {1u, -1, 2u},
    {5u, 7, 42u},
    {10u, 0, 0u},
    {UINT32_MAX, INT16_MAX, 1u},
};
static const OseoPrivateTableElement_0 fixture_other[] = {{3u}};
static const int64_t fixture_signed[] = {INT64_MIN};
static const uint64_t count[] = {UINT64_MAX};
OSEO_PRIVATE_TABLE_DEFINE(key, table)
OSEO_PRIVATE_TABLE_DEFINE(fixture_other, OseoPrivateTableElement_0)
OSEO_PRIVATE_TABLE_DEFINE(fixture_signed, int64_t)
OSEO_PRIVATE_TABLE_DEFINE(count, uint64_t)
const uint32_t *oseo_private_table_data_fixture_empty(size_t *length) {
    *length = 0u;
    return NULL;
}
`,
      ),
    ]);
    const original = cRuntimeProvider.getRuntimeInput();
    const trustedEntries = [url(entry).href];
    const otherEntries = [url(other).href];
    const nativeInputs = [inputs, owner];
    await body({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: inputs, url: url(inputs) },
        { kind: "source", name: owner, url: url(owner) },
      ],
      generatedInputs: [
        {
          kind: "private-ffi-entry",
          url: url(entry),
          name: "table_entry.c",
          exportName: "read",
          symbol: "oseo_private_entry_ffi_table_read",
        },
        {
          kind: "private-ffi-entry",
          url: url(other),
          name: "other_table_entry.c",
          exportName: "readOther",
          symbol: "oseo_private_entry_ffi_other_table_read",
        },
      ],
      privateIntrinsicModule: {
        canonicalId: tableModule,
        trustedImporters: [...trustedEntries, ...otherEntries],
      },
      ffiCapabilities: [
        {
          id: "rows",
          trustedEntries,
          nativeInputs,
          capability: {
            kind: "table",
            table: {
              name: "key",
              element: { kind: "record", record },
            },
          },
        },
        {
          id: "signed",
          trustedEntries,
          nativeInputs,
          capability: {
            kind: "table",
            table: {
              name: "fixture_signed",
              element: { kind: "scalar", scalar: { bits: 64, signed: true } },
            },
          },
        },
        {
          id: "unsigned",
          trustedEntries,
          nativeInputs,
          capability: {
            kind: "table",
            table: {
              name: "count",
              element: { kind: "scalar", scalar: { bits: 64, signed: false } },
            },
          },
        },
        {
          id: "empty",
          trustedEntries,
          nativeInputs,
          capability: {
            kind: "table",
            table: {
              name: "fixture_empty",
              element: { kind: "scalar", scalar: { bits: 32, signed: false } },
            },
          },
        },
        {
          id: "other",
          trustedEntries: otherEntries,
          nativeInputs,
          capability: {
            kind: "table",
            table: {
              name: "fixture_other",
              element: {
                kind: "record",
                record: {
                  name: "OseoPrivateTableElement_0",
                  size: 4,
                  alignment: 4,
                  fields: [
                    { name: "value", bits: 32, signed: false, offset: 0 },
                  ],
                },
              },
            },
          },
        },
      ],
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const driver = `
#include "fixture_table.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#define REQUIRE(condition) do { \\
    if (!(condition)) { \\
        fprintf(stderr, "%s:%d: %s\\n", __FILE__, __LINE__, #condition); \\
        abort(); \\
    } \\
} while (0)

extern OseoResult oseo_private_entry_ffi_table_read(
    OseoContext *, OseoValue, size_t, const OseoValue *
);
extern OseoResult oseo_private_entry_ffi_other_table_read(
    OseoContext *, OseoValue, size_t, const OseoValue *
);

static OseoResult read(
    OseoContext *context, const char *name, double mode,
    OseoValue index, double field
) {
    uint16_t units[16];
    size_t length = 0u;
    while (name[length] != 0) {
        REQUIRE(length < sizeof(units) / sizeof(units[0]));
        units[length] = (uint16_t)name[length];
        length++;
    }
    OseoResult key = oseo_string_from_units(context, units, length);
    REQUIRE(key.status == OSEO_STATUS_NORMAL);
    OseoValue args[] = {
        oseo_number(mode), key.value, index, oseo_number(field),
    };
    return oseo_private_entry_ffi_table_read(
        context, oseo_undefined(), 4u, args
    );
}

static void rows(void) {
    OseoContext context;
    oseo_context_init(&context, "table", 5u);
    size_t count;
    const table *native = oseo_private_table_data_key(&count);
    OseoResult length = read(&context, "rows", 0, oseo_number(0), 0);
    REQUIRE(length.status == OSEO_STATUS_NORMAL);
    REQUIRE(length.value == oseo_number((double)count));
    size_t positions[] = {0u, count / 2u, count - 1u};
    for (size_t n = 0; n < 3u; n++) {
        size_t i = positions[n];
        OseoValue index = oseo_number((double)i);
        double fields[] = {native[i].code, native[i].delta, native[i].flags};
        for (size_t field = 0; field < 3u; field++) {
            OseoResult result = read(&context, "rows", 1, index, (double)field);
            REQUIRE(result.status == OSEO_STATUS_NORMAL);
            REQUIRE(result.value == oseo_number(fields[field]));
        }
    }
    OseoResult signed_value = read(&context, "signed", 2, oseo_number(0), 0);
    REQUIRE(signed_value.status == OSEO_STATUS_NORMAL);
    REQUIRE(signed_value.value == oseo_number(1));
    OseoResult unsigned_value = read(
        &context, "unsigned", 3, oseo_number(0), 0
    );
    REQUIRE(unsigned_value.status == OSEO_STATUS_NORMAL);
    REQUIRE(unsigned_value.value == oseo_number(1));
    OseoResult empty = read(&context, "empty", 0, oseo_number(0), 0);
    REQUIRE(empty.status == OSEO_STATUS_NORMAL);
    REQUIRE(empty.value == oseo_number(0));
    OseoResult other = oseo_private_entry_ffi_other_table_read(
        &context, oseo_undefined(), 0u, NULL
    );
    REQUIRE(other.status == OSEO_STATUS_NORMAL);
    REQUIRE(other.value == oseo_number(3));
    oseo_context_destroy(&context);
}

static void reject(const char *table, OseoValue index, double field) {
    OseoContext context;
    oseo_context_init(&context, "table", 5u);
    REQUIRE(read(&context, table, 1, index, field).status == OSEO_STATUS_THROW);
    oseo_context_destroy(&context);
}

int main(void) {
    rows();
    reject("rows", oseo_number(5), 0);
    reject("empty", oseo_number(0), 0);
    reject("rows", oseo_number(-1), 0);
    reject("rows", oseo_number(1.25), 0);
    reject("rows", oseo_number(NAN), 0);
    reject("rows", oseo_number(INFINITY), 0);
    reject("rows", oseo_number(0x1p64), 0);
    reject("rows", oseo_undefined(), 0);
    reject("rows", oseo_number(0), 3);
    reject("unsigned", oseo_number(0), 1);
    reject("other", oseo_number(0), 0);
    return 0;
}
`;

test("table imports require a grant and expose no write", async () => {
  await withTables(async (runtime) => {
    const target = nativeTarget ?? describeTarget("linux-x86_64-gnu");
    const prepare = (input: RuntimeInput) =>
      prepareNativeRuntime(
        host,
        nativeToolchain,
        target,
        { getRuntimeInput: () => input },
        nativeBuildConfiguration,
      );
    await assert.rejects(
      prepare({ ...runtime, ffiCapabilities: [] }),
      /requires a table grant/u,
    );
    const entry = runtime.generatedInputs![0]!.url;
    await writeFile(
      entry,
      `
import { tableWrite } from "oseo:private/table";
export function read() { return tableWrite("rows", 0, 0, 1); }
`,
    );
    await assert.rejects(prepare(runtime), /Unknown private table intrinsic/u);
  });
});

test("checked readers agree with their native owners", { skip }, async () => {
  await withTables(async (runtime) => {
    const provider = { getRuntimeInput: () => runtime };
    const args = {
      sources: [{ source: driver, sourceName: "table_driver.c" }],
      prebuiltObjectPaths: [],
    };
    const failures: string[] = [];
    const reportingHost = {
      ...host,
      async run(request: Parameters<typeof host.run>[0]) {
        const attempt = await host.run(request);
        if (attempt.exitStatus !== 0) failures.push(attempt.stderr);
        return attempt;
      },
    };
    const prepared = await prepareNativeRuntime(
      reportingHost,
      nativeToolchain,
      nativeTarget!,
      provider,
      nativeBuildConfiguration,
    );
    const run = (input = provider) =>
      runNativeUnits(
        args,
        "table_driver.c",
        reportingHost,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        undefined,
        input,
      );
    const result = await run();
    assert.equal(result.exitStatus, 0, [result.stderr, ...failures].join("\n"));

    const [fixtureRows, ...otherGrants] = runtime.ffiCapabilities!;
    assert.ok(fixtureRows?.capability.kind === "table");
    const nativeTable = fixtureRows.capability.table;
    const mismatched = {
      getRuntimeInput: (): RuntimeInput => ({
        ...runtime,
        ffiCapabilities: [
          {
            ...fixtureRows,
            capability: {
              kind: "table",
              table: {
                ...nativeTable,
                element: {
                  kind: "record",
                  record: {
                    ...record,
                    size: 16,
                    alignment: 8,
                    fields: [
                      { name: "code", bits: 16, signed: true, offset: 0 },
                      { name: "delta", bits: 16, signed: true, offset: 4 },
                      { name: "flags", bits: 8, signed: false, offset: 7 },
                    ],
                  },
                },
              },
            },
          },
          ...otherGrants,
        ],
      }),
    };
    await assert.rejects(run(mismatched), {
      name: "PreparedNativeRuntimeMismatchError",
      message: /FFI capability registration/u,
    });
    const changed = await prepareNativeRuntime(
      host,
      nativeToolchain,
      nativeTarget!,
      mismatched,
      nativeBuildConfiguration,
    );
    assert.notEqual(changed.archiveKey, prepared.archiveKey);

    const directory = await mkdtemp(join(tmpdir(), "oseo-table-mismatch-"));
    try {
      const sourcePath = join(directory, "table_entry.c");
      await Promise.all(
        changed.assets
          .filter(
            ({ kind, name }) => kind === "header" || name === "table_entry.c",
          )
          .map(({ name, contents }) =>
            writeFile(join(directory, name), contents),
          ),
      );
      const plan = nativeToolchain.createBuildPlan({
        target: nativeTarget!,
        buildConfiguration: nativeBuildConfiguration,
        workingDirectory: directory,
        generatedSourcePath: sourcePath,
        runtimeDirectory: directory,
        runtimeSourcePaths: [sourcePath],
      });
      const request = plan.requests[0]!;
      assert.ok(request.args.some((arg) => arg.endsWith("table_entry.c")));
      const failed = await host.run(request);
      assert.notEqual(failed.exitStatus, 0);
      for (const message of [
        "key: record size",
        "key: record alignment",
        "key.code: type or width",
        "key.flags: offset",
      ]) {
        assert.ok(failed.stderr.includes(message), failed.stderr);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
