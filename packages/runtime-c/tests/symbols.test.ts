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
import { readFile } from "node:fs/promises";
import test from "node:test";

import { cRuntimeProvider } from "../src/index.ts";

interface ParsedFunction {
  readonly isDefinition: boolean;
  readonly isStatic: boolean;
  readonly name: string;
}

/**
 * Parse top-level C function declarations and definitions. The runtime
 * style keeps every top-level declarator at column zero, so a
 * column-zero identifier directly followed by an argument list is a
 * function, and brace or semicolon matching distinguishes a definition
 * from a declaration.
 */
function parseFunctions(source: string): readonly ParsedFunction[] {
  const results: ParsedFunction[] = [];
  const pattern =
    /^(?:static\s+)?[A-Za-z_][A-Za-z0-9_ *]*?[ *]([A-Za-z_][A-Za-z0-9_]*)\(/gmu;
  for (const match of source.matchAll(pattern)) {
    let index = match.index + match[0].length - 1;
    let depth = 0;
    while (index < source.length) {
      const character = source[index];
      if (character === "(") depth += 1;
      if (character === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
      index += 1;
    }
    index += 1;
    while (index < source.length && /\s/u.test(source[index] ?? "")) {
      index += 1;
    }
    const next = source[index];
    if (next !== ";" && next !== "{") continue;
    results.push({
      isDefinition: next === "{",
      isStatic: match[0].startsWith("static"),
      name: match[1] ?? "",
    });
  }
  return results;
}

function quotedIncludes(source: string): readonly string[] {
  return [...source.matchAll(/^#include "([^"]+)"/gmu)].map(
    (match) => match[1] ?? "",
  );
}

const input = cRuntimeProvider.getRuntimeInput();
const assets = await Promise.all(
  input.assets.map(async (asset) => ({
    kind: asset.kind,
    name: asset.name,
    source: await readFile(asset.url, "utf8"),
  })),
);
const publicHeader = assets.find((asset) => asset.name === "oseo_runtime.h");
const internalHeader = assets.find(
  (asset) => asset.name === "runtime_internal.h",
);
const privateStringHeader = assets.find(
  (asset) => asset.name === "runtime_private_string.h",
);
const privateRealmHeader = assets.find(
  (asset) => asset.name === "runtime_private_realm.h",
);
const privateLeaseHeader = assets.find(
  (asset) => asset.name === "runtime_private_lease.h",
);
const privateBigIntHeader = assets.find(
  (asset) => asset.name === "runtime_private_bigint.h",
);
const privateRecordHeader = assets.find(
  (asset) => asset.name === "runtime_private_record.h",
);
const privateTableHeader = assets.find(
  (asset) => asset.name === "runtime_private_table.h",
);
const unicodeViewsHeader = assets.find(
  (asset) => asset.name === "runtime_unicode_table_views.h",
);
const privateArenaHeader = assets.find(
  (asset) => asset.name === "runtime_private_arena.h",
);
const completionHeader = assets.find(
  (asset) => asset.name === "runtime_ffi_completion.h",
);
const privateOperationHeader = assets.find(
  (asset) => asset.name === "runtime_private_operation.h",
);
const sources = assets.filter((asset) => asset.kind === "source");

test("keeps the reviewed ordered runtime asset list", () => {
  assert.deepEqual(
    assets.map((asset) => [asset.kind, asset.name]),
    [
      ["header", "oseo_runtime.h"],
      ["header", "runtime_internal.h"],
      ["header", "runtime_private_string.h"],
      ["header", "runtime_uri_scan.generated.h"],
      ["header", "runtime_unicode_tables.h"],
      ["header", "runtime_private_realm.h"],
      ["header", "runtime_private_lease.h"],
      ["source", "runtime_core.c"],
      ["source", "runtime_memory.c"],
      ["source", "runtime_process.c"],
      ["source", "runtime_binding.c"],
      ["source", "runtime_string.c"],
      ["source", "runtime_string_match.c"],
      ["source", "runtime_object.c"],
      ["source", "runtime_property.c"],
      ["source", "runtime_descriptor.c"],
      ["source", "runtime_array.c"],
      ["source", "runtime_object_builtin.c"],
      ["source", "runtime_number.c"],
      ["source", "runtime_boolean.c"],
      ["source", "runtime_array_buffer.c"],
      ["source", "runtime_set.c"],
      ["source", "runtime_typed_array.c"],
      ["source", "runtime_weak_collection.c"],
      ["source", "runtime_disposal.c"],
      ["source", "runtime_arguments.c"],
      ["source", "runtime_enumeration.c"],
      ["source", "runtime_function.c"],
      ["source", "runtime_error.c"],
      ["source", "runtime_symbol.c"],
      ["source", "runtime_iterator.c"],
      ["source", "runtime_generator.c"],
      ["source", "runtime_async_generator.c"],
      ["source", "runtime_bigint.c"],
      ["source", "runtime_primitive.c"],
      ["source", "runtime_promise.c"],
      ["source", "runtime_module.c"],
      ["source", "runtime_event_loop.c"],
      ["source", "runtime_clock.c"],
      ["source", "runtime_clock_posix.c"],
      ["source", "runtime_map.c"],
      ["source", "runtime_bigint_object.c"],
      ["source", "runtime_data_view.c"],
      ["source", "runtime_date.c"],
      ["source", "runtime_regexp.c"],
      ["source", "runtime_regexp_matcher.c"],
      ["source", "runtime_regexp_symbol.c"],
      ["header", "runtime_math_scalar.generated.h"],
      ["source", "runtime_math.c"],
      ["source", "runtime_uri.c"],
      ["source", "runtime_reflect.c"],
      ["source", "runtime_proxy.c"],
      ["source", "runtime_json.c"],
      ["source", "runtime_atomics.c"],
      ["source", "runtime_agent.c"],
      ["source", "runtime_realm.c"],
      ["source", "runtime_ffi_lease.c"],
      ["header", "runtime_private_table.h"],
      ["header", "runtime_unicode_table_views.h"],
      ["source", "runtime_ffi_handle.c"],
      ["header", "runtime_private_bigint.h"],
      ["source", "runtime_ffi_hook.c"],
      ["header", "runtime_private_arena.h"],
      ["source", "runtime_ffi_arena.c"],
      ["header", "runtime_private_record.h"],
      ["source", "runtime_ffi_record.c"],
      ["header", "runtime_ffi_completion.h"],
      ["header", "runtime_private_operation.h"],
      ["source", "runtime_ffi_completion.c"],
    ],
  );
});

test("keeps the internal header out of the generated-code boundary", () => {
  assert.ok(publicHeader != null && internalHeader != null);
  assert.deepEqual(quotedIncludes(publicHeader.source), []);
  assert.deepEqual(quotedIncludes(internalHeader.source), [
    "oseo_runtime.h",
    "runtime_private_string.h",
    "runtime_private_lease.h",
    "runtime_private_record.h",
    "runtime_ffi_completion.h",
  ]);
  /* A bridge includes the completion header alone, so it stands alone. */
  assert.ok(completionHeader && privateOperationHeader);
  assert.deepEqual(quotedIncludes(completionHeader.source), ["oseo_runtime.h"]);
  assert.deepEqual(quotedIncludes(privateOperationHeader.source), [
    "oseo_runtime.h",
  ]);
  assert.ok(privateStringHeader);
  assert.deepEqual(quotedIncludes(privateStringHeader.source), [
    "oseo_runtime.h",
  ]);
  assert.ok(privateRealmHeader);
  assert.ok(privateLeaseHeader);
  assert.deepEqual(quotedIncludes(privateLeaseHeader.source), [
    "oseo_runtime.h",
  ]);
  assert.deepEqual(quotedIncludes(privateRealmHeader.source), [
    "oseo_runtime.h",
  ]);
  assert.ok(privateBigIntHeader);
  assert.deepEqual(quotedIncludes(privateBigIntHeader.source), [
    "oseo_runtime.h",
  ]);
  assert.ok(privateRecordHeader);
  assert.deepEqual(quotedIncludes(privateRecordHeader.source), [
    "oseo_runtime.h",
  ]);
  for (const source of sources) {
    const expected = ["runtime_internal.h"];
    if (source.name === "runtime_bigint.c") {
      expected.push("runtime_private_bigint.h");
    }
    if (source.name === "runtime_ffi_arena.c") {
      expected.push("runtime_private_arena.h");
    }
    if (source.name === "runtime_ffi_completion.c") {
      expected.push("runtime_private_operation.h");
    }
    if (source.name === "runtime_realm.c") {
      expected.push("runtime_private_realm.h");
    }
    if (source.name === "runtime_string.c") {
      expected.push("runtime_unicode_tables.h");
      expected.push("runtime_unicode_table_views.h");
    }
    if (source.name === "runtime_math.c") {
      expected.push("runtime_math_scalar.generated.h");
    }
    if (source.name === "runtime_uri.c") {
      expected.push("runtime_uri_scan.generated.h");
      assert.match(
        source.source,
        /\) \{\n#include "runtime_uri_scan\.generated\.h"\n\}/u,
      );
      assert.doesNotMatch(source.source, /OSEO_PRIVATE_URI_SCAN/u);
    }
    assert.deepEqual(
      quotedIncludes(source.source),
      expected,
      `${source.name} must include only reviewed runtime headers`,
    );
  }
});

test("defines each declared runtime symbol exactly once", () => {
  assert.ok(publicHeader != null && internalHeader != null);
  const publicDeclarations = parseFunctions(publicHeader.source).filter(
    (entry) => !entry.isDefinition && !entry.isStatic,
  );
  assert.ok(publicDeclarations.length > 0);
  const internalDeclarations = parseFunctions(internalHeader.source).filter(
    (entry) => !entry.isDefinition && !entry.isStatic,
  );
  assert.ok(privateStringHeader);
  assert.ok(privateRealmHeader);
  assert.ok(privateLeaseHeader);
  assert.ok(privateTableHeader && unicodeViewsHeader);
  assert.ok(privateBigIntHeader);
  assert.ok(privateArenaHeader);
  assert.ok(privateRecordHeader);
  assert.ok(completionHeader && privateOperationHeader);
  const privateDeclarations = [
    ...parseFunctions(privateStringHeader.source),
    ...parseFunctions(privateRealmHeader.source),
    ...parseFunctions(privateLeaseHeader.source),
    ...parseFunctions(privateTableHeader.source),
    ...parseFunctions(unicodeViewsHeader.source),
    ...parseFunctions(privateBigIntHeader.source),
    ...parseFunctions(privateArenaHeader.source),
    ...parseFunctions(privateRecordHeader.source),
    ...parseFunctions(privateOperationHeader.source),
  ];
  assert.deepEqual(
    privateDeclarations.map((entry) => entry.name),
    [
      "oseo_private_string_code_unit",
      "oseo_private_string_length",
      "oseo_private_string_append_unit",
      "oseo_private_string_finish",
      "oseo_private_string_release",
      "oseo_private_realm_throw_error",
      "oseo_private_realm_throw_range_error",
      "oseo_private_realm_throw_syntax_error",
      "oseo_private_realm_throw_type_error",
      "oseo_private_realm_throw_uri_error",
      "oseo_private_realm_create_promise",
      "oseo_private_realm_resolve_promise",
      "oseo_private_realm_reject_promise",
      "oseo_private_lease_u8",
      "oseo_private_lease_u16",
      "oseo_private_lease_u32",
      "oseo_private_lease_u64",
      "oseo_private_lease_open",
      "oseo_private_lease_read",
      "oseo_private_lease_write",
      "oseo_private_lease_close",
      "oseo_private_lease_release",
      "oseo_private_table_key",
      "oseo_private_table_index",
      "oseo_private_table_count",
      "oseo_private_table_invalid",
      "oseo_private_table_bigint",
      "oseo_private_unicode_uppercase_find",
      "oseo_private_bigint_open",
      "oseo_private_bigint_limb_count",
      "oseo_private_bigint_limb_at",
      "oseo_private_bigint_is_negative",
      "oseo_private_bigint_publish",
      "oseo_private_bigint_release",
      "oseo_private_arena_array",
      "oseo_private_arena_reserve",
      "oseo_private_arena_write",
      "oseo_private_arena_read",
      "oseo_private_arena_publish",
      "oseo_private_arena_take",
      "oseo_private_arena_release",
      "oseo_private_record_adopt",
      "oseo_private_record_length",
      "oseo_private_record_key",
      "oseo_private_record_value",
      "oseo_private_record_has_callable",
      "oseo_private_record_call",
      "oseo_private_record_answer",
      "oseo_private_record_release",
      "oseo_private_operation_offer",
      "oseo_private_operation_withdraw",
      "oseo_private_operation_cancel",
      "oseo_private_operation_release",
    ],
  );
  /*
   * The completion header is what a bridge includes. Its two prefixes
   * separate what only the owning thread may call from what any thread may.
   */
  const completionDeclarations = parseFunctions(completionHeader.source);
  assert.deepEqual(
    completionDeclarations
      .map((entry) => entry.name)
      .filter((name) => !name.startsWith("oseo_internal_ffi_")),
    [
      "oseo_ffi_completion_post",
      "oseo_ffi_completion_queue_release",
      "oseo_ffi_completion_live_queues",
    ],
  );
  const definitionCounts = new Map<string, number>();
  for (const source of sources) {
    for (const entry of parseFunctions(source.source)) {
      if (!entry.isDefinition || entry.isStatic) continue;
      definitionCounts.set(
        entry.name,
        (definitionCounts.get(entry.name) ?? 0) + 1,
      );
    }
  }
  for (const declaration of publicDeclarations) {
    assert.equal(
      definitionCounts.get(declaration.name),
      1,
      `public ${declaration.name} needs exactly one definition`,
    );
  }
  for (const declaration of internalDeclarations) {
    assert.match(
      declaration.name,
      /^oseo_internal_/u,
      "internal helpers use the oseo_internal_ prefix",
    );
    assert.equal(
      definitionCounts.get(declaration.name),
      1,
      `internal ${declaration.name} needs exactly one definition`,
    );
  }
  for (const declaration of privateDeclarations) {
    assert.equal(
      definitionCounts.get(declaration.name),
      1,
      `private ${declaration.name} needs exactly one definition`,
    );
  }
  for (const declaration of completionDeclarations) {
    assert.equal(
      definitionCounts.get(declaration.name),
      1,
      `completion ${declaration.name} needs exactly one definition`,
    );
  }
  const declared = new Set(
    [
      ...publicDeclarations,
      ...internalDeclarations,
      ...privateDeclarations,
      ...completionDeclarations,
    ].map((entry) => entry.name),
  );
  for (const [name, count] of definitionCounts) {
    assert.equal(count, 1, `${name} must be defined exactly once`);
    assert.ok(
      declared.has(name),
      `${name} must be declared in a runtime header`,
    );
  }
});
