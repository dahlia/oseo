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
  ModuleFileObservation as FileObservation,
  ModuleManifestObservation as ManifestObservation,
  ModulePackageObservation,
  PackageFindingClassification as FileFinding,
  ModuleLoadReferrer,
  ModuleLoadResult,
  ModuleResolutionResult,
  SyntaxModuleSpecifier,
} from "@oseo/compiler";

import { parseLocalFileUrl, type PackageIndex } from "./package-index.ts";

import { fileFormat, formatRefusal } from "./package-format.ts";
import {
  parseBareRequest,
  selectMap,
  type BareRequest,
  type Choice,
  type Target,
} from "./package-target.ts";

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

interface FileDiagnostic extends Diagnostic {
  readonly packageProvenance?: { readonly classification: FileFinding };
}

interface FileResolutionResult extends ModuleResolutionResult {
  /** Whether the installed format policy selected the entry goal. */
  readonly installed?: true;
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
  /**
   * Treat direct files in this existing tree as project sources even
   * inside an install. Nested dependencies retain installed formats.
   * Ownership, manifest scope and private entry checks are unchanged.
   */
  readonly projectRootUrl?: string;
  /** Additional executable conditions. The types condition is forbidden. */
  readonly extraConditions?: readonly string[];
}

/** File and synthetic module policy backed by one build's index. */
export interface FileModuleResolution {
  /** Reject a later installed boundary that would require a Module goal. */
  recordScriptGoal?(canonicalId: string): void;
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

interface ManifestFields {
  readonly main?: string;
  readonly type?: string;
  readonly imports?: Target;
  readonly exports?: Target;
  readonly name?: string;
  readonly version?: string;
}

function isManifestObject(
  value: ManifestFields | null,
): value is ManifestFields {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isString(value: string | Failure | undefined): value is string {
  return typeof value === "string";
}

interface ManifestRead {
  readonly fields?: ManifestFields;
  readonly observation: ManifestObservation;
  readonly error?: string;
}

interface Scope {
  readonly directory: string;
  readonly fields: ManifestFields;
  readonly manifestUrl: string;
}

interface Failure {
  readonly kind: "failed";
  readonly classification: FileFinding;
  readonly message: string;
  readonly note?: string;
  readonly selectedUrl?: string;
}

function missing(reason: string, message: string): Failure {
  return {
    kind: "failed",
    classification: { category: "resolution", reason },
    message,
  };
}

function ownershipConflict(id: string): Failure {
  return {
    ...missing(
      "conflicting-package",
      "A file conflicts with its installed package.",
    ),
    note: id,
  };
}

function outside(selectedUrl: string): Failure {
  return {
    ...missing("outside-package", "The target leaves its package."),
    selectedUrl,
  };
}

function contains(root: string, file: string): boolean {
  if (!file.startsWith(root)) return false;
  const path = new URL(file).pathname.slice(new URL(root).pathname.length);
  return !decodeURIComponent(path).split("/").includes("node_modules");
}

function directoryUrl(url: string): string {
  return url.endsWith("/") ? url : url + "/";
}

/** Canonicalize the caller's explicit project before applying its policy. */
async function projectDirectory(
  index: PackageIndex,
  value: string,
): Promise<string | Failure> {
  const failure = missing(
    "invalid-project-root",
    "The project root must be a local file URL of an existing directory.",
  );
  const url = parseLocalFileUrl(value);
  if (url == null || !/^file:\//iu.test(value) || /[?#]/u.test(value))
    return failure;
  const probe = await index.probe(url.href);
  if (probe.kind !== "directory") return failure;
  return directoryUrl(probe.canonicalUrl);
}

function* ancestors(file: URL): Generator<URL> {
  let directory = new URL("./", file);
  while (true) {
    yield directory;
    const parent = new URL("../", directory);
    if (parent.href === directory.href) return;
    directory = parent;
  }
}

/** A direct path can identify an installed root even without a manifest. */
function installedRoot(url: URL): string | undefined {
  const marker = "/node_modules/";
  const start = url.pathname.lastIndexOf(marker);
  if (start < 0) return undefined;
  const parent = start + marker.length;
  const rest = url.pathname.slice(parent).split("/");
  const size = rest[0]?.startsWith("@") ? 2 : 1;
  if (rest.length <= size) return undefined;
  const root = new URL(url.href);
  root.pathname =
    url.pathname.slice(0, parent) + rest.slice(0, size).join("/") + "/";
  return root.href;
}

function packageFacts(
  rootUrl: string,
  manifest?: ManifestObservation,
): ModulePackageObservation {
  return {
    rootUrl,
    ...(manifest?.canonicalUrl == null
      ? null
      : { manifestUrl: manifest.canonicalUrl }),
    ...(manifest?.name == null ? null : { name: manifest.name }),
    ...(manifest?.version == null ? null : { version: manifest.version }),
  };
}

const variants = [".js", ".json", ".node"];

/** Legacy main is a path. Treat URL metacharacters as filename bytes. */
async function legacy(
  index: PackageIndex,
  boundary: string,
  main: string | undefined,
): Promise<Choice> {
  const candidates: string[] = [];
  if (isString(main)) {
    if (main.startsWith("/") || /[\\\0]/u.test(main) || !main.isWellFormed())
      return outside(boundary);
    const path = "./" + main.split("/").map(encodeURIComponent).join("/");
    candidates.push(
      path,
      ...variants.map((ext) => path + ext),
      ...variants.map((ext) => path + "/index" + ext),
    );
  }
  candidates.push(...variants.map((ext) => "./index" + ext));
  for (const path of candidates) {
    const selectedUrl = new URL(path, boundary).href;
    if (!contains(boundary, selectedUrl)) return outside(selectedUrl);
    // eslint-disable-next-line no-await-in-loop -- Probe in legacy order.
    const result = await index.probe(selectedUrl);
    if (result.kind === "file" || result.kind === "io-error")
      return { kind: "selected", selectedUrl, boundary };
  }
  return missing("missing-file", unreadableMessage);
}

interface AcceptedFile {
  readonly format?: FileObservation["format"];
  readonly root?: string;
  readonly scope?: Scope;
}

/** Resolve exact files and installed packages over an injected index. */
export function createIndexedFileModuleResolution(
  index: PackageIndex,
  hashSource: (source: string) => string,
  options: FileModuleResolutionOptions = {},
): FileModuleResolution {
  if (options.extraConditions?.includes("types") === true) {
    throw new Error("The 'types' condition cannot select executable source.");
  }
  const conditions = new Set([
    "import",
    "oseo",
    ...(options.extraConditions ?? []),
  ]);
  conditions.delete("default");

  const runtimeAbiVersion = options.runtimeAbiVersion ?? "m5-172";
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
          fields: parsed,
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

  const { projectRootUrl } = options;
  let project: Promise<string | Failure> | undefined;
  // Only explicit package walks establish new boundaries. Inferring a
  // node_modules owner must not turn the whole project into a bare lookup.
  const roots = new Set<string>();
  const accepted = new Map<string, AcceptedFile>();
  const scripts = new Set<string>();
  function owner(url: URL): string | undefined {
    let root = installedRoot(url);
    for (const known of roots) {
      if (known.length > (root?.length ?? 0) && contains(known, url.href))
        root = known;
    }
    return root;
  }

  /**
   * A workspace may be found by path before the package walk reaches it.
   * Check every earlier file, including leaves with no outgoing requests.
   * The compiler repeats outgoing lookups after the assignment.
   */
  function admitRoot(root: string): Failure | undefined {
    if (roots.has(root)) return undefined;
    for (const [id, earlier] of accepted) {
      if (!contains(root, id)) continue;
      if (earlier.root != null && earlier.root.length > root.length) continue;
      const scope = earlier.scope;
      const format = fileFormat(
        new URL(id),
        true,
        scope?.fields.type === "module",
      );
      if (
        scripts.has(id) ||
        (earlier.root != null && earlier.root !== root) ||
        (scope != null && !scope.directory.startsWith(root)) ||
        formatRefusal(format, true) != null
      )
        return ownershipConflict(id);
    }
    roots.add(root);
    return undefined;
  }

  /** Keep every consulted manifest, even across discarded array branches. */
  function lookup() {
    const consulted = new Map<string, ManifestObservation>();
    async function manifestAt(
      directory: string,
    ): Promise<Scope | Failure | undefined> {
      const url = directory + "package.json";
      const { observation, fields, error } = await observeManifest(url);
      consulted.set(url, observation);
      if (fields != null)
        return {
          directory,
          fields,
          manifestUrl: observation.canonicalUrl ?? url,
        };
      if (observation.outcome === "invalid")
        return {
          kind: "failed",
          classification: fileModuleResolutionFindings.invalidManifest,
          message: "The package manifest is invalid.",
          note: url,
        };
      if (observation.outcome === "unreadable")
        return {
          kind: "failed",
          classification: fileModuleResolutionFindings.unreadableManifest,
          message: "The package manifest could not be read.",
          note: url + ": " + (error ?? "Unknown I/O failure."),
        };
      return undefined;
    }

    async function findScope(file: URL, root?: string) {
      for (const directory of ancestors(file)) {
        if (directory.pathname.endsWith("/node_modules/")) break;
        // eslint-disable-next-line no-await-in-loop -- Nearest scope wins.
        const result = await manifestAt(directory.href);
        if (result != null || directory.href === root) return result;
      }
      return undefined;
    }

    async function bare(
      request: BareRequest,
      origin: URL,
      scope: Scope | undefined,
    ): Promise<Choice> {
      const { name: requestedName, subpath: key } = request;
      if (
        scope?.fields.name === requestedName &&
        scope.fields.exports != null
      ) {
        const result = await selectMap({
          ...scope,
          map: "exports",
          value: scope.fields.exports,
          key,
          conditions,
        });
        // A block or a missing file can end the request before the selected
        // file supplies package facts. Keep the known instance here too.
        const root = owner(origin);
        if (root == null) return { ...result, package: { requestedName } };
        const manifest = root + "package.json";
        if (!consulted.has(manifest)) await manifestAt(root);
        return {
          ...result,
          package: {
            requestedName,
            ...packageFacts(root, consulted.get(manifest)),
          },
        };
      }
      // URL parsing trims trailing spaces and control characters. Preserve
      // the validated name, including the slash in a scoped request.
      const path = "./node_modules/" + encodeURI(requestedName);
      for (const directory of ancestors(origin)) {
        if (directory.pathname.endsWith("/node_modules/")) continue;
        const url = new URL(path, directory);
        // eslint-disable-next-line no-await-in-loop -- Nearest directory wins.
        const probe = await index.probe(url.href);
        if (probe.kind === "io-error")
          return {
            ...missing(
              "unreadable-package",
              "The package directory could not be read.",
            ),
            package: { requestedName },
            note: probe.message,
          };
        if (probe.kind !== "directory") continue;
        const root = directoryUrl(probe.canonicalUrl);
        // eslint-disable-next-line no-await-in-loop -- Never try a higher copy.
        const pkg = await manifestAt(root);
        const facts = {
          requestedName,
          ...packageFacts(root, consulted.get(root + "package.json")),
        };
        if (pkg != null && "kind" in pkg) return { ...pkg, package: facts };
        let choice: Choice;
        if (pkg?.fields.exports != null) {
          // eslint-disable-next-line no-await-in-loop -- Select only this copy.
          choice = await selectMap({
            ...pkg,
            map: "exports",
            value: pkg.fields.exports,
            key,
            conditions,
          });
        } else if (key === ".") {
          // eslint-disable-next-line no-await-in-loop -- Only this copy's main.
          choice = await legacy(index, root, pkg?.fields.main);
        } else {
          choice = {
            kind: "selected",
            selectedUrl: new URL(key, root).href,
            boundary: root,
          };
        }
        return { ...choice, package: facts };
      }
      return {
        ...missing(
          "missing-package",
          "Package not found: " + requestedName + ".",
        ),
        package: { requestedName },
      };
    }

    async function byName(importer: URL, value: string): Promise<Choice> {
      const request = parseBareRequest(value);
      if (
        request == null &&
        (!value.startsWith("#") || value === "#" || value.endsWith("/"))
      )
        return missing("invalid-specifier", "Invalid package specifier.");
      const scope = await findScope(importer, owner(importer));
      if (scope != null && "kind" in scope) return scope;
      if (request != null) return await bare(request, importer, scope);
      if (scope == null || scope.fields.imports == null)
        return missing(
          "undefined-import",
          "The package import is not defined.",
        );
      return await selectMap({
        ...scope,
        map: "imports",
        value: scope.fields.imports,
        key: value,
        conditions,
        external: (target) => bare(target, new URL(scope.directory), scope),
      });
    }

    return { byName, findScope, manifestAt, consulted };
  }

  async function resolveFile(
    value: string,
    sourceId: string,
    specifier?: SyntaxModuleSpecifier,
  ): Promise<FileResolutionResult> {
    const { byName, findScope, manifestAt, consulted } = lookup();
    const importer =
      specifier == null ? undefined : parseLocalFileUrl(sourceId);
    let facts: FileObservation = {};
    function refuse(failure: Omit<Failure, "kind">): FileResolutionResult {
      return {
        diagnostics: [
          diagnostic(
            sourceId,
            specifier,
            failure.message,
            failure.classification,
            failure.note,
          ),
        ],
        observation: {
          ...facts,
          ...(failure.selectedUrl == null
            ? null
            : { selectedUrl: failure.selectedUrl }),
          ...(consulted.size === 0
            ? null
            : { manifests: [...consulted.values()] }),
        },
      };
    }
    const directory =
      projectRootUrl == null
        ? undefined
        : await (project ??= projectDirectory(index, projectRootUrl));
    if (directory != null && !isString(directory)) return refuse(directory);
    let boundary: string | undefined;
    let selectedUrl = value;
    if (specifier != null && !/^file:\//iu.test(value)) {
      const relative = value.startsWith("./") || value.startsWith("../");
      if (!relative && (!value || value.startsWith("/") || URL.canParse(value)))
        return refuse({
          classification: fileModuleResolutionFindings.unsupportedSpecifier,
          message: "Unsupported module specifier '" + value + "'.",
        });
      if (importer == null)
        return refuse({
          classification: fileModuleResolutionFindings.invalidFileUrl,
          message: "Cannot resolve module specifier '" + value + "'.",
        });
      if (relative) {
        selectedUrl = new URL(value, importer).href;
      } else {
        const choice = await byName(importer, value);
        facts = {
          ...(choice.package == null ? null : { package: choice.package }),
          ...(choice.selection == null
            ? null
            : { selection: choice.selection }),
        };
        if (choice.kind !== "selected") return refuse(choice);
        boundary = choice.boundary;
        selectedUrl = choice.selectedUrl;
      }
    }
    const selected = parseLocalFileUrl(selectedUrl);
    if (selected == null) {
      const url = URL.parse(selectedUrl);
      return refuse({
        classification: fileModuleResolutionFindings.invalidFileUrl,
        message: unreadableMessage,
        note: inadmissibleUrlNote,
        ...(url?.protocol === "file:" ? { selectedUrl: url.href } : null),
      });
    }
    selectedUrl = selected.href;
    facts = { ...facts, selectedUrl };
    if (boundary != null && !contains(boundary, selectedUrl))
      return refuse(outside(selectedUrl));
    const result = await index.probe(selectedUrl);
    if (result.kind !== "file") {
      const classification =
        result.kind === "directory"
          ? fileModuleResolutionFindings.directory
          : result.kind === "missing"
            ? fileModuleResolutionFindings.missingFile
            : fileModuleResolutionFindings.unreadableFile;
      return refuse({
        classification,
        message: unreadableMessage,
        ...(result.kind === "directory"
          ? { note: "A module URL must name a file." }
          : result.kind === "io-error"
            ? { note: result.message }
            : null),
      });
    }
    const canonical = parseLocalFileUrl(result.canonicalUrl);
    if (canonical == null)
      return refuse({
        classification: fileModuleResolutionFindings.invalidFileUrl,
        message: "The module's real path does not have an admitted file URL.",
      });
    if (boundary != null && !contains(boundary, canonical.href))
      return refuse(outside(selectedUrl));

    const selectedRoot = facts.package?.rootUrl;
    const knownRoot = owner(canonical);
    // An outer package cannot claim a file below an established workspace.
    // admitRoot checks the reverse order when the child is found later.
    if (
      selectedRoot != null &&
      knownRoot != null &&
      knownRoot.length > selectedRoot.length
    )
      return refuse(ownershipConflict(canonical.href));
    const root = selectedRoot ?? knownRoot;
    const installed =
      root != null &&
      (directory == null ||
        !contains(directory, canonical.href) ||
        facts.package?.requestedName != null ||
        roots.has(root));
    const scope = await findScope(canonical, root);
    if (scope != null && "kind" in scope) return refuse(scope);
    const format = fileFormat(
      canonical,
      installed,
      scope?.fields.type === "module",
    );
    facts = {
      ...facts,
      ...(format == null ? null : { format }),
      ...(scope == null ? null : { scopeManifestUrl: scope.manifestUrl }),
    };
    if (root != null) {
      const manifest = await manifestAt(root);
      const observed = consulted.get(root + "package.json");
      facts = {
        ...facts,
        package: { ...facts.package, ...packageFacts(root, observed) },
      };
      if (manifest != null && "kind" in manifest) return refuse(manifest);
      if (installed) {
        const refusal = formatRefusal(
          format,
          importer != null && contains(root, importer.href),
        );
        if (refusal != null) return refuse(refusal);
      }
      if (selectedRoot != null) {
        const conflict = admitRoot(selectedRoot);
        if (conflict != null) return refuse(conflict);
      }
    }
    accepted.set(canonical.href, {
      format,
      ...(root == null ? null : { root }),
      ...(scope == null ? null : { scope }),
    });
    return {
      ...(specifier == null && installed ? { installed: true as const } : null),
      canonicalId: canonical.href,
      diagnostics: [],
      observation: { ...facts, manifests: [...consulted.values()] },
    };
  }

  return {
    recordScriptGoal(canonicalId) {
      scripts.add(canonicalId);
    },
    resolver: {
      activeConditions: Object.freeze([...conditions].toSorted()),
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
        return await resolveFile(value, importerId, specifier);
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
        // Direct loads must pass the same checks as a resolved entry.
        const direct = accepted.has(canonicalId)
          ? undefined
          : await resolveFile(canonicalId, sourceId);
        if (direct != null && direct.diagnostics.length > 0) return direct;
        const format = accepted.get(canonicalId)?.format;
        const observation =
          direct?.observation ?? (format == null ? {} : { format });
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
