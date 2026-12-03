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

import { emitPrivateRuntimeEntry } from "@oseo/backend-c";
import type {
  CompilerHost,
  GeneratedRuntimeInput,
  PrivateRuntimeEntry,
  RuntimeInput,
  SourceFrontend,
  TargetName,
} from "@oseo/compiler";
import { compileSource } from "@oseo/compiler";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * Versioned name of the private entry generator. It is written into every
 * generated unit, so changing the generator's contract changes the bytes
 * the runtime archive key covers even when the emitted body does not.
 */
export const privateRuntimeEntryGenerator = "oseo-private-runtime-entry/1";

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
  constructor(location: string, reason: string) {
    super(reason);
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
  return (
    left.kind === right.kind &&
    left.name === right.name &&
    left.exportName === right.exportName &&
    left.symbol === right.symbol &&
    left.url.href === right.url.href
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
        (operation.target != null && operation.target.kind !== "dynamic"),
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
    source = await host.readTextFile(url);
    size = (await host.describeFile(fileURLToPath(url)))?.size;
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

/**
 * Read and generate every generated input of a runtime, in registration
 * order. Each input is read once; the generated text, its input digest,
 * and the archive key a caller derives all come from that one read.
 */
export async function generateRuntimeAssets(
  host: CompilerHost,
  frontend: SourceFrontend,
  inputs: readonly GeneratedRuntimeInput[],
  target: TargetName,
): Promise<readonly GeneratedRuntimeAsset[]> {
  const compiler = compilerHostName();
  const generated: GeneratedRuntimeAsset[] = [];
  const symbols = new Set<string>();
  for (const descriptor of describeGeneratedInputs(inputs)) {
    const { input } = descriptor;
    // Two archive members exporting one symbol would let the linker pick
    // either body, so a repeated symbol is refused before any read.
    if (symbols.has(input.symbol)) {
      throw new GeneratedRuntimeInputError(
        descriptor.location,
        `The private runtime entry symbol ${input.symbol} is registered twice.`,
      );
    }
    symbols.add(input.symbol);
    // eslint-disable-next-line no-await-in-loop -- Inputs settle in order.
    const { inputDigest, source } = await readGeneratedInput(
      host,
      descriptor.location,
    );
    const contents = generatePrivateRuntimeEntry(
      frontend,
      input,
      source,
      inputDigest,
    );
    generated.push({
      ...descriptor,
      contents,
      provenance: {
        compiler,
        // eslint-disable-next-line no-await-in-loop -- Inputs settle in order.
        digest: await sha256Hex(contents),
        generator: privateRuntimeEntryGenerator,
        inputDigest,
        inputLocation: descriptor.location,
        target,
      },
    });
  }
  return generated;
}
