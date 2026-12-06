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

import { sourceDiagnostic } from "./hir-build.ts";
import { createFfiModuleLoader } from "./internal-ffi.ts";
import { buildModuleGraph } from "./modules.ts";
import {
  privateStringModuleId,
  registerUriScanImports,
} from "./private-intrinsics.ts";
import type {
  LoadedModuleSource,
  ModuleGraph,
  ModuleGraphResult,
  ModuleSourceFrontend,
} from "./syntax.ts";

/** Identity of the one private source and its only native consumer. */
export interface PrivateUriScanRegistration {
  readonly canonicalId: string;
  readonly exportName: "scan";
  readonly inclusionSite: "runtime_uri.c#uri_encode";
}

interface RegisteredUriSource {
  readonly registration: PrivateUriScanRegistration;
  readonly source: string;
}

const registrations = new WeakMap<ModuleGraph, RegisteredUriSource>();

/** Own the graph and all parsed data before attaching registry authority. */
function freezeGraph<Value extends object>(value: Value): void {
  for (const child of Object.values(value)) {
    if (child instanceof Object) freezeGraph(child);
  }
  Object.freeze(value);
}

/**
 * Discover the scan from a single runtime-owned source snapshot. The scan's
 * intrinsics can only be linked in this graph, and the graph is tied to the
 * snapshot by object identity. This entry point is internal to the compiler.
 */
export async function buildPrivateUriScanGraph(
  frontend: ModuleSourceFrontend,
  source: LoadedModuleSource,
): Promise<ModuleGraphResult> {
  const snapshot = { ...source };
  const canonicalId = snapshot.sourceId;
  const url = URL.canParse(canonicalId) ? new URL(canonicalId) : undefined;
  if (
    url?.protocol !== "file:" ||
    url.href !== canonicalId ||
    url.search ||
    url.hash ||
    !snapshot.sourceHash
  ) {
    const position = { line: 1, column: 1 };
    return {
      diagnostics: [
        sourceDiagnostic(
          canonicalId,
          { range: { start: position, end: position } },
          "Expected one canonical private URI scan source.",
        ),
      ],
    };
  }
  const loader = createFfiModuleLoader(
    new Map([[canonicalId, { diagnostics: [], source: snapshot }]]),
    [],
    registerUriScanImports(canonicalId),
  );
  const result = await buildModuleGraph(
    frontend,
    loader,
    {
      resolve: (_, specifier) =>
        specifier.value === privateStringModuleId
          ? { canonicalId: privateStringModuleId, diagnostics: [] }
          : {
              diagnostics: [
                sourceDiagnostic(
                  canonicalId,
                  specifier,
                  "Unregistered private URI scan dependency.",
                ),
              ],
            },
    },
    canonicalId,
  );
  if (result.graph == null) return result;
  const graph = structuredClone(result.graph);
  freezeGraph(graph);
  registrations.set(
    graph,
    Object.freeze({
      registration: Object.freeze({
        canonicalId,
        exportName: "scan",
        inclusionSite: "runtime_uri.c#uri_encode",
      }),
      source: snapshot.source,
    }),
  );
  return { diagnostics: [], graph };
}

/** Hand-built graphs and copies cannot select the scan proof path. */
export function privateUriScanRegistration(
  graph: ModuleGraph,
): RegisteredUriSource | undefined {
  return registrations.get(graph);
}
