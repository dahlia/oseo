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

import { spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { canonicalizeFileModuleUrl } from "../../../packages/host/src/index.ts";

/** One request to the pinned Node.js resolver. */
export interface OracleRequest {
  /** Active conditions besides `default`. Node.js's own set when absent. */
  readonly conditions?: readonly string[];
  /** The canonical file URL of the importer. */
  readonly importer: string;
  readonly specifier: string;
}

/** What the resolver returned or threw. */
export type OracleAnswer =
  | {
      /** Null when Node.js would have to inspect the source. */
      readonly format: string | null;
      readonly kind: "url";
      readonly url: string;
    }
  | {
      readonly code: string | null;
      readonly kind: "error";
      readonly message: string;
      /** The selected file, when it was a file that could not be found. */
      readonly url?: string;
    };

/** A running resolver subprocess. */
export interface NodeOracle {
  resolve(requests: readonly OracleRequest[]): Promise<readonly OracleAnswer[]>;
}

/**
 * Run the pinned Node.js resolver for as long as `use` takes. Node.js caches
 * manifests and real paths by path, so files that were asked about must not
 * change while it runs.
 */
export async function withNodeOracle<T>(
  use: (oracle: NodeOracle) => Promise<T>,
): Promise<T> {
  // Under Deno the pinned Node.js is the one that mise puts first in PATH.
  const command = "Deno" in globalThis ? "node" : process.execPath;
  const child = spawn(
    command,
    ["--no-warnings", fileURLToPath(new URL("oracle.mjs", import.meta.url))],
    {
      // Options from the environment could add conditions or hooks.
      env: { ...process.env, NODE_OPTIONS: "" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    stderr += text;
  });
  // A failed write is reported below, as an answer that never came.
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  try {
    return await use({
      async resolve(requests) {
        child.stdin.write(`${JSON.stringify(requests)}\n`);
        const line = await lines.next();
        if (line.done === true) {
          throw new Error(`The resolution oracle stopped: ${stderr}`);
        }
        // SAFETY: oracle.mjs writes one answer for each request.
        return JSON.parse(line.value) as readonly OracleAnswer[];
      },
    });
  } finally {
    child.stdin.end();
    await closed;
  }
}

/**
 * Failure classes that the ADR 0033 rules and Node.js 24 have in common. Each
 * names the step of the lookup that ended a request.
 */
export type ResolutionFailure =
  | "directory"
  | "invalid-manifest"
  /** A malformed specifier or target. Node.js blames either for a target. */
  | "invalid-name"
  | "missing-file"
  | "missing-package"
  /** No key matches, no condition matches, or the match is null. */
  | "no-target";

const failures: Readonly<Record<string, ResolutionFailure>> = {
  ERR_INVALID_MODULE_SPECIFIER: "invalid-name",
  ERR_INVALID_PACKAGE_CONFIG: "invalid-manifest",
  ERR_INVALID_PACKAGE_TARGET: "invalid-name",
  ERR_PACKAGE_IMPORT_NOT_DEFINED: "no-target",
  ERR_PACKAGE_PATH_NOT_EXPORTED: "no-target",
  ERR_UNSUPPORTED_DIR_IMPORT: "directory",
};

/** A selected file's canonical URL, or why there is none. */
export type ResolutionOutcome =
  | { readonly failure: ResolutionFailure }
  | { readonly file: string };

/** Drop the query and fragment, which are not part of a file's identity. */
export function fileIdentity(url: string): string {
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  return canonicalizeFileModuleUrl(parsed);
}

/** Reduce an answer to what both resolvers must agree on. */
export function oracleOutcome(answer: OracleAnswer): ResolutionOutcome {
  if (answer.kind === "url") {
    if (!answer.url.startsWith("file:")) {
      throw new Error(`Node.js left the filesystem for ${answer.url}.`);
    }
    return { file: fileIdentity(answer.url) };
  }
  if (answer.code === "ERR_MODULE_NOT_FOUND") {
    // The legacy main lookup reports no URL, but names the path that it tried.
    // A package that was not found is named as it was requested.
    const [, name = ""] =
      /^Cannot find package '(.*)' imported/u.exec(answer.message) ?? [];
    return {
      failure:
        answer.url != null || isAbsolute(name)
          ? "missing-file"
          : "missing-package",
    };
  }
  const failure = failures[answer.code ?? ""];
  if (failure == null) {
    throw new Error(`Unclassified oracle error: ${JSON.stringify(answer)}`);
  }
  return { failure };
}

/**
 * The conditions that ADR 0033 activates, besides `default`. This list is
 * written out so that the resolver's own list is checked, not repeated.
 */
export function adrConditions(
  extraConditions: readonly string[] = [],
): readonly string[] {
  return [...new Set(["import", "oseo", ...extraConditions])].toSorted();
}
