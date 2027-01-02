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

import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { emitFfiAdapter } from "@oseo/backend-c";
import {
  admitsFfiBinding,
  createFfiModuleLoader,
  ffiAdapterName,
  resolveFfiHeader,
  type CompilerHost,
  type Diagnostic,
  type FfiBinding,
  type FfiDeclaration,
  type ModuleFileObservation,
  type ModuleGraph,
  type ModuleLoadReferrer,
  type ModuleLoader,
  type ModuleRequestRecord,
  type ModuleRootObservation,
  type ModuleSourceFrontend,
  type NativeBuildConfiguration,
  type NativeBuildInput,
  type NativeBuildPlan,
  type NativeSdk,
  type NativeSdkFile,
  type NativeToolchain,
  type PrivateFfiAdapter,
  type RegisteredFfiModule,
  type RuntimeInput,
  type SyntaxModuleSpecifier,
  type TargetDescription,
} from "@oseo/compiler";
import {
  canonicalizeFileModuleUrl,
  fileModuleUrl,
  hashModuleSource,
  resolveFileModule,
} from "@oseo/host";
import { inspectUserFfiSource, parseFfiDeclaration } from "@oseo/parser-babel";
import {
  refusePendingCombinations,
  requireNativeCombinations,
} from "./native-combinations.ts";
import {
  captureProviderSdk,
  type PreparedProviderSdk,
} from "./native-inputs.ts";
import {
  readNativeArchive,
  readNativeImage,
  systemLibrary,
  systemProvider,
  type NativeSymbolProvider,
  type RuntimeReferences,
} from "./native-symbols.ts";

type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject {
  readonly [key: string]: Json;
}

function isObject(value: Json | undefined): value is JsonObject {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isString<T>(value: T): value is T & string {
  return typeof value === "string";
}

function fields(value: Json | undefined, keys: readonly string[]): JsonObject {
  if (!isObject(value) || Object.keys(value).some((k) => !keys.includes(k))) {
    throw new Error("Invalid root FFI registration fields.");
  }
  return value;
}

function name(value: Json | undefined): string {
  if (!isString(value) || !value.trim())
    throw new Error("Expected a nonempty FFI registration string.");
  return value;
}

function list<T>(value: Json | undefined, item: (v: Json) => T): readonly T[] {
  if (!Array.isArray(value)) throw new Error("Expected a registration list.");
  return value.map(item);
}

function file(value: Json | undefined): NativeSdkFile {
  const entry = fields(value, ["name", "sha256"]);
  return { name: name(entry.name), sha256: name(entry.sha256) };
}

function local(root: string, path: string): string {
  if (
    isAbsolute(path) ||
    path
      .split(/[\\/]/u)
      .some((part) => part === ".." || part.toLowerCase() === "node_modules")
  ) {
    throw new Error(`Outside the root project: ${path}`);
  }
  return resolve(root, path);
}

async function absent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return true;
    throw error;
  }
}

/** Neither a lexical alias nor a dependency gets an importer's authority. */
async function rootFile(root: string, path: string): Promise<string> {
  const full = local(root, path);
  const stat = await lstat(full);
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(full)) !== full)
    throw new Error(`Expected a regular unaliased root file: ${path}`);
  for (let dir = dirname(full); dir !== root; dir = dirname(dir)) {
    // eslint-disable-next-line no-await-in-loop -- Stop at a package boundary.
    if (!(await absent(join(dir, "package.json"))))
      throw new Error(`Nested package outside the root project: ${path}`);
  }
  const url = fileModuleUrl(full);
  if (url == null) throw new Error(`No file URL names the path: ${path}`);
  return url;
}

function sdkInput(
  root: string,
  raw: Json,
  target: TargetDescription,
): NativeSdk {
  const sdk = fields(raw, [
    "directory",
    "id",
    "target",
    "headers",
    "archives",
    "deploymentDependencies",
  ]);
  if (sdk.target !== target.name)
    throw new Error("The SDK target differs from the build target.");
  return {
    directory: local(root, name(sdk.directory)),
    id: name(sdk.id),
    target: target.name,
    headers: list(sdk.headers, file),
    archives: list(sdk.archives, file),
    deploymentDependencies: list(sdk.deploymentDependencies, name),
  };
}

/** Admit only synchronous public descriptors, including scalar output slots. */
function admitted(binding: FfiBinding): boolean {
  const { result } = binding;
  return (
    binding.call == null &&
    (isString(result) || result.kind === "integer") &&
    binding.parameters.every((p) => {
      if (p.kind === "output")
        return isString(p.scalar) || p.scalar.kind === "integer";
      return [
        "int",
        "double",
        "size_t",
        "integer",
        "range",
        "bytes",
        "utf16",
      ].includes(p.kind);
    })
  );
}

export interface UserModule extends RegisteredFfiModule {
  /** Only inventory symbols have a target system library. */
  readonly library?: string;
  readonly registration: PrivateFfiAdapter;
  /**
   * The root URL of the installed instance that declares the binding. A
   * binding of the root project has none.
   */
  readonly instance?: string;
}

async function declaration(
  root: string,
  path: string,
  moduleIndex: number,
  trustedImporters: ReadonlySet<string>,
  runtime: RuntimeInput,
  target: TargetDescription,
  sdk?: NativeSdk,
): Promise<UserModule> {
  const sourceId = await rootFile(root, path);
  const source = await readFile(new URL(sourceId), "utf8");
  const record = parseDeclaration(source, sourceId);
  const canonicalId = sourceId.slice(0, -5) + ".js";
  if (!(await absent(fileURLToPath(canonicalId))))
    throw new Error(`A real module occupies ${canonicalId}.`);
  return declare(
    { path, record, source, sourceId },
    moduleIndex,
    trustedImporters,
    runtime,
    target,
    sdk,
  );
}

/** Parse a declaration from text that the caller read at `sourceId`. */
export function parseDeclaration(
  source: string,
  sourceId: string,
): FfiDeclaration {
  const parsed = parseFfiDeclaration({ source, sourceId });
  if (!parsed.declaration) throw new RegistrationError(parsed.diagnostics[0]!);
  return parsed.declaration;
}

/** A parsed declaration and the text that it was parsed from. */
export interface DeclarationSource {
  /** The path as its registration or its package manifest writes it. */
  readonly path: string;
  readonly record: FfiDeclaration;
  readonly source: string;
  /** The file URL of the declaration, ending in *.ffi.d.ts*. */
  readonly sourceId: string;
}

/**
 * Register one parsed declaration. This reads no file, so a declaration
 * of a package is the bytes of its snapshot and nothing else.
 */
export function declare(
  { path, record, source, sourceId }: DeclarationSource,
  moduleIndex: number,
  trustedImporters: ReadonlySet<string>,
  runtime: RuntimeInput,
  target: TargetDescription,
  sdk?: NativeSdk,
): UserModule {
  const url = new URL(sourceId);
  const canonicalId = sourceId.slice(0, -5) + ".js";
  const invalid = record.bindings.find((b) => !admitted(b));
  if (invalid)
    throw new RegistrationError({
      ...invalid,
      code: "OSEO3002",
      message: "This FFI descriptor requires a trusted runtime entry.",
    });
  const registration: PrivateFfiAdapter = {
    kind: "ffi-adapter",
    url,
    name: `user_ffi_${moduleIndex}.c`,
    moduleIndex,
    trustedEntries: [...trustedImporters],
    logicalHeader: record.header,
    header: record.header,
  };
  const module: UserModule = {
    adapterScope: "user",
    declaration: record,
    canonicalId,
    sourceHash: hashModuleSource(source),
    trustedImporters,
    abiVersion: runtime.abiVersion,
    moduleIndex,
    registration,
  };
  const header = resolveFfiHeader(target.name, registration, runtime.assets);
  if (
    header?.provider.kind === "system" &&
    record.bindings.every((b) => admitsFfiBinding(header, b))
  )
    return {
      ...module,
      library: systemLibrary(target.name, header.provider.library),
    };
  if (!sdk?.headers.some((h) => h.name === record.header))
    throw new Error(`Unapproved FFI header or prototype in ${path}.`);
  return module;
}

/** Preserve declaration and import locations across asynchronous preflight. */
export class RegistrationError extends Error {
  readonly diagnostic: Diagnostic;
  constructor(diagnostic: Diagnostic) {
    super(diagnostic.message);
    this.diagnostic = diagnostic;
  }
}

/** One invocation's closed registration, never part of the runtime archive. */
export interface UserFfi {
  readonly root: string;
  /** Bindings of installed packages join while the graph is discovered. */
  readonly modules: Map<string, UserModule>;
  /** Present only where a composition admits package bindings. */
  readonly packages?: PackageBindings;
  /**
   * The registered binding that a request names, if any. A binding has no
   * file, so this compares URLs and never follows a symbolic link. The
   * frontend cannot await a resolver, so it is synchronous.
   */
  bindingId(
    importerId: string,
    specifier: SyntaxModuleSpecifier,
  ): string | undefined;
  readonly sites: Map<string, ReadonlyMap<string, string>>;
  readonly inputs: readonly string[];
  readonly sdk?: NativeSdk;
  readonly target: TargetDescription;
}

/**
 * The bindings that installed packages declare, for one invocation of a
 * composition that admits them. See *user-ffi-packages.ts*.
 */
export interface PackageBindings {
  /**
   * Take in what a resolution observed, before the selected module is
   * parsed, and register the declarations of its package.
   */
  observe(observation: ModuleFileObservation | undefined): Promise<void>;
  /**
   * Record that the frontend dropped an import of a reserved module that
   * names only types. It made no request, so the approval decides on the
   * finished graph whether that importer could drop it. Only a module of
   * the declaring instance can, whatever was known when it was parsed.
   */
  erased(
    importerId: string,
    bindingId: string,
    specifier: SyntaxModuleSpecifier,
  ): void;
  /** Why a request for a declared binding cannot be built, if it cannot. */
  problem(id: string, referrer?: ModuleLoadReferrer): Diagnostic | undefined;
  /** Why a request that found no module names an unobservable package. */
  unobserved(
    importerId: string,
    specifier: SyntaxModuleSpecifier,
  ): Diagnostic | undefined;
  /**
   * Apply the approval file to every request that reaches a package
   * binding. A refusal is a {@link RegistrationError} at the request. A
   * graph that holds no package binding needs no approval and has none.
   */
  approve(
    graph: ModuleGraph,
    entryRoot: ModuleRootObservation | undefined,
    sdk: PreparedProviderSdk | undefined,
  ): Promise<PackageApproval | undefined>;
  /**
   * List what {@link approve} would compare with the approval file for the
   * same graph. The file is neither read nor written, and the text is not
   * an approval. A graph that no approval could admit is refused alike.
   */
  review(
    graph: ModuleGraph,
    entryRoot: ModuleRootObservation | undefined,
    sdk: PreparedProviderSdk | undefined,
  ): Promise<string>;
}

/** What the build still owes an approval after the graph passed. */
export interface PackageApproval {
  /**
   * Why no emission mode builds the graph, at the first approved request.
   * An emission is never linked, so {@link linked} could not run for it.
   */
  readonly emission: Diagnostic;
  /** One line for each approved binding that this build did not use. */
  readonly unused: readonly string[];
  /**
   * Read the approval file and observe each instance again. Call it
   * before the first C tool. A change is a {@link RegistrationError}.
   */
  recheck(): Promise<void>;
  /**
   * Compare the providers that the linker chose with the approved ones.
   * Call it after the link and before publication or execution.
   */
  linked(providers: readonly NativeSymbolProvider[]): void;
}

function pathKey(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** The explicit manifest's directory is the project boundary. */
export async function registerUserFfi(
  manifest: string,
  runtime: RuntimeInput,
  target: TargetDescription,
  toolchain: NativeToolchain,
  configuration: NativeBuildConfiguration,
  destination?: string,
  /** Whether the project may leave both of its own lists empty. */
  packages = false,
): Promise<UserFfi> {
  const path = resolve(manifest);
  if ((await realpath(manifest)) !== path)
    throw new Error("Expected a canonical FFI manifest path.");
  const root = dirname(path);
  const input = await rootFile(root, relative(root, path));
  const config = fields(JSON.parse(await readFile(path, "utf8")), [
    "declarations",
    "importers",
    "sdk",
  ]);
  const sdk =
    config.sdk === undefined ? undefined : sdkInput(root, config.sdk, target);
  const importers = new RootImporters(
    await Promise.all(
      list(config.importers, name).map((p) => rootFile(root, p)),
    ),
  );
  const entries = await Promise.all(
    list(config.declarations, name).map((p, i) =>
      declaration(root, p, i, importers, runtime, target, sdk),
    ),
  );
  // A project that only uses bindings of packages registers none itself.
  if (
    (!entries.length || !importers.size) &&
    !(packages && !entries.length && !importers.size)
  )
    throw new Error("Expected root FFI declarations and importers.");
  createFfiModuleLoader(new Map(), entries);
  const rows = requireNativeCombinations(
    {
      generatedInputs: [
        ...(runtime.generatedInputs ?? []),
        ...entries.filter((e) => e.library != null).map((e) => e.registration),
      ],
      ...(sdk && { providerSdk: sdk }),
    },
    target,
    toolchain,
    configuration,
  );
  refusePendingCombinations(rows, configuration);
  // A virtual module has no inode for the publisher to protect. Resolve
  // the parent and account for case-insensitive project volumes.
  if (destination != null) {
    const parent = await realpath(dirname(destination));
    if (sdk && pathKey(parent) === pathKey(sdk.directory))
      throw new Error("The output would change the closed SDK directory.");
    const output = join(parent, basename(destination));
    if (
      entries.some(
        (m) => pathKey(fileURLToPath(m.canonicalId)) === pathKey(output),
      )
    )
      throw new Error("The output would occupy a virtual FFI module.");
  }
  const modules = new Map(entries.map((m) => [m.canonicalId, m]));
  return {
    root,
    modules,
    bindingId(importerId, specifier) {
      const id = resolveFileModule(importerId, specifier).canonicalId;
      if (id == null) return undefined;
      const binding = userFileId(id);
      return modules.has(binding) ? binding : undefined;
    },
    sites: new Map(),
    target,
    ...(sdk && { sdk }),
    inputs: [
      input,
      ...entries.map((e) => e.registration.url.href),
      ...entries.map((e) => e.canonicalId),
      ...(sdk
        ? [...sdk.headers, ...sdk.archives].map((f) =>
            join(sdk.directory, f.name),
          )
        : []),
    ],
  };
}

/**
 * URL resolution can leave brackets and pipes literal where the file
 * API escapes them. Use the registration spelling on both compiler hosts
 * without dropping a query or fragment from the module identity.
 */
export function userFileId(id: string): string {
  if (!id.startsWith("file:")) return id;
  const url = new URL(id);
  url.pathname = url.pathname
    .replaceAll("[", "%5B")
    .replaceAll("]", "%5D")
    .replaceAll("|", "%7C");
  return canonicalizeFileModuleUrl(url);
}

/** Compare file identities without merging ordinary module instances. */
class RootImporters extends Set<string> {
  override has(id: string): boolean {
    return super.has(userFileId(id));
  }
}

/** Only registered virtual targets can lose their side-effect edge. */
export function userFfiFrontend(
  ffi: UserFfi,
  frontend: ModuleSourceFrontend,
): ModuleSourceFrontend {
  return {
    parseModule(input) {
      const result = frontend.parseModule(input);
      const module = result.module;
      if (!module) return result;
      const id = input.sourceId;
      const trusted = [...ffi.modules.values()].some((m) =>
        m.trustedImporters.has(id),
      );
      if (!trusted && module.imports.every((i) => i.localName != null))
        return result;
      const { calls, typeOnly } = inspectUserFfiSource(input);
      if (trusted) ffi.sites.set(id, calls);
      if (!typeOnly.size) return result;
      const imports = module.imports.filter(({ specifier }) => {
        if (!typeOnly.has(specifier.byteRange.start)) return true;
        const bound = ffi.bindingId(id, specifier);
        if (bound == null) return true;
        ffi.packages?.erased(id, bound, specifier);
        return false;
      });
      return { ...result, module: { ...module, imports } };
    },
  };
}

/** Graph discovery checks the importer on every request for a binding. */
export function userFfiLoader(
  ffi: UserFfi,
  loader: ModuleLoader,
): ModuleLoader {
  return {
    async load(id, referrer) {
      const problem = ffi.packages?.problem(id, referrer);
      if (problem) return { diagnostics: [problem] };
      const module = ffi.modules.get(id);
      if (module) return { diagnostics: [], internalFfi: module };
      return await loader.load(id, referrer);
    },
  };
}

function refuse(edge: ModuleRequestRecord, message: string): never {
  throw new RegistrationError({
    ...edge,
    sourceId: edge.referrer.id,
    code: "OSEO3002",
    message,
  });
}

/** Whether an ID names a regular, unaliased file of the root project. */
export async function isRootProjectModule(
  root: string,
  id: string,
): Promise<boolean> {
  try {
    const path = relative(root, fileURLToPath(id));
    return (await rootFile(root, path)) === userFileId(id);
  } catch {
    return false;
  }
}

/**
 * Follow incoming paths through cycles and already loaded wrappers. A real
 * path does not show that a request came through a symbolic link, such as one
 * under node_modules, so the path that selected each module is checked too.
 */
async function checkUserGraph(
  ffi: UserFfi,
  graph: ModuleGraph,
  entryRoot: ModuleRootObservation | undefined,
): Promise<readonly UserModule[]> {
  const incoming = new Map<string, string[]>();
  const requests = graph.requests ?? [];
  for (const edge of requests) {
    const ids = incoming.get(edge.targetId) ?? [];
    ids.push(edge.referrer.id);
    incoming.set(edge.targetId, ids);
  }
  // A binding of a package is reached under its approval, not this rule.
  const reaches = new Set(
    [...ffi.modules.values()]
      .filter((module) => module.instance == null)
      .map((module) => module.canonicalId),
  );
  for (const id of reaches)
    for (const caller of incoming.get(id) ?? []) reaches.add(caller);
  const isRootModule = (id: string) => isRootProjectModule(ffi.root, id);
  // An installed link can end inside the project, even at a registered
  // wrapper in a manifestless workspace. Check final graph ownership too.
  const installed = new Set(
    graph.modules
      .filter((node) => node.observation?.package?.rootUrl != null)
      .map((node) => node.canonicalId),
  );
  const rootOnly = "Only root project modules can reach an FFI binding.";
  const reaching = requests.filter((edge) => reaches.has(edge.targetId));
  for (const edge of reaching) {
    if (installed.has(edge.referrer.id)) refuse(edge, rootOnly);
    if (edge.edgeKind === "discovery")
      refuse(edge, "Dynamic paths to FFI bindings are closed.");
    // eslint-disable-next-line no-await-in-loop -- Diagnose the first edge.
    if (!(await isRootModule(edge.referrer.id))) refuse(edge, rootOnly);
  }
  // The modules are all in the root. Check how each one was reached.
  const entryUrl = entryRoot?.observation?.selectedUrl;
  for (const edge of reaching) {
    const urls = [edge.observation?.selectedUrl];
    if (edge.referrer.id === graph.entryId) urls.unshift(entryUrl);
    for (const url of urls) {
      // eslint-disable-next-line no-await-in-loop -- Diagnose the first edge.
      if (url != null && !(await isRootModule(url))) refuse(edge, rootOnly);
    }
  }
  for (const node of graph.modules) {
    if (node.moduleKind === "builtin") continue;
    const aliases = new Set<string>();
    const raw = (value: string) =>
      node.resolutions.some(
        (r) => r.specifier.value === value && ffi.modules.has(r.canonicalId),
      );
    for (const entry of node.syntax.imports) {
      if (!raw(entry.specifier.value)) continue;
      if (entry.namespace || entry.localName == null)
        throw new RegistrationError({
          ...entry,
          byteRange: entry.byteRange ?? { start: 0, end: 0 },
          sourceId: node.canonicalId,
          code: "OSEO3002",
          message: "Expected a named FFI import.",
        });
      aliases.add(entry.localName);
    }
    for (const entry of node.syntax.exports) {
      if (
        entry.kind === "local"
          ? aliases.has(entry.localName)
          : "specifier" in entry && raw(entry.specifier.value)
      )
        throw new RegistrationError({
          ...entry,
          byteRange: entry.byteRange ?? { start: 0, end: 0 },
          sourceId: node.canonicalId,
          code: "OSEO3002",
          message: "A raw FFI binding cannot be re-exported.",
        });
    }
  }
  return [...ffi.modules.values()].filter((m) =>
    graph.modules.some((node) => node.canonicalId === m.canonicalId),
  );
}

/** Only value imports contribute native units and SDK inputs. */
export interface UserBuild {
  readonly units: readonly UserModule[];
  readonly runtime: RuntimeInput;
  /** Present when the graph holds an approved binding of a package. */
  readonly approval?: PackageApproval;
}

/** Check the finished graph and capture the SDK that its bindings need. */
async function prepareUserGraph(
  host: CompilerHost,
  ffi: UserFfi,
  graph: ModuleGraph,
  runtime: RuntimeInput,
  entryRoot: ModuleRootObservation | undefined,
) {
  const units = await checkUserGraph(ffi, graph, entryRoot);
  const archived = units.filter((m) => m.library == null);
  const registered = ffi.sdk && { ...runtime, providerSdk: ffi.sdk };
  const sdk =
    archived.length && registered
      ? await captureProviderSdk(host, registered, ffi.target)
      : undefined;
  return { archived, registered, sdk, units };
}

/** Require the one definition of each bound symbol that a link can use. */
function checkDefinitions(
  archived: readonly UserModule[],
  sdk: Awaited<ReturnType<typeof prepareUserGraph>>["sdk"],
): void {
  for (const module of archived) {
    for (const binding of module.declaration.bindings) {
      const found = sdk?.symbols.get(binding.symbol);
      if (
        found?.length !== 1 ||
        found[0]?.binding !== "strong" ||
        found[0].version != null
      )
        throw new RegistrationError({
          ...binding,
          code: "OSEO3002",
          message: `Expected one strong SDK definition of ${binding.symbol}.`,
        });
    }
  }
}

/** List the package bindings of a graph for review, and build nothing. */
export async function reviewPackages(
  host: CompilerHost,
  ffi: UserFfi,
  graph: ModuleGraph,
  runtime: RuntimeInput,
  entryRoot?: ModuleRootObservation,
): Promise<string> {
  if (ffi.packages == null) throw new Error("Package FFI is not admitted.");
  const { archived, sdk } = await prepareUserGraph(
    host,
    ffi,
    graph,
    runtime,
    entryRoot,
  );
  const listing = await ffi.packages.review(graph, entryRoot, sdk);
  // No approval helps a binding that the build refuses afterwards.
  checkDefinitions(archived, sdk);
  return listing;
}

/** Check providers before the compiler identity probe. */
export async function userBuild(
  host: CompilerHost,
  ffi: UserFfi,
  graph: ModuleGraph,
  runtime: RuntimeInput,
  entryRoot?: ModuleRootObservation,
): Promise<UserBuild> {
  const { archived, registered, sdk, units } = await prepareUserGraph(
    host,
    ffi,
    graph,
    runtime,
    entryRoot,
  );
  // The approval is settled before anything else is said of a package.
  const approval = await ffi.packages?.approve(graph, entryRoot, sdk);
  if (!archived.length || !registered) {
    return { units, runtime, ...(approval && { approval }) };
  }
  checkDefinitions(archived, sdk);
  return { units, runtime: registered, ...(approval && { approval }) };
}

/** Never overwrite a project file, including a previous emission. */
export async function writeAdapters(
  directory: string,
  build: UserBuild,
): Promise<readonly string[]> {
  const paths = build.units.map((m) => join(directory, m.registration.name));
  if (!(await Promise.all(paths.map(absent))).every(Boolean))
    throw new Error("An emitted FFI adapter file already exists.");
  return await Promise.all(
    build.units.map(async (m, i) => {
      const { header } = m.declaration;
      const adapter = emitFfiAdapter(
        m,
        new Map([[header, header]]),
        [],
        m.library == null ? "sdk" : "inventory",
      );
      const path = paths[i]!;
      await writeFile(path, adapter.source, { flag: "wx" });
      return path;
    }),
  );
}

/**
 * Build the adapters in their own directory so their objects can be
 * inspected before the link. The runtime's cached archive stays untouched.
 */
export async function adapterPlan(
  build: UserBuild,
  toolchain: NativeToolchain,
  input: NativeBuildInput,
): Promise<NativeBuildPlan> {
  const workingDirectory = join(input.workingDirectory, "user-ffi");
  await mkdir(workingDirectory);
  const runtimeSourcePaths = await writeAdapters(input.runtimeDirectory, build);
  const plan = toolchain.createBuildPlan({
    workingDirectory,
    runtimeSourcePaths,
    runtimeDirectory: input.runtimeDirectory,
    generatedSourcePath: input.generatedSourcePath,
    target: input.target,
    ...(input.environment && { environment: input.environment }),
    ...(input.compilerPath && { compilerPath: input.compilerPath }),
    ...(input.buildConfiguration && {
      buildConfiguration: input.buildConfiguration,
    }),
  });
  if (!plan.runtimeArchivePath)
    throw new Error("Missing user FFI adapter archive.");
  return plan;
}

/** A header may have redirected a call or supplied a definition itself. */
export async function checkAdapters(
  build: UserBuild,
  target: TargetDescription,
  archive: string,
  runtime: RuntimeReferences,
): Promise<RuntimeReferences> {
  const objects = readNativeArchive(
    target,
    await readFile(archive),
    "User FFI adapters",
  );
  const names = new Set(runtime.names);
  for (const [i, module] of build.units.entries()) {
    const object = objects[i];
    if (!object || object.initializers.length || object.linkerDirectives.length)
      throw new Error("Invalid user FFI adapter object.");
    const adapters = new Set(
      module.declaration.bindings.map((_, j) =>
        ffiAdapterName(
          module.abiVersion,
          module.moduleIndex,
          j,
          module.adapterScope,
        ),
      ),
    );
    const references = new Set<string>();
    for (const symbol of object.symbols) {
      if (symbol.binding === "undefined") {
        names.add(symbol.name);
        references.add(symbol.name);
      } else if (!adapters.delete(symbol.name))
        throw new Error(`Unexpected adapter definition of ${symbol.name}.`);
    }
    if (adapters.size) throw new Error("Missing user FFI adapter definition.");
    for (const binding of module.declaration.bindings) {
      if (!references.has(binding.symbol))
        throw new Error(`The adapter does not refer to ${binding.symbol}.`);
    }
  }
  return { ...runtime, names };
}

/** Attribute live user calls even though they are outside the runtime. */
export async function userProviders(
  build: UserBuild,
  target: TargetDescription,
  path: string,
  providers: readonly NativeSymbolProvider[],
): Promise<readonly NativeSymbolProvider[]> {
  const image = readNativeImage(target, await readFile(path));
  const results = new Map(providers.map((p) => [p.symbol, p]));
  for (const module of build.units) {
    for (const [i, { symbol }] of module.declaration.bindings.entries()) {
      const adapter = ffiAdapterName(
        module.abiVersion,
        module.moduleIndex,
        i,
        module.adapterScope,
      );
      if (!image.defined.has(adapter)) continue;
      if (module.library == null) {
        if (results.get(symbol)?.kind === "sdk") continue;
      } else {
        const provider = systemProvider(target, image, symbol, module.library);
        if (provider) {
          results.set(symbol, provider);
          continue;
        }
      }
      throw new Error(`Unverified user FFI provider for ${symbol}.`);
    }
  }
  return [...results.values()].toSorted((a, b) =>
    a.symbol < b.symbol ? -1 : 1,
  );
}
