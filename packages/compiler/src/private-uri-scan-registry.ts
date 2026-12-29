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
import type { Diagnostic, SourceInput } from "./source.ts";
import type {
  ModuleGraph,
  ModuleGraphResult,
  ModuleSourceFrontend,
  ModuleSourceReceipt,
} from "./syntax.ts";

/** The expected source identity supplied by the trusted composer. */
interface UriScanSourceIdentity {
  readonly canonicalId: string;
  readonly sourceDigest: string;
}

/** Identity of the one private source and its only native consumer. */
export interface PrivateUriScanRegistration extends UriScanSourceIdentity {
  readonly exportName: "scan";
  readonly inclusionSite: "runtime_uri.c#uri_encode";
}

/** Build only from text that matches this registry's expected source. */
interface PrivateUriScanRegistry {
  /** The closed scan source selects no packages, so it returns no trace. */
  buildGraph(source: SourceInput): Promise<Omit<ModuleGraphResult, "trace">>;
}

interface RegisteredUriSource {
  readonly registration: PrivateUriScanRegistration;
  readonly source: string;
}

const registrations = new WeakMap<ModuleGraph, RegisteredUriSource>();

/** Keep the owned scan syntax and proof data stable across compiler stages. */
export function freezeUriScanTree<Value extends object>(value: Value): void {
  for (const child of Object.values(value)) {
    if (child instanceof Object) freezeUriScanTree(child);
  }
  Object.freeze(value);
}

function diagnostic(sourceId: string, message: string): Diagnostic {
  const position = { line: 1, column: 1 };
  return sourceDiagnostic(
    sourceId,
    { range: { start: position, end: position } },
    message,
  );
}

async function sourceDigest(source: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Capture the approved identity and frontend at composition. Loaded source
 * can supply text only for that identity and cannot authorize its own graph.
 * A frontend must attest to the exact text it parsed before its syntax can
 * acquire scan authority.
 */
export function createPrivateUriScanRegistry(
  frontend: ModuleSourceFrontend,
  expected: UriScanSourceIdentity,
): PrivateUriScanRegistry {
  const { canonicalId, sourceDigest: digest } = expected;
  const registration: PrivateUriScanRegistration = Object.freeze({
    canonicalId,
    sourceDigest: digest,
    exportName: "scan",
    inclusionSite: "runtime_uri.c#uri_encode",
  });
  const parse = frontend.parseModule.bind(frontend);
  return {
    async buildGraph(source) {
      const snapshot = Object.freeze({
        source: source.source,
        sourceId: source.sourceId,
        sourceHash: digest,
      });
      const url = URL.canParse(canonicalId) ? new URL(canonicalId) : undefined;
      if (
        snapshot.sourceId !== canonicalId ||
        url?.protocol !== "file:" ||
        url.href !== canonicalId ||
        url.host ||
        url.search ||
        url.hash
      ) {
        return {
          diagnostics: [
            diagnostic(
              snapshot.sourceId,
              "Source is outside the private URI scan registration.",
            ),
          ],
        };
      }
      if (
        !snapshot.source.isWellFormed() ||
        (await sourceDigest(snapshot.source)) !== digest
      ) {
        return {
          diagnostics: [
            diagnostic(canonicalId, "Stale private URI scan source."),
          ],
        };
      }
      const loader = createFfiModuleLoader(
        new Map([[canonicalId, { diagnostics: [], source: snapshot }]]),
        [],
        registerUriScanImports(canonicalId),
      );
      const result = await buildModuleGraph(
        {
          parseModule(input) {
            const receipts: ModuleSourceReceipt[] = [];
            const parsed = parse(input, (receipt) => {
              // A returned parse may already be shared or cached.
              receipts.push(structuredClone(receipt));
            });
            if (parsed.diagnostics.length > 0) return parsed;
            const [receipt] = receipts;
            if (
              receipts.length !== 1 ||
              receipt?.module.sourceId !== canonicalId ||
              parsed.sourceId !== canonicalId ||
              receipt.source !== input.source
            ) {
              return {
                diagnostics: [
                  diagnostic(canonicalId, "Stale private URI scan parse."),
                ],
                parsed: false,
                sourceId: canonicalId,
              };
            }
            const issue = receipt.privateEntryIssue;
            if (issue != null) {
              return {
                diagnostics: [
                  sourceDiagnostic(
                    canonicalId,
                    issue,
                    "Statement is outside the closed private URI scan grammar.",
                  ),
                ],
                parsed: false,
                sourceId: canonicalId,
              };
            }
            freezeUriScanTree(receipt.module);
            return { ...parsed, module: receipt.module };
          },
        },
        loader,
        {
          resolve: async (_, specifier) =>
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
      const { graph } = result;
      if (graph == null) return result;
      freezeUriScanTree(graph);
      registrations.set(
        graph,
        Object.freeze({ registration, source: snapshot.source }),
      );
      return { diagnostics: [], graph };
    },
  };
}

/** Hand-built graphs and copies cannot select the scan proof path. */
export function privateUriScanRegistration(
  graph: ModuleGraph,
): RegisteredUriSource | undefined {
  return registrations.get(graph);
}
