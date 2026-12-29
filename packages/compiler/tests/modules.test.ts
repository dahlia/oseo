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
  buildModuleGraph,
  buildScriptRequests,
  compilePrivateFfiEntry,
  compileModuleGraph,
  createFfiModuleLoader,
  printHir,
  printMir,
  printModuleResolutionTrace,
  privateStringModuleId,
  linkModuleGraph,
} from "../src/index.ts";
import type {
  Diagnostic,
  ModuleFileObservation,
  ModuleManifestObservation,
  ModuleGraph,
  ModuleLoadResult,
  ModuleResolutionResult,
  ModuleResolutionTrace,
  PrivateIntrinsicRegistration,
  RegisteredPrivateIntrinsicModule,
  SourceRange,
  SyntaxExpression,
  SyntaxModule,
  SyntaxModuleSpecifier,
  SyntaxProgram,
} from "../src/index.ts";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

const diagnostic: Diagnostic = {
  byteRange: { end: 0, start: 0 },
  code: "OSEO1001",
  message: "Unsupported syntax.",
  range: {
    end: { column: 1, line: 1 },
    start: { column: 1, line: 1 },
  },
  sourceId: "fixture.ts",
};

const range: SourceRange = {
  end: { column: 2, line: 1 },
  start: { column: 1, line: 1 },
};

const moduleRange: SourceRange = {
  end: { column: 1, line: 1 },
  start: { column: 1, line: 1 },
};

test("private calls resolve aliases and respect shadowing", async () => {
  const sourceId = "file:///runtime/entry.ts";
  const byteRange = { start: 12, end: 22 };
  const identifier = (name: string): SyntaxExpression => ({
    kind: "identifier",
    name,
    range,
  });
  const call: SyntaxExpression = {
    kind: "call",
    range,
    byteRange,
    target: { kind: "name", name: "read", range },
    arguments: [identifier("text"), { kind: "number", range, value: 0 }],
  };
  const registration: RegisteredPrivateIntrinsicModule = {
    canonicalId: privateStringModuleId,
    trustedImporters: [sourceId],
  };
  const loader = createFfiModuleLoader(
    new Map([
      [
        sourceId,
        {
          diagnostics: [],
          source: { sourceId, source: "", sourceHash: "entry" },
        },
      ],
    ]),
    [],
    registration,
  );
  const compile = async (
    parameters: readonly string[],
    authorized: PrivateIntrinsicRegistration = registration,
  ) => {
    const loaded = await buildModuleGraph(
      {
        parseModule: () => ({
          parsed: true,
          sourceId,
          diagnostics: [],
          module: {
            ...testModule(sourceId, ""),
            imports: [
              {
                importedName: "codeUnitAt",
                localName: "read",
                range,
                byteRange,
                specifier: { value: privateStringModuleId, range, byteRange },
              },
            ],
            exports: [
              {
                kind: "local",
                localName: "entry",
                exportedName: "entry",
                range,
              },
            ],
            body: [
              {
                kind: "function",
                name: "entry",
                range,
                strict: true,
                returnHints: [],
                parameters: parameters.map((name) => ({
                  name,
                  range,
                  hints: [],
                })),
                body: [{ kind: "return", range, expression: call }],
              },
            ],
          },
        }),
      },
      loader,
      {
        resolve: async (_, specifier) => ({
          canonicalId: specifier.value,
          diagnostics: [],
        }),
      },
      sourceId,
    );
    assert.ok(loaded.graph);
    return compilePrivateFfiEntry(
      loaded.graph,
      [],
      new Map([["12:22", "read"]]),
      {
        privateIntrinsicModule: authorized,
      },
    );
  };
  const direct = await compile(["text"]);
  assert.deepEqual(direct.diagnostics, []);
  assert.ok(direct.hir && direct.mir);
  assert.match(printHir(direct.hir), /private-intrinsic codeUnitAt\(/u);
  const operations = direct.mir.functions[0]?.blocks.flatMap(
    (block) => block.operations,
  );
  const operation = operations?.find((op) => op.kind === "call");
  assert.deepEqual(operation?.target, {
    kind: "private-intrinsic",
    name: "codeUnitAt",
  });
  assert.equal(operation?.tail, undefined);
  assert.ok(
    operations?.some(
      (op) => op.kind === "check-status" && op.arguments[0] === operation?.id,
    ),
  );

  // The graph admitted the import, but the entry's runtime authorizes less.
  const others = { ...registration, trustedImporters: ["file:///other.ts"] };
  // Trust granted by another module does not extend to this one.
  const elsewhere = {
    ...registration,
    canonicalId: "oseo:private/other",
  } as const;
  for (const authorized of [[], others, [others], [others, elsewhere]]) {
    // eslint-disable-next-line no-await-in-loop -- Each refusal is independent.
    const refused = await compile(["text"], authorized);
    assert.equal(refused.mir, undefined);
    assert.equal(refused.diagnostics[0]?.code, "OSEO1001");
    assert.equal(
      refused.diagnostics[0]?.message,
      "Unregistered private intrinsic import.",
    );
  }

  const shadowed = await compile(["text", "read"]);
  assert.deepEqual(shadowed.diagnostics, []);
  assert.equal(
    shadowed.mir?.functions[0]?.blocks
      .flatMap((block) => block.operations)
      .find((op) => op.kind === "call")?.target?.kind,
    "dynamic",
  );
});

function testModule(sourceId: string, source: string): SyntaxModule {
  return {
    body: [],
    exports: [],
    imports:
      source === ""
        ? []
        : source.split(",").map((value) => ({
            byteRange: { end: value.length, start: 0 },
            importedName: undefined,
            localName: undefined,
            range: moduleRange,
            specifier: {
              byteRange: { end: value.length, start: 0 },
              range: moduleRange,
              value,
            },
          })),
    kind: "module",
    range: moduleRange,
    sourceId,
    varNames: [],
  };
}

test("ordinary sources cannot occupy the private string ID", async () => {
  const sourceId = "file:///app/entry.mjs";
  const specifier = {
    value: privateStringModuleId,
    range,
    byteRange: { start: 0, end: privateStringModuleId.length },
  };
  const compile = (dynamic: boolean) =>
    buildModuleGraph(
      {
        parseModule: (input) => ({
          diagnostics: [],
          parsed: true,
          sourceId: input.sourceId,
          module:
            input.sourceId !== sourceId
              ? testModule(input.sourceId, "")
              : dynamic
                ? {
                    ...testModule(sourceId, ""),
                    importCalls: [{ kind: "import-call", range, specifier }],
                  }
                : testModule(sourceId, privateStringModuleId),
        }),
      },
      {
        load: (id) =>
          Promise.resolve({
            diagnostics: [],
            source: { sourceId: id, source: "", sourceHash: id },
          }),
      },
      {
        resolve: async (_, site) => ({
          canonicalId: site.value,
          diagnostics: [],
        }),
      },
      sourceId,
    );
  for (const result of await Promise.all([compile(false), compile(true)])) {
    assert.equal(result.graph, undefined);
    assert.equal(result.diagnostics[0]?.sourceId, sourceId);
    assert.equal(result.diagnostics[0]?.code, "OSEO1001");
    assert.match(
      result.diagnostics[0]?.message ?? "",
      /Module absent from the closed source snapshot/u,
    );
  }
});

test("rejects a JSON entry with its own source diagnostic", async () => {
  const entryId = "file:///app/data.json";
  const result = await buildModuleGraph(
    {
      parseModule() {
        assert.fail("A JSON entry must not reach the JavaScript frontend.");
      },
    },
    {
      load(canonicalId) {
        return Promise.resolve({
          diagnostics: [],
          source: {
            kind: "json",
            source: '{"answer":262}',
            sourceHash: "json-entry",
            sourceId: canonicalId,
          },
        });
      },
    },
    {
      resolve() {
        assert.fail("A JSON entry must not resolve an import request.");
      },
    },
    entryId,
  );
  assert.equal(result.graph, undefined);
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.diagnostics[0]?.code, "OSEO2001");
  assert.equal(
    result.diagnostics[0]?.message,
    "A JSON module cannot be the entry module.",
  );
  assert.equal(result.diagnostics[0]?.sourceId, entryId);
  assert.deepEqual(result.diagnostics[0]?.range, moduleRange);
  assert.deepEqual(result.diagnostics[0]?.byteRange, { start: 0, end: 0 });
});

test("deduplicates module instances across cycles and aliases", async () => {
  const sources = new Map([
    ["file:///app/a.js", "./main.js"],
    ["file:///app/main.js", "./a.js,././a.js"],
  ]);
  const result = await buildModuleGraph(
    {
      parseModule(input) {
        return {
          diagnostics: [],
          module: testModule(input.sourceId, input.source),
          parsed: true,
          sourceId: input.sourceId,
        };
      },
    },
    {
      load(canonicalId) {
        const source = sources.get(canonicalId);
        return Promise.resolve(
          source == null
            ? { diagnostics: [diagnostic] }
            : {
                diagnostics: [],
                source: {
                  source,
                  sourceHash: `hash:${source}`,
                  sourceId: canonicalId,
                },
              },
        );
      },
    },
    {
      async resolve(importerId, specifier) {
        return {
          canonicalId: new URL(specifier.value, importerId).href,
          diagnostics: [],
        };
      },
    },
    "file:///app/main.js",
  );
  assert.deepEqual(
    result.graph?.modules.map((module) => ({
      dependencies: module.dependencies.map((item) => item.canonicalId),
      id: module.canonicalId,
      sourceHash: module.sourceHash,
    })),
    [
      {
        dependencies: ["file:///app/a.js"],
        id: "file:///app/main.js",
        sourceHash: "hash:./a.js,././a.js",
      },
      {
        dependencies: ["file:///app/main.js"],
        id: "file:///app/a.js",
        sourceHash: "hash:./main.js",
      },
    ],
  );
});

test("keeps dependency order and canonical parser identity", async () => {
  const seenSourceIds: string[] = [];
  const seenReferrers: (string | undefined)[] = [];
  const result = await buildModuleGraph(
    {
      parseModule(input) {
        seenSourceIds.push(input.sourceId);
        const syntax = testModule(input.sourceId, "");
        return {
          diagnostics: [],
          module:
            input.source === "entry"
              ? {
                  ...syntax,
                  exports: [
                    {
                      exportedName: "value",
                      importedName: "value",
                      kind: "indirect",
                      range: moduleRange,
                      specifier: graphSpecifier("./first.js", 5),
                    },
                  ],
                  imports: [
                    {
                      byteRange: { end: 31, start: 20 },
                      importedName: undefined,
                      localName: undefined,
                      range: moduleRange,
                      specifier: graphSpecifier("./second.js", 20),
                    },
                  ],
                }
              : syntax,
          parsed: true,
          sourceId: input.sourceId,
        };
      },
    },
    {
      load(canonicalId, referrer) {
        seenReferrers.push(
          referrer == null
            ? undefined
            : `${referrer.importerId}:${referrer.specifier.value}`,
        );
        return Promise.resolve({
          diagnostics: [],
          source: {
            source: canonicalId.endsWith("entry.js") ? "entry" : "leaf",
            sourceHash: canonicalId,
            sourceId: "loader-alias",
          },
        });
      },
    },
    {
      async resolve(importerId, sourceSpecifier) {
        return {
          canonicalId: new URL(sourceSpecifier.value, importerId).href,
          diagnostics: [],
        };
      },
    },
    "file:///app/entry.js",
  );
  assert.deepEqual(
    result.graph?.modules[0]?.dependencies.map((item) => item.canonicalId),
    ["file:///app/first.js", "file:///app/second.js"],
  );
  assert.deepEqual(seenSourceIds, [
    "file:///app/entry.js",
    "file:///app/first.js",
    "file:///app/second.js",
  ]);
  assert.deepEqual(seenReferrers, [
    undefined,
    "file:///app/entry.js:./first.js",
    "file:///app/entry.js:./second.js",
  ]);
});

test("keeps module loader failures as owned graph diagnostics", async () => {
  const result = await buildModuleGraph(
    { parseModule: () => ({ diagnostics: [], parsed: false, sourceId: "x" }) },
    {
      load: () => Promise.resolve({ diagnostics: [diagnostic] }),
    },
    { resolve: async () => ({ diagnostics: [] }) },
    "file:///missing.js",
  );
  assert.equal(result.graph, undefined);
  assert.deepEqual(result.diagnostics, [diagnostic]);
});

function graphSpecifier(value: string, start: number): SyntaxModuleSpecifier {
  return {
    byteRange: { end: start + value.length, start },
    range: moduleRange,
    value,
  };
}

test("links live cells, namespaces, cycles, and evaluation order", () => {
  const fromA = graphSpecifier("./a.js", 0);
  const fromB = graphSpecifier("./b.js", 0);
  const a = {
    canonicalId: "file:///a.js",
    dependencies: [{ canonicalId: "file:///b.js", specifier: fromB }],
    resolutions: [{ canonicalId: "file:///b.js", specifier: fromB }],
    sourceHash: "a",
    syntax: {
      ...testModule("file:///a.js", ""),
      exports: [
        {
          exportedName: "value",
          kind: "local" as const,
          localName: "value",
          range: moduleRange,
        },
        {
          exportedName: "beta",
          kind: "local" as const,
          localName: "beta",
          range: moduleRange,
        },
      ],
      imports: [
        {
          byteRange: fromB.byteRange,
          importedName: undefined,
          localName: undefined,
          range: moduleRange,
          specifier: fromB,
        },
      ],
    },
  };
  const b = {
    canonicalId: "file:///b.js",
    dependencies: [{ canonicalId: "file:///a.js", specifier: fromA }],
    resolutions: [{ canonicalId: "file:///a.js", specifier: fromA }],
    sourceHash: "b",
    syntax: {
      ...testModule("file:///b.js", ""),
      exports: [
        {
          exportedName: "forwarded",
          importedName: "value",
          kind: "indirect" as const,
          range: moduleRange,
          specifier: fromA,
        },
        { kind: "star" as const, range: moduleRange, specifier: fromA },
      ],
      imports: [
        {
          byteRange: fromA.byteRange,
          importedName: "value",
          localName: "alias",
          range: moduleRange,
          specifier: fromA,
        },
        {
          byteRange: fromA.byteRange,
          importedName: "*",
          localName: "namespace",
          namespace: true as const,
          range: moduleRange,
          specifier: fromA,
        },
      ],
    },
  };
  const result = linkModuleGraph({
    entryId: "file:///b.js",
    kind: "module-graph",
    modules: [b, a],
  });
  assert.equal(result.diagnostics.length, 0);
  const linkedA = result.graph?.modules.find(
    (module) => module.canonicalId === "file:///a.js",
  );
  const linkedB = result.graph?.modules.find(
    (module) => module.canonicalId === "file:///b.js",
  );
  const valueCell = linkedA?.exports.find(
    (entry) => entry.exportedName === "value",
  )?.cellId;
  assert.equal(
    linkedB?.imports.find((entry) => entry.localName === "alias")?.cellId,
    valueCell,
  );
  assert.equal(
    linkedB?.exports.find((entry) => entry.exportedName === "forwarded")
      ?.cellId,
    valueCell,
  );
  assert.deepEqual(linkedA?.namespaceNames, ["beta", "value"]);
  assert.deepEqual(linkedB?.namespaceNames, ["beta", "forwarded", "value"]);
  assert.deepEqual(result.graph?.components, [
    {
      cyclic: true,
      id: 0,
      moduleIds: ["file:///a.js", "file:///b.js"],
    },
  ]);
  assert.deepEqual(result.graph?.evaluationOrder, [
    "file:///a.js",
    "file:///b.js",
  ]);
});

const cyclicModuleNode = (
  canonicalId: string,
  dependencies: readonly {
    readonly canonicalId: string;
    readonly specifier: SyntaxModuleSpecifier;
  }[],
) => ({
  canonicalId,
  dependencies,
  resolutions: dependencies,
  sourceHash: canonicalId,
  syntax: testModule(canonicalId, ""),
});

test("preserves dependency order within a cyclic component", () => {
  const fromA = graphSpecifier("./a.js", 0);
  const fromB = graphSpecifier("./b.js", 0);
  const fromC = graphSpecifier("./c.js", 10);
  const a = cyclicModuleNode("file:///a.js", [
    { canonicalId: "file:///b.js", specifier: fromB },
    { canonicalId: "file:///c.js", specifier: fromC },
  ]);
  const b = cyclicModuleNode("file:///b.js", [
    { canonicalId: "file:///a.js", specifier: fromA },
  ]);
  const c = cyclicModuleNode("file:///c.js", [
    { canonicalId: "file:///a.js", specifier: fromA },
  ]);
  const result = linkModuleGraph({
    entryId: a.canonicalId,
    kind: "module-graph",
    modules: [a, b, c],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.graph?.components[0]?.moduleIds, [
    "file:///b.js",
    "file:///c.js",
    "file:///a.js",
  ]);
  assert.deepEqual(result.graph?.evaluationOrder, [
    "file:///b.js",
    "file:///c.js",
    "file:///a.js",
  ]);
});

test("links deep module graphs without using the host stack", () => {
  const moduleCount = 5_000;
  const modules = Array.from({ length: moduleCount }, (_, index) => {
    const canonicalId = `file:///${index}.js`;
    const dependencyId =
      index + 1 < moduleCount ? `file:///${index + 1}.js` : undefined;
    const specifier =
      dependencyId == null ? undefined : graphSpecifier(`./${index + 1}.js`, 0);
    const dependencies =
      dependencyId == null || specifier == null
        ? []
        : [{ canonicalId: dependencyId, specifier }];
    return {
      canonicalId,
      dependencies,
      resolutions: dependencies,
      sourceHash: String(index),
      syntax: testModule(canonicalId, ""),
    };
  });
  const result = linkModuleGraph({
    entryId: modules[0]!.canonicalId,
    kind: "module-graph",
    modules,
  });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.graph?.components.length, moduleCount);
  assert.equal(result.graph?.evaluationOrder.length, moduleCount);
  assert.equal(result.graph?.evaluationOrder[0], modules.at(-1)?.canonicalId);
  assert.equal(result.graph?.evaluationOrder.at(-1), modules[0]?.canonicalId);
});

test("reports ambiguous star exports only when a binding requests them", () => {
  const left = graphSpecifier("./left.js", 0);
  const right = graphSpecifier("./right.js", 10);
  const root = graphSpecifier("./root.js", 0);
  const leaf = (canonicalId: string, localName: string) => ({
    canonicalId,
    dependencies: [],
    resolutions: [],
    sourceHash: localName,
    syntax: {
      ...testModule(canonicalId, ""),
      exports: [
        {
          exportedName: "shared",
          kind: "local" as const,
          localName,
          range: moduleRange,
        },
      ],
    },
  });
  const graph: ModuleGraph = {
    entryId: "file:///consumer.js",
    kind: "module-graph",
    modules: [
      {
        canonicalId: "file:///consumer.js",
        dependencies: [{ canonicalId: "file:///root.js", specifier: root }],
        resolutions: [{ canonicalId: "file:///root.js", specifier: root }],
        sourceHash: "consumer",
        syntax: {
          ...testModule("file:///consumer.js", ""),
          imports: [
            {
              byteRange: root.byteRange,
              importedName: "shared",
              localName: "shared",
              range: moduleRange,
              specifier: root,
            },
          ],
        },
      },
      {
        canonicalId: "file:///root.js",
        dependencies: [
          { canonicalId: "file:///left.js", specifier: left },
          { canonicalId: "file:///right.js", specifier: right },
        ],
        resolutions: [
          { canonicalId: "file:///left.js", specifier: left },
          { canonicalId: "file:///right.js", specifier: right },
        ],
        sourceHash: "root",
        syntax: {
          ...testModule("file:///root.js", ""),
          exports: [
            { kind: "star", range: moduleRange, specifier: left },
            { kind: "star", range: moduleRange, specifier: right },
          ],
        },
      },
      leaf("file:///left.js", "leftShared"),
      leaf("file:///right.js", "rightShared"),
    ],
  };
  const result = linkModuleGraph(graph);
  assert.equal(result.graph, undefined);
  assert.match(result.diagnostics[0]?.message ?? "", /ambiguous/u);
});

test("lowers linked modules through shared live binding identities", () => {
  const dependencySpecifier = graphSpecifier("./dependency.js", 0);
  const dependency = {
    canonicalId: "file:///dependency.js",
    dependencies: [],
    resolutions: [],
    sourceHash: "dependency",
    syntax: {
      ...testModule("file:///dependency.js", ""),
      body: [
        {
          byteRange: { end: 22, start: 0 },
          hint: undefined,
          initializer: { kind: "number" as const, range, value: 41 },
          kind: "let" as const,
          name: "answer",
          range,
        },
      ],
      exports: [
        {
          exportedName: "answer",
          kind: "local" as const,
          localName: "answer",
          range,
        },
      ],
    },
  };
  const entry = {
    canonicalId: "file:///entry.js",
    dependencies: [
      {
        canonicalId: dependency.canonicalId,
        specifier: dependencySpecifier,
      },
    ],
    resolutions: [
      {
        canonicalId: dependency.canonicalId,
        specifier: dependencySpecifier,
      },
    ],
    sourceHash: "entry",
    syntax: {
      ...testModule("file:///entry.js", ""),
      body: [
        {
          byteRange: { end: 40, start: 20 },
          expression: {
            arguments: [{ kind: "identifier" as const, name: "value", range }],
            kind: "call" as const,
            range,
            target: { kind: "console-log" as const, range },
          },
          kind: "expression" as const,
          range,
        },
        {
          expression: {
            kind: "binding-set" as const,
            name: "value",
            range,
            value: { kind: "number" as const, range, value: 42 },
          },
          kind: "expression" as const,
          range,
        },
        {
          expression: {
            kind: "destructuring-set" as const,
            pattern: {
              elements: [
                {
                  pattern: {
                    hints: [],
                    kind: "binding-identifier" as const,
                    name: "value",
                    range,
                  },
                  range,
                },
              ],
              kind: "array-binding-pattern" as const,
              range,
            },
            range,
            value: {
              elements: [{ kind: "number" as const, range, value: 43 }],
              kind: "array" as const,
              range,
            },
          },
          kind: "expression" as const,
          range,
        },
      ],
      imports: [
        {
          byteRange: dependencySpecifier.byteRange,
          importedName: "answer",
          localName: "value",
          range,
          specifier: dependencySpecifier,
        },
      ],
      exports: [
        {
          exportedName: "value",
          kind: "local" as const,
          localName: "value",
          range,
        },
      ],
    },
  };
  const result = compileModuleGraph({
    entryId: entry.canonicalId,
    kind: "module-graph",
    modules: [entry, dependency],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  assert.deepEqual(result.mir.globalBindings, [{ id: 0, name: "answer" }]);
  const text = printMir(result.mir);
  assert.ok(text.indexOf("initialize answer") < text.indexOf("read value"));
  assert.match(text, /initialize %b0 answer/u);
  const operations = [...result.mir.functions, result.mir.script]
    .flatMap((functionValue) => functionValue.blocks)
    .flatMap((block) => block.operations);
  const importedRead = operations.find(
    (operation) =>
      operation.kind === "read" && operation.detail.includes("value"),
  );
  assert.equal(importedRead?.bindingId, 0);
  assert.equal(importedRead?.range.sourceId, entry.canonicalId);
  const importedWrites = operations.filter(
    (operation) =>
      operation.kind === "write" && operation.detail.includes("value"),
  );
  assert.equal(importedWrites.length, 2);
  assert.ok(
    importedWrites.every(
      (operation) =>
        operation.bindingId === 0 &&
        operation.importedBinding === true &&
        operation.range.sourceId === entry.canonicalId,
    ),
  );
  const dependencyInitialize = operations.find(
    (operation) => operation.kind === "initialize" && operation.bindingId === 0,
  );
  assert.equal(dependencyInitialize?.range.sourceId, dependency.canonicalId);
  assert.equal(result.graph?.modules[0]?.exports[0]?.cellId, 0);
});

test("creates one live namespace binding for imports and re-exports", () => {
  const specifier = graphSpecifier("./values.js", 0);
  const values = {
    canonicalId: "file:///values.js",
    dependencies: [],
    resolutions: [],
    sourceHash: "values",
    syntax: {
      ...testModule("file:///values.js", ""),
      body: [
        {
          hint: undefined,
          initializer: { kind: "number" as const, range, value: 1 },
          kind: "let" as const,
          name: "zeta",
          range,
        },
        {
          hint: undefined,
          initializer: { kind: "number" as const, range, value: 2 },
          kind: "const" as const,
          name: "alpha",
          range,
        },
      ],
      exports: [
        {
          exportedName: "zeta",
          kind: "local" as const,
          localName: "zeta",
          range,
        },
        {
          exportedName: "alpha",
          kind: "local" as const,
          localName: "alpha",
          range,
        },
      ],
    },
  };
  const imports = ["first", "second"].map((localName) => ({
    byteRange: specifier.byteRange,
    importedName: "*",
    localName,
    namespace: true as const,
    range,
    specifier,
  }));
  const entry = {
    canonicalId: "file:///namespace.js",
    dependencies: [{ canonicalId: values.canonicalId, specifier }],
    resolutions: [{ canonicalId: values.canonicalId, specifier }],
    sourceHash: "namespace",
    syntax: {
      ...testModule("file:///namespace.js", ""),
      body: [],
      exports: [
        {
          exportedName: "namespace",
          kind: "local" as const,
          localName: "first",
          range,
        },
      ],
      imports,
    },
  };
  const result = compileModuleGraph({
    entryId: entry.canonicalId,
    kind: "module-graph",
    modules: [entry, values],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  const operations = result.mir.script.blocks.flatMap(
    (block) => block.operations,
  );
  const namespaces = operations.filter(
    (operation) => operation.kind === "module-namespace-create",
  );
  assert.equal(namespaces.length, 1);
  assert.deepEqual(namespaces[0]?.namespaceNames, ["alpha", "zeta"]);
  assert.deepEqual(namespaces[0]?.namespaceBindingIds, [1, 0]);
  assert.equal(
    result.mir.globalBindings.filter((binding) =>
      binding.name.startsWith("*namespace:"),
    ).length,
    1,
  );
  const linkedEntry = result.graph?.modules.find(
    (module) => module.canonicalId === entry.canonicalId,
  );
  assert.equal(
    linkedEntry?.exports.find(
      (exported) => exported.exportedName === "namespace",
    )?.cellId,
    linkedEntry?.imports.find((imported) => imported.localName === "first")
      ?.cellId,
  );
});

test("schedules async module cycles through traced continuations", () => {
  const canonicalId = "file:///cycle.js";
  const specifier = graphSpecifier("./cycle.js", 0);
  const module = {
    canonicalId,
    dependencies: [{ canonicalId, specifier }],
    resolutions: [{ canonicalId, specifier }],
    sourceHash: "cycle",
    syntax: {
      ...testModule(canonicalId, ""),
      body: [
        {
          expression: {
            argument: { kind: "number" as const, range, value: 0 },
            kind: "await" as const,
            range,
          },
          kind: "expression" as const,
          range,
        },
      ],
      imports: [
        {
          byteRange: specifier.byteRange,
          importedName: undefined,
          localName: undefined,
          range,
          specifier,
        },
      ],
    },
  };
  const result = compileModuleGraph({
    entryId: canonicalId,
    kind: "module-graph",
    modules: [module],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  const continuation = result.mir.functions.find(
    (functionValue) => functionValue.name === `*module:${canonicalId}*`,
  );
  assert.equal(continuation?.asyncFunction, true);
  assert.ok(
    continuation?.blocks.some(
      (block) =>
        block.terminator.kind === "generator-yield" &&
        block.terminator.awaited === true,
    ),
  );
});

function forOfStatement(awaited: boolean) {
  return {
    ...includePropertiesWhen(() => {
      if (!awaited) return undefined;
      return { awaited: true as const };
    }),
    body: { body: [], kind: "block" as const, range },
    iterable: { elements: [], kind: "array" as const, range },
    kind: "for-of" as const,
    range,
    target: {
      declarationKind: "const" as const,
      hint: undefined,
      kind: "declaration" as const,
      name: "item",
      range,
    },
  };
}

function selfCyclicModule(
  name: string,
  body: readonly SyntaxModule["body"][number][],
) {
  const canonicalId = `file:///${name}.js`;
  const specifier = graphSpecifier(`./${name}.js`, 0);
  return compileModuleGraph({
    entryId: canonicalId,
    kind: "module-graph",
    modules: [
      {
        canonicalId,
        dependencies: [{ canonicalId, specifier }],
        resolutions: [{ canonicalId, specifier }],
        sourceHash: name,
        syntax: {
          ...testModule(canonicalId, ""),
          body,
          imports: [
            {
              byteRange: specifier.byteRange,
              importedName: undefined,
              localName: undefined,
              range,
              specifier,
            },
          ],
        },
      },
    ],
  });
}

// A `for await` head is asynchronous module evaluation wherever it appears
// in the module body, and its step checkpoints use the module frame.
test("schedules asynchronous cycles reached through for-await", () => {
  const nested = [
    ["direct", forOfStatement(true)],
    ["block", { body: [forOfStatement(true)], kind: "block" as const, range }],
    [
      "switch",
      {
        cases: [{ body: [forOfStatement(true)], range }],
        discriminant: { kind: "number" as const, range, value: 0 },
        kind: "switch" as const,
        range,
      },
    ],
    [
      "labeled",
      {
        body: forOfStatement(true),
        kind: "labeled" as const,
        label: "outer",
        range,
      },
    ],
  ] as const;
  for (const [name, statement] of nested) {
    const result = selfCyclicModule(`for-await-cycle-${name}`, [statement]);
    assert.deepEqual(result.diagnostics, [], name);
    assert.ok(result.mir != null, name);
    const continuation = result.mir.functions.find((functionValue) =>
      functionValue.name.includes(`for-await-cycle-${name}`),
    );
    assert.equal(continuation?.asyncFunction, true, name);
    assert.ok(
      continuation?.blocks.some(
        (block) =>
          block.terminator.kind === "generator-yield" &&
          block.terminator.awaited === true,
      ),
      name,
    );
  }
});

// A synchronous head keeps the module synchronous, so the same cycle links.
test("keeps a synchronous for-of module cycle admitted", () => {
  const result = selfCyclicModule("for-of-cycle", [forOfStatement(false)]);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
});

test("suspends await in object-rest assignment member targets", () => {
  const canonicalId = "file:///object-rest-await.js";
  const module = {
    canonicalId,
    dependencies: [],
    resolutions: [],
    sourceHash: "object-rest-await",
    syntax: {
      ...testModule(canonicalId, ""),
      body: [
        {
          expression: {
            kind: "destructuring-set" as const,
            pattern: {
              kind: "object-binding-pattern" as const,
              properties: [],
              range,
              rest: {
                key: {
                  argument: { kind: "string" as const, range, value: "key" },
                  kind: "await" as const,
                  range,
                },
                kind: "assignment-member" as const,
                object: { kind: "object" as const, properties: [], range },
                range,
              },
            },
            range,
            value: { kind: "object" as const, properties: [], range },
          },
          kind: "expression" as const,
          range,
        },
      ],
    },
  };
  const result = compileModuleGraph({
    entryId: canonicalId,
    kind: "module-graph",
    modules: [module],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  assert.ok(result.mir.functions.some((value) => value.asyncFunction));
});

const moduleFunctionReturning = (value: number) => ({
  body: [
    {
      expression: { kind: "number" as const, range, value },
      kind: "return" as const,
      range,
    },
  ],
  kind: "function" as const,
  name: "f",
  parameters: [],
  range,
  returnHints: [],
});

test("rejects duplicate top-level function declarations in a module", () => {
  // A module's top-level function declarations are LexicallyDeclaredNames,
  // unlike a Script's or a FunctionBody's own top level, which treats them
  // as hoistable, var-like declarations any later declaration of the same
  // name freely replaces.
  const canonicalId = "file:///duplicate-function.js";
  const module = {
    canonicalId,
    dependencies: [],
    resolutions: [],
    sourceHash: "duplicate-function",
    syntax: {
      ...testModule(canonicalId, ""),
      body: [moduleFunctionReturning(1), moduleFunctionReturning(2)],
    },
  };
  const result = compileModuleGraph({
    entryId: canonicalId,
    kind: "module-graph",
    modules: [module],
  });
  assert.equal(result.mir, undefined);
  assert.match(
    result.diagnostics[0]?.message ?? "",
    /Duplicate declaration 'f'/u,
  );
});

test("suspends pattern await nested in expression containers", () => {
  const patternAwait = {
    kind: "destructuring-set" as const,
    pattern: {
      elements: [
        {
          pattern: {
            key: {
              argument: { kind: "string" as const, range, value: "key" },
              kind: "await" as const,
              range,
            },
            kind: "assignment-member" as const,
            object: { kind: "object" as const, properties: [], range },
            range,
          },
          range,
        },
      ],
      kind: "array-binding-pattern" as const,
      range,
    },
    range,
    value: { elements: [], kind: "array" as const, range },
  };
  const expressions = [
    {
      kind: "logical" as const,
      left: { kind: "boolean" as const, range, value: true },
      operator: "&&" as const,
      range,
      right: patternAwait,
    },
    {
      alternate: { kind: "number" as const, range, value: 0 },
      consequent: patternAwait,
      kind: "conditional" as const,
      range,
      test: { kind: "boolean" as const, range, value: true },
    },
    {
      elements: [{ argument: patternAwait, kind: "spread" as const, range }],
      kind: "array" as const,
      range,
    },
  ];
  for (const [index, expression] of expressions.entries()) {
    const canonicalId = `file:///nested-pattern-await-${index}.js`;
    const module = {
      canonicalId,
      dependencies: [],
      resolutions: [],
      sourceHash: `nested-pattern-await-${index}`,
      syntax: {
        ...testModule(canonicalId, ""),
        body: [{ expression, kind: "expression" as const, range }],
      },
    };
    const result = compileModuleGraph({
      entryId: canonicalId,
      kind: "module-graph",
      modules: [module],
    });
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.mir != null);
    assert.ok(result.mir.functions.some((value) => value.asyncFunction));
  }
});

test("suspends await in a top-level catch binding pattern", () => {
  const canonicalId = "file:///catch-pattern-await.js";
  const module = {
    canonicalId,
    dependencies: [],
    resolutions: [],
    sourceHash: "catch-pattern-await",
    syntax: {
      ...testModule(canonicalId, ""),
      body: [
        {
          block: { body: [], kind: "block" as const, range },
          finalizer: undefined,
          handler: {
            body: { body: [], kind: "block" as const, range },
            pattern: {
              kind: "object-binding-pattern" as const,
              properties: [
                {
                  key: {
                    argument: {
                      kind: "string" as const,
                      range,
                      value: "key",
                    },
                    kind: "await" as const,
                    range,
                  },
                  pattern: {
                    hints: [],
                    kind: "binding-identifier" as const,
                    name: "value",
                    range,
                  },
                  range,
                },
              ],
              range,
            },
            range,
          },
          kind: "try" as const,
          range,
        },
      ],
    },
  };
  const result = compileModuleGraph({
    entryId: canonicalId,
    kind: "module-graph",
    modules: [module],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  assert.ok(result.mir.functions.some((value) => value.asyncFunction));
});

test("suspends await in top-level binding-pattern keys", () => {
  const canonicalId = "file:///binding-pattern-await.js";
  const module = {
    canonicalId,
    dependencies: [],
    resolutions: [],
    sourceHash: "binding-pattern-await",
    syntax: {
      ...testModule(canonicalId, ""),
      body: [
        {
          declarationKind: "const" as const,
          initializer: { kind: "object" as const, properties: [], range },
          kind: "binding-pattern" as const,
          mode: "declare" as const,
          pattern: {
            kind: "object-binding-pattern" as const,
            properties: [
              {
                key: {
                  argument: { kind: "string" as const, range, value: "key" },
                  kind: "await" as const,
                  range,
                },
                pattern: {
                  hints: [],
                  kind: "binding-identifier" as const,
                  name: "value",
                  range,
                },
                range,
              },
            ],
            range,
          },
          range,
        },
      ],
    },
  };
  const result = compileModuleGraph({
    entryId: canonicalId,
    kind: "module-graph",
    modules: [module],
  });
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.mir != null);
  assert.ok(result.mir.functions.some((value) => value.asyncFunction));
});

/** One request in a trace fixture. Its index fixes where it is located. */
interface TraceRequest {
  readonly attribute?: string;
  readonly kind?: "export" | "import-call";
  /** Import this name, so that linking checks it. */
  readonly name?: string;
  readonly value: string;
}

interface TraceFixture {
  /** Milliseconds that resolving a specifier takes, by specifier. */
  readonly delays?: Readonly<Record<string, number>>;
  /** Load results that replace the fixture's own source. */
  readonly loads?: Readonly<Record<string, ModuleLoadResult>>;
  readonly modules: Readonly<Record<string, readonly TraceRequest[]>>;
  /** Modules that the frontend rejects. */
  readonly rejected?: readonly string[];
  /** Results that replace plain URL resolution, by specifier. */
  readonly resolutions?: Readonly<Record<string, ModuleResolutionResult>>;
}

function traceSpecifier(
  request: TraceRequest,
  index: number,
): SyntaxModuleSpecifier {
  const start = index * 100;
  const byteRange = { end: start + request.value.length, start };
  const location = {
    end: { column: request.value.length + 1, line: index + 1 },
    start: { column: 1, line: index + 1 },
  };
  return {
    byteRange,
    range: location,
    value: request.value,
    ...includePropertiesWhen(() =>
      request.attribute == null
        ? undefined
        : {
            attributes: [
              {
                byteRange,
                key: "type",
                range: location,
                value: request.attribute,
              },
            ],
          },
    ),
  };
}

function traceImportCalls(requests: readonly TraceRequest[]) {
  return requests.flatMap((request, index) => {
    if (request.kind !== "import-call") return [];
    const specifier = traceSpecifier(request, index);
    return [
      { kind: "import-call" as const, range: specifier.range, specifier },
    ];
  });
}

function traceModule(
  sourceId: string,
  requests: readonly TraceRequest[],
): SyntaxModule {
  const located = requests.map((request, index) => ({
    request,
    specifier: traceSpecifier(request, index),
  }));
  return {
    ...testModule(sourceId, ""),
    exports: located
      .filter(({ request }) => request.kind === "export")
      .map(({ specifier }) => ({
        kind: "star",
        range: specifier.range,
        specifier,
      })),
    importCalls: traceImportCalls(requests),
    imports: located
      .filter(({ request }) => request.kind == null)
      .map(({ request, specifier }) => ({
        byteRange: specifier.byteRange,
        importedName: request.name,
        localName: request.name,
        range: specifier.range,
        specifier,
      })),
  };
}

function hostDiagnostic(
  sourceId: string,
  specifier: SyntaxModuleSpecifier | undefined,
  message: string,
): Diagnostic {
  return {
    byteRange: specifier?.byteRange ?? { end: 0, start: 0 },
    code: "OSEO3001",
    message,
    range: specifier?.range ?? moduleRange,
    sourceId,
  };
}

function traceHost(fixture: TraceFixture) {
  let pending = 0;
  const resolved: string[] = [];
  return {
    frontend: {
      parseModule({ sourceId }: { readonly sourceId: string }) {
        const rejected = fixture.rejected?.includes(sourceId) === true;
        return {
          diagnostics: rejected
            ? [{ ...diagnostic, message: "Rejected source.", sourceId }]
            : [],
          parsed: !rejected,
          sourceId,
          ...includePropertiesWhen(() =>
            rejected
              ? undefined
              : {
                  module: traceModule(
                    sourceId,
                    fixture.modules[sourceId] ?? [],
                  ),
                },
          ),
        };
      },
    },
    loader: {
      async load(canonicalId: string): Promise<ModuleLoadResult> {
        return (
          fixture.loads?.[canonicalId] ?? {
            diagnostics: [],
            source: {
              source: "",
              sourceHash: `hash:${canonicalId}`,
              sourceId: canonicalId,
            },
          }
        );
      },
    },
    resolved,
    resolver: {
      activeConditions: ["oseo", "import", "custom", "import"],
      async resolve(
        importerId: string,
        specifier: SyntaxModuleSpecifier,
      ): Promise<ModuleResolutionResult> {
        pending += 1;
        assert.equal(pending, 1, "requests must resolve one at a time");
        const delay = fixture.delays?.[specifier.value] ?? 0;
        await new Promise((resolve) => setTimeout(resolve, delay));
        pending -= 1;
        resolved.push(`${importerId} ${specifier.value}`);
        return (
          fixture.resolutions?.[specifier.value] ?? {
            canonicalId: new URL(specifier.value, importerId).href,
            diagnostics: [],
          }
        );
      },
    },
  };
}

const traceEntry = "file:///app/main.js";

function buildTrace(fixture: TraceFixture) {
  const { frontend, loader, resolver } = traceHost(fixture);
  return buildModuleGraph(frontend, loader, resolver, traceEntry);
}

function requestRows(trace: ModuleResolutionTrace) {
  return trace.requests.map((request) => [
    request.referrer.id.slice("file:///app/".length),
    request.specifier,
    request.edgeKind,
    request.outcome,
    request.visit,
  ]);
}

const widgetRoot = "file:///store/widget@1/node_modules/widget";
const widgetObservation = {
  format: "esm",
  manifests: [
    {
      canonicalUrl: `${widgetRoot}/package.json`,
      digest: "sha256:01",
      name: "widget",
      observedUrl: "file:///app/node_modules/widget/package.json",
      outcome: "read",
      version: "1.0.0",
    },
    {
      canonicalUrl: `${widgetRoot}/esm/package.json`,
      digest: "sha256:02",
      observedUrl: "file:///app/node_modules/widget/esm/package.json",
      outcome: "read",
    },
  ],
  package: {
    manifestUrl: `${widgetRoot}/package.json`,
    name: "widget",
    requestedName: "alias",
    rootUrl: widgetRoot,
    version: "1.0.0",
  },
  scopeManifestUrl: `${widgetRoot}/esm/package.json`,
  selectedUrl: "file:///app/node_modules/widget/esm/index.js",
  selection: [
    {
      key: ".",
      manifestUrl: `${widgetRoot}/package.json`,
      map: "exports",
      path: ["import", 0],
    },
  ],
} as const satisfies ModuleFileObservation;
const widgetId = `${widgetRoot}/esm/index.js`;

test("awaits resolution in order and traces every request", async () => {
  const fixture: TraceFixture = {
    loads: {
      [widgetId]: {
        diagnostics: [],
        observation: { format: "esm", sourceDigest: "sha256:03" },
        source: { source: "", sourceHash: "widget", sourceId: widgetId },
      },
    },
    modules: {
      "file:///app/a.js": [{ value: "./main.js" }],
      "file:///app/lazy.js": [{ value: "./b.js" }],
      [traceEntry]: [
        { value: "./a.js" },
        { value: "././a.js" },
        { kind: "import-call", value: "./lazy.js" },
        { kind: "export", value: "./b.js" },
        { value: "./a.js" },
        { value: "alias" },
      ],
    },
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: widgetObservation,
      },
    },
  };
  const slowFirst = { "./a.js": 12, "././a.js": 8, "./lazy.js": 4 };
  const { frontend, loader, resolved, resolver } = traceHost({
    ...fixture,
    delays: slowFirst,
  });
  const result = await buildModuleGraph(
    frontend,
    loader,
    resolver,
    traceEntry,
    {
      root: {
        observation: { selectedUrl: "file:///link/main.js" },
        writtenPath: "../link/main.js",
      },
    },
  );
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(resolved, [
    "file:///app/main.js ./a.js",
    "file:///app/main.js ././a.js",
    "file:///app/main.js ./lazy.js",
    "file:///app/main.js ./b.js",
    "file:///app/main.js ./a.js",
    "file:///app/main.js alias",
    "file:///app/a.js ./main.js",
    "file:///app/lazy.js ./b.js",
  ]);
  const { trace } = result;
  assert.equal(trace.kind, "module-resolution-trace");
  assert.equal(trace.version, 1);
  assert.deepEqual(trace.conditions, {
    active: ["custom", "import", "oseo"],
    unconditional: "default",
  });
  assert.deepEqual(trace.roots, [
    {
      canonicalId: traceEntry,
      kind: "module",
      selectedUrl: "file:///link/main.js",
      writtenPath: "../link/main.js",
    },
  ]);
  assert.deepEqual(requestRows(trace), [
    ["main.js", "./a.js", "evaluation", "resolved", 1],
    ["main.js", "././a.js", "evaluation", "resolved", 1],
    ["main.js", "./lazy.js", "discovery", "resolved", 4],
    ["main.js", "./b.js", "evaluation", "resolved", 2],
    ["main.js", "./a.js", "evaluation", "resolved", 1],
    ["main.js", "alias", "evaluation", "resolved", 3],
    ["a.js", "./main.js", "evaluation", "resolved", 0],
    ["lazy.js", "./b.js", "evaluation", "resolved", 2],
  ]);
  // Graph request indices agree with the trace while nothing has failed.
  assert.deepEqual(
    result.graph?.requests?.map((request) => request.specifier.value),
    trace.requests.map((request) => request.specifier),
  );
  assert.deepEqual(
    trace.visits.map((visit) => [visit.canonicalId, visit.outcome]),
    [
      [traceEntry, "parsed"],
      ["file:///app/a.js", "parsed"],
      ["file:///app/b.js", "parsed"],
      [widgetId, "parsed"],
      ["file:///app/lazy.js", "parsed"],
    ],
  );
  // The nested scope stays apart from the package's root manifest.
  assert.deepEqual(trace.visits[3], {
    canonicalId: widgetId,
    format: "esm",
    index: 3,
    kind: "file",
    outcome: "parsed",
    package: 0,
    scope: { manifest: 1, url: `${widgetRoot}/esm/package.json` },
    sourceDigest: "sha256:03",
    sourceHash: "widget",
  });
  assert.deepEqual(trace.packages, [
    {
      index: 0,
      manifest: { manifest: 0, url: `${widgetRoot}/package.json` },
      name: "widget",
      rootUrl: widgetRoot,
      version: "1.0.0",
    },
  ]);
  assert.deepEqual(
    trace.manifests,
    widgetObservation.manifests.map((manifest, index) => ({
      ...manifest,
      index,
    })),
  );
  const { requestedPackage, selectedUrl, selection } = trace.requests[5]!;
  assert.deepEqual(
    { requestedPackage, selectedUrl, selection },
    {
      requestedPackage: "alias",
      selectedUrl: widgetObservation.selectedUrl,
      selection: widgetObservation.selection,
    },
  );
  assert.deepEqual(trace.failures, []);

  // Neither timing nor a host's property order reaches the printed trace.
  const reordered = await buildTrace({
    ...fixture,
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        // SAFETY: Reversing the entries keeps every field and value.
        observation: Object.fromEntries(
          Object.entries(widgetObservation).toReversed(),
        ) as ModuleFileObservation,
      },
    },
  });
  const immediate = await buildTrace(fixture);
  const text = printModuleResolutionTrace(immediate.trace);
  assert.equal(printModuleResolutionTrace(reordered.trace), text);
  assert.deepEqual(JSON.parse(text), immediate.trace);
  assert.deepEqual(immediate.trace.requests, trace.requests);
});

test("keeps earlier observations when discovery fails", async () => {
  const missing = traceSpecifier({ value: "./target.js" }, 1);
  const target = "file:///app/target.js";
  const manifest = {
    observedUrl: "file:///app/node_modules/other/package.json",
    outcome: "missing",
  } as const;
  const modules = {
    [traceEntry]: [{ value: "alias" }, { value: "./target.js" }],
  };
  const stages: readonly {
    readonly fixture: Partial<TraceFixture>;
    readonly message: string;
    readonly outcome: string;
    readonly sourceId: string;
    readonly stage: string;
    readonly visit?: string;
  }[] = [
    {
      fixture: {
        modules: {
          [traceEntry]: [
            { value: "alias" },
            { attribute: "css", value: "./target.js" },
          ],
        },
      },
      message: "Unsupported static import attribute.",
      outcome: "invalid-attributes",
      sourceId: traceEntry,
      stage: "attributes",
    },
    {
      fixture: {
        resolutions: {
          "./target.js": {
            diagnostics: [
              hostDiagnostic(traceEntry, missing, "Cannot resolve."),
            ],
            observation: { manifests: [manifest] },
          },
        },
      },
      message: "Cannot resolve.",
      outcome: "unresolved",
      sourceId: traceEntry,
      stage: "resolution",
    },
    {
      fixture: {
        loads: {
          [target]: {
            diagnostics: [hostDiagnostic(traceEntry, missing, "Cannot read.")],
          },
        },
      },
      message: "Cannot read.",
      outcome: "resolved",
      sourceId: traceEntry,
      stage: "loading",
      visit: "load-failed",
    },
    {
      fixture: { rejected: [target] },
      message: "Rejected source.",
      outcome: "resolved",
      sourceId: target,
      stage: "parsing",
      visit: "parse-failed",
    },
  ];
  for (const { fixture, stage, ...expected } of stages) {
    // eslint-disable-next-line no-await-in-loop -- Each stage is independent.
    const result = await buildTrace({
      modules,
      ...fixture,
      resolutions: {
        alias: {
          canonicalId: widgetId,
          diagnostics: [],
          observation: widgetObservation,
        },
        ...fixture.resolutions,
      },
    });
    assert.equal(result.graph, undefined, stage);
    assert.equal(result.diagnostics.length, 1, stage);
    const failure = result.diagnostics[0]!;
    assert.equal(failure.message, expected.message, stage);
    assert.equal(failure.sourceId, expected.sourceId, stage);
    if (expected.sourceId === traceEntry) {
      assert.deepEqual(failure.byteRange, missing.byteRange, stage);
      assert.deepEqual(failure.range, missing.range, stage);
    }
    // Neither end of the edge is in a package and the host said no more.
    assert.equal(failure.packageProvenance, undefined, stage);
    const { trace } = result;
    assert.deepEqual(trace.packages[0]?.rootUrl, widgetRoot, stage);
    assert.equal(trace.requests[0]?.outcome, "resolved", stage);
    assert.equal(trace.requests[1]?.outcome, expected.outcome, stage);
    const visit = trace.visits.find((value) => value.canonicalId === target);
    assert.equal(visit?.outcome, expected.visit, stage);
    assert.deepEqual(
      trace.failures,
      [
        {
          diagnostic: failure,
          request: 1,
          ...includePropertiesWhen(() =>
            visit == null ? undefined : { visit: visit.index },
          ),
        },
      ],
      stage,
    );
    assert.equal(trace.failures[0]?.diagnostic, failure, stage);
    if (stage === "resolution") {
      assert.deepEqual(trace.requests[1]?.manifests, [2]);
      assert.deepEqual(trace.manifests[2], { ...manifest, index: 2 });
    }
  }
});

test("reports a failed package module once with its first path", async () => {
  const result = await buildTrace({
    modules: {
      "file:///app/a.js": [{ value: "alias" }],
      [traceEntry]: [
        { value: "./a.js" },
        { value: "alias" },
        { kind: "import-call", value: "alias" },
      ],
    },
    rejected: [widgetId],
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: widgetObservation,
      },
    },
  });
  assert.equal(result.graph, undefined);
  assert.equal(result.diagnostics.length, 1);
  const { message, packageProvenance, sourceId } = result.diagnostics[0]!;
  assert.deepEqual([message, sourceId], ["Rejected source.", widgetId]);
  assert.deepEqual(packageProvenance, {
    classification: { category: "language", reason: "parse" },
    importerChain: [
      {
        byteRange: { end: 6, start: 0 },
        edgeKind: "evaluation",
        range: { end: { column: 7, line: 1 }, start: { column: 1, line: 1 } },
        referrer: { id: traceEntry, kind: "module" },
        specifier: "./a.js",
      },
      {
        byteRange: { end: 5, start: 0 },
        edgeKind: "evaluation",
        range: { end: { column: 6, line: 1 }, start: { column: 1, line: 1 } },
        referrer: { id: "file:///app/a.js", kind: "module" },
        specifier: "alias",
      },
    ],
    package: widgetObservation.package,
    selection: widgetObservation.selection,
  });
  // Every request that reached the module points at its one failed visit.
  const visit = result.trace.visits.find(
    (value) => value.canonicalId === widgetId,
  );
  assert.equal(visit?.outcome, "parse-failed");
  assert.deepEqual(
    result.trace.requests
      .filter((request) => request.specifier === "alias")
      .map((request) => request.visit),
    [visit.index, visit.index, visit.index],
  );
  assert.equal(result.trace.failures.length, 1);
});

test("completes a host classification with the graph's facts", async () => {
  const classification = {
    category: "convention",
    reason: "require-only",
  } as const;
  const blocked = {
    ...hostDiagnostic(
      widgetId,
      traceSpecifier({ value: "peer" }, 0),
      "Blocked.",
    ),
    packageProvenance: { classification },
  };
  const result = await buildTrace({
    modules: {
      [traceEntry]: [{ value: "alias" }],
      [widgetId]: [{ value: "peer" }],
    },
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: widgetObservation,
      },
      peer: {
        diagnostics: [blocked],
        observation: { package: { requestedName: "peer" } },
      },
    },
  });
  const provenance = result.diagnostics[0]?.packageProvenance;
  assert.deepEqual(provenance?.classification, classification);
  assert.deepEqual(provenance?.package, { requestedName: "peer" });
  assert.deepEqual(provenance?.importerPackage, widgetObservation.package);
  assert.deepEqual(provenance?.selection, []);
  assert.deepEqual(
    provenance?.importerChain?.map((site) => site.specifier),
    ["alias", "peer"],
  );
  // A package that was never found has a name but no instance.
  assert.equal(result.trace.requests[1]?.requestedPackage, "peer");
  assert.equal(result.trace.requests[1]?.package, undefined);

  const local = await buildTrace({
    loads: { [traceEntry]: { diagnostics: [blocked] } },
    modules: {},
  });
  assert.deepEqual(local.diagnostics[0]?.packageProvenance, {
    classification,
    importerChain: [],
    selection: [],
  });
});

test("keeps a Script apart from a module with its identity", async () => {
  const program: SyntaxProgram = {
    body: [],
    importCalls: traceImportCalls([
      { kind: "import-call", value: "./main.js" },
      { kind: "import-call", value: "./gone.js" },
    ]),
    kind: "program",
    range: moduleRange,
    sourceId: "main.js",
  };
  const root = {
    observation: { ...widgetObservation, sourceDigest: "sha256:04" },
    writtenPath: "main.js",
  };
  const { frontend, loader, resolver } = traceHost({
    loads: { "file:///app/gone.js": { diagnostics: [diagnostic] } },
    modules: { [traceEntry]: [{ value: "./gone.js" }] },
  });
  const result = await buildScriptRequests(frontend, loader, resolver, [
    { canonicalId: traceEntry, program, root },
  ]);
  assert.equal(result.closure, undefined);
  const { trace } = result;
  assert.equal(trace.roots.length, 1);
  assert.equal(trace.roots[0]?.kind, "script");
  assert.equal(trace.roots[0]?.package, 0);
  assert.equal(trace.roots[0]?.sourceDigest, "sha256:04");
  assert.deepEqual(
    trace.requests.map((request) => [
      request.referrer.kind,
      request.specifier,
      request.visit,
    ]),
    [
      ["script", "./main.js", 0],
      ["script", "./gone.js", 1],
      ["module", "./gone.js", 1],
    ],
  );
  // The Script's package says nothing about the module's.
  assert.equal(trace.visits[0]?.package, undefined);
  assert.equal(trace.visits[0]?.sourceDigest, undefined);
  // The module reached the target first, and its chain starts at the Script.
  assert.equal(trace.failures[0]?.request, 2);
  assert.equal(result.diagnostics[0]?.packageProvenance, undefined);

  const direct = traceHost({
    loads: { [traceEntry]: { diagnostics: [diagnostic] } },
    modules: {},
  });
  const failed = await buildScriptRequests(
    direct.frontend,
    direct.loader,
    direct.resolver,
    [{ canonicalId: traceEntry, program, root }],
  );
  const provenance = failed.diagnostics[0]?.packageProvenance;
  assert.deepEqual(provenance?.importerPackage, widgetObservation.package);
  assert.deepEqual(
    provenance?.importerChain?.map((site) => [
      site.referrer.kind,
      site.edgeKind,
      site.specifier,
    ]),
    [["script", "discovery", "./main.js"]],
  );
});

test("keeps discovery evidence for a later link failure", async () => {
  const result = await buildTrace({
    modules: {
      "file:///app/a.js": [{ name: "absent", value: "alias" }],
      [traceEntry]: [{ value: "./a.js" }],
    },
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: widgetObservation,
      },
    },
  });
  assert.ok(result.graph);
  assert.equal(result.trace.packages.length, 1);
  const linked = linkModuleGraph(result.graph);
  assert.equal(linked.graph, undefined);
  assert.equal(linked.diagnostics.length, 1);
  const { message, notes, packageProvenance } = linked.diagnostics[0]!;
  assert.equal(message, "Module has no export 'absent'.");
  assert.equal(notes, undefined);
  assert.deepEqual(packageProvenance?.classification, {
    category: "language",
    reason: "link",
  });
  assert.deepEqual(packageProvenance?.package, widgetObservation.package);
  assert.equal(packageProvenance?.importerPackage, undefined);
  assert.deepEqual(packageProvenance?.selection, widgetObservation.selection);
  assert.deepEqual(
    packageProvenance?.importerChain?.map((site) => site.specifier),
    ["./a.js", "alias"],
  );
});

test("rejects contradictory observations in either order", async () => {
  const plain = { canonicalId: widgetId, diagnostics: [] };
  const conflicts: readonly (readonly [string, ModuleFileObservation])[] = [
    ["format", { format: "commonjs" }],
    ["scopeManifestUrl", { scopeManifestUrl: "file:///other/package.json" }],
    ["package rootUrl", { package: { rootUrl: "file:///other" } }],
    ["package version", { package: { rootUrl: widgetRoot, version: "2.0.0" } }],
    [
      "manifest digest",
      {
        manifests: [{ ...widgetObservation.manifests[0], digest: "sha256:ff" }],
      },
    ],
    [
      "manifest version",
      {
        manifests: [{ ...widgetObservation.manifests[0], version: "2.0.0" }],
      },
    ],
    [
      // Another symlinked path to the same canonical manifest.
      "manifest digest",
      {
        manifests: [
          {
            ...widgetObservation.manifests[0],
            digest: "sha256:ff",
            observedUrl: "file:///app/node_modules/alias/package.json",
          },
        ],
      },
    ],
  ];
  const modules = { [traceEntry]: [{ value: "first" }, { value: "second" }] };
  for (const [field, observation] of conflicts) {
    for (const pair of [
      [widgetObservation, observation],
      [observation, widgetObservation],
    ] as const) {
      // eslint-disable-next-line no-await-in-loop -- Cases are independent.
      const result = await buildTrace({
        modules,
        resolutions: {
          first: { ...plain, observation: pair[0] },
          second: { ...plain, observation: pair[1] },
        },
      });
      assert.equal(result.graph, undefined, field);
      assert.equal(result.diagnostics.length, 1, field);
      const [failure] = result.diagnostics;
      assert.equal(
        failure?.message,
        `The host reported a contradictory ${field} in one build.`,
      );
      assert.deepEqual(failure?.byteRange, { end: 106, start: 100 }, field);
      assert.equal(
        failure?.packageProvenance?.classification.reason,
        "contradictory-observation",
      );
      assert.deepEqual(
        result.trace.requests.map((request) => request.outcome),
        ["resolved", "refused"],
        field,
      );
    }
  }

  // The loader contradicts the resolver about the same module.
  const loaded = await buildTrace({
    loads: {
      [widgetId]: {
        diagnostics: [],
        observation: { format: "json", sourceDigest: "sha256:03" },
        source: { source: "", sourceHash: "widget", sourceId: widgetId },
      },
    },
    modules,
    resolutions: {
      first: { ...plain, observation: widgetObservation },
      second: { ...plain, observation: widgetObservation },
    },
  });
  assert.equal(loaded.graph, undefined);
  assert.equal(loaded.diagnostics.length, 1);
  assert.equal(loaded.trace.visits.at(-1)?.outcome, "load-failed");
  // The contradiction leaves the other facts from the load in the trace.
  assert.equal(loaded.trace.visits.at(-1)?.format, "esm");
  assert.equal(loaded.trace.visits.at(-1)?.sourceDigest, "sha256:03");

  // A lookup may name the package of a file first reached by its path.
  const assigned = await buildTrace({
    modules,
    resolutions: {
      first: plain,
      second: { ...plain, observation: widgetObservation },
    },
  });
  assert.deepEqual(assigned.diagnostics, []);
  assert.equal(assigned.trace.visits.at(-1)?.package, 0);
});

test("compares every manifest fact that a build establishes", async () => {
  const manifest = widgetObservation.manifests[0];
  const { digest: _, ...undigested } = manifest;
  const changed = { ...manifest, digest: "sha256:ff" };
  const alias = "file:///app/node_modules/alias/package.json";
  const plain = { canonicalId: widgetId, diagnostics: [] };
  const buildManifests = (
    ...observations: readonly (readonly ModuleManifestObservation[])[]
  ) =>
    buildTrace({
      modules: {
        [traceEntry]: observations.map((_manifests, index) => ({
          value: `m${index}`,
        })),
      },
      resolutions: Object.fromEntries(
        observations.map((manifests, index) => [
          `m${index}`,
          { ...plain, observation: { manifests } },
        ]),
      ),
    });
  const message =
    "The host reported a contradictory manifest digest in one build.";

  // An incomplete first lookup does not hide a later disagreement.
  const late = await buildManifests([undigested], [manifest], [changed]);
  assert.deepEqual(
    late.diagnostics.map((failure) => failure.message),
    [message],
  );
  assert.deepEqual(late.trace.manifests, [{ ...manifest, index: 0 }]);

  // Two lookups in one observation are compared with each other.
  for (const observedUrl of [manifest.observedUrl, alias]) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const single = await buildManifests([
      manifest,
      { ...changed, observedUrl },
    ]);
    assert.deepEqual(
      single.diagnostics.map((failure) => failure.message),
      [message],
    );
  }

  // Aliases that agree keep their own records.
  const agreeing = await buildManifests([
    manifest,
    { ...manifest, observedUrl: alias },
  ]);
  assert.deepEqual(agreeing.diagnostics, []);
  assert.deepEqual(
    agreeing.trace.manifests.map(({ observedUrl }) => observedUrl),
    [manifest.observedUrl, alias],
  );
});

test("adds a package learned after its module failed", async () => {
  const workspace = "file:///app/workspace.js";
  const { format: _, ...observation } = widgetObservation;
  const result = await buildTrace({
    modules: {
      "file:///app/consumer.js": [{ value: "alias" }],
      [traceEntry]: [{ value: "./workspace.js" }, { value: "./consumer.js" }],
    },
    rejected: [workspace],
    resolutions: {
      alias: { canonicalId: workspace, diagnostics: [], observation },
    },
  });
  assert.equal(result.graph, undefined);
  assert.equal(result.diagnostics.length, 1);
  const provenance = result.diagnostics[0]?.packageProvenance;
  // The path that failed did not request the package by name.
  const { requestedName: _name, ...instance } = widgetObservation.package;
  assert.deepEqual(provenance?.package, instance);
  assert.deepEqual(provenance?.selection, []);
  assert.deepEqual(
    provenance?.importerChain?.map((site) => site.specifier),
    ["./workspace.js"],
  );
  assert.equal(result.trace.failures[0]?.diagnostic, result.diagnostics[0]);
});

function contradictory(field: string): readonly string[] {
  return [`The host reported a contradictory ${field} in one build.`];
}

test("compares a package with its manifest and its partial facts", async () => {
  const [manifest] = widgetObservation.manifests;
  const plain = { canonicalId: widgetId, diagnostics: [] };
  const single = await buildTrace({
    modules: { [traceEntry]: [{ value: "first" }] },
    resolutions: {
      first: {
        ...plain,
        observation: {
          manifests: [{ ...manifest, version: "2.0.0" }],
          package: widgetObservation.package,
        },
      },
    },
  });
  assert.deepEqual(
    single.diagnostics.map(({ message }) => message),
    contradictory("package version"),
  );
  const reversed = await buildTrace({
    modules: { [traceEntry]: [{ value: "first" }, { value: "second" }] },
    resolutions: {
      first: { ...plain, observation: { package: widgetObservation.package } },
      second: {
        ...plain,
        observation: { manifests: [{ ...manifest, version: "2.0.0" }] },
      },
    },
  });
  assert.deepEqual(
    reversed.diagnostics.map(({ message }) => message),
    contradictory("manifest version"),
  );

  // Only the resolver names the instance, and only the loader its version.
  const other = "file:///store/widget@1/node_modules/widget/other.js";
  const rooted = { package: { rootUrl: widgetRoot } };
  const versioned = { package: { version: "1.0.0" } };
  for (const [resolved, loaded] of [
    [rooted, versioned],
    [versioned, rooted],
  ] as const) {
    for (const reverse of [false, true]) {
      const requests = [{ value: "partial" }, { value: "complete" }];
      // eslint-disable-next-line no-await-in-loop -- Cases are independent.
      const result = await buildTrace({
        loads: {
          [widgetId]: {
            diagnostics: [],
            observation: loaded,
            source: { source: "", sourceHash: "widget", sourceId: widgetId },
          },
        },
        modules: {
          [traceEntry]: reverse ? requests.toReversed() : requests,
        },
        resolutions: {
          complete: {
            canonicalId: other,
            diagnostics: [],
            observation: {
              package: { rootUrl: widgetRoot, version: "2.0.0" },
            },
          },
          partial: { ...plain, observation: resolved },
        },
      });
      assert.equal(result.graph, undefined);
      assert.deepEqual(
        result.diagnostics.map(({ message }) => message),
        contradictory("package version"),
      );
    }
  }
});

test("keeps a Script's package for a later link failure", async () => {
  const target = "file:///app/target.js";
  const { frontend, loader, resolver } = traceHost({ modules: {} });
  const program: SyntaxProgram = {
    body: [],
    importCalls: traceImportCalls([
      { kind: "import-call", value: "./target.js" },
    ]),
    kind: "program",
    range: moduleRange,
    sourceId: "script.js",
  };
  const duplicate = {
    exportedName: "value",
    kind: "local",
    localName: "value",
    range: moduleRange,
  } as const;
  const { diagnostics, graph } = await buildModuleGraph(
    {
      parseModule(input) {
        const parsed = frontend.parseModule(input);
        return input.sourceId === target && parsed.module != null
          ? {
              ...parsed,
              module: { ...parsed.module, exports: [duplicate, duplicate] },
            }
          : parsed;
      },
    },
    loader,
    resolver,
    traceEntry,
    {
      scripts: [
        {
          canonicalId: "file:///app/script.js",
          program,
          root: { observation: widgetObservation, writtenPath: "script.js" },
        },
      ],
    },
  );
  assert.deepEqual(diagnostics, []);
  assert.ok(graph);
  const provenance = linkModuleGraph(graph).diagnostics[0]?.packageProvenance;
  assert.equal(provenance?.classification.reason, "link");
  assert.deepEqual(provenance?.importerPackage, widgetObservation.package);
  assert.equal(provenance?.package, undefined);
  assert.deepEqual(
    provenance?.importerChain?.map((site) => site.referrer.kind),
    ["script"],
  );
});

/** Resolve two requests to the given modules through the given URLs. */
function buildSelections(
  targets: readonly string[],
  selected: readonly string[],
) {
  return buildTrace({
    modules: { [traceEntry]: [{ value: "first" }, { value: "second" }] },
    resolutions: Object.fromEntries(
      ["first", "second"].map((name, index) => [
        name,
        {
          canonicalId: targets[index]!,
          diagnostics: [],
          observation: { selectedUrl: selected[index]! },
        },
      ]),
    ),
  });
}

test("rejects one selected URL with two canonical modules", async () => {
  const selectedUrl = "file:///app/link.js";
  const other = "file:///store/other.js";
  for (const targets of [
    [widgetId, other],
    [other, widgetId],
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildSelections(targets, [selectedUrl, selectedUrl]);
    assert.equal(result.graph, undefined);
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      contradictory("canonicalId"),
    );
  }
  // Two paths may still lead to one module.
  const aliased = await buildSelections(
    [widgetId, widgetId],
    [selectedUrl, "file:///app/other-link.js"],
  );
  assert.deepEqual(aliased.diagnostics, []);
});

test("shares one package record between partial observations", async () => {
  const sibling = `${widgetRoot}/sibling.js`;
  const rooted = { package: { rootUrl: widgetRoot } };
  const versioned = { package: { version: "1.0.0" } };
  for (const [resolved, loaded] of [
    [rooted, versioned],
    [versioned, rooted],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildTrace({
      loads: {
        [widgetId]: {
          diagnostics: [],
          observation: loaded,
          source: { source: "", sourceHash: "widget", sourceId: widgetId },
        },
      },
      modules: { [traceEntry]: [{ value: "alias" }] },
      resolutions: {
        alias: {
          canonicalId: widgetId,
          diagnostics: [],
          observation: resolved,
        },
      },
    });
    assert.deepEqual(result.trace.packages, [
      { index: 0, rootUrl: widgetRoot, version: "1.0.0" },
    ]);
    assert.equal(result.trace.requests[0]?.package, 0);
    assert.equal(result.trace.visits.at(-1)?.package, 0);
  }

  // Another module of the instance names it after the first one failed.
  const failed = await buildTrace({
    modules: { [traceEntry]: [{ value: "first" }, { value: "second" }] },
    rejected: [widgetId],
    resolutions: {
      first: { canonicalId: widgetId, diagnostics: [], observation: rooted },
      second: {
        canonicalId: sibling,
        diagnostics: [],
        observation: { package: widgetObservation.package },
      },
    },
  });
  const { requestedName: _, ...instance } = widgetObservation.package;
  assert.deepEqual(
    failed.diagnostics.map((failure) => failure.packageProvenance?.package),
    [instance],
  );
});

test("completes a package from its manifest and its loader", async () => {
  const [manifest] = widgetObservation.manifests;
  const { manifestUrl, name, rootUrl, version } = widgetObservation.package;
  const partial = { package: { manifestUrl, rootUrl } };
  const manifests = { manifests: [manifest] };
  for (const [first, second] of [
    [partial, manifests],
    [manifests, partial],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildTrace({
      loads: {
        [widgetId]: {
          diagnostics: [],
          observation: second,
          source: { source: "", sourceHash: "widget", sourceId: widgetId },
        },
      },
      modules: { [traceEntry]: [{ value: "alias" }] },
      rejected: [widgetId],
      resolutions: {
        alias: { canonicalId: widgetId, diagnostics: [], observation: first },
      },
    });
    assert.deepEqual(result.diagnostics[0]?.packageProvenance?.package, {
      manifestUrl,
      name,
      rootUrl,
      version,
    });
    assert.deepEqual(result.trace.packages, [
      {
        index: 0,
        manifest: { manifest: 0, url: manifestUrl },
        name,
        rootUrl,
        version,
      },
    ]);
  }

  // The loader's package survives a contradiction about something else.
  const disputed = await buildTrace({
    loads: {
      [widgetId]: {
        diagnostics: [],
        observation: { format: "json", package: { rootUrl } },
        source: { source: "", sourceHash: "widget", sourceId: widgetId },
      },
    },
    modules: { [traceEntry]: [{ value: "alias" }] },
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: { format: "esm" },
      },
    },
  });
  assert.deepEqual(
    disputed.diagnostics.map(({ message }) => message),
    contradictory("format"),
  );
  assert.deepEqual(disputed.diagnostics[0]?.packageProvenance?.package, {
    rootUrl,
  });
  assert.equal(disputed.trace.visits.at(-1)?.package, 0);

  // Partial facts still combine beside an unrelated contradiction.
  for (const [resolved, loaded] of [
    [{ rootUrl }, { version }],
    [{ version }, { rootUrl }],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const combined = await buildTrace({
      loads: {
        [widgetId]: {
          diagnostics: [],
          observation: { format: "json", package: loaded },
          source: { source: "", sourceHash: "widget", sourceId: widgetId },
        },
      },
      modules: { [traceEntry]: [{ value: "alias" }] },
      resolutions: {
        alias: {
          canonicalId: widgetId,
          diagnostics: [],
          observation: { format: "esm", package: resolved },
        },
      },
    });
    assert.deepEqual(combined.trace.packages, [{ index: 0, rootUrl, version }]);
  }
});

test("checks root observations against the rest of the build", async () => {
  const selectedUrl = "file:///app/link.js";
  const { frontend, loader, resolver } = traceHost({
    modules: {},
    resolutions: {
      target: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: { selectedUrl },
      },
    },
  });
  const program: SyntaxProgram = {
    body: [],
    importCalls: traceImportCalls([{ kind: "import-call", value: "target" }]),
    kind: "program",
    range: moduleRange,
    sourceId: "link.js",
  };
  const script = await buildScriptRequests(frontend, loader, resolver, [
    {
      canonicalId: "file:///app/script.js",
      program,
      root: { observation: { selectedUrl }, writtenPath: "link.js" },
    },
  ]);
  assert.deepEqual(
    script.diagnostics.map(({ message }) => message),
    contradictory("canonicalId"),
  );

  const [manifest] = widgetObservation.manifests;
  const entry = await buildModuleGraph(frontend, loader, resolver, traceEntry, {
    root: {
      observation: {
        manifests: [manifest, { ...manifest, digest: "sha256:ff" }],
      },
      writtenPath: "main.js",
    },
  });
  assert.deepEqual(
    entry.diagnostics.map(({ message }) => message),
    contradictory("manifest digest"),
  );
  assert.equal(entry.trace.failures[0]?.visit, 0);
  assert.equal(entry.trace.failures[0]?.request, undefined);
});

test("compares a manifest with the JSON module of the same file", async () => {
  const [manifest] = widgetObservation.manifests;
  const loads = (sourceDigest: string) => ({
    [manifest.canonicalUrl]: {
      diagnostics: [],
      observation: { sourceDigest },
      source: { source: "", sourceHash: "json", sourceId: "package.json" },
    },
  });
  const alias = {
    canonicalId: widgetId,
    diagnostics: [],
    observation: { manifests: [manifest] },
  };
  const json = { canonicalId: manifest.canonicalUrl, diagnostics: [] };
  // The second module resolves its own request after the first one loads.
  const modules = {
    "file:///app/later.js": [{ value: "alias" }],
    [traceEntry]: [{ value: "json" }, { value: "./later.js" }],
  };
  const orders = [
    { [traceEntry]: [{ value: "alias" }, { value: "json" }] },
    modules,
  ];
  for (const [index, order] of orders.entries()) {
    for (const digest of [manifest.digest, "sha256:ff"]) {
      // eslint-disable-next-line no-await-in-loop -- Cases are independent.
      const result = await buildTrace({
        loads: loads(digest),
        modules: order,
        resolutions: { alias, json },
      });
      assert.deepEqual(
        result.diagnostics.map(({ message }) => message),
        digest === manifest.digest
          ? []
          : contradictory(index === 0 ? "sourceDigest" : "manifest digest"),
      );
    }
  }
});

test("names an importer by the alias that discovered it", async () => {
  const observed = (requestedName: string) => ({
    canonicalId: widgetId,
    diagnostics: [],
    observation: { package: { ...widgetObservation.package, requestedName } },
  });
  const resolutions = {
    "alias-a": observed("alias-a"),
    "alias-b": observed("alias-b"),
  };
  const entry: readonly TraceRequest[] = [
    { kind: "import-call", value: "alias-a" },
    { value: "alias-b" },
  ];
  const failed = await buildTrace({
    modules: { [traceEntry]: entry, [widgetId]: [{ value: "missing" }] },
    resolutions: {
      ...resolutions,
      missing: { diagnostics: [diagnostic] },
    },
  });
  const built = await buildTrace({
    modules: {
      [traceEntry]: entry,
      [widgetId]: [{ name: "absent", value: "./sibling.js" }],
    },
    resolutions,
  });
  assert.ok(built.graph);
  for (const { diagnostics } of [failed, linkModuleGraph(built.graph)]) {
    const provenance = diagnostics[0]?.packageProvenance;
    assert.equal(provenance?.importerChain?.[0]?.specifier, "alias-b");
    assert.equal(provenance?.importerPackage?.requestedName, "alias-b");
  }
});

test("rejects a manifest URL that a request resolves elsewhere", async () => {
  const [manifest] = widgetObservation.manifests;
  const requests = [{ value: "alias" }, { value: "json" }];
  for (const [entry, field] of [
    [requests, "canonicalId"],
    [requests.toReversed(), "manifest canonicalUrl"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildTrace({
      modules: { [traceEntry]: entry },
      resolutions: {
        alias: {
          canonicalId: widgetId,
          diagnostics: [],
          observation: { manifests: [manifest] },
        },
        json: {
          canonicalId: "file:///store/other/package.json",
          diagnostics: [],
          observation: { selectedUrl: manifest.observedUrl },
        },
      },
    });
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      contradictory(field),
    );
  }
});

test("rejects a source whose kind contradicts its format", async () => {
  const source = { source: "{}", sourceHash: "kind", sourceId: widgetId };
  for (const [format, supplied, accepted] of [
    ["json", source, false],
    ["esm", { ...source, kind: "json" }, false],
    ["unknown", source, true],
    ["typescript", source, true],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildTrace({
      loads: { [widgetId]: { diagnostics: [], source: supplied } },
      modules: { [traceEntry]: [{ value: "alias" }] },
      resolutions: {
        alias: {
          canonicalId: widgetId,
          diagnostics: [],
          observation: { format },
        },
      },
    });
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      accepted ? [] : contradictory("format"),
    );
  }

  // A later request can report the format of a module already loaded.
  const target = { canonicalId: widgetId, diagnostics: [] };
  const late = await buildTrace({
    modules: {
      "file:///app/later.js": [{ value: "second" }],
      [traceEntry]: [{ value: "first" }, { value: "./later.js" }],
    },
    resolutions: {
      first: target,
      second: { ...target, observation: { format: "json" } },
    },
  });
  assert.deepEqual(
    late.diagnostics.map(({ message }) => message),
    contradictory("format"),
  );
});

test("keeps the instance of a contradictory package", async () => {
  const { requestedName: _, ...instance } = widgetObservation.package;
  const sibling = `${widgetRoot}/sibling.js`;
  for (const observation of [{}, { package: { name: "widget" } }]) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildTrace({
      loads: {
        [sibling]: {
          diagnostics: [],
          observation: { package: { rootUrl: widgetRoot, version: "2.0.0" } },
          source: { source: "", sourceHash: "sibling", sourceId: sibling },
        },
      },
      modules: { [traceEntry]: [{ value: "alias" }, { value: "sibling" }] },
      resolutions: {
        alias: {
          canonicalId: widgetId,
          diagnostics: [],
          observation: { package: instance },
        },
        sibling: { canonicalId: sibling, diagnostics: [], observation },
      },
    });
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      contradictory("package version"),
    );
    const provenance = result.diagnostics[0]?.packageProvenance;
    assert.deepEqual(provenance?.package, instance);
    assert.equal(result.trace.packages.length, 1);
    assert.equal(result.trace.visits.at(-1)?.package, 0);
  }
});

test("does not blend two packages that disagree", async () => {
  const rooted = { name: "gadget", rootUrl: widgetRoot, version: "2.0.0" };
  const result = await buildTrace({
    loads: {
      [widgetId]: {
        diagnostics: [],
        observation: { package: rooted },
        source: { source: "", sourceHash: "widget", sourceId: widgetId },
      },
    },
    modules: { [traceEntry]: [{ value: "alias" }] },
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: { package: { name: "widget", requestedName: "alias" } },
      },
    },
  });
  assert.deepEqual(
    result.diagnostics.map(({ message }) => message),
    contradictory("package name"),
  );
  assert.deepEqual(result.diagnostics[0]?.packageProvenance?.package, {
    ...rooted,
    requestedName: "alias",
  });
  assert.deepEqual(result.trace.packages, [{ index: 0, ...rooted }]);
});

test("follows a manifest path that only a request resolved", async () => {
  const { canonicalUrl: _, ...manifest } = widgetObservation.manifests[0];
  const target = widgetObservation.manifests[0].canonicalUrl;
  const alias = {
    canonicalId: widgetId,
    diagnostics: [],
    observation: { manifests: [manifest] },
  };
  const json = {
    canonicalId: target,
    diagnostics: [],
    observation: { selectedUrl: manifest.observedUrl },
  };
  for (const [modules, field] of [
    [{ [traceEntry]: [{ value: "alias" }, { value: "json" }] }, "sourceDigest"],
    [
      {
        "file:///app/later.js": [{ value: "alias" }],
        [traceEntry]: [{ value: "json" }, { value: "./later.js" }],
      },
      "manifest digest",
    ],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildTrace({
      loads: {
        [target]: {
          diagnostics: [],
          observation: { sourceDigest: "sha256:ff" },
          source: { source: "", sourceHash: "json", sourceId: target },
        },
      },
      modules,
      resolutions: { alias, json },
    });
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      contradictory(field),
    );
  }
});

test("rejects contents of a manifest that was not read", async () => {
  const [manifest] = widgetObservation.manifests;
  const { canonicalUrl } = manifest;
  const plain = { canonicalId: widgetId, diagnostics: [] };
  const { manifestUrl, name, rootUrl } = widgetObservation.package;
  for (const outcome of ["missing", "unreadable"] as const) {
    const failed = { manifests: [{ observedUrl: canonicalUrl, outcome }] };
    for (const [observation, field] of [
      [{ manifests: [manifest] }, "manifest outcome"],
      [{ package: { manifestUrl, name, rootUrl } }, "package outcome"],
    ] as const) {
      for (const [first, second, expected] of [
        [failed, observation, field],
        [observation, failed, "manifest outcome"],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- Cases are independent.
        const result = await buildTrace({
          modules: { [traceEntry]: [{ value: "first" }, { value: "second" }] },
          resolutions: {
            first: { ...plain, observation: first },
            second: { ...plain, observation: second },
          },
        });
        assert.deepEqual(
          result.diagnostics.map(({ message }) => message),
          contradictory(expected),
        );
      }
    }

    // Repeating the failure, or finding another file, is consistent.
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const consistent = await buildTrace({
      modules: { [traceEntry]: [{ value: "first" }, { value: "second" }] },
      resolutions: {
        first: { ...plain, observation: failed },
        second: {
          ...plain,
          observation: {
            manifests: [...failed.manifests, widgetObservation.manifests[1]],
          },
        },
      },
    });
    assert.deepEqual(consistent.diagnostics, []);
  }
});

const libraryRoot = "file:///app/library";
const libraryPackage = {
  manifestUrl: `${libraryRoot}/package.json`,
  name: "library",
  rootUrl: libraryRoot,
  version: "1.0.0",
} as const;

/**
 * Build an entry that reaches a workspace file by path, and only then a
 * package whose directory contains the file. The file's own request is
 * answered from `answers`, the last of which repeats.
 */
async function buildLateAssignment(
  answers: readonly ModuleResolutionResult[],
  options: { readonly direct?: boolean; readonly script?: boolean } = {},
) {
  const early = `${libraryRoot}/early.js`;
  const target = options.direct === true ? early : `${libraryRoot}/index.js`;
  const consumer = "file:///app/consumer.js";
  const { frontend, loader, resolved, resolver } = traceHost({
    modules: {
      [consumer]: [{ value: "library" }],
      [early]: [{ value: "#target" }],
      [traceEntry]: [
        { value: "./library/early.js" },
        { value: "./consumer.js" },
      ],
    },
    resolutions: {
      library: {
        canonicalId: target,
        diagnostics: [],
        observation: { package: libraryPackage },
      },
    },
  });
  let asked = 0;
  const lateResolver = {
    ...resolver,
    async resolve(importerId: string, specifier: SyntaxModuleSpecifier) {
      const result = await resolver.resolve(importerId, specifier);
      if (specifier.value !== "#target") return result;
      asked += 1;
      return answers[Math.min(asked, answers.length) - 1]!;
    },
  };
  if (options.script !== true) {
    const result = await buildModuleGraph(
      frontend,
      loader,
      lateResolver,
      traceEntry,
    );
    return { ...result, resolved };
  }
  const scriptId = `${libraryRoot}/setup.js`;
  const program: SyntaxProgram = {
    body: [],
    importCalls: traceImportCalls([{ kind: "import-call", value: "#target" }]),
    kind: "program",
    range: moduleRange,
    sourceId: scriptId,
  };
  const result = await buildModuleGraph(
    frontend,
    loader,
    lateResolver,
    traceEntry,
    { scripts: [{ canonicalId: scriptId, program }] },
  );
  return { ...result, resolved };
}

const lateTarget = "file:///app/target.js";
const lateAnswer = {
  canonicalId: lateTarget,
  diagnostics: [],
  observation: { format: "esm", selectedUrl: lateTarget },
} as const satisfies ModuleResolutionResult;

test("repeats lookups that a late package assignment outdates", async () => {
  const dependency = {
    manifestUrl: "file:///app/dependency/package.json",
    name: "dependency",
    rootUrl: "file:///app/dependency",
  };
  for (const direct of [false, true]) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildLateAssignment(
      [
        lateAnswer,
        {
          ...lateAnswer,
          observation: { ...lateAnswer.observation, package: dependency },
        },
      ],
      { direct },
    );
    assert.deepEqual(result.diagnostics, []);
    // Only the file is in a package, so only its request is repeated.
    assert.deepEqual(result.resolved, [
      `${traceEntry} ./library/early.js`,
      `${traceEntry} ./consumer.js`,
      `${libraryRoot}/early.js #target`,
      "file:///app/consumer.js library",
      `${libraryRoot}/early.js #target`,
    ]);
    const request = result.graph?.requests?.find(
      ({ specifier }) => specifier.value === "#target",
    );
    assert.deepEqual(request?.observation?.package, dependency);
    assert.equal(request?.targetId, lateTarget);
    // The repetition completes the request instead of adding another.
    assert.deepEqual(
      result.trace.requests.map(({ outcome, specifier }) => [
        specifier,
        outcome,
      ]),
      [
        ["./library/early.js", "resolved"],
        ["./consumer.js", "resolved"],
        ["#target", "resolved"],
        ["library", "resolved"],
      ],
    );
    const traced = result.trace.requests[2];
    assert.equal(result.trace.packages[traced!.package!]?.name, "dependency");
    // Diagnostics take a module's package from the graph, even when the lookup
    // that found the package selected another file.
    const early = `${libraryRoot}/early.js`;
    assert.deepEqual(
      result.graph?.modules.find(({ canonicalId }) => canonicalId === early)
        ?.observation?.package,
      libraryPackage,
    );
    const visit = result.trace.visits.find(
      ({ canonicalId }) => canonicalId === early,
    );
    assert.equal(result.trace.packages[visit!.package!]?.name, "library");
  }
});

test("completes a partial package from the root around a module", async () => {
  const early = `${libraryRoot}/early.js`;
  const index = `${libraryRoot}/index.js`;
  const build = (version: string, order: readonly string[]) =>
    buildTrace({
      modules: { [traceEntry]: order.map((value) => ({ value })) },
      resolutions: {
        "./library/early.js": {
          canonicalId: early,
          diagnostics: [],
          observation: { package: { version } },
        },
        library: {
          canonicalId: index,
          diagnostics: [],
          observation: { package: libraryPackage },
        },
      },
    });
  for (const order of [
    ["./library/early.js", "library"],
    ["library", "./library/early.js"],
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const matching = await build(libraryPackage.version, order);
    assert.deepEqual(matching.diagnostics, []);
    assert.equal(matching.trace.packages.length, 1);
    assert.deepEqual(
      matching.trace.requests.map((request) => request.package),
      [0, 0],
    );
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const conflicting = await build("2.0.0", order);
    assert.equal(conflicting.graph, undefined);
    assert.deepEqual(
      conflicting.diagnostics.map(({ message, sourceId }) => [
        sourceId,
        message,
      ]),
      contradictory("package version").map((message) => [traceEntry, message]),
    );
  }
});

test("rejects a lookup that a late assignment changes", async () => {
  const changed = {
    canonicalId: "file:///app/other.js",
    diagnostics: [],
  };
  for (const script of [false, true]) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildLateAssignment([lateAnswer, changed], {
      direct: true,
      script,
    });
    assert.equal(result.graph, undefined);
    const importer = `${libraryRoot}/${script ? "setup" : "early"}.js`;
    assert.deepEqual(
      result.diagnostics.map(({ message, sourceId }) => [sourceId, message]),
      // The Script asked first, so the file's only answer is the second one.
      [
        [
          importer,
          "The host reported a contradictory canonicalId in one build.",
        ],
      ],
    );
    const request = result.trace.requests.find(
      ({ referrer }) => referrer.id === importer,
    );
    assert.equal(request?.outcome, "refused");
    assert.equal(request?.canonicalId, lateTarget);
    // A lookup attributed the file to the package, but never the Script.
    const provenance = result.diagnostics[0]?.packageProvenance;
    assert.deepEqual(
      provenance?.classification,
      script
        ? undefined
        : { category: "resolution", reason: "contradictory-observation" },
    );
    assert.equal(
      provenance?.importerPackage?.name,
      script ? undefined : "library",
    );
  }
});

const missingManifest = (name: string) =>
  ({
    observedUrl: `file:///app/${name}/package.json`,
    outcome: "missing",
  }) as const;

const consulting = (
  result: ModuleResolutionResult,
  ...manifests: readonly ModuleManifestObservation[]
) => ({ ...result, observation: { ...result.observation, manifests } });

test("keeps the manifests of every attempt at a lookup", async () => {
  const [shared, first, second] = ["shared", "first", "second"].map(
    missingManifest,
  );
  const accepted = consulting(lateAnswer, shared!, first!);
  const failure: ModuleResolutionResult = { diagnostics: [diagnostic] };
  for (const [outcome, repeated] of [
    ["resolved", lateAnswer],
    ["refused", { canonicalId: "file:///app/other.js", diagnostics: [] }],
    ["unresolved", failure],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const { trace } = await buildLateAssignment([
      accepted,
      consulting(repeated, second!, shared!),
    ]);
    const request = trace.requests.find(
      ({ specifier }) => specifier === "#target",
    );
    assert.equal(request?.outcome, outcome);
    assert.deepEqual(
      request?.manifests?.map((index) => trace.manifests[index]?.observedUrl),
      [shared, first, second].map((each) => each?.observedUrl),
    );
  }
});

test("reports a late lookup that fails or selects otherwise", async () => {
  const step = {
    key: "#target",
    manifestUrl: `${libraryRoot}/package.json`,
    map: "imports",
  } as const;
  const selected = (path: readonly (string | number)[]) => ({
    ...lateAnswer,
    observation: { ...lateAnswer.observation, selection: [{ ...step, path }] },
  });
  const cases: readonly (readonly [
    ModuleResolutionResult,
    ModuleResolutionResult,
    string,
  ])[] = [
    [selected(["import"]), selected(["default"]), "selection"],
    [
      lateAnswer,
      { ...lateAnswer, observation: { selectedUrl: "file:///app/link.js" } },
      "selectedUrl",
    ],
  ];
  for (const [first, second, field] of cases) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildLateAssignment([first, second]);
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      contradictory(field),
    );
  }
  const failure = hostDiagnostic(
    `${libraryRoot}/early.js`,
    traceSpecifier({ value: "#target" }, 0),
    "The import map has no such key.",
  );
  const failed = await buildLateAssignment([
    lateAnswer,
    { diagnostics: [failure] },
  ]);
  assert.equal(failed.graph, undefined);
  assert.deepEqual(
    failed.diagnostics.map(({ message }) => message),
    [failure.message],
  );
  assert.equal(failed.trace.requests[2]?.outcome, "unresolved");
  assert.equal(failed.trace.failures[0]?.request, 2);

  // A failure does not hide that the same manifest now reads differently.
  const manifest = {
    canonicalUrl: "file:///app/package.json",
    digest: "sha256:00",
    observedUrl: "file:///app/package.json",
    outcome: "read",
  } as const;
  const contradicted = await buildLateAssignment([
    { ...lateAnswer, observation: { manifests: [manifest] } },
    {
      diagnostics: [failure],
      observation: { manifests: [{ ...manifest, digest: "sha256:ff" }] },
    },
  ]);
  assert.deepEqual(
    contradicted.diagnostics.map(({ message }) => message),
    [failure.message, ...contradictory("manifest digest")],
  );
});

test("compares a repeated lookup with what the build recorded", async () => {
  const manifest = {
    canonicalUrl: "file:///app/package.json",
    observedUrl: "file:///app/package.json",
    outcome: "read",
  } as const;
  const observed = (digest: string): ModuleResolutionResult => ({
    ...lateAnswer,
    observation: {
      ...lateAnswer.observation,
      manifests: [{ ...manifest, digest }],
    },
  });
  const cases: readonly (readonly [
    ModuleResolutionResult,
    ModuleResolutionResult,
    string,
  ])[] = [
    [observed("sha256:01"), observed("sha256:02"), "manifest digest"],
    [
      lateAnswer,
      { ...lateAnswer, observation: { format: "commonjs" } },
      "format",
    ],
  ];
  for (const [first, second, field] of cases) {
    // eslint-disable-next-line no-await-in-loop -- Cases are independent.
    const result = await buildLateAssignment([first, second]);
    assert.equal(result.graph, undefined);
    assert.deepEqual(
      result.diagnostics.map(({ message }) => message),
      contradictory(field),
    );
  }
});

test("locates a compilation finding in its package", async () => {
  const traceModules: TraceFixture["modules"] = {
    [traceEntry]: [{ value: "alias" }],
  };
  const { frontend, loader, resolver } = traceHost({
    modules: traceModules,
    resolutions: {
      alias: {
        canonicalId: widgetId,
        diagnostics: [],
        observation: widgetObservation,
      },
    },
  });
  const compile = async (rejected: string) => {
    const { graph } = await buildModuleGraph(
      {
        parseModule(input) {
          const parsed = frontend.parseModule(input);
          if (!parsed.parsed || input.sourceId !== rejected) return parsed;
          const module = {
            ...traceModule(rejected, traceModules[rejected] ?? []),
            body: [moduleFunctionReturning(1), moduleFunctionReturning(2)],
          };
          return { ...parsed, module };
        },
      },
      loader,
      resolver,
      traceEntry,
    );
    assert.ok(graph);
    const { diagnostics, mir } = compileModuleGraph(graph);
    assert.equal(mir, undefined);
    assert.equal(diagnostics.length, 1);
    return diagnostics[0]!;
  };
  const { notes, packageProvenance } = await compile(widgetId);
  assert.equal(notes, undefined);
  assert.deepEqual(packageProvenance?.classification, {
    category: "language",
    reason: "compile",
  });
  assert.deepEqual(packageProvenance?.package, widgetObservation.package);
  assert.deepEqual(packageProvenance?.selection, widgetObservation.selection);
  assert.deepEqual(
    packageProvenance?.importerChain?.map((site) => site.specifier),
    ["alias"],
  );
  // A module outside every package keeps its plain diagnostic.
  assert.equal((await compile(traceEntry)).packageProvenance, undefined);
});
