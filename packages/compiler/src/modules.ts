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

import { ffiModuleSyntax } from "./internal-ffi.ts";
import {
  isPrivateIntrinsicModuleId,
  privateIntrinsicArities,
} from "./private-intrinsics.ts";
import type {
  ByteRange,
  Diagnostic,
  ModulePackageObservation,
  ModuleRequestSite,
  ModuleSelectionStep,
  PackageFindingClassification,
} from "./source.ts";
import {
  isBuiltinModuleSpecifier,
  moduleNodeSyntax,
} from "./module-builtin.ts";
import { jsonModuleSyntax } from "./module-json.ts";
import {
  compilerFindings,
  createModuleTraceRecorder,
  mergePackage,
  type ModuleFailureSubject,
  type ModuleFileObservation,
  type ModuleResolutionTrace,
  type ModuleRootObservation,
  type ModuleTraceVisit,
} from "./module-resolution-trace.ts";
import type {
  LocatedSyntax,
  ModuleDependency,
  ModuleGraph,
  ModuleGraphNode,
  ModuleGraphOptions,
  ModuleGraphResult,
  ModuleLoadReferrer,
  ModuleLoader,
  ModuleLoadResult,
  ModuleResolution,
  ModuleRequestRecord,
  ModuleRequestReferrer,
  ModuleResolver,
  ModuleSourceFrontend,
  ScriptRequestReferrer,
  ScriptRequestResult,
  SyntaxImportCall,
  SyntaxImportEntry,
  SyntaxModule,
  SyntaxModuleSpecifier,
} from "./syntax.ts";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

/** Retain each syntactic request once without merging distinct source sites. */
function moduleSpecifiers(
  module: SyntaxModule,
): readonly SyntaxModuleSpecifier[] {
  const specifiers: SyntaxModuleSpecifier[] = [];
  for (const entry of module.imports) specifiers.push(entry.specifier);
  for (const entry of module.exports) {
    if (
      entry.kind === "indirect" ||
      entry.kind === "namespace" ||
      entry.kind === "star"
    ) {
      specifiers.push(entry.specifier);
    }
  }
  const requests = new Set<string>();
  return specifiers
    .toSorted((left, right) => left.byteRange.start - right.byteRange.start)
    .filter((specifier) => {
      const key =
        `${specifier.byteRange.start}:${specifier.byteRange.end}:` +
        specifier.value;
      if (requests.has(key)) return false;
      requests.add(key);
      return true;
    });
}

/** One request site found while parsing a referrer, before resolution. */
interface RequestSite {
  readonly edgeKind: ModuleRequestRecord["edgeKind"];
  readonly location: LocatedSyntax & { readonly byteRange: ByteRange };
  readonly specifier: SyntaxModuleSpecifier;
}

/** The request that first brought a module into the build. */
interface ModuleOrigin {
  readonly edgeKind: ModuleRequestRecord["edgeKind"];
  readonly location: LocatedSyntax & { readonly byteRange: ByteRange };
  readonly referrer: ModuleRequestReferrer;
  readonly specifier: SyntaxModuleSpecifier;
}

/** A request site whose specifier resolved to a canonical target. */
interface ResolvedSite extends RequestSite {
  readonly canonicalId: string;
  /** Replaced when a later package assignment repeats the lookup. */
  observation: ModuleFileObservation | undefined;
  /** The request's index in the trace, which also counts failed requests. */
  readonly traceIndex: number;
}

/** A referrer's requests and what was known about it when they resolved. */
interface ReferrerLookup {
  /** Instance directory of the package that the referrer was known to be in. */
  packageRoot: string | undefined;
  readonly referrer: ModuleRequestReferrer;
  readonly sites: readonly ResolvedSite[];
}

/** A resolved site waiting for its target to be visited. */
interface PendingRequest {
  readonly origin: ModuleOrigin;
  readonly site: ResolvedSite;
}

function requestSites(
  module: SyntaxModule | undefined,
  importCalls: readonly SyntaxImportCall[] | undefined,
): readonly RequestSite[] {
  const sites: RequestSite[] = [];
  if (module != null) {
    for (const specifier of moduleSpecifiers(module)) {
      sites.push({ edgeKind: "evaluation", location: specifier, specifier });
    }
  }
  for (const call of importCalls ?? []) {
    sites.push({
      edgeKind: "discovery",
      location: {
        byteRange: call.byteRange ?? call.specifier.byteRange,
        range: call.range,
      },
      specifier: call.specifier,
    });
  }
  return sites.toSorted(
    (left, right) =>
      left.location.byteRange.start - right.location.byteRange.start,
  );
}

/** A Script and a module may share an identity, so the key keeps both. */
function referrerKey(referrer: ModuleRequestReferrer): string {
  return `${referrer.kind}:${referrer.id}`;
}

function positionText(sourceId: string, location: LocatedSyntax): string {
  const start = location.range.start;
  return `${sourceId}:${start.line}:${start.column}`;
}

/**
 * The importer chain of a module as diagnostic notes, nearest request
 * first. The chain is reported only when it, or the failing request,
 * crosses a discovery edge, so a static-only graph keeps the diagnostics
 * it reported before `import()` discovery existed.
 */
function importerChainNotes(
  origins: ReadonlyMap<string, ModuleOrigin>,
  referrer: ModuleRequestReferrer,
  failing?: ModuleRequestRecord["edgeKind"],
): readonly string[] | undefined {
  const notes: string[] = [];
  let crossesDiscovery = failing === "discovery";
  const seen = new Set<string>();
  // A Script is a root: a module with the same identity is a different
  // record whose chain does not describe the Script.
  let origin =
    referrer.kind === "module" ? origins.get(referrer.id) : undefined;
  while (origin != null && !seen.has(referrerKey(origin.referrer))) {
    seen.add(referrerKey(origin.referrer));
    if (origin.edgeKind === "discovery") crossesDiscovery = true;
    const where = positionText(origin.referrer.id, origin.location);
    const script = origin.referrer.kind === "script" ? " (Script)" : "";
    notes.push(
      origin.edgeKind === "discovery"
        ? `requested by import() at ${where}${script}`
        : `imported by a static request at ${where}${script}`,
    );
    origin =
      origin.referrer.kind === "module"
        ? origins.get(origin.referrer.id)
        : undefined;
  }
  return crossesDiscovery && notes.length > 0 ? notes : undefined;
}

function withNotes(
  diagnostic: Diagnostic,
  notes: readonly string[] | undefined,
): Diagnostic {
  return notes == null
    ? diagnostic
    : { ...diagnostic, notes: [...(diagnostic.notes ?? []), ...notes] };
}

function requestSite(origin: ModuleOrigin): ModuleRequestSite {
  return {
    byteRange: origin.location.byteRange,
    edgeKind: origin.edgeKind,
    range: origin.location.range,
    referrer: origin.referrer,
    specifier: origin.specifier.value,
  };
}

/** The request sites from a root to a finding, ending with `last`. */
function importerChain(
  origins: ReadonlyMap<string, ModuleOrigin>,
  last: ModuleOrigin | undefined,
): readonly ModuleRequestSite[] {
  const chain: ModuleRequestSite[] = [];
  const seen = new Set<string>();
  let origin = last;
  while (origin != null) {
    chain.push(requestSite(origin));
    const { referrer } = origin;
    // A Script is a root even when a module has the same identity.
    if (referrer.kind === "script" || seen.has(referrer.id)) break;
    seen.add(referrer.id);
    origin = origins.get(referrer.id);
  }
  return chain.toReversed();
}

/** Graph facts that explain where a finding came from. */
interface FindingFacts {
  readonly importerPackage: ModulePackageObservation | undefined;
  /** The request that failed or that brought the failing module in. */
  readonly origin: ModuleOrigin | undefined;
  readonly package: ModulePackageObservation | undefined;
  readonly selection: ModuleFileObservation["selection"];
}

/**
 * Attach provenance to a finding that the host classified or that touches a
 * known package. Any other diagnostic is returned unchanged.
 */
function withProvenance(
  diagnostic: Diagnostic,
  fallback: PackageFindingClassification,
  origins: ReadonlyMap<string, ModuleOrigin>,
  facts: FindingFacts,
): Diagnostic {
  const supplied = diagnostic.packageProvenance;
  const packageFacts = supplied?.package ?? facts.package;
  const importerPackage = supplied?.importerPackage ?? facts.importerPackage;
  if (supplied == null && packageFacts == null && importerPackage == null) {
    return diagnostic;
  }
  return {
    ...diagnostic,
    packageProvenance: {
      classification: supplied?.classification ?? fallback,
      importerChain: importerChain(origins, facts.origin),
      ...includePropertiesWhen(() =>
        importerPackage == null ? undefined : { importerPackage },
      ),
      ...includePropertiesWhen(() =>
        packageFacts == null ? undefined : { package: packageFacts },
      ),
      selection: supplied?.selection ?? facts.selection ?? [],
    },
  };
}

/** The parts that module graphs and Script request closures share. */
type DiscoveredModules = Pick<ModuleGraph, "modules" | "requests">;

/** The origin of each module, recovered from a discovered graph. */
function graphOrigins(
  graph: DiscoveredModules,
): ReadonlyMap<string, ModuleOrigin> {
  const origins = new Map<string, ModuleOrigin>();
  const requests = graph.requests ?? [];
  for (const module of graph.modules) {
    const request =
      module.discoveredBy == null ? undefined : requests[module.discoveredBy];
    if (request == null) continue;
    origins.set(module.canonicalId, recordOrigin(request));
  }
  return origins;
}

function recordOrigin(request: ModuleRequestRecord): ModuleOrigin {
  return {
    edgeKind: request.edgeKind,
    location: request,
    referrer: request.referrer,
    specifier: request.specifier,
  };
}

/** A link diagnostic and the request it is about, if it is about one. */
interface LinkFinding {
  readonly diagnostic: Diagnostic;
  readonly specifier?: SyntaxModuleSpecifier;
}

/**
 * Find what a discovered graph knows about a finding in one of its modules,
 * or about the request in that module that names `specifier`.
 */
function graphFindingFacts(
  graph: DiscoveredModules,
): (sourceId: string, specifier?: SyntaxModuleSpecifier) => FindingFacts {
  const nodes = new Map(
    graph.modules.map((module) => [module.canonicalId, module]),
  );
  const requests = graph.requests ?? [];
  return (sourceId, specifier) => {
    const located = nodes.get(sourceId);
    const discoveredBy = located?.discoveredBy;
    // A finding about one edge is explained by that edge's own request. Any
    // other finding belongs to the module, reached by its first request.
    const request =
      specifier == null
        ? discoveredBy == null
          ? undefined
          : requests[discoveredBy]
        : requests.find(
            (candidate) =>
              candidate.edgeKind === "evaluation" &&
              candidate.referrer.kind === "module" &&
              candidate.referrer.id === sourceId &&
              sameSpecifier(candidate.specifier, specifier),
          );
    const target =
      specifier == null
        ? located
        : request == null
          ? undefined
          : nodes.get(request.targetId);
    const importer =
      request?.referrer.kind === "module"
        ? nodes.get(request.referrer.id)
        : undefined;
    const importerRequest =
      importer?.discoveredBy == null
        ? undefined
        : requests[importer.discoveredBy];
    const importerPackage = mergePackage(
      importerRequest?.observation?.package ?? request?.importerPackage,
      importer?.observation?.package,
    );
    return {
      importerPackage,
      origin: request == null ? undefined : recordOrigin(request),
      package: mergePackage(
        request?.observation?.package,
        target?.observation?.package,
      ),
      selection: request?.observation?.selection,
    };
  };
}

/**
 * Complete link diagnostics with what discovery recorded. The importer
 * chain appears in the notes when it crosses an `import()` edge, and
 * package provenance when either end of the edge is in a known package.
 */
function withDiscoveryContext(
  graph: ModuleGraph,
  findings: readonly LinkFinding[],
): readonly Diagnostic[] {
  const origins = graphOrigins(graph);
  const facts = graphFindingFacts(graph);
  return findings.map(({ diagnostic, specifier }) =>
    withNotes(
      withProvenance(
        diagnostic,
        compilerFindings.link,
        origins,
        facts(diagnostic.sourceId, specifier),
      ),
      importerChainNotes(origins, {
        id: diagnostic.sourceId,
        kind: "module",
      }),
    ),
  );
}

/**
 * Attach package provenance to diagnostics that compilation located in the
 * modules of a discovered graph. A diagnostic outside every known package,
 * such as one in a Script, is returned unchanged.
 */
export function withCompilationProvenance(
  graph: DiscoveredModules,
  diagnostics: readonly Diagnostic[],
): readonly Diagnostic[] {
  const origins = graphOrigins(graph);
  const facts = graphFindingFacts(graph);
  return diagnostics.map((diagnostic) =>
    withProvenance(
      diagnostic,
      compilerFindings.compile,
      origins,
      facts(diagnostic.sourceId),
    ),
  );
}

interface DiscoveryResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly modules: readonly ModuleGraphNode[];
  readonly requests: readonly ModuleRequestRecord[];
  readonly trace: ModuleResolutionTrace;
}

function pendingRequest(
  referrer: ModuleRequestReferrer,
  site: ResolvedSite,
): PendingRequest {
  return {
    origin: siteOrigin(referrer, site),
    site,
  };
}

function siteOrigin(
  referrer: ModuleRequestReferrer,
  site: RequestSite,
): ModuleOrigin {
  return {
    edgeKind: site.edgeKind,
    location: site.location,
    referrer,
    specifier: site.specifier,
  };
}

/** Where a diagnostic with no request to point at is located. */
const moduleStart: LocatedSyntax = {
  range: { start: { line: 1, column: 1 }, end: { line: 1, column: 1 } },
};

function contradictionDiagnostic(
  sourceId: string,
  location: LocatedSyntax,
  field: string,
): Diagnostic {
  return {
    ...linkDiagnostic(
      sourceId,
      location,
      `The host reported a contradictory ${field} in one build.`,
    ),
    code: "OSEO3001",
  };
}

/** The manifests that two attempts at one lookup consulted, in order. */
function mergeManifests(
  earlier: ModuleFileObservation["manifests"],
  repeated: ModuleFileObservation["manifests"],
): Pick<ModuleFileObservation, "manifests"> {
  if (earlier == null || repeated == null) {
    const manifests = earlier ?? repeated;
    return manifests == null ? {} : { manifests };
  }
  const known = new Set(earlier.map(({ observedUrl }) => observedUrl));
  return {
    manifests: [
      ...earlier,
      ...repeated.filter(({ observedUrl }) => !known.has(observedUrl)),
    ],
  };
}

/** The first part of a repeated lookup that differs from the accepted one. */
function changedLookup(
  site: ResolvedSite,
  canonicalId: string | undefined,
  observation: ModuleFileObservation | undefined,
): string | undefined {
  if (canonicalId !== site.canonicalId) return "canonicalId";
  const earlier = site.observation;
  if (
    observation?.selectedUrl != null &&
    earlier?.selectedUrl != null &&
    observation.selectedUrl !== earlier.selectedUrl
  ) {
    return "selectedUrl";
  }
  return observation?.selection != null &&
    earlier?.selection != null &&
    !sameSelection(observation.selection, earlier.selection)
    ? "selection"
    : undefined;
}

function sameSelection(
  left: readonly ModuleSelectionStep[],
  right: readonly ModuleSelectionStep[],
): boolean {
  return (
    left.length === right.length &&
    left.every((step, index) => {
      const other = right[index]!;
      return (
        step.key === other.key &&
        step.manifestUrl === other.manifestUrl &&
        step.map === other.map &&
        step.path.length === other.path.length &&
        step.path.every((part, depth) => part === other.path[depth])
      );
    })
  );
}

/** Whether a load produced something other than diagnostics. */
function supplies(loaded: ModuleLoadResult): boolean {
  return (
    loaded.source != null ||
    loaded.builtin != null ||
    loaded.internalFfi != null ||
    loaded.privateIntrinsicModule != null
  );
}

/** What a finding is about, as known when it was reported. */
interface FindingContext extends ModuleFailureSubject {
  readonly notes?: readonly string[] | undefined;
  readonly observation?: ModuleFileObservation | undefined;
  readonly origin?: ModuleOrigin | undefined;
}

/** A finding whose package provenance is not complete yet. */
interface PendingFinding {
  readonly context: FindingContext;
  readonly diagnostic: Diagnostic;
  readonly finding: PackageFindingClassification;
}

/** Whether a source is JSON where the host reported otherwise, or not. */
function contradictsFormat(
  loaded: ModuleLoadResult | undefined,
  format: ModuleFileObservation["format"],
): boolean {
  const source = loaded?.source;
  return (
    source != null &&
    format != null &&
    format !== "unknown" &&
    (source.kind === "json") !== (format === "json")
  );
}

/** A failed load leaves only the identity to tell the two kinds apart. */
function visitKind(
  canonicalId: string,
  loaded: ModuleLoadResult,
): ModuleTraceVisit["kind"] {
  if (loaded.source != null) return "file";
  return supplies(loaded) ||
    isPrivateIntrinsicModuleId(canonicalId) ||
    isBuiltinModuleSpecifier(canonicalId)
    ? "synthetic"
    : "file";
}

/**
 * Discover, load, and parse every module the entry's static closure and
 * the literal `import()` requests reach, without evaluating anything.
 *
 * The entry's static closure is visited first, depth first in source
 * order, exactly as a graph without `import()` is. Script referrers'
 * requests and every `import()` request found along the way join one
 * first-in, first-out queue, and each dequeued target contributes its own
 * static closure the same way. A module is parsed once however many
 * requests reach it.
 */
async function discoverModules(
  frontend: ModuleSourceFrontend,
  loader: ModuleLoader,
  resolver: ModuleResolver,
  entryId: string | undefined,
  scripts: readonly ScriptRequestReferrer[],
  entryRoot?: ModuleRootObservation,
): Promise<DiscoveryResult> {
  const recorder = createModuleTraceRecorder(resolver.activeConditions);
  const findings: PendingFinding[] = [];
  const modules: ModuleGraphNode[] = [];
  const discovered = new Set<string>();
  const loadedSources = new Map<string, ModuleLoadResult>();
  const origins = new Map<string, ModuleOrigin>();
  const originSites = new Map<string, ResolvedSite>();
  const moduleSites = new Map<string, readonly ResolvedSite[]>();
  const lookups: ReferrerLookup[] = [];
  const queue: PendingRequest[] = [];

  const referrerPackage = (
    referrer: ModuleRequestReferrer,
  ): ModulePackageObservation | undefined =>
    referrer.kind === "module"
      ? mergePackage(
          originSites.get(referrer.id)?.observation?.package,
          recorder.facts(referrer.id)?.package,
        )
      : recorder.completePackage(
          scripts.find((script) => script.canonicalId === referrer.id)?.root
            ?.observation?.package,
        );

  const referrerPackageRoot = (
    referrer: ModuleRequestReferrer,
  ): string | undefined =>
    referrerPackage(referrer)?.rootUrl ?? recorder.packageRoot(referrer.id);

  /**
   * Report one finding. Its provenance waits until discovery ends, because
   * a later request can establish the package of a module that has already
   * failed.
   */
  const report = (
    diagnostic: Diagnostic,
    finding: PackageFindingClassification,
    context: FindingContext,
  ): void => {
    findings.push({ context, diagnostic, finding });
  };

  /** Complete the findings, in the order they were reported. */
  const completeFindings = (): readonly Diagnostic[] =>
    findings.map(({ context, diagnostic, finding }) => {
      const { canonicalId, notes, observation, origin, request } = context;
      const completed = withNotes(
        withProvenance(diagnostic, finding, origins, {
          importerPackage:
            origin == null ? undefined : referrerPackage(origin.referrer),
          origin,
          package: mergePackage(
            recorder.completePackage(observation?.package),
            canonicalId == null
              ? undefined
              : recorder.facts(canonicalId)?.package,
          ),
          selection: observation?.selection,
        }),
        notes,
      );
      recorder.fail(completed, {
        ...includePropertiesWhen(() =>
          canonicalId == null ? undefined : { canonicalId },
        ),
        ...includePropertiesWhen(() =>
          request == null ? undefined : { request },
        ),
      });
      return completed;
    });

  /** Add facts about a module, and compare its format with its source. */
  const observeModule = (
    canonicalId: string | undefined,
    observation: ModuleFileObservation | undefined,
    loaded: ModuleLoadResult | undefined,
  ): string | undefined => {
    const conflict = recorder.observe(canonicalId, observation);
    if (conflict != null || canonicalId == null) return conflict;
    return contradictsFormat(loaded, recorder.facts(canonicalId)?.format)
      ? "format"
      : undefined;
  };

  /** Resolve a referrer's sites in source order, reporting failures. */
  const resolveSites = async (
    referrer: ModuleRequestReferrer,
    sites: readonly RequestSite[],
  ): Promise<readonly ResolvedSite[]> => {
    const resolved: ResolvedSite[] = [];
    lookups.push({
      packageRoot: referrerPackageRoot(referrer),
      referrer,
      sites: resolved,
    });
    for (const site of sites) {
      const notes = importerChainNotes(origins, referrer, site.edgeKind);
      const origin = siteOrigin(referrer, site);
      const attributes = site.specifier.attributes ?? [];
      const request = recorder.request(
        requestSite(origin),
        attributes.map(({ key, value }) => ({ key, value })),
      );
      const unsupportedAttribute = attributes.find(
        (attribute) => attribute.key !== "type" || attribute.value !== "json",
      );
      if (unsupportedAttribute != null) {
        recorder.settle(request, "invalid-attributes");
        report(
          linkDiagnostic(
            referrer.id,
            unsupportedAttribute,
            "Unsupported static import attribute.",
          ),
          compilerFindings.importAttribute,
          { notes, origin, request },
        );
        continue;
      }
      // eslint-disable-next-line no-await-in-loop -- Preserve source order.
      const result = await resolver.resolve(referrer.id, site.specifier);
      const { canonicalId, observation } = result;
      const failed = canonicalId == null || result.diagnostics.length > 0;
      const conflict = observeModule(
        failed ? undefined : canonicalId,
        observation,
        canonicalId == null ? undefined : loadedSources.get(canonicalId),
      );
      recorder.settle(
        request,
        failed ? "unresolved" : conflict == null ? "resolved" : "refused",
        canonicalId,
        observation,
      );
      const context = { notes, observation, origin, request };
      for (const diagnostic of result.diagnostics) {
        report(diagnostic, compilerFindings.unresolved, context);
      }
      if (conflict != null) {
        report(
          contradictionDiagnostic(referrer.id, site.specifier, conflict),
          compilerFindings.contradictoryObservation,
          failed ? context : { ...context, canonicalId },
        );
      }
      if (failed || conflict != null) continue;
      resolved.push({
        ...site,
        canonicalId,
        observation,
        traceIndex: request,
      });
    }
    return resolved;
  };

  /**
   * Repeat one accepted lookup. The target was already visited on the
   * strength of the first result, so a different result is an error.
   */
  const repeatLookup = async (
    referrer: ModuleRequestReferrer,
    site: ResolvedSite,
  ): Promise<void> => {
    const { specifier, traceIndex: request } = site;
    const { canonicalId, diagnostics, observation } = await resolver.resolve(
      referrer.id,
      specifier,
    );
    const context = {
      notes: importerChainNotes(origins, referrer, site.edgeKind),
      observation,
      origin: siteOrigin(referrer, site),
      request,
    };
    // The request consulted the manifests of every attempt.
    const manifests = mergeManifests(
      site.observation?.manifests,
      observation?.manifests,
    );
    const accepted = { ...site.observation, ...manifests };
    if (diagnostics.length > 0) {
      const conflict = recorder.observe(undefined, observation);
      recorder.settle(request, "unresolved", undefined, accepted);
      for (const diagnostic of diagnostics) {
        report(diagnostic, compilerFindings.unresolved, context);
      }
      if (conflict != null) {
        report(
          contradictionDiagnostic(referrer.id, specifier, conflict),
          compilerFindings.contradictoryObservation,
          context,
        );
      }
      return;
    }
    const changed = changedLookup(site, canonicalId, observation);
    // A changed lookup says nothing about the target that was visited, but
    // the manifests and packages that it consulted still belong in the trace.
    const observed =
      changed == null
        ? observeModule(
            canonicalId,
            observation,
            loadedSources.get(site.canonicalId),
          )
        : recorder.observe(undefined, observation);
    const conflict = changed ?? observed;
    if (conflict != null) {
      recorder.settle(request, "refused", undefined, accepted);
      report(
        contradictionDiagnostic(referrer.id, specifier, conflict),
        compilerFindings.contradictoryObservation,
        { ...context, canonicalId: site.canonicalId },
      );
      return;
    }
    if (observation == null) return;
    const lookupPackage = mergePackage(
      observation.package,
      site.observation?.package,
    );
    site.observation = {
      ...site.observation,
      ...observation,
      ...manifests,
      ...includePropertiesWhen(() =>
        lookupPackage == null ? undefined : { package: lookupPackage },
      ),
    };
    recorder.settle(request, "resolved", canonicalId, site.observation);
  };

  /**
   * A lookup can assign a package to a module whose own requests resolved
   * before that package was known, and a resolver may answer them
   * differently now. Repeat those requests until no assignment is newer than
   * the lookups that depend on it. Every pass follows discovery order.
   */
  const repeatOutdatedLookups = async (): Promise<void> => {
    let outdated: boolean;
    do {
      outdated = false;
      for (const lookup of lookups) {
        const packageRoot = referrerPackageRoot(lookup.referrer);
        if (packageRoot === lookup.packageRoot) continue;
        lookup.packageRoot = packageRoot;
        outdated = true;
        for (const site of lookup.sites) {
          // eslint-disable-next-line no-await-in-loop -- Keep source order.
          await repeatLookup(lookup.referrer, site);
        }
      }
    } while (outdated && findings.length === 0);
  };

  /**
   * Files below a package's root carry its instance, whichever was found
   * first. Assign it to the modules that no lookup attributed to a root, and
   * compare it with any part of a package that a lookup did report.
   */
  const assignContainingPackages = (): void => {
    for (const canonicalId of loadedSources.keys()) {
      if (recorder.facts(canonicalId)?.package?.rootUrl != null) continue;
      const rootUrl = recorder.packageRoot(canonicalId);
      if (rootUrl == null) continue;
      const conflict = recorder.observe(canonicalId, { package: { rootUrl } });
      if (conflict == null) continue;
      const origin = origins.get(canonicalId);
      const site = originSites.get(canonicalId);
      report(
        contradictionDiagnostic(
          origin?.referrer.id ?? canonicalId,
          origin?.specifier ?? moduleStart,
          conflict,
        ),
        compilerFindings.contradictoryObservation,
        {
          canonicalId,
          notes:
            origin == null
              ? undefined
              : importerChainNotes(origins, origin.referrer, origin.edgeKind),
          observation: site?.observation,
          origin,
          ...includePropertiesWhen(() =>
            site == null ? undefined : { request: site.traceIndex },
          ),
        },
      );
    }
  };

  const visit = async (
    canonicalId: string,
    request?: PendingRequest,
  ): Promise<void> => {
    const referrer: ModuleLoadReferrer | undefined =
      request == null
        ? undefined
        : {
            importerId: request.origin.referrer.id,
            specifier: request.site.specifier,
          };
    const failingNotes =
      request == null
        ? undefined
        : importerChainNotes(
            origins,
            request.origin.referrer,
            request.origin.edgeKind,
          );
    const context = {
      canonicalId,
      observation: request?.site.observation,
      origin: request?.origin,
      ...includePropertiesWhen(() =>
        request == null ? undefined : { request: request.site.traceIndex },
      ),
    };
    /** Report that this request may not use its target. */
    const refuse = (
      diagnostic: Diagnostic,
      finding: PackageFindingClassification,
      notes?: readonly string[],
    ): void => {
      if (request != null) recorder.settle(request.site.traceIndex, "refused");
      report(diagnostic, finding, { ...context, notes });
    };
    let loaded = loadedSources.get(canonicalId);
    if (loaded == null) {
      loaded = await loader.load(canonicalId, referrer);
      const conflict = observeModule(canonicalId, loaded.observation, loaded);
      recorder.visit(
        canonicalId,
        visitKind(canonicalId, loaded),
        loaded.diagnostics.length > 0 || conflict != null || !supplies(loaded)
          ? "load-failed"
          : "loaded",
        loaded.source?.sourceHash ??
          loaded.builtin?.sourceHash ??
          loaded.internalFfi?.sourceHash,
      );
      for (const diagnostic of loaded.diagnostics) {
        report(diagnostic, compilerFindings.unloadable, {
          ...context,
          notes: failingNotes,
        });
      }
      if (conflict != null) {
        const diagnostic = contradictionDiagnostic(
          referrer?.importerId ?? canonicalId,
          referrer?.specifier ?? moduleStart,
          conflict,
        );
        report(diagnostic, compilerFindings.contradictoryObservation, {
          ...context,
          notes: failingNotes,
        });
        loaded = { diagnostics: [...loaded.diagnostics, diagnostic] };
      }
      loadedSources.set(canonicalId, loaded);
    }
    if (loaded.diagnostics.length > 0) return;
    const intrinsic = loaded.privateIntrinsicModule;
    if (intrinsic != null || isPrivateIntrinsicModuleId(canonicalId)) {
      const site = request?.site.location ?? moduleStart;
      const fail = (
        message: string,
        finding: PackageFindingClassification = compilerFindings.privateModule,
      ) =>
        refuse(
          {
            ...linkDiagnostic(
              referrer?.importerId ?? canonicalId,
              site,
              message,
            ),
            code: "OSEO1001",
          },
          finding,
        );
      if (intrinsic == null || request?.site.edgeKind === "discovery") {
        fail("Module absent from the closed source snapshot.");
        return;
      }
      if (
        !isPrivateIntrinsicModuleId(canonicalId) ||
        intrinsic.canonicalId !== canonicalId ||
        loaded.source != null ||
        loaded.builtin != null ||
        loaded.internalFfi != null ||
        request?.origin.referrer.kind !== "module" ||
        !intrinsic.trustedImporters.includes(request.origin.referrer.id)
      ) {
        fail(
          "Only a registered trusted module may import this private intrinsic.",
        );
        return;
      }
      if (referrer?.specifier.attributes?.length) {
        fail(
          "A private intrinsic does not accept import attributes.",
          compilerFindings.importAttribute,
        );
        return;
      }
      if (discovered.has(canonicalId)) return;
      discovered.add(canonicalId);
      origins.set(canonicalId, request.origin);
      originSites.set(canonicalId, request.site);
      // The placeholder gives the linker an identity for the import. A
      // private call resolves that identity without reading a runtime cell.
      const arities = privateIntrinsicArities(intrinsic);
      modules.push({
        canonicalId,
        dependencies: [],
        resolutions: [],
        sourceHash: JSON.stringify(Object.fromEntries(arities)),
        syntax: {
          kind: "module",
          sourceId: canonicalId,
          range: site.range,
          imports: [],
          varNames: [],
          body: [],
          exports: [...arities.keys()].map((name) => ({
            kind: "local",
            localName: name,
            exportedName: name,
            range: site.range,
          })),
        },
      });
      return;
    }
    if (loaded.internalFfi != null) {
      const ffi = loaded.internalFfi;
      const site = request?.site.location ?? moduleStart;
      let error;
      let finding: PackageFindingClassification =
        compilerFindings.privateModule;
      if (loaded.source != null || loaded.builtin != null) {
        error = "A real module occupies the internal FFI identity.";
      } else if (
        canonicalId !== ffi.canonicalId ||
        request?.origin.referrer.kind !== "module" ||
        !ffi.trustedImporters.has(request.origin.referrer.id)
      ) {
        error = "Only a registered trusted module may import this FFI binding.";
      } else if (referrer?.specifier.attributes?.length) {
        error = "An internal FFI binding does not accept import attributes.";
        finding = compilerFindings.importAttribute;
      }
      if (error != null) {
        refuse(
          linkDiagnostic(referrer?.importerId ?? canonicalId, site, error),
          finding,
        );
        return;
      }
      if (discovered.has(canonicalId)) return;
      discovered.add(canonicalId);
      if (request != null) {
        origins.set(canonicalId, request.origin);
        originSites.set(canonicalId, request.site);
      }
      modules.push({
        canonicalId,
        dependencies: [],
        resolutions: [],
        sourceHash: ffi.sourceHash,
        syntax: ffiModuleSyntax(ffi),
      });
      return;
    }
    if (loaded.builtin != null) {
      if (canonicalId !== loaded.builtin.specifier) {
        refuse(
          linkDiagnostic(
            canonicalId,
            moduleStart,
            "A builtin module must use its canonical specifier identity.",
          ),
          compilerFindings.privateModule,
        );
        return;
      }
      if (referrer?.specifier.attributes?.length) {
        refuse(
          linkDiagnostic(
            referrer.importerId,
            referrer.specifier,
            "A builtin module does not accept import attributes.",
          ),
          compilerFindings.importAttribute,
        );
        return;
      }
      if (discovered.has(canonicalId)) return;
      discovered.add(canonicalId);
      if (request != null) {
        origins.set(canonicalId, request.origin);
        originSites.set(canonicalId, request.site);
      }
      modules.push({
        canonicalId,
        moduleKind: "builtin",
        builtin: loaded.builtin.specifier,
        sourceHash: loaded.builtin.sourceHash,
        dependencies: [],
        resolutions: [],
      });
      return;
    }
    if (loaded.source == null) return;
    if (referrer == null && loaded.source.kind === "json") {
      refuse(
        linkDiagnostic(
          canonicalId,
          moduleStart,
          "A JSON module cannot be the entry module.",
        ),
        compilerFindings.moduleKind,
      );
      return;
    }
    const requestedJson =
      referrer?.specifier.attributes?.some(
        (attribute) => attribute.key === "type" && attribute.value === "json",
      ) ?? false;
    if (requestedJson !== (loaded.source.kind === "json")) {
      refuse(
        linkDiagnostic(
          referrer?.importerId ?? canonicalId,
          referrer?.specifier ?? moduleStart,
          "The module kind does not match its import attributes.",
        ),
        compilerFindings.moduleKind,
        failingNotes,
      );
      return;
    }
    if (discovered.has(canonicalId)) return;
    discovered.add(canonicalId);
    if (request != null) {
      origins.set(canonicalId, request.origin);
      originSites.set(canonicalId, request.site);
    }
    const moduleNotes = importerChainNotes(origins, {
      id: canonicalId,
      kind: "module",
    });
    let parsed;
    if (loaded.source.kind === "json") {
      try {
        parsed = { diagnostics: [], module: jsonModuleSyntax(loaded.source) };
      } catch (error) {
        const diagnostic = linkDiagnostic(
          referrer?.importerId ?? canonicalId,
          referrer?.specifier ?? moduleStart,
          error instanceof SyntaxError
            ? "Invalid JSON module source."
            : "JSON module construction exceeds compiler limits.",
        );
        recorder.visit(canonicalId, "file", "parse-failed");
        report(
          error instanceof SyntaxError
            ? diagnostic
            : { ...diagnostic, code: "OSEO1001" },
          compilerFindings.json,
          { ...context, notes: failingNotes },
        );
        return;
      }
    } else {
      parsed = frontend.parseModule({
        source: loaded.source.source,
        sourceId: canonicalId,
      });
    }
    const rejected = parsed.module == null || parsed.diagnostics.length > 0;
    recorder.visit(canonicalId, "file", rejected ? "parse-failed" : "parsed");
    for (const diagnostic of parsed.diagnostics) {
      report(diagnostic, compilerFindings.parse, {
        ...context,
        notes: moduleNotes,
      });
    }
    if (parsed.module == null || rejected) return;
    const moduleReferrer: ModuleRequestReferrer = {
      id: canonicalId,
      kind: "module",
    };
    const sites = await resolveSites(
      moduleReferrer,
      requestSites(parsed.module, parsed.module.importCalls),
    );
    moduleSites.set(canonicalId, sites);
    const dependencies: ModuleDependency[] = [];
    const resolutions: ModuleResolution[] = [];
    const dependencyIds = new Set<string>();
    for (const site of sites) {
      if (site.edgeKind !== "evaluation") continue;
      resolutions.push({
        canonicalId: site.canonicalId,
        specifier: site.specifier,
      });
      if (!dependencyIds.has(site.canonicalId)) {
        dependencyIds.add(site.canonicalId);
        dependencies.push({
          canonicalId: site.canonicalId,
          specifier: site.specifier,
        });
      }
    }
    modules.push({
      canonicalId,
      dependencies,
      resolutions,
      sourceHash: loaded.source.sourceHash,
      syntax: parsed.module,
      moduleKind: loaded.source.kind ?? "javascript",
    });
    for (const site of sites) {
      const pending = pendingRequest(moduleReferrer, site);
      if (site.edgeKind === "discovery") {
        queue.push(pending);
        continue;
      }
      // eslint-disable-next-line no-await-in-loop -- Preserve source order.
      await visit(site.canonicalId, pending);
    }
  };

  // Script requests resolve first, and their targets are visited after
  // the entry's static closure and before any module's `import()` target.
  const scriptSites: {
    readonly referrer: ModuleRequestReferrer;
    readonly sites: readonly ResolvedSite[];
  }[] = [];
  const observeRoot = (
    kind: ModuleRequestReferrer["kind"],
    canonicalId: string,
    root: ModuleRootObservation | undefined,
  ): void => {
    recorder.root(kind, canonicalId, root);
    // A Script is not a module, so its facts stay with its root record.
    const conflict = recorder.observe(
      kind === "module" ? canonicalId : undefined,
      root?.observation,
      canonicalId,
    );
    if (conflict == null) return;
    report(
      contradictionDiagnostic(canonicalId, moduleStart, conflict),
      compilerFindings.contradictoryObservation,
      {
        observation: root?.observation,
        ...includePropertiesWhen(() =>
          kind === "module" ? { canonicalId } : undefined,
        ),
      },
    );
  };
  if (entryId != null) observeRoot("module", entryId, entryRoot);
  for (const script of scripts) {
    observeRoot("script", script.canonicalId, script.root);
  }
  for (const script of scripts) {
    const referrer: ModuleRequestReferrer = {
      id: script.canonicalId,
      kind: "script",
    };
    // eslint-disable-next-line no-await-in-loop -- Preserve Script order.
    const sites = await resolveSites(
      referrer,
      requestSites(undefined, script.program.importCalls),
    );
    scriptSites.push({ referrer, sites });
  }
  if (entryId != null) await visit(entryId);
  queue.unshift(
    ...scriptSites.flatMap(({ referrer, sites }) =>
      sites.map((site) => pendingRequest(referrer, site)),
    ),
  );
  for (let index = 0; index < queue.length; index += 1) {
    const pending = queue[index]!;
    // eslint-disable-next-line no-await-in-loop -- Preserve discovery order.
    await visit(pending.site.canonicalId, pending);
  }
  // A failed build is refused already, and its lookups may be incomplete.
  if (findings.length === 0) await repeatOutdatedLookups();
  assignContainingPackages();

  const requests: ModuleRequestRecord[] = [];
  const siteIndices = new Map<ResolvedSite, number>();
  const record = (
    referrer: ModuleRequestReferrer,
    sites: readonly ResolvedSite[],
  ): void => {
    const importerPackage =
      referrer.kind === "script" ? referrerPackage(referrer) : undefined;
    for (const site of sites) {
      siteIndices.set(site, requests.length);
      requests.push({
        byteRange: site.location.byteRange,
        edgeKind: site.edgeKind,
        ...includePropertiesWhen(() =>
          importerPackage == null ? undefined : { importerPackage },
        ),
        index: requests.length,
        ...includePropertiesWhen(() =>
          site.observation == null
            ? undefined
            : { observation: site.observation },
        ),
        range: site.location.range,
        referrer,
        specifier: site.specifier,
        targetId: site.canonicalId,
      });
    }
  };
  for (const { referrer, sites } of scriptSites) record(referrer, sites);
  for (const module of modules) {
    record(
      { id: module.canonicalId, kind: "module" },
      moduleSites.get(module.canonicalId) ?? [],
    );
  }
  const discoveredModules: ModuleGraphNode[] = [];
  for (const module of modules) {
    const site = originSites.get(module.canonicalId);
    const discoveredBy = site == null ? undefined : siteIndices.get(site);
    const observation = recorder.facts(module.canonicalId);
    discoveredModules.push({
      ...module,
      ...includePropertiesWhen(() =>
        discoveredBy == null ? undefined : { discoveredBy },
      ),
      ...includePropertiesWhen(() =>
        observation == null ? undefined : { observation },
      ),
    });
  }
  const diagnostics = completeFindings();
  return {
    diagnostics,
    modules: discoveredModules,
    requests,
    trace: recorder.finish(),
  };
}

/**
 * Discover and parse one closed module graph without evaluating its modules.
 *
 * Literal `import()` sites, which a module frontend produces only when
 * static-specifier imports are enabled, add discovery edges: their
 * targets and those targets' closures join {@link ModuleGraph.modules},
 * but never a module's `dependencies`. A target that cannot be resolved,
 * loaded, or parsed fails discovery with its source location and its
 * importer chain in the diagnostic notes.
 */
export async function buildModuleGraph(
  frontend: ModuleSourceFrontend,
  loader: ModuleLoader,
  resolver: ModuleResolver,
  entryId: string,
  options: ModuleGraphOptions = {},
): Promise<ModuleGraphResult> {
  const result = await discoverModules(
    frontend,
    loader,
    resolver,
    entryId,
    options.scripts ?? [],
    options.root,
  );
  return result.diagnostics.length > 0
    ? { diagnostics: result.diagnostics, trace: result.trace }
    : {
        diagnostics: result.diagnostics,
        graph: {
          entryId,
          kind: "module-graph",
          modules: result.modules,
          requests: result.requests,
        },
        trace: result.trace,
      };
}

/**
 * Discover the modules that Script referrers reach through `import()`,
 * for a Script program with no module entry. Each Script resolves its
 * requests against its own canonical identity, and a module with the same
 * identity is a separate record.
 */
export async function buildScriptRequests(
  frontend: ModuleSourceFrontend,
  loader: ModuleLoader,
  resolver: ModuleResolver,
  scripts: readonly ScriptRequestReferrer[],
): Promise<ScriptRequestResult> {
  const result = await discoverModules(
    frontend,
    loader,
    resolver,
    undefined,
    scripts,
  );
  return result.diagnostics.length > 0
    ? { diagnostics: result.diagnostics, trace: result.trace }
    : {
        closure: {
          kind: "script-request-closure",
          modules: result.modules,
          requests: result.requests,
        },
        diagnostics: result.diagnostics,
        trace: result.trace,
      };
}

/** One runtime cell allocated during module instantiation. */
export interface LinkedModuleCell {
  readonly id: number;
  readonly localName: string;
  readonly moduleId: string;
}

/** One linked imported binding or namespace reference. */
export interface LinkedModuleImport {
  readonly cellId?: number;
  readonly importedName: string;
  readonly localName: string;
  readonly namespaceModuleId?: string;
}

/** One export resolved to the cell that provides its live value. */
export interface LinkedModuleExport {
  readonly cellId: number;
  readonly exportedName: string;
  readonly sourceModuleId: string;
}

/** One module after import and export name resolution. */
export interface LinkedModule {
  readonly canonicalId: string;
  readonly cellIds: readonly number[];
  readonly componentId: number;
  readonly exports: readonly LinkedModuleExport[];
  readonly imports: readonly LinkedModuleImport[];
  /**
   * The cell holding this module's namespace object, present when an
   * import or an `export * as` names that namespace. Every such reference
   * shares the one cell, so namespace identity is per module.
   */
  readonly namespaceCellId?: number;
  readonly namespaceNames: readonly string[];
}

/** One deterministic strongly connected module component. */
export interface ModuleComponent {
  readonly cyclic: boolean;
  readonly id: number;
  /** Module IDs in evaluation order, ending with the component root. */
  readonly moduleIds: readonly string[];
}

/** Closed graph with live-cell and evaluation identities fixed. */
export interface LinkedModuleGraph {
  readonly cells: readonly LinkedModuleCell[];
  readonly components: readonly ModuleComponent[];
  readonly entryId: string;
  /**
   * Startup evaluation order. A discovered graph lists only the entry's
   * static closure; modules that only `import()` reaches are linked but
   * not scheduled.
   */
  readonly evaluationOrder: readonly string[];
  readonly kind: "linked-module-graph";
  readonly modules: readonly LinkedModule[];
}

/** Result of static module linking and instantiation planning. */
export interface ModuleLinkResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly graph?: LinkedModuleGraph;
}

interface ExportCandidate {
  readonly cellId: number;
  readonly sourceModuleId: string;
}

function linkDiagnostic(
  sourceId: string,
  locationValue: LocatedSyntax,
  message: string,
): Diagnostic {
  return {
    byteRange: locationValue.byteRange ?? { end: 0, start: 0 },
    code: "OSEO2001",
    message,
    range: locationValue.range,
    sourceId,
  };
}

function resolvedModuleId(
  module: ModuleGraphNode,
  specifier: SyntaxModuleSpecifier,
): string | undefined {
  return module.resolutions.find(
    (resolution) =>
      resolution.specifier === specifier ||
      sameSpecifier(resolution.specifier, specifier),
  )?.canonicalId;
}

function sameSpecifier(
  left: SyntaxModuleSpecifier,
  right: SyntaxModuleSpecifier,
): boolean {
  return (
    left.value === right.value &&
    left.byteRange.start === right.byteRange.start &&
    left.byteRange.end === right.byteRange.end
  );
}

export function importedBinding(
  module: ModuleGraphNode,
  localName: string,
): SyntaxImportEntry | undefined {
  return moduleNodeSyntax(module).imports.find(
    (entry) => entry.localName === localName && entry.importedName != null,
  );
}

function sameExport(left: ExportCandidate, right: ExportCandidate): boolean {
  return left.cellId === right.cellId;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function moduleDepthFirstOrder(graph: ModuleGraph): readonly string[] {
  const nodes = new Map(
    graph.modules.map((module) => [module.canonicalId, module]),
  );
  const visited = new Set<string>();
  const order: string[] = [];
  const visit = (rootId: string): void => {
    if (visited.has(rootId)) return;
    visited.add(rootId);
    const frames: { dependencyIndex: number; moduleId: string }[] = [
      { dependencyIndex: 0, moduleId: rootId },
    ];
    while (frames.length > 0) {
      const frame = frames.at(-1)!;
      const dependencies = nodes.get(frame.moduleId)?.dependencies ?? [];
      const dependency = dependencies[frame.dependencyIndex];
      if (dependency != null) {
        frame.dependencyIndex += 1;
        if (visited.has(dependency.canonicalId)) continue;
        visited.add(dependency.canonicalId);
        frames.push({
          dependencyIndex: 0,
          moduleId: dependency.canonicalId,
        });
        continue;
      }
      order.push(frame.moduleId);
      frames.pop();
    }
  };
  // A Script's request closure has no entry module.
  if (nodes.has(graph.entryId)) visit(graph.entryId);
  // Graph discovery records its requests, and every module it finds
  // outside the entry's static closure is one that only `import()`
  // reaches. Such a module evaluates on request, never at startup. A
  // hand-built graph without request records keeps ordering every
  // module.
  if (graph.requests != null) return order;
  for (const moduleId of [...nodes.keys()].toSorted(compareCodeUnits)) {
    visit(moduleId);
  }
  return order;
}

function moduleComponents(graph: ModuleGraph): readonly ModuleComponent[] {
  const nodes = new Map(
    graph.modules.map((module) => [module.canonicalId, module]),
  );
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const stacked = new Set<string>();
  const found: string[][] = [];
  let nextIndex = 0;

  const begin = (moduleId: string): void => {
    const index = nextIndex;
    nextIndex += 1;
    indices.set(moduleId, index);
    lowLinks.set(moduleId, index);
    stack.push(moduleId);
    stacked.add(moduleId);
  };

  const strongConnect = (root: string): void => {
    begin(root);
    const frames: { dependencyIndex: number; moduleId: string }[] = [
      { dependencyIndex: 0, moduleId: root },
    ];
    while (frames.length > 0) {
      const frame = frames.at(-1)!;
      const index = indices.get(frame.moduleId)!;
      const dependencies = nodes.get(frame.moduleId)?.dependencies ?? [];
      const dependency = dependencies[frame.dependencyIndex];
      if (dependency != null) {
        frame.dependencyIndex += 1;
        if (!indices.has(dependency.canonicalId)) {
          begin(dependency.canonicalId);
          frames.push({
            dependencyIndex: 0,
            moduleId: dependency.canonicalId,
          });
        } else if (stacked.has(dependency.canonicalId)) {
          lowLinks.set(
            frame.moduleId,
            Math.min(
              lowLinks.get(frame.moduleId) ?? index,
              indices.get(dependency.canonicalId) ?? index,
            ),
          );
        }
        continue;
      }
      if (lowLinks.get(frame.moduleId) === index) {
        const component: string[] = [];
        for (;;) {
          const member = stack.pop();
          if (member == null) {
            throw new Error("Module component stack underflow.");
          }
          stacked.delete(member);
          component.push(member);
          if (member === frame.moduleId) break;
        }
        found.push(component);
      }
      frames.pop();
      const parent = frames.at(-1);
      if (parent != null) {
        lowLinks.set(
          parent.moduleId,
          Math.min(
            lowLinks.get(parent.moduleId) ?? index,
            lowLinks.get(frame.moduleId) ?? index,
          ),
        );
      }
    }
  };
  // The entry's static closure comes first. Modules that only `import()`
  // reaches are linked too, each from the first one not yet indexed, so
  // their components follow the entry's in graph order.
  const roots = [
    graph.entryId,
    ...graph.modules.map((module) => module.canonicalId),
  ];
  for (const root of roots) {
    if (indices.has(root)) continue;
    strongConnect(root);
  }
  const evaluationOrder = moduleDepthFirstOrder(graph);
  const evaluationIndex = new Map(
    evaluationOrder.map((moduleId, index) => [moduleId, index]),
  );
  return found
    .map((moduleIds) =>
      moduleIds.toSorted(
        (left, right) =>
          (evaluationIndex.get(left) ?? Number.MAX_SAFE_INTEGER) -
          (evaluationIndex.get(right) ?? Number.MAX_SAFE_INTEGER),
      ),
    )
    .toSorted(
      (left, right) =>
        (evaluationIndex.get(left[0] ?? "") ?? Number.MAX_SAFE_INTEGER) -
        (evaluationIndex.get(right[0] ?? "") ?? Number.MAX_SAFE_INTEGER),
    )
    .map((moduleIds, id) => {
      const first = nodes.get(moduleIds[0] ?? "");
      const selfCycle = first?.dependencies.some(
        (dependency) => dependency.canonicalId === first.canonicalId,
      );
      return {
        cyclic: moduleIds.length > 1 || selfCycle === true,
        id,
        moduleIds,
      };
    });
}

/** Resolve live imports, exports, namespace keys, and cyclic graph order. */
export function linkModuleGraph(graph: ModuleGraph): ModuleLinkResult {
  const findings: LinkFinding[] = [];
  const nodes = new Map(
    graph.modules.map((module) => [module.canonicalId, module]),
  );
  const cells: LinkedModuleCell[] = [];
  const cellIds = new Map<string, number>();
  const exportsByModule = new Map<string, Map<string, ExportCandidate>>();
  const explicitNames = new Map<string, Set<string>>();
  const ambiguousNames = new Map<string, Set<string>>();
  const namespaceCells = new Map<string, number>();

  const cellFor = (moduleId: string, localName: string): number => {
    const key = `${moduleId}\0${localName}`;
    const existing = cellIds.get(key);
    if (existing != null) return existing;
    const id = cells.length;
    cells.push({ id, localName, moduleId });
    cellIds.set(key, id);
    return id;
  };

  const namespaceCellFor = (moduleId: string): number => {
    const existing = namespaceCells.get(moduleId);
    if (existing != null) return existing;
    const cellId = cellFor(moduleId, `*namespace:${moduleId}*`);
    namespaceCells.set(moduleId, cellId);
    return cellId;
  };

  for (const module of graph.modules) {
    const moduleExports = new Map<string, ExportCandidate>();
    const names = new Set<string>();
    exportsByModule.set(module.canonicalId, moduleExports);
    explicitNames.set(module.canonicalId, names);
    ambiguousNames.set(module.canonicalId, new Set());
    for (const [index, entry] of moduleNodeSyntax(module).exports.entries()) {
      if (entry.kind === "star") continue;
      if (names.has(entry.exportedName)) {
        findings.push({
          diagnostic: linkDiagnostic(
            module.canonicalId,
            entry,
            `Duplicate export '${entry.exportedName}'.`,
          ),
        });
        continue;
      }
      names.add(entry.exportedName);
      if (entry.kind === "local") {
        if (importedBinding(module, entry.localName) == null) {
          moduleExports.set(entry.exportedName, {
            cellId: cellFor(module.canonicalId, entry.localName),
            sourceModuleId: module.canonicalId,
          });
        }
      } else if (entry.kind === "default") {
        moduleExports.set("default", {
          cellId: cellFor(module.canonicalId, `*default:${index}*`),
          sourceModuleId: module.canonicalId,
        });
      } else if (entry.kind === "namespace") {
        // ResolveExport answers an `export * as` entry with the requested
        // module's namespace directly, so it never waits on star
        // resolution and no star export can shadow or make it ambiguous.
        const targetId = resolvedModuleId(module, entry.specifier);
        if (targetId == null || !nodes.has(targetId)) {
          findings.push({
            diagnostic: linkDiagnostic(
              module.canonicalId,
              entry,
              `Module '${entry.specifier.value}' was not resolved.`,
            ),
            specifier: entry.specifier,
          });
          continue;
        }
        moduleExports.set(entry.exportedName, {
          cellId: namespaceCellFor(targetId),
          sourceModuleId: targetId,
        });
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const module of graph.modules) {
      const moduleExports = exportsByModule.get(module.canonicalId);
      const moduleAmbiguous = ambiguousNames.get(module.canonicalId);
      const moduleExplicit = explicitNames.get(module.canonicalId);
      if (
        moduleExports == null ||
        moduleAmbiguous == null ||
        moduleExplicit == null
      ) {
        throw new Error("Module link state is incomplete.");
      }
      for (const entry of moduleNodeSyntax(module).exports) {
        if (entry.kind === "local") {
          const imported = importedBinding(module, entry.localName);
          if (imported == null) continue;
          const targetId = resolvedModuleId(module, imported.specifier);
          const candidate =
            targetId == null || imported.importedName == null
              ? undefined
              : imported.namespace === true
                ? {
                    cellId: namespaceCellFor(targetId),
                    sourceModuleId: targetId,
                  }
                : exportsByModule.get(targetId)?.get(imported.importedName);
          const existing = moduleExports.get(entry.exportedName);
          if (
            candidate != null &&
            (existing == null || !sameExport(existing, candidate))
          ) {
            moduleExports.set(entry.exportedName, candidate);
            changed = true;
          }
          continue;
        }
        if (entry.kind === "indirect") {
          const targetId = resolvedModuleId(module, entry.specifier);
          const candidate =
            targetId == null
              ? undefined
              : exportsByModule.get(targetId)?.get(entry.importedName);
          if (
            candidate != null &&
            !moduleExports.has(entry.exportedName) &&
            !moduleAmbiguous.has(entry.exportedName)
          ) {
            moduleExports.set(entry.exportedName, candidate);
            changed = true;
          }
          continue;
        }
        if (entry.kind !== "star") continue;
        const targetId = resolvedModuleId(module, entry.specifier);
        if (targetId == null) continue;
        const targetExports = exportsByModule.get(targetId);
        const targetAmbiguous = ambiguousNames.get(targetId);
        if (targetExports == null || targetAmbiguous == null) continue;
        for (const name of targetAmbiguous) {
          if (name !== "default" && !moduleExplicit.has(name)) {
            if (!moduleAmbiguous.has(name)) changed = true;
            moduleAmbiguous.add(name);
            moduleExports.delete(name);
          }
        }
        for (const [name, candidate] of targetExports) {
          if (
            name === "default" ||
            moduleExplicit.has(name) ||
            moduleAmbiguous.has(name)
          ) {
            continue;
          }
          const existing = moduleExports.get(name);
          if (existing == null) {
            moduleExports.set(name, candidate);
            changed = true;
          } else if (!sameExport(existing, candidate)) {
            moduleExports.delete(name);
            moduleAmbiguous.add(name);
            changed = true;
          }
        }
      }
    }
  }

  const linkedImports = new Map<string, LinkedModuleImport[]>();
  for (const module of graph.modules) {
    const imports: LinkedModuleImport[] = [];
    linkedImports.set(module.canonicalId, imports);
    for (const entry of moduleNodeSyntax(module).exports) {
      if (entry.kind !== "indirect") continue;
      const targetId = resolvedModuleId(module, entry.specifier);
      const targetAmbiguous =
        targetId == null ? undefined : ambiguousNames.get(targetId);
      const candidate =
        targetId == null
          ? undefined
          : exportsByModule.get(targetId)?.get(entry.importedName);
      if (targetAmbiguous?.has(entry.importedName) === true) {
        findings.push({
          diagnostic: linkDiagnostic(
            module.canonicalId,
            entry,
            `Export '${entry.importedName}' is ambiguous.`,
          ),
          specifier: entry.specifier,
        });
      } else if (candidate == null) {
        findings.push({
          diagnostic: linkDiagnostic(
            module.canonicalId,
            entry,
            `Module has no export '${entry.importedName}'.`,
          ),
          specifier: entry.specifier,
        });
      }
    }
    for (const entry of moduleNodeSyntax(module).imports) {
      if (entry.localName == null || entry.importedName == null) continue;
      const targetId = resolvedModuleId(module, entry.specifier);
      if (targetId == null || !nodes.has(targetId)) {
        findings.push({
          diagnostic: linkDiagnostic(
            module.canonicalId,
            entry,
            `Module '${entry.specifier.value}' was not resolved.`,
          ),
          specifier: entry.specifier,
        });
        continue;
      }
      if (entry.namespace === true) {
        imports.push({
          cellId: namespaceCellFor(targetId),
          importedName: "*",
          localName: entry.localName,
          namespaceModuleId: targetId,
        });
        continue;
      }
      const targetAmbiguous = ambiguousNames.get(targetId);
      const candidate = exportsByModule.get(targetId)?.get(entry.importedName);
      if (targetAmbiguous?.has(entry.importedName) === true) {
        findings.push({
          diagnostic: linkDiagnostic(
            module.canonicalId,
            entry,
            `Import '${entry.importedName}' is ambiguous.`,
          ),
          specifier: entry.specifier,
        });
      } else if (candidate == null) {
        findings.push({
          diagnostic: linkDiagnostic(
            module.canonicalId,
            entry,
            `Module has no export '${entry.importedName}'.`,
          ),
          specifier: entry.specifier,
        });
      } else {
        imports.push({
          cellId: candidate.cellId,
          importedName: entry.importedName,
          localName: entry.localName,
        });
      }
    }
  }
  if (findings.length > 0) {
    return { diagnostics: withDiscoveryContext(graph, findings) };
  }

  // Every `import()` target resolves with its one namespace object, so
  // the target gets the namespace cell an `import * as` would share.
  for (const request of graph.requests ?? []) {
    if (request.edgeKind === "discovery") namespaceCellFor(request.targetId);
  }
  const components = moduleComponents(graph);
  const componentByModule = new Map<string, number>();
  for (const component of components) {
    for (const moduleId of component.moduleIds) {
      componentByModule.set(moduleId, component.id);
    }
  }
  const linkedModules = graph.modules.map((module): LinkedModule => {
    const moduleExports = exportsByModule.get(module.canonicalId);
    const componentId = componentByModule.get(module.canonicalId);
    if (moduleExports == null || componentId == null) {
      throw new Error("Linked module state is incomplete.");
    }
    const exports = [...moduleExports]
      .toSorted(([left], [right]) => compareCodeUnits(left, right))
      .map(([exportedName, candidate]) => ({
        cellId: candidate.cellId,
        exportedName,
        sourceModuleId: candidate.sourceModuleId,
      }));
    return {
      canonicalId: module.canonicalId,
      cellIds: cells
        .filter((cell) => cell.moduleId === module.canonicalId)
        .map((cell) => cell.id),
      componentId,
      exports,
      imports: linkedImports.get(module.canonicalId) ?? [],
      ...includePropertiesWhen(() => {
        const cellId = namespaceCells.get(module.canonicalId);
        return cellId == null ? undefined : { namespaceCellId: cellId };
      }),
      namespaceNames: exports.map((entry) => entry.exportedName),
    };
  });
  return {
    diagnostics: [],
    graph: {
      cells,
      components,
      entryId: graph.entryId,
      evaluationOrder: moduleDepthFirstOrder(graph),
      kind: "linked-module-graph",
      modules: linkedModules,
    },
  };
}
