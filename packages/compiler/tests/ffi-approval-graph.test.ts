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

import { checkFfiApprovalGraph, ffiApprovalEdges } from "../src/index.ts";
import type {
  FfiApprovalDecision,
  ModuleGraph,
  ModuleGraphNode,
  ModuleRequestRecord,
} from "../src/index.ts";

type Edge = readonly [
  from: string,
  to: string,
  kind?: "discovery" | "evaluation" | "script",
];

function node(canonicalId: string): ModuleGraphNode {
  const start = { column: 1, line: 1 };
  return {
    canonicalId,
    dependencies: [],
    resolutions: [],
    sourceHash: canonicalId,
    syntax: {
      body: [],
      exports: [],
      imports: [],
      kind: "module",
      range: { end: start, start },
      sourceId: canonicalId,
      varNames: [],
    },
  };
}

/** A request whose position in the source is its index. */
function request(index: number, edge: Edge): ModuleRequestRecord {
  const [from, to, kind = "evaluation"] = edge;
  const byteRange = { end: index + 1, start: index };
  const range = {
    end: { column: 2, line: index + 1 },
    start: { column: 1, line: index + 1 },
  };
  return {
    byteRange,
    edgeKind: kind === "script" ? "discovery" : kind,
    index,
    range,
    referrer: { id: from, kind: kind === "script" ? "script" : "module" },
    specifier: { byteRange, range, value: `./${to}.js` },
    targetId: to,
  };
}

function graph(modules: readonly string[], edges: readonly Edge[]) {
  return {
    entryId: modules[0]!,
    kind: "module-graph",
    modules: modules.map(node),
    requests: edges.map((edge, index) => request(index, edge)),
  } satisfies ModuleGraph;
}

const permit = (importerId: string, bindingId = "binding") => ({
  bindingId,
  importerId,
});

/** The requests that a result names, by index, with the bindings reached. */
function named(edges: ReturnType<typeof ffiApprovalEdges>["edges"]) {
  return edges.map((edge) => `${edge.request.index}:${edge.bindingId}`);
}

// root -> second -> first -> owner -> binding, and one module beside them.
const chain = graph(
  ["root", "second", "first", "owner", "binding", "other"],
  [
    ["root", "second"],
    ["root", "other"],
    ["second", "first"],
    ["first", "owner"],
    ["owner", "binding"],
  ],
);
const everyone = ["root", "second", "first", "owner"].map((id) => permit(id));

test("every request on a path to a binding needs a decision", () => {
  const found = ffiApprovalEdges(chain, ["binding"]);
  assert.deepEqual(found.diagnostics, []);
  // The request for the module beside the chain reaches nothing.
  assert.deepEqual(named(found.edges), [
    "0:binding",
    "2:binding",
    "3:binding",
    "4:binding",
  ]);
  assert.deepEqual(checkFfiApprovalGraph(chain, ["binding"], everyone), []);
});

test("a graph without the binding needs nothing", () => {
  const plain = graph(["root", "other"], [["root", "other"]]);
  assert.deepEqual(ffiApprovalEdges(plain, ["binding"]), {
    diagnostics: [],
    edges: [],
  });
  assert.deepEqual(checkFfiApprovalGraph(plain, ["binding"], []), []);
  assert.deepEqual(checkFfiApprovalGraph(chain, [], []), []);
});

test("each wrapper on the path needs its own decision", () => {
  for (const missing of ["root", "second", "first", "owner"]) {
    const decisions = everyone.filter((entry) => entry.importerId !== missing);
    const refused = checkFfiApprovalGraph(chain, ["binding"], decisions);
    assert.equal(refused.length, 1, missing);
    const [diagnostic] = refused;
    const edge = chain.requests.find((r) => r.referrer.id === missing)!;
    assert.deepEqual(diagnostic, {
      byteRange: edge.byteRange,
      code: "OSEO3003",
      message:
        `The import of "${edge.specifier.value}" reaches the package ` +
        'binding "binding" and is not approved. No approval decision ' +
        "covers the import.",
      range: edge.range,
      sourceId: missing,
    });
  }
});

test("a refusal is reported as the composition root wrote it", () => {
  const reason = "The approval names another version of the wrapper.";
  const decisions = [
    ...everyone.filter((entry) => entry.importerId !== "first"),
    { ...permit("first"), refusal: reason },
  ];
  const refused = checkFfiApprovalGraph(chain, ["binding"], decisions);
  assert.deepEqual(
    refused.map((d) => [d.sourceId, d.byteRange.start, d.message]),
    [
      [
        "first",
        3,
        'The import of "./owner.js" reaches the package binding "binding" ' +
          `and is not approved. ${reason}`,
      ],
    ],
  );
});

test("a permit never replaces a refusal of the same pair", () => {
  const refusal = { ...permit("owner"), refusal: "Refused." };
  const others = everyone.filter((entry) => entry.importerId !== "owner");
  for (const pair of [
    [refusal, permit("owner")],
    [permit("owner"), refusal],
    [permit("owner"), refusal, permit("owner")],
  ]) {
    const refused = checkFfiApprovalGraph(
      chain,
      ["binding"],
      [...others, ...pair],
    );
    assert.deepEqual(
      refused.map((d) => d.sourceId),
      ["owner"],
    );
    assert.match(refused[0]!.message, /not approved\. Refused\.$/u);
  }
});

test("a decision for one binding covers no other binding", () => {
  const two = graph(
    ["root", "owner", "binding", "second-binding"],
    [
      ["root", "owner"],
      ["owner", "binding"],
      ["owner", "second-binding"],
    ],
  );
  const ids = ["binding", "second-binding"];
  assert.deepEqual(named(ffiApprovalEdges(two, ids).edges), [
    "0:binding",
    "0:second-binding",
    "1:binding",
    "2:second-binding",
  ]);
  const decisions = [permit("root"), permit("owner")];
  assert.deepEqual(
    checkFfiApprovalGraph(two, ids, decisions).map((d) => [
      d.sourceId,
      d.byteRange.start,
    ]),
    [
      ["root", 0],
      ["owner", 2],
    ],
  );
  assert.deepEqual(
    checkFfiApprovalGraph(two, ids, [
      ...decisions,
      permit("root", "second-binding"),
      permit("owner", "second-binding"),
    ]),
    [],
  );
});

test("a cycle that contains a path to a binding is followed once", () => {
  const cycle = graph(
    ["root", "left", "right", "binding"],
    [
      ["root", "left"],
      ["left", "right"],
      ["right", "left"],
      ["right", "binding"],
      ["left", "root"],
    ],
  );
  assert.deepEqual(named(ffiApprovalEdges(cycle, ["binding"]).edges), [
    "0:binding",
    "1:binding",
    "2:binding",
    "3:binding",
    "4:binding",
  ]);
  const refused = checkFfiApprovalGraph(
    cycle,
    ["binding"],
    [permit("root"), permit("right")],
  );
  // Both requests of the unapproved module are refused, the one into the
  // cycle and the one back to the root.
  assert.deepEqual(
    refused.map((d) => [d.sourceId, d.byteRange.start]),
    [
      ["left", 1],
      ["left", 4],
    ],
  );
});

test("import() of a wrapper is refused whatever was decided", () => {
  const dynamic = graph(
    ["root", "wrapper", "owner", "binding", "plain"],
    [
      ["root", "wrapper"],
      ["root", "wrapper", "discovery"],
      ["root", "plain", "discovery"],
      ["wrapper", "owner"],
      ["owner", "binding"],
    ],
  );
  const decisions = ["root", "wrapper", "owner"].map((id) => permit(id));
  const refused = checkFfiApprovalGraph(dynamic, ["binding"], decisions);
  const call = dynamic.requests[1]!;
  // The static import of the same wrapper does not open the dynamic one,
  // and import() of a module that reaches no binding is left alone.
  assert.deepEqual(refused, [
    {
      byteRange: call.byteRange,
      code: "OSEO3003",
      message:
        'The dynamic import of "./wrapper.js" reaches the package binding ' +
        '"binding". Dynamic paths to package bindings are closed.',
      range: call.range,
      sourceId: "root",
    },
  ]);
  assert.deepEqual(named(ffiApprovalEdges(dynamic, ["binding"]).edges), [
    "0:binding",
    "3:binding",
    "4:binding",
  ]);
});

test("a dynamic request inside the path is refused as well", () => {
  const inner = graph(
    ["root", "wrapper", "owner", "binding"],
    [
      ["root", "wrapper"],
      ["wrapper", "owner", "discovery"],
      ["owner", "binding"],
    ],
  );
  const decisions = ["root", "wrapper", "owner"].map((id) => permit(id));
  assert.deepEqual(
    checkFfiApprovalGraph(inner, ["binding"], decisions).map((d) => [
      d.sourceId,
      d.byteRange.start,
    ]),
    [["wrapper", 1]],
  );
  // The static import above the dynamic one still needs its decision.
  assert.deepEqual(
    checkFfiApprovalGraph(inner, ["binding"], []).map((d) => d.sourceId),
    ["wrapper", "root", "owner"],
  );
});

test("a Script's request is refused and passes nothing on", () => {
  // The Script shares the identity of a module, which is another record
  // and reaches nothing by the Script's request.
  const script = graph(
    ["root", "plain", "owner", "binding"],
    [
      ["plain", "owner", "script"],
      ["root", "plain"],
      ["owner", "binding"],
    ],
  );
  const refused = checkFfiApprovalGraph(script, ["binding"], [permit("owner")]);
  assert.deepEqual(
    refused.map((d) => [d.sourceId, d.byteRange.start]),
    [["plain", 0]],
  );
  assert.match(refused[0]!.message, /^The dynamic import of /u);
  // No graph of the compiler gives a Script a static request. One made
  // by hand is refused all the same.
  const [first, ...rest] = script.requests;
  const made = {
    ...script,
    requests: [{ ...first!, edgeKind: "evaluation" as const }, ...rest],
  };
  assert.deepEqual(
    checkFfiApprovalGraph(made, ["binding"], [permit("owner")]),
    refused,
  );
});

test("the order of requests and modules changes no decision", () => {
  const decisions = everyone.filter((entry) => entry.importerId !== "second");
  const expected = checkFfiApprovalGraph(chain, ["binding"], decisions);
  assert.equal(expected.length, 1);
  const reversed = {
    ...chain,
    modules: chain.modules.toReversed(),
    requests: chain.requests.toReversed(),
  };
  assert.deepEqual(
    checkFfiApprovalGraph(reversed, ["binding", "binding"], decisions),
    expected,
  );
  assert.deepEqual(
    checkFfiApprovalGraph(chain, ["binding"], decisions.toReversed()),
    expected,
  );
});

test("a graph that records no requests cannot hold a binding", () => {
  const { requests: _, ...bare } = chain;
  const refused = checkFfiApprovalGraph(bare, ["binding"], everyone);
  assert.equal(refused.length, 1);
  assert.equal(refused[0]!.code, "OSEO3003");
  assert.equal(refused[0]!.sourceId, "root");
  assert.match(refused[0]!.message, /no record of the requests/u);
  assert.deepEqual(checkFfiApprovalGraph(bare, ["absent"], []), []);
});

test("a binding that no request names is refused", () => {
  // The binding is the entry of the graph: nothing imports it.
  const alone = { ...graph(["binding"], []), entryId: "binding" };
  const [entry] = checkFfiApprovalGraph(alone, ["binding"], []);
  assert.equal(entry?.sourceId, "binding");
  assert.match(entry!.message, /"binding" and no record of the requests/u);
  // A second binding in the graph is not covered by the first one's path.
  const two = graph(["root", "binding", "other"], [["root", "binding"]]);
  const refused = checkFfiApprovalGraph(
    two,
    ["binding", "other"],
    [permit("root")],
  );
  assert.equal(refused.length, 1);
  assert.equal(refused[0]!.sourceId, "root");
  assert.match(refused[0]!.message, /"other" and no record of the requests/u);
});

test("a message shows source text as printable ASCII", () => {
  const strange = graph(["root", "binding"], [["root", "binding"]]);
  const [edge] = strange.requests;
  const spelled = {
    ...strange,
    requests: [
      {
        ...edge!,
        specifier: { ...edge!.specifier, value: 'a"\n‮b\u{1f600}' },
      },
    ],
  };
  const decisions: FfiApprovalDecision[] = [];
  const [refused] = checkFfiApprovalGraph(spelled, ["binding"], decisions);
  assert.match(refused!.message, /^[\x20-\x7e]+$/u);
  assert.ok(
    refused!.message.includes(String.raw`"a\"\n\u{202e}b\u{1f600}"`),
    refused!.message,
  );
});
