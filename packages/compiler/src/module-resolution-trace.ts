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

import type {
  ByteRange,
  Diagnostic,
  ModulePackageObservation,
  ModuleRequestSite,
  ModuleSelectionStep,
  PackageFindingClassification,
  SourceRange,
} from "./source.ts";

/** Format of a file module. Synthetic modules and unknown facts omit it. */
export type ModuleFileFormat =
  | "commonjs"
  | "declaration"
  | "esm"
  | "json"
  | "native-addon"
  | "typescript"
  | "unknown";

/** One manifest lookup, retained whether or not the request succeeded. */
export interface ModuleManifestObservation {
  readonly canonicalUrl?: string;
  /** `sha256:` and lowercase hexadecimal digits over the bytes read. */
  readonly digest?: string;
  readonly name?: string;
  readonly observedUrl: string;
  readonly outcome: "invalid" | "missing" | "read" | "unreadable";
  readonly version?: string;
}

/**
 * File facts that a resolver or loader reports beside its result. A host
 * leaves out what it did not establish, and a failure keeps the facts known
 * when it occurred.
 */
export interface ModuleFileObservation {
  readonly format?: ModuleFileFormat;
  /** Manifests consulted for this result, in lookup order. */
  readonly manifests?: readonly ModuleManifestObservation[];
  readonly package?: ModulePackageObservation;
  /** Nearest manifest, which may be nested below the package root. */
  readonly scopeManifestUrl?: string;
  /** The target before real-path normalization. */
  readonly selectedUrl?: string;
  readonly selection?: readonly ModuleSelectionStep[];
  /** `sha256:` and lowercase hexadecimal digits over the source bytes. */
  readonly sourceDigest?: string;
}

/** What a caller knows about an entry or Script it already resolved. */
export interface ModuleRootObservation {
  readonly observation?: ModuleFileObservation;
  /** The path or URL as the user wrote it. */
  readonly writtenPath?: string;
}

/**
 * Classifications that graph discovery and linking assign. A host's own
 * classification takes precedence over them.
 */
interface CompilerFindings {
  /** Linked source that a later compilation stage rejected. */
  readonly compile: PackageFindingClassification;
  /** The host reported two different facts about one input. */
  readonly contradictoryObservation: PackageFindingClassification;
  /** An import attribute that the request's module kind does not accept. */
  readonly importAttribute: PackageFindingClassification;
  /** JSON text that is malformed or exceeds the compiler's limits. */
  readonly json: PackageFindingClassification;
  /** An import or export name that linking could not bind. */
  readonly link: PackageFindingClassification;
  /** A module kind that the request or entry position does not admit. */
  readonly moduleKind: PackageFindingClassification;
  /** Source that the frontend rejected. */
  readonly parse: PackageFindingClassification;
  /** A private or FFI module requested outside its trusted importers. */
  readonly privateModule: PackageFindingClassification;
  /** The loader failed without a classification. */
  readonly unloadable: PackageFindingClassification;
  /** The resolver failed without a classification. */
  readonly unresolved: PackageFindingClassification;
}

export const compilerFindings: CompilerFindings = {
  compile: { category: "language", reason: "compile" },
  contradictoryObservation: {
    category: "resolution",
    reason: "contradictory-observation",
  },
  importAttribute: { category: "language", reason: "import-attribute" },
  json: { category: "format", reason: "json-source" },
  link: { category: "language", reason: "link" },
  moduleKind: { category: "format", reason: "module-kind" },
  parse: { category: "language", reason: "parse" },
  privateModule: { category: "resolution", reason: "private-module" },
  unloadable: { category: "resolution", reason: "unloadable" },
  unresolved: { category: "resolution", reason: "unresolved" },
};

/** A manifest URL and the trace record of its read, when one exists. */
export interface ModuleTraceManifestReference {
  /** Index in {@link ModuleResolutionTrace.manifests}. */
  readonly manifest?: number;
  readonly url: string;
}

/** Package facts that roots, visits, and requests share. */
export interface ModuleTraceFacts {
  readonly format?: ModuleFileFormat;
  /** Index in {@link ModuleResolutionTrace.packages}. */
  readonly package?: number;
  /** The nearest manifest, separate from the package's root manifest. */
  readonly scope?: ModuleTraceManifestReference;
}

/** An entry module or Script referrer from which discovery started. */
export interface ModuleTraceRoot extends ModuleTraceFacts {
  readonly canonicalId: string;
  readonly kind: "module" | "script";
  /** Indices in {@link ModuleResolutionTrace.manifests}. */
  readonly manifests?: readonly number[];
  readonly selectedUrl?: string;
  readonly sourceDigest?: string;
  readonly writtenPath?: string;
}

/** One package instance, identified by its real directory when known. */
export interface ModuleTracePackage {
  readonly index: number;
  readonly manifest?: ModuleTraceManifestReference;
  readonly name?: string;
  readonly rootUrl?: string;
  readonly version?: string;
}

/** One manifest URL, in the order the build first consulted it. */
export interface ModuleTraceManifest extends ModuleManifestObservation {
  readonly index: number;
}

/** One module that discovery asked the loader for. */
export interface ModuleTraceVisit extends ModuleTraceFacts {
  readonly canonicalId: string;
  readonly index: number;
  readonly kind: "file" | "synthetic";
  /**
   * `loaded` means that no request reached the frontend with the module. It
   * is the final state of a synthetic module and of a source that every
   * request was refused for.
   */
  readonly outcome: "load-failed" | "loaded" | "parse-failed" | "parsed";
  readonly sourceDigest?: string;
  /** Content identity from the loader, as in the module graph. */
  readonly sourceHash?: string;
}

/** One written request, including repeated and failed ones. */
export interface ModuleTraceRequest extends ModuleTraceFacts {
  readonly attributes: readonly {
    readonly key: string;
    readonly value: string;
  }[];
  readonly byteRange: ByteRange;
  readonly canonicalId?: string;
  readonly edgeKind: ModuleRequestSite["edgeKind"];
  readonly index: number;
  /** Indices in {@link ModuleResolutionTrace.manifests}, in lookup order. */
  readonly manifests?: readonly number[];
  /**
   * `invalid-attributes` fails before lookup and `unresolved` during it.
   * `refused` has a target that this request may not use. The outcome of a
   * `resolved` request's target is in its visit.
   */
  readonly outcome:
    | "invalid-attributes"
    | "refused"
    | "resolved"
    | "unresolved";
  readonly range: SourceRange;
  readonly referrer: ModuleRequestSite["referrer"];
  readonly requestedPackage?: string;
  readonly selectedUrl?: string;
  readonly selection?: readonly ModuleSelectionStep[];
  readonly specifier: string;
  /** Index in {@link ModuleResolutionTrace.visits}. */
  readonly visit?: number;
}

/** One graph diagnostic and the records it concerns. */
export interface ModuleTraceFailure {
  readonly diagnostic: Diagnostic;
  /** Index in {@link ModuleResolutionTrace.requests}. */
  readonly request?: number;
  /** Index in {@link ModuleResolutionTrace.visits}. */
  readonly visit?: number;
}

/**
 * What graph discovery observed, on success and on failure. Every list is
 * in discovery order and request order follows the source, so the trace does
 * not depend on when I/O completes. It carries observations only: compiling
 * needs the graph itself, and no digest here grants an approval.
 */
export interface ModuleResolutionTrace {
  readonly conditions: {
    /** Active package map conditions, sorted by code unit. */
    readonly active: readonly string[];
    /** The condition that matches whatever the active set is. */
    readonly unconditional: "default";
  };
  readonly failures: readonly ModuleTraceFailure[];
  readonly kind: "module-resolution-trace";
  readonly manifests: readonly ModuleTraceManifest[];
  readonly packages: readonly ModuleTracePackage[];
  readonly requests: readonly ModuleTraceRequest[];
  readonly roots: readonly ModuleTraceRoot[];
  readonly version: 1;
  readonly visits: readonly ModuleTraceVisit[];
}

/** Facts about one module that hold for every request that reaches it. */
export type ModuleFacts = Pick<
  ModuleFileObservation,
  "format" | "package" | "scopeManifestUrl" | "sourceDigest"
>;

interface VisitState {
  readonly canonicalId: string;
  readonly kind: ModuleTraceVisit["kind"];
  outcome: ModuleTraceVisit["outcome"];
  readonly sourceHash: string | undefined;
}

interface RequestState {
  canonicalId?: string;
  observation?: ModuleFileObservation;
  outcome: ModuleTraceRequest["outcome"];
  readonly attributes: ModuleTraceRequest["attributes"];
  readonly site: ModuleRequestSite;
}

/** The records behind a diagnostic, before the trace is numbered. */
export interface ModuleFailureSubject {
  /** The visited module. */
  readonly canonicalId?: string;
  /** Index that {@link ModuleTraceRecorder.request} returned. */
  readonly request?: number;
}

/** Collects one build's observations as graph discovery makes them. */
export interface ModuleTraceRecorder {
  /** Add what the whole build established about an identified package. */
  completePackage(
    value: ModulePackageObservation | undefined,
  ): ModulePackageObservation | undefined;
  fail(diagnostic: Diagnostic, subject: ModuleFailureSubject): void;
  /** A module's facts, with its package completed by the whole build. */
  facts(canonicalId: string): ModuleFacts | undefined;
  finish(): ModuleResolutionTrace;
  /**
   * Add facts about a module. Returns the first field that contradicts an
   * earlier observation in this build, and then keeps the earlier facts.
   * `destination` is what the selected URL led to, which for a Script is not
   * a module.
   */
  observe(
    canonicalId: string | undefined,
    observation: ModuleFileObservation | undefined,
    destination?: string,
  ): string | undefined;
  /**
   * The innermost known package directory that contains a module, whether or
   * not a lookup attributed the module to it.
   */
  packageRoot(canonicalId: string): string | undefined;
  /** Record a written request and return its index. */
  request(
    site: ModuleRequestSite,
    attributes: ModuleTraceRequest["attributes"],
  ): number;
  root(
    kind: ModuleTraceRoot["kind"],
    canonicalId: string,
    root: ModuleRootObservation | undefined,
  ): void;
  /** Set a request's outcome and add what its lookup established. */
  settle(
    index: number,
    outcome: ModuleTraceRequest["outcome"],
    canonicalId?: string,
    observation?: ModuleFileObservation,
  ): void;
  /** Record a loaded module, or update the outcome of an earlier visit. */
  visit(
    canonicalId: string,
    kind: ModuleTraceVisit["kind"],
    outcome: ModuleTraceVisit["outcome"],
    sourceHash?: string,
  ): void;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Copy the fields that have a value, leaving the unknown ones absent. */
function known<const Fields extends object>(
  fields: Fields,
): { [Key in keyof Fields]?: Exclude<Fields[Key], undefined> } {
  // SAFETY: Only entries whose value is undefined are removed.
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as { [Key in keyof Fields]?: Exclude<Fields[Key], undefined> };
}

/** The first field on which two observations of one thing disagree. */
function contradiction<Facts extends object>(
  earlier: Facts,
  later: Facts,
  fields: readonly (keyof Facts & string)[],
): string | undefined {
  return fields.find(
    (field) =>
      earlier[field] != null &&
      later[field] != null &&
      earlier[field] !== later[field],
  );
}

/**
 * Identify a package instance. A lookup that found no package has a
 * requested name and no instance.
 */
function packageKey(
  value: ModulePackageObservation | undefined,
): string | undefined {
  if (value == null) return undefined;
  if (value.rootUrl != null) return value.rootUrl;
  const parts = [value.manifestUrl, value.name, value.version];
  return parts.every((part) => part == null)
    ? undefined
    : JSON.stringify(parts);
}

/**
 * Combine two observations of a package, preferring the first one's facts.
 * Observations that disagree describe different packages, so they are not
 * blended: the one that names an instance is returned.
 */
export function mergePackage(
  preferred: ModulePackageObservation | undefined,
  other: ModulePackageObservation | undefined,
): ModulePackageObservation | undefined {
  if (preferred == null || other == null) return preferred ?? other;
  if (contradiction(preferred, other, ["rootUrl", ...packageFacts]) == null) {
    return { ...other, ...preferred };
  }
  return preferred.rootUrl == null && other.rootUrl != null
    ? { ...other, ...known({ requestedName: preferred.requestedName }) }
    : preferred;
}

/**
 * Combine a module's package facts. The requested name is left out, because
 * it belongs to one request and other requests can use another alias.
 */
function modulePackageFacts(
  earlier: ModulePackageObservation | undefined,
  later: ModulePackageObservation | undefined,
): ModulePackageObservation | undefined {
  const merged = mergePackage(earlier, later);
  if (merged == null) return undefined;
  const { requestedName: _, ...instance } = merged;
  return Object.keys(instance).length > 0 ? instance : undefined;
}

/** Whether a file is in a package and not in one installed below it. */
function isInPackage(canonicalId: string, rootUrl: string): boolean {
  const directory = rootUrl.endsWith("/") ? rootUrl : `${rootUrl}/`;
  return (
    canonicalId.startsWith(directory) &&
    !canonicalId.slice(directory.length - 1).includes("/node_modules/")
  );
}

/** Facts that every observation of one manifest file must agree on. */
const manifestFacts = ["outcome", "digest", "name", "version"] as const;

/** The established part of those facts. */
type ManifestFacts = Partial<
  Pick<ModuleManifestObservation, (typeof manifestFacts)[number]>
>;

/** Facts that every observation of one package instance must agree on. */
const packageFacts = ["manifestUrl", "name", "version"] as const;

/** Create the recorder for one graph discovery. */
export function createModuleTraceRecorder(
  activeConditions: readonly string[] = [],
): ModuleTraceRecorder {
  const active = [...new Set(activeConditions)].toSorted(compareCodeUnits);
  const facts = new Map<string, ModuleFacts>();
  const failures: {
    readonly diagnostic: Diagnostic;
    readonly subject: ModuleFailureSubject;
  }[] = [];
  /** Lookups by the path they used, with the facts of every repetition. */
  const manifests = new Map<string, ModuleManifestObservation>();
  /**
   * What lookups and packages have established about each canonical manifest.
   */
  const canonicalFacts = new Map<string, ManifestFacts>();
  /** The canonical file or module that each URL led to. */
  const destinations = new Map<string, string>();
  const packages = new Map<string, ModulePackageObservation>();
  const requests: RequestState[] = [];
  const roots: {
    readonly canonicalId: string;
    readonly kind: ModuleTraceRoot["kind"];
    readonly root: ModuleRootObservation | undefined;
  }[] = [];
  const visits = new Map<string, VisitState>();

  /** Whether a URL led somewhere else earlier in this build. */
  const redirected = (url: string, canonicalUrl: string): boolean => {
    const earlier = destinations.get(url);
    if (earlier == null) destinations.set(url, canonicalUrl);
    return earlier != null && earlier !== canonicalUrl;
  };

  /**
   * Add facts about one manifest file, which every symlinked path to it and
   * every package it describes must agree on.
   */
  const observeCanonicalManifest = (
    canonicalUrl: string,
    { digest, name, outcome, version }: ManifestFacts,
  ): string | undefined => {
    const observed = known({ digest, name, outcome, version });
    const earlier = canonicalFacts.get(canonicalUrl);
    const merged: ManifestFacts = { ...observed, ...earlier };
    canonicalFacts.set(canonicalUrl, merged);
    const field =
      earlier == null
        ? undefined
        : contradiction<ManifestFacts>(earlier, observed, manifestFacts);
    if (field != null) return field;
    // A file that could not be read has no contents to report.
    const unread =
      merged.outcome === "missing" || merged.outcome === "unreadable";
    return unread &&
      (merged.digest ?? merged.name ?? merged.version) !== undefined
      ? "outcome"
      : undefined;
  };

  /** Record one manifest lookup and return the first fact it contradicts. */
  const observeManifest = (
    manifest: ModuleManifestObservation,
  ): string | undefined => {
    const { canonicalUrl, observedUrl } = manifest;
    const earlier = manifests.get(observedUrl);
    const merged = { ...manifest, ...earlier };
    manifests.set(observedUrl, merged);
    if (canonicalUrl != null && redirected(observedUrl, canonicalUrl)) {
      return "canonicalUrl";
    }
    const field =
      earlier == null
        ? undefined
        : contradiction(earlier, manifest, manifestFacts);
    // A request may have established where this path leads. A failed lookup
    // often cannot, and its path may itself be the canonical one.
    const target =
      merged.canonicalUrl ?? destinations.get(observedUrl) ?? observedUrl;
    return field ?? observeCanonicalManifest(target, merged);
  };

  const observePackage = (
    observation: ModulePackageObservation,
  ): string | undefined => {
    const key = packageKey(observation);
    if (key == null) return undefined;
    const { requestedName: _, ...instance } = observation;
    const earlier = packages.get(key);
    const merged = { ...instance, ...earlier };
    packages.set(key, merged);
    const field =
      earlier == null
        ? undefined
        : contradiction(earlier, instance, packageFacts);
    // A package takes its name and version from its root manifest.
    return (
      field ??
      (merged.manifestUrl == null
        ? undefined
        : observeCanonicalManifest(merged.manifestUrl, merged))
    );
  };

  const contradictedModuleFact = (
    module: ModuleFacts,
    observation: ModuleFileObservation,
  ): string | undefined => {
    const field = contradiction<ModuleFacts>(module, observation, [
      "format",
      "scopeManifestUrl",
      "sourceDigest",
    ]);
    if (field != null) return field;
    const packageField =
      module.package == null || observation.package == null
        ? undefined
        : contradiction(module.package, observation.package, [
            "rootUrl",
            ...packageFacts,
          ]);
    return packageField == null ? undefined : `package ${packageField}`;
  };

  const observe: ModuleTraceRecorder["observe"] = (
    canonicalId,
    observation,
    destination = canonicalId,
  ) => {
    if (observation == null) return undefined;
    const conflicts: string[] = [];
    // Each lookup is recorded before the next is checked, so lookups in one
    // observation are compared with each other.
    for (const manifest of observation.manifests ?? []) {
      const field = observeManifest(manifest);
      if (field != null) conflicts.push(`manifest ${field}`);
    }
    if (observation.package != null) {
      const field = observePackage(observation.package);
      if (field != null) conflicts.push(`package ${field}`);
    }
    if (destination != null && observation.selectedUrl != null) {
      if (redirected(observation.selectedUrl, destination)) {
        conflicts.push("canonicalId");
      } else {
        // An earlier manifest lookup may not have known where its path leads.
        const manifest = manifests.get(observation.selectedUrl);
        const field =
          manifest == null
            ? undefined
            : observeCanonicalManifest(destination, manifest);
        if (field != null) conflicts.push(`manifest ${field}`);
      }
    }
    const earlier = canonicalId == null ? undefined : facts.get(canonicalId);
    if (earlier != null) {
      const field = contradictedModuleFact(earlier, observation);
      if (field != null) conflicts.push(field);
    }
    // A manifest and an imported JSON module can be one file.
    if (destination != null && observation.sourceDigest != null) {
      const field = observeCanonicalManifest(destination, {
        digest: observation.sourceDigest,
      });
      if (field != null) conflicts.push("sourceDigest");
    }
    // A package's facts belong together, so a contradiction about it keeps
    // the earlier ones as a whole. When they named no instance, only the root
    // of the one the module was found in is kept.
    const rootUrl = observation.package?.rootUrl;
    let modulePackage =
      earlier?.package?.rootUrl == null && rootUrl != null
        ? { rootUrl }
        : earlier?.package;
    if (!conflicts.some((field) => field.startsWith("package "))) {
      // Two partial observations of a module can identify an instance that
      // neither one names alone.
      const combined = modulePackageFacts(
        earlier?.package,
        observation.package,
      );
      const field = combined == null ? undefined : observePackage(combined);
      if (field == null) modulePackage = combined;
      else conflicts.push(`package ${field}`);
    }
    if (canonicalId == null) return conflicts[0];
    // The first observation wins each fact, so a contradiction loses no other
    // evidence.
    const merged = known({
      format: earlier?.format ?? observation.format,
      package: modulePackage,
      scopeManifestUrl:
        earlier?.scopeManifestUrl ?? observation.scopeManifestUrl,
      sourceDigest: earlier?.sourceDigest ?? observation.sourceDigest,
    });
    if (Object.keys(merged).length > 0) facts.set(canonicalId, merged);
    return conflicts[0];
  };

  const completePackage: ModuleTraceRecorder["completePackage"] = (value) => {
    const key = packageKey(value);
    const instance = mergePackage(
      value,
      key == null ? undefined : packages.get(key),
    );
    if (instance?.manifestUrl == null) return instance;
    const manifest = canonicalFacts.get(instance.manifestUrl);
    return {
      ...known({ name: manifest?.name, version: manifest?.version }),
      ...instance,
    };
  };

  const packageRoot: ModuleTraceRecorder["packageRoot"] = (canonicalId) => {
    let innermost: string | undefined;
    for (const { rootUrl } of packages.values()) {
      if (
        rootUrl != null &&
        rootUrl.length > (innermost?.length ?? 0) &&
        isInPackage(canonicalId, rootUrl)
      ) {
        innermost = rootUrl;
      }
    }
    return innermost;
  };

  /**
   * A module's package, which a lookup reported or whose directory contains
   * the module. A lookup can find that directory after the module was visited.
   */
  const modulePackage = (
    canonicalId: string,
  ): ModulePackageObservation | undefined => {
    const reported = facts.get(canonicalId)?.package;
    if (reported != null) return reported;
    const rootUrl = packageRoot(canonicalId);
    return rootUrl == null ? undefined : { rootUrl };
  };

  const moduleFacts: ModuleTraceRecorder["facts"] = (canonicalId) => {
    const module = facts.get(canonicalId);
    const instance = completePackage(modulePackage(canonicalId));
    return instance == null ? module : { ...module, package: instance };
  };

  /** A request's own package, identified by its module's when it is partial. */
  const observedPackageKey = (
    observation: ModuleFacts | undefined,
    canonicalId?: string,
  ): string | undefined =>
    packageKey(
      mergePackage(
        observation?.package,
        canonicalId == null ? undefined : facts.get(canonicalId)?.package,
      ),
    );

  const finish = (): ModuleResolutionTrace => {
    const manifestRecords = Array.from(
      manifests.values(),
      (manifest, index): ModuleTraceManifest => ({ ...manifest, index }),
    );
    const manifestIndices = new Map(
      [...manifests.keys()].map((url, index) => [url, index]),
    );
    const canonicalManifests = new Map<string, number>();
    for (const { canonicalUrl, index } of manifestRecords) {
      if (canonicalUrl != null && !canonicalManifests.has(canonicalUrl)) {
        canonicalManifests.set(canonicalUrl, index);
      }
    }
    const reference = (
      url: string | undefined,
    ): ModuleTraceManifestReference | undefined =>
      url == null
        ? undefined
        : {
            ...known({
              manifest: canonicalManifests.get(url) ?? manifestIndices.get(url),
            }),
            url,
          };
    const consulted = (
      observation: ModuleFileObservation | undefined,
    ): readonly number[] | undefined =>
      observation?.manifests?.map(({ observedUrl }) =>
        manifestIndices.get(observedUrl)!,
      );
    const referenced = new Set<string | undefined>([
      ...Array.from(roots, ({ canonicalId, kind, root }) =>
        observedPackageKey(
          root?.observation,
          kind === "module" ? canonicalId : undefined,
        ),
      ),
      ...Array.from(requests, ({ canonicalId, observation }) =>
        observedPackageKey(observation, canonicalId),
      ),
      ...Array.from(facts.values(), (value) => packageKey(value.package)),
    ]);
    // A partial record gives way to the instance that its module was found in.
    const packageRecords = [...packages].filter(
      ([key, value]) => value.rootUrl != null || referenced.has(key),
    );
    const packageIndices = new Map(
      packageRecords.map(([key], index) => [key, index]),
    );
    const traceFacts = (
      value: ModuleFacts | undefined,
      canonicalId?: string,
    ): ModuleTraceFacts => {
      const key =
        value?.package == null
          ? undefined
          : observedPackageKey(value, canonicalId);
      return known({
        format: value?.format,
        package: key == null ? undefined : packageIndices.get(key),
        scope: reference(value?.scopeManifestUrl),
      });
    };
    const visitIndices = new Map(
      [...visits.keys()].map((canonicalId, index) => [canonicalId, index]),
    );
    return {
      conditions: { active, unconditional: "default" },
      failures: Array.from(failures, ({ diagnostic, subject }) => ({
        diagnostic,
        ...known({
          request: subject.request,
          visit:
            subject.canonicalId == null
              ? undefined
              : visitIndices.get(subject.canonicalId),
        }),
      })),
      kind: "module-resolution-trace",
      manifests: manifestRecords,
      packages: Array.from(packageRecords, ([, value], index) => {
        const instance = completePackage(value);
        return {
          index,
          ...known({
            manifest: reference(instance?.manifestUrl),
            name: instance?.name,
            rootUrl: instance?.rootUrl,
            version: instance?.version,
          }),
        };
      }),
      requests: Array.from(requests, (request, index) => ({
        ...request.site,
        attributes: request.attributes,
        index,
        outcome: request.outcome,
        ...traceFacts(request.observation, request.canonicalId),
        ...known({
          canonicalId: request.canonicalId,
          manifests: consulted(request.observation),
          requestedPackage: request.observation?.package?.requestedName,
          selectedUrl: request.observation?.selectedUrl,
          selection: request.observation?.selection,
          visit:
            request.canonicalId == null || request.outcome === "unresolved"
              ? undefined
              : visitIndices.get(request.canonicalId),
        }),
      })),
      roots: Array.from(roots, ({ canonicalId, kind, root }) => ({
        canonicalId,
        kind,
        ...traceFacts(
          root?.observation,
          kind === "module" ? canonicalId : undefined,
        ),
        ...known({
          manifests: consulted(root?.observation),
          selectedUrl: root?.observation?.selectedUrl,
          sourceDigest: root?.observation?.sourceDigest,
          writtenPath: root?.writtenPath,
        }),
      })),
      version: 1,
      visits: Array.from(visits.values(), (visit, index) => ({
        canonicalId: visit.canonicalId,
        index,
        kind: visit.kind,
        outcome: visit.outcome,
        ...traceFacts(moduleFacts(visit.canonicalId), visit.canonicalId),
        ...known({
          sourceDigest: facts.get(visit.canonicalId)?.sourceDigest,
          sourceHash: visit.sourceHash,
        }),
      })),
    };
  };

  return {
    fail(diagnostic, subject) {
      failures.push({ diagnostic, subject });
    },
    completePackage,
    facts: moduleFacts,
    finish,
    observe,
    packageRoot,
    request(site, attributes) {
      requests.push({ attributes, outcome: "resolved", site });
      return requests.length - 1;
    },
    root(kind, canonicalId, root) {
      roots.push({ canonicalId, kind, root });
    },
    settle(index, outcome, canonicalId, observation) {
      const request = requests[index]!;
      request.outcome = outcome;
      if (canonicalId != null) request.canonicalId = canonicalId;
      if (observation != null) request.observation = observation;
    },
    visit(canonicalId, kind, outcome, sourceHash) {
      const earlier = visits.get(canonicalId);
      if (earlier != null) earlier.outcome = outcome;
      else visits.set(canonicalId, { canonicalId, kind, outcome, sourceHash });
    },
  };
}

/**
 * Print a trace as JSON with its object keys in code unit order, so equal
 * traces are equal text whatever order a host built its observations in.
 */
export function printModuleResolutionTrace(
  trace: ModuleResolutionTrace,
): string {
  const keys = new Set<string>();
  JSON.stringify(trace, (key, value) => {
    keys.add(key);
    return value;
  });
  // A list of property names fixes their order at every depth.
  return `${JSON.stringify(trace, [...keys].toSorted(compareCodeUnits), 2)}\n`;
}
