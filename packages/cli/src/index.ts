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

import {
  adapterPlan,
  checkAdapters,
  registerUserFfi,
  RegistrationError,
  reviewPackages,
  userBuild,
  userFfiFrontend,
  userFfiLoader,
  userProviders,
  writeAdapters,
  type UserBuild,
  type UserFfi,
} from "./user-ffi.ts";
import { withPackageFfi } from "./user-ffi-packages.ts";
import { cBackend } from "@oseo/backend-c";
import type {
  CompilerCacheLock,
  CompilerHost,
  Diagnostic,
  EmittedNativeSource,
  MirProgram,
  ModuleLoader,
  ModuleLoadReferrer,
  ModuleLoadResult,
  ModuleResolutionTrace,
  ModuleResolver,
  ModuleSourceFrontend,
  NativeBackend,
  NativeBuildConfiguration,
  NativeToolchain,
  ProcessEnvironment,
  ProcessObservation,
  ProcessRequest,
  FileFingerprint,
  GeneratedRuntimeInput,
  PrivateIntrinsicRegistration,
  RegExpPatternExtensions,
  RegisteredFfiCapability,
  RuntimeAsset,
  RuntimeInput,
  RuntimeInputProvider,
  ScriptModuleRequests,
  SourceFrontend,
  SyntaxModuleSpecifier,
  SyntaxProgram,
  TargetDescription,
  TargetName,
  UnhandledRejectionPolicy,
} from "@oseo/compiler";
import {
  buildModuleGraph,
  buildScriptRequests,
  canExecuteTarget,
  compileModuleGraph,
  compileSource,
  describeTarget,
  printMir,
  privateIntrinsicRegistrations,
  renderDiagnostic,
  sameFfiCapabilities,
  snapshotFfiCapabilities,
  targetForExecutionHost,
} from "@oseo/compiler";
import {
  canonicalizeFileModuleUrl,
  createDenoHost,
  createExecutablePublisher,
  createNodeHost,
  readsLocalFiles,
  resolveFileModule,
} from "@oseo/host";
import {
  createBabelFrontend,
  createBabelModuleFrontend,
} from "@oseo/parser-babel";
import {
  resolveZigExecutable,
  zigToolchain,
  zigToolchainAt,
} from "@oseo/toolchain-zig";
import {
  binaryPropertySet,
  codePointSetHas,
  ecma262UnicodeStringPropertySet,
  ecma262UnicodePropertySet,
} from "@oseo/unicode";
import { runParser } from "@optique/core/facade";
import type { Mode, Parser } from "@optique/core/parser";
import { createProgramParser } from "@optique/discover";
import commands from "./commands.generated.ts";
import { defineProgram } from "@optique/core/program";
import type { CliInvocation } from "./options.ts";
import { renderModuleDiagnostic } from "./diagnostics.ts";
import {
  entryLoader,
  entryObservation,
  filelessUrl,
  openModuleFiles,
  sourceReadLocation,
  suppliedEntry,
  type EntryFile,
  type EntryIdentity,
  type EntryRefusal,
  type ModuleFiles,
} from "./module-files.ts";
import { cliMetadata } from "./program-metadata.ts";

function isSynchronousParser<T, State>(
  parser: Parser<Mode, T, State>,
): parser is Parser<"sync", T, State> {
  return parser.mode === "sync";
}

function createCliProgram() {
  const parser = createProgramParser(commands);
  if (!isSynchronousParser(parser)) {
    throw new Error("Embedded CLI parsing requires synchronous parsers.");
  }
  return defineProgram({
    metadata: cliMetadata,
    parser,
  });
}

import type { ExecutableDestination, ExecutablePublisher } from "@oseo/host";
import { basename, extname } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  NativeCombinationError,
  nativeCombinations,
  requireNativeCombinations,
  type NativeCombination,
} from "./native-combinations.ts";
import {
  captureProviderSdk,
  checkSdkEnvironment,
  snapshotSdkEnvironment,
  snapshotSdk,
  type PreparedProviderSdk,
} from "./native-inputs.ts";
import {
  checkLinkedSymbols,
  checkRuntimeArchive,
  collectFfiBindings,
  NativeSymbolError,
  type NativeFfiBinding,
  type NativeSymbolProvider,
  type RuntimeReferences,
} from "./native-symbols.ts";
import { cRuntimeProvider, readRuntimeAsset } from "./cli-assets.ts";
import { unicodeMatcherData } from "./regexp-unicode.ts";
import {
  describeGeneratedAssets,
  ffiCapabilityInputNames,
  ffiCapabilityRefusal,
  GeneratedRuntimeInputError,
  generateRuntimeAssets,
  privateFfiAdapterGenerator,
  privateFfiEntryGenerator,
  privateIntrinsicHeaders,
  readPrivateIntrinsicHeader,
  readGeneratedInput,
  sameGeneratedInput,
  snapshotGeneratedInput,
  ffiVirtualId,
  sha256Hex,
} from "./private-runtime.ts";
import type {
  GeneratedRuntimeAsset,
  GeneratedRuntimeProvenance,
} from "./private-runtime.ts";

export type { GeneratedRuntimeProvenance } from "./private-runtime.ts";
export { NativeCombinationError, nativeCombinations, NativeSymbolError };
export type { NativeCombination, NativeFfiBinding, NativeSymbolProvider };

export {
  caseEquivalenceClasses,
  propertyEscapeSet,
  stringPropertyEscapeSet,
  unicodeMatcherData,
} from "./regexp-unicode.ts";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

/** Parsed command values or completed argument, help, and version output. */
export type CliParseResult =
  | { readonly kind: "invoke"; readonly value: CliInvocation }
  | { readonly kind: "result"; readonly value: CliResult };

/** Concrete adapters selected at the outer Oseo composition root. */
export interface DefaultComponents {
  readonly backend: NativeBackend;
  readonly createDenoHost: () => CompilerHost;
  readonly createNodeHost: () => CompilerHost;
  readonly frontend: SourceFrontend;
  readonly moduleFrontend: ModuleSourceFrontend;
  readonly runtime: RuntimeInputProvider;
  readonly toolchain: NativeToolchain;
}

/** Program execution inputs, separate from compiler toolchain requests. */
export interface NativeExecutionOptions {
  readonly args?: readonly string[];
  readonly environment?: ProcessEnvironment;
  readonly input?: string | Uint8Array;
  readonly captureBytes?: boolean;
  readonly inheritStdin?: boolean;
  readonly inheritOutput?: boolean;
}

function validateNativeExecution(execution?: NativeExecutionOptions): void {
  if (execution?.inheritStdin && execution.input != null) {
    throw new TypeError("Process input cannot also inherit stdin.");
  }
  if (execution?.inheritOutput && execution.captureBytes) {
    throw new TypeError("Inherited process output cannot also capture bytes.");
  }
}

/** A host-independent invocation of the Oseo command-line contract. */
export interface CliRequest {
  readonly execution?: NativeExecutionOptions;
  readonly args: readonly string[];
  /**
   * In-memory text of the `--script` file, which is then not read from
   * the host. It is ignored without that option.
   */
  readonly scriptSource?: string;
  readonly source?: string;
  readonly sourceId?: string;
  readonly version: string;
}

/** Captured command-line output and status. */
export interface CliResult {
  readonly stdoutBytes?: Uint8Array;
  readonly stderrBytes?: Uint8Array;
  /**
   * `true` only when native execution started the compiled executable, so
   * the status and both streams are that program's own. It is absent when
   * the invocation stopped before then: argument parsing, a parse or
   * compile diagnostic, an emit-only mode, the toolchain, or a host
   * failure. The flag comes from the process boundary itself, never from
   * the reported text, so a program cannot forge or hide it by printing
   * a diagnostic.
   */
  readonly executed?: true;
  readonly exitStatus: number;
  /**
   * Which library, bundled source, or SDK archive supplied each linked
   * native symbol. Present only after a build whose runtime registers FFI
   * adapters or a provider SDK.
   */
  readonly nativeSymbols?: readonly NativeSymbolProvider[];
  readonly stderr: string;
  readonly stdout: string;
}

/** RegExp extensions supplied at the outer Unicode composition boundary. */
const regexpExtensions: RegExpPatternExtensions = {
  admitted: ["class-set-notation", "modifiers", "unicode-property-escapes"],
  identifierPart: (codePoint) =>
    codePointSetHas(binaryPropertySet("ID_Continue") ?? [], codePoint),
  identifierStart: (codePoint) =>
    codePointSetHas(binaryPropertySet("ID_Start") ?? [], codePoint),
  unicodeProperty: (escape) =>
    ecma262UnicodePropertySet(escape.property, escape.value) != null ||
    (escape.value == null &&
      !escape.negated &&
      ecma262UnicodeStringPropertySet(escape.property) != null),
};

// Both frontends convert the static-specifier `import()` subset of the
// amended ADR 0016; every other ImportCall stays a profile diagnostic.
const babelFrontend = createBabelFrontend({
  regexpExtensions,
  regexpUnicodeData: unicodeMatcherData,
  staticSpecifierImports: true,
});
const babelModuleFrontend = createBabelModuleFrontend({
  regexpExtensions,
  regexpUnicodeData: unicodeMatcherData,
  staticSpecifierImports: true,
});

/** The concrete adapters composed by the default Oseo command line. */
export const defaultComponents: DefaultComponents = {
  backend: cBackend,
  createDenoHost,
  createNodeHost,
  frontend: babelFrontend,
  moduleFrontend: babelModuleFrontend,
  runtime: cRuntimeProvider,
  toolchain: zigToolchain,
};

let sharedNodeHost: CompilerHost | undefined;

function defaultNodeHost(): CompilerHost {
  sharedNodeHost ??= defaultComponents.createNodeHost();
  return sharedNodeHost;
}

function hostDiagnostic(
  sourceId: string,
  diagnosticMessage: string,
): Diagnostic {
  return {
    byteRange: { end: 0, start: 0 },
    code: "OSEO3001",
    message: diagnosticMessage,
    range: {
      end: { column: 1, line: 1 },
      start: { column: 1, line: 1 },
    },
    sourceId,
  };
}

function hostFailureReason(cause: unknown): string {
  return cause instanceof Error ? cause.message : "unknown host failure";
}

function diagnosticResult(diagnostic: Diagnostic): CliResult {
  return {
    exitStatus: 1,
    stderr: `${renderDiagnostic(diagnostic)}\n`,
    stdout: "",
  };
}

/** Print every diagnostic of a module build in order, each with its notes. */
function moduleDiagnosticResult(diagnostics: readonly Diagnostic[]): CliResult {
  return {
    exitStatus: 1,
    stderr: diagnostics.map(renderModuleDiagnostic).join(""),
    stdout: "",
  };
}

function closedFfi(sourceId: string, option = "--ffi"): CliResult {
  return diagnosticResult({
    ...hostDiagnostic(
      sourceId,
      `The ${option} option is experimental, and this composition does not ` +
        "enable it.",
    ),
    code: "OSEO3002",
  });
}

function invocationDiagnostic(
  value: CliInvocation,
  sourceId: string,
): Diagnostic | undefined {
  if (value.extraConditions?.includes("types")) {
    return hostDiagnostic(
      sourceId,
      "The 'types' condition cannot select executable source.",
    );
  }
  if (value.mode !== "execute") {
    const invalid =
      value.zig != null
        ? "--zig"
        : value.target != null && value.mode !== "dump-ffi"
          ? "--target"
          : value.runtimeArchiveReuse === "disabled"
            ? "--no-runtime-archive-reuse"
            : value.output != null
              ? "--output"
              : value.buildConfiguration != null
                ? "--build-config"
                : undefined;
    if (invalid != null) {
      return hostDiagnostic(
        sourceId,
        `The ${invalid} option applies only to native output.`,
      );
    }
    if (value.mode === "dump-ffi" && value.ffi == null) {
      return hostDiagnostic(
        sourceId,
        "The --dump-ffi option requires --ffi FILE.",
      );
    }
  }
  return undefined;
}

/** Parse the shared CLI grammar without reading files or starting processes. */
export function parseCliRequest(request: CliRequest): CliParseResult {
  let exitStatus = 0;
  let stderr = "";
  let stdout = "";
  const stopped = {};
  const stop = (status: number): never => {
    exitStatus = status;
    throw stopped;
  };
  try {
    const invocation = runParser(createCliProgram(), request.args, {
      colors: false,
      help: { onShow: stop, option: true },
      maxWidth: 80,
      onError: stop,
      stderr: (text) => {
        stderr += `${text}\n`;
      },
      stdout: (text) => {
        stdout += `${text}\n`;
      },
      version: {
        onShow: stop,
        option: true,
        value: request.version,
      },
    });
    // SAFETY: All generated command modules declare CliInvocation; discovery
    // erases those command-specific types at its heterogeneous boundary.
    const value = invocation.value as CliInvocation;
    const diagnostic = invocationDiagnostic(
      value,
      request.sourceId ?? value.sourceId,
    );
    return diagnostic == null
      ? { kind: "invoke", value }
      : { kind: "result", value: diagnosticResult(diagnostic) };
  } catch (error) {
    if (error !== stopped) throw error;
    return {
      kind: "result",
      value: { exitStatus, stderr, stdout },
    };
  }
}

/**
 * A Script reports its first diagnostic. One that reaches modules can fail
 * to link them, which reports every finding as a module entry does.
 */
function scriptDiagnosticResult(
  diagnostics: readonly Diagnostic[],
  requests: ScriptModuleRequests | undefined,
): CliResult | undefined {
  const diagnostic = diagnostics[0];
  if (diagnostic == null) return undefined;
  return requests == null
    ? diagnosticResult(diagnostic)
    : moduleDiagnosticResult(diagnostics);
}

function compileCliSource(
  mode: CliInvocation["mode"],
  source: string,
  sourceId: string,
  specialization: CliInvocation["specialization"],
  test262Host: boolean,
  mainAgentCanBlock: boolean,
  unhandledRejectionPolicy: UnhandledRejectionPolicy,
  requests?: ScriptModuleRequests,
): CliResult {
  const compiled = compileSource(
    defaultComponents.frontend,
    {
      source,
      sourceId,
    },
    {
      mainAgentCanBlock,
      specialization,
      test262Host,
      unhandledRejectionPolicy,
    },
    requests,
  );
  const refused = scriptDiagnosticResult(compiled.diagnostics, requests);
  if (refused != null) return refused;
  if (compiled.mir == null) {
    return diagnosticResult(
      hostDiagnostic(sourceId, "The compiler did not produce MIR."),
    );
  }
  // A test262 host MIR dump prints each agent program after the main one.
  const programs = [compiled.mir, ...(compiled.agents ?? [])];
  if (mode === "dump-mir") {
    return {
      exitStatus: 0,
      stderr: "",
      stdout: programs.map((program) => printMir(program)).join("\n"),
    };
  }
  if (mode === "emit-c") {
    // `--emit-c` prints one translation unit that compiles on its own,
    // while each agent program is a unit of its own whose file-scope
    // definitions repeat the main unit's (ADR 0026), so no single unit
    // can hold them; only native execution links them side by side.
    if (programs.length > 1) {
      return diagnosticResult(
        hostDiagnostic(
          sourceId,
          "The test262 host program links agent programs as separate " +
            "translation units, which --emit-c cannot print as one; " +
            "run it natively instead.",
        ),
      );
    }
    return {
      exitStatus: 0,
      stderr: "",
      stdout: defaultComponents.backend.emit(compiled.mir).source,
    };
  }
  return diagnosticResult(
    hostDiagnostic(
      sourceId,
      "Native execution requires the asynchronous CLI host workflow.",
    ),
  );
}

const scriptModuleOnly = "The --script option applies only to a module entry.";

const fileKey = ({
  device,
  inode,
}: Pick<FileFingerprint, "device" | "inode">) =>
  Number.isSafeInteger(device) &&
  device >= 0 &&
  // eslint-disable-next-line anti-slop/no-runtime-typeof -- A bigint is exact.
  (typeof inode === "bigint" || Number.isSafeInteger(inode)) &&
  inode > 0
    ? `${device}:${inode}`
    : undefined;

type FileIdentity = Pick<FileFingerprint, "device" | "inode">;

/** Whether an identity holds a file number, even one that lost digits. */
const isNumbered = ({ device, inode }: FileIdentity) =>
  Number.isSafeInteger(device) &&
  device >= 0 &&
  Number.isInteger(Number(inode)) &&
  inode > 0;

/**
 * Tell whether two identities name one file, or return undefined when they
 * cannot settle it. Deno reports a file number as a double, which loses
 * digits past 2^53, as NTFS numbers can. One number always rounds to one
 * double, so different doubles still prove different files. Equal doubles
 * prove nothing unless both numbers are exact: two files created in a row
 * often share one.
 */
function namesOneFile(
  left: FileIdentity,
  right: FileIdentity,
): boolean | undefined {
  if (!isNumbered(left) || !isNumbered(right)) return undefined;
  if (left.device !== right.device) return false;
  if (Number(left.inode) !== Number(right.inode)) return false;
  const leftKey = fileKey(left);
  const rightKey = fileKey(right);
  if (leftKey == null || rightKey == null) return undefined;
  return leftKey === rightKey;
}

const withoutMarks = (text: string) => text.replace(/^\uFEFF+/u, "");

/** Paths of the private FFI bindings, which hold no file of their own. */
function privateVirtualPaths(runtime: RuntimeInput): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const input of runtime.generatedInputs ?? []) {
    if (input.kind !== "ffi-adapter") continue;
    const id = ffiVirtualId(input);
    try {
      paths.add(fileUrlPath(new URL(id)));
    } catch {
      throw new GeneratedRuntimeInputError(
        input.url.href,
        "A private FFI declaration must be a local file.",
      );
    }
  }
  return paths;
}

/**
 * Add the spelling that a user module's request has when a registered path
 * goes through a directory link. Requests start from an importer's real path,
 * while a registration keeps the path that its provider wrote.
 */
async function withRealPaths(
  host: CompilerHost,
  paths: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const real = await Promise.all(
    Array.from(paths, async (path) => {
      try {
        const url = await filelessUrl(host, path, pathToFileURL(path).href);
        return fileUrlPath(new URL(url));
      } catch {
        // The registered spelling still applies.
        return path;
      }
    }),
  );
  return new Set([...paths, ...real]);
}

/**
 * Resolve requests for modules that have no file before a resolver looks for
 * one: registered bindings, private bindings that the loader then refuses,
 * and an entry whose supplied text belongs to no file. Each is recognized by
 * the URL that the request spells, and its loader still judges the importer.
 */
function resolveVirtualModules(
  host: CompilerHost,
  resolver: ModuleResolver,
  runtime: RuntimeInput,
  entry: EntryIdentity,
  ffi?: UserFfi,
): ModuleResolver {
  const registeredPaths = privateVirtualPaths(runtime);
  const privatePaths = withRealPaths(host, registeredPaths);
  const virtualId = async (
    importerId: string,
    specifier: SyntaxModuleSpecifier,
  ): Promise<string | undefined> => {
    const binding = ffi?.bindingId(importerId, specifier);
    if (binding != null) return binding;
    if (!entry.fileless && registeredPaths.size === 0) return undefined;
    const { canonicalId } = resolveFileModule(importerId, specifier);
    if (canonicalId == null) return undefined;
    if (entry.fileless && canonicalId === entry.canonicalId) return canonicalId;
    try {
      const url = new URL(canonicalId);
      // An entry that stands in for a file is identified as a file is, whatever
      // link, escapes, query, or fragment a request goes through.
      if (
        entry.fileless &&
        (await filelessUrl(host, url.href)) === entry.canonicalId
      ) {
        return entry.canonicalId;
      }
      return url.protocol === "file:" &&
        (await privatePaths).has(fileUrlPath(url))
        ? canonicalId
        : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    ...includePropertiesWhen(() =>
      resolver.activeConditions == null
        ? undefined
        : { activeConditions: resolver.activeConditions },
    ),
    async resolve(importerId, specifier) {
      const canonicalId = await virtualId(importerId, specifier);
      if (canonicalId != null) return { canonicalId, diagnostics: [] };
      const result = await resolver.resolve(importerId, specifier);
      // A package's declarations are known before its module is parsed.
      await ffi?.packages?.observe(result.observation);
      const unobserved =
        result.canonicalId == null &&
        ffi?.packages?.unobserved(importerId, specifier);
      if (unobserved) return { ...result, diagnostics: [unobserved] };
      // A module that imports the entry gets the goal that the CLI chose.
      return result.canonicalId === entry.canonicalId &&
        result.observation != null
        ? { ...result, observation: entryObservation(result.observation) }
        : result;
    },
  };
}

/**
 * Refuse to load a registered private runtime entry as a user module. The
 * entry is runtime source compiled before the archive is assembled; a user
 * import of the same file would give a program a second copy that bypasses
 * the runtime's own call boundary. Module IDs are URL spellings, so a query
 * suffix, a symbolic link, or a hard link can name the same file under a
 * different ID. The guard therefore compares the file each module ID reads,
 * by device and inode when the host reports them and by path otherwise.
 * Virtual string intrinsics reach the ordinary loader's missing-module
 * diagnostic without a filesystem read.
 */
function guardPrivateRuntimeEntries(
  host: CompilerHost,
  loader: ModuleLoader,
  runtime: RuntimeInput,
  primary?: {
    readonly path: string;
    readonly capture: ((source: string) => void) | undefined;
  },
): ModuleLoader {
  const registered = runtime.generatedInputs ?? [];
  if (registered.length === 0) return loader;
  const realVirtualPaths = withRealPaths(host, privateVirtualPaths(runtime));
  // An entry whose URL names no local path, such as a file URL with a
  // remote host, cannot be identified; it stays undefined here, which makes
  // every file import refused, and generation reports the entry itself.
  const privatePaths = registered.map((input) => {
    try {
      return input.url.protocol === "file:"
        ? fileUrlPath(input.url)
        : undefined;
    } catch {
      return undefined;
    }
  });
  const describeFile = host.describeFile?.bind(host);
  const identity = async (path: string): Promise<FileIdentity | undefined> => {
    if (describeFile == null) return undefined;
    try {
      const fingerprint = await describeFile(path);
      return fingerprint != null && isNumbered(fingerprint)
        ? fingerprint
        : undefined;
    } catch {
      return undefined;
    }
  };
  const privateIdentities = Promise.all(
    privatePaths.map((path) =>
      path == null ? Promise.resolve(undefined) : identity(path),
    ),
  );
  return {
    async load(canonicalId, referrer) {
      let path: string | undefined;
      try {
        const url = new URL(canonicalId);
        if (url.protocol === "file:") path = fileUrlPath(url);
      } catch {
        // A non-URL ID, or a file URL with no local path, reads no local
        // file and cannot be a private entry.
      }
      // Built-in modules and other non-file IDs read no file.
      const readPath = primary?.path ?? path;
      if (readPath == null) return await loader.load(canonicalId, referrer);
      const virtualPaths = await realVirtualPaths;
      if (
        virtualPaths.has(readPath) ||
        (path != null && virtualPaths.has(path))
      ) {
        return privateEntryRefusal(
          canonicalId,
          referrer,
          "A private FFI binding cannot be imported by a user module.",
        );
      }
      const entries = await privateIdentities;
      const denied = () =>
        privateEntryRefusal(
          canonicalId,
          referrer,
          "A private runtime entry cannot be imported by a user module.",
        );
      const unidentified = () =>
        privateEntryRefusal(
          canonicalId,
          referrer,
          describeFile == null
            ? "The compiler host cannot identify files, so it cannot keep " +
                "private runtime entries out of user modules."
            : "A file could not be identified, so it cannot be checked " +
                "against the private runtime entries.",
        );
      // True when the file is an entry, and undefined when it may be one.
      const isEntry = (file: FileIdentity): boolean | undefined => {
        let unknown = false;
        for (const entry of entries) {
          const same = entry == null ? undefined : namesOneFile(entry, file);
          if (same === true) return true;
          if (same == null) unknown = true;
        }
        return unknown ? undefined : false;
      };
      // One file has one text, so a file whose text differs from that of
      // every entry is none of them. The number may be older than the text,
      // so it excludes no entry here. Only some readers drop a byte order
      // mark, so leading ones do not count as a difference.
      const hasOwnText = async (text: string): Promise<boolean> => {
        const others = await Promise.all(
          privatePaths.map(async (entryPath) => {
            if (entryPath == null) return false;
            try {
              const entryText = await host.readTextFile(entryPath);
              return withoutMarks(entryText) !== withoutMarks(text);
            } catch {
              return false;
            }
          }),
        );
        return others.every(Boolean);
      };
      if (
        privatePaths.includes(readPath) ||
        (path != null && privatePaths.includes(path))
      ) {
        return denied();
      }
      if (primary?.capture != null) {
        if (!host.readIdentifiedTextFile || entries.includes(undefined)) {
          return privateEntryRefusal(
            canonicalId,
            referrer,
            "The compiler host cannot identify the private inputs.",
          );
        }
        let entry: boolean | undefined;
        const text = await host.readIdentifiedTextFile(readPath, (opened) => {
          entry = isEntry(opened);
          return entry === false || (entry == null && isNumbered(opened));
        });
        if (entry === true) return denied();
        if (text == null) return unidentified();
        if (entry == null && !(await hasOwnText(text))) {
          return unidentified();
        }
        primary.capture(text);
        return await loader.load(canonicalId, referrer);
      }
      const known = await identity(readPath);
      const entry = known == null ? undefined : isEntry(known);
      if (entry === true) return denied();
      // A supplied entry or prelude can name a file that does not exist.
      // Only an explicit missing-file error rules out an unreadable alias.
      if (primary != null && known == null && !entries.includes(undefined)) {
        try {
          await host.readTextFile(readPath);
        } catch (error) {
          if (
            error instanceof Error &&
            (error.name === "NotFound" ||
              ("code" in error && error.code === "ENOENT"))
          ) {
            return await loader.load(canonicalId, referrer);
          }
        }
      }
      // Either side without an identity could be the same file under
      // another name, so the import is refused rather than guessed at.
      if (entry === false) return await loader.load(canonicalId, referrer);
      if (known == null || entries.includes(undefined)) return unidentified();
      // Two rounded numbers that agree leave the text to tell them apart. An
      // import is judged by the text that the loader read, so a file replaced
      // in between cannot slip through. A primary input was read before.
      if (primary != null) {
        let text: string;
        try {
          text = await host.readTextFile(readPath);
        } catch {
          return unidentified();
        }
        return (await hasOwnText(text))
          ? await loader.load(canonicalId, referrer)
          : unidentified();
      }
      const loaded = await loader.load(canonicalId, referrer);
      if (loaded.source == null) {
        return loaded.diagnostics.length > 0 ? loaded : unidentified();
      }
      return (await hasOwnText(loaded.source.source)) ? loaded : unidentified();
    },
  };
}

/**
 * Copy a runtime registration, URLs included, so that a provider which
 * mutates its own objects later cannot change what one invocation guards
 * against and what it links.
 */
function snapshotRuntimeInput(runtime: RuntimeInput): RuntimeInput {
  const generatedInputs = runtime.generatedInputs;
  const intrinsic = runtime.privateIntrinsicModule;
  const capabilities = runtime.ffiCapabilities;
  const sdk = runtime.providerSdk;
  return Object.freeze({
    abiVersion: runtime.abiVersion,
    ...includePropertiesWhen(() =>
      sdk == null ? undefined : { providerSdk: snapshotSdk(sdk) },
    ),
    assets: Object.freeze(
      runtime.assets.map((asset) =>
        Object.freeze({ ...asset, url: new URL(asset.url.href) }),
      ),
    ),
    ...includePropertiesWhen(() =>
      generatedInputs == null
        ? undefined
        : {
            generatedInputs: Object.freeze(
              generatedInputs.map(snapshotGeneratedInput),
            ),
          },
    ),
    ...includePropertiesWhen(() =>
      intrinsic == null
        ? undefined
        : {
            privateIntrinsicModule: Object.freeze(
              privateIntrinsicRegistrations(intrinsic).map(
                ({ canonicalId, trustedImporters }) =>
                  Object.freeze({
                    canonicalId,
                    trustedImporters: Object.freeze([...trustedImporters]),
                  }),
              ),
            ),
          },
    ),
    ...includePropertiesWhen(() =>
      capabilities == null
        ? undefined
        : { ffiCapabilities: snapshotFfiCapabilities(capabilities) },
    ),
  });
}

/** An OSEO3001 load failure reported at the importing specifier. */
function privateEntryRefusal(
  canonicalId: string,
  referrer: ModuleLoadReferrer | undefined,
  message: string,
): ModuleLoadResult {
  const specifier = referrer?.specifier;
  return {
    diagnostics: [
      {
        byteRange: specifier?.byteRange ?? { end: 0, start: 0 },
        code: "OSEO3001",
        message,
        range: specifier?.range ?? {
          end: { column: 1, line: 1 },
          start: { column: 1, line: 1 },
        },
        sourceId: referrer?.importerId ?? canonicalId,
      },
    ],
  };
}

/** The filesystem path a file URL reads, ignoring any query or fragment. */
function fileUrlPath(url: URL): string {
  const bare = new URL(url.href);
  bare.search = "";
  bare.hash = "";
  return fileURLToPath(bare);
}

function refusal(diagnostic: Diagnostic): EntryRefusal {
  return { diagnostics: [diagnostic] };
}

/** A `--script` Script with the text the CLI read or was given. */
interface CliPreludeScript {
  readonly source: string;
  readonly sourceId: string;
}

/** What the module and Script builds of one invocation share. */
interface CliModuleBuild {
  readonly entry: EntryFile;
  readonly files: ModuleFiles;
  readonly host: CompilerHost;
  readonly observeTrace: NativeRuntimeComposition["observeModuleResolution"];
  readonly runtime: RuntimeInput;
  /** The entry's path as the user wrote it. */
  readonly sourcePath: string;
}

async function compileCliModuleGraph(
  { entry, files, host, observeTrace, runtime, sourcePath }: CliModuleBuild,
  specialization: CliInvocation["specialization"],
  unhandledRejectionPolicy: UnhandledRejectionPolicy,
  script?: CliPreludeScript,
  ffi?: UserFfi,
  /** List what the graph needs approved, and compile nothing. */
  review = false,
): Promise<
  | EntryRefusal
  | { readonly review: string }
  | {
      readonly mir: MirProgram;
      readonly sourcePaths: readonly string[];
      readonly user?: UserBuild;
    }
> {
  let identity: EntryIdentity | EntryRefusal;
  try {
    identity = entry.identity ?? (await files.identifyEntry(sourcePath));
  } catch {
    return refusal(
      hostDiagnostic(
        sourcePath,
        "The module entry could not be canonicalized.",
      ),
    );
  }
  if ("diagnostics" in identity) return identity;
  const entryId = identity.canonicalId;
  const loader = entryLoader(
    guardPrivateRuntimeEntries(host, files.loader, runtime),
    identity,
    entry,
  );
  await ffi?.packages?.observe(identity.root.observation);
  const result = await buildModuleGraph(
    ffi
      ? userFfiFrontend(ffi, defaultComponents.moduleFrontend)
      : defaultComponents.moduleFrontend,
    ffi ? userFfiLoader(ffi, loader) : loader,
    resolveVirtualModules(host, files.resolver, runtime, identity, ffi),
    entryId,
    { root: identity.root },
  );
  observeTrace?.(result.trace);
  if (result.diagnostics.length > 0) return { diagnostics: result.diagnostics };
  if (result.graph == null) {
    return refusal(hostDiagnostic(entryId, "The module graph is unavailable."));
  }
  let prelude: SyntaxProgram | undefined;
  if (script != null) {
    const parsed = defaultComponents.frontend.parse(script);
    const parseDiagnostic = parsed.diagnostics[0];
    if (parseDiagnostic != null) return refusal(parseDiagnostic);
    if (parsed.program == null) {
      return refusal(
        hostDiagnostic(
          script.sourceId,
          "The frontend did not produce the Script.",
        ),
      );
    }
    prelude = parsed.program;
  }
  if (ffi && review) {
    return {
      review: await reviewPackages(
        host,
        ffi,
        result.graph,
        runtime,
        identity.root,
      ),
    };
  }
  const user =
    ffi && (await userBuild(host, ffi, result.graph, runtime, identity.root));
  const compiled = compileModuleGraph(
    result.graph,
    { specialization, unhandledRejectionPolicy },
    prelude,
    ffi,
  );
  if (compiled.diagnostics.length > 0) {
    return { diagnostics: compiled.diagnostics };
  }
  if (compiled.mir == null) {
    return refusal(
      hostDiagnostic(entryId, "The compiler did not produce MIR."),
    );
  }
  return {
    mir: compiled.mir,
    ...(user && { user }),
    sourcePaths: result.graph.modules
      .filter((node) => node.moduleKind !== "builtin")
      .map((node) => node.canonicalId),
  };
}

/**
 * Discover the modules a Script's literal `import()` calls reach. The
 * Script resolves them against the canonical identity of its own path,
 * as a module would, but it is never a module record itself. A Script
 * without such a call, or one that does not parse, needs no discovery;
 * compilation reports its diagnostics.
 */
async function discoverCliScriptRequests(
  { entry, files, host, observeTrace, runtime, sourcePath }: CliModuleBuild,
  sourceId: string,
): Promise<EntryRefusal | { readonly requests?: ScriptModuleRequests }> {
  const parsed = defaultComponents.frontend.parse({
    source: entry.source,
    sourceId,
  });
  if (
    parsed.program == null ||
    (parsed.program.importCalls ?? []).length === 0
  ) {
    return {};
  }
  let identity: EntryIdentity | EntryRefusal;
  try {
    identity = entry.identity ?? (await files.identifyEntry(sourcePath));
  } catch {
    return refusal(
      hostDiagnostic(
        sourceId,
        "The Script path could not be canonicalized for its import() calls.",
      ),
    );
  }
  if ("diagnostics" in identity) return identity;
  const { canonicalId, root } = identity;
  files.recordScriptGoal?.(canonicalId);
  const result = await buildScriptRequests(
    defaultComponents.moduleFrontend,
    guardPrivateRuntimeEntries(host, files.loader, runtime),
    resolveVirtualModules(host, files.resolver, runtime, {
      ...identity,
      // A Script is not a module, so no request can reach its supplied text.
      fileless: false,
    }),
    [{ canonicalId, program: parsed.program, root }],
  );
  observeTrace?.(result.trace);
  if (result.diagnostics.length > 0) return { diagnostics: result.diagnostics };
  if (result.closure == null) {
    return refusal(
      hostDiagnostic(sourceId, "The import() closure is unavailable."),
    );
  }
  return { requests: { canonicalId, closure: result.closure } };
}

function hasModuleExtension(path: string): boolean {
  return path.endsWith(".mjs") || path.endsWith(".mts");
}

function hasModulePathIntent(sourcePath: string): boolean {
  try {
    const url = new URL(sourcePath);
    if (url.protocol === "file:") {
      const canonical = new URL(canonicalizeFileModuleUrl(url));
      return hasModuleExtension(canonical.pathname);
    }
  } catch {
    // Ordinary filesystem paths are checked below.
  }
  return hasModuleExtension(sourcePath);
}

function isModuleSource(
  { identity, source }: EntryFile,
  sourceId: string,
  sourcePath: string,
): boolean {
  if (
    identity?.installed ||
    hasModulePathIntent(sourcePath) ||
    (identity != null && hasModulePathIntent(identity.canonicalId))
  ) {
    return true;
  }
  const parsed = defaultComponents.moduleFrontend.parseModule({
    source,
    sourceId,
  });
  if (
    parsed.module != null &&
    (parsed.module.imports.length > 0 || parsed.module.exports.length > 0)
  ) {
    return true;
  }
  if (!parsed.parsed) return false;
  return !defaultComponents.frontend.parse({ source, sourceId }).parsed;
}

function emitCliMir(mode: CliInvocation["mode"], mir: MirProgram): CliResult {
  if (mode === "dump-mir") {
    return { exitStatus: 0, stderr: "", stdout: printMir(mir) };
  }
  if (mode === "emit-c") {
    return {
      exitStatus: 0,
      stderr: "",
      stdout: defaultComponents.backend.emit(mir).source,
    };
  }
  throw new Error("The native execution mode does not emit compiler text.");
}

/** Run parsing, dumps, and C emission without touching a host process. */
export function runCli(request: CliRequest): CliResult {
  const parsed = parseCliRequest(request);
  if (parsed.kind === "result") return parsed.value;
  if (parsed.value.ffi != null) return closedFfi(parsed.value.sourceId);
  if (parsed.value.buildConfiguration != null) {
    return diagnosticResult(
      hostDiagnostic(
        request.sourceId ?? parsed.value.sourceId,
        "The --build-config option applies only to asynchronous " +
          "native execution.",
      ),
    );
  }
  if (parsed.value.target != null) {
    return diagnosticResult(
      hostDiagnostic(
        request.sourceId ?? parsed.value.sourceId,
        "The --target option applies only to asynchronous native execution.",
      ),
    );
  }
  if (parsed.value.runtimeArchiveReuse === "disabled") {
    return diagnosticResult(
      hostDiagnostic(
        request.sourceId ?? parsed.value.sourceId,
        "The --no-runtime-archive-reuse option applies only to " +
          "asynchronous native execution.",
      ),
    );
  }
  if (parsed.value.module) {
    return diagnosticResult(
      hostDiagnostic(
        request.sourceId ?? parsed.value.sourceId,
        "Module compilation requires the asynchronous CLI host workflow.",
      ),
    );
  }
  if (parsed.value.script != null) {
    return diagnosticResult(
      hostDiagnostic(
        request.sourceId ?? parsed.value.sourceId,
        scriptModuleOnly,
      ),
    );
  }
  if (parsed.value.test262NonBlocking && !parsed.value.test262Host) {
    return diagnosticResult(
      hostDiagnostic(
        request.sourceId ?? parsed.value.sourceId,
        "The --test262-non-blocking option requires --test262-host.",
      ),
    );
  }
  return compileCliSource(
    parsed.value.mode,
    request.source ?? "",
    request.sourceId ?? parsed.value.sourceId,
    parsed.value.specialization,
    parsed.value.test262Host,
    !parsed.value.test262NonBlocking,
    parsed.value.unhandledRejectionPolicy,
  );
}

function join(directory: string, name: string): string {
  return `${directory.replace(/\/$/u, "")}/${name}`;
}

function observeToolchainIdentity(
  host: CompilerHost,
  toolchain: NativeToolchain,
  workingDirectory: string,
  environment: ProcessEnvironment,
): Promise<string | undefined> {
  const reuse = toolchain.runtimeArchiveReuse;
  if (reuse == null) return Promise.resolve(undefined);
  return observeProcess(
    host,
    reuse.createIdentityRequest(workingDirectory, environment),
  ).then((attempt) => {
    if ("failure" in attempt || attempt.exitStatus !== 0) return undefined;
    const observation = attempt;
    const identity = observation.stdout.trim();
    return identity === "" ? undefined : identity;
  });
}

async function releaseCacheLock(
  lock: CompilerCacheLock | undefined,
): Promise<void> {
  try {
    await lock?.release();
  } catch {
    // Cache cleanup cannot turn a usable native build into a failure.
  }
}

/**
 * Require a runtime asset name to be a portable leaf file name so a
 * copied asset can neither escape the build directory nor alias another
 * destination through separators or relative segments.
 */
function isPortableAssetName(name: string): boolean {
  return name !== "." && name !== ".." && /^[A-Za-z0-9._-]+$/u.test(name);
}

async function checkPrivateCliInput(
  host: CompilerHost,
  runtimeInput: RuntimeInput,
  path: string,
  capture?: (source: string) => void,
) {
  try {
    const location = sourceReadLocation(path);
    const guard = guardPrivateRuntimeEntries(
      host,
      {
        async load() {
          return { diagnostics: [] };
        },
      },
      runtimeInput,
      {
        path: location instanceof URL ? fileUrlPath(location) : location,
        capture,
      },
    );
    const id =
      host.canonicalizeFile != null
        ? await host.canonicalizeFile(path)
        : (location instanceof URL ? location : pathToFileURL(location)).href;
    return (await guard.load(id)).diagnostics[0];
  } catch (error) {
    if (error instanceof GeneratedRuntimeInputError) {
      return hostDiagnostic(error.location, error.message);
    }
    return hostDiagnostic(path, "The input could not be identified.");
  }
}

/**
 * A lexical module identity can discard a symlink followed by "..".
 * Grant it only the bytes read from the same file as its canonical URL.
 */
async function readUserEntry(host: CompilerHost, sourcePath: string) {
  const id = await host.canonicalizeFile?.(sourcePath);
  if (id == null) return undefined;
  const expected = await host.describeFile?.(fileURLToPath(id));
  const key = expected && fileKey(expected);
  if (key == null) return undefined;
  const location = sourceReadLocation(sourcePath);
  return await host.readIdentifiedTextFile?.(
    location instanceof URL ? fileUrlPath(location) : location,
    (opened) => fileKey(opened) === key,
  );
}

interface ProcessStartFailure {
  readonly failure: "resource-exhaustion" | "unknown";
}

function isNonNullObject<T>(value: T): value is T & object {
  return value !== null && typeof value === "object";
}

function processStartFailure(cause: unknown): ProcessStartFailure {
  if (isNonNullObject(cause)) {
    const code = "code" in cause ? cause.code : undefined;
    const name = "name" in cause ? cause.name : undefined;
    if (
      code === "EAGAIN" ||
      code === "ENOMEM" ||
      name === "Busy" ||
      name === "WouldBlock"
    ) {
      return { failure: "resource-exhaustion" };
    }
  }
  return { failure: "unknown" };
}

/**
 * Stable OSEO3001 suffix identifying retryable process-start exhaustion.
 */
export const processResourceExhaustionDiagnosticSuffix: string =
  "could not be started because the host temporarily exhausted process " +
  "resources.";

async function observeProcess(
  host: CompilerHost,
  request: ProcessRequest,
): Promise<ProcessObservation | ProcessStartFailure> {
  try {
    return await host.run(request);
  } catch (error) {
    return processStartFailure(error);
  }
}

function processStartDiagnostic(
  sourceId: string,
  subject: string,
  failure: ProcessStartFailure,
): CliResult {
  const diagnostic =
    failure.failure === "resource-exhaustion"
      ? `${subject} ${processResourceExhaustionDiagnosticSuffix}`
      : `${subject} could not be started.`;
  return diagnosticResult(hostDiagnostic(sourceId, diagnostic));
}

/**
 * One runtime asset whose contents a prepared native runtime already holds.
 * The location is the asset URL's serialization taken when the contents were
 * read, not the provider's `URL` object, which a later caller could mutate.
 */
export interface PreparedRuntimeAsset {
  readonly contents: string;
  /** Present on a unit generated from a registered generated input. */
  readonly generated?: GeneratedRuntimeProvenance;
  /** Original digest of a bundled FFI provider or header. */
  readonly ffiInputDigest?: string;
  /** Original digest of a header that an authorized private module uses. */
  readonly privateHeaderDigest?: string;
  /** Original digest of a native input that an FFI capability names. */
  readonly capabilityInputDigest?: string;
  readonly kind: RuntimeAsset["kind"];
  readonly location: string;
  readonly name: string;
}

/**
 * The runtime-archive inputs that do not vary between native executions of one
 * composing process: the runtime asset contents, the toolchain identity, and
 * the archive key derived from both. A composer that runs many executions
 * through a single process prepares them once and passes the result to
 * `runNativeUnits`, which then performs no per-execution runtime read,
 * identity probe, or key derivation. A caller that passes nothing keeps the
 * per-execution behavior unchanged.
 *
 * The value records every input it was derived from so that it cannot be
 * reused silently against different ones. `runNativeUnits` rejects it with a
 * `PreparedNativeRuntimeMismatchError` when the execution's compiler host,
 * toolchain, target, runtime asset set, generated runtime inputs, runtime
 * ABI version, or captured toolchain environment differs, or when a
 * generated input's contents no longer match the recorded digest.
 * `assetDigest` records which asset contents the key was derived from; it
 * is provenance for a failure report, not a per-execution check.
 *
 * Ordinary reviewed assets are fixed for the lifetime of the process.
 * An authorized private intrinsic module also pins its header, and an FFI
 * capability pins its native inputs. Both are rechecked alongside generated
 * inputs before native build steps.
 */
export interface PreparedNativeRuntime {
  /** The approved provider SDK and its verified staging operations. */
  readonly providerSdk?: PreparedProviderSdk;
  /**
   * C symbols that the generated adapters call, with the provider recorded
   * for each. Every build compares them with its runtime archive and its
   * executable. Absent means the runtime registered no adapter.
   */
  readonly ffiBindings?: readonly NativeFfiBinding[];
  readonly buildConfiguration: NativeBuildConfiguration;
  readonly archiveKey: string;
  readonly assetDigest: string;
  /**
   * Registered assets in provider order, then one generated unit per
   * entry of `generatedInputs`, in the same order.
   */
  readonly assets: readonly PreparedRuntimeAsset[];
  /**
   * The generated inputs the generated assets came from, copied at
   * preparation. Every execution compares them, field by field, with the
   * active runtime's and rereads each input to compare its digest. Absent
   * means the runtime registered none.
   */
  readonly generatedInputs?: readonly GeneratedRuntimeInput[];
  /** Trust records that admitted the prepared module entries. */
  readonly privateIntrinsicModule?: PrivateIntrinsicRegistration;
  /**
   * The capability registry the generated units were keyed with, copied at
   * preparation. Every execution compares it, field by field and in order,
   * with the active runtime's. Absent means the runtime registered none.
   */
  readonly ffiCapabilities?: readonly RegisteredFfiCapability[];
  /** The executable every build of this preparation invokes. */
  readonly compilerPath: string;
  readonly host: CompilerHost;
  /** Fingerprints rechecked before each build that uses this preparation. */
  readonly pinnedFiles: readonly PinnedFile[];
  readonly runtimeAbiVersion: string;
  readonly target: TargetDescription;
  readonly toolchain: NativeToolchain;
  readonly toolchainEnvironment: ProcessEnvironment;
  readonly toolchainIdentity: string;
}

/** One path the toolchain identity described and the facts it then had. */
export interface PinnedFile {
  readonly fingerprint: FileFingerprint;
  readonly path: string;
}

/**
 * A prepared native runtime was supplied for an execution whose inputs differ
 * from the ones it was derived from. It is a composition error, so it is
 * raised rather than reported as a source diagnostic.
 */
export class PreparedNativeRuntimeMismatchError extends Error {
  constructor(subject: string) {
    super(
      `The prepared native runtime was derived from a different ${subject}.`,
    );
    this.name = "PreparedNativeRuntimeMismatchError";
  }
}

function runtimeArchiveName(key: string): string {
  return `liboseo-runtime-${key}.a`;
}

/**
 * Copy and freeze the inputs a prepared runtime keeps, so that mutating the
 * object a caller handed in can change neither the derived key nor the record
 * the key is validated against.
 */
function snapshotTarget(target: TargetDescription): TargetDescription {
  return Object.freeze({
    ...target,
    sanitizers: Object.freeze([...target.sanitizers]),
  });
}

function snapshotEnvironment(
  environment: ProcessEnvironment,
): ProcessEnvironment {
  return Object.freeze({
    variables: Object.freeze({ ...environment.variables }),
  });
}

/**
 * Compare every field a toolchain may read from a target. The runtime archive
 * key is derived from the target's compile and link flags, so two targets that
 * share a name but differ in sanitizers or ABI derive different keys.
 */
function sameTargetDescription(
  left: TargetDescription,
  right: TargetDescription,
): boolean {
  return (
    left.abi === right.abi &&
    left.architecture === right.architecture &&
    left.atomicsPauseHint === right.atomicsPauseHint &&
    left.cStandard === right.cStandard &&
    left.executableFormat === right.executableFormat &&
    left.name === right.name &&
    left.operatingSystem === right.operatingSystem &&
    left.sanitizers.length === right.sanitizers.length &&
    left.sanitizers.every(
      (sanitizer, index) => right.sanitizers[index] === sanitizer,
    )
  );
}

function sameToolchainEnvironment(
  left: ProcessEnvironment,
  right: ProcessEnvironment,
): boolean {
  const leftNames = Object.keys(left.variables).toSorted();
  const rightNames = Object.keys(right.variables).toSorted();
  return (
    leftNames.length === rightNames.length &&
    leftNames.every(
      (name, index) =>
        rightNames[index] === name &&
        left.variables[name] === right.variables[name],
    )
  );
}

/**
 * Reject a prepared runtime that was not derived from this execution's own
 * inputs. Every comparison is exact: hosts and toolchains by identity, so a
 * host that reads different runtime bytes or a toolchain with different flags
 * is refused, and the asset set by name, kind, and location in order.
 */
function requirePreparedNativeRuntime(
  prepared: PreparedNativeRuntime,
  observed: {
    readonly buildConfiguration: NativeBuildConfiguration;
    readonly host: CompilerHost;
    readonly runtime: RuntimeInput;
    readonly target: TargetDescription;
    readonly toolchain: NativeToolchain;
    readonly toolchainEnvironment: ProcessEnvironment | undefined;
  },
): void {
  if (prepared.buildConfiguration !== observed.buildConfiguration) {
    throw new PreparedNativeRuntimeMismatchError("native build configuration");
  }
  if (prepared.host !== observed.host) {
    throw new PreparedNativeRuntimeMismatchError("compiler host");
  }
  if (prepared.toolchain !== observed.toolchain) {
    throw new PreparedNativeRuntimeMismatchError("native toolchain");
  }
  if (!sameTargetDescription(prepared.target, observed.target)) {
    throw new PreparedNativeRuntimeMismatchError("native target");
  }
  if (prepared.runtimeAbiVersion !== observed.runtime.abiVersion) {
    throw new PreparedNativeRuntimeMismatchError("runtime ABI version");
  }
  if (
    JSON.stringify(prepared.providerSdk?.sdk) !==
    JSON.stringify(observed.runtime.providerSdk)
  )
    throw new PreparedNativeRuntimeMismatchError("native SDK registration");
  const registered = observed.runtime.assets;
  const generated = describeGeneratedAssets(observed.runtime);
  const sameAssets =
    prepared.assets.length === registered.length + generated.length &&
    prepared.assets.every((asset, index) => {
      const actual = registered[index];
      if (actual == null) {
        const expected = generated[index - registered.length];
        return (
          expected != null &&
          asset.generated != null &&
          expected.name === asset.name &&
          expected.kind === asset.kind &&
          expected.location === asset.location
        );
      }
      return (
        asset.generated == null &&
        actual.name === asset.name &&
        actual.kind === asset.kind &&
        actual.url.href === asset.location
      );
    });
  if (!sameAssets) {
    throw new PreparedNativeRuntimeMismatchError("runtime asset set");
  }
  const preparedInputs = prepared.generatedInputs ?? [];
  if (
    preparedInputs.length !== generated.length ||
    preparedInputs.some((input, index) => {
      const expected = generated[index];
      return expected == null || !sameGeneratedInput(input, expected.input);
    })
  ) {
    throw new PreparedNativeRuntimeMismatchError("generated runtime input");
  }
  const heldIntrinsics = privateIntrinsicRegistrations(
    prepared.privateIntrinsicModule,
  );
  const activeIntrinsics = privateIntrinsicRegistrations(
    observed.runtime.privateIntrinsicModule,
  );
  if (
    heldIntrinsics.length !== activeIntrinsics.length ||
    heldIntrinsics.some((held, position) => {
      const active = activeIntrinsics[position]!;
      return (
        held.canonicalId !== active.canonicalId ||
        held.trustedImporters.length !== active.trustedImporters.length ||
        held.trustedImporters.some(
          (id, index) => id !== active.trustedImporters[index],
        )
      );
    })
  ) {
    throw new PreparedNativeRuntimeMismatchError(
      "private intrinsic registration",
    );
  }
  // The comparison reads canonical text, which a URL object or a boxed
  // string can share with the string a preparation validated. A registry
  // that a fresh build would refuse therefore never matches one.
  if (
    ffiCapabilityRefusal(observed.runtime) != null ||
    !sameFfiCapabilities(
      prepared.ffiCapabilities,
      observed.runtime.ffiCapabilities,
    )
  ) {
    throw new PreparedNativeRuntimeMismatchError("FFI capability registration");
  }
  if (
    observed.toolchainEnvironment == null ||
    !sameToolchainEnvironment(
      prepared.toolchainEnvironment,
      observed.toolchainEnvironment,
    )
  ) {
    throw new PreparedNativeRuntimeMismatchError("toolchain environment");
  }
}

/**
 * Reread each generated input a prepared runtime holds and compare its
 * digest with the one recorded at preparation. A prepared runtime never
 * regenerates, so an input edited in place after preparation would
 * otherwise link the old unit under the active runtime's name. This runs
 * before staging and again before linking.
 */
async function requirePreparedGeneratedInputs(
  prepared: PreparedNativeRuntime,
  host: CompilerHost,
): Promise<void> {
  for (const [name, label] of privateIntrinsicHeaders(
    prepared.privateIntrinsicModule,
  )) {
    const header = prepared.assets.find(
      (asset) => asset.kind === "header" && asset.name === name,
    );
    const captured =
      header == null
        ? undefined
        : // eslint-disable-next-line no-await-in-loop -- Check in order.
          await readPrivateIntrinsicHeader(
            host,
            new URL(header.location),
          ).catch(() => undefined);
    if (
      captured == null ||
      captured.inputDigest !== header?.privateHeaderDigest
    ) {
      throw new PreparedNativeRuntimeMismatchError(`private ${label} header`);
    }
  }
  for (const asset of prepared.assets) {
    if (asset.capabilityInputDigest == null) continue;
    // eslint-disable-next-line no-await-in-loop -- Check in order.
    const captured = await readPrivateIntrinsicHeader(
      host,
      new URL(asset.location),
    ).catch(() => undefined);
    if (captured?.inputDigest !== asset.capabilityInputDigest) {
      throw new PreparedNativeRuntimeMismatchError(
        "FFI capability native input",
      );
    }
  }
  for (const input of prepared.generatedInputs ?? []) {
    if (
      input.kind === "ffi-adapter" &&
      (!host.describeFile ||
        // eslint-disable-next-line no-await-in-loop -- Check in order.
        (await host.describeFile(fileURLToPath(ffiVirtualId(input)))))
    ) {
      throw new PreparedNativeRuntimeMismatchError("virtual FFI identity");
    }
  }
  for (const asset of prepared.assets) {
    const expected = asset.generated?.inputDigest ?? asset.ffiInputDigest;
    if (expected == null) continue;
    let observed: string;
    try {
      // eslint-disable-next-line no-await-in-loop -- Checks settle in order.
      ({ inputDigest: observed } = await readGeneratedInput(
        host,
        asset.location,
        asset.ffiInputDigest != null ||
          asset.generated?.generator === privateFfiAdapterGenerator ||
          asset.generated?.generator === privateFfiEntryGenerator,
      ));
    } catch {
      throw new PreparedNativeRuntimeMismatchError("generated runtime input");
    }
    if (observed !== expected) {
      throw new PreparedNativeRuntimeMismatchError("generated runtime input");
    }
  }
}

/**
 * Capture registered private headers, providers, and capability inputs once
 * for archive builds. `pin` names the prepared-asset field that records the
 * digest, which also selects how a later build rereads the file.
 */
async function captureBundledRuntimeInputs(
  host: CompilerHost,
  runtime: RuntimeInput,
) {
  const names = new Set(
    runtime.generatedInputs?.flatMap((input) =>
      input.kind === "ffi-adapter" && input.provider != null
        ? [input.header, input.provider]
        : [],
    ),
  );
  const privateHeaders = privateIntrinsicHeaders(
    runtime.privateIntrinsicModule,
  );
  const capabilityInputs = ffiCapabilityInputNames(runtime);
  const pinOf = (asset: RuntimeAsset) =>
    asset.kind === "header" && privateHeaders.has(asset.name)
      ? "privateHeaderDigest"
      : names.has(asset.name)
        ? "ffiInputDigest"
        : capabilityInputs.has(asset.name)
          ? "capabilityInputDigest"
          : undefined;
  return new Map(
    await Promise.all(
      runtime.assets.flatMap((asset) => {
        const pin = pinOf(asset);
        if (pin == null) return [];
        return [
          (async () =>
            [
              asset.name,
              {
                ...(pin === "ffiInputDigest"
                  ? await readGeneratedInput(host, asset.url.href, true)
                  : await readPrivateIntrinsicHeader(host, asset.url)),
                pin,
              },
            ] as const)(),
        ];
      }),
    ),
  );
}

/**
 * Read the runtime assets, identify the toolchain, and derive the runtime
 * archive key once for a composing process. The result is only valid for the
 * same host, toolchain, target, and runtime provider; `runNativeUnits`
 * enforces that.
 *
 * The identity is probed in a temporary directory this function creates and
 * removes, which is the kind of directory one execution probes in, so the
 * probe does not depend on the composing entry point's working directory. A
 * toolchain that resolves to a different executable in a different directory,
 * such as one reached through a relative search-path entry, is outside this
 * contract; the per-execution path gives no guarantee there either, because
 * each of its executions probes in a directory of its own.
 *
 * Preparation raises rather than reporting a diagnostic. A host that refuses
 * to run the probe raises its own error, and a probe that completes without a
 * usable identity raises `The native toolchain identity is unavailable.`
 *
 * What is checked, and when. At preparation the identity is taken twice,
 * through the search path and then through the resolved executable, and the
 * two must name the same executable and the same watched paths with no
 * fingerprint change between them. At every later use `runNativeUnits`
 * compares the execution's compiler host, toolchain, target, captured
 * environment snapshot, runtime ABI version and runtime asset set against the
 * recorded ones, and re-fingerprints the watched paths.
 *
 * It does not probe the identity again. A search path that later resolves to
 * a different installation therefore does not change what this value builds
 * with: the pinned executable keeps being used, which is what pinning is for,
 * while an unprepared execution would pick up the new one. In the other
 * direction the fingerprints catch a rewrite of the pinned executable, or of
 * a watched path, that unchanged identity output alone would miss.
 *
 * Runtime bytes come only from the snapshot this value holds, so a runtime
 * file edited after preparation is neither read nor compiled.
 *
 * One limitation is shared with the per-execution path rather than introduced
 * here. A watched directory is fingerprinted as a directory, and the archive
 * key an adapter derives hashes the toolchain's identity output rather than
 * its library tree, so an in-place edit to a file beneath that directory
 * which leaves the identity output unchanged is observed by neither path.
 */
export async function prepareNativeRuntime(
  host: CompilerHost,
  toolchain: NativeToolchain,
  target: TargetDescription,
  runtimeProvider: RuntimeInputProvider = defaultComponents.runtime,
  buildConfiguration: NativeBuildConfiguration = toolchain.buildConfiguration ??
    "checked",
): Promise<PreparedNativeRuntime> {
  const reuse = toolchain.runtimeArchiveReuse;
  if (reuse == null) {
    throw new Error("The native toolchain does not reuse runtime archives.");
  }
  const environmentPolicy = toolchain.environment;
  if (environmentPolicy == null || host.captureEnvironment == null) {
    throw new Error("The native toolchain environment cannot be captured.");
  }
  const captured = await host.captureEnvironment(environmentPolicy);
  if (captured == null) {
    throw new Error("The native toolchain environment cannot be captured.");
  }
  const toolchainEnvironment = snapshotEnvironment(captured);
  const preparedTarget = snapshotTarget(target);
  const runtime = snapshotRuntimeInput(runtimeProvider.getRuntimeInput());
  // Nothing has been read or run yet. A composer sees the missing row.
  requireNativeCombinations(
    runtime,
    preparedTarget,
    toolchain,
    buildConfiguration,
  );
  // The ABI version and each asset's location, name, and kind are taken
  // before any read starts, so the key and the record this returns describe
  // the same runtime even if the provider changes while a read is pending.
  const runtimeAbiVersion = runtime.abiVersion;
  // Each asset's location, name, and kind are taken before its read starts,
  // and the read goes through a URL built from that snapshot, so a provider
  // URL mutated while a read is in flight cannot attach those bytes to a
  // different location.
  const descriptors = runtime.assets.map((asset) => ({
    kind: asset.kind,
    location: asset.url.href,
    name: asset.name,
  }));
  // Generated inputs are copied at the same point, URLs included.
  const generatedInputs = runtime.generatedInputs ?? [];
  const bundled = await captureBundledRuntimeInputs(host, runtime);
  const registeredAssets: readonly PreparedRuntimeAsset[] = await Promise.all(
    descriptors.map(async (descriptor) => {
      const file = bundled.get(descriptor.name);
      if (file != null) {
        return {
          kind: descriptor.kind,
          location: descriptor.location,
          name: descriptor.name,
          contents: file.source,
          [file.pin]: file.inputDigest,
        };
      }
      return {
        kind: descriptor.kind,
        location: descriptor.location,
        name: descriptor.name,
        contents: await readRuntimeAsset(host, new URL(descriptor.location)),
      };
    }),
  );
  // Generation needs no archive: it reads only the generated inputs and
  // runs the compiler in this process. The units it returns are the same
  // snapshot the key below covers and every build of this preparation
  // stages.
  const generatedAssets = await generateRuntimeAssets(
    host,
    defaultComponents.frontend,
    runtime,
    preparedTarget.name,
    bundled,
  );
  const ffiBindings = await collectFfiBindings(
    host,
    runtime,
    preparedTarget.name,
    generatedAssets,
  );
  const assets: readonly PreparedRuntimeAsset[] = [
    ...registeredAssets,
    ...generatedAssets.map(preparedGeneratedAsset),
  ];
  if (host.describeFile == null) {
    throw new Error(
      "The compiler host cannot fingerprint files, so a pinned toolchain " +
        "cannot be rechecked.",
    );
  }
  const providerSdk = await captureProviderSdk(host, runtime, preparedTarget);
  if (providerSdk) {
    // Planning executes nothing. Require the adapter to acknowledge the
    // target and staged SDK before even the first compiler identity probe.
    const plan = toolchain.createBuildPlan({
      buildConfiguration,
      environment: toolchainEnvironment,
      generatedSourcePath: "main.c",
      linkInputs: providerSdk.linkInputs,
      runtimeDirectory: ".",
      runtimeSourcePaths: assets
        .filter((a) => a.kind === "source")
        .map((a) => a.name),
      target: preparedTarget,
      workingDirectory: ".",
    });
    if (
      !sameTargetDescription(
        describeTarget(preparedTarget.name),
        preparedTarget,
      ) ||
      !sameTargetDescription(plan.target, preparedTarget) ||
      plan.linkInputs !== providerSdk.linkInputs
    )
      throw new Error("The toolchain rejected the native SDK or target.");
  }
  const describeFile = host.describeFile.bind(host);
  const probe = async (compilerPath?: string): Promise<string> => {
    const directory = await host.makeTemporaryDirectory("oseo-prepare-");
    let identity: ProcessObservation;
    try {
      // The probe runs through the host directly, without the per-execution
      // path's start-failure conversion, so a host that refuses to run
      // reaches the composing caller as its own error rather than as a
      // missing identity. A composer prepares once and needs to see why.
      await providerSdk?.verify();
      identity = await host.run(
        reuse.createIdentityRequest(
          directory,
          toolchainEnvironment,
          compilerPath,
        ),
      );
    } finally {
      try {
        await host.remove(directory);
      } catch {
        // A retained directory cannot fail an otherwise usable identity.
      }
    }
    const observed = identity.stdout.trim();
    if (identity.exitStatus !== 0 || observed === "") {
      throw new Error("The native toolchain identity is unavailable.");
    }
    return observed;
  };
  const fingerprintPaths = async (
    paths: readonly string[],
  ): Promise<readonly PinnedFile[]> =>
    await Promise.all(
      paths.map(async (path) => {
        const fingerprint = await describeFile(path);
        if (fingerprint == null) {
          throw new Error(`The pinned toolchain path is missing: ${path}.`);
        }
        return { fingerprint, path };
      }),
    );
  /*
   * The first probe only says which executable to pin. Recording its output
   * would leave a window in which the compiler is replaced between that probe
   * and the fingerprints, pairing a new compiler with an old identity. So the
   * probe is repeated through the resolved executable and bracketed by
   * fingerprints, and the preparation is accepted only when the repeat agrees
   * with the first and nothing moved around it.
   */
  const searched = reuse.pinToolchain?.(await probe());
  if (searched == null) {
    throw new Error(
      "The native toolchain does not report the executable its identity " +
        "describes, so it cannot be pinned for a prepared runtime.",
    );
  }
  const before = await fingerprintPaths(searched.watchedPaths);
  if (before.some((entry) => entry.fingerprint.changedAtMilliseconds == null)) {
    throw new Error(
      "The compiler host does not report inode change times, so an " +
        "in-place compiler rewrite could not be detected.",
    );
  }
  const compilerPin = before.find(
    (entry) => entry.path === searched.compilerPath,
  );
  if (compilerPin == null) {
    throw new Error(
      "The native toolchain did not include its compiler among the paths " +
        "it pins.",
    );
  }
  const compilerPath = compilerPin.fingerprint.realPath;
  const toolchainIdentity = await probe(compilerPath);
  const pinned = reuse.pinToolchain?.(toolchainIdentity);
  const pinnedFiles = await fingerprintPaths(searched.watchedPaths);
  if (
    pinned == null ||
    pinned.compilerPath !== searched.compilerPath ||
    pinned.watchedPaths.length !== searched.watchedPaths.length ||
    pinned.watchedPaths.some(
      (path, index) => searched.watchedPaths[index] !== path,
    ) ||
    !samePinnedFiles(before, pinnedFiles)
  ) {
    throw new Error(
      "The native toolchain changed while it was being pinned; prepare " +
        "again once it is stable.",
    );
  }
  await providerSdk?.verify();
  const archiveKey = await reuse.createKey({
    ...includePropertiesWhen(
      () =>
        providerSdk && {
          linkInputs: providerSdk.linkInputs,
        },
    ),
    buildConfiguration,
    runtimeAbiVersion,
    runtimeAssets: assets.map(({ contents, kind, name }) => ({
      contents,
      kind,
      name,
    })),
    target: preparedTarget,
    toolchainEnvironment,
    toolchainIdentity,
  });
  const prepared: PreparedNativeRuntime = {
    ...includePropertiesWhen(() => providerSdk && { providerSdk }),
    ...includePropertiesWhen(() =>
      ffiBindings.length === 0 ? undefined : { ffiBindings },
    ),
    buildConfiguration,
    archiveKey,
    assetDigest: await sha256Hex(
      JSON.stringify(
        assets.map(({ name, kind, contents }) => [name, kind, contents]),
      ),
    ),
    assets,
    // Builds run the resolved file, so repointing the reported path later
    // cannot substitute a different compiler behind the recorded key.
    compilerPath,
    // A runtime without generated inputs keeps the ordinary record shape.
    ...includePropertiesWhen(() =>
      generatedInputs.length === 0 ? undefined : { generatedInputs },
    ),
    ...includePropertiesWhen(() => {
      const privateIntrinsicModule = runtime.privateIntrinsicModule;
      return privateIntrinsicModule == null
        ? undefined
        : { privateIntrinsicModule };
    }),
    // A runtime without capabilities keeps the ordinary record shape too.
    ...includePropertiesWhen(() => {
      const ffiCapabilities = runtime.ffiCapabilities ?? [];
      return ffiCapabilities.length === 0 ? undefined : { ffiCapabilities };
    }),
    host,
    pinnedFiles,
    runtimeAbiVersion,
    target: preparedTarget,
    toolchain,
    toolchainEnvironment,
    toolchainIdentity,
  };
  return prepared;
}

function preparedGeneratedAsset(
  asset: GeneratedRuntimeAsset,
): PreparedRuntimeAsset {
  return Object.freeze({
    contents: asset.contents,
    generated: Object.freeze({ ...asset.provenance }),
    kind: asset.kind,
    location: asset.location,
    name: asset.name,
  });
}

function samePinnedFiles(
  left: readonly PinnedFile[],
  right: readonly PinnedFile[],
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      return (
        other != null &&
        other.path === entry.path &&
        other.fingerprint.changedAtMilliseconds ===
          entry.fingerprint.changedAtMilliseconds &&
        other.fingerprint.device === entry.fingerprint.device &&
        other.fingerprint.inode === entry.fingerprint.inode &&
        other.fingerprint.modifiedAtMilliseconds ===
          entry.fingerprint.modifiedAtMilliseconds &&
        other.fingerprint.realPath === entry.fingerprint.realPath &&
        other.fingerprint.size === entry.fingerprint.size
      );
    })
  );
}

/**
 * Recheck a prepared runtime's pinned toolchain. `runNativeUnits` calls this
 * before every build it performs with a prepared runtime; a composer that
 * builds something else from the same preparation, such as a reusable
 * harness object, calls it first as well.
 */
export async function verifyPreparedNativeRuntime(
  prepared: PreparedNativeRuntime,
): Promise<void> {
  await requirePinnedToolchain(prepared, prepared.host);
  if (prepared.providerSdk) await verifySdk(prepared.providerSdk);
}

async function verifySdk(inputs: PreparedProviderSdk, build?: string) {
  try {
    await inputs.verify(build);
  } catch {
    throw new PreparedNativeRuntimeMismatchError("native SDK input");
  }
}

/**
 * Recheck the pinned toolchain before a build. This is one stat per watched
 * path, so it runs per native execution rather than once per process: an
 * executable replaced in place, or a path repointed at a different file,
 * must not build under the key the previous one produced.
 */
async function requirePinnedToolchain(
  prepared: PreparedNativeRuntime,
  host: CompilerHost,
): Promise<void> {
  // Bound to the host for the same reason preparation binds it: a host that
  // implements describeFile as a method reading `this` must keep its receiver
  // across every recheck, not just the one preparation performed.
  const describeFile = host.describeFile?.bind(host);
  if (describeFile == null) {
    throw new PreparedNativeRuntimeMismatchError("compiler host");
  }
  const observed = await Promise.all(
    prepared.pinnedFiles.map(async (entry) => {
      const fingerprint = await describeFile(entry.path);
      return fingerprint == null
        ? undefined
        : { fingerprint, path: entry.path };
    }),
  );
  if (
    observed.some((entry) => entry == null) ||
    !samePinnedFiles(
      prepared.pinnedFiles,
      observed.filter((e) => e != null),
    )
  ) {
    throw new PreparedNativeRuntimeMismatchError("pinned native toolchain");
  }
}

/** One runtime asset's staging name and kind with the text to stage. */
interface StagedRuntimeAsset {
  readonly asset: {
    readonly kind: RuntimeAsset["kind"];
    readonly name: string;
  };
  readonly contents: string;
}

interface NativeWorkflowOptions {
  readonly user?: UserBuild;
  readonly programArgs?: readonly string[];
  readonly execution?: NativeExecutionOptions;
  readonly buildConfiguration: NativeBuildConfiguration;
  /** Runtime provider for this execution; the default runtime otherwise. */
  readonly runtime?: RuntimeInputProvider;
  readonly publication?: {
    readonly publisher: ExecutablePublisher;
    readonly destination: ExecutableDestination;
  };
}

async function executeNativeWorkflow(
  host: CompilerHost,
  sourceId: string,
  directory: string,
  input: MirProgram | NativeUnits,
  target: TargetDescription,
  archiveReuse: CliInvocation["runtimeArchiveReuse"],
  toolchain: NativeToolchain,
  supplied: PreparedNativeRuntime | undefined,
  options: NativeWorkflowOptions,
): Promise<CliResult> {
  const { buildConfiguration, publication } = options;
  const runtimeProvider = options.runtime ?? defaultComponents.runtime;
  const units = "sources" in input ? input : undefined;
  const prebuiltObjectPaths = [...(units?.prebuiltObjectPaths ?? [])];
  const sources =
    "sources" in input
      ? input.sources
      : [defaultComponents.backend.emit(input)];
  if (sources.length === 0) throw new Error("No native source units supplied.");
  const stagedUnits: { source: string; sourceName: string }[] = [];
  const buildNames: string[] = [];
  for (const { source, sourceName, compilationUnits } of sources) {
    stagedUnits.push({ source, sourceName });
    if (compilationUnits == null) {
      buildNames.push(sourceName);
      continue;
    }
    for (const member of compilationUnits) {
      const { source: text, sourceName: name } = member;
      stagedUnits.push({ source: text, sourceName: name });
      buildNames.push(name);
    }
  }
  const sourceNames = new Set<string>();
  for (const unit of stagedUnits) {
    const name = unit.sourceName.toLowerCase();
    if (!isPortableAssetName(unit.sourceName) || sourceNames.has(name)) {
      throw new Error("Invalid or duplicate native source unit name.");
    }
    sourceNames.add(name);
  }
  for (const unit of stagedUnits) {
    // eslint-disable-next-line no-await-in-loop -- Ordered unit staging.
    await host.writeTextFile(join(directory, unit.sourceName), unit.source);
  }
  const generatedSourcePath = join(directory, buildNames[0]!);
  // Names are validated, keyed, and staged from one copy of the
  // registration, so a provider cannot rename a unit in between.
  const runtime = snapshotRuntimeInput(runtimeProvider.getRuntimeInput());
  const generatedDescriptors = describeGeneratedAssets(runtime);
  const assetNames = new Set<string>();
  for (const asset of [...runtime.assets, ...generatedDescriptors]) {
    if (!isPortableAssetName(asset.name)) {
      return diagnosticResult(
        hostDiagnostic(
          sourceId,
          `The C runtime lists an invalid asset name: ${asset.name}.`,
        ),
      );
    }
    // Case-folded so one destination on a case-insensitive filesystem
    // cannot silently drop a copied asset.
    const folded = asset.name.toLowerCase();
    if (sourceNames.has(folded)) {
      return diagnosticResult(
        hostDiagnostic(
          sourceId,
          "The C runtime lists an asset that collides with the " +
            `generated source name: ${asset.name}.`,
        ),
      );
    }
    if (assetNames.has(folded)) {
      return diagnosticResult(
        hostDiagnostic(
          sourceId,
          `The C runtime lists a duplicate asset name: ${asset.name}.`,
        ),
      );
    }
    assetNames.add(folded);
  }
  if (!runtime.assets.some((asset) => asset.kind === "source")) {
    return diagnosticResult(
      hostDiagnostic(sourceId, "The C runtime source is unavailable."),
    );
  }
  // Native inputs need a reviewed row before the toolchain plans anything.
  try {
    requireNativeCombinations(runtime, target, toolchain, buildConfiguration);
  } catch (error) {
    if (!(error instanceof NativeCombinationError)) throw error;
    return diagnosticResult(hostDiagnostic(sourceId, error.message));
  }
  if (
    runtime.providerSdk &&
    (prebuiltObjectPaths.length ||
      runtime.providerSdk.headers.some((h) =>
        sourceNames.has(h.name.toLowerCase()),
      ))
  )
    throw new Error("Unapproved native SDK input.");
  let execution = options.execution;
  if (runtime.providerSdk) {
    // Pin absence as well as the contents of an explicit environment.
    if (execution) {
      const { args, environment, ...rest } = execution;
      execution = {
        ...rest,
        args: [...(args ?? options.programArgs ?? [])],
        ...includePropertiesWhen(
          () =>
            environment && { environment: snapshotSdkEnvironment(environment) },
        ),
      };
    }
    await checkSdkEnvironment(host, execution?.environment);
  }
  // An uncached SDK build still needs the same preflight and pinned bytes.
  const prepared =
    supplied ??
    (runtime.providerSdk &&
      (await prepareNativeRuntime(
        host,
        toolchain,
        target,
        { getRuntimeInput: () => runtime },
        buildConfiguration,
      )));
  const providerSdk = prepared?.providerSdk;
  const reuse = toolchain.runtimeArchiveReuse;
  let toolchainEnvironment: ProcessEnvironment | undefined;
  const environmentPolicy = toolchain.environment;
  if (environmentPolicy != null && host.captureEnvironment != null) {
    try {
      toolchainEnvironment = await host.captureEnvironment(environmentPolicy);
    } catch {
      // An unavailable snapshot keeps compilation on ordinary inheritance.
    }
  }
  let preparedKey: string | undefined;
  if (prepared != null) {
    // Use the same key for validation and the later cache lookup.
    preparedKey = prepared.archiveKey;
    requirePreparedNativeRuntime(prepared, {
      buildConfiguration,
      host,
      runtime,
      target,
      toolchain,
      toolchainEnvironment,
    });
    if (providerSdk) {
      await verifySdk(providerSdk);
      await providerSdk.stage(directory);
    }
    await requirePinnedToolchain(prepared, host);
    await requirePreparedGeneratedInputs(prepared, host);
  }
  // Generated units come from the preparation's snapshot when there is
  // one; otherwise they are generated here, from one read of each input,
  // before any key is derived or any runtime source is staged.
  let generatedAssets: readonly StagedRuntimeAsset[] = [];
  let ffiBindings = prepared?.ffiBindings ?? [];
  let bundled:
    | Awaited<ReturnType<typeof captureBundledRuntimeInputs>>
    | undefined;
  if (prepared != null) {
    generatedAssets = prepared.assets
      .slice(runtime.assets.length)
      .map((asset) => ({
        asset: { kind: asset.kind, name: asset.name },
        contents: asset.contents,
      }));
  } else if (
    generatedDescriptors.length > 0 ||
    runtime.privateIntrinsicModule != null ||
    runtime.ffiCapabilities != null
  ) {
    try {
      bundled = await captureBundledRuntimeInputs(host, runtime);
      const generated = await generateRuntimeAssets(
        host,
        defaultComponents.frontend,
        runtime,
        target.name,
        bundled,
      );
      ffiBindings = await collectFfiBindings(
        host,
        runtime,
        target.name,
        generated,
      );
      generatedAssets = generated.map((asset) => ({
        asset: { kind: asset.kind, name: asset.name },
        contents: asset.contents,
      }));
    } catch (error) {
      if (!(error instanceof GeneratedRuntimeInputError)) throw error;
      if (error.diagnostic) return diagnosticResult(error.diagnostic);
      return diagnosticResult(
        hostDiagnostic(
          error.location,
          `The private runtime entry was refused: ${error.message}`,
        ),
      );
    }
  }
  const cache =
    archiveReuse === "enabled" && reuse != null && toolchainEnvironment != null
      ? host.cache
      : undefined;
  let cachedArchivePath: string | undefined;
  let publishArchivePath: string | undefined;
  let cacheLock: CompilerCacheLock | undefined;
  let loadedAssets: StagedRuntimeAsset[] | undefined;
  const copiedAssets: {
    readonly asset: StagedRuntimeAsset["asset"];
    readonly destination: string;
  }[] = [];
  if (cache != null && reuse != null && toolchainEnvironment != null) {
    const preparedAssets = prepared?.assets;
    loadedAssets = [];
    for (const [index, asset] of runtime.assets.entries()) {
      const held = preparedAssets?.[index];
      if (preparedAssets != null && held == null) continue;
      const contents =
        held?.contents ??
        bundled?.get(asset.name)?.source ??
        // eslint-disable-next-line no-await-in-loop -- Reads settle in order.
        (await readRuntimeAsset(host, asset.url));
      loadedAssets.push({ asset, contents });
    }
    loadedAssets.push(...generatedAssets);
    const readAssets = loadedAssets;
    try {
      const identity =
        prepared?.toolchainIdentity ??
        (await observeToolchainIdentity(
          host,
          toolchain,
          directory,
          toolchainEnvironment,
        ));
      if (identity == null) {
        throw new Error("The native toolchain identity is unavailable.");
      }
      let key = preparedKey;
      if (key == null) {
        const keyInput = {
          buildConfiguration,
          runtimeAbiVersion: runtime.abiVersion,
          runtimeAssets: readAssets.map((entry) => ({
            contents: entry.contents,
            kind: entry.asset.kind,
            name: entry.asset.name,
          })),
          target,
          toolchainEnvironment,
          toolchainIdentity: identity,
        };
        key = await reuse.createKey(keyInput);
      }
      const cacheDirectory = await cache.getDirectory("runtime-archives");
      const candidate = join(cacheDirectory, runtimeArchiveName(key));
      cacheLock = await cache.acquireFileLock(candidate);
      // Acquiring the lock can wait, so the pin is rechecked after it: this
      // decision either consumes an archive or claims the right to publish
      // one under the prepared key.
      if (prepared != null) await requirePinnedToolchain(prepared, host);
      if (await cache.hasFile(candidate)) {
        cachedArchivePath = candidate;
        await releaseCacheLock(cacheLock);
        cacheLock = undefined;
      } else {
        publishArchivePath = candidate;
      }
    } catch (error) {
      await releaseCacheLock(cacheLock);
      cacheLock = undefined;
      // Falling back to a build without archive reuse is right for a cache
      // that is merely unavailable, and wrong for a toolchain that moved.
      if (error instanceof PreparedNativeRuntimeMismatchError) throw error;
    }
  }
  try {
    if (loadedAssets != null) {
      for (const entry of loadedAssets) {
        if (cachedArchivePath != null && entry.asset.kind === "source") {
          continue;
        }
        const destination = join(directory, entry.asset.name);
        // eslint-disable-next-line no-await-in-loop -- Writes settle in order.
        await host.writeTextFile(destination, entry.contents);
        copiedAssets.push({ asset: entry.asset, destination });
      }
    } else {
      for (const [index, asset] of runtime.assets.entries()) {
        const destination = join(directory, asset.name);
        const held =
          prepared?.assets[index]?.contents ?? bundled?.get(asset.name)?.source;
        const contents =
          held ??
          // eslint-disable-next-line no-await-in-loop -- Reads are ordered.
          (await readRuntimeAsset(host, asset.url));
        // eslint-disable-next-line no-await-in-loop -- Copies settle in order.
        await host.writeTextFile(destination, contents);
        copiedAssets.push({ asset, destination });
      }
      for (const entry of generatedAssets) {
        const destination = join(directory, entry.asset.name);
        // eslint-disable-next-line no-await-in-loop -- Copies settle in order.
        await host.writeTextFile(destination, entry.contents);
        copiedAssets.push({ asset: entry.asset, destination });
      }
    }
  } catch (error) {
    await releaseCacheLock(cacheLock);
    cacheLock = undefined;
    throw error;
  }
  const runtimeSourcePaths = copiedAssets
    .filter((entry) => entry.asset.kind === "source")
    .map((entry) => entry.destination);
  if (runtimeSourcePaths.length === 0 && cachedArchivePath == null) {
    await releaseCacheLock(cacheLock);
    cacheLock = undefined;
    return diagnosticResult(
      hostDiagnostic(sourceId, "The C runtime source is unavailable."),
    );
  }
  let executablePath: string | undefined;
  let nativeSymbols: readonly NativeSymbolProvider[] | undefined;
  try {
    const buildInput = {
      buildConfiguration,
      ...includePropertiesWhen(
        () =>
          providerSdk && {
            linkInputs: providerSdk.linkInputs,
          },
      ),
      ...includePropertiesWhen(() => {
        if (prepared == null) return undefined;
        return { compilerPath: prepared.compilerPath };
      }),
      ...includePropertiesWhen(() => {
        if (toolchainEnvironment == null) return undefined;
        return {
          environment: toolchainEnvironment,
        };
      }),
      generatedSourcePath,
      ...includePropertiesWhen(() => {
        if (units == null && buildNames.length === 1) return undefined;
        return {
          additionalGeneratedSourcePaths: buildNames
            .slice(1)
            .map((name) => join(directory, name)),
          prebuiltObjectPaths,
        };
      }),
      ...includePropertiesWhen(() => {
        if (cachedArchivePath == null) return undefined;
        return {
          prebuiltRuntimeArchivePath: cachedArchivePath,
        };
      }),
      runtimeDirectory: directory,
      runtimeSourcePaths,
      target,
      workingDirectory: directory,
    };
    const user = options.user;
    const adapters = user && (await adapterPlan(user, toolchain, buildInput));
    const plan = toolchain.createBuildPlan(
      adapters
        ? {
            ...buildInput,
            prebuiltObjectPaths: [adapters.runtimeArchivePath!],
          }
        : buildInput,
    );
    if (
      providerSdk &&
      (!sameTargetDescription(plan.target, target) ||
        plan.linkInputs !== providerSdk.linkInputs)
    )
      throw new PreparedNativeRuntimeMismatchError("native SDK or target");
    executablePath = plan.executablePath;
    // Staging ran between the last recheck and here, so the pin and the
    // generated inputs are confirmed once more immediately before the
    // compiler is invoked.
    if (prepared != null) {
      await requirePinnedToolchain(prepared, host);
      await requirePreparedGeneratedInputs(prepared, host);
    }
    const sdkSymbols = providerSdk?.symbols ?? new Map();
    const checksSymbols =
      user != null || providerSdk != null || ffiBindings.length > 0;
    const linkedArchivePath = cachedArchivePath ?? plan.runtimeArchivePath;
    let runtimeReferences: RuntimeReferences | undefined;
    const requests = adapters
      ? [...adapters.requests.slice(0, -1), ...plan.requests]
      : plan.requests;
    for (const [step, processRequest] of requests.entries()) {
      // A generated input edited while an earlier step ran must not reach
      // a later compile, the archive, or the link under the old snapshot.
      if (prepared != null) {
        // eslint-disable-next-line no-await-in-loop -- Steps are ordered.
        await requirePreparedGeneratedInputs(prepared, host);
      }
      // eslint-disable-next-line no-await-in-loop -- Check both SDK copies.
      if (providerSdk) await verifySdk(providerSdk, directory);
      // The approval file and the approved instances are observed again
      // before the first C tool reads anything.
      // eslint-disable-next-line no-await-in-loop -- Only the first step.
      if (step === 0) await user?.approval?.recheck();
      // The last request links the archive that the others produced.
      if (checksSymbols && step === requests.length - 1) {
        if (linkedArchivePath == null)
          throw new Error("The native build plan names no runtime archive.");
        // eslint-disable-next-line no-await-in-loop -- Precedes the link.
        runtimeReferences = await checkRuntimeArchive(
          target,
          linkedArchivePath,
          sdkSymbols,
          ffiBindings,
        );
        if (user && adapters)
          // eslint-disable-next-line no-await-in-loop -- Before the link.
          runtimeReferences = await checkAdapters(
            user,
            target,
            adapters.runtimeArchivePath!,
            runtimeReferences,
          );
      }
      // eslint-disable-next-line no-await-in-loop -- Native steps are ordered.
      const attempt = await observeProcess(host, processRequest);
      if ("failure" in attempt) {
        return processStartDiagnostic(
          sourceId,
          `The native toolchain for target '${target.name}'`,
          attempt,
        );
      }
      const observation = attempt;
      if (observation.exitStatus !== 0) {
        return diagnosticResult(
          hostDiagnostic(
            sourceId,
            `The native toolchain for target '${target.name}' failed ` +
              `(exit ${observation.exitStatus}).`,
          ),
        );
      }
    }
    // Every artifact this build produced, whether it is published under the
    // prepared key or only executed here, has to come from the pinned
    // compiler and the recorded generated inputs, so the last recheck
    // covers the whole build rather than only the publication branch below.
    if (prepared != null) {
      await requirePinnedToolchain(prepared, host);
      await requirePreparedGeneratedInputs(prepared, host);
    }
    if (providerSdk) await verifySdk(providerSdk, directory);
    if (runtimeReferences != null) {
      nativeSymbols = await checkLinkedSymbols(
        target,
        plan.executablePath,
        sdkSymbols,
        ffiBindings,
        runtimeReferences,
      );
      if (user) {
        nativeSymbols = await userProviders(
          user,
          target,
          plan.executablePath,
          nativeSymbols,
        );
        // Nothing is published or run when the linker chose a provider
        // other than the approved one.
        user.approval?.linked(nativeSymbols);
      }
    }
    if (
      publishArchivePath != null &&
      plan.runtimeArchivePath != null &&
      cache != null
    ) {
      try {
        await cache.publishFile(plan.runtimeArchivePath, publishArchivePath);
      } catch {
        // The completed build remains usable when optional publication fails.
      }
    }
  } finally {
    await releaseCacheLock(cacheLock);
  }
  if (executablePath == null) {
    return diagnosticResult(
      hostDiagnostic(sourceId, "The native executable is unavailable."),
    );
  }
  if (publication != null) {
    await publication.publisher.publish(
      executablePath,
      publication.destination,
    );
    return {
      exitStatus: 0,
      stderr: "",
      stdout: "",
      ...includePropertiesWhen(() => nativeSymbols && { nativeSymbols }),
    };
  }
  if (providerSdk) await checkSdkEnvironment(host, execution?.environment);
  const attempt = await observeProcess(host, {
    ...execution,
    args: execution?.args ?? options.programArgs ?? [],
    command: executablePath,
    cwd: directory,
  });
  if ("failure" in attempt) {
    return processStartDiagnostic(sourceId, "The native executable", attempt);
  }
  const observation = attempt;
  return {
    executed: true,
    exitStatus: observation.exitStatus,
    stderr: observation.stderr,
    stdout: observation.stdout,
    ...includePropertiesWhen(() => nativeSymbols && { nativeSymbols }),
    ...includePropertiesWhen(() => {
      if (observation.stdoutBytes == null) return undefined;
      return { stdoutBytes: observation.stdoutBytes };
    }),
    ...includePropertiesWhen(() => {
      if (observation.stderrBytes == null) return undefined;
      return { stderrBytes: observation.stderrBytes };
    }),
  };
}

function selectExecutionTarget(
  host: CompilerHost,
  requested: TargetName | undefined,
  sourceId: string,
):
  | { readonly diagnostic: Diagnostic }
  | { readonly target: TargetDescription } {
  const executionHost = host.executionHost;
  if (executionHost == null) {
    return {
      diagnostic: hostDiagnostic(
        sourceId,
        "The execution host did not report its operating system and " +
          "architecture.",
      ),
    };
  }
  const target =
    requested == null
      ? targetForExecutionHost(executionHost)
      : describeTarget(requested);
  if (target == null) {
    return {
      diagnostic: hostDiagnostic(
        sourceId,
        `Native execution is unsupported on ` +
          `${executionHost.operatingSystem}/${executionHost.architecture}.`,
      ),
    };
  }
  if (!canExecuteTarget(executionHost, target)) {
    return {
      diagnostic: hostDiagnostic(
        sourceId,
        `Target '${target.name}' cannot execute on ` +
          `${executionHost.operatingSystem}/${executionHost.architecture}.`,
      ),
    };
  }
  return { target };
}

/**
 * Compile and execute using an embedder-selected toolchain (PATH Zig by
 * default). The executable instead dispatches directly to executeCliInvocation.
 */
export async function runNativeCli(
  request: CliRequest,
  host?: CompilerHost,
  toolchain: NativeToolchain = defaultComponents.toolchain,
  publisher?: ExecutablePublisher,
  composition?: NativeRuntimeComposition,
): Promise<CliResult> {
  host ??= defaultNodeHost();
  const parsed = parseCliRequest(request);
  if (parsed.kind === "result") return parsed.value;
  return executeCliInvocation(
    parsed.value,
    request,
    host,
    toolchain,
    publisher,
    composition,
  );
}

/**
 * Runtime selection made by a trusted composer rather than by a command-line
 * option. The runtime replaces the default for one invocation, and a
 * prepared runtime must have been derived from that same runtime; a
 * mismatch raises `PreparedNativeRuntimeMismatchError` before linking.
 */
export interface NativeRuntimeComposition {
  /** A local directory containing project inputs installed by a host. */
  readonly projectRootUrl?: string;
  /**
   * Admit `--ffi FILE`, the experimental root-project preview. The published
   * command sets it. An embedder that does not set it refuses the option.
   */
  readonly experimentalUserFfi?: boolean;
  /**
   * Also admit bindings that installed packages declare, each under the
   * approval file of the root project. It has no effect unless
   * `experimentalUserFfi` is set too. The published command sets both.
   */
  readonly experimentalPackageFfi?: boolean;
  /**
   * Receives a line about the build that is neither a failure nor output of
   * the program, before any tool starts. So far the only such line names an
   * approval of a package binding that the build did not use.
   */
  readonly reportNote?: (note: string) => void;
  /**
   * Receives what module discovery observed, on success and on failure. An
   * invocation that discovers no modules does not call it.
   */
  readonly observeModuleResolution?: (trace: ModuleResolutionTrace) => void;
  readonly preparedRuntime?: PreparedNativeRuntime;
  readonly runtime?: RuntimeInputProvider;
}

/** Execute typed command values, acquiring pinned Zig unless injected. */
export async function executeCliInvocation(
  invocation: CliInvocation,
  request: CliRequest,
  host: CompilerHost = defaultNodeHost(),
  toolchain?: NativeToolchain,
  publisher: ExecutablePublisher = createExecutablePublisher(),
  composition: NativeRuntimeComposition = {},
): Promise<CliResult> {
  // The selections are read once, so a caller that changes its object
  // later cannot drop the runtime this invocation guarded imports for.
  const {
    experimentalPackageFfi: admitsPackages = false,
    observeModuleResolution: observeTrace,
    preparedRuntime,
    reportNote,
    runtime: composedRuntime,
  } = composition;
  // One registration serves both the import guard and the linked runtime,
  // so a provider that changes between calls cannot split them.
  const runtimeInput = snapshotRuntimeInput(
    (composedRuntime ?? defaultComponents.runtime).getRuntimeInput(),
  );
  const manifest = invocation.ffi;
  if (manifest != null && !composition.experimentalUserFfi)
    return closedFfi(invocation.sourceId);
  if (invocation.mode === "dump-ffi" && !admitsPackages)
    return closedFfi(invocation.sourceId, "--dump-ffi");
  let user: UserBuild | undefined;
  const invalid = invocationDiagnostic(
    invocation,
    request.sourceId ?? invocation.sourceId,
  );
  if (invalid != null) return diagnosticResult(invalid);
  if (invocation.command === "run") validateNativeExecution(request.execution);
  const parsed = { value: invocation };
  const sourceId = request.sourceId ?? parsed.value.sourceId;
  const selected =
    parsed.value.mode === "execute"
      ? parsed.value.command === "build" && parsed.value.target != null
        ? { target: describeTarget(parsed.value.target) }
        : selectExecutionTarget(host, parsed.value.target, sourceId)
      : parsed.value.target != null
        ? { target: describeTarget(parsed.value.target) }
        : undefined;
  if (selected != null && "diagnostic" in selected) {
    return diagnosticResult(selected.diagnostic);
  }
  let entrySource = request.source;
  const guardInputs = runtimeInput.generatedInputs?.some(
    (input) => input.kind !== "private-entry",
  );
  if (guardInputs) {
    const entryError = await checkPrivateCliInput(
      host,
      runtimeInput,
      invocation.sourceId,
      entrySource == null
        ? (text) => {
            entrySource = text;
          }
        : undefined,
    );
    if (entryError) return diagnosticResult(entryError);
  }
  let publication: NativeWorkflowOptions["publication"];
  if (parsed.value.command === "build" && parsed.value.mode === "execute") {
    let destination = parsed.value.output ?? parsed.value.sourceId;
    try {
      const sourcePath = /^file:/iu.test(parsed.value.sourceId)
        ? fileURLToPath(parsed.value.sourceId)
        : parsed.value.sourceId;
      const name = basename(sourcePath, extname(sourcePath));
      const suffix =
        parsed.value.target == null ? "" : `-${parsed.value.target}`;
      destination = parsed.value.output ?? `${name}${suffix}`;
      publication = {
        destination: await publisher.inspect(destination, [
          parsed.value.sourceId,
        ]),
        publisher,
      };
    } catch (error) {
      return diagnosticResult(
        hostDiagnostic(
          sourceId,
          `Destination '${destination}' was refused: ${error}`,
        ),
      );
    }
  }
  const files = openModuleFiles(
    host,
    runtimeInput.abiVersion,
    invocation.extraConditions,
    composition.projectRootUrl,
  );
  // Supplied bytes keep the format of the file they stand in for.
  // Identify both inputs before a Script can skip discovery.
  const openInput = async (
    path: string,
    supplied: string | undefined,
    verified: string | undefined,
  ): Promise<EntryFile | EntryRefusal> => {
    if (supplied == null) return await files.readEntry(path, verified);
    const opened = suppliedEntry(supplied);
    if (!readsLocalFiles(host)) return opened;
    const identity = await files.identifyEntry(path);
    if ("diagnostics" in identity) return identity;
    return { ...opened, identity };
  };
  let entry: EntryFile;
  try {
    if (manifest != null) {
      entrySource = await readUserEntry(host, invocation.sourceId);
      if (entrySource == null)
        return diagnosticResult({
          ...hostDiagnostic(
            sourceId,
            "Cannot verify the FFI entry against its module identity.",
          ),
          code: "OSEO3002",
        });
    }
    const opened = await openInput(
      parsed.value.sourceId,
      request.source,
      entrySource,
    );
    if ("diagnostics" in opened)
      return moduleDiagnosticResult(opened.diagnostics);
    entry = opened;
  } catch {
    return diagnosticResult(
      hostDiagnostic(sourceId, "The source file could not be read."),
    );
  }
  const { source } = entry;
  const build: CliModuleBuild = {
    entry,
    files,
    host,
    observeTrace,
    runtime: runtimeInput,
    sourcePath: parsed.value.sourceId,
  };
  let mir: MirProgram | NativeUnits;
  const sourcePaths = [parsed.value.sourceId];
  const moduleGoal =
    parsed.value.module ||
    isModuleSource(entry, sourceId, parsed.value.sourceId);
  if (
    manifest != null &&
    (!moduleGoal ||
      request.source != null ||
      composedRuntime != null ||
      parsed.value.script != null)
  ) {
    return diagnosticResult({
      ...hostDiagnostic(
        sourceId,
        "The --ffi option requires a file module and the default runtime.",
      ),
      code: "OSEO3002",
    });
  }
  if (moduleGoal && parsed.value.test262Host) {
    return diagnosticResult(
      hostDiagnostic(
        sourceId,
        "The --test262-host option applies only to Scripts.",
      ),
    );
  }
  if (parsed.value.test262NonBlocking && !parsed.value.test262Host) {
    return diagnosticResult(
      hostDiagnostic(
        sourceId,
        "The --test262-non-blocking option requires --test262-host.",
      ),
    );
  }
  if (!moduleGoal && parsed.value.script != null) {
    return diagnosticResult(hostDiagnostic(sourceId, scriptModuleOnly));
  }
  let script: CliPreludeScript | undefined;
  if (parsed.value.script != null) {
    const scriptId = parsed.value.script;
    let preludeSource = request.scriptSource;
    if (guardInputs) {
      const error = await checkPrivateCliInput(
        host,
        runtimeInput,
        scriptId,
        preludeSource == null
          ? (text) => {
              preludeSource = text;
            }
          : undefined,
      );
      if (error) return diagnosticResult(error);
    }
    try {
      const opened = await openInput(
        scriptId,
        request.scriptSource,
        preludeSource,
      );
      if ("diagnostics" in opened)
        return moduleDiagnosticResult(opened.diagnostics);
      if (opened.identity?.installed)
        return diagnosticResult(
          hostDiagnostic(
            scriptId,
            "An installed entry requires the Module goal.",
          ),
        );
      if (opened.identity != null)
        files.recordScriptGoal?.(opened.identity.canonicalId);
      script = { source: opened.source, sourceId: scriptId };
    } catch {
      return diagnosticResult(
        hostDiagnostic(scriptId, "The Script file could not be read."),
      );
    }
  }
  if (moduleGoal) {
    try {
      let ffi: UserFfi | undefined;
      if (manifest != null) {
        const target =
          selected?.target ??
          (host.executionHost && targetForExecutionHost(host.executionHost));
        if (!target) throw new Error("Unsupported FFI host target.");
        ffi = await registerUserFfi(
          manifest,
          runtimeInput,
          target,
          invocation.zig != null ? zigToolchain : (toolchain ?? zigToolchain),
          invocation.buildConfiguration ??
            (invocation.command === "build" && invocation.mode === "execute"
              ? "optimized"
              : "checked"),
          publication?.destination.path,
          admitsPackages,
        );
        if (admitsPackages) ffi = withPackageFfi(ffi, runtimeInput);
        sourcePaths.push(...ffi.inputs);
      }
      const compiled = await compileCliModuleGraph(
        build,
        parsed.value.specialization,
        parsed.value.unhandledRejectionPolicy,
        script,
        ffi,
        parsed.value.mode === "dump-ffi",
      );
      if ("diagnostics" in compiled) {
        return moduleDiagnosticResult(compiled.diagnostics);
      }
      if ("review" in compiled)
        return { exitStatus: 0, stderr: "", stdout: compiled.review };
      user = compiled.user?.units.length ? compiled.user : undefined;
      mir = compiled.mir;
      sourcePaths.push(...compiled.sourcePaths);
      if (script != null) sourcePaths.push(script.sourceId);
      if (parsed.value.mode !== "execute") {
        // An emission is never linked, so nothing could compare the
        // provider that an approval names.
        if (user?.approval) return diagnosticResult(user.approval.emission);
        const emitted = emitCliMir(parsed.value.mode, mir);
        if (ffi && user && parsed.value.mode === "emit-c")
          await writeAdapters(ffi.root, user);
        return emitted;
      }
      for (const note of user?.approval?.unused ?? []) reportNote?.(note);
    } catch (error) {
      if (manifest == null) throw error;
      if (error instanceof RegistrationError)
        return diagnosticResult(error.diagnostic);
      return diagnosticResult({
        ...hostDiagnostic(manifest, hostFailureReason(error)),
        code: "OSEO3002",
      });
    }
  } else {
    const discovered = await discoverCliScriptRequests(build, sourceId);
    if ("diagnostics" in discovered) {
      return moduleDiagnosticResult(discovered.diagnostics);
    }
    sourcePaths.push(
      ...(discovered.requests?.closure.modules ?? [])
        .filter((node) => node.moduleKind !== "builtin")
        .map((node) => node.canonicalId),
    );
    if (parsed.value.mode !== "execute") {
      return compileCliSource(
        parsed.value.mode,
        source,
        sourceId,
        parsed.value.specialization,
        parsed.value.test262Host,
        !parsed.value.test262NonBlocking,
        parsed.value.unhandledRejectionPolicy,
        discovered.requests,
      );
    }
    const compiled = compileSource(
      defaultComponents.frontend,
      {
        source,
        sourceId,
      },
      {
        mainAgentCanBlock: !parsed.value.test262NonBlocking,
        specialization: parsed.value.specialization,
        test262Host: parsed.value.test262Host,
        unhandledRejectionPolicy: parsed.value.unhandledRejectionPolicy,
      },
      discovered.requests,
    );
    const refused = scriptDiagnosticResult(
      compiled.diagnostics,
      discovered.requests,
    );
    if (refused != null) return refused;
    if (compiled.mir == null) {
      return diagnosticResult(
        hostDiagnostic(sourceId, "The compiler did not produce MIR."),
      );
    }
    // Each agent program is a generated unit of its own, linked beside
    // the main program whose table names its entry.
    mir = parsed.value.test262Host
      ? {
          prebuiltObjectPaths: [],
          sources: [compiled.mir, ...(compiled.agents ?? [])].map((program) =>
            defaultComponents.backend.emit(program),
          ),
        }
      : compiled.mir;
  }
  if (publication != null) {
    try {
      const inspected = await publisher.inspect(
        publication.destination.path,
        sourcePaths,
      );
      const before = publication.destination.existing;
      if (
        inspected.existing?.device !== before?.device ||
        inspected.existing?.inode !== before?.inode
      ) {
        throw new Error("The destination changed during graph compilation.");
      }
      publication = { ...publication, destination: inspected };
    } catch (error) {
      return diagnosticResult(
        hostDiagnostic(
          sourceId,
          `Destination '${publication.destination.path}' was refused: ${error}`,
        ),
      );
    }
  }
  let directory: string;
  try {
    directory = await host.makeTemporaryDirectory("oseo-cli-");
  } catch {
    return diagnosticResult(
      hostDiagnostic(
        sourceId,
        "The native temporary directory could not be created.",
      ),
    );
  }
  let result: CliResult;
  let mismatch: PreparedNativeRuntimeMismatchError | undefined;
  try {
    if (selected == null) {
      throw new Error("The native execution target is unavailable.");
    }
    if (toolchain == null || parsed.value.zig != null) {
      toolchain = zigToolchainAt(
        await resolveZigExecutable(parsed.value.zig, (status) => {
          process.stderr.write(`${status}\n`);
        }),
      );
    }
    result = await executeNativeWorkflow(
      host,
      sourceId,
      directory,
      mir,
      selected.target,
      parsed.value.runtimeArchiveReuse,
      toolchain,
      preparedRuntime,
      {
        runtime: { getRuntimeInput: () => user?.runtime ?? runtimeInput },
        ...(user && { user }),
        buildConfiguration:
          parsed.value.buildConfiguration ??
          (parsed.value.command === "build" ? "optimized" : "checked"),
        ...includePropertiesWhen(() =>
          publication == null ? undefined : { publication },
        ),
        ...includePropertiesWhen(() =>
          parsed.value.command !== "run"
            ? undefined
            : (user?.runtime ?? runtimeInput).providerSdk
              ? {
                  execution: request.execution ?? {},
                  programArgs: parsed.value.programArgs,
                }
              : {
                  execution: {
                    ...request.execution,
                    args: request.execution?.args ?? parsed.value.programArgs,
                  },
                },
        ),
      },
    );
  } catch (error) {
    // A composer's prepared runtime that does not match is its own error,
    // as it is for runNativeUnits, not a diagnostic about the source.
    if (error instanceof PreparedNativeRuntimeMismatchError) mismatch = error;
    result = diagnosticResult(
      error instanceof RegistrationError
        ? error.diagnostic
        : hostDiagnostic(
            sourceId,
            `The native host workflow failed: ${hostFailureReason(error)}`,
          ),
    );
  }
  try {
    await host.remove(directory);
  } catch {
    if (mismatch != null) throw mismatch;
    const cleanup = diagnosticResult(
      hostDiagnostic(
        sourceId,
        "The native temporary directory could not be removed.",
      ),
    );
    return { ...cleanup, stderr: result.stderr + cleanup.stderr };
  }
  if (mismatch != null) throw mismatch;
  return result;
}

/** Pre-emitted units for native composition, with no JavaScript compilation. */
export interface NativeUnits {
  readonly sources: readonly EmittedNativeSource[];
  readonly prebuiltObjectPaths: readonly string[];
}

/**
 * Execute trusted generated units through the ordinary native host workflow.
 * The composing caller owns admission, emission, and prebuilt object lifetime.
 * It may also supply a `preparedRuntime` from `prepareNativeRuntime` so that
 * this execution reuses one process-wide runtime read, identity probe, and
 * archive key; a prepared runtime that does not match this execution's inputs
 * raises `PreparedNativeRuntimeMismatchError` after the temporary directory is
 * removed, and is never used. A `runtimeProvider` replaces the default
 * runtime for this execution only; it is how a trusted composer, such as a
 * test, links a runtime with generated private units.
 */
export async function runNativeUnits(
  units: NativeUnits,
  sourceId: string,
  host: CompilerHost,
  toolchain: NativeToolchain,
  archiveReuse: "enabled" | "disabled" = "enabled",
  preparedRuntime?: PreparedNativeRuntime,
  buildConfiguration: NativeBuildConfiguration = toolchain.buildConfiguration ??
    "checked",
  execution?: NativeExecutionOptions,
  runtimeProvider?: RuntimeInputProvider,
): Promise<CliResult> {
  validateNativeExecution(execution);
  const selected = selectExecutionTarget(host, undefined, sourceId);
  if ("diagnostic" in selected) return diagnosticResult(selected.diagnostic);
  let directory: string;
  try {
    directory = await host.makeTemporaryDirectory("oseo-cli-");
  } catch {
    return diagnosticResult(
      hostDiagnostic(
        sourceId,
        "The native temporary directory could not be created.",
      ),
    );
  }
  let result: CliResult;
  let mismatch: PreparedNativeRuntimeMismatchError | undefined;
  try {
    result = await executeNativeWorkflow(
      host,
      sourceId,
      directory,
      units,
      selected.target,
      archiveReuse,
      toolchain,
      preparedRuntime,
      {
        buildConfiguration,
        ...includePropertiesWhen(() =>
          execution == null ? undefined : { execution },
        ),
        ...includePropertiesWhen(() =>
          runtimeProvider == null ? undefined : { runtime: runtimeProvider },
        ),
      },
    );
  } catch (error) {
    if (error instanceof PreparedNativeRuntimeMismatchError) mismatch = error;
    result = diagnosticResult(
      hostDiagnostic(
        sourceId,
        error instanceof NativeSymbolError
          ? error.message
          : "The native host workflow failed.",
      ),
    );
  }
  try {
    await host.remove(directory);
  } catch {
    if (mismatch != null) throw mismatch;
    return diagnosticResult(
      hostDiagnostic(
        sourceId,
        "The native temporary directory could not be removed.",
      ),
    );
  }
  if (mismatch != null) throw mismatch;
  return result;
}
