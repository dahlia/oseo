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

import { realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import type { Diagnostic } from "../../../packages/compiler/src/index.ts";
import {
  createFileModuleResolution,
  createPackageIndex,
  type FileModuleResolution,
} from "../../../packages/host/src/index.ts";
import {
  fileIdentity,
  type OracleAnswer,
  type ResolutionFailure,
  type ResolutionOutcome,
} from "./node-oracle.ts";

/** Resolve one specifier as a build would, without loading its target. */
export type HostResolution = Awaited<
  ReturnType<FileModuleResolution["resolver"]["resolve"]>
>;

/** A resolver over the files on disk, with one build's observations. */
export function openResolver(
  extraConditions: readonly string[] = [],
): FileModuleResolution {
  return createFileModuleResolution(createPackageIndex(), { extraConditions });
}

/** Resolve a specifier whose position in its source does not matter. */
export async function resolveSpecifier(
  { resolver }: FileModuleResolution,
  importer: string,
  value: string,
): Promise<HostResolution> {
  return await resolver.resolve(importer, {
    byteRange: { end: value.length, start: 0 },
    range: {
      end: { column: value.length + 1, line: 1 },
      start: { column: 1, line: 1 },
    },
    value,
  });
}

/** The host's stable reasons, grouped as Node.js's error codes are. */
const failures: Readonly<Record<string, ResolutionFailure>> = {
  "blocked-target": "no-target",
  directory: "directory",
  "invalid-manifest": "invalid-manifest",
  "invalid-package-map": "invalid-manifest",
  "invalid-package-target": "invalid-name",
  "invalid-specifier": "invalid-name",
  "missing-file": "missing-file",
  "missing-package": "missing-package",
  "not-exported": "no-target",
  "require-only": "no-target",
  "undefined-import": "no-target",
  "unsupported-specifier": "invalid-name",
};

/** Formats that Node.js would load, or refuse later than its resolver. */
const formats: ReadonlySet<string> = new Set([
  "commonjs-dependency",
  "commonjs-entry",
  "native-addon",
]);

/** The real package directory that holds a file, or none for the project. */
function packageDirectory(url: string): string | undefined {
  return /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/u.exec(url)?.[0];
}

/**
 * The finding that must keep a selected file out of the program, given the
 * format that ADR 0033 gives it. The other formats are admitted. A CommonJS
 * file is a dependency for its own package and an entry for any other.
 * Both URLs are real paths in a tree without workspaces.
 */
export function refusal(
  format: string,
  importer: string,
  target: string,
): string | undefined {
  if (format !== "commonjs") {
    return format === "native-addon" ? "native-addon" : undefined;
  }
  return packageDirectory(importer) === packageDirectory(target)
    ? "commonjs-dependency"
    : "commonjs-entry";
}

/** The class of a lookup that selected no file. */
export function hostFailure(finding: Diagnostic | undefined): {
  readonly failure: ResolutionFailure;
} {
  const reason = finding?.packageProvenance?.classification.reason ?? "";
  const failure = failures[reason];
  if (failure == null) {
    throw new Error(`Unclassified finding: ${JSON.stringify(finding)}`);
  }
  return { failure };
}

/** Reduce a result to what both resolvers must agree on. */
export async function hostOutcome(
  result: HostResolution,
): Promise<ResolutionOutcome> {
  if (result.canonicalId != null) return { file: result.canonicalId };
  const [finding] = result.diagnostics;
  const reason = finding?.packageProvenance?.classification.reason ?? "";
  const selected = result.observation?.selectedUrl;
  if (formats.has(reason) && selected != null) {
    // The lookup itself succeeded, and only the file's format is refused.
    const path = await realpath(new URL(fileIdentity(selected)));
    return { file: fileIdentity(pathToFileURL(path).href) };
  }
  return hostFailure(finding);
}

/**
 * The format that ADR 0033 gives an installed file whose URL Node.js
 * selected. Node.js inspects a *.js* file without a package type, and Oseo
 * takes it as CommonJS.
 */
export function installedFormat(
  answer: OracleAnswer & { readonly kind: "url" },
): string {
  if (fileIdentity(answer.url).endsWith(".node")) return "native-addon";
  return answer.format === "module" ? "esm" : (answer.format ?? "commonjs");
}
