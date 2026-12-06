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

import {
  compileModuleGraph,
  compileSource,
  printHir,
  printMir,
} from "@oseo/compiler";

import { babelFrontend, babelModuleFrontend } from "../src/index.ts";

/**
 * The printed presence-checked global-object read that `typeof` of an
 * unresolved `name` performs, as a regular expression source.
 */
/**
 * The printed HIR `typeof` operand of a global-object name: ResolveBinding's
 * presence test, then GetBindingValue's own test before the read, whose
 * miss is `undefined` in non-strict code and the missing cell in strict.
 */
function typeofGlobalRead(name: string, strict = false): string {
  const object = String.raw`%b\d+\(\*intrinsic global object\*\)`;
  const exists = String.raw`\("${name}" in ${object}\)`;
  const missing = strict
    ? String.raw`%b\d+\(\*missing intrinsic:${name}\*\)`
    : "undefined";
  return (
    String.raw`\(${exists} \? \(${exists} \? ` +
    String.raw`get ${object}\["${name}"\] : ${missing}\) : undefined\)`
  );
}

test("converts labeled statements to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "outer: for (let i = 0; i < 3; i = i + 1) {\n" +
      "  inner: while (true) { if (i === 1) continue outer; break inner; }\n" +
      "}\n" +
      "block: { break block; }\n",
    sourceId: "labeled-forms.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, /outer:/u);
  assert.match(hirText, /continue outer/u);
  assert.match(hirText, /break block/u);
});

// The bootstrap parser validates label references, so undefined labels
// and continue targets that are not loops stay parse failures.
test("keeps invalid label references as parse failures", () => {
  for (const source of [
    "a: { break b; }",
    "a: { continue a; }",
    "a: a: while (true) break a;",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "invalid-label.ts",
    });
    assert.equal(result.diagnostics[0]?.code, "OSEO0001");
  }
});

test("converts switch statements to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "switch (1 + 1) {\n" +
      '  case 1: console.log("one"); break;\n' +
      '  default: console.log("other");\n' +
      '  case 2: console.log("two");\n' +
      "}\n",
    sourceId: "switch-forms.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, /switch /u);
  assert.match(hirText, /default:/u);
});

test("admits debugger statements in every statement position", () => {
  const result = compileSource(babelFrontend, {
    source:
      "debugger;\n" +
      "{ debugger; }\n" +
      "while (false) debugger;\n" +
      "do debugger; while (false);\n" +
      "for (let i = 0; i < 1; i = i + 1) debugger;\n" +
      "for (const item of [1]) debugger;\n" +
      "switch (1) {\n" +
      "  case 1: debugger; break;\n" +
      "  default: debugger;\n" +
      "}\n" +
      "if (true) debugger; else debugger;\n" +
      "outer: debugger;\n" +
      "with ({}) debugger;\n" +
      "try { debugger; } catch { debugger; } finally { debugger; }\n" +
      "class Sample {\n" +
      "  static { debugger; }\n" +
      "}\n" +
      "function ordinary() { debugger; }\n" +
      "async function asynchronous() {\n" +
      "  debugger;\n" +
      "  await 0;\n" +
      "  for await (const item of []) debugger;\n" +
      "  debugger;\n" +
      "}\n" +
      "function* generator() { debugger; yield 0; debugger; }\n" +
      "async function* asyncGenerator() { debugger; yield 0; debugger; }\n",
    sourceId: "debugger-positions.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
});

test("lowers debugger to the same no-op as an empty statement", () => {
  const result = compileSource(babelFrontend, {
    source: 'console.log("before");\ndebugger;\nconsole.log("after");\n',
    sourceId: "debugger-no-op.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const debuggerStatement = result.hir.body[1];
  assert.equal(debuggerStatement?.kind, "block");
  assert.deepEqual(
    debuggerStatement?.kind === "block" ? debuggerStatement.body : undefined,
    [],
  );
});

test("keeps break valid inside if consequents", () => {
  const result = compileSource(babelFrontend, {
    source:
      "while (true) { if (1) break; }\n" +
      "switch (1) { case 1: if (1) break; }\n" +
      "do { if (1) continue; } while (false);\n",
    sourceId: "guarded-break.ts",
  });
  assert.deepEqual(result.diagnostics, []);
});

// The bootstrap parser already rejects continue outside a loop, so the
// rejection arrives as an owned OSEO0001 parse diagnostic.
test("rejects continue without an enclosing loop", () => {
  const result = compileSource(babelFrontend, {
    source: "switch (1) { case 1: continue; }",
    sourceId: "switch-continue.ts",
  });
  assert.equal(result.diagnostics[0]?.code, "OSEO0001");
});

test("admits a function declaration in a switch clause", () => {
  const result = compileSource(babelFrontend, {
    source:
      "switch (1) {\n" +
      "  case 1:\n" +
      "    function inner() { return 1; }\n" +
      "    console.log(inner());\n" +
      "    break;\n" +
      "}\n",
    sourceId: "switch-function.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  // The function is instantiated once at CaseBlock entry, ahead of the
  // clause dispatch, rather than inline where it is declared.
  assert.match(hirText, /switch [^\n]*\n\s+function-init %b(\d+) inner/u);
});

test("instantiates a switch function no matter which clause runs", () => {
  const result = compileSource(babelFrontend, {
    source:
      "switch (2) {\n" +
      "  case 1:\n" +
      "    function inner() { return 1; }\n" +
      "    break;\n" +
      "  case 2:\n" +
      "    console.log(inner());\n" +
      "    break;\n" +
      "}\n",
    sourceId: "switch-function-other-clause.ts",
  });
  assert.deepEqual(result.diagnostics, []);
});

test("admits generator and async switch clause functions", () => {
  for (const [keyword, sourceId] of [
    ["function*", "switch-generator-function.ts"],
    ["async function", "switch-async-function.ts"],
    ["async function*", "switch-async-generator-function.ts"],
  ] as const) {
    const result = compileSource(babelFrontend, {
      source: `switch (1) { case 1: ${keyword} inner() {} }`,
      sourceId,
    });
    assert.deepEqual(result.diagnostics, [], sourceId);
  }
});

// The bootstrap parser already implements CaseBlock's own early errors,
// including the LexicallyDeclaredNames/VarDeclaredNames overlap check, so
// a lexical or var conflict surfaces as a parse failure before conversion
// ever runs. Babel's parser admits a duplicate ordinary FunctionDeclaration
// itself, because Annex B.3.2 (Block-Level Function Declarations Web
// Legacy Compatibility Semantics) is a normal browser and Node.js
// capability Babel assumes by default, but this profile's closed
// ahead-of-time runtime does not implement it, so HIR construction
// rejects that duplicate on its own instead.
const rejectedSwitchFunctionConflicts = [
  [
    "a lexical name shared with a switch clause function",
    "switch (1) { case 1: let f; default: function f() {} }",
    "OSEO0001",
  ],
  [
    "mismatched function kinds sharing a switch clause name",
    "switch (1) { case 1: function f() {} default: function* f() {} }",
    "OSEO0001",
  ],
  [
    "a var name shared with a switch clause function",
    "switch (1) { case 1: var f; default: function f() {} }",
    "OSEO0001",
  ],
  [
    "two strict switch clause functions sharing a name",
    '"use strict"; switch (1) {' +
      " case 1: function f() {} default: function f() {} }",
    "OSEO0001",
  ],
] as const;

for (const [name, source, code] of rejectedSwitchFunctionConflicts) {
  test(`rejects ${name}`, () => {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "switch-function-conflict.ts",
    });
    assert.equal(result.diagnostics[0]?.code, code);
  });
}

test("admits a var declaration sharing a disjoint switch function name", () => {
  const result = compileSource(babelFrontend, {
    source:
      "function outer() {\n" +
      "  switch (1) { case 1: function f() { return 1; } }\n" +
      "  var f;\n" +
      "  return typeof f;\n" +
      "}\n",
    sourceId: "switch-function-var-disjoint.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  const outer = /let %b(\d+) f = undefined/u.exec(hirText)?.[1];
  const switchFunction = /function-init %b(\d+) f = @f\d+/u.exec(hirText)?.[1];
  assert.ok(outer != null);
  assert.ok(switchFunction != null);
  assert.notEqual(switchFunction, outer);
});

test("converts classic for statements to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "for (let i = 0, limit = 3; i < limit; i = i + 1) console.log(i);\n" +
      "for (var counted = 0; counted < 2; counted = counted + 1);\n" +
      "let started = 0;\n" +
      "for (started = 1; started < 2; started = started + 1) {}\n" +
      "for (;;) break;\n",
    sourceId: "for-forms.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(printHir(result.hir), /for \(let %b/u);
});

test("converts classic for binding patterns to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "for (let [index, step = 1] = [0]; index < 2; index += step) {}\n" +
      "for (const { value, ...rest } = { value: 1 }; value < 2;) break;\n" +
      "for (var [retained] = [3]; retained < 4; retained++) {}\n",
    sourceId: "for-binding-patterns.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hir = printHir(result.hir);
  assert.match(hir, /for \(let \[/u);
  assert.match(hir, /for \(const \{/u);
  assert.match(hir, /for \(var \[/u);
});

test("converts for-in array pattern heads to owned syntax", () => {
  // The String iterator lets an enumerated key destructure through the
  // same recursive array binding and assignment lowering a for-of head
  // uses, so neither head form is a profile boundary any longer.
  const result = compileSource(babelFrontend, {
    source:
      "for (const [key] in {}) break;\n" +
      "let assigned; for ([assigned] in {}) break;\n",
    sourceId: "for-in-array-pattern-heads.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
});

const unsupportedForForms = [
  [
    "strict for-in head initializer",
    '"use strict"; for (var key = 1 in {}) break;',
  ],
  ["for const without initializer", "for (const item; ;) break;"],
] as const;

for (const [name, source] of unsupportedForForms) {
  test(`rejects ${name} statements`, () => {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: `${name}.ts`,
    });
    assert.ok(result.diagnostics.length > 0);
    assert.equal(result.mir, undefined);
  });
}

test("converts synchronous for-of heads to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "let assigned; const target = {}; const key = 'value';\n" +
      "for (const item of []) console.log(item);\n" +
      "for (let item of []) console.log(item);\n" +
      "for (var item of []) console.log(item);\n" +
      "for (assigned of []) console.log(assigned);\n" +
      "for (target.value of []) {}\n" +
      "for (target[key] of []) {}\n",
    sourceId: "for-of-forms.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(printHir(result.hir), /for \(const %b\d+ item of \[\]\)/u);
});

test("converts for-await-of heads to the asynchronous protocol", () => {
  const result = compileSource(babelFrontend, {
    source:
      "let assigned; const target = {};\n" +
      "async function consume(source) {\n" +
      "  for await (const item of source) console.log(item);\n" +
      "  for await (let item of source) console.log(item);\n" +
      "  for await (var item of source) console.log(item);\n" +
      "  for await (assigned of source) console.log(assigned);\n" +
      "  for await (target.value of source) {}\n" +
      "  for await (const [first] of source) console.log(first);\n" +
      "}\n" +
      "consume([]);\n",
    sourceId: "for-await-of-forms.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
  const hir = printHir(result.hir);
  const mir = printMir(result.mir);
  assert.match(hir, /for await \(const %b\d+ item of %b\d+\(source\)\)/u);
  assert.match(hir, /for await \(%b\d+\(target\)\["value"\] of/u);
  assert.match(mir, /GetIterator async/u);
  assert.match(
    mir,
    /iterator-await-start start Await, IteratorStep, and IteratorValue/u,
  );
  assert.match(
    mir,
    /iterator-await-result inspect Await, IteratorStep, and IteratorValue/u,
  );
  assert.match(mir, /value-only=%\d+/u);
  assert.match(mir, /AsyncIteratorClose/u);
  assert.match(mir, /iterator-close-start start AsyncIteratorClose/u);
  assert.match(mir, /close-mode=%\d+/u);
  assert.match(mir, /iterator-close-result complete AsyncIteratorClose/u);
  assert.match(mir, /for-await-of bb\d+/u);
  // Destructuring the awaited value is ordinary array binding, so the
  // pattern head still acquires a synchronous iterator over that value.
  assert.match(mir, /IteratorClose for array binding/u);
});

test("keeps the synchronous protocol for a head without await", () => {
  const result = compileSource(babelFrontend, {
    source: "async function consume() { for (const item of []) item; }\n",
    sourceId: "for-of-in-async.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
  assert.match(printHir(result.hir), /for \(const %b\d+ item of \[\]\)/u);
  assert.match(printMir(result.mir), /GetIterator sync/u);
  assert.doesNotMatch(printMir(result.mir), /GetIterator async/u);
});

// `for await` is only valid inside an async function or a module body, so
// the bootstrap parser rejects every other position before conversion.
test("keeps for-await-of outside an async context a parse failure", () => {
  for (const source of [
    "for await (const item of []) {}",
    "function sync() { for await (const item of []) {} }",
    "function* generate() { for await (const item of []) {} }",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "for-await-of-position.ts",
    });
    assert.ok(result.diagnostics.length > 0, source);
    assert.equal(result.mir, undefined);
  }
});

function compileOneModule(source: string, sourceId: string) {
  const parsed = babelModuleFrontend.parseModule({ source, sourceId });
  assert.ok(parsed.parsed, sourceId);
  assert.ok(parsed.module != null);
  return compileModuleGraph({
    entryId: sourceId,
    kind: "module-graph",
    modules: [
      {
        canonicalId: sourceId,
        dependencies: [],
        resolutions: [],
        sourceHash: sourceId,
        syntax: parsed.module,
      },
    ],
  });
}

test("admits a debugger statement at a module's top level", () => {
  const compiled = compileOneModule(
    'console.log("before");\n' +
      "debugger;\n" +
      "for (let i = 0; i < 1; i = i + 1) { debugger; }\n" +
      'console.log("after");\n',
    "file:///app/module-debugger.js",
  );
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
});

test("lowers a module top-level for-await head", () => {
  const compiled = compileOneModule(
    "for await (const item of [1, 2]) console.log(item);\n",
    "file:///app/module-for-await.js",
  );
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
  const mir = printMir(compiled.mir);
  assert.match(mir, /GetIterator async/u);
  assert.match(mir, /Await, IteratorStep, and IteratorValue/u);
  assert.match(mir, /iterator-await-start/u);
  assert.match(mir, /iterator-close-start/u);
  assert.match(mir, /iterator-close-result/u);
  assert.match(mir, /generator-await/u);
});

test("suspends an awaited iterable inside a for-await head", () => {
  const compiled = compileOneModule(
    "for await (const item of await Promise.resolve([])) {}\n",
    "file:///app/for-await-awaited-iterable.js",
  );
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
  const continuation = compiled.mir.functions.find((functionValue) =>
    functionValue.name.startsWith("*module:"),
  );
  assert.ok(
    (continuation?.blocks.filter(
      (block) =>
        block.terminator.kind === "generator-yield" &&
        block.terminator.awaited === true,
    ).length ?? 0) >= 2,
  );
});

test("converts for-of declaration binding patterns to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "const readers = [];\n" +
      "let index = 0;\n" +
      "for (const [first, ...rest] of [[1, 2]]) {\n" +
      "  readers[index] = function () { return first + rest[0]; };\n" +
      "  index = index + 1;\n" +
      "}\n" +
      "for (let { value = 3, ...rest } of [{}]) {\n" +
      "  console.log(value, Object.keys(rest).length);\n" +
      "}\n" +
      "for (var [retained] of [[4]]) {}\n" +
      "console.log(readers[0](), retained);\n",
    sourceId: "for-of-binding-patterns.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
  const hir = printHir(result.hir);
  const mir = printMir(result.mir);
  assert.match(hir, /for \(const \[%b\d+ first, \.\.\.%b\d+ rest\] of/u);
  assert.match(hir, /for \(let \{"value": %b\d+ value = 3/u);
  assert.match(hir, /for \(var \[%b\d+ retained\] of/u);
  assert.match(mir, /fresh lexical cell for first/u);
  assert.match(mir, /IteratorClose for array binding/u);
  assert.match(mir, /object-rest CopyDataProperties/u);
  assert.doesNotMatch(
    JSON.stringify(result.hir),
    /ArrayPattern|ObjectPattern|RestElement/u,
  );
});

test("converts for-of destructuring assignment heads to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "let first = 0;\n" +
      "const target = {};\n" +
      "for ([first, target.value] of [[1, 2]]) {}\n" +
      "for ({ value: first, ...target.rest } of " +
      "[{ value: 3, extra: 4 }]) {}\n" +
      "console.log(first, target.value, target.rest.extra);\n",
    sourceId: "for-of-assignment-patterns.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
  const hir = printHir(result.hir);
  const mir = printMir(result.mir);
  assert.match(
    hir,
    /for \(\[%b\d+ first, target %b\d+\(target\)\["value"\]\] of/u,
  );
  assert.match(
    hir,
    /for \(\{"value": %b\d+ first, \.\.\.target %b\d+\(target\)\["rest"\]\}/u,
  );
  assert.match(mir, /IteratorClose for array binding/u);
  assert.match(mir, /destructuring member target/u);
  assert.match(mir, /object-rest CopyDataProperties/u);
  assert.doesNotMatch(
    JSON.stringify(result.hir),
    /ArrayPattern|ObjectPattern|RestElement/u,
  );
});

test("converts private for-of assignment targets", () => {
  const result = compileSource(babelFrontend, {
    source:
      "class Box {\n" +
      "  #value = 0;\n" +
      "  assign(values) {\n" +
      "    for (this.#value of values) {}\n" +
      "    return this.#value;\n" +
      "  }\n" +
      "}\n",
    sourceId: "private-for-of-assignment.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.ok(result.mir != null);
  assert.match(printHir(result.hir), /for \(this strict\.%b\d+ #value of/u);
  const mir = printMir(result.mir);
  assert.match(mir, /for-of private target/u);
  assert.match(mir, /private-set for-of private target/u);
});

test("checks for-of assignment member bases before key conversion", () => {
  const result = compileSource(babelFrontend, {
    source:
      "const key = { toString: function () { return 'value'; } };\n" +
      "for ([null[key]] of [[1]]) {}\n",
    sourceId: "for-of-nullish-assignment-member.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  const block = result.mir.script.blocks.find((candidate) =>
    candidate.operations.some(
      (operation) =>
        operation.kind === "object-coercible" &&
        operation.detail === "RequireObjectCoercible for assignment target",
    ),
  );
  assert.ok(block != null);
  const coercibleIndex = block.operations.findIndex(
    (operation) => operation.kind === "object-coercible",
  );
  assert.ok(coercibleIndex >= 0);
  const keyOffset = block.operations
    .slice(coercibleIndex + 1)
    .findIndex((operation) => operation.kind === "property-key");
  const setOffset = block.operations
    .slice(coercibleIndex + 1)
    .findIndex(
      (operation) =>
        operation.kind === "property-set" &&
        operation.detail === "destructuring member target",
    );
  const keyIndex = coercibleIndex + 1 + keyOffset;
  const setIndex = coercibleIndex + 1 + setOffset;
  assert.ok(keyOffset >= 0);
  assert.ok(setOffset >= 0);
  assert.ok(keyIndex > coercibleIndex);
  assert.ok(setIndex > keyIndex);
  assert.ok(
    block.operations
      .slice(coercibleIndex, keyIndex)
      .some(
        (operation) =>
          operation.kind === "check-status" && operation.abruptTarget != null,
      ),
  );
});

test("keeps a lexical for-of binding in the iterable TDZ", () => {
  const result = compileSource(babelFrontend, {
    source: "for (let item of item) {}",
    sourceId: "for-of-tdz.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  assert.match(printMir(result.mir), /read item/u);
});

test("converts in and instanceof to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      "function Box(value) { this.value = value; }\n" +
      "const box = new Box(1);\n" +
      'console.log("value" in box, box instanceof Box);\n',
    sourceId: "relational-operators.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, / in /u);
  assert.match(hirText, / instanceof /u);
});

test("converts untagged template literals to concatenation", () => {
  const result = compileSource(babelFrontend, {
    source:
      'const name = "world";\n' +
      "console.log(`hello ${name}${1 + 1}!`, ``, `plain`);\n",
    sourceId: "templates.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, /"hello " \+/u);
  assert.match(hirText, /\+ "!"/u);
  // Substitutions convert with ToString's string preference instead of
  // the addition operator's default ToPrimitive hint.
  assert.match(hirText, /to-string %b\d+\(name\)/u);
  assert.match(hirText, /to-string \(1 \+ 1\)/u);
});

test("collects agent source templates with an initial standalone hole", () => {
  const result = compileSource(
    babelFrontend,
    {
      source:
        "const number = 42;\n" +
        "$262.agent.start(`${number}`);\n" +
        "$262.agent.start(`${number}` + ';');\n" +
        "$262.agent.start('void ' + `${number}`);\n",
      sourceId: "agent-template.js",
    },
    { test262Host: true },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(
    result.mir?.test262Host?.agents.map((agent) => agent.segments),
    [
      ["", ""],
      ["", ";"],
    ],
  );
});

test("converts tagged templates to calls with owned template objects", () => {
  const result = compileSource(babelFrontend, {
    source:
      "function tag(parts, value) { return value; }\n" +
      "console.log(tag`line\\n${1}tail`);",
    sourceId: "tagged.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, /call %b\d+\(tag\)\(template \["line\\n", "tail"\]/u);
  assert.match(hirText, /raw \["line\\\\n", "tail"\], 1\)/u);
  const operations = result.mir?.script.blocks.flatMap(
    (block) => block.operations,
  );
  const template = operations?.find(
    (operation) => operation.kind === "template-object",
  );
  assert.deepEqual(template?.templateCooked, ["line\n", "tail"]);
  assert.deepEqual(template?.templateRaw, ["line\\n", "tail"]);
  assert.ok(
    operations?.some(
      (operation) =>
        operation.kind === "call" &&
        operation.arguments.includes(template?.id ?? -1),
    ),
  );
});

test("converts loose equality to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source: 'console.log(1 == "1", null != undefined);',
    sourceId: "loose-equality.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, /==/u);
  assert.match(hirText, /!=/u);
});

test("converts comma sequences and nullish coalescing", () => {
  const result = compileSource(babelFrontend, {
    source:
      "const chosen = null ?? (1, 2);\n" +
      "console.log(chosen ?? 0, (chosen, chosen + 1));\n",
    sourceId: "sequence-nullish.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hirText = printHir(result.hir);
  assert.match(hirText, /\?\?/u);
  assert.match(hirText, /\(1, 2\)/u);
});

test("admits await inside logical operands of async functions", () => {
  const result = compileSource(babelFrontend, {
    source: "async function first(input) { return input && (await input); }",
    sourceId: "async-logical.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  const asynchronous = result.mir?.functions.find(
    (functionValue) => functionValue.asyncFunction === true,
  );
  assert.equal(
    asynchronous?.blocks.filter(
      (block) =>
        block.terminator.kind === "generator-yield" &&
        block.terminator.awaited === true,
    ).length,
    1,
  );
});

test("suspends top-level await inside logical operands", () => {
  const result = babelModuleFrontend.parseModule({
    source: "export const ready = (await Promise.resolve(1)) && 2;",
    sourceId: "file:///app/logical-await.js",
  });
  assert.ok(result.parsed);
  assert.ok(result.module != null);
  const compiled = compileModuleGraph({
    entryId: "file:///app/logical-await.js",
    kind: "module-graph",
    modules: [
      {
        canonicalId: "file:///app/logical-await.js",
        dependencies: [],
        resolutions: [],
        sourceHash: "logical-await",
        syntax: result.module,
      },
    ],
  });
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
  const continuation = compiled.mir.functions.find((functionValue) =>
    functionValue.name.startsWith("*module:"),
  );
  assert.ok(
    continuation?.blocks.some(
      (block) =>
        block.terminator.kind === "generator-yield" &&
        block.terminator.awaited === true,
    ),
  );
});

test("admits direct typeof with an unresolvable name", () => {
  const result = compileSource(babelFrontend, {
    source: "console.log(typeof missing);\nconsole.log(typeof (missing));",
    sourceId: "typeof-unresolved.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  // A program can create the property at run time, so both the bare and
  // the parenthesized reference read it from the realm global object.
  // An absent property answers the `undefined` the specification's
  // unresolvable-reference step reports, without a hidden cell.
  const printed = printHir(result.hir);
  assert.equal(
    printed.match(new RegExp(`typeof ${typeofGlobalRead("missing")}`, "gu"))
      ?.length,
    2,
  );
  assert.doesNotMatch(printed, /missing intrinsic|"undefined"/u);
});

test("admits direct typeof with an unresolvable name in a module", () => {
  const result = babelModuleFrontend.parseModule({
    source: "console.log(typeof missing);",
    sourceId: "file:///app/typeof-module.js",
  });
  assert.ok(result.parsed);
  assert.ok(result.module != null);
  const compiled = compileModuleGraph({
    entryId: "file:///app/typeof-module.js",
    kind: "module-graph",
    modules: [
      {
        canonicalId: "file:///app/typeof-module.js",
        dependencies: [],
        resolutions: [],
        sourceHash: "typeof-module",
        syntax: result.module,
      },
    ],
  });
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
  const mir = printMir(compiled.mir);
  assert.match(mir, /read \*intrinsic global object\*/u);
  assert.match(mir, /constant "missing"/u);
  assert.doesNotMatch(mir, /constant "undefined"/u);
});

test("admits direct typeof with an unresolvable name in strict code", () => {
  const result = compileSource(babelFrontend, {
    source: '"use strict";\nconsole.log(typeof missing);',
    sourceId: "typeof-unresolved-strict.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(
    printHir(result.hir),
    new RegExp(`typeof ${typeofGlobalRead("missing", true)}`, "u"),
  );
});

test("resolves every non-typeof unresolved reference by lookup", () => {
  // Every other reference reads the realm global object's property and
  // falls back to the hidden cell whose read throws the ReferenceError
  // GetValue owes an unresolvable Reference; a write sets the property.
  const object = String.raw`%b\d+\(\*intrinsic global object\*\)`;
  const exists = String.raw`\("missing" in ${object}\)`;
  const lookup = new RegExp(
    String.raw`${exists} \? \(${exists} \? ` +
      String.raw`get ${object}\["missing"\] : ` +
      String.raw`undefined\) : %b\d+\(\*missing intrinsic:missing\*\)`,
    "u",
  );
  for (const source of [
    "console.log(missing);",
    "console.log(typeof missing.property);",
    "console.log(typeof (0, missing));",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "unresolved-read.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
    assert.match(printHir(result.hir), lookup, source);
  }
  const write = compileSource(babelFrontend, {
    source: "missing = 1;",
    sourceId: "unresolved-write.ts",
  });
  assert.deepEqual(write.diagnostics, []);
  assert.ok(write.hir != null);
  assert.match(
    printHir(write.hir),
    /set %b\d+\(\*intrinsic global object\*\)\["missing"\] = 1/u,
  );
  // ResolveBinding tests the property before the right-hand side, and
  // SetMutableBinding tests it again only for a found reference.
  assert.ok(write.mir != null);
  assert.match(
    printMir(write.mir),
    /binary in %\d+, %\d+[^]*constant 1[^]*branch && [^]*binary in /u,
  );
  // An admitted standard global is never unresolvable in a conforming
  // realm, so a read or write reaches the global object's property like
  // any other global-object name rather than an unknown binding.
  const admitted = String.raw`\("Float16Array" in ${object}\)`;
  for (const [source, form] of [
    [
      "console.log(Float16Array);",
      String.raw`${admitted} \? \(${admitted} \? ` +
        String.raw`get ${object}\["Float16Array"\] : undefined\) : ` +
        String.raw`%b\d+\(\*missing intrinsic:Float16Array\*\)`,
    ],
    ["Float16Array = 1;", String.raw`set ${object}\["Float16Array"\] = 1`],
  ] as const) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "admitted-standard-read.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
    assert.ok(result.mir != null, source);
    assert.match(printHir(result.hir), new RegExp(form, "u"), source);
  }
});

test("reads and writes the eval global property as a value", () => {
  // %eval% is the global object's own property in every realm, so a bare
  // `eval` that no declaration or `with` object supplies is an ordinary
  // global-object reference, exactly like `parseInt`.
  const object = String.raw`%b\d+\(\*intrinsic global object\*\)`;
  const exists = String.raw`\("eval" in ${object}\)`;
  const lookup = new RegExp(
    String.raw`${exists} \? \(${exists} \? ` +
      String.raw`get ${object}\["eval"\] : ` +
      String.raw`undefined\) : %b\d+\(\*missing intrinsic:eval\*\)`,
    "u",
  );
  for (const source of [
    "console.log(eval);",
    "console.log(eval === globalThis.eval, eval.length);",
    "[1].forEach(function () {}, eval);",
    "new Proxy(eval, {});",
    "console.log(eval?.(1));",
    "console.log((0, eval)(1));",
    "try { new eval(); } catch (error) { console.log(error.name); }",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "eval-value-read.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
    assert.match(printHir(result.hir), lookup, source);
  }
  const typeofResult = compileSource(babelFrontend, {
    source: "console.log(typeof eval);",
    sourceId: "eval-typeof.ts",
  });
  assert.deepEqual(typeofResult.diagnostics, []);
  assert.ok(typeofResult.hir != null);
  assert.match(
    printHir(typeofResult.hir),
    new RegExp(`typeof ${typeofGlobalRead("eval")}`, "u"),
  );
  const write = compileSource(babelFrontend, {
    source: "eval = 1;",
    sourceId: "eval-write.ts",
  });
  assert.deepEqual(write.diagnostics, []);
  assert.ok(write.hir != null);
  assert.match(
    printHir(write.hir),
    new RegExp(`set ${object}\\["eval"\\] = 1`, "u"),
  );
  const deleted = compileSource(babelFrontend, {
    source: "console.log(delete eval);",
    sourceId: "eval-delete.ts",
  });
  assert.deepEqual(deleted.diagnostics, []);
  assert.ok(deleted.hir != null);
  assert.match(
    printHir(deleted.hir),
    /delete %b\d+\(\*intrinsic global object\*\)\["eval"\]/u,
  );
});

test("dispatches direct eval calls through the current global value", () => {
  // Non-String arguments need no source compilation. The same generic
  // dispatch rejects Strings at run time and honors replaced globals.
  for (const source of [
    'eval("1");',
    "eval();",
    "eval(1);",
    "(eval)(1);",
    "eval(...[1]);",
    "eval(`x`);",
    "eval(`x${1}`, 2);",
    "function f() { return eval(1); }",
    "eval = 1; eval(1);",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "eval-call.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
    assert.ok(result.mir != null, source);
    assert.match(printHir(result.hir), /intrinsic global object/u);
  }
  // A parameter, var, or `with` object may hold any value. A call whose
  // Reference name is eval and whose Environment Record base yields %eval%
  // is semantically direct; a binding or replacement function with a
  // different callable value is an ordinary call of it. Oseo cannot decide
  // that statically, so it compiles these calls through the generic path,
  // where a String argument meets %eval%'s run-time boundary. The sources
  // and expectations below exercise that existing dispatch, not a
  // reclassification of the calls.
  for (const source of [
    "function f(eval) { return eval(1); }",
    "var eval; eval(1);",
    "function eval(value) { return value; } eval(1);",
    "with ({}) { eval(1); }",
    'with ({ eval() { return 1; } }) { eval("1"); }',
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "eval-shadowed-call.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.mir != null, source);
  }
});

test("calls the global eval property as an ordinary template tag", () => {
  // A tagged template is an ordinary call that passes a template object,
  // never a direct eval, and %eval% returns that non-String unchanged.
  const object = String.raw`%b\d+\(\*intrinsic global object\*\)`;
  const exists = String.raw`\("eval" in ${object}\)`;
  const lookup =
    String.raw`${exists} \? \(${exists} \? ` +
    String.raw`get ${object}\["eval"\] : ` +
    String.raw`undefined\) : %b\d+\(\*missing intrinsic:eval\*\)`;
  for (const [source, template] of [
    ["console.log((eval`x`)[0]);", String.raw`\(template \["x"\]`],
    ["console.log(((eval)`x`)[0]);", String.raw`\(template \["x"\]`],
    [
      "console.log(eval`a${1}b`.raw.join());",
      String.raw`\(template \["a", "b"\] raw \["a", "b"\], 1\)`,
    ],
    [
      "function f() { return eval`y`; } console.log(f()[0]);",
      String.raw`\(template \["y"\]`,
    ],
    [
      "eval = 1; try { eval`x`; } catch (error) { console.log(error.name); }",
      String.raw`\(template \["x"\]`,
    ],
  ] as const) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "eval-tagged.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
    assert.ok(result.mir != null, source);
    assert.match(
      printHir(result.hir),
      new RegExp(String.raw`call \(${lookup}\)${template}`, "u"),
      source,
    );
  }
  // A declared or `with` binding stays an ordinary tag as before.
  for (const source of [
    "function f(eval) { return eval`x`; }",
    "{ let eval = String.raw; console.log(eval`x`); }",
    "with ({}) { console.log(eval`x`[0]); }",
    "with ({ eval: String.raw }) { console.log(eval`x`); }",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "eval-shadowed-tagged.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.mir != null, source);
  }
});

test("reads the global eval property through a with fallback", () => {
  // An object environment that lacks `eval` falls back to the global
  // object's property, never to an uninitialized hidden binding.
  const result = compileSource(babelFrontend, {
    source:
      "var outer = 1;\n" +
      "function testcase() {\n" +
      "  var o = { outer: 2 };\n" +
      "  with (o) { return eval(outer) === 2 && typeof eval; }\n" +
      "}\n" +
      "console.log(testcase());",
    sourceId: "eval-with-fallback.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const hir = printHir(result.hir);
  assert.match(hir, /get %b\d+\(\*intrinsic global object\*\)\["eval"\]/u);
  assert.doesNotMatch(hir, /with fallback:eval/u);
});

test("rejects typeof of an unshadowed runtime intrinsic name", () => {
  const result = compileSource(babelFrontend, {
    source: "console.log(typeof console);",
    sourceId: "typeof-intrinsic.ts",
  });
  assert.equal(result.diagnostics[0]?.code, "OSEO1001");
  assert.match(
    result.diagnostics[0]?.message ?? "",
    /typeof runtime intrinsic binding 'console'/u,
  );
});

test("reads typeof of materialized intrinsics through properties", () => {
  // Each admitted realm value reads the global object's property rather
  // than rejecting the reference.
  for (const name of ["Promise", "RegExp", "Date", "Float16Array"]) {
    const result = compileSource(babelFrontend, {
      source: `console.log(typeof ${name});`,
      sourceId: "typeof-intrinsic.ts",
    });
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.mir != null);
    assert.match(printMir(result.mir), new RegExp(`constant "${name}"`, "u"));
  }
});

test("reads typeof of eval and Float16Array through global properties", () => {
  // ECMA-262 clause 19 requires every conforming realm to bind both
  // names. The profile admits each as a value, so `typeof` reads the
  // global object's property, inside and outside `with` alike, instead
  // of rejecting the reference or answering "undefined" unconditionally.
  for (const name of ["eval", "Float16Array"]) {
    for (const [source, operand] of [
      [`console.log(typeof ${name});`, typeofGlobalRead(name)],
      [
        `with ({}) { console.log(typeof ${name}); }`,
        String.raw`with\[%b\d+\] ${name} fallback ${typeofGlobalRead(name)}`,
      ],
    ] as const) {
      const result = compileSource(babelFrontend, {
        source,
        sourceId: "typeof-standard-global.ts",
      });
      assert.deepEqual(result.diagnostics, [], source);
      assert.ok(result.hir != null, source);
      assert.ok(result.mir != null, source);
      assert.match(
        printHir(result.hir),
        new RegExp(`typeof ${operand}`, "u"),
        source,
      );
    }
  }
});

test("resolves typeof of a shadowed standard global to the binding", () => {
  for (const source of [
    "let Math = 1; console.log(typeof Math);",
    "function Array() {}\nconsole.log(typeof Array);",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-shadowed-global.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
  }
});

test("reads typeof of names outside the pinned realm by lookup", () => {
  // Annex B additions are excluded from the claim, so an unshadowed
  // `escape` is an ordinary unresolved name in this profile's realm and
  // reads the global object's property like any other.
  const result = compileSource(babelFrontend, {
    source: "console.log(typeof escape);",
    sourceId: "typeof-annex-b.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(
    printHir(result.hir),
    new RegExp(`typeof ${typeofGlobalRead("escape")}`, "u"),
  );
});

test("resolves typeof of a shadowed intrinsic name to the binding", () => {
  const result = compileSource(babelFrontend, {
    source: "let Promise = 1;\nconsole.log(typeof Promise);",
    sourceId: "typeof-shadowed-intrinsic.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(printHir(result.hir), /typeof %b\d+\(Promise\)/u);
});

test("consults object environments before the typeof fallback", () => {
  const result = compileSource(babelFrontend, {
    source:
      "const environment = { present: 1 };\n" +
      "with (environment) {\n" +
      "  console.log(typeof present);\n" +
      "  console.log(typeof absent);\n" +
      "}\n",
    sourceId: "typeof-with.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  const printed = printHir(result.hir);
  // A hit inspects the object environment's value; an all-miss chain
  // reads the realm global object's property rather than a hidden
  // uninitialized cell, so an absent name reports "undefined" instead of
  // an uninitialized-cell error.
  for (const name of ["present", "absent"]) {
    assert.match(
      printed,
      new RegExp(
        String.raw`typeof with\[%b\d+\] ${name} fallback ` +
          typeofGlobalRead(name),
        "u",
      ),
    );
  }
});

/** One optional-chain call link and the receivers that can reach it. */
interface OptionalCallLink {
  /**
   * The receiver each jump into the link's callee and receiver join
   * passes, or the receiver itself when no join defines it.
   */
  readonly incoming: readonly number[];
  readonly receiver: number;
  readonly tail: boolean;
}

/** The optional-chain call links of one compiled program. */
interface OptionalCallReceivers {
  readonly calls: readonly OptionalCallLink[];
  /** Operands of every `in` test, including GetBindingValue's own. */
  readonly inOperands: ReadonlySet<number>;
  readonly undefinedValues: ReadonlySet<number>;
}

/** Collects the receivers that reach each optional call link of `source`. */
function optionalCallReceivers(source: string): OptionalCallReceivers {
  const result = compileSource(babelFrontend, {
    source,
    sourceId: "with-optional-call.js",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  const calls: OptionalCallLink[] = [];
  const inOperands = new Set<number>();
  const undefinedValues = new Set<number>();
  for (const body of [result.mir.script, ...result.mir.functions]) {
    const operations = body.blocks.flatMap((block) => block.operations);
    for (const operation of operations) {
      if (operation.kind === "binary" && operation.operator === "in") {
        for (const operand of operation.arguments) inOperands.add(operand);
      }
      if (
        operation.kind === "constant" &&
        operation.constant?.kind === "undefined"
      ) {
        undefinedValues.add(operation.id);
      }
    }
    for (const operation of operations) {
      if (operation.detail !== "optional chain function value") continue;
      const [callee, receiver] = operation.arguments;
      assert.ok(callee != null && receiver != null);
      const join = body.blocks.find(
        (block) =>
          block.parameters?.[0] === callee && block.parameters[1] === receiver,
      );
      const incoming =
        join == null
          ? [receiver]
          : body.blocks.flatMap((block) =>
              block.terminator.kind === "jump" &&
              block.terminator.target === join.id
                ? [block.terminator.values?.[1] ?? -1]
                : [],
            );
      calls.push({ incoming, receiver, tail: operation.tail === true });
    }
  }
  return { calls, inOperands, undefinedValues };
}

test("passes the with base object to a non-tail optional call", () => {
  // WithBaseObject is the selected object, which GetBindingValue's own
  // HasProperty tests, or `undefined` once every object environment
  // misses. Both reach the call link through the join that also carries
  // the callee, including from a strict function nested in the body.
  for (const source of [
    "var o = {}; with (o) { f?.(1); }",
    "var o = {}; with (o) { (f)?.(1)?.(2); }",
    "var o = {};\n" +
      "with (o) {\n" +
      '  (function () { "use strict"; var r = f?.(1); return r; })();\n' +
      "}",
    "var o = {}; with (o) { (function () { return f?.(1); })(); }",
  ]) {
    const { calls, inOperands, undefinedValues } =
      optionalCallReceivers(source);
    const [first, ...rest] = calls;
    assert.ok(first != null, source);
    assert.equal(first.tail, false, source);
    assert.equal(first.incoming.length, 2, source);
    const [selected, fallback] = first.incoming;
    assert.ok(selected != null && fallback != null, source);
    assert.ok(inOperands.has(selected), source);
    assert.ok(!undefinedValues.has(selected), source);
    assert.ok(undefinedValues.has(fallback), source);
    // A later call link calls the previous result with no receiver.
    for (const call of rest) {
      assert.deepEqual(call.incoming, [call.receiver], source);
      assert.ok(undefinedValues.has(call.receiver), source);
    }
  }
  // A comma callee is a value, not a Reference, so it keeps `undefined`.
  const comma = optionalCallReceivers("var o = {}; with (o) { (0, f)?.(1); }");
  assert.equal(comma.calls.length, 1);
  assert.ok(comma.undefinedValues.has(comma.calls[0]?.receiver ?? -1));
});

test("reads typeof of an assigned with name from the global object", () => {
  // A sloppy all-miss assignment writes the realm global object's
  // property, and every typeof of the same name reads that property, so
  // the answer observes the materialized value in every source order and
  // position, including a read outside the assigning region and an
  // assignment only a later iteration or a nested closure performs.
  for (const source of [
    "with ({}) { missing = 1; console.log(typeof missing); }",
    "with ({}) { console.log(typeof missing); missing = 1; }",
    "with ({}) {\n" +
      "  for (let i = 0; i < 2; i = i + 1) {\n" +
      "    console.log(typeof missing);\n" +
      "    missing = 1;\n" +
      "  }\n" +
      "}",
    "with ({}) {\n" +
      "  const f = () => { missing = 1; };\n" +
      "  console.log(typeof missing);\n" +
      "}",
    "with ({}) { missing = 1; }\nconsole.log(typeof missing);",
    "console.log(typeof missing);\nwith ({}) { missing = 1; }",
    "with ({}) { with ({}) { missing = 1; } console.log(typeof missing); }",
    "function assign() { with ({}) { missing = 1; } }\n" +
      "function probe() { return typeof missing; }\n" +
      "console.log(probe());\nassign();",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-with-assigned.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
    const printed = printHir(result.hir);
    assert.match(
      printed,
      new RegExp(
        String.raw`typeof (?:with\[%b\d+\] missing fallback )?` +
          typeofGlobalRead("missing"),
        "u",
      ),
      source,
    );
    assert.doesNotMatch(printed, /"undefined"|missing intrinsic/u, source);
  }
});

test("reads read-first with fallback writes from the global object", () => {
  // A compound or logical assignment and an update expression perform
  // GetValue before their write. A non-strict all-miss chain reaches the
  // realm global object, so the read is the global property, or the
  // unresolvable reference's ReferenceError when it is absent, and the
  // write updates that same property.
  for (const operation of [
    "missing++",
    "--missing",
    "missing += 1",
    "missing ||= 1",
    "missing ??= 1",
  ]) {
    const source =
      "with ({}) {\n" +
      `  try { ${operation}; } catch (c) {}\n` +
      "  console.log(typeof missing);\n" +
      "}";
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-with-read-first.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null);
    const hir = printHir(result.hir);
    assert.match(hir, /with\[[^\]]*\] missing/u, source);
    assert.match(hir, /"missing" in %b\d+\(\*intrinsic global object\*\)/u);
    assert.doesNotMatch(hir, /\*with fallback/u, source);
  }
  // Strict writes retain an explicit missing-binding throw for both
  // the selected object environment and the global fallback.
  for (const operation of ["missing = 1", "missing += 1", "missing++"]) {
    const strict = compileSource(babelFrontend, {
      source: `with ({}) { (function () { 'use strict'; ${operation}; })(); }`,
      sourceId: "strict-with-write.ts",
    });
    assert.deepEqual(strict.diagnostics, [], operation);
    assert.ok(strict.mir != null);
    assert.match(printMir(strict.mir), /read \*missing intrinsic:missing\*/u);
  }
  // A runtime-owned name still reads its hidden fallback cell, which
  // throws before any write, so the same operations stay admitted.
  for (const operation of ["console++", "--console", "console += 1"]) {
    const source = `with ({}) { try { ${operation}; } catch (c) {} }`;
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "with-read-first-hidden-cell.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
  }
});

test("rejects destructuring or loop with fallback global targets", () => {
  // These targets reach PutValue without a prior read. Only a simple
  // assignment writes the realm global object's property on an all-miss
  // chain, so these writes to the same property stay outside the
  // profile rather than initializing a hidden cell no later reference
  // would observe.
  for (const source of [
    "with ({}) { ({ missing } = {}); console.log(typeof missing); }",
    "with ({}) { [missing] = [1]; console.log(typeof missing); }",
    "with ({}) { for (missing of [1]) {} console.log(typeof missing); }",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-with-put-target.ts",
    });
    assert.equal(result.diagnostics[0]?.code, "OSEO1001", source);
    assert.match(
      result.diagnostics[0]?.message ?? "",
      /Assigning global-object name 'missing' through a with fallback/u,
      source,
    );
  }
});

test("rejects a strict write to a with fallback binding", () => {
  // A strict all-miss PutValue throws ReferenceError instead of
  // creating a sloppy global, while the profile's fallback lowering
  // would initialize the hidden cell a runtime-owned name keeps, so the
  // strict write itself stays rejected.
  for (const source of [
    "with ({}) {\n" +
      '  const f = () => { "use strict"; console = 1; };\n' +
      "}",
    "with ({}) {\n" +
      '  function f() { "use strict"; [console] = [1]; }\n' +
      "}",
    "with ({}) {\n" +
      '  function f() { "use strict"; for (console of [1]) {} }\n' +
      "}",
    "with ({}) {\n  class C { f = (console = 1); }\n}",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-with-strict-write.ts",
    });
    assert.equal(result.diagnostics[0]?.code, "OSEO1001", source);
    assert.match(
      result.diagnostics[0]?.message ?? "",
      /Assigning with fallback binding 'console' in strict code/u,
      source,
    );
  }
  // The other runtime-owned call targets share the same residual
  // rejection, including a strict class heritage operand.
  for (const [name, source] of [
    [
      "setTimeout",
      "with ({}) {\n" +
        '  function f() { "use strict"; ({ t: setTimeout } = {}); }\n' +
        "}",
    ],
    [
      "clearTimeout",
      "with ({}) {\n" +
        '  function f() { "use strict"; for (clearTimeout in {}) {} }\n' +
        "}",
    ],
    [
      "setTimeout",
      "with ({}) {\n  class C extends (setTimeout = 1, Object) {}\n}",
    ],
  ] as const) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-with-strict-write.ts",
    });
    assert.equal(result.diagnostics[0]?.code, "OSEO1001", source);
    assert.match(
      result.diagnostics[0]?.message ?? "",
      new RegExp(`Assigning with fallback binding '${name}' in strict code`),
      source,
    );
  }
});

test("keeps strict read-first with fallback operations admitted", () => {
  // A strict compound assignment or update of a runtime-owned name reads
  // its hidden cell first and throws the same catchable ReferenceError
  // the lowering already produces, so it stays admitted.
  for (const source of [
    "with ({}) {\n" +
      '  function f() { "use strict"; try { console += 1; } catch (c) {} }\n' +
      "}",
    "with ({}) {\n" +
      '  function f() { "use strict"; try { console++; } catch (c) {} }\n' +
      "}",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "typeof-with-strict-read-first.ts",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.hir != null, source);
  }
});

test("lowers class heritage writes and deletes as strict code", () => {
  // A ClassDefinition is strict code in its entirety, so a failed Set or
  // delete in its heritage operand throws TypeError even inside sloppy
  // code, including a write through a with object or the global object.
  // Line 1 holds sloppy controls and line 2 holds only heritage code.
  // Line 3 follows the class in the same block, script, or function, so
  // its sloppy writes prove the strictness does not outlive the operand.
  for (const source of [
    "with ({}) { undefined = 0; }\n" +
      "with ({}) { class C extends (undefined = 1, Object) {}\n" +
      "  undefined = 2; }",
    "with (Object.freeze({ x: 0 })) { x = 2; }\n" +
      "with (Object.freeze({ x: 0 })) { class C extends (x = 1, Object) {}\n" +
      "  x = 3; }",
    "with ({}) { x += 1; }\n" +
      "with ({ x: 0 }) { class C extends (x &&= 1, x++, Object) {}\n" +
      "  x &&= 2; x++; }",
    "NaN = 0;\nclass C extends (NaN = 1, Object) {}\nNaN = 2;",
    "const o = Object.freeze({ x: 1 }); delete o.x; o.x = 2;\n" +
      "class C extends (delete o.x, o.x = 3, Object) {}\n" +
      "delete o.x; o.x = 4;",
    "function f(o) { o.x = 1;\n" +
      "  class C extends (o.x = 2, delete o.x, Object) {}\n" +
      "  o.x = 3; return delete o.x; }",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "class-heritage-strict.js",
    });
    assert.deepEqual(result.diagnostics, [], source);
    assert.ok(result.mir != null, source);
    const strictness = [
      ...result.mir.script.blocks,
      ...result.mir.functions.flatMap((functionValue) => functionValue.blocks),
    ].flatMap((block) =>
      block.operations.flatMap((operation) =>
        operation.kind === "property-set" ||
        operation.kind === "property-delete"
          ? [{ line: operation.range.start.line, strict: operation.strict }]
          : [],
      ),
    );
    const before = strictness.filter((write) => write.line === 1);
    const heritage = strictness.filter((write) => write.line === 2);
    const after = strictness.filter((write) => write.line === 3);
    assert.ok(before.length > 0, source);
    assert.ok(heritage.length > 0, source);
    assert.ok(after.length > 0, source);
    for (const write of [...before, ...after]) {
      assert.equal(write.strict, undefined, source);
    }
    for (const write of heritage) assert.equal(write.strict, true, source);
  }
});

test("keeps typeof beside unrelated with fallback assignments", () => {
  const result = compileSource(babelFrontend, {
    source:
      "let known = 1;\n" +
      "with ({}) {\n" +
      "  other = 1;\n" +
      "  known = 2;\n" +
      "  console.log(typeof missing, typeof known);\n" +
      "}\n",
    sourceId: "typeof-with-unrelated.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
});

test("keeps the lexical fallback for typeof through with", () => {
  const result = compileSource(babelFrontend, {
    source:
      "let shadowable = 1;\n" +
      "const environment = {};\n" +
      "with (environment) {\n" +
      "  console.log(typeof shadowable);\n" +
      "}\n",
    sourceId: "typeof-with-lexical.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(
    printHir(result.hir),
    /typeof with\[%b\d+\] shadowable fallback %b\d+\(shadowable\)/u,
  );
});

test("converts with statements to owned syntax", () => {
  const result = compileSource(babelFrontend, {
    source:
      'let value = "lexical";\n' +
      'const environment = { value: "object" };\n' +
      "with (environment) {\n" +
      '  value = value + "!";\n' +
      "}\n",
    sourceId: "with-statement.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null);
  assert.match(printHir(result.hir), /with \(%b\d+\(environment\)\)/u);
});

const unsupportedForms = [["property", "console.error(1);"]] as const;

for (const [name, source] of unsupportedForms) {
  test(`rejects unsupported ${name} syntax`, () => {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: `${name}.ts`,
    });
    assert.equal(result.diagnostics[0]?.code, "OSEO1001");
  });
}

test("rejects a static import as a Script grammar error", () => {
  const result = compileSource(babelFrontend, {
    source: 'import "fixture";',
    sourceId: "module.ts",
  });
  assert.equal(result.diagnostics[0]?.code, "OSEO0001");
  assert.equal(result.mir, undefined);
});

test("erases constructor type arguments", () => {
  const result = compileSource(babelFrontend, {
    source: [
      "function Box(value: number) { return value; }",
      "new Box<number>(1);",
    ].join(" "),
    sourceId: "constructor-type-arguments.ts",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
});

const lineTerminators = [
  ["LF", "\n"],
  ["CR", "\r"],
  ["CRLF", "\r\n"],
  ["line separator", "\u2028"],
  ["paragraph separator", "\u2029"],
] as const;

for (const [name, terminator] of lineTerminators) {
  test(`locates failures after ${name}`, () => {
    const result = babelFrontend.parse({
      source: `const value = 1;${terminator}@`,
      sourceId: "invalid.ts",
    });

    assert.deepEqual(result.diagnostics[0]?.range.start, {
      column: 1,
      line: 2,
    });
  });
}

test("records UTF-8 byte offsets after non-ASCII source", () => {
  const source = 'console.log("😀");\n@';
  const result = babelFrontend.parse({ source, sourceId: "unicode.ts" });
  const sourceOffset = source.indexOf("@");
  const byteOffset = new TextEncoder().encode(
    source.slice(0, sourceOffset),
  ).length;
  assert.equal(result.diagnostics[0]?.byteRange.start, byteOffset);
  assert.deepEqual(result.diagnostics[0]?.range.start, {
    column: 1,
    line: 2,
  });
});

test("converts large files without rescanning every source prefix", () => {
  const source = Array.from(
    { length: 4_000 },
    (_, index) => `console.log(${index});`,
  ).join("\n");
  const started = performance.now();
  const result = babelFrontend.parse({ source, sourceId: "large.ts" });
  const elapsed = performance.now() - started;
  assert.ok(result.parsed);
  assert.ok(elapsed < 1_500, `frontend conversion took ${elapsed} ms`);
});

test("indexes wide structured annotations once per pattern", () => {
  const sizes = [5_000, 15_000] as const;
  const observations = sizes.flatMap((size) => {
    const names = Array.from({ length: size }, (_, index) => `v${index}`);
    const values = names.map(() => "0");
    const cases = [
      [
        "array",
        `const [${names}]: ` +
          `[...[${names.map(() => "number")}]] = [${values}];`,
      ],
      [
        "object",
        `const {${names}}: {${names.map((name) => `${name}: number`)}} = ` +
          `{${names.map((name) => `${name}: 0`)}};`,
      ],
    ] as const;
    return cases.map(([name, source]) => {
      const started = performance.now();
      const result = babelFrontend.parse({
        source,
        sourceId: `wide-${name}-hints.ts`,
      });
      return {
        elapsed: performance.now() - started,
        name,
        result,
        size,
      };
    });
  });
  for (const { name, result, size } of observations) {
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.parsed);
    const statement = result.program?.body[0];
    assert.ok(statement != null && statement.kind === "binding-pattern");
    const pattern = statement.pattern;
    const leaves =
      name === "array" && pattern.kind === "array-binding-pattern"
        ? [pattern.elements[0]?.pattern, pattern.elements.at(-1)?.pattern]
        : name === "object" && pattern.kind === "object-binding-pattern"
          ? [pattern.properties[0]?.pattern, pattern.properties.at(-1)?.pattern]
          : [];
    assert.equal(leaves.length, 2);
    for (const leaf of leaves) {
      assert.ok(leaf != null && leaf.kind === "binding-identifier");
      assert.deepEqual(
        leaf.hints.map(({ name: hintName, provenance }) => ({
          name: hintName,
          provenance,
        })),
        [{ name: "number", provenance: "typescript" }],
        `${name} ${size}-leaf pattern lost an endpoint hint`,
      );
    }
  }
  for (const name of ["array", "object"] as const) {
    const small = observations.find(
      (observation) =>
        observation.name === name && observation.size === sizes[0],
    );
    const large = observations.find(
      (observation) =>
        observation.name === name && observation.size === sizes[1],
    );
    assert.ok(small != null && large != null);
    const ratio = large.elapsed / small.elapsed;
    assert.ok(ratio < 6, `${name} hint scaling ratio was ${ratio.toFixed(2)}`);
  }
});

test("retains strict PutValue after RHS deletes a with binding", () => {
  const source = `
const environment = { x: 0 };
with (environment) {
  (function () {
    "use strict";
    x = (delete environment.x, 1);
  })();
}
`;
  for (const specialization of ["disabled", "enabled"] as const) {
    const result = compileSource(
      babelFrontend,
      { source, sourceId: "with-strict-deleted-binding.js" },
      { specialization },
    );
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.hir != null);
    assert.ok(result.mir != null);
    assert.match(printHir(result.hir), /with\[[^\]]+\] x =/u);
    const mir = printMir(result.mir);
    assert.match(mir, /read \*missing intrinsic:x\*/u);
    assert.match(mir, /property-delete/u);
    assert.match(mir, /binary in/u);
  }
});

test("retains strict PutValue for with pattern and loop targets", () => {
  for (const body of [
    "[x] = [2];",
    "({ value: x } = { value: 2 });",
    "for (x of [2]) {}",
    "for (x in { a: 1 }) {}",
  ]) {
    for (const strict of [false, true]) {
      const source = `
let x = 0;
const target = { x: 1 };
const environment = new Proxy(target, {
  get(object, key, receiver) {
    if (key === Symbol.unscopables) {
      delete object.x;
      return undefined;
    }
    return Reflect.get(object, key, receiver);
  },
});
with (environment) {
  (function () {
    ${strict ? '"use strict";' : ""}
    ${body}
  })();
}
`;
      for (const specialization of ["disabled", "enabled"] as const) {
        const result = compileSource(
          babelFrontend,
          { source, sourceId: "with-strict-existing-target.js" },
          { specialization },
        );
        assert.deepEqual(result.diagnostics, [], body);
        assert.ok(result.mir != null);
        const mir = printMir(result.mir);
        const missing = /read \*missing intrinsic:x\*/u;
        if (strict) assert.match(mir, missing, body);
        else assert.doesNotMatch(mir, missing, body);
      }
    }
  }
});

test("tests a selected with binding again before its read", () => {
  // GetBindingValue repeats HasProperty on the object HasBinding selected,
  // so a binding gone in between reads undefined, or the strict missing
  // cell's ReferenceError, while a call keeps that object as `this`.
  const forms = { call: "x()", typeof: "typeof x", value: "x" };
  for (const [form, use] of Object.entries(forms)) {
    for (const strict of [false, true]) {
      const source =
        "function g(o, x) {\n" +
        "  with (o) {\n" +
        "    return (function () {\n" +
        (strict ? '      "use strict";\n' : "") +
        `      return ${use};\n` +
        "    })();\n" +
        "  }\n" +
        "}\n" +
        "g({ x: 1 }, 0);\n";
      for (const specialization of ["disabled", "enabled"] as const) {
        const mode = strict ? "strict" : "sloppy";
        const label = `${form} ${mode} ${specialization}`;
        const result = compileSource(
          babelFrontend,
          { source, sourceId: "with-get-binding-value.js" },
          { specialization },
        );
        assert.deepEqual(result.diagnostics, [], label);
        assert.ok(result.mir != null, label);
        const inner = result.mir.functions.find((item) =>
          item.blocks.some((block) =>
            block.operations.some(
              (operation) =>
                operation.kind === "read" &&
                operation.detail === "<with object>",
            ),
          ),
        );
        assert.ok(inner != null, label);
        const blocks = new Map(inner.blocks.map((block) => [block.id, block]));
        const operations = inner.blocks.flatMap((block) => block.operations);
        assert.ok(
          !operations.some((operation) => operation.kind.startsWith("guard-")),
          `${label}: no guard on the with read`,
        );
        const withObjects = new Set(
          operations
            .filter(
              (operation) =>
                operation.kind === "read" &&
                operation.detail === "<with object>",
            )
            .map((operation) => operation.id),
        );
        const tests = operations.filter(
          (operation) =>
            operation.kind === "binary" && operation.operator === "in",
        );
        assert.equal(tests.length, 2, `${label}: HasBinding, GetBindingValue`);
        const [hasBinding, getBindingValue] = tests;
        assert.ok(withObjects.has(hasBinding!.arguments[1] ?? -1), label);
        const selected = getBindingValue!.arguments[1]!;
        assert.ok(!withObjects.has(selected), `${label}: selected object`);
        const branch = inner.blocks.find(
          (block) =>
            block.terminator.kind === "branch" &&
            block.terminator.test === getBindingValue!.id,
        )?.terminator;
        assert.ok(branch?.kind === "branch", label);
        const present = blocks.get(branch.whenTrue)!.operations;
        assert.ok(
          present.some(
            (operation) =>
              operation.kind === "property-get" &&
              operation.arguments[0] === selected,
          ),
          `${label}: Get only after the second test`,
        );
        const missing = blocks
          .get(branch.whenFalse)!
          .operations.some(
            (operation) =>
              operation.kind === "read" &&
              operation.detail === "*missing intrinsic:x*",
          );
        assert.equal(missing, strict, `${label}: strict missing binding`);
        if (form !== "call") continue;
        const call = operations.find((operation) => operation.kind === "call");
        const receiver = call?.arguments[1];
        const join = inner.blocks.find((block) =>
          block.parameters?.includes(receiver ?? -1),
        );
        assert.ok(join != null, `${label}: call receiver join`);
        assert.ok(
          inner.blocks.some(
            (block) =>
              block.terminator.kind === "jump" &&
              block.terminator.target === join.id &&
              block.terminator.values?.[1] === selected,
          ),
          `${label}: the selected object stays the receiver`,
        );
      }
    }
  }
});

test("strict optional with calls return their tail call directly", () => {
  for (const specialization of ["disabled", "enabled"] as const) {
    for (const invocation of ["f?.(1)", "(f)?.(1)", "f(1)"]) {
      const source = `var o = {}; with (o) {
        (function () { "use strict"; return ${invocation}; })();
      }`;
      const compiled = compileSource(
        babelFrontend,
        { source, sourceId: "with-tail.js" },
        { specialization },
      );
      assert.deepEqual(compiled.diagnostics, []);
      assert.ok(compiled.mir != null);
      const bodies = compiled.mir.functions;
      const tails = bodies.flatMap((body) =>
        body.blocks.flatMap((block) =>
          block.operations
            .filter((op) => op.kind === "call" && op.tail === true)
            .map((call) => ({ body, block, call })),
        ),
      );
      assert.equal(tails.length, 1);
      const { body, block, call } = tails[0]!;
      assert.equal(block.terminator.kind, "return");
      assert.ok(block.terminator.kind === "return");
      assert.equal(block.terminator.value, call.id);
      const [callee, receiver] = call.arguments;
      const join = body.blocks.find(
        (candidate) =>
          candidate.parameters?.[0] === callee &&
          candidate.parameters?.[1] === receiver,
      );
      assert.ok(join != null);
      const incoming = body.blocks.flatMap((candidate) =>
        candidate.terminator.kind === "jump" &&
        candidate.terminator.target === join.id
          ? [candidate.terminator.values?.[1]]
          : [],
      );
      assert.equal(incoming.length, 2);
      const operations = body.blocks.flatMap(
        (candidate) => candidate.operations,
      );
      assert.ok(
        operations.some(
          (op) =>
            op.kind === "binary" &&
            op.operator === "in" &&
            op.arguments[1] === incoming[0],
        ),
      );
      assert.ok(
        operations.some(
          (op) =>
            op.id === incoming[1] &&
            op.kind === "constant" &&
            op.constant?.kind === "undefined",
        ),
      );
    }
  }
});

test("converts using declarations to disposing const bindings", () => {
  const result = compileSource(babelFrontend, {
    source:
      "async function f(r) {\n" +
      "  { using a = r, b = r; }\n" +
      "  await using c = r;\n" +
      "  for (using d of [r]) {}\n" +
      "  for (await using e of [r]) {}\n" +
      "  for (using g = r; ; ) break;\n" +
      "}\n",
    sourceId: "using.js",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.hir != null && result.mir != null);
  const hir = printHir(result.hir);
  assert.match(hir, /using %b\d+ a = /u);
  assert.match(hir, /using %b\d+ b = /u);
  assert.match(hir, /await using %b\d+ c = /u);
  assert.match(hir, /for \(using %b\d+ d of /u);
  assert.match(hir, /for \(await using %b\d+ e of /u);
  assert.match(hir, /for \(using %b\d+ g = /u);
  const mir = printMir(result.mir);
  for (const operation of [
    "dispose-scope-create",
    "dispose-scope-add",
    "dispose-scope-dispose",
    "dispose-scope-begin",
    "dispose-scope-awaiting",
    "dispose-scope-await-value",
    "dispose-scope-continue",
    "dispose-scope-result",
  ]) {
    assert.match(mir, new RegExp(operation, "u"));
  }
});

test("keeps using early errors as parse failures", () => {
  for (const source of [
    "using x = null;\n",
    "{ using x; }\n",
    "{ using {x} = {}; }\n",
    "for (using x in {}) {}\n",
    "function f() { await using x = null; }\n",
    "switch (0) { case 0: using x = null; }\n",
  ]) {
    const result = compileSource(babelFrontend, {
      source,
      sourceId: "using-error.js",
    });
    assert.ok(result.diagnostics.length > 0, source);
    assert.ok(
      result.diagnostics.every((diagnostic) => diagnostic.code === "OSEO0001"),
      source,
    );
  }
});
