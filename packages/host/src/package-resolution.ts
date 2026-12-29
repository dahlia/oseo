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

import { createHash } from "node:crypto";

import {
  builtinModuleExports,
  isBuiltinModuleSpecifier,
  isPrivateIntrinsicModuleId,
} from "@oseo/compiler";

import type {
  Diagnostic,
  ModuleLoadReferrer,
  ModuleLoadResult,
  ModuleResolutionResult,
  SyntaxModuleSpecifier,
} from "@oseo/compiler";

import { parseLocalFileUrl, type PackageIndex } from "./package-index.ts";

interface FileResolutionFindings {
  /** A URL cannot name a local file. */
  readonly invalidFileUrl: Finding<"resolution", "invalid-file-url">;
  /** The request is outside the admitted specifier forms. */
  readonly unsupportedSpecifier: Finding<"resolution", "unsupported-specifier">;
  /** The exact file was absent. */
  readonly missingFile: Finding<"resolution", "missing-file">;
  /** An exact module target named a directory. */
  readonly directory: Finding<"resolution", "directory">;
  /** The host could not observe the requested file. */
  readonly unreadableFile: Finding<"resolution", "unreadable-file">;
  /** The loader was given an ID other than the observed real path. */
  readonly changedIdentity: Finding<"resolution", "changed-identity">;
  /** A consulted manifest could not be read. */
  readonly unreadableManifest: Finding<"resolution", "unreadable-manifest">;
  /** A manifest was not a UTF-8 JSON object. */
  readonly invalidManifest: Finding<"convention", "invalid-manifest">;
  /** This explicit Node.js builtin is outside the runtime profile. */
  readonly unsupportedBuiltin: Finding<"runtime-api", "unsupported-builtin">;
}

/** Stable classifications reported by the file resolver and loader. */
export const fileModuleResolutionFindings: FileResolutionFindings = {
  invalidFileUrl: { category: "resolution", reason: "invalid-file-url" },
  unsupportedSpecifier: {
    category: "resolution",
    reason: "unsupported-specifier",
  },
  missingFile: { category: "resolution", reason: "missing-file" },
  directory: { category: "resolution", reason: "directory" },
  unreadableFile: { category: "resolution", reason: "unreadable-file" },
  changedIdentity: { category: "resolution", reason: "changed-identity" },
  unreadableManifest: { category: "resolution", reason: "unreadable-manifest" },
  invalidManifest: { category: "convention", reason: "invalid-manifest" },
  unsupportedBuiltin: {
    category: "runtime-api",
    reason: "unsupported-builtin",
  },
};

interface Finding<Category extends string, Reason extends string> {
  readonly category: Category;
  readonly reason: Reason;
}

type FileFinding = FileResolutionFindings[keyof FileResolutionFindings];

type FileFormat =
  | "esm"
  | "commonjs"
  | "json"
  | "typescript"
  | "declaration"
  | "native-addon";

interface ManifestObservation {
  readonly observedUrl: string;
  readonly outcome: "read" | "missing" | "unreadable" | "invalid";
  readonly canonicalUrl?: string;
  readonly digest?: string;
  readonly name?: string;
  readonly version?: string;
}

/** Host observations compatible with the compiler graph boundary. */
interface FileObservation {
  readonly selectedUrl?: string;
  readonly format?: FileFormat;
  readonly scopeManifestUrl?: string;
  readonly manifests?: readonly ManifestObservation[];
  readonly sourceDigest?: string;
}

interface FileDiagnostic extends Diagnostic {
  readonly packageProvenance?: { readonly classification: FileFinding };
}

interface FileResolutionResult extends ModuleResolutionResult {
  readonly diagnostics: readonly FileDiagnostic[];
  readonly observation?: FileObservation;
}

interface FileLoadResult extends ModuleLoadResult {
  readonly diagnostics: readonly FileDiagnostic[];
  readonly observation?: FileObservation;
}

/** Compose the index with the existing builtin identity policy. */
export interface FileModuleResolutionOptions {
  readonly runtimeAbiVersion?: string;
  /** Reserved for installed package map selection. */
  readonly extraConditions?: readonly string[];
}

/** File and synthetic module policy backed by one build's index. */
export interface FileModuleResolution {
  readonly resolver: {
    readonly activeConditions: readonly string[];
    resolve(
      importerId: string,
      specifier: SyntaxModuleSpecifier,
    ): Promise<FileResolutionResult>;
  };
  readonly loader: {
    load(
      canonicalId: string,
      referrer?: ModuleLoadReferrer,
    ): Promise<FileLoadResult>;
  };
  /** Select an entry or Script referrer's canonical URL. */
  resolveEntry(url: string): Promise<FileResolutionResult>;
}

const unreadableMessage = "The module source could not be read.";
const inadmissibleUrlNote =
  "The URL must be local, without encoded separators or malformed escapes.";
const builtinMessage =
  "Only node:process and node:fs builtin modules are supported.";

function diagnostic(
  sourceId: string,
  specifier: SyntaxModuleSpecifier | undefined,
  message: string,
  classification?: FileFinding,
  note?: string,
): FileDiagnostic {
  return {
    byteRange: specifier?.byteRange ?? { end: 0, start: 0 },
    code: "OSEO3001",
    message,
    range: specifier?.range ?? {
      end: { column: 1, line: 1 },
      start: { column: 1, line: 1 },
    },
    sourceId,
    ...(classification == null
      ? null
      : {
          packageProvenance: { classification },
        }),
    ...(note == null ? null : { notes: [note] }),
  };
}

function formatForPath(url: URL): FileFormat | undefined {
  const name = url.pathname;
  if (/\.d\.[cm]?ts$/u.test(name)) return "declaration";
  if (name.endsWith(".json")) return "json";
  if (name.endsWith(".mjs")) return "esm";
  if (/\.(?:cjs|cts)$/u.test(name)) return "commonjs";
  if (/\.m?ts$/u.test(name)) return "typescript";
  if (name.endsWith(".node")) return "native-addon";
  return undefined;
}

interface ManifestFields {
  readonly name?: string;
  readonly version?: string;
}

function isManifestObject(
  value: ManifestFields | null,
): value is ManifestFields {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isString(value: string | undefined): value is string {
  return typeof value === "string";
}

interface ManifestRead {
  readonly observation: ManifestObservation;
  readonly error?: string;
}

interface Scope {
  readonly manifests: readonly ManifestObservation[];
  readonly scopeManifestUrl?: string;
  readonly failure?: {
    readonly classification: FileFinding;
    readonly message: string;
    readonly note: string;
  };
}

/** Resolve exact relative file requests over an injected index. */
export function createIndexedFileModuleResolution(
  index: PackageIndex,
  hashSource: (source: string) => string,
  options: FileModuleResolutionOptions = {},
): FileModuleResolution {
  if (options.extraConditions?.includes("types") === true) {
    throw new Error("The 'types' condition cannot select executable source.");
  }
  if ((options.extraConditions?.length ?? 0) > 0) {
    throw new Error("Extra conditions require installed package resolution.");
  }

  const runtimeAbiVersion = options.runtimeAbiVersion ?? "m5-171";
  const manifestDecoder = new TextDecoder("utf-8", { fatal: true });
  const sourceDecoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const digests = new WeakMap<Uint8Array, string>();
  const manifests = new Map<string, Promise<ManifestRead>>();

  function digest(bytes: Uint8Array): string {
    const prior = digests.get(bytes);
    if (prior != null) return prior;
    const next = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    digests.set(bytes, next);
    return next;
  }

  async function readManifest(observedUrl: string): Promise<ManifestRead> {
    const file = await index.read(observedUrl);
    if (file.kind === "missing") {
      return { observation: { observedUrl, outcome: "missing" } };
    }
    if (file.kind === "io-error") {
      const path = await index.probe(observedUrl);
      return {
        observation: {
          observedUrl,
          outcome: "unreadable",
          ...("canonicalUrl" in path
            ? { canonicalUrl: path.canonicalUrl }
            : null),
        },
        error: file.message,
      };
    }

    const facts = {
      observedUrl,
      canonicalUrl: file.canonicalUrl,
      digest: digest(file.bytes),
    };
    try {
      const parsed: ManifestFields | null = JSON.parse(
        manifestDecoder.decode(file.bytes),
      );
      if (isManifestObject(parsed)) {
        return {
          observation: {
            ...facts,
            outcome: "read",
            ...(isString(parsed.name) ? { name: parsed.name } : null),
            ...(isString(parsed.version) ? { version: parsed.version } : null),
          },
        };
      }
    } catch {
      // Invalid UTF-8 and invalid JSON both invalidate the manifest.
    }
    return { observation: { ...facts, outcome: "invalid" } };
  }

  function observeManifest(url: string): Promise<ManifestRead> {
    const pending = manifests.get(url);
    if (pending != null) return pending;
    const next = readManifest(url);
    manifests.set(url, next);
    return next;
  }

  async function findScope(file: URL): Promise<Scope> {
    const consulted: ManifestObservation[] = [];
    let directory = new URL("./", file);
    while (!directory.pathname.endsWith("/node_modules/")) {
      const url = new URL("package.json", directory).href;
      // eslint-disable-next-line no-await-in-loop -- Stop at the nearest scope.
      const { observation, error } = await observeManifest(url);
      consulted.push(observation);
      switch (observation.outcome) {
        case "read":
          return {
            manifests: consulted,
            scopeManifestUrl: observation.canonicalUrl ?? url,
          };
        case "invalid":
          return {
            manifests: consulted,
            failure: {
              classification: fileModuleResolutionFindings.invalidManifest,
              message: "The package manifest is invalid.",
              note: url,
            },
          };
        case "unreadable":
          return {
            manifests: consulted,
            failure: {
              classification: fileModuleResolutionFindings.unreadableManifest,
              message: "The package manifest could not be read.",
              note: `${url}: ${error ?? "Unknown I/O failure."}`,
            },
          };
        case "missing":
          break;
      }
      const parent = new URL("../", directory);
      if (parent.href === directory.href) break;
      directory = parent;
    }
    return { manifests: consulted };
  }

  async function resolveFile(
    value: string,
    sourceId: string,
    specifier?: SyntaxModuleSpecifier,
  ): Promise<FileResolutionResult> {
    const selected = parseLocalFileUrl(value);
    if (selected == null) {
      const url = URL.parse(value);
      return {
        ...(url?.protocol === "file:"
          ? { observation: { selectedUrl: url.href } }
          : null),
        diagnostics: [
          diagnostic(
            sourceId,
            specifier,
            unreadableMessage,
            fileModuleResolutionFindings.invalidFileUrl,
            inadmissibleUrlNote,
          ),
        ],
      };
    }
    const selectedUrl = selected.href;
    const result = await index.probe(selectedUrl);
    if (result.kind !== "file") {
      const classification =
        result.kind === "directory"
          ? fileModuleResolutionFindings.directory
          : result.kind === "missing"
            ? fileModuleResolutionFindings.missingFile
            : fileModuleResolutionFindings.unreadableFile;
      return {
        diagnostics: [
          diagnostic(
            sourceId,
            specifier,
            unreadableMessage,
            classification,
            result.kind === "directory"
              ? "A module URL must name a file."
              : result.kind === "io-error"
                ? result.message
                : undefined,
          ),
        ],
        observation: { selectedUrl },
      };
    }

    const canonical = parseLocalFileUrl(result.canonicalUrl);
    if (canonical == null) {
      return {
        diagnostics: [
          diagnostic(
            sourceId,
            specifier,
            "The module's real path does not have an admitted file URL.",
            fileModuleResolutionFindings.invalidFileUrl,
          ),
        ],
        observation: { selectedUrl },
      };
    }
    const format = formatForPath(canonical);
    const scope = await findScope(canonical);
    const observation = {
      selectedUrl,
      ...(format == null ? null : { format }),
      ...(scope.scopeManifestUrl == null
        ? null
        : {
            scopeManifestUrl: scope.scopeManifestUrl,
          }),
      manifests: scope.manifests,
    };
    if (scope.failure != null) {
      return {
        diagnostics: [
          diagnostic(
            sourceId,
            specifier,
            scope.failure.message,
            scope.failure.classification,
            scope.failure.note,
          ),
        ],
        observation,
      };
    }

    return { canonicalId: canonical.href, diagnostics: [], observation };
  }

  return {
    resolver: {
      activeConditions: Object.freeze(["import", "oseo"]),
      async resolve(importerId, specifier) {
        const value = specifier.value;
        if (
          isBuiltinModuleSpecifier(value) ||
          isPrivateIntrinsicModuleId(value)
        ) {
          return { canonicalId: value, diagnostics: [] };
        }
        if (value.startsWith("node:")) {
          return {
            diagnostics: [
              diagnostic(
                importerId,
                specifier,
                builtinMessage,
                fileModuleResolutionFindings.unsupportedBuiltin,
              ),
            ],
          };
        }
        if (!value.startsWith("./") && !value.startsWith("../")) {
          return {
            diagnostics: [
              diagnostic(
                importerId,
                specifier,
                `Unsupported module specifier '${value}'.`,
                fileModuleResolutionFindings.unsupportedSpecifier,
              ),
            ],
          };
        }
        const importer = URL.parse(importerId);
        const selected =
          importer?.protocol === "file:" ? URL.parse(value, importer) : null;
        if (selected == null) {
          return {
            diagnostics: [
              diagnostic(
                importerId,
                specifier,
                `Cannot resolve module specifier '${value}'.`,
                fileModuleResolutionFindings.invalidFileUrl,
              ),
            ],
          };
        }
        return await resolveFile(selected.href, importerId, specifier);
      },
    },
    async resolveEntry(url) {
      return await resolveFile(url, url);
    },
    loader: {
      async load(canonicalId, referrer) {
        if (isBuiltinModuleSpecifier(canonicalId)) {
          return {
            diagnostics: [],
            builtin: {
              kind: "builtin",
              specifier: canonicalId,
              sourceHash: hashSource(
                JSON.stringify({
                  exports: builtinModuleExports[canonicalId],
                  runtimeAbiVersion,
                }),
              ),
            },
          };
        }
        const sourceId = referrer?.importerId ?? canonicalId;
        const specifier = referrer?.specifier;
        if (isPrivateIntrinsicModuleId(canonicalId)) {
          return {
            diagnostics: [
              {
                ...diagnostic(
                  sourceId,
                  specifier,
                  "Module absent from the closed source snapshot.",
                ),
                code: "OSEO1001",
              },
            ],
          };
        }
        if (canonicalId.startsWith("node:")) {
          return {
            diagnostics: [
              diagnostic(
                sourceId,
                specifier,
                builtinMessage,
                fileModuleResolutionFindings.unsupportedBuiltin,
              ),
            ],
          };
        }
        const url = parseLocalFileUrl(canonicalId);
        if (url == null) {
          const protocol = URL.parse(canonicalId)?.protocol;
          return {
            diagnostics: [
              diagnostic(
                sourceId,
                specifier,
                protocol == null
                  ? "Invalid module URL."
                  : protocol === "file:"
                    ? unreadableMessage
                    : "Only file module URLs are supported in M4.",
                fileModuleResolutionFindings.invalidFileUrl,
                protocol === "file:" ? inadmissibleUrlNote : undefined,
              ),
            ],
          };
        }
        const format = formatForPath(url);
        const observation = format == null ? {} : { format };
        const file = await index.read(canonicalId);
        if (file.kind !== "file") {
          return {
            diagnostics: [
              diagnostic(
                sourceId,
                specifier,
                unreadableMessage,
                file.kind === "missing"
                  ? fileModuleResolutionFindings.missingFile
                  : fileModuleResolutionFindings.unreadableFile,
                file.kind === "io-error" ? file.message : undefined,
              ),
            ],
            observation,
          };
        }
        if (file.canonicalUrl !== canonicalId) {
          return {
            diagnostics: [
              diagnostic(
                sourceId,
                specifier,
                "The module source has a different canonical URL.",
                fileModuleResolutionFindings.changedIdentity,
              ),
            ],
            observation,
          };
        }

        const source = sourceDecoder.decode(file.bytes);
        const kind = format === "json" ? "json" : "javascript";
        return {
          diagnostics: [],
          source: {
            kind,
            source: kind === "json" ? source.replace(/^\uFEFF+/u, "") : source,
            sourceHash: hashSource(source),
            sourceId: canonicalId,
          },
          observation: { ...observation, sourceDigest: digest(file.bytes) },
        };
      },
    },
  };
}
