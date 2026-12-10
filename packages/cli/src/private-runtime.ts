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
  emitFfiAdapter,
  emitPrivateRuntimeEntry,
  emitPrivateUriScan,
  privateUriScanMapping,
} from "@oseo/backend-c";
import type {
  CompilerHost,
  GeneratedRuntimeInput,
  PrivateRuntimeEntry,
  PrivateFfiEntry,
  MirProgram,
  Diagnostic,
  RegisteredFfiModule,
  RegisteredPrivateIntrinsicModule,
  PrivateFfiAdapter,
  RuntimeInput,
  PrivateUriScanInput,
  SourceFrontend,
  TargetName,
} from "@oseo/compiler";
import {
  buildModuleGraph,
  compilePrivateFfiEntry,
  compileSource,
  createFfiModuleLoader,
  createPrivateUriScanRegistry,
  ffiAdapterName,
  isPrivateStringIntrinsic,
  privateStringModuleId,
} from "@oseo/compiler";
import { fileModuleResolver } from "@oseo/host";
import {
  babelModuleFrontend,
  inspectPrivateFfiEntry,
  parseFfiDeclaration,
} from "@oseo/parser-babel";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * Versioned name of the private entry generator. It is written into every
 * generated unit, so changing the generator's contract changes the bytes
 * the runtime archive key covers even when the emitted body does not.
 */
export const privateRuntimeEntryGenerator = "oseo-private-runtime-entry/3";

/** Module entry provenance also identifies the source-reading policy. */
export const privateFfiEntryGenerator = "oseo-private-ffi/3";

/** Provenance of a generated FFI adapter. */
export const privateFfiAdapterGenerator = "oseo-private-ffi/1";

/** Header staged and rechecked with the entries that consume it. */
export const privateStringHeaderName = "runtime_private_string.h";

/** The single URI scan include and its private C dependencies. */
export const privateUriScanHeaderName = "runtime_uri_scan.generated.h";
export const privateUriScanConsumer = "runtime_uri.c";
export const privateUriScanInternalHeader = "runtime_internal.h";
export const privateUriScanHeaders: readonly string[] = Object.freeze([
  privateUriScanInternalHeader,
  "oseo_runtime.h",
  privateStringHeaderName,
]);
export const privateUriScanGenerator = "oseo-private-uri-scan/1";
export const privateUriScanSelectionPoint = "#include <string.h>\n";
export const privateUriScanSelection: string =
  privateUriScanSelectionPoint + "#define OSEO_PRIVATE_URI_SCAN 1\n";

const uriScanInputs = new WeakMap<PrivateUriScanInput, string>();

function isRegisteredUriScan(input: PrivateUriScanInput): boolean {
  return uriScanInputs.get(input) === input.url.href;
}

/** Authorize the private include from a trusted composition site. */
export function registerPrivateUriScanInput(
  url: URL,
  sourceDigest: string,
  consumerDigest: string,
  headerDigest: string,
): PrivateUriScanInput {
  const input: PrivateUriScanInput = Object.freeze({
    kind: "private-uri-scan",
    name: privateUriScanHeaderName,
    url: new URL(url.href),
    sourceDigest,
    consumerDigest,
    headerDigest,
  });
  uriScanInputs.set(input, input.url.href);
  return input;
}

/**
 * Where one generated runtime unit came from. `inputDigest` is the SHA-256
 * hex digest of the input's byte size and text, as `readGeneratedInput`
 * derives it, and `digest` is that of the generated C.
 * `compiler` names the compiler host that ran the generator; the generated
 * bytes do not depend on it.
 */
export interface GeneratedRuntimeProvenance {
  readonly compiler: string;
  readonly digest: string;
  readonly generator: string;
  readonly inputDigest: string;
  readonly inputLocation: string;
  readonly target: TargetName;
}

/**
 * The asset a generated input occupies, known before generation. A prepared
 * runtime compares these against the active runtime's own, so every field
 * that can change the generated unit is part of the descriptor.
 */
export interface GeneratedAssetDescriptor {
  readonly input: GeneratedRuntimeInput;
  readonly kind: "header" | "source";
  readonly location: string;
  readonly name: string;
}

/** One generated unit with the text that will be staged and keyed. */
export interface GeneratedRuntimeAsset extends GeneratedAssetDescriptor {
  readonly contents: string;
  readonly provenance: GeneratedRuntimeProvenance;
}

/** A generator refusal reported against the generator input. */
export class GeneratedRuntimeInputError extends Error {
  readonly location: string;
  readonly diagnostic?: Diagnostic;
  constructor(location: string, reason: string, diagnostic?: Diagnostic) {
    super(reason);
    if (diagnostic) this.diagnostic = diagnostic;
    this.name = "GeneratedRuntimeInputError";
    this.location = location;
  }
}

/** Describe the generated assets a runtime input registers, in order. */
export function describeGeneratedAssets(
  runtime: RuntimeInput,
): readonly GeneratedAssetDescriptor[] {
  return describeGeneratedInputs(runtime.generatedInputs ?? []);
}

function describeGeneratedInputs(
  inputs: readonly GeneratedRuntimeInput[],
): readonly GeneratedAssetDescriptor[] {
  return inputs.map((input) => ({
    input,
    kind: input.kind === "private-uri-scan" ? "header" : "source",
    location: input.url.href,
    name: input.name,
  }));
}

/**
 * Compare two generated inputs field by field. The URL is compared by its
 * serialization so that a caller cannot alias a different object.
 */
export function sameGeneratedInput(
  left: GeneratedRuntimeInput,
  right: GeneratedRuntimeInput,
): boolean {
  if (
    left.name !== right.name ||
    left.url.href !== right.url.href ||
    left.kind !== right.kind
  )
    return false;
  if (left.kind === "private-uri-scan" || right.kind === "private-uri-scan") {
    return (
      left.kind === "private-uri-scan" &&
      right.kind === "private-uri-scan" &&
      isRegisteredUriScan(left) &&
      isRegisteredUriScan(right) &&
      left.sourceDigest === right.sourceDigest &&
      left.consumerDigest === right.consumerDigest &&
      left.headerDigest === right.headerDigest
    );
  }
  if (left.kind === "ffi-adapter" && right.kind === "ffi-adapter") {
    return (
      left.moduleIndex === right.moduleIndex &&
      left.header === right.header &&
      left.logicalHeader === right.logicalHeader &&
      left.provider === right.provider &&
      left.trustedEntries.length === right.trustedEntries.length &&
      left.trustedEntries.every(
        (id, index) => id === right.trustedEntries[index],
      )
    );
  }
  return (
    left.kind !== "ffi-adapter" &&
    right.kind !== "ffi-adapter" &&
    left.symbol === right.symbol &&
    left.exportName === right.exportName &&
    (left.kind !== "private-ffi-entry" ||
      (right.kind === "private-ffi-entry" &&
        left.specialization === right.specialization))
  );
}

/** SHA-256 hex digest of UTF-8 text. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Wrapper symbols live under their own prefix so that they cannot collide
 * with a runtime API name such as `oseo_private_get`.
 */
const privateEntrySymbol = /^oseo_private_entry_[a-z0-9_]+$/u;

function compilerHostName(): string {
  // Deno's process compatibility layer reports its own version here.
  const deno = process.versions.deno;
  return deno == null ? `Node.js ${process.versions.node}` : `Deno ${deno}`;
}

/**
 * Compile one private entry's source text to its runtime unit. Admission is
 * deliberately narrow: a strict Script whose only statement declares the
 * registered function, which neither creates functions nor reaches any
 * binding outside its own parameters and locals. Global bindings, closures,
 * generators, and async functions need a dispatcher and environment the
 * runtime does not yet give a private unit, so they are refused here.
 */
export function generatePrivateRuntimeEntry(
  frontend: SourceFrontend,
  entry: PrivateRuntimeEntry,
  source: string,
  inputDigest: string,
): string {
  const location = entry.url.href;
  const refuse = (reason: string): never => {
    throw new GeneratedRuntimeInputError(location, reason);
  };
  // A leading hyphen would reach the C compiler as an option.
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]*\.c$/u.test(entry.name)) {
    refuse("A private runtime entry needs a portable C file name.");
  }
  if (!privateEntrySymbol.test(entry.symbol)) {
    refuse(
      "A private runtime entry symbol must start with oseo_private_entry_.",
    );
  }
  // The host decodes input as UTF-8 and replaces malformed bytes with
  // U+FFFD, so two different byte sequences could decode to one text and
  // share a digest. An entry must therefore be well-formed and free of it.
  if (source.includes("\uFFFD")) {
    refuse("A private runtime entry must be UTF-8 text without U+FFFD.");
  }
  const compiled = compileSource(frontend, { source, sourceId: location });
  const diagnostic = compiled.diagnostics[0];
  if (diagnostic != null) refuse(diagnostic.message);
  const syntax = compiled.syntax;
  const mir = compiled.mir;
  if (syntax == null || mir == null) {
    return refuse("The private runtime entry did not compile.");
  }
  const [declaration, ...others] = syntax.body;
  if (
    declaration == null ||
    others.length > 0 ||
    declaration.kind !== "function" ||
    declaration.name !== entry.exportName
  ) {
    refuse(
      "A private runtime entry must declare only the function " +
        `'${entry.exportName}'.`,
    );
  }
  return emitCheckedPrivateEntry(entry, mir, inputDigest);
}

/** Keep private units independent of user dispatch and global storage. */
export function emitCheckedPrivateEntry(
  entry: PrivateRuntimeEntry | PrivateFfiEntry,
  mir: MirProgram,
  inputDigest: string,
  allowedAdapters: ReadonlySet<string> = new Set(),
  privateIntrinsicModule?: RegisteredPrivateIntrinsicModule,
): string {
  const refuse = (reason: string): never => {
    throw new GeneratedRuntimeInputError(entry.url.href, reason);
  };
  const [fn, ...nested] = mir.functions;
  if (fn == null || nested.length > 0) {
    refuse("A private runtime entry cannot create functions.");
  }
  if (fn?.strict !== true) {
    refuse("A private runtime entry must be strict code.");
  }
  if (
    fn?.generator === true ||
    fn?.asyncFunction === true ||
    fn?.asyncGenerator === true
  ) {
    refuse("A private runtime entry must be an ordinary function.");
  }
  if (fn?.argumentsBindingId != null || fn?.derivedThisBindingId != null) {
    refuse("A private runtime entry cannot use an arguments object.");
  }
  const owned = new Set([
    ...(fn?.parameters ?? []).map((parameter) => parameter.bindingId),
    ...(fn?.localBindingIds ?? []),
  ]);
  // A call whose target is not a dynamic value names a host or
  // intrinsic function directly, without a binding, such as an unshadowed
  // console.log or setTimeout. It is a global access as much as a binding
  // read is, so it is refused for the same reason.
  const escapes = (fn?.blocks ?? []).some((block) =>
    block.operations.some(
      (operation) =>
        (operation.bindingId != null && !owned.has(operation.bindingId)) ||
        (operation.target != null &&
          operation.target.kind !== "dynamic" &&
          !(
            operation.target.kind === "internal-ffi" &&
            allowedAdapters.has(operation.target.adapter)
          ) &&
          !(
            operation.target.kind === "private-intrinsic" &&
            isPrivateStringIntrinsic(operation.target.name) &&
            entry.kind === "private-ffi-entry" &&
            privateIntrinsicModule?.canonicalId === privateStringModuleId &&
            privateIntrinsicModule.trustedImporters.includes(entry.url.href)
          )),
    ),
  );
  if (escapes) {
    refuse(
      "A private runtime entry may use only its own parameters and locals.",
    );
  }
  return emitPrivateRuntimeEntry(mir, {
    provenance:
      `${privateRuntimeEntryGenerator}; entry ${entry.exportName}; ` +
      `input sha256 ${inputDigest}`,
    symbol: entry.symbol,
  });
}

/**
 * Read one generated input and derive its digest. Hosts decode text before
 * returning it, and a decoder may drop a leading byte order mark, so the
 * digest covers the file's byte size as well as its text: a BOM-only edit
 * changes the size even when the text is the same. Inputs are therefore
 * local files whose size the host can report.
 */
export async function readGeneratedInput(
  host: CompilerHost,
  location: string,
  stable = false,
): Promise<{ readonly inputDigest: string; readonly source: string }> {
  const url = new URL(location);
  if (url.protocol !== "file:") {
    throw new GeneratedRuntimeInputError(
      location,
      "A private runtime entry must be a local file.",
    );
  }
  if (host.describeFile == null) {
    throw new GeneratedRuntimeInputError(
      location,
      "The compiler host cannot describe the private runtime entry.",
    );
  }
  let source: string;
  let size: number | undefined;
  try {
    const path = fileURLToPath(url);
    const before = stable ? await host.describeFile(path) : undefined;
    source = await host.readTextFile(url);
    const after = await host.describeFile(path);
    if (
      stable &&
      (!before ||
        !after ||
        before.device !== after.device ||
        before.inode !== after.inode ||
        before.size !== after.size ||
        before.realPath !== after.realPath ||
        before.modifiedAtMilliseconds !== after.modifiedAtMilliseconds ||
        before.changedAtMilliseconds !== after.changedAtMilliseconds ||
        source.includes("\uFFFD"))
    ) {
      throw new Error("Unstable or malformed input.");
    }
    size = after?.size;
  } catch {
    throw new GeneratedRuntimeInputError(
      location,
      "The private runtime entry could not be read.",
    );
  }
  if (size == null) {
    throw new GeneratedRuntimeInputError(
      location,
      "The private runtime entry could not be read.",
    );
  }
  return { inputDigest: await sha256Hex(`${size}\n${source}`), source };
}

/** Capture the private header as staged text and a size-aware local digest. */
export async function readPrivateStringHeader(
  host: CompilerHost,
  url: URL,
): ReturnType<typeof readGeneratedInput> {
  if (url.protocol === "file:") {
    return await readGeneratedInput(host, url.href, true);
  }
  const source = await host.readTextFile(url);
  return { source, inputDigest: await sha256Hex(source) };
}

/** Capture nested importer lists along with all generated input URLs. */
export function snapshotGeneratedInput(
  input: GeneratedRuntimeInput,
): GeneratedRuntimeInput {
  const url = new URL(input.url.href);
  if (input.kind === "private-uri-scan" && isRegisteredUriScan(input)) {
    return registerPrivateUriScanInput(
      url,
      input.sourceDigest,
      input.consumerDigest,
      input.headerDigest,
    );
  }
  if (input.kind === "ffi-adapter") {
    return Object.freeze({
      ...input,
      url,
      trustedEntries: Object.freeze([...input.trustedEntries]),
    });
  }
  return Object.freeze({ ...input, url });
}

interface GeneratedInputText {
  readonly source: string;
  readonly inputDigest: string;
}

/** Bind the consumer's staged headers in their fixed registration order. */
export async function privateUriScanHeaderDigest(
  headers: readonly string[],
): Promise<string> {
  return await sha256Hex(JSON.stringify(headers));
}

async function generateUriScan(
  input: PrivateUriScanInput,
  { source, inputDigest }: GeneratedInputText,
  bundled: ReadonlyMap<string, GeneratedInputText>,
): Promise<string> {
  const consumer = bundled.get(privateUriScanConsumer);
  const headers = privateUriScanHeaders.flatMap((name) => {
    const header = bundled.get(name);
    return header == null ? [] : [header];
  });
  if (
    consumer == null ||
    headers.length !== privateUriScanHeaders.length ||
    !consumer.source.includes(privateUriScanSelection) ||
    !consumer.source.includes(`#include "${privateUriScanHeaderName}"\n`) ||
    (await sha256Hex(consumer.source)) !== input.consumerDigest ||
    (await privateUriScanHeaderDigest(headers.map((h) => h.source))) !==
      input.headerDigest
  ) {
    throw new GeneratedRuntimeInputError(
      input.url.href,
      "Missing or stale C inputs for the private URI scan.",
    );
  }
  const sourceId = input.url.href;
  const registry = createPrivateUriScanRegistry(babelModuleFrontend, {
    canonicalId: sourceId,
    sourceDigest: input.sourceDigest,
  });
  const loaded = await registry.buildGraph({ source, sourceId });
  if (!loaded.graph) return refuseDiagnostic(loaded.diagnostics[0]!);
  const checked = compilePrivateFfiEntry(loaded.graph, [], new Map());
  if (!checked.uriScan) return refuseDiagnostic(checked.diagnostics[0]!);
  const registrationDigest = await sha256Hex(
    JSON.stringify([
      privateUriScanMapping,
      checked.uriScan.registration,
      inputDigest,
      consumer.inputDigest,
      headers.map((h) => h.inputDigest),
    ]),
  );
  return (
    `/* ${privateUriScanGenerator}; registration sha256\n` +
    `   ${registrationDigest} */\n${emitPrivateUriScan(checked.uriScan)}`
  );
}

/** Canonical virtual sibling of a registered declaration. */
export function ffiVirtualId(input: PrivateFfiAdapter): string {
  if (!input.url.href.endsWith(".ffi.d.ts")) {
    throw new GeneratedRuntimeInputError(
      input.url.href,
      "Invalid FFI declaration URL.",
    );
  }
  return input.url.href.slice(0, -5) + ".js";
}

function refuseDiagnostic(diagnostic: Diagnostic): never {
  const { line, column } = diagnostic.range.start;
  throw new GeneratedRuntimeInputError(
    diagnostic.sourceId,
    `${line}:${column}: ${diagnostic.message}`,
    diagnostic,
  );
}

async function generatePrivateModule(
  entry: PrivateFfiEntry,
  source: string,
  digest: string,
  modules: readonly RegisteredFfiModule[],
  privateIntrinsicModule: RegisteredPrivateIntrinsicModule | undefined,
): Promise<string> {
  const sourceId = entry.url.href;
  const admission = inspectPrivateFfiEntry(
    { source, sourceId },
    entry.exportName,
  );
  if (admission.diagnostics[0]) refuseDiagnostic(admission.diagnostics[0]);
  const record = {
    diagnostics: [],
    source: { source, sourceId, sourceHash: digest },
  };
  const loader = createFfiModuleLoader(
    new Map([[sourceId, record]]),
    modules,
    privateIntrinsicModule,
  );
  const loaded = await buildModuleGraph(
    babelModuleFrontend,
    loader,
    fileModuleResolver,
    sourceId,
  );
  if (!loaded.graph) return refuseDiagnostic(loaded.diagnostics[0]!);
  const compiled = compilePrivateFfiEntry(
    loaded.graph,
    modules,
    admission.calls,
    {
      privateIntrinsicModule,
      specialization: entry.specialization,
    },
  );
  if (!compiled.mir) return refuseDiagnostic(compiled.diagnostics[0]!);
  const adapters = new Set(
    modules
      .filter((m) => m.trustedImporters.has(sourceId))
      .flatMap((m) =>
        m.declaration.bindings.map((_, i) =>
          ffiAdapterName(m.abiVersion, m.moduleIndex, i),
        ),
      ),
  );
  return emitCheckedPrivateEntry(
    entry,
    compiled.mir,
    digest,
    adapters,
    privateIntrinsicModule,
  );
}

/** Compile all generated members against a single closed registration. */
export async function generateRuntimeAssets(
  host: CompilerHost,
  frontend: SourceFrontend,
  runtime: RuntimeInput,
  target: TargetName,
  bundled: ReadonlyMap<string, GeneratedInputText>,
): Promise<readonly GeneratedRuntimeAsset[]> {
  const inputs = runtime.generatedInputs ?? [];
  const compiler = compilerHostName();
  const modules = new Map<GeneratedRuntimeInput, RegisteredFfiModule>();
  const names = new Set(runtime.assets.map((a) => a.name.toLowerCase()));
  if (names.has(privateUriScanHeaderName)) {
    throw new GeneratedRuntimeInputError(
      runtime.assets.find(
        (a) => a.name.toLowerCase() === privateUriScanHeaderName,
      )!.url.href,
      "The generated URI scan header name is reserved.",
    );
  }
  if (
    inputs.some((i) => i.kind !== "private-entry") &&
    names.size !== runtime.assets.length
  ) {
    throw new GeneratedRuntimeInputError(
      inputs[0]!.url.href,
      "Duplicate runtime asset name.",
    );
  }
  const symbols = new Set<string>();
  const declarationUrls = new Set<string>();
  const entries = new Set(
    inputs
      .filter((i) => i.kind === "private-ffi-entry")
      .map((input) => input.url.href),
  );
  const privateIntrinsicModule = runtime.privateIntrinsicModule;
  if (privateIntrinsicModule != null) {
    if (
      privateIntrinsicModule.canonicalId !== privateStringModuleId ||
      !privateIntrinsicModule.trustedImporters.every((id) => entries.has(id))
    ) {
      throw new GeneratedRuntimeInputError(
        privateStringModuleId,
        "Invalid private intrinsic registration.",
      );
    }
    if (
      !runtime.assets.some(
        (asset) =>
          asset.kind === "header" && asset.name === privateStringHeaderName,
      )
    ) {
      throw new GeneratedRuntimeInputError(
        privateStringModuleId,
        "The private string header is unregistered.",
      );
    }
  }
  const intrinsicDigest =
    privateIntrinsicModule == null
      ? undefined
      : await sha256Hex(
          JSON.stringify([
            privateIntrinsicModule.canonicalId,
            privateIntrinsicModule.trustedImporters,
            bundled.get(privateStringHeaderName)?.inputDigest,
          ]),
        );
  for (const input of inputs) {
    const location = input.url.href;
    const fail = (reason: string): never => {
      throw new GeneratedRuntimeInputError(location, reason);
    };
    if (input.kind === "private-uri-scan") {
      if (
        !isRegisteredUriScan(input) ||
        input.name !== privateUriScanHeaderName ||
        inputs.length !== 1 ||
        privateIntrinsicModule != null ||
        !runtime.assets.some(
          (asset) =>
            asset.kind === "source" && asset.name === privateUriScanConsumer,
        ) ||
        !privateUriScanHeaders.every((name) =>
          runtime.assets.some(
            (asset) => asset.kind === "header" && asset.name === name,
          ),
        )
      ) {
        fail("Invalid private URI scan registration.");
      }
      names.add(input.name);
      continue;
    }
    if (
      !/^[A-Za-z0-9_][A-Za-z0-9_-]*\.c$/u.test(input.name) ||
      names.has(input.name.toLowerCase())
    )
      fail("Invalid or duplicate generated asset name.");
    names.add(input.name.toLowerCase());
    if (input.kind === "ffi-adapter") {
      if (declarationUrls.has(location))
        fail("FFI declaration registered twice.");
      declarationUrls.add(location);
    } else {
      if (symbols.has(input.symbol))
        fail(
          `The private runtime entry symbol ${input.symbol} ` +
            "is registered twice.",
        );
      symbols.add(input.symbol);
      if (!privateEntrySymbol.test(input.symbol))
        fail("Invalid private entry symbol.");
    }
  }
  const records = await Promise.all(
    inputs.map(async (input) => {
      const { source, inputDigest } = await readGeneratedInput(
        host,
        input.url.href,
        input.kind !== "private-entry",
      );
      return { input, source, inputDigest };
    }),
  );
  for (const { input, source, inputDigest } of records) {
    if (input.kind !== "ffi-adapter") continue;
    const location = input.url.href;
    const fail = (reason: string): never => {
      throw new GeneratedRuntimeInputError(location, reason);
    };
    const canonicalId = ffiVirtualId(input);
    if (
      !host.describeFile ||
      // eslint-disable-next-line no-await-in-loop -- Check in order.
      (await host.describeFile(fileURLToPath(canonicalId)))
    ) {
      fail(
        "A real module occupies the virtual FFI identity or cannot be checked.",
      );
    }
    if (
      !Number.isSafeInteger(input.moduleIndex) ||
      input.moduleIndex < 0 ||
      input.name !== `internal_ffi_${input.moduleIndex}.c` ||
      !input.trustedEntries.every((id) => entries.has(id))
    ) {
      fail("Invalid private FFI registration.");
    }
    const parsed = parseFfiDeclaration({ sourceId: location, source });
    if (!parsed.declaration) return refuseDiagnostic(parsed.diagnostics[0]!);
    const system = input.provider == null;
    if (
      parsed.declaration.header !== input.logicalHeader ||
      !/^[A-Za-z0-9_]+\.h$/u.test(input.header) ||
      (system &&
        (input.header !== "string.h" ||
          parsed.declaration.bindings.some((b) => b.symbol !== "memcmp"))) ||
      (system &&
        runtime.assets.some((a) => a.name.toLowerCase() === "string.h")) ||
      (!system &&
        (input.header === "string.h" ||
          !runtime.assets.some(
            (a) => a.kind === "header" && a.name === input.header,
          ) ||
          !runtime.assets.some(
            (a) => a.kind === "source" && a.name === input.provider,
          )))
    ) {
      fail("Unregistered FFI target header or provider.");
    }
    modules.set(input, {
      declaration: parsed.declaration,
      canonicalId,
      moduleIndex: input.moduleIndex,
      abiVersion: runtime.abiVersion,
      trustedImporters: new Set(input.trustedEntries),
      sourceHash: inputDigest,
    });
  }
  const registered = [...modules.values()];
  if (registered.length) {
    try {
      createFfiModuleLoader(new Map(), registered);
    } catch (error) {
      throw new GeneratedRuntimeInputError(
        registered[0]!.canonicalId,
        error instanceof Error ? error.message : "Invalid FFI registration.",
      );
    }
  }
  return await Promise.all(
    records.map(async ({ input, inputDigest, source }) => {
      let contents: string;
      const generator =
        input.kind === "private-uri-scan"
          ? privateUriScanGenerator
          : input.kind === "private-entry"
            ? privateRuntimeEntryGenerator
            : input.kind === "private-ffi-entry"
              ? privateFfiEntryGenerator
              : privateFfiAdapterGenerator;
      if (input.kind === "private-uri-scan") {
        contents = await generateUriScan(
          input,
          { source, inputDigest },
          bundled,
        );
      } else if (input.kind === "ffi-adapter") {
        const mapping = [
          input.moduleIndex,
          input.logicalHeader,
          input.header,
          input.provider,
          input.trustedEntries,
          bundled.get(input.header)?.inputDigest,
          input.provider == null
            ? null
            : bundled.get(input.provider)?.inputDigest,
        ];
        const digest = await sha256Hex(JSON.stringify([mapping, inputDigest]));
        const emitted = emitFfiAdapter(
          modules.get(input)!,
          new Map([[input.logicalHeader, input.header]]),
        );
        contents = [
          `/* ${generator}; input sha256 ${digest} */`,
          emitted.source,
        ].join("\n");
      } else if (input.kind === "private-ffi-entry") {
        contents = await generatePrivateModule(
          input,
          source,
          inputDigest,
          registered,
          privateIntrinsicModule,
        );
        const registration =
          intrinsicDigest == null
            ? ""
            : `; private string registration sha256 ${intrinsicDigest}`;
        contents = `/* ${generator}${registration} */\n${contents}`;
      } else {
        contents = generatePrivateRuntimeEntry(
          frontend,
          input,
          source,
          inputDigest,
        );
      }
      return {
        input,
        kind: input.kind === "private-uri-scan" ? "header" : "source",
        location: input.url.href,
        name: input.name,
        contents,
        provenance: {
          compiler,
          digest: await sha256Hex(contents),
          generator,
          inputDigest,
          inputLocation: input.url.href,
          target,
        },
      } satisfies GeneratedRuntimeAsset;
    }),
  );
}
