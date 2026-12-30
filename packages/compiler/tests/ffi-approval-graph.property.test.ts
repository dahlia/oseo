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

/*
 * Domain: module graphs of up to seven modules, one or two of which are
 * package bindings, with up to fourteen requests. A request is a static
 * import, an import() call, or an import() call of a Script, and may
 * repeat, point at its own module, or close a cycle. Each pair of module
 * and binding has no decision, a permit, a refusal, or both.
 * Preconditions: none. A binding makes no request, as a virtual module
 * has no source.
 * Oracle: the transitive closure of the module requests as a boolean
 * matrix, which shares no code with the breadth-first search under test.
 * Failure observation: the refused requests as sorted
 * `index:binding:kind` keys, for the graph as generated and again with
 * its requests, modules, and decisions reordered.
 */

import assert from "node:assert/strict";
import test from "node:test";

import fc from "fast-check";

import { checkFfiApprovalGraph } from "../src/index.ts";
import type {
  FfiApprovalDecision,
  ModuleGraph,
  ModuleGraphNode,
  ModuleRequestRecord,
} from "../src/index.ts";
import { assertProperty } from "../../testkit/tests/property-support.ts";

type RequestKind = "discovery" | "evaluation" | "script";
type Decided = "both" | "none" | "permit" | "refusal";

interface GraphCase {
  /** The number of modules. The last `bindings` of them are bindings. */
  readonly size: number;
  readonly bindings: number;
  readonly requests: readonly {
    readonly from: number;
    readonly to: number;
    readonly kind: RequestKind;
    /** The place of the request in the reordered graph. */
    readonly place: number;
  }[];
  /** One entry for each module and binding, by `module * 2 + binding`. */
  readonly decided: readonly Decided[];
}

const graphCase: fc.Arbitrary<GraphCase> = fc
  .record({ size: fc.integer({ min: 2, max: 7 }), two: fc.boolean() })
  .chain(({ size, two }) => {
    const bindings = two && size > 2 ? 2 : 1;
    return fc.record({
      size: fc.constant(size),
      bindings: fc.constant(bindings),
      requests: fc.array(
        fc.record({
          from: fc.nat({ max: size - bindings - 1 }),
          to: fc.nat({ max: size - 1 }),
          kind: fc.constantFrom<RequestKind>(
            "evaluation",
            "evaluation",
            "evaluation",
            "discovery",
            "script",
          ),
          place: fc.nat(),
        }),
        { maxLength: 14 },
      ),
      decided: fc.array(
        fc.constantFrom<Decided>(
          "permit",
          "permit",
          "permit",
          "none",
          "refusal",
          "both",
        ),
        { minLength: size * 2, maxLength: size * 2 },
      ),
    });
  });

const id = (index: number) => `file:///m${index}.js`;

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

function build(value: GraphCase, reordered: boolean): ModuleGraph {
  const requests = value.requests.map(
    ({ from, to, kind }, index): ModuleRequestRecord => {
      const byteRange = { end: index + 1, start: index };
      const range = {
        end: { column: 2, line: index + 1 },
        start: { column: 1, line: index + 1 },
      };
      return {
        byteRange,
        edgeKind: kind === "evaluation" ? "evaluation" : "discovery",
        index,
        range,
        referrer: {
          id: id(from),
          kind: kind === "script" ? "script" : "module",
        },
        specifier: { byteRange, range, value: `./m${to}.js` },
        targetId: id(to),
      };
    },
  );
  const modules = Array.from({ length: value.size }, (_, i) => node(id(i)));
  return {
    entryId: id(0),
    kind: "module-graph",
    modules: reordered ? modules.toReversed() : modules,
    requests: reordered
      ? requests.toSorted(
          (a, b) =>
            value.requests[a.index]!.place - value.requests[b.index]!.place,
        )
      : requests,
  };
}

function decisions(value: GraphCase, reordered: boolean) {
  const first = value.size - value.bindings;
  const list: FfiApprovalDecision[] = [];
  for (const [key, decided] of value.decided.entries()) {
    const binding = key % 2;
    if (binding >= value.bindings || decided === "none") continue;
    const pair = {
      bindingId: id(first + binding),
      importerId: id(Math.floor(key / 2)),
    };
    if (decided !== "refusal") list.push(pair);
    if (decided !== "permit") list.push({ ...pair, refusal: "Refused." });
  }
  return reordered ? list.toReversed() : list;
}

/** Refused requests by transitive closure over module requests. */
function expected(value: GraphCase): readonly string[] {
  const { size } = value;
  const reach = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_unused, j) => i === j),
  );
  for (const { from, to, kind } of value.requests) {
    if (kind !== "script") reach[from]![to] = true;
  }
  for (let k = 0; k < size; k++) {
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) {
        if (reach[i]![k] && reach[k]![j]) reach[i]![j] = true;
      }
    }
  }
  const keys: string[] = [];
  // Every binding is in the graph. One that no request names is refused.
  for (let binding = 0; binding < value.bindings; binding++) {
    const target = size - value.bindings + binding;
    if (!value.requests.some(({ to }) => to === target)) {
      keys.push(`entry:${target}:unrequested`);
    }
  }
  for (const [index, { from, to, kind }] of value.requests.entries()) {
    for (let binding = 0; binding < value.bindings; binding++) {
      const target = size - value.bindings + binding;
      if (!reach[to]![target]) continue;
      if (kind !== "evaluation") keys.push(`${index}:${target}:dynamic`);
      else if (value.decided[from * 2 + binding] !== "permit")
        keys.push(`${index}:${target}:unapproved`);
    }
  }
  return keys.toSorted();
}

function observed(value: GraphCase, reordered: boolean): readonly string[] {
  const first = value.size - value.bindings;
  const bindingIds = Array.from({ length: value.bindings }, (_, i) =>
    id(first + i),
  );
  return checkFfiApprovalGraph(
    build(value, reordered),
    reordered ? bindingIds.toReversed() : bindingIds,
    decisions(value, reordered),
  )
    .map((diagnostic) => {
      assert.equal(diagnostic.code, "OSEO3003");
      const alone =
        /^The graph holds the package binding "file:\/\/\/m(\d)\.js" /u.exec(
          diagnostic.message,
        );
      if (alone != null) {
        assert.equal(diagnostic.sourceId, id(0));
        return `entry:${alone[1]}:unrequested`;
      }
      const index = diagnostic.byteRange.start;
      const request = value.requests[index]!;
      assert.equal(diagnostic.sourceId, id(request.from));
      const match = new RegExp(
        String.raw`^The (dynamic )?import of "\./m(\d)\.js" reaches the ` +
          String.raw`package binding "file:///m(\d)\.js"`,
        "u",
      ).exec(diagnostic.message);
      assert.ok(match != null, diagnostic.message);
      assert.equal(Number(match[2]), request.to);
      return `${index}:${match[3]}:${match[1] ? "dynamic" : "unapproved"}`;
    })
    .toSorted();
}

test("generated graphs refuse what the closure of requests refuses", () => {
  assertProperty(
    "graphs refuse what the closure of requests refuses",
    fc.property(graphCase, (value) => {
      const refused = expected(value);
      assert.deepEqual(observed(value, false), refused);
      assert.deepEqual(observed(value, true), refused);
    }),
    {
      domain: "requests, cycles, and decisions around package bindings",
      numRuns: 1000,
      profile: "PLAN-FFI rollout step 7, approval of every value edge",
      seed: 0x6000_b600,
      sizeLimit: "7 modules, 2 bindings, 14 requests",
      timeLimitMilliseconds: 60_000,
    },
  );
});
