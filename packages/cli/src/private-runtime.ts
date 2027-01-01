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

import { emitFfiAdapter, emitPrivateRuntimeEntry } from "@oseo/backend-c";
import type {
  CompilerHost,
  FfiCapabilityRefusal,
  FfiScalarBits,
  GeneratedRuntimeInput,
  PrivateRuntimeEntry,
  PrivateFfiEntry,
  MirProgram,
  Diagnostic,
  RegisteredFfiModule,
  FfiHeaderEntry,
  PrivateIntrinsicRegistration,
  PrivateFfiAdapter,
  RegisteredFfiCapability,
  RuntimeInput,
  SourceFrontend,
  TargetName,
} from "@oseo/compiler";
import {
  admitsFfiBinding,
  admitsLeaseIntrinsic,
  buildModuleGraph,
  checkFfiCapabilities,
  ffiCapabilitiesFor,
  ffiCapabilityNativeInputs,
  ffiCapabilityRecord,
  resolveFfiHeader,
  compilePrivateFfiEntry,
  compileSource,
  createFfiModuleLoader,
  ffiAdapterName,
  findPrivateIntrinsic,
  findPrivateIntrinsicModule,
  privateIntrinsicModuleLabel,
  privateIntrinsicRegistrations,
  trustsPrivateIntrinsicImporter,
} from "@oseo/compiler";
import { fileModuleResolver } from "@oseo/host";
import {
  babelModuleFrontend,
  inspectPrivateFfiEntry,
  parseFfiDeclaration,
} from "@oseo/parser-babel";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { readRuntimeAsset } from "./cli-assets.ts";
import { emitFfiCapabilityDeclarations } from "./ffi-capability-emitters.ts";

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

/**
 * Headers of the authorized private modules, with each module's label. They
 * are staged, keyed, and rechecked with the entries that consume them.
 */
export function privateIntrinsicHeaders(
  registration: PrivateIntrinsicRegistration | undefined,
): ReadonlyMap<string, string> {
  return new Map(
    privateIntrinsicRegistrations(registration).flatMap(({ canonicalId }) => {
      const module = findPrivateIntrinsicModule(canonicalId);
      return module == null
        ? []
        : [[module.header, privateIntrinsicModuleLabel(canonicalId)] as const];
    }),
  );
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
  readonly kind: "source";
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

/**
 * Judge a runtime's capability registry against its own entries and assets.
 * Capabilities authenticate like private bindings: only a registered private
 * module entry can be trusted with one.
 */
export function ffiCapabilityRefusal(
  runtime: RuntimeInput,
): FfiCapabilityRefusal | undefined {
  const capabilities = runtime.ffiCapabilities ?? [];
  const entries = (runtime.generatedInputs ?? [])
    .filter((input) => input.kind === "private-ffi-entry")
    .map((input) => input.url.href);
  const refusal = checkFfiCapabilities(capabilities, {
    assets: runtime.assets,
    entries: new Set(entries),
  });
  if (refusal != null) return refusal;
  // One source can be generated under several symbols. Each unit would then
  // define the site's constant.
  const shared = capabilities.find(
    ({ capability, trustedEntries }) =>
      capability.kind === "hook" &&
      capability.contract != null &&
      entries.filter((entry) => entry === trustedEntries[0]).length > 1,
  );
  if (shared == null) return undefined;
  const { id } = shared;
  return {
    id,
    reason: `FFI capability ${id} hooks an entry that is generated twice.`,
  };
}

/** Return a runtime's capability registry, or refuse an invalid one. */
export function checkedFfiCapabilities(
  runtime: RuntimeInput,
): readonly RegisteredFfiCapability[] {
  const refusal = ffiCapabilityRefusal(runtime);
  if (refusal != null) {
    throw new GeneratedRuntimeInputError(
      refusal.id == null
        ? "oseo:ffi-capability"
        : `oseo:ffi-capability/${refusal.id}`,
      refusal.reason,
    );
  }
  return runtime.ffiCapabilities ?? [];
}

/**
 * Names of the runtime assets that the capabilities pin, checked first so
 * that a refused registry is reported before any of them is read.
 */
export function ffiCapabilityInputNames(
  runtime: RuntimeInput,
): ReadonlySet<string> {
  return new Set(
    checkedFfiCapabilities(runtime).flatMap(ffiCapabilityNativeInputs),
  );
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
    kind: "source",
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
  privateIntrinsicModule?: PrivateIntrinsicRegistration,
  leaseWidths: ReadonlySet<FfiScalarBits> = new Set(),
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
            entry.kind === "private-ffi-entry" &&
            (findPrivateIntrinsic(operation.target.name)?.module.id !==
              "oseo:private/lease" ||
              admitsLeaseIntrinsic(operation.target.name, leaseWidths)) &&
            trustsPrivateIntrinsicImporter(
              privateIntrinsicModule,
              findPrivateIntrinsic(operation.target.name)?.module.id,
              entry.url.href,
            )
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

/** Capture a private header as staged text and a size-aware local digest. */
export async function readPrivateIntrinsicHeader(
  host: CompilerHost,
  url: URL,
): ReturnType<typeof readGeneratedInput> {
  if (url.protocol === "file:") {
    return await readGeneratedInput(host, url.href, true);
  }
  const source = await readRuntimeAsset(host, url);
  return { source, inputDigest: await sha256Hex(source) };
}

/** Capture nested importer lists along with all generated input URLs. */
export function snapshotGeneratedInput(
  input: GeneratedRuntimeInput,
): GeneratedRuntimeInput {
  const url = new URL(input.url.href);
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
  privateIntrinsicModule: PrivateIntrinsicRegistration | undefined,
  grants: readonly RegisteredFfiCapability[],
  assets: RuntimeInput["assets"],
  abiVersion: string,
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
  const leaseWidths = new Set(
    grants.flatMap(({ capability }) =>
      capability.kind === "lease" ? [capability.width] : [],
    ),
  );
  const adapters = new Set(
    modules
      .filter((m) => m.trustedImporters.has(sourceId))
      .flatMap((m) =>
        m.declaration.bindings.flatMap(({ parameters }, i) =>
          parameters.every(
            (p) => p.kind !== "lease" || leaseWidths.has(p.width),
          )
            ? [ffiAdapterName(m.abiVersion, m.moduleIndex, i)]
            : [],
        ),
      ),
  );
  let declarations: string;
  try {
    declarations = emitFfiCapabilityDeclarations(compiled.mir, grants, assets, {
      symbol: entry.symbol,
      parameterCount: compiled.mir.functions[0]?.parameterCount ?? 0,
      abiVersion,
      leaseWidths,
    });
  } catch (error) {
    throw new GeneratedRuntimeInputError(
      sourceId,
      error instanceof Error ? error.message : String(error),
    );
  }
  return (
    declarations +
    emitCheckedPrivateEntry(
      entry,
      compiled.mir,
      digest,
      adapters,
      privateIntrinsicModule,
      leaseWidths,
    )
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
  const modules = new Map<
    GeneratedRuntimeInput,
    RegisteredFfiModule & { readonly header: FfiHeaderEntry }
  >();
  const names = new Set(runtime.assets.map((a) => a.name.toLowerCase()));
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
  const authorized = new Set<string>();
  let intrinsicProvenance = "";
  for (const registration of privateIntrinsicRegistrations(
    privateIntrinsicModule,
  )) {
    const { canonicalId, trustedImporters } = registration;
    const module = findPrivateIntrinsicModule(canonicalId);
    if (
      module == null ||
      authorized.has(canonicalId) ||
      !trustedImporters.every((id) => entries.has(id))
    ) {
      throw new GeneratedRuntimeInputError(
        canonicalId,
        "Invalid private intrinsic registration.",
      );
    }
    authorized.add(canonicalId);
    const label = privateIntrinsicModuleLabel(canonicalId);
    if (
      !runtime.assets.some(
        (asset) => asset.kind === "header" && asset.name === module.header,
      )
    ) {
      throw new GeneratedRuntimeInputError(
        canonicalId,
        `The private ${label} header is unregistered.`,
      );
    }
    // eslint-disable-next-line no-await-in-loop -- Records keep their order.
    const digest = await sha256Hex(
      JSON.stringify([
        canonicalId,
        trustedImporters,
        bundled.get(module.header)?.inputDigest,
      ]),
    );
    intrinsicProvenance += `; private ${label} registration sha256 ${digest}`;
  }
  const capabilities = checkedFfiCapabilities(runtime);
  // Each record carries the registration and the digests of its native
  // inputs, so changing a layout, a site, a trusted entry, or an input
  // changes the unit of every entry the capability trusts.
  const capabilityDigests = new Map(
    await Promise.all(
      capabilities.map(
        async (registration) =>
          [
            registration.id,
            await sha256Hex(
              JSON.stringify([
                ffiCapabilityRecord(registration),
                ffiCapabilityNativeInputs(registration).map(
                  (name) => bundled.get(name)?.inputDigest ?? null,
                ),
              ]),
            ),
          ] as const,
      ),
    ),
  );
  const capabilityProvenance = (entry: string): string =>
    ffiCapabilitiesFor(capabilities, entry)
      .map(
        ({ id }) =>
          `; ffi capability ${id} registration sha256 ` +
          capabilityDigests.get(id),
      )
      .join("");
  for (const input of inputs) {
    const location = input.url.href;
    const fail = (reason: string): never => {
      throw new GeneratedRuntimeInputError(location, reason);
    };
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
    const header = resolveFfiHeader(target, input, runtime.assets);
    if (!header) return fail("Unregistered FFI target header or provider.");
    const parsed = parseFfiDeclaration(
      { sourceId: location, source },
      header.typedefs,
    );
    if (!parsed.declaration) return refuseDiagnostic(parsed.diagnostics[0]!);
    if (
      parsed.declaration.header !== input.logicalHeader ||
      !parsed.declaration.bindings.every((b) => admitsFfiBinding(header, b))
    ) {
      fail("Unregistered FFI target header, provider, or prototype.");
    }
    modules.set(input, {
      header,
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
        input.kind === "private-entry"
          ? privateRuntimeEntryGenerator
          : input.kind === "private-ffi-entry"
            ? privateFfiEntryGenerator
            : privateFfiAdapterGenerator;
      if (input.kind === "ffi-adapter") {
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
        const module = modules.get(input)!;
        const emitted = emitFfiAdapter(
          module,
          new Map([[input.logicalHeader, module.header.include]]),
          module.header.featureMacros,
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
          ffiCapabilitiesFor(capabilities, input.url.href),
          runtime.assets,
          runtime.abiVersion,
        );
        contents =
          `/* ${generator}${intrinsicProvenance}` +
          `${capabilityProvenance(input.url.href)} */\n${contents}`;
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
        kind: "source",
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
