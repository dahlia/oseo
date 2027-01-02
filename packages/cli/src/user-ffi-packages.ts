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
 * Bindings that installed packages declare, and the approval file applied
 * to the module graph that reaches them. This is the composition of the
 * instance snapshot, the approval record, and the compiler's graph check.
 *
 * Only a composition that sets both `experimentalUserFfi` and
 * `experimentalPackageFfi` reaches this, and only with `--ffi FILE`.
 * Nothing here writes the approval file or says how to approve.
 */

import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  checkFfiApprovalGraph,
  createFfiModuleLoader,
  ffiApprovalEdges,
  type ByteRange,
  type Diagnostic,
  type FfiApprovalDecision,
  type FfiApprovalEdge,
  type ModuleFileObservation,
  type ModuleGraph,
  type ModuleRequestRecord,
  type SyntaxModuleSpecifier,
  type ModuleRootObservation,
  type RuntimeInput,
  type SourceRange,
} from "@oseo/compiler";
import {
  hostPackageTreeAccess,
  packageFfiFileDigest,
  packageFfiIdentityDifference,
  readPackageFfiManifest,
  resolveFileModule,
  snapshotPackageFfi,
  type PackageFfiDeclaration,
  type PackageFfiIdentity,
  type PackageFfiInstance,
  type PackageFfiRequest,
} from "@oseo/host";
import {
  checkFfiApproval,
  checkFfiWrapperApproval,
  ffiApprovalDigest,
  ffiApprovalFileName,
  ffiApprovalLocationProblem,
  ffiApprovalSizeLimit,
  formatFfiReview,
  linkedFfiApprovalDifference,
  observeFfiBinding,
  parseFfiApproval,
  unusedFfiApprovals,
  type FfiApproval,
  type FfiApprovalGrant,
  type FfiApprovalRefusal,
  type FfiBindingObservation,
} from "./ffi-approval.ts";
import type { PreparedProviderSdk } from "./native-inputs.ts";
import {
  declare,
  isRootProjectModule,
  parseDeclaration,
  RegistrationError,
  userFileId,
  type PackageBindings,
  type UserFfi,
  type UserModule,
} from "./user-ffi.ts";

/** Why something cannot be used, in words for a diagnostic. */
interface Refused {
  readonly kind: "refused";
  readonly message: string;
}

const refused = (message: string): Refused => ({ kind: "refused", message });

/** One observed instance and the request that observes it again. */
interface Observed {
  readonly kind: "observed";
  readonly request: PackageFfiRequest;
  readonly instance: PackageFfiInstance;
}

/** An import that made no request because it named only types. */
interface Erased {
  readonly importerId: string;
  readonly bindingId: string;
  readonly specifier: SyntaxModuleSpecifier;
}

/** One reserved module of an instance, whether or not it can be built. */
interface Declared {
  readonly owner: Observed;
  readonly entry: PackageFfiDeclaration;
  readonly module?: UserModule;
  /** Why no build can use the declaration, located or in words. */
  readonly diagnostic?: Diagnostic;
  readonly reason?: string;
}

/**
 * The modules that may import a binding directly: files of the owning
 * instance, by the canonical URL that the snapshot lists them under. The
 * approval of the graph then compares the bytes of each one.
 */
class InstanceFiles extends Set<string> {
  readonly #instance: PackageFfiInstance;
  constructor(instance: PackageFfiInstance) {
    super();
    this.#instance = instance;
  }
  override has(id: string): boolean {
    return packageFfiFileDigest(this.#instance, id) != null;
  }
}

/** Printable ASCII in quotation marks, so no path can hide in a message. */
function quote(text: string): string {
  return JSON.stringify(text).replace(
    /[^\x20-\x7e]/gu,
    (character) =>
      "\\u{" + character.codePointAt(0)!.toString(16).padStart(4, "0") + "}",
  );
}

interface Site {
  readonly byteRange?: ByteRange;
  readonly range: SourceRange;
}

function at(site: Site, sourceId: string, message: string) {
  return {
    byteRange: site.byteRange ?? { end: 0, start: 0 },
    code: "OSEO3003",
    message,
    range: site.range,
    sourceId,
  } satisfies Diagnostic;
}

type ApprovalFile =
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      /** The real path of the file relative to the real root. */
      readonly path: string;
    }
  | { readonly kind: "unread"; readonly message: string };

const unread = (message: string): ApprovalFile => ({ kind: "unread", message });

/**
 * Read the approval file of a project from one descriptor. The name is
 * fixed, the last component is never followed as a link, and the file
 * must be a regular file with one name. Where it really lies is reported
 * for the location check and not assumed.
 */
async function readApprovalFile(root: string): Promise<ApprovalFile> {
  const path = join(root, ffiApprovalFileName);
  const name = quote(ffiApprovalFileName);
  let file: Awaited<ReturnType<typeof hostPackageTreeAccess.open>>;
  try {
    // A host without a no-follow open still refuses a link here.
    if ((await lstat(path)).isSymbolicLink()) throw new Error("A link.");
    file = await hostPackageTreeAccess.open(path);
  } catch (error) {
    const missing =
      error instanceof Error && "code" in error && error.code === "ENOENT";
    return unread(
      missing
        ? `The root project has no approval file ${name}.`
        : `The approval file ${name} cannot be opened as a regular file.`,
    );
  }
  try {
    const status = await file.stat();
    if (!status.isFile() || status.nlink !== 1n) {
      return unread(
        `The approval file ${name} is not a regular file with one name.`,
      );
    }
    if (status.size > BigInt(ffiApprovalSizeLimit)) {
      return unread(`The approval file ${name} is too large.`);
    }
    // One byte more than the size shows a file that grew meanwhile.
    const bytes = new Uint8Array(Number(status.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      // eslint-disable-next-line no-await-in-loop -- Reads are ordered.
      const count = await file.read(bytes.subarray(length));
      if (count === 0) break;
      length += count;
    }
    if (length !== bytes.length - 1) {
      return unread(`The approval file ${name} changed while it was read.`);
    }
    const place = relative(await realpath(root), await realpath(path));
    return {
      kind: "bytes",
      bytes: bytes.subarray(0, length),
      path: place.split(sep).join("/"),
    };
  } catch {
    return unread(`The approval file ${name} could not be read.`);
  } finally {
    await file.close();
  }
}

/** Parse and place the bytes of one read. A refusal is final. */
function readApproval(file: ApprovalFile): FfiApproval | Refused {
  if (file.kind === "unread") return refused(file.message);
  const approval = parseFfiApproval(file.bytes);
  if (approval.kind === "refused") return approval;
  return ffiApprovalLocationProblem(approval, file.path) ?? approval;
}

/**
 * The instance directory that an observation names: nothing for a module
 * of no package, and null for a package whose directory is unknown, which
 * is neither an instance nor the root project.
 */
function packageRoot(
  observation: ModuleFileObservation | undefined,
): string | null | undefined {
  const found = observation?.package;
  return found == null ? undefined : (found.rootUrl ?? null);
}

/** Where a module on a path to a binding belongs. */
type Place =
  | { readonly kind: "root" }
  | { readonly kind: "instance"; readonly observed: Observed }
  | Refused;

/**
 * What settles the requests that the graph's own rules leave open. A build
 * asks the approval file. A review admits and notes each one, and returns
 * text instead of anything that could be built.
 */
interface Judge {
  /** Why every request is refused before it is looked at. */
  readonly refusal?: string;
  /**
   * Settle one binding for the package that declares it and the root
   * project, or for a wrapper. A string refuses.
   */
  settle(
    observed: FfiBindingObservation,
    wrapper: PackageFfiIdentity | undefined,
  ): string | undefined;
}

/** A graph that reaches a package binding, with every request settled. */
interface Examined<J extends Judge> {
  readonly judge: J;
  /** The first request that reaches a binding. */
  readonly covered: FfiApprovalEdge;
  /** Every instance on a path to a binding. */
  readonly used: readonly Observed[];
}

/** No source states the version before the link: see *F7-03.md*. */
const systemBinding =
  "It binds a system library. A library gives its symbols versions that " +
  "nothing states before the link, so no approval can cover the binding.";

/** The digest of a root's manifest as the whole graph observed it. */
function observedManifestDigest(
  graph: ModuleGraph,
  entryRoot: ModuleRootObservation | undefined,
  rootUrl: string,
): string | undefined {
  const digests = new Set<string | undefined>();
  const observations = [
    entryRoot?.observation,
    ...(graph.requests ?? []).map((request) => request.observation),
  ];
  for (const observation of observations) {
    const found = observation?.package;
    if (found?.rootUrl !== rootUrl) continue;
    // An observation that names no manifest leaves the digest unknown.
    digests.add(
      observation?.manifests?.find(
        (manifest) => manifest.canonicalUrl === found.manifestUrl,
      )?.digest,
    );
  }
  const [digest] = digests;
  return digests.size === 1 ? digest : undefined;
}

const contestedBinding =
  "More than one installed package declares its reserved module.";

/**
 * Extend a root registration with the bindings of installed packages.
 * The result shares the registration's modules and call sites.
 */
export function withPackageFfi(ffi: UserFfi, runtime: RuntimeInput): UserFfi {
  const projectRootUrl = pathToFileURL(ffi.root).href + "/";
  /** Every package root that a resolution named, with what it lists. */
  const roots = new Map<string, Observed | Refused | undefined>();
  const declared = new Map<string, Declared>();
  /** Reserved modules that more than one observed package lists. */
  const contested = new Set<string>();
  /** Type-only imports of reserved modules that the frontend dropped. */
  const dropped: Erased[] = [];
  let nextIndex = ffi.modules.size;

  async function register(
    packageRootUrl: string,
    manifestUrl: string,
    manifestDigest: string,
  ): Promise<Observed | Refused | undefined> {
    try {
      // Only this list registers declarations. A package without one is
      // an ordinary package and costs one read of its manifest.
      const manifest = readPackageFfiManifest(
        await readFile(new URL(manifestUrl)),
      );
      if (manifest.kind !== "manifest") return refused(manifest.message);
      if (manifest.declarations.length === 0) return undefined;
    } catch {
      return refused("The package manifest could not be read.");
    }
    const request = { packageRootUrl, projectRootUrl, manifestDigest };
    const instance = await snapshotPackageFfi(request);
    if (instance.kind === "refused") return refused(instance.message);
    const owner: Observed = { kind: "observed", request, instance };
    const importers = new InstanceFiles(instance);
    for (const entry of instance.declarations) {
      // A package nested in another's directory can list the same file.
      // Whichever was observed first would own it, so neither does.
      if (declared.has(entry.virtualUrl) || ffi.modules.has(entry.virtualUrl)) {
        contested.add(entry.virtualUrl);
        continue;
      }
      const moduleIndex = nextIndex++;
      try {
        // Only the bytes that the identity covers are parsed.
        const module = declare(
          {
            path: entry.path,
            record: parseDeclaration(entry.source, entry.declarationUrl),
            source: entry.source,
            sourceId: entry.declarationUrl,
          },
          moduleIndex,
          importers,
          runtime,
          ffi.target,
          ffi.sdk,
        );
        if (module.canonicalId !== entry.virtualUrl) {
          throw new Error("Its reserved module has another spelling.");
        }
        if (module.library != null) throw new Error(systemBinding);
        createFfiModuleLoader(new Map(), [module]);
        const registered = { ...module, instance: instance.rootUrl };
        ffi.modules.set(entry.virtualUrl, registered);
        declared.set(entry.virtualUrl, { owner, entry, module: registered });
      } catch (error) {
        declared.set(entry.virtualUrl, {
          owner,
          entry,
          ...(error instanceof RegistrationError
            ? { diagnostic: error.diagnostic }
            : { reason: error instanceof Error ? error.message : "" }),
        });
      }
    }
    return owner;
  }

  /**
   * Check every request that reaches a package binding. The graph's own
   * rules come first and the judge settles what they leave open. Nothing
   * is returned for a graph that holds no such binding, and then the judge
   * is not opened.
   */
  async function examine<J extends Judge>(
    graph: ModuleGraph,
    entryRoot: ModuleRootObservation | undefined,
    sdk: PreparedProviderSdk | undefined,
    open: () => Promise<J>,
  ): Promise<Examined<J> | undefined> {
    const requests = graph.requests ?? [];
    const nodes = new Map(graph.modules.map((n) => [n.canonicalId, n]));
    /**
     * A request enters an instance by the package's name, through no
     * export map but the instance's own, or from a module of that
     * instance. For a file path into a package, the resolver names the
     * instance only if it met the package before, so a path would make
     * the answer depend on the order of requests.
     */
    const enters = (request: ModuleRequestRecord): boolean => {
      const entered = packageRoot(nodes.get(request.targetId)?.observation);
      const from = packageRoot(nodes.get(request.referrer.id)?.observation);
      if (entered == null || from === entered) return true;
      const selected = request.observation?.package;
      return (
        selected?.rootUrl === entered &&
        selected.requestedName != null &&
        (request.observation?.selection ?? []).every(
          (step) =>
            step.map !== "exports" || step.manifestUrl === selected.manifestUrl,
        )
      );
    };
    // An erased import made no request, and it was erased on what was
    // known when its module was parsed. It holds only if the finished
    // graph has one declaring package for the binding, the importer is
    // a module of it, and nothing comes into that package but by its
    // name. Then every module of the package is parsed after the
    // package was observed, in any order of discovery.
    for (const { importerId, bindingId, specifier } of dropped) {
      const owner = declared.get(bindingId)?.owner.instance.rootUrl;
      const within = (id: string) =>
        packageRoot(nodes.get(id)?.observation) === owner;
      const sound =
        !contested.has(bindingId) &&
        within(importerId) &&
        (!within(graph.entryId) ||
          packageRoot(entryRoot?.observation) === owner) &&
        requests.every((r) => !within(r.targetId) || enters(r));
      if (!sound) {
        throw new RegistrationError(
          at(
            specifier,
            importerId,
            `The type-only import of ${quote(specifier.value)} names the ` +
              `package binding ${quote(bindingId)}, which only a module ` +
              "of the one package that declares it can name.",
          ),
        );
      }
    }
    const present = graph.modules
      .map((node) => node.canonicalId)
      .filter((id) => declared.get(id)?.module != null);
    if (present.length === 0) return undefined;
    const { edges } = ffiApprovalEdges(graph, present);
    const judge = await open();

    const instances = new Map<string, Promise<Observed | Refused>>();
    /** Observe an instance once and compare every module it loaded. */
    const observeInstance = async (
      rootUrl: string,
    ): Promise<Observed | Refused> => {
      const digest = observedManifestDigest(graph, entryRoot, rootUrl);
      const known = roots.get(rootUrl);
      const changed = refused(
        `The manifest of the package at ${quote(rootUrl)} changed ` +
          "during the build.",
      );
      if (digest == null) return changed;
      let observed: Observed;
      if (known?.kind === "observed") {
        if (known.request.manifestDigest !== digest) return changed;
        observed = known;
      } else {
        const request = {
          packageRootUrl: rootUrl,
          projectRootUrl,
          manifestDigest: digest,
        };
        const instance = await snapshotPackageFfi(request);
        if (instance.kind === "refused") return refused(instance.message);
        observed = { kind: "observed", request, instance };
      }
      for (const node of graph.modules) {
        // A reserved module has no bytes. Its declaration is compared
        // as a file of the snapshot, which is where its text came from.
        if (declared.has(node.canonicalId)) continue;
        if (node.observation?.package?.rootUrl !== rootUrl) continue;
        const read = node.observation.sourceDigest;
        const covered = packageFfiFileDigest(
          observed.instance,
          node.canonicalId,
        );
        if (read == null || read !== covered) {
          return refused(
            `The module ${quote(node.canonicalId)} was not read from ` +
              "the bytes that the identity of its package covers.",
          );
        }
      }
      return observed;
    };

    const places = new Map<string, Promise<Place>>();
    const locate = async (id: string): Promise<Place> => {
      const owner = packageRoot(nodes.get(id)?.observation);
      if (owner === null) {
        return refused(
          `The module ${quote(id)} belongs to a package whose ` +
            "directory is unknown.",
        );
      }
      if (owner != null) {
        // The entry is selected before any request. Unless it was
        // observed as a module of this package then, the order of
        // discovery decides whether the package was known when its
        // modules were parsed.
        if (
          id === graph.entryId &&
          packageRoot(entryRoot?.observation) !== owner
        ) {
          return refused(
            `The entry ${quote(id)} was not selected as a module of ` +
              `the package at ${quote(owner)}.`,
          );
        }
        let found = instances.get(owner);
        if (found == null) {
          found = observeInstance(owner);
          instances.set(owner, found);
        }
        const observed = await found;
        return observed.kind === "refused"
          ? observed
          : { kind: "instance", observed };
      }
      // A real path does not show that a request came through a link,
      // so the path that selected the module is checked as well.
      const selections = [
        ...(id === graph.entryId ? [entryRoot?.observation] : []),
        ...requests
          .filter((request) => request.targetId === id)
          .map((request) => request.observation),
      ];
      const urls = [id, ...selections.map((seen) => seen?.selectedUrl)];
      for (const url of urls) {
        // eslint-disable-next-line no-await-in-loop -- Stops at the first.
        if (url != null && !(await isRootProjectModule(ffi.root, url))) {
          return refused(
            `The module ${quote(id)} is neither a module of the root ` +
              "project nor a module of an installed package.",
          );
        }
      }
      return { kind: "root" };
    };
    const place = (id: string): Promise<Place> => {
      let found = places.get(id);
      if (found == null) {
        found = locate(id);
        places.set(id, found);
      }
      return found;
    };

    /** Every binding of a declaration, as this build observed it. */
    const observe = (
      id: string,
    ): readonly (FfiBindingObservation | FfiApprovalRefusal | Refused)[] => {
      const { owner, entry, module } = declared.get(id)!;
      return module!.declaration.bindings.map((binding) =>
        sdk == null
          ? refused("The build has no SDK for the binding.")
          : observeFfiBinding({
              instance: owner.instance,
              declaration: entry.path,
              binding,
              target: ffi.target,
              provider: { kind: "sdk", sdk },
            }),
      );
    };
    const observations = new Map(present.map((id) => [id, observe(id)]));

    /** Decide one importer and one declaration. A string refuses. */
    const decide = async (
      importerId: string,
      bindingId: string,
    ): Promise<string | undefined> => {
      if (judge.refusal != null) return judge.refusal;
      if (contested.has(bindingId)) return contestedBinding;
      const where = await place(importerId);
      if (where.kind === "refused") return where.message;
      const owner = declared.get(bindingId)!.owner.instance;
      const wrapper =
        where.kind === "instance" &&
        where.observed.instance.rootUrl !== owner.rootUrl
          ? where.observed.instance.identity
          : undefined;
      const direct = edges.some(
        (edge) =>
          edge.bindingId === bindingId &&
          edge.request.targetId === bindingId &&
          edge.request.referrer.id === importerId,
      );
      // A raw binding never leaves the instance that declares it.
      if (direct && (where.kind !== "instance" || wrapper != null)) {
        return (
          "Only a module of the package that declares a binding can " +
          "import it."
        );
      }
      for (const seen of observations.get(bindingId)!) {
        if (seen.kind === "refused") return seen.message;
        const refusal = judge.settle(seen, wrapper);
        if (refusal != null) return refusal;
      }
      return undefined;
    };

    const decisions: FfiApprovalDecision[] = [];
    const decided = new Set<string>();
    for (const { request, bindingId } of edges) {
      const importerId = request.referrer.id;
      const entered = packageRoot(nodes.get(request.targetId)?.observation);
      if (request.targetId !== bindingId && !enters(request)) {
        throw new RegistrationError(
          at(
            request,
            importerId,
            `The import of ${quote(request.specifier.value)} reaches the ` +
              `package binding ${quote(bindingId)} through the package ` +
              `at ${quote(entered ?? "")}, which it does not select by ` +
              "name.",
          ),
        );
      }
      const key = `${importerId}\n${bindingId}`;
      if (decided.has(key)) continue;
      decided.add(key);
      // eslint-disable-next-line no-await-in-loop -- Decisions are ordered.
      const refusal = await decide(importerId, bindingId);
      decisions.push({
        bindingId,
        importerId,
        ...(refusal != null && { refusal }),
      });
    }
    const [first] = checkFfiApprovalGraph(graph, present, decisions);
    if (first != null) throw new RegistrationError(first);
    const [covered] = edges;
    if (covered == null) {
      // A binding that no request reaches is the entry of the build.
      throw new Error("A package binding cannot be built by itself.");
    }
    const used: Observed[] = [];
    for (const found of instances.values()) {
      // eslint-disable-next-line no-await-in-loop -- Already settled.
      const observed = await found;
      if (observed.kind === "observed") used.push(observed);
    }
    return { judge, covered, used };
  }

  const packages: PackageBindings = {
    async observe(observation) {
      const { rootUrl, manifestUrl } = observation?.package ?? {};
      if (rootUrl == null || manifestUrl == null || roots.has(rootUrl)) return;
      const digest = observation?.manifests?.find(
        (manifest) => manifest.canonicalUrl === manifestUrl,
      )?.digest;
      if (digest == null) return;
      // Discovery awaits each request, so no second call overlaps this.
      roots.set(rootUrl, undefined);
      roots.set(rootUrl, await register(rootUrl, manifestUrl, digest));
    },

    erased(importerId, bindingId, specifier) {
      if (declared.has(bindingId)) {
        dropped.push({ importerId, bindingId, specifier });
      }
    },

    problem(id, referrer) {
      const found = declared.get(id);
      const reason = contested.has(id) ? contestedBinding : found?.reason;
      if (reason == null) return found?.diagnostic;
      const message =
        `The package binding ${quote(id)} cannot be built. ` + reason;
      if (referrer == null) {
        const start = { column: 1, line: 1 };
        return at({ range: { end: start, start } }, id, message);
      }
      return at(referrer.specifier, referrer.importerId, message);
    },

    unobserved(importerId, specifier) {
      const id = resolveFileModule(importerId, specifier).canonicalId;
      if (id?.endsWith(".ffi.js") !== true) return undefined;
      for (const [rootUrl, observed] of roots) {
        if (observed?.kind === "refused" && importerId.startsWith(rootUrl)) {
          return at(
            specifier,
            importerId,
            `The package at ${quote(rootUrl)} could not be observed, so ` +
              `no binding of it can be built. ${observed.message}`,
          );
        }
      }
      return undefined;
    },

    async approve(graph, entryRoot, sdk) {
      const examined = await examine(graph, entryRoot, sdk, async () => {
        // The one read that every decision of this build uses.
        const approval = readApproval(await readApprovalFile(ffi.root));
        const grants: FfiApprovalGrant[] = [];
        return {
          approval,
          grants,
          ...(approval.kind === "refused" && { refusal: approval.message }),
          settle(
            seen: FfiBindingObservation,
            wrapper: PackageFfiIdentity | undefined,
          ) {
            if (approval.kind === "refused") return approval.message;
            const result =
              wrapper == null
                ? checkFfiApproval(approval, seen)
                : checkFfiWrapperApproval(approval, wrapper, seen);
            if (result.kind === "refused") return result.message;
            grants.push(result);
            return undefined;
          },
        };
      });
      if (examined == null) return undefined;
      const {
        covered,
        judge: { approval, grants },
        used,
      } = examined;
      if (approval.kind === "refused") throw new Error(approval.message);
      // A later finding is not about one request. It is reported at the
      // first request that the approval covered.
      const witness = covered.request;
      const fail = (message: string): never => {
        throw new RegistrationError(at(witness, witness.referrer.id, message));
      };
      return {
        emission: at(
          witness,
          witness.referrer.id,
          `The import of ${quote(witness.specifier.value)} reaches the ` +
            `package binding ${quote(covered.bindingId)}, which is built ` +
            "only by the build and run commands.",
        ),
        unused: unusedFfiApprovals(approval, ffi.target.name, grants).map(
          (entry) =>
            `${join(ffi.root, ffiApprovalFileName)}: note: This build did ` +
            `not use the approval of ${quote(entry.binding)} in ` +
            `${quote(entry.declaration)} of the package at ` +
            `${quote(entry.instancePath)} for target '${entry.target}'.`,
        ),
        async recheck() {
          const again = await readApprovalFile(ffi.root);
          if (
            again.kind !== "bytes" ||
            ffiApprovalDigest(again.bytes) !== approval.digest
          ) {
            fail("The approval file changed during the build.");
          }
          for (const { request, instance } of used) {
            // eslint-disable-next-line no-await-in-loop -- One at a time.
            const now = await snapshotPackageFfi(request);
            if (
              now.kind !== "instance" ||
              packageFfiIdentityDifference(instance.identity, now.identity)
                .length > 0
            ) {
              fail(
                "The package at " +
                  `${quote(instance.identity.instancePath)} changed ` +
                  "during the build.",
              );
            }
          }
        },
        linked(providers) {
          for (const { binding } of grants) {
            const fields = linkedFfiApprovalDifference(
              binding,
              providers.find((p) => p.symbol === binding.symbol),
            );
            if (fields.length > 0) {
              fail(
                `The linked provider of ${quote(binding.symbol)} differs ` +
                  `from the approved one in ${fields.join(", ")}.`,
              );
            }
          }
        },
      };
    },

    async review(graph, entryRoot, sdk) {
      const examined = await examine(graph, entryRoot, sdk, async () => {
        const wrappers = new Map<string, PackageFfiIdentity>();
        const through = new Map<FfiBindingObservation, Set<string>>();
        return {
          wrappers,
          through,
          settle(
            seen: FfiBindingObservation,
            wrapper: PackageFfiIdentity | undefined,
          ) {
            const paths = through.get(seen) ?? new Set<string>();
            through.set(seen, paths);
            if (wrapper != null) {
              paths.add(wrapper.instancePath);
              wrappers.set(wrapper.instancePath, wrapper);
            }
            return undefined;
          },
        };
      });
      const { through, wrappers } = examined?.judge ?? {};
      const listing = formatFfiReview(
        Array.from(through ?? [], ([observed, paths]) => ({
          observed,
          wrappers: [...paths],
        })),
        [...(wrappers?.values() ?? [])],
      );
      if (listing.kind === "review") return listing.text;
      const message =
        "No approval file can hold the packages. " + listing.message;
      if (examined == null) throw new Error(message);
      const { request } = examined.covered;
      throw new RegistrationError(at(request, request.referrer.id, message));
    },
  };

  return {
    ...ffi,
    packages,
    bindingId(importerId, specifier) {
      const id = ffi.bindingId(importerId, specifier);
      if (id != null) return id;
      // A declaration that cannot be built is still the module it reserves.
      const reserved = resolveFileModule(importerId, specifier).canonicalId;
      if (reserved == null) return undefined;
      const virtual = userFileId(reserved);
      return declared.has(virtual) ? virtual : undefined;
    },
  };
}
