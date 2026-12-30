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

/**
 * Where the approval of installed-package FFI applies in a module graph.
 * A request reaches a binding when its target is the binding's virtual
 * module or a module from which requests lead there. Every such request
 * needs a decision of the composition root, and one made by `import()` is
 * refused whatever the decision.
 *
 * The functions read the finished graph and nothing else, so the order in
 * which modules were loaded cannot change a result. They know no package,
 * no approval file and no host: the composition root decides each pair of
 * importer and binding and passes the decisions as plain data.
 */

import type { Diagnostic } from "./source.ts";
import type { ModuleGraph, ModuleRequestRecord } from "./syntax.ts";

/** One static request that reaches one package binding. */
export interface FfiApprovalEdge {
  readonly request: ModuleRequestRecord;
  /** The canonical ID of the binding's virtual module. */
  readonly bindingId: string;
}

/**
 * What the composition root decided for one importer and one binding. A
 * decision covers every request of that module which reaches that binding.
 */
export interface FfiApprovalDecision {
  /** The canonical ID of the module that makes the request. */
  readonly importerId: string;
  readonly bindingId: string;
  /** Why the pair is refused. A permitted pair has none. */
  readonly refusal?: string;
}

/** The requests that need a decision, and the ones that none can permit. */
export interface FfiApprovalEdges {
  /** In the order of the graph's requests, then of the binding IDs. */
  readonly edges: readonly FfiApprovalEdge[];
  readonly diagnostics: readonly Diagnostic[];
}

/** Printable ASCII in quotation marks, so no source text can hide in it. */
function quote(text: string): string {
  return JSON.stringify(text).replace(
    /[^\x20-\x7e]/gu,
    (character) =>
      "\\u{" + character.codePointAt(0)!.toString(16).padStart(4, "0") + "}",
  );
}

function refuse(request: ModuleRequestRecord, message: string): Diagnostic {
  return {
    byteRange: request.byteRange,
    code: "OSEO3003",
    message,
    range: request.range,
    sourceId: request.referrer.id,
  };
}

/**
 * Find every request that reaches one of the bindings. A static request
 * of a module is returned for a decision. A request that `import()` makes,
 * and any request of a Script, is refused here: no approval covers a
 * dynamic path, including one that only reaches a wrapper, and one whose
 * target was already imported statically.
 */
export function ffiApprovalEdges(
  graph: ModuleGraph,
  bindingIds: Iterable<string>,
): FfiApprovalEdges {
  const bindings = [...new Set(bindingIds)];
  const present = new Set(graph.modules.map((node) => node.canonicalId));
  const requests = graph.requests;
  if (requests == null) {
    // Without the requests nothing shows how a binding was reached.
    const loaded = bindings.find((id) => present.has(id));
    const zero = { column: 1, line: 1 };
    return {
      edges: [],
      diagnostics:
        loaded == null
          ? []
          : [
              {
                byteRange: { end: 0, start: 0 },
                code: "OSEO3003",
                message:
                  `The graph holds the package binding ${quote(loaded)} ` +
                  "and no record of the requests that reach it.",
                range: { end: zero, start: zero },
                sourceId: graph.entryId,
              },
            ],
    };
  }
  // A Script is never a target, so only modules pass a binding on.
  const importers = new Map<string, string[]>();
  for (const request of requests) {
    if (request.referrer.kind !== "module") continue;
    const ids = importers.get(request.targetId) ?? [];
    ids.push(request.referrer.id);
    importers.set(request.targetId, ids);
  }
  const reaching = bindings.map((bindingId) => {
    const targets = new Set([bindingId]);
    // The set grows while it is read, which follows every cycle once.
    for (const id of targets) {
      for (const importer of importers.get(id) ?? []) targets.add(importer);
    }
    return { bindingId, targets };
  });
  const edges: FfiApprovalEdge[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const request of requests) {
    for (const { bindingId, targets } of reaching) {
      if (!targets.has(request.targetId)) continue;
      if (
        request.edgeKind === "evaluation" &&
        request.referrer.kind === "module"
      ) {
        edges.push({ request, bindingId });
        continue;
      }
      diagnostics.push(
        refuse(
          request,
          `The dynamic import of ${quote(request.specifier.value)} reaches ` +
            `the package binding ${quote(bindingId)}. Dynamic paths to ` +
            "package bindings are closed.",
        ),
      );
    }
  }
  return { edges, diagnostics };
}

/**
 * Refuse every request that reaches a binding without a permitting
 * decision for its importer. A pair without a decision is refused, and so
 * is a pair with both a permitting and a refusing one, so a caller that
 * forgets a module cannot let it through. The result is empty only when
 * every path to every binding is static and decided in its favor.
 */
export function checkFfiApprovalGraph(
  graph: ModuleGraph,
  bindingIds: Iterable<string>,
  decisions: readonly FfiApprovalDecision[],
): readonly Diagnostic[] {
  const decided = new Map<string, Map<string, string | undefined>>();
  for (const { bindingId, importerId, refusal } of decisions) {
    const byImporter = decided.get(bindingId) ?? new Map();
    decided.set(bindingId, byImporter);
    // The first refusal stays, whatever is decided before or after it.
    byImporter.set(importerId, byImporter.get(importerId) ?? refusal);
  }
  const { edges, diagnostics } = ffiApprovalEdges(graph, bindingIds);
  const refused = edges.flatMap(({ request, bindingId }) => {
    const byImporter = decided.get(bindingId);
    const importerId = request.referrer.id;
    if (byImporter?.has(importerId) && byImporter.get(importerId) == null) {
      return [];
    }
    const reason =
      byImporter?.get(importerId) ?? "No approval decision covers the import.";
    return [
      refuse(
        request,
        `The import of ${quote(request.specifier.value)} reaches the ` +
          `package binding ${quote(bindingId)} and is not approved. ${reason}`,
      ),
    ];
  });
  return [...diagnostics, ...refused];
}
