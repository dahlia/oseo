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
import test from "node:test";

import type { MirProgram } from "@oseo/compiler";

import { cBackend, emitPrivateRuntimeEntry } from "../src/index.ts";

test("includes the private string header for a direct code-unit read", () => {
  const range = { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } };
  const emit = (intrinsic: boolean) => {
    const fn = {
      kind: "mir-function",
      id: 0,
      name: "read",
      strict: true,
      range,
      parameterCount: 0,
      functionLength: 0,
      parameters: [],
      rootSlotCount: 4,
      blocks: [
        {
          id: 0,
          operations: [
            {
              kind: "constant",
              id: 0,
              arguments: [],
              detail: "string",
              range,
              constant: { kind: "string", value: "a" },
            },
            {
              kind: "constant",
              id: 1,
              arguments: [],
              detail: "number",
              range,
              constant: { kind: "number", value: 0 },
            },
            ...(intrinsic
              ? ([
                  {
                    kind: "call",
                    id: 2,
                    arguments: [0, 1],
                    detail: "codeUnitAt",
                    range,
                    target: { kind: "private-intrinsic", name: "codeUnitAt" },
                  },
                  {
                    kind: "check-status",
                    id: 3,
                    arguments: [2],
                    detail: "",
                    range,
                  },
                ] as const)
              : []),
          ],
          terminator: { kind: "return", value: intrinsic ? 2 : 1 },
        },
      ],
    } as const;
    return emitPrivateRuntimeEntry(
      {
        kind: "mir-program",
        functions: [fn],
        globalBindings: [],
        globalObjectBindings: [],
        script: fn,
        sourceId: "read.ts",
        specialization: "disabled",
        observeSpecialization: false,
      },
      { symbol: "oseo_private_entry_read", provenance: "test" },
    );
  };
  const source = emit(true);
  assert.match(source, /^#include "runtime_private_string\.h"$/mu);
  assert.doesNotMatch(source, /OseoPrivateStringBuilder/u);
  assert.equal(source.match(/oseo_private_string_code_unit\(/gu)?.length, 1);
  const call = source.indexOf("result = oseo_private_string_code_unit(");
  assert.match(
    source.slice(call).split("\n")[2] ?? "",
    /result\.status != OSEO_STATUS_NORMAL/u,
  );
  assert.doesNotMatch(emit(false), /runtime_private_string\.h/u);
});

test("emits deterministic generic C without executing a toolchain", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "dependency.js",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              constant: { kind: "number", value: 42 },
              detail: "42",
              id: 0,
              kind: "constant",
              range,
            },
            {
              arguments: [0],
              detail: "console_log",
              id: 1,
              kind: "call",
              range,
              target: { kind: "console-log" },
            },
            {
              arguments: [1],
              detail: "normal -> continue, abrupt -> return",
              id: 2,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 1 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 3,
    },
    sourceId: "fixture.ts",
    specialization: "disabled",
  });
  assert.ok(emitted.source.includes("oseo_context_init"));
  assert.ok(emitted.source.includes("oseo_context_set_function_dispatcher"));
  assert.ok(emitted.source.includes("oseo_console_log"));
  assert.ok(emitted.source.includes("oseo_frame_enter"));
  assert.ok(emitted.source.includes("oseo_roots_allocate"));
  assert.ok(emitted.source.includes("oseo_number(42.0)"));
  assert.match(
    emitted.source,
    /oseo_context_source_location\(context, "dependency\.js", 13u,/u,
  );
  assert.doesNotMatch(emitted.source, /OseoValue roots\[/u);
  assert.equal(emitted.sourceName, "generated.c");
});

/**
 * A one-binding script that writes `answer` and, when `observesThis`
 * holds, also resolves the realm's global this value. The two programs
 * differ only in that operation, which is the single input the global
 * object's installation decision reads.
 */
function globalObjectProgram(observesThis: boolean): MirProgram {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "global-object.js",
    start: { column: 1, line: 1 },
  };
  return {
    functions: [],
    globalBindings: [{ id: 0, name: "answer" }],
    globalLexicalNames: [],
    globalObjectBindings: [
      { declaration: "var", id: 0, name: "answer", range },
    ],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              constant: { kind: "number", value: 1 },
              detail: "1",
              id: 0,
              kind: "constant",
              range,
            },
            {
              arguments: [0],
              bindingId: 0,
              detail: "answer",
              id: 1,
              kind: "write",
              mutable: true,
              range,
            },
            ...(observesThis
              ? ([
                  {
                    arguments: [],
                    detail: "global this",
                    id: 2,
                    kind: "global-this",
                    range,
                  },
                ] as const)
              : []),
          ],
          terminator: { kind: "return", value: 1 },
        },
      ],
      id: -1,
      kind: "mir-function",
      localBindingIds: [0],
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 4,
    },
    sourceId: "global-object.js",
    specialization: "disabled",
  };
}

test("installs global object properties before the script body", () => {
  const emitted = cBackend.emit(globalObjectProgram(true));
  // The property list is installed in the prologue, after every binding
  // cell exists and before the first body operation.
  const created = emitted.source.indexOf("oseo_global_object_create");
  const cellCreated = emitted.source.indexOf("oseo_cell_create");
  const written = emitted.source.indexOf("oseo_global_binding_set");
  assert.ok(cellCreated >= 0 && cellCreated < created);
  assert.ok(created >= 0 && created < written);
  // A global-object binding assignment carries the writing code's
  // strictness, because the property it writes can be non-writable.
  assert.match(
    emitted.source,
    /oseo_global_binding_set\(context, result\.value, roots\[\d+\], false\)/u,
  );
  assert.doesNotMatch(emitted.source, /oseo_cell_set\(context/u);
});

test("installs global declarations even without a this observation", () => {
  // GlobalDeclarationInstantiation runs whether or not the statement
  // list later reads the global object. The declaration must therefore
  // retain the object-environment assignment path in both programs.
  const emitted = cBackend.emit(globalObjectProgram(false));
  assert.match(emitted.source, /oseo_global_object_create/u);
  assert.match(emitted.source, /oseo_global_binding_set/u);
  assert.doesNotMatch(emitted.source, /oseo_cell_set\(context/u);
});

test("script binding accesses charge temporaries apart from heap roots", () => {
  for (const kind of [
    "initialize",
    "read",
    "write",
    "binding-reset",
  ] as const) {
    const program = globalObjectProgram(false);
    const block = program.script.blocks[0];
    assert.ok(block != null);
    const operation = block.operations[1];
    const constant = block.operations[0];
    assert.ok(operation != null);
    assert.ok(constant != null);
    const emitted = cBackend.emit({
      ...program,
      script: {
        ...program.script,
        blocks: [
          {
            ...block,
            operations: [constant, { ...operation, kind }],
          },
        ],
      },
    });
    assert.match(
      emitted.source,
      /oseo_roots_allocate\(context, &frame, 32u\)/u,
    );
    assert.match(emitted.source, /oseo_frame_enter\(\s*&context, 34u\)/u);
  }
});

test("checks global lexical names before creating object bindings", () => {
  const program = globalObjectProgram(false);
  const emitted = cBackend.emit({
    ...program,
    globalLexicalNames: [{ name: "undefined", range: program.script.range }],
  });
  assert.match(emitted.source, /global_lexical_units_0/u);
  assert.match(
    emitted.source,
    /oseo_global_object_create\(context, .*1u, global_lexical_names,/su,
  );
  assert.match(emitted.source, /global_object_functions/u);
  assert.match(emitted.source, /global_lexical_lines\[\] = \{1\};/u);
  assert.match(emitted.source, /global_lexical_columns\[\] = \{1\};/u);
});

test("replaces an existing value for a global function declaration", () => {
  const program = globalObjectProgram(false);
  const emitted = cBackend.emit({
    ...program,
    globalObjectBindings: [
      {
        declaration: "function",
        id: 0,
        name: "Symbol",
        range: program.script.range,
      },
    ],
    script: {
      ...program.script,
      blocks: program.script.blocks.map((block) =>
        Object.assign({}, block, {
          operations: block.operations.map((operation) =>
            operation.kind === "write"
              ? Object.assign({}, operation, { kind: "initialize" as const })
              : operation,
          ),
        }),
      ),
    },
  });
  assert.match(emitted.source, /oseo_global_function_initialize/u);
  assert.doesNotMatch(emitted.source, /oseo_global_binding_initialize/u);
});

test("rejects invalid exported MIR BigInt digits", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "invalid-bigint.ts",
    start: { column: 1, line: 1 },
  };
  assert.throws(
    () =>
      cBackend.emit({
        functions: [],
        globalBindings: [],
        globalObjectBindings: [],
        kind: "mir-program",
        observeSpecialization: false,
        script: {
          blocks: [
            {
              id: 0,
              operations: [
                {
                  arguments: [],
                  constant: {
                    digits: '1"; abort(); /*',
                    kind: "bigint",
                    radix: 16,
                  },
                  detail: "invalid BigInt constant",
                  id: 0,
                  kind: "constant",
                  range,
                },
              ],
              terminator: { kind: "return", value: 0 },
            },
          ],
          functionLength: 0,
          id: -1,
          kind: "mir-function",
          name: "<script>",
          parameterCount: 0,
          parameters: [],
          range,
          rootSlotCount: 1,
        },
        sourceId: "invalid-bigint.ts",
        specialization: "disabled",
      }),
    /invalid BigInt digits/u,
  );
});

test("emits error intrinsic loads and thrown-value rendering", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "errors.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "intrinsic TypeError",
              errorName: "TypeError",
              id: 0,
              kind: "error-intrinsic",
              range,
            },
            {
              arguments: [0],
              detail: "normal -> continue, abrupt -> return",
              id: 1,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 0 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 2,
    },
    sourceId: "errors.ts",
    specialization: "disabled",
  });
  assert.ok(
    emitted.source.includes("oseo_error_intrinsic(context, OSEO_ERROR_TYPE)"),
  );
  assert.ok(
    emitted.source.includes(
      "oseo_context_print_thrown(&context, result.value)",
    ),
  );
  assert.ok(!emitted.source.includes("oseo_context_print_error(&context)"));
});

test("emits rooted iterator protocol operations", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "iterator.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              constant: { kind: "undefined" },
              detail: "iterable",
              id: 0,
              kind: "constant",
              range,
            },
            {
              arguments: [0],
              detail: "get iterator",
              id: 1,
              iteratorNextMethodResult: 2,
              kind: "iterator-get",
              range,
            },
            {
              arguments: [1],
              checkedResult: 1,
              detail: "check get iterator",
              id: 3,
              kind: "check-status",
              range,
            },
            {
              arguments: [1, 2],
              detail: "step iterator",
              id: 4,
              iteratorValueResult: 5,
              kind: "iterator-next",
              range,
            },
            {
              arguments: [4],
              checkedResult: 4,
              detail: "check iterator step",
              id: 6,
              kind: "check-status",
              range,
            },
            {
              arguments: [1],
              completionSlot: 0,
              detail: "close iterator",
              id: 7,
              kind: "iterator-close",
              range,
            },
            {
              arguments: [7],
              checkedResult: 7,
              detail: "check iterator close",
              id: 8,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 5 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 9,
    },
    sourceId: "iterator.ts",
    specialization: "disabled",
  });
  assert.ok(
    emitted.source.includes("oseo_iterator_get(context, roots[0], &roots[2])"),
  );
  assert.ok(
    emitted.source.includes(
      "oseo_iterator_next(context, roots[1], roots[2], &roots[4],",
    ),
  );
  assert.ok(emitted.source.includes("bool fast_3 = !iterator_done_3;"));
  assert.ok(
    emitted.source.includes(
      "oseo_iterator_close(context, roots[1], completion[0u].kind == 2)",
    ),
  );
});

test("emits the asynchronous iterator protocol entry points", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "async-iterator.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              constant: { kind: "undefined" },
              detail: "iterable",
              id: 0,
              kind: "constant",
              range,
            },
            {
              arguments: [0],
              detail: "GetIterator async",
              id: 1,
              iteratorAsync: true,
              iteratorNextMethodResult: 2,
              kind: "iterator-get",
              range,
            },
            {
              arguments: [1, 2],
              detail: "Await, IteratorStep, and IteratorValue",
              id: 3,
              iteratorAsync: true,
              iteratorValueResult: 4,
              kind: "iterator-next",
              range,
            },
            {
              arguments: [1],
              completionSlot: 0,
              detail: "AsyncIteratorClose",
              id: 5,
              iteratorAsync: true,
              kind: "iterator-close",
              range,
            },
            {
              arguments: [5],
              checkedResult: 5,
              detail: "check async iterator close",
              id: 6,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 4 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 7,
    },
    sourceId: "async-iterator.ts",
    specialization: "disabled",
  });
  assert.ok(
    emitted.source.includes(
      "oseo_async_iterator_get(context, roots[0], &roots[2])",
    ),
  );
  assert.ok(
    emitted.source.includes(
      "oseo_async_iterator_next(context, roots[1], roots[2], &roots[4],",
    ),
  );
  assert.ok(
    emitted.source.includes(
      "oseo_async_iterator_close(context, roots[1], completion[0u].kind == 2)",
    ),
  );
  // The asynchronous protocol reuses the synchronous done-flag shape, so
  // the loop branch it feeds is unchanged.
  assert.ok(emitted.source.includes("bool fast_3 = !iterator_done_3;"));
  assert.ok(!emitted.source.includes("oseo_iterator_get("));
});

test("emits framed asynchronous iterator step entry points", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "async-iterator-frame.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [0, 1],
              detail: "start for-await step",
              id: 2,
              iteratorStepKind: "next",
              iteratorValueOnlyResult: 3,
              kind: "iterator-await-start",
              range,
            },
            {
              arguments: [4, 3, 0],
              detail: "inspect for-await step",
              id: 5,
              iteratorStepKind: "next",
              iteratorValueResult: 6,
              kind: "iterator-await-result",
              range,
            },
            {
              arguments: [0, 1, 6],
              detail: "start delegation step",
              id: 7,
              iteratorStepKind: "delegate-next",
              iteratorValueOnlyResult: 8,
              kind: "iterator-await-start",
              range,
            },
          ],
          terminator: { kind: "return", value: 6 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 9,
    },
    sourceId: "async-iterator-frame.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /oseo_async_iterator_next_start\(/u);
  assert.match(emitted.source, /oseo_async_iterator_result\(/u);
  assert.match(emitted.source, /oseo_async_iterator_delegate_next_start\(/u);
  assert.match(emitted.source, /roots\[3\] = oseo_boolean\(false\)/u);
  assert.match(emitted.source, /bool fast_5 = !iterator_done_5/u);
});

test("emits framed asynchronous iterator close entry points", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "async-iterator-close-frame.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              constant: { kind: "undefined" },
              detail: "iterator",
              id: 0,
              kind: "constant",
              range,
            },
            {
              arguments: [0],
              completionSlot: 0,
              detail: "start AsyncIteratorClose",
              id: 1,
              iteratorCloseResultMode: 4,
              iteratorValueOnlyResult: 3,
              iteratorValueResult: 2,
              kind: "iterator-close-start",
              range,
            },
            {
              arguments: [5, 3, 4],
              detail: "complete AsyncIteratorClose",
              id: 6,
              kind: "iterator-close-result",
              range,
            },
          ],
          terminator: { kind: "return", value: 6 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 7,
    },
    sourceId: "async-iterator-close-frame.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /oseo_async_iterator_close_start\(/u);
  assert.match(emitted.source, /oseo_async_iterator_close_result\(/u);
  assert.match(emitted.source, /bool fast_1 = iterator_close_await_1/u);
});

test("emits delegating iterator steps and a pass-through suspension", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "delegation.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [
      {
        blocks: [
          {
            id: 0,
            operations: [
              {
                arguments: [],
                constant: { kind: "undefined" },
                detail: "sent",
                id: 0,
                kind: "constant",
                range,
              },
              {
                arguments: [1, 2, 0],
                detail: "delegate next",
                id: 3,
                iteratorValueResult: 4,
                kind: "iterator-delegate-next",
                range,
              },
              {
                arguments: [1, 0],
                detail: "delegate return",
                id: 5,
                iteratorValueResult: 6,
                kind: "iterator-delegate-return",
                range,
              },
            ],
            terminator: {
              kind: "generator-yield",
              resume: 1,
              resultObject: true,
              returnResume: 2,
              sent: 7,
              value: 4,
            },
          },
          { id: 1, operations: [], terminator: { kind: "return", value: 7 } },
          { id: 2, operations: [], terminator: { kind: "return", value: 6 } },
        ],
        functionLength: 0,
        generator: true,
        id: 0,
        kind: "mir-function",
        localBindingIds: [],
        name: "delegating",
        parameterCount: 0,
        parameters: [],
        range,
        rootSlotCount: 8,
      },
    ],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "delegating",
              functionId: 0,
              functionKind: "generator",
              functionLength: 0,
              functionName: "delegating",
              id: 0,
              kind: "function-create",
              range,
            },
            {
              arguments: [],
              detail: "call delegating",
              id: 1,
              kind: "call",
              range,
              target: { functionId: 0, kind: "function" },
            },
          ],
          terminator: { kind: "return", value: 1 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      localBindingIds: [],
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 2,
    },
    sourceId: "delegation.ts",
    specialization: "disabled",
  });
  // The sent value is the delegating step's third operand, and both steps
  // report their result through the shared value slot.
  assert.ok(
    emitted.source.includes(
      "oseo_iterator_delegate_next(context, roots[1], roots[2], " +
        "roots[0], &roots[4], &iterator_done_3);",
    ),
  );
  assert.ok(emitted.source.includes("bool fast_3 = !iterator_done_3;"));
  assert.ok(
    emitted.source.includes(
      "oseo_iterator_delegate_return(context, roots[1], roots[0], " +
        "&roots[6], &iterator_done_5);",
    ),
  );
  // A delegating suspension yields the inner iterator's own result object,
  // so the resumption reports it instead of creating a fresh one.
  assert.ok(
    emitted.source.includes(
      "oseo_generator_suspend(context, generator, 1u, true, " +
        "OSEO_GENERATOR_SUSPEND_YIELD);",
    ),
  );
});

test("emits dynamic array accumulation operations", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "array-spread.ts",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              arrayLength: 0,
              detail: "array length 0",
              id: 0,
              kind: "array-create",
              range,
            },
            {
              arguments: [],
              constant: { kind: "number", value: 7 },
              detail: "7",
              id: 1,
              kind: "constant",
              range,
            },
            {
              arguments: [0, 1],
              detail: "append array value",
              id: 2,
              kind: "array-append",
              range,
            },
            {
              arguments: [2],
              detail: "check array append",
              id: 3,
              kind: "check-status",
              range,
            },
            {
              arguments: [0],
              detail: "append array hole",
              id: 4,
              kind: "array-append-hole",
              range,
            },
            {
              arguments: [4],
              detail: "check array hole",
              id: 5,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 0 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 6,
    },
    sourceId: "array-spread.ts",
    specialization: "disabled",
  });
  assert.ok(
    emitted.source.includes("oseo_array_append(context, roots[0], roots[1])"),
  );
  assert.ok(
    emitted.source.includes("oseo_array_append_hole(context, roots[0])"),
  );
});

test("emits GC-rooted dynamic argument lists", () => {
  const range = {
    end: { column: 1, line: 1 },
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "create argument list",
              id: 0,
              kind: "argument-list-create",
              range,
            },
            {
              arguments: [],
              constant: { kind: "number", value: 7 },
              detail: "7",
              id: 1,
              kind: "constant",
              range,
            },
            {
              arguments: [0, 1],
              detail: "append call argument",
              id: 2,
              kind: "argument-list-append",
              range,
            },
            {
              arguments: [2],
              detail: "normal -> continue, abrupt -> return",
              id: 3,
              kind: "check-status",
              range,
            },
            {
              argumentListId: 0,
              arguments: [],
              detail: "console_log",
              id: 4,
              kind: "call",
              range,
              target: { kind: "console-log" },
            },
            {
              arguments: [4],
              detail: "normal -> continue, abrupt -> return",
              id: 5,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 4 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 6,
    },
    sourceId: "argument-list.ts",
    specialization: "disabled",
  });
  assert.ok(emitted.source.includes("oseo_argument_list_create(context)"));
  assert.ok(
    emitted.source.includes(
      "oseo_argument_list_append(context, roots[0], roots[1])",
    ),
  );
  assert.ok(
    emitted.source.includes(
      "oseo_argument_list_view(context, roots[0], &argument_count_3,",
    ),
  );
  assert.ok(
    emitted.source.includes(
      "oseo_console_log(context, argument_count_3, argument_values_3)",
    ),
  );
});

test("scans large MIR argument lists without spreading them", () => {
  const range = {
    end: { column: 1, line: 1 },
    start: { column: 1, line: 1 },
  };
  const argumentsValue = Array.from({ length: 150_000 }, (_, index) => index);
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: argumentsValue,
              detail: "console_log",
              id: argumentsValue.length,
              kind: "call",
              range,
              target: { kind: "console-log" },
            },
          ],
          terminator: { kind: "return", value: argumentsValue.length },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: argumentsValue.length + 1,
    },
    sourceId: "large-arguments.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /roots\[149999\]/u);
  assert.doesNotMatch(emitted.source, /OseoValue call_arguments/u);
});

test("scans large MIR binding sets without spreading them", () => {
  const range = {
    end: { column: 1, line: 1 },
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: Array.from({ length: 200_000 }, (_, id) => ({
      id,
      name: `binding${id}`,
    })),
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [],
          terminator: { kind: "return", value: 0 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 1,
    },
    sourceId: "large-bindings.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /oseo_environment_create\(context, 200000u\)/u);
});

test("keeps string constant units out of generated stack frames", () => {
  const range = {
    end: { column: 1, line: 1 },
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              constant: { kind: "string", value: "stack safe" },
              detail: '"stack safe"',
              id: 0,
              kind: "constant",
              range,
            },
            {
              arguments: [0],
              detail: "normal -> continue, abrupt -> return",
              id: 1,
              kind: "check-status",
              range,
            },
          ],
          terminator: { kind: "return", value: 0 },
        },
      ],
      id: -1,
      kind: "mir-function",
      name: "<script>",
      functionLength: 0,
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 2,
    },
    sourceId: "string.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /static const uint16_t string_units_0\[\]/u);
  assert.doesNotMatch(emitted.source, /\(const uint16_t\[\]\)/u);
});

test("emits a generator entry and a separately resumable body", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "generator.js",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [
      {
        blocks: [
          {
            id: 0,
            operations: [
              {
                arguments: [],
                constant: { kind: "number", value: 1 },
                detail: "1",
                id: 0,
                kind: "constant",
                range,
              },
            ],
            terminator: {
              kind: "generator-yield",
              resume: 1,
              returnResume: 2,
              sent: 1,
              value: 0,
            },
          },
          {
            id: 1,
            operations: [],
            terminator: { kind: "return", value: 1 },
          },
          {
            id: 2,
            operations: [],
            terminator: { kind: "return", value: 1 },
          },
        ],
        functionLength: 0,
        generator: true,
        id: 0,
        kind: "mir-function",
        localBindingIds: [],
        name: "counter",
        parameterCount: 0,
        parameters: [],
        range,
        rootSlotCount: 2,
      },
    ],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "counter",
              functionId: 0,
              functionKind: "generator",
              functionLength: 0,
              functionName: "counter",
              id: 0,
              kind: "function-create",
              range,
            },
            {
              arguments: [],
              detail: "call counter",
              id: 1,
              kind: "call",
              range,
              target: { functionId: 0, kind: "function" },
            },
          ],
          terminator: { kind: "return", value: 1 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      localBindingIds: [],
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 2,
    },
    sourceId: "generator.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /OSEO_FUNCTION_GENERATOR/u);
  // The call entry allocates only the frame that roots the new
  // generator; the body's roots belong to the generator record.
  assert.match(
    emitted.source,
    /oseo_generator_create\(context, callee, receiver, \d+u, 0u\);/u,
  );
  assert.match(emitted.source, /roots = oseo_generator_slots\(frame\.slots/u);
  assert.match(
    emitted.source,
    /static OseoResult oseo_generator_body_0\(\n {4}OseoContext \*context/u,
  );
  assert.match(
    emitted.source,
    new RegExp(
      "switch \\(oseo_generator_resume_point\\(generator\\)\\) \\{\\n" +
        " {4}case 0u: goto bb0;\\n {4}case 1u: goto bb1;",
      "u",
    ),
  );
  assert.match(
    emitted.source,
    new RegExp(
      "oseo_generator_suspend\\(context, generator, 1u, false, " +
        "OSEO_GENERATOR_SUSPEND_YIELD\\);",
      "u",
    ),
  );
  assert.match(
    emitted.source,
    /roots\[1\] = oseo_generator_sent\(generator\);/u,
  );
  // A return resumption leaves the body from the suspension point rather
  // than continuing at the resume block.
  assert.match(
    emitted.source,
    new RegExp(
      "if \\(oseo_generator_resume_kind\\(generator\\) == " +
        "OSEO_GENERATOR_RESUME_RETURN\\) goto bb2;",
      "u",
    ),
  );
  assert.match(emitted.source, /oseo_context_set_generator_dispatcher/u);
  assert.match(
    emitted.source,
    /result = oseo_generator_body_0\(context, generator\);/u,
  );
  // The dispatcher releases the charge after every body exit. The body
  // retains heap roots in its generator rather than a native root frame.
  const bodyStart = emitted.source.indexOf(
    "static OseoResult oseo_generator_body_0(\n",
  );
  const body = emitted.source.slice(
    bodyStart,
    emitted.source.indexOf("\nstatic OseoResult ", bodyStart + 1),
  );
  assert.doesNotMatch(body, /oseo_roots_release/u);
});

test("emits an awaited suspension and a throw resumption branch", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "async-generator.js",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [
      {
        asyncGenerator: true,
        blocks: [
          {
            id: 0,
            operations: [
              {
                arguments: [],
                constant: { kind: "number", value: 1 },
                detail: "1",
                id: 0,
                kind: "constant",
                range,
              },
            ],
            terminator: {
              awaited: true,
              kind: "generator-yield",
              resume: 1,
              sent: 1,
              throwResume: 2,
              value: 0,
            },
          },
          {
            id: 1,
            operations: [],
            terminator: { kind: "return", value: 1 },
          },
          {
            id: 2,
            operations: [],
            terminator: { completionSlot: 0, kind: "resume-completion" },
          },
        ],
        functionLength: 0,
        generator: true,
        id: 0,
        kind: "mir-function",
        localBindingIds: [],
        name: "awaiting",
        parameterCount: 0,
        parameters: [],
        range,
        rootSlotCount: 2,
      },
    ],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "awaiting",
              functionId: 0,
              functionKind: "async-generator",
              functionLength: 0,
              functionName: "awaiting",
              id: 0,
              kind: "function-create",
              range,
            },
            {
              arguments: [],
              detail: "call awaiting",
              id: 1,
              kind: "call",
              range,
              target: { functionId: 0, kind: "function" },
            },
          ],
          terminator: { kind: "return", value: 1 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      localBindingIds: [],
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 2,
    },
    sourceId: "async-generator.ts",
    specialization: "disabled",
  });
  assert.match(emitted.source, /OSEO_FUNCTION_ASYNC_GENERATOR/u);
  // An awaited suspension names its own reason, so the driver settles the
  // value instead of reporting it as an iteration step.
  assert.match(
    emitted.source,
    new RegExp(
      "oseo_generator_suspend\\(context, generator, 1u, false, " +
        "OSEO_GENERATOR_SUSPEND_AWAIT\\);",
      "u",
    ),
  );
  assert.match(
    emitted.source,
    new RegExp(
      "if \\(oseo_generator_resume_kind\\(generator\\) == " +
        "OSEO_GENERATOR_RESUME_THROW\\) goto bb2;",
      "u",
    ),
  );
  // No return completion reaches an awaited suspension, so no branch
  // delivers one.
  assert.doesNotMatch(emitted.source, /OSEO_GENERATOR_RESUME_RETURN/u);
});

test("keeps a generator body's iterator done state in its root slots", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "iterator-generator.js",
    start: { column: 1, line: 1 },
  };
  const emitted = cBackend.emit({
    functions: [
      {
        blocks: [
          {
            id: 0,
            operations: [
              {
                arguments: [],
                constant: { kind: "undefined" },
                detail: "iterable",
                id: 0,
                kind: "constant",
                range,
              },
              {
                arguments: [0],
                detail: "get iterator",
                id: 1,
                iteratorDoneState: 3,
                iteratorNextMethodResult: 2,
                kind: "iterator-get",
                range,
              },
            ],
            // The suspension falls between the iterator's creation and its
            // first step, so a fresh body invocation resumes mid-iteration.
            terminator: {
              kind: "generator-yield",
              resume: 1,
              returnResume: 2,
              sent: 4,
              value: 0,
            },
          },
          {
            id: 1,
            operations: [
              {
                arguments: [1, 2],
                detail: "step iterator",
                id: 5,
                iteratorDoneState: 3,
                iteratorValueResult: 6,
                kind: "iterator-next",
                range,
              },
            ],
            terminator: { kind: "jump", target: 3 },
          },
          {
            id: 2,
            operations: [],
            terminator: { kind: "return", value: 4 },
          },
          {
            id: 3,
            operations: [
              {
                arguments: [1],
                completionSlot: 0,
                detail: "close iterator",
                id: 7,
                iteratorDoneState: 3,
                kind: "iterator-close",
                range,
              },
            ],
            terminator: { kind: "return", value: 6 },
          },
        ],
        functionLength: 0,
        generator: true,
        id: 0,
        kind: "mir-function",
        localBindingIds: [],
        name: "steps",
        parameterCount: 0,
        parameters: [],
        range,
        rootSlotCount: 8,
      },
    ],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "steps",
              functionId: 0,
              functionKind: "generator",
              functionLength: 0,
              functionName: "steps",
              id: 0,
              kind: "function-create",
              range,
            },
          ],
          terminator: { kind: "return", value: 0 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      localBindingIds: [],
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 1,
    },
    sourceId: "iterator-generator.ts",
    specialization: "disabled",
  });
  const bodyStart = emitted.source.indexOf(
    "static OseoResult oseo_generator_body_0(\n",
  );
  const body = emitted.source.slice(
    bodyStart,
    emitted.source.indexOf("\nstatic OseoResult ", bodyStart + 1),
  );
  // An automatic local would read indeterminate state on resumption, so
  // the flag belongs to the generator record's slots instead.
  assert.doesNotMatch(body, /bool iterator_done_3\b/u);
  assert.ok(body.includes("roots[3] = oseo_boolean(false);"));
  assert.ok(
    body.includes("bool iterator_step_done_5 = oseo_to_boolean(roots[3]);"),
  );
  assert.ok(
    body.includes(
      "oseo_iterator_next(context, roots[1], roots[2], &roots[6], " +
        "&iterator_step_done_5);",
    ),
  );
  assert.ok(body.includes("roots[3] = oseo_boolean(iterator_step_done_5);"));
  assert.ok(body.includes("if (oseo_to_boolean(roots[3])) {"));
});

test("annotation identities do not allocate native value slots", () => {
  const range = {
    end: { column: 1, line: 1 },
    start: { column: 1, line: 1 },
  };
  const operations = Array.from({ length: 2048 }, (_, index) => [
    {
      arguments: [],
      constant: { kind: "number" as const, value: index },
      detail: "literal element",
      id: index * 46,
      kind: "constant" as const,
      range,
    },
    {
      arguments: [index * 46],
      detail: "live element",
      id: index * 46 + 1,
      kind: "root-store" as const,
      range,
    },
    {
      arguments: [index * 46],
      detail: "allocation point",
      id: index * 46 + 2,
      kind: "safepoint" as const,
      range,
    },
  ]).flat();
  const script = {
    blocks: [
      {
        id: 0,
        operations,
        terminator: { kind: "return" as const, value: 2047 * 46 },
      },
    ],
    id: -1,
    kind: "mir-function" as const,
    name: "<script>",
    functionLength: 0,
    parameterCount: 0,
    parameters: [],
    range,
    rootSlotCount: 2047 * 46 + 5,
  };
  const program: MirProgram = {
    functions: [],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script,
    sourceId: "large-annotated-literal.ts",
    specialization: "disabled",
  };
  const emitted = cBackend.emit(program);
  assert.match(
    emitted.source,
    /oseo_roots_allocate\(context, &frame, 2050u\)/u,
  );
  assert.match(emitted.source, /oseo_frame_enter\(\s*&context, 2050u\)/u);
  assert.match(emitted.source, /roots\[2047\] = oseo_number\(2047/u);
  const reserved = cBackend.emit({
    ...program,
    script: { ...script, rootSlotCount: script.rootSlotCount + 12 },
  });
  assert.match(
    reserved.source,
    /oseo_roots_allocate\(context, &frame, 2062u\)/u,
  );
  const edges = cBackend.emit({
    ...program,
    script: {
      ...script,
      rootSlotCount: 100_001,
      blocks: [
        {
          id: 0,
          operations,
          terminator: {
            kind: "jump",
            target: 1,
            values: [2047 * 46],
          },
        },
        {
          id: 1,
          operations: [],
          parameters: [100_000],
          terminator: { kind: "return", value: 100_000 },
        },
      ],
    },
  });
  assert.match(edges.source, /roots\[2048\] = roots\[2047\]/u);
  const callableProgram: MirProgram = {
    ...program,
    functions: [{ ...script, id: 0, name: "wide" }],
    script: {
      ...script,
      rootSlotCount: 1,
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "call wide",
              id: 0,
              kind: "call",
              range,
              target: { kind: "function", functionId: 0 },
            },
          ],
          terminator: { kind: "return", value: 0 },
        },
      ],
    },
  };
  const callable = cBackend.emit(callableProgram);
  assert.match(
    callable.source,
    /oseo_roots_allocate\(context, &frame, 2051u\)/u,
  );
  assert.match(
    callable.source,
    /oseo_frame_enter\(context, OSEO_CALLABLE_FRAME_COST\(94168u\)\)/u,
  );
  // A non-strict call retains one real this-binding root. Annotation
  // identities still contribute no storage, and strict calls add no root.
  const strictCallable = cBackend.emit({
    ...callableProgram,
    functions: [{ ...script, id: 0, name: "wide", strict: true }],
  });
  assert.match(
    strictCallable.source,
    /oseo_roots_allocate\(context, &frame, 2050u\)/u,
  );
  assert.match(
    strictCallable.source,
    /oseo_frame_enter\(context, OSEO_CALLABLE_FRAME_COST\(94167u\)\)/u,
  );
  assert.equal(script.rootSlotCount, 2047 * 46 + 5);
  assert.equal(script.blocks[0]?.operations.at(-3)?.id, 2047 * 46);
});

test("unenterable frames have a preprocessor rejection stub", () => {
  const program = globalObjectProgram(false);
  const emitted = cBackend.emit({
    ...program,
    script: { ...program.script, rootSlotCount: 100_008 },
  });
  assert.match(emitted.source, /#if 100010u > OSEO_MAX_ACTIVE_FRAME_SLOTS/u);
  assert.match(
    emitted.source,
    /return oseo_frame_enter\(context, OSEO_MAX_ACTIVE_FRAME_SLOTS \+ 1u\);/u,
  );
  // The outer entry keeps the same charge and rejects before any body runs.
  assert.match(emitted.source, /oseo_frame_enter\(\s*&context, 100010u\)/u);
});

test("unenterable generator and async continuations are guarded", () => {
  const program = globalObjectProgram(false);
  const range = program.script.range;
  for (const flags of [
    { generator: true as const },
    { generator: true as const, asyncFunction: true as const },
    { generator: true as const, asyncGenerator: true as const },
  ]) {
    const emitted = cBackend.emit({
      ...program,
      functions: [
        {
          ...program.script,
          ...flags,
          id: 0,
          rootSlotCount: 100_008,
        },
      ],
      script: {
        ...program.script,
        blocks: [
          {
            id: 0,
            operations: [
              {
                arguments: [],
                detail: "call",
                id: 0,
                kind: "call",
                range,
                target: { kind: "function", functionId: 0 },
              },
            ],
            terminator: { kind: "return", value: 0 },
          },
        ],
      },
    });
    const body = emitted.source.slice(
      emitted.source.indexOf("static OseoResult oseo_generator_body_0(\n"),
    );
    assert.match(body, /#if OSEO_CALLABLE_FRAME_COST\(100008u\)/u);
    assert.match(body, /\(void\)generator;/u);
    const dispatcher = emitted.source.slice(
      emitted.source.indexOf("static OseoResult oseo_dispatch_generator("),
    );
    assert.match(
      dispatcher,
      /oseo_frame_enter\(context, OSEO_CALLABLE_FRAME_COST\(100008u\)\)/u,
    );
    assert.match(
      dispatcher,
      /result = oseo_generator_body_0\(context, generator\);/u,
    );
    assert.match(
      dispatcher,
      /oseo_frame_leave\(context, OSEO_CALLABLE_FRAME_COST\(100008u\)\)/u,
    );
  }
});

test("leaves a tail call through the frame's abrupt exit", () => {
  const range = {
    end: { column: 1, line: 1 },
    sourceId: "tail-call.ts",
    start: { column: 1, line: 1 },
  };
  const constant = (id: number) =>
    ({
      arguments: [],
      constant: { kind: "undefined" },
      detail: "undefined",
      id,
      kind: "constant",
      range,
    }) as const;
  const tailFunction = {
    blocks: [
      {
        id: 0,
        operations: [
          constant(0),
          constant(1),
          constant(2),
          {
            arguments: [0, 1, 2],
            detail: "dynamic function value",
            id: 3,
            kind: "call",
            range,
            tail: true,
            target: { kind: "dynamic" },
          },
          {
            arguments: [3],
            detail: "normal -> continue, abrupt -> return",
            id: 4,
            kind: "check-status",
            range,
          },
        ],
        terminator: { kind: "return", value: 3 },
      },
    ],
    functionLength: 0,
    id: 0,
    kind: "mir-function",
    localBindingIds: [],
    name: "tail",
    parameterCount: 0,
    parameters: [],
    range,
    rootSlotCount: 5,
  } as const;
  const program: MirProgram = {
    functions: [tailFunction],
    globalBindings: [],
    globalObjectBindings: [],
    kind: "mir-program",
    observeSpecialization: false,
    script: {
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              detail: "call tail",
              id: 0,
              kind: "call",
              range,
              target: { functionId: 0, kind: "function" },
            },
          ],
          terminator: { kind: "return", value: 0 },
        },
      ],
      functionLength: 0,
      id: -1,
      kind: "mir-function",
      localBindingIds: [],
      name: "<script>",
      parameterCount: 0,
      parameters: [],
      range,
      rootSlotCount: 1,
    },
    sourceId: "tail-call.ts",
    specialization: "disabled",
  };
  const emitted = cBackend.emit(program).source;
  // The recorded call returns OSEO_STATUS_TAIL_CALL, which the status
  // check sends to the exit that releases the roots and returns it.
  assert.ok(
    emitted.includes(
      "result = oseo_tail_call(context, roots[0], roots[1], 1u, &roots[",
    ),
  );
  assert.match(
    emitted,
    new RegExp(
      [
        String.raw`\]\);`,
        String.raw`roots\[3\] = result\.value;`,
        String.raw`if \(result\.status != OSEO_STATUS_NORMAL\) goto abrupt;`,
      ].join(String.raw`\n\s*`),
      "u",
    ),
  );
  assert.doesNotMatch(emitted, /oseo_call_function\(context, roots\[0\]/u);
  // The direct call bypasses oseo_call_function, so it completes the
  // chain the callee's tail call left pending.
  assert.match(
    emitted,
    /oseo_call_leave\(context\);\n\s*result = oseo_call_complete\(/u,
  );
  assert.match(
    cBackend.emit({
      ...program,
      functions: [
        {
          ...tailFunction,
          blocks: [
            {
              ...tailFunction.blocks[0],
              operations: [
                ...tailFunction.blocks[0].operations.slice(0, 3),
                {
                  arguments: [0, 1, 2],
                  detail: "clearTimeout",
                  id: 3,
                  kind: "call",
                  range,
                  tail: true,
                  target: {
                    kind: "timer-intrinsic",
                    method: "clearTimeout",
                  },
                },
                ...tailFunction.blocks[0].operations.slice(4),
              ],
            },
          ],
        },
      ],
    }).source,
    /oseo_tail_host_call\(context, OSEO_TAIL_HOST_CLEAR_TIMEOUT, 3u, /u,
  );
  assert.throws(
    () =>
      cBackend.emit({
        ...program,
        functions: [
          {
            ...tailFunction,
            blocks: [
              {
                ...tailFunction.blocks[0],
                operations: [
                  ...tailFunction.blocks[0].operations.slice(0, 3),
                  {
                    arguments: [0, 1, 2],
                    detail: "Promise.resolve",
                    id: 3,
                    kind: "call",
                    range,
                    tail: true,
                    target: {
                      kind: "promise-intrinsic",
                      method: "resolve",
                    },
                  },
                  ...tailFunction.blocks[0].operations.slice(4),
                ],
              },
            ],
          },
        ],
      }),
    /MIR tail call %3 has a target with no tail call ABI\./u,
  );
});

test("archive operations retain source bytes and root operands", () => {
  const program = globalObjectProgram(false);
  const range = {
    start: { line: 7, column: 9 },
    end: { line: 7, column: 15 },
    sourceId: "café.js",
  };
  const input: MirProgram = {
    ...program,
    script: {
      ...program.script,
      blocks: [
        {
          id: 0,
          operations: [
            {
              arguments: [],
              bindingId: 0,
              detail: "answer",
              id: 0,
              kind: "read",
              range,
            },
            {
              arguments: [0],
              detail: "key",
              id: 1,
              kind: "property-key",
              range,
            },
            {
              arguments: [0, 1],
              detail: "get",
              id: 2,
              kind: "property-get",
              range,
            },
          ],
          terminator: { kind: "return", value: 2 },
        },
      ],
    },
  };
  const source = cBackend.emit(input).source;
  const location = String.raw`"caf\303\251.js", 8u, 7u, 9u`;
  const read = source.match(/generated_operation_0 = \{(.+)\};/u)?.[1];
  assert.ok(read);
  assert.match(read, /^0u, \d+u, 0u,/u);
  assert.ok(read.endsWith(location));
  assert.ok(
    source.includes(`generated_operation_1 = {1u, 0u, 0u, ${location}};`),
  );
  assert.ok(
    source.includes(`generated_operation_2 = {2u, 0u, 1u, ${location}};`),
  );
  assert.ok(
    source.includes(
      "if (!oseo_generated_binding_read_at(context, roots, " +
        "&generated_operation_0, &result)) goto abrupt;",
    ),
  );
  assert.ok(
    source.includes(
      "oseo_generated_property_key_at(context, roots, " +
        "&generated_operation_1, &result);",
    ),
  );
  assert.ok(
    source.includes(
      "oseo_generated_property_get_at(context, roots, " +
        "&generated_operation_2, &result);",
    ),
  );
});
