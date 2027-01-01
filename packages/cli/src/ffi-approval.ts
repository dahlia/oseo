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
 * The approval record of installed-package FFI: its file format, its one
 * canonical spelling, and the comparison of an approved binding with what a
 * build observed. The module reads no file and runs no tool. It never
 * writes an approval and has no function that turns an observation into
 * one, so a failed check cannot approve anything.
 *
 * No command calls this module. The package preview stays closed until
 * graph enforcement and the preview's own unit land.
 */

import { createHash } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { TargetDescription, TargetName } from "@oseo/compiler";
import {
  isCanonicalPackageInstancePath,
  packageFfiIdentityDifference,
  readPackageFfiManifest,
  storedPackageFfiIdentityProblem,
  type PackageFfiIdentity,
  type PackageFfiIdentityField,
  type PackageFfiInstance,
} from "@oseo/host";
import { nativeLinkKind, type NativeLinkKind } from "./native-combinations.ts";
import type { PreparedProviderSdk } from "./native-inputs.ts";
import type { NativeSymbolProvider } from "./native-symbols.ts";

/**
 * The file that holds a project's approvals, in the root project's
 * directory. This is a proposal to the maintainer and the only place that
 * names the file: every function here takes bytes, not a path.
 */
export const ffiApprovalFileName = "oseo-ffi-approval.json";

/** The only format version that this reader accepts. */
export const ffiApprovalFormatVersion = 1;

/** The largest approval file that is read, in bytes. */
export const ffiApprovalSizeLimit: number = 4 * 1024 * 1024;

/**
 * Why an approval file, an observation, or a check was refused. Each rule
 * has its own reason, so a caller can name the rule and a test can tell a
 * missing check from a later one that refuses the same input.
 */
export type FfiApprovalRefusalReason =
  | "too-large"
  | "not-ascii"
  | "invalid-json"
  | "duplicate-key"
  | "missing-field"
  | "unknown-format-version"
  | "unknown-field"
  | "invalid-value"
  | "invalid-identity"
  | "invalid-declaration"
  | "invalid-version-range"
  | "unsorted"
  | "duplicate-package"
  | "confusable-path"
  | "duplicate-binding"
  | "duplicate-entry"
  | "self-wrapper"
  | "unknown-wrapper"
  | "unused-package"
  | "noncanonical"
  | "approval-outside-project"
  | "approval-inside-package"
  | "unlisted-declaration"
  | "unrepresentable-binding"
  | "sdk-target"
  | "ambiguous-symbol"
  | "unrepresentable-provider"
  | "uncovered-native-input"
  | "unversioned-sdk"
  | "invalid-observation"
  | "unapproved-instance"
  | "instance-moved"
  | "instance-changed"
  | "unapproved-binding"
  | "binding-changed"
  | "unapproved-wrapper-instance"
  | "wrapper-moved"
  | "wrapper-changed"
  | "unapproved-wrapper";

/**
 * One part of the approved tuple, as a diagnostic names it. A name with a
 * dot is a field of the `provider` or `nativeInputs` object.
 */
export type FfiApprovalField =
  | "instancePath"
  | "name"
  | "version"
  | "contentDigest"
  | "declaration"
  | "binding"
  | "target"
  | "provider.kind"
  | "provider.library"
  | "provider.archive"
  | "provider.member"
  | "linkKind"
  | "symbol"
  | "symbolVersion"
  | "nativeInputs.owner"
  | "nativeInputs.directory"
  | "nativeInputs.headers"
  | "nativeInputs.archives"
  | "nativeInputs.sdk"
  | "nativeInputs.versions"
  | "nativeInputs.deploymentDependencies"
  | "wrappers";

/** A refusal grants nothing and carries no value to copy into the file. */
export interface FfiApprovalRefusal {
  readonly kind: "refused";
  readonly reason: FfiApprovalRefusalReason;
  /**
   * The fields that differ, in the order of the format. It is empty for a
   * refusal of the file itself and of an observation.
   */
  readonly fields: readonly FfiApprovalField[];
  /** The line of the file that a refusal of the file concerns. */
  readonly line?: number;
  /**
   * Printable ASCII. A value from the file or from a package is quoted as
   * the canonical file spells it, so a reader can search the file for it.
   */
  readonly message: string;
}

/** Where the build takes a bound symbol from. */
export type FfiApprovedProvider =
  | {
      readonly kind: "system";
      /** The file name of the library, such as `libm.so.6`. */
      readonly library: string;
    }
  | {
      readonly kind: "sdk";
      /** The static archive that defines the symbol. */
      readonly archive: string;
      /** The archive member that defines the symbol. */
      readonly member: string;
    };

/** One header or archive, named as the SDK registration names it. */
export interface FfiApprovedFile {
  readonly name: string;
  /** 64 lowercase hexadecimal digits. */
  readonly sha256: string;
}

/** A half-open range of SDK versions: `atLeast` is in it, `below` is not. */
export interface FfiSdkVersionRange {
  readonly atLeast: string;
  readonly below: string;
}

/**
 * The files that a binding adds to the build. A system binding adds none.
 * An SDK inside the owning instance is approved by exact content. Any
 * other SDK belongs to the project, which pins its bytes in its own
 * registration, and is approved by name and version range.
 */
export type FfiApprovedNativeInputs =
  | null
  | {
      readonly owner: "package";
      /** The SDK directory relative to the instance, such as `./native`. */
      readonly directory: string;
      /** Headers in name order. */
      readonly headers: readonly FfiApprovedFile[];
      /** Archives in link order. */
      readonly archives: readonly FfiApprovedFile[];
      readonly deploymentDependencies: readonly string[];
    }
  | {
      readonly owner: "project";
      readonly sdk: string;
      readonly versions: FfiSdkVersionRange;
      readonly deploymentDependencies: readonly string[];
    };

/** One approved binding of one package instance for one target. */
export interface FfiApprovedBinding {
  /** The owner's `oseo.ffi` entry, such as `./native/counter.ffi.d.ts`. */
  readonly declaration: string;
  /** The exported name in the declaration. */
  readonly binding: string;
  readonly target: TargetName;
  readonly provider: FfiApprovedProvider;
  readonly linkKind: NativeLinkKind;
  /** The C symbol that the adapter calls. */
  readonly symbol: string;
  /** The ELF version of the symbol's definition, if it has one. */
  readonly symbolVersion: string | null;
  readonly nativeInputs: FfiApprovedNativeInputs;
  /**
   * Instance paths of the installed wrappers that may reach this binding.
   * Each names a package record of the same file.
   */
  readonly wrappers: readonly string[];
}

/** One instance: its locked identity and the bindings it owns. */
export interface FfiApprovedPackage extends PackageFfiIdentity {
  /** Empty for a package that is approved only as a wrapper. */
  readonly bindings: readonly FfiApprovedBinding[];
}

/** A parsed approval file. Every value in it passed the format's checks. */
export interface FfiApproval {
  readonly kind: "approval";
  /** Records in the order of the file, which is the canonical order. */
  readonly packages: readonly FfiApprovedPackage[];
  /** `sha256:` and the digest of the bytes that were parsed. */
  readonly digest: string;
}

/** What a build observed about native inputs, in the shape of the format. */
export type FfiObservedNativeInputs =
  | null
  | Extract<FfiApprovedNativeInputs, { readonly owner: "package" }>
  | {
      readonly owner: "project";
      readonly sdk: string;
      /** The one version that the project's registration states. */
      readonly version: string;
      readonly deploymentDependencies: readonly string[];
    };

/**
 * Everything about one binding that an approval covers, as one build
 * observed it. Only {@link observeFfiBinding} should create one.
 */
export interface FfiBindingObservation {
  readonly kind: "observed";
  readonly instance: PackageFfiIdentity;
  readonly declaration: string;
  readonly binding: string;
  readonly target: TargetName;
  readonly provider: FfiApprovedProvider;
  readonly linkKind: NativeLinkKind;
  readonly symbol: string;
  readonly symbolVersion: string | null;
  readonly nativeInputs: FfiObservedNativeInputs;
}

/** A match. It names the records that granted it and nothing else. */
export interface FfiApprovalGrant {
  readonly kind: "approved";
  readonly package: FfiApprovedPackage;
  readonly binding: FfiApprovedBinding;
  /** The wrapper's record, for a grant to a wrapper. */
  readonly wrapper?: FfiApprovedPackage;
}

class Problem extends Error {
  readonly reason: FfiApprovalRefusalReason;
  readonly line: number | undefined;
  constructor(
    reason: FfiApprovalRefusalReason,
    message: string,
    line?: number,
  ) {
    super(line == null ? message : `Line ${line}: ${message}`);
    this.reason = reason;
    this.line = line;
  }
}

function refuse(
  reason: FfiApprovalRefusalReason,
  message: string,
  named: readonly FfiApprovalField[] = [],
  line?: number,
): FfiApprovalRefusal {
  return {
    kind: "refused",
    reason,
    fields: named,
    ...(line != null && { line }),
    message,
  };
}

/** The most UTF-16 code units of one value that a message repeats. */
const quoteLimit = 256;

function escapeUnit(unit: number): string {
  return "\\u" + unit.toString(16).padStart(4, "0");
}

/**
 * Spell text as the canonical file does: printable ASCII, with every other
 * code unit as a `\u` escape. A character that could hide, reorder, or
 * imitate another one is therefore visible as its number.
 */
function ascii(value: string): string {
  let spelled = "";
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    spelled +=
      unit < 0x20 || unit > 0x7e
        ? escapeUnit(unit)
        : unit === 0x22 || unit === 0x5c
          ? "\\" + value[index]
          : value[index];
  }
  return spelled;
}

/** Quote an untrusted value for a message, and bound what it repeats. */
function quote(value: string): string {
  return value.length > quoteLimit
    ? `"${ascii(value.slice(0, quoteLimit))}" (truncated)`
    : `"${ascii(value)}"`;
}

/** Order by code point, which is also the order of the UTF-8 bytes. */
function compareText(left: string, right: string): number {
  const a = Array.from(left, (c) => c.codePointAt(0)!);
  const b = Array.from(right, (c) => c.codePointAt(0)!);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

const targets: readonly TargetName[] = [
  "linux-aarch64-musl",
  "linux-x86_64-gnu",
  "macos-aarch64",
];

const bindingName = /^[A-Za-z_$][A-Za-z0-9_$]{0,255}$/u;
const symbolName = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/u;
const symbolVersionName = /^[A-Za-z0-9_.]{1,255}$/u;
/** A file name without a separator, so no value is an absolute path. */
const fileName = /^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,254}$/u;
const headerName = /^[A-Za-z0-9_]{1,253}\.h$/u;
const archiveName = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}\.a$/u;
const sha256Digest = /^[0-9a-f]{64}$/u;
const sdkName = /^[A-Za-z0-9][A-Za-z0-9_.+]*(?:-[A-Za-z0-9_.+]+)*$/u;
const sdkVersion = /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){0,3}$/u;

/** The one version that no range holds: nothing is above it. */
const greatestVersion = Array.from({ length: 4 }, () => "999999999").join(".");

/** Whether a text is the version of an SDK that a range can hold. */
function isSdkVersion(version: string): boolean {
  return sdkVersion.test(version) && version !== greatestVersion;
}

/** The four components of an SDK version, with absent ones as zero. */
function versionComponents(version: string): readonly number[] | undefined {
  if (!sdkVersion.test(version)) return undefined;
  const parts = version.split(".").map(Number);
  while (parts.length < 4) parts.push(0);
  return parts;
}

function compareVersions(left: string, right: string): number {
  const a = versionComponents(left)!;
  const b = versionComponents(right)!;
  for (let index = 0; index < 4; index++) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return 0;
}

/**
 * Split the `id` of an SDK registration into the SDK's name and version at
 * its last hyphen, as in `openssl-3.2.1`. A version has one to four decimal
 * components and is below the greatest that the format can write, so that
 * a range can end above it. No host supplies a version for a directory of
 * headers and archives, so this label, which the project writes in its
 * registration, is the only source there is.
 */
export function ffiSdkVersion(
  id: string,
): { readonly name: string; readonly version: string } | undefined {
  const at = id.lastIndexOf("-");
  if (at < 0) return undefined;
  const name = id.slice(0, at);
  const version = id.slice(at + 1);
  return name.length <= 214 && sdkName.test(name) && isSdkVersion(version)
    ? { name, version }
    : undefined;
}

/** The longest declaration path that a record holds, in code units. */
const declarationPathLimit = 1024;

/**
 * Whether a package-relative path is one that an `oseo.ffi` entry may
 * have. The rules are those of the manifest reader, asked through a
 * manifest with this one entry, so the two can never disagree. The length
 * is asked first, so a longer path is never joined or parsed.
 */
function isDeclarationPath(path: string): boolean {
  if (path.length > declarationPathLimit) return false;
  const manifest = JSON.stringify({
    name: "x",
    version: "0.0.0",
    oseo: { ffi: [path] },
  });
  return (
    readPackageFfiManifest(new TextEncoder().encode(manifest)).kind ===
    "manifest"
  );
}

/**
 * A directory below an instance, spelled like a declaration's parent. The
 * instance directory itself is no SDK directory: it holds the manifest,
 * which is neither a header nor an archive.
 */
function isPackageDirectory(path: string): boolean {
  return (
    path.length > 2 &&
    path.length <= declarationPathLimit &&
    isDeclarationPath(path + "/x.ffi.d.ts")
  );
}

/**
 * One step of case folding, as far as the two case conversions give it.
 * {@link fold} takes two: the capital sharp s has no uppercase mapping of
 * its own, so the first step only makes it small and the second makes it
 * two letters.
 */
function caseless(letters: string): string {
  return letters.toUpperCase().toLowerCase();
}

/**
 * What a case-insensitive volume or a hurried reader might take a path
 * for. It is used only to refuse two records that could be confused. The
 * steps are those of Unicode's compatibility caseless match: decompose,
 * fold, decompose for compatibility, fold again, and decompose once more,
 * so that a mark which a case conversion moves or adds is put in order.
 */
function fold(path: string): string {
  return caseless(caseless(path.normalize("NFD")).normalize("NFKD")).normalize(
    "NFKD",
  );
}

interface Node {
  readonly line: number;
  readonly value:
    | null
    | boolean
    | number
    | string
    | readonly Node[]
    | ReadonlyMap<string, Node>;
}

const depthLimit = 16;
const escapes = new Map([
  ['"', '"'],
  ["\\", "\\"],
  ["/", "/"],
  ["b", "\b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
]);

/**
 * A JSON reader that keeps line numbers and refuses a repeated key. The
 * text is ASCII with line feeds as its only control character. It runs in
 * time linear in the text and never recurses past {@link depthLimit}.
 */
class Reader {
  readonly #text: string;
  #index = 0;
  #line = 1;

  constructor(source: string) {
    this.#text = source;
  }

  #fail(message: string): never {
    throw new Problem("invalid-json", message, this.#line);
  }

  #skip(): void {
    for (; this.#index < this.#text.length; this.#index++) {
      const character = this.#text[this.#index];
      if (character === "\n") this.#line++;
      else if (character !== " ") return;
    }
  }

  #string(): string {
    let value = "";
    for (this.#index++; ; this.#index++) {
      const character = this.#text[this.#index];
      if (character === undefined || character === "\n")
        this.#fail("A string does not end on its line.");
      if (character === '"') break;
      if (character !== "\\") {
        value += character;
        continue;
      }
      const escaped = this.#text[++this.#index] ?? "";
      if (escaped === "u") {
        const digits = this.#text.slice(this.#index + 1, this.#index + 5);
        if (!/^[0-9A-Fa-f]{4}$/u.test(digits))
          this.#fail("A \\u escape needs four hexadecimal digits.");
        value += String.fromCharCode(Number.parseInt(digits, 16));
        this.#index += 4;
      } else {
        const plain = escapes.get(escaped);
        if (plain == null) this.#fail("A string has an unknown escape.");
        value += plain;
      }
    }
    this.#index++;
    return value;
  }

  #value(depth: number): Node {
    if (depth > depthLimit) this.#fail("The values are nested too deeply.");
    this.#skip();
    const line = this.#line;
    const character = this.#text[this.#index];
    if (character === '"') return { line, value: this.#string() };
    if (character === "{") {
      const entries = new Map<string, Node>();
      this.#index++;
      this.#skip();
      if (this.#text[this.#index] === "}") {
        this.#index++;
        return { line, value: entries };
      }
      for (;;) {
        this.#skip();
        if (this.#text[this.#index] !== '"')
          this.#fail("Expected a field name.");
        const keyLine = this.#line;
        const key = this.#string();
        if (entries.has(key)) {
          throw new Problem(
            "duplicate-key",
            `The field ${quote(key)} occurs twice in one object.`,
            keyLine,
          );
        }
        this.#skip();
        if (this.#text[this.#index++] !== ":")
          this.#fail("Expected a colon after a field name.");
        entries.set(key, this.#value(depth + 1));
        this.#skip();
        const next = this.#text[this.#index++];
        if (next === "}") return { line, value: entries };
        if (next !== ",") this.#fail("Expected a comma or a closing brace.");
      }
    }
    if (character === "[") {
      const values: Node[] = [];
      this.#index++;
      this.#skip();
      if (this.#text[this.#index] === "]") {
        this.#index++;
        return { line, value: values };
      }
      for (;;) {
        values.push(this.#value(depth + 1));
        this.#skip();
        const next = this.#text[this.#index++];
        if (next === "]") return { line, value: values };
        if (next !== ",") this.#fail("Expected a comma or a closing bracket.");
      }
    }
    const literal = /(?:true|false|null)(?![A-Za-z0-9_])/uy;
    literal.lastIndex = this.#index;
    const word = literal.exec(this.#text)?.[0];
    if (word != null) {
      this.#index += word.length;
      return { line, value: word === "null" ? null : word === "true" };
    }
    const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/uy;
    number.lastIndex = this.#index;
    const digits = number.exec(this.#text)?.[0];
    if (digits == null) this.#fail("Expected a JSON value.");
    this.#index += digits.length;
    // A number has one spelling. Any other, such as 1.0 or a decimal that
    // only rounds to an integer, is no number that the format has.
    const value = Number(digits);
    return { line, value: String(value) === digits ? value : Number.NaN };
  }

  read(): Node {
    const node = this.#value(0);
    this.#skip();
    if (this.#index < this.#text.length)
      this.#fail("Text follows the end of the JSON value.");
    return node;
  }
}

function invalid(node: Node, what: string): never {
  throw new Problem("invalid-value", what, node.line);
}

/** An object with exactly these fields, in any order. */
function fields(
  node: Node,
  keys: readonly string[],
  what: string,
): ReadonlyMap<string, Node> {
  const { value } = node;
  if (!(value instanceof Map)) invalid(node, `${what} is not an object.`);
  for (const [key, entry] of value) {
    if (!keys.includes(key)) {
      throw new Problem(
        "unknown-field",
        `${what} has the unknown field ${quote(key)}.`,
        entry.line,
      );
    }
  }
  for (const key of keys) {
    if (!value.has(key)) {
      throw new Problem(
        "missing-field",
        `${what} has no field "${key}".`,
        node.line,
      );
    }
  }
  return value;
}

function isText(value: Node["value"]): value is string {
  return typeof value === "string";
}

function text(node: Node, what: string): string {
  if (!isText(node.value)) invalid(node, `${what} is not a string.`);
  return node.value;
}

function matching(node: Node, pattern: RegExp, what: string): string {
  const value = text(node, what);
  if (!pattern.test(value))
    invalid(node, `${what} ${quote(value)} is invalid.`);
  return value;
}

function list<T>(
  node: Node,
  what: string,
  item: (node: Node) => T,
): readonly T[] {
  if (!Array.isArray(node.value)) invalid(node, `${what} is not an array.`);
  return node.value.map(item);
}

/** Refuse an equal neighbor, then any neighbor that is out of order. */
function ascending<T>(
  values: readonly T[],
  nodes: readonly Node[],
  key: (item: T) => string,
  what: string,
  duplicate: FfiApprovalRefusalReason,
): void {
  for (let index = 1; index < values.length; index++) {
    const order = compareText(key(values[index - 1]!), key(values[index]!));
    if (order === 0) {
      throw new Problem(
        duplicate,
        `${what} ${quote(key(values[index]!))} occurs twice.`,
        nodes[index]!.line,
      );
    }
    if (order > 0) {
      throw new Problem(
        "unsorted",
        `${what} ${quote(key(values[index]!))} is out of order.`,
        nodes[index]!.line,
      );
    }
  }
}

function itemNodes(node: Node): readonly Node[] {
  return Array.isArray(node.value) ? node.value : [];
}

function fileEntry(pattern: RegExp, what: string) {
  return (node: Node): FfiApprovedFile => {
    const entry = fields(node, ["name", "sha256"], what);
    return {
      name: matching(entry.get("name")!, pattern, `${what} name`),
      sha256: matching(entry.get("sha256")!, sha256Digest, `${what} digest`),
    };
  };
}

function dependencies(node: Node): readonly string[] {
  const what = "A deployment dependency";
  const names = list(node, "The deployment dependencies", (entry) =>
    matching(entry, fileName, what),
  );
  ascending(names, itemNodes(node), (name) => name, what, "duplicate-entry");
  return names;
}

function nativeInputs(node: Node, kind: string): FfiApprovedNativeInputs {
  if (kind === "system") {
    if (node.value !== null)
      invalid(node, "A system binding has native inputs.");
    return null;
  }
  if (!(node.value instanceof Map))
    invalid(node, "The native inputs of an SDK binding are not an object.");
  const owner = node.value.get("owner");
  if (owner == null) {
    throw new Problem(
      "missing-field",
      'The native inputs have no field "owner".',
      node.line,
    );
  }
  if (owner.value === "package") {
    const inputs = fields(
      node,
      ["owner", "directory", "headers", "archives", "deploymentDependencies"],
      "The native inputs",
    );
    const directory = text(inputs.get("directory")!, "The SDK directory");
    if (!isPackageDirectory(directory)) {
      invalid(
        inputs.get("directory")!,
        `The SDK directory ${quote(directory)} is not a directory of the ` +
          "package.",
      );
    }
    const header = "An SDK header";
    const headers = list(
      inputs.get("headers")!,
      "The SDK headers",
      fileEntry(headerName, header),
    );
    ascending(
      headers,
      itemNodes(inputs.get("headers")!),
      (file) => file.name,
      header,
      "duplicate-entry",
    );
    const archive = "An SDK archive";
    const archives = list(
      inputs.get("archives")!,
      "The SDK archives",
      fileEntry(archiveName, archive),
    );
    // Archives keep their link order, so only a repeated name is refused.
    const seen = new Set<string>();
    for (const [index, file] of archives.entries()) {
      if (seen.has(file.name)) {
        throw new Problem(
          "duplicate-entry",
          `${archive} ${quote(file.name)} occurs twice.`,
          itemNodes(inputs.get("archives")!)[index]!.line,
        );
      }
      seen.add(file.name);
    }
    return {
      owner: "package",
      directory,
      headers,
      archives,
      deploymentDependencies: dependencies(
        inputs.get("deploymentDependencies")!,
      ),
    };
  }
  if (owner.value !== "project")
    invalid(owner, "The owner of the native inputs is unknown.");
  const inputs = fields(
    node,
    ["owner", "sdk", "versions", "deploymentDependencies"],
    "The native inputs",
  );
  const name = matching(inputs.get("sdk")!, sdkName, "The SDK name");
  if (name.length > 214) invalid(inputs.get("sdk")!, "The SDK name is long.");
  const range = fields(
    inputs.get("versions")!,
    ["atLeast", "below"],
    "The SDK version range",
  );
  const atLeast = matching(
    range.get("atLeast")!,
    sdkVersion,
    "The SDK version",
  );
  const below = matching(range.get("below")!, sdkVersion, "The SDK version");
  for (const end of ["atLeast", "below"]) {
    // One bound has one spelling: 1 and 1.0 are the same version.
    if (text(range.get(end)!, "The SDK version").endsWith(".0")) {
      invalid(range.get(end)!, "An SDK version ends in a zero component.");
    }
  }
  if (compareVersions(atLeast, below) >= 0) {
    throw new Problem(
      "invalid-version-range",
      `The SDK version range from ${quote(atLeast)} to below ` +
        `${quote(below)} holds no version.`,
      inputs.get("versions")!.line,
    );
  }
  return {
    owner: "project",
    sdk: name,
    versions: { atLeast, below },
    deploymentDependencies: dependencies(inputs.get("deploymentDependencies")!),
  };
}

function provider(node: Node): FfiApprovedProvider {
  if (!(node.value instanceof Map))
    invalid(node, "The provider is not an object.");
  const kind = node.value.get("kind");
  if (kind == null) {
    throw new Problem(
      "missing-field",
      'The provider has no field "kind".',
      node.line,
    );
  }
  if (kind.value === "system") {
    const entry = fields(node, ["kind", "library"], "The provider");
    return {
      kind: "system",
      library: matching(entry.get("library")!, fileName, "The library"),
    };
  }
  // A package cannot supply a runtime source, so "bundled" has no spelling.
  if (kind.value !== "sdk") invalid(kind, "The provider kind is unknown.");
  const entry = fields(node, ["kind", "archive", "member"], "The provider");
  return {
    kind: "sdk",
    archive: matching(entry.get("archive")!, archiveName, "The archive"),
    member: matching(entry.get("member")!, fileName, "The archive member"),
  };
}

const bindingFields = [
  "declaration",
  "binding",
  "target",
  "provider",
  "linkKind",
  "symbol",
  "symbolVersion",
  "nativeInputs",
  "wrappers",
];

function bindingKey(binding: {
  readonly declaration: string;
  readonly binding: string;
  readonly target: string;
}): string {
  // No field holds a line feed, so the joined key is unambiguous.
  return `${binding.declaration}\n${binding.binding}\n${binding.target}`;
}

function approvedBinding(node: Node): FfiApprovedBinding {
  const entry = fields(node, bindingFields, "A binding");
  const declaration = text(entry.get("declaration")!, "The declaration");
  if (!isDeclarationPath(declaration)) {
    throw new Problem(
      "invalid-declaration",
      `The declaration ${quote(declaration)} is not a valid oseo.ffi entry.`,
      entry.get("declaration")!.line,
    );
  }
  // The set is closed: no value stands for every target or for several.
  const targetName = text(entry.get("target")!, "The target");
  const target = targets.find((name) => name === targetName);
  if (target == null) {
    invalid(
      entry.get("target")!,
      `The target ${quote(targetName)} is unknown.`,
    );
  }
  const link = entry.get("linkKind")!;
  if (link.value !== "dynamic" && link.value !== "static")
    invalid(link, "The link kind is neither dynamic nor static.");
  const version = entry.get("symbolVersion")!;
  const source = provider(entry.get("provider")!);
  const wrapperNodes = entry.get("wrappers")!;
  const wrappers = list(wrapperNodes, "The wrappers", (wrapper) => {
    const path = text(wrapper, "A wrapper");
    if (path.length > 4096 || !isCanonicalPackageInstancePath(path)) {
      invalid(wrapper, `The wrapper ${quote(path)} is not an instance path.`);
    }
    return path;
  });
  ascending(
    wrappers,
    itemNodes(wrapperNodes),
    (path) => path,
    "The wrapper",
    "duplicate-entry",
  );
  return {
    declaration,
    binding: matching(entry.get("binding")!, bindingName, "The binding name"),
    target,
    provider: source,
    linkKind: link.value,
    symbol: matching(entry.get("symbol")!, symbolName, "The symbol"),
    symbolVersion:
      version.value === null
        ? null
        : matching(version, symbolVersionName, "The symbol version"),
    nativeInputs: nativeInputs(entry.get("nativeInputs")!, source.kind),
    wrappers,
  };
}

/** The field that each finding about a stored identity is about. */
const identityFields = new Map<string, PackageFfiIdentityField>([
  ["noncanonical-instance-path", "instancePath"],
  ["invalid-content-digest", "contentDigest"],
  ["invalid-name", "name"],
  ["invalid-version", "version"],
]);

function approvedPackage(node: Node): FfiApprovedPackage {
  const entry = fields(
    node,
    ["instancePath", "name", "version", "contentDigest", "bindings"],
    "A package record",
  );
  const identity: PackageFfiIdentity = {
    instancePath: text(entry.get("instancePath")!, "The instance path"),
    name: text(entry.get("name")!, "The package name"),
    version: text(entry.get("version")!, "The package version"),
    contentDigest: text(entry.get("contentDigest")!, "The content digest"),
  };
  // The stored spelling is checked and never repaired.
  const problem =
    identity.instancePath.length > 4096
      ? "noncanonical-instance-path"
      : storedPackageFfiIdentityProblem(identity)?.reason;
  if (problem != null) {
    const field = identityFields.get(problem) ?? "instancePath";
    throw new Problem(
      "invalid-identity",
      `The ${field} ${quote(identity[field])} of a package record is ` +
        "not a value that a build can observe.",
      entry.get(field)!.line,
    );
  }
  const bindingNodes = entry.get("bindings")!;
  const bindings = list(bindingNodes, "The bindings", approvedBinding);
  ascending(
    bindings,
    itemNodes(bindingNodes),
    bindingKey,
    "The binding",
    "duplicate-binding",
  );
  return { ...identity, bindings };
}

function plainFile(file: FfiApprovedFile) {
  return { name: file.name, sha256: file.sha256 };
}

function plainInputs(inputs: FfiApprovedNativeInputs) {
  if (inputs == null) return null;
  if (inputs.owner === "package") {
    return {
      owner: inputs.owner,
      directory: inputs.directory,
      headers: inputs.headers
        .toSorted((a, b) => compareText(a.name, b.name))
        .map(plainFile),
      archives: inputs.archives.map(plainFile),
      deploymentDependencies:
        inputs.deploymentDependencies.toSorted(compareText),
    };
  }
  return {
    owner: inputs.owner,
    sdk: inputs.sdk,
    versions: {
      atLeast: inputs.versions.atLeast,
      below: inputs.versions.below,
    },
    deploymentDependencies: inputs.deploymentDependencies.toSorted(compareText),
  };
}

/** The inputs of a binding as a build observed them, for a reviewer. */
function plainObservedInputs(inputs: FfiObservedNativeInputs) {
  if (inputs?.owner !== "project") return plainInputs(inputs);
  return {
    owner: inputs.owner,
    sdk: inputs.sdk,
    version: inputs.version,
    deploymentDependencies: inputs.deploymentDependencies.toSorted(compareText),
  };
}

function plainBinding<Inputs>(
  binding: Omit<FfiApprovedBinding, "nativeInputs" | "wrappers">,
  inputs: Inputs,
  wrappers: readonly string[],
) {
  return {
    declaration: binding.declaration,
    binding: binding.binding,
    target: binding.target,
    provider:
      binding.provider.kind === "system"
        ? { kind: binding.provider.kind, library: binding.provider.library }
        : {
            kind: binding.provider.kind,
            archive: binding.provider.archive,
            member: binding.provider.member,
          },
    linkKind: binding.linkKind,
    symbol: binding.symbol,
    symbolVersion: binding.symbolVersion,
    nativeInputs: inputs,
    wrappers: wrappers.toSorted(compareText),
  };
}

function plainPackage<Binding>(
  identity: PackageFfiIdentity,
  bindings: readonly Binding[],
) {
  return {
    instancePath: identity.instancePath,
    name: identity.name,
    version: identity.version,
    contentDigest: identity.contentDigest,
    bindings,
  };
}

/** Lay out a value as the file does, in printable ASCII. */
function layOut<Plain>(plain: Plain): string {
  // JSON.stringify() already escapes controls and lone surrogates.
  const json = JSON.stringify(plain, null, 2).replaceAll(
    /[^\n\u0020-\u007e]/gu,
    (character) =>
      Array.from({ length: character.length }, (_, index) =>
        escapeUnit(character.charCodeAt(index)),
      ).join(""),
  );
  return json + "\n";
}

/**
 * Write package records in the one spelling that
 * {@link parseFfiApproval} accepts: records by instance path, bindings by
 * declaration, name, and target, fields in a fixed order, two spaces of
 * indentation, line feeds, and printable ASCII with `\u` escapes for
 * everything else. Archives keep their link order. A change to one
 * approved fact therefore changes only the lines that state it.
 *
 * The function validates nothing. Its result is an approval only if a
 * person wrote the records.
 */
export function formatFfiApproval(
  packages: readonly FfiApprovedPackage[],
): string {
  return layOut({
    oseoFfiApproval: ffiApprovalFormatVersion,
    packages: packages
      .toSorted((a, b) => compareText(a.instancePath, b.instancePath))
      .map((entry) =>
        plainPackage(
          entry,
          entry.bindings
            .toSorted((a, b) => compareText(bindingKey(a), bindingKey(b)))
            .map((binding) =>
              plainBinding(
                binding,
                plainInputs(binding.nativeInputs),
                binding.wrappers,
              ),
            ),
        ),
      ),
  });
}

/** One binding that a build reaches, and the packages it reaches it through. */
export interface FfiReviewedBinding {
  readonly observed: FfiBindingObservation;
  /** Instance paths of the wrappers that the build found on the way. */
  readonly wrappers: readonly string[];
}

/** The text of a listing, for a person to review. */
export interface FfiReview {
  readonly kind: "review";
  readonly text: string;
}

/**
 * List what one build observed, for a person to review: each wrapper, and
 * each binding with its owner. A record is spelled as the approval file
 * spells it, so that no digest has to be computed or retyped.
 *
 * The result is not an approval and {@link parseFfiApproval} refuses it.
 * It names no format version, and an SDK of the project stands with the one
 * version observed, where an approval has the range that a person chooses.
 * Records that no approval file could hold together are refused as the
 * reader of that file refuses them.
 */
export function formatFfiReview(
  bindings: readonly FfiReviewedBinding[],
  wrappers: readonly PackageFfiIdentity[],
): FfiReview | FfiApprovalRefusal {
  const identities = new Map<string, PackageFfiIdentity>(
    [...wrappers, ...bindings.map(({ observed }) => observed.instance)].map(
      (identity) => [identity.instancePath, identity],
    ),
  );
  const packages = [...identities.values()].toSorted((a, b) =>
    compareText(a.instancePath, b.instancePath),
  );
  const owned = (identity: PackageFfiIdentity) =>
    bindings
      .filter(
        ({ observed }) =>
          observed.instance.instancePath === identity.instancePath,
      )
      .toSorted((a, b) =>
        compareText(bindingKey(a.observed), bindingKey(b.observed)),
      );
  if (packages.length > 0) {
    // A person can copy the records only if some file can hold them all, and
    // the reader decides that. Any range stands in for the one to choose.
    const held = parseFfiApproval(
      new TextEncoder().encode(
        formatFfiApproval(
          packages.map((identity) => ({
            ...identity,
            bindings: owned(identity).map(
              ({ observed, wrappers: through }) => ({
                declaration: observed.declaration,
                binding: observed.binding,
                target: observed.target,
                provider: observed.provider,
                linkKind: observed.linkKind,
                symbol: observed.symbol,
                symbolVersion: observed.symbolVersion,
                nativeInputs:
                  observed.nativeInputs?.owner === "project"
                    ? {
                        owner: "project",
                        sdk: observed.nativeInputs.sdk,
                        versions: { atLeast: "0", below: "1" },
                        deploymentDependencies:
                          observed.nativeInputs.deploymentDependencies,
                      }
                    : observed.nativeInputs,
                wrappers: through,
              }),
            ),
          })),
        ),
      ),
    );
    if (held.kind === "refused") return held;
  }
  const listing = layOut({
    observed: packages.map((identity) =>
      plainPackage(
        identity,
        owned(identity).map(({ observed, wrappers: through }) =>
          plainBinding(
            observed,
            plainObservedInputs(observed.nativeInputs),
            through,
          ),
        ),
      ),
    ),
  });
  return { kind: "review", text: listing };
}

function parse(bytes: Uint8Array): FfiApproval {
  if (bytes.length > ffiApprovalSizeLimit) {
    throw new Problem(
      "too-large",
      `The approval file holds ${bytes.length} bytes, more than ` +
        `${ffiApprovalSizeLimit}.`,
    );
  }
  let line = 1;
  for (const byte of bytes) {
    if (byte === 0x0a) line++;
    else if (byte < 0x20 || byte > 0x7e) {
      throw new Problem(
        "not-ascii",
        `The byte 0x${byte.toString(16).padStart(2, "0")} is neither ` +
          "printable ASCII nor a line feed.",
        line,
      );
    }
  }
  const source = new TextDecoder().decode(bytes);
  const root = new Reader(source).read();
  if (!(root.value instanceof Map))
    invalid(root, "The approval file is not a JSON object.");
  const version = root.value.get("oseoFfiApproval");
  if (version == null) {
    throw new Problem(
      "missing-field",
      'The approval file has no field "oseoFfiApproval".',
      root.line,
    );
  }
  // The version is read before any other field, so that a file of another
  // version is never judged by this version's fields. The size limit, the
  // rule about bytes and the JSON itself come first, and a later format
  // that changes them is refused for those.
  if (version.value !== ffiApprovalFormatVersion) {
    throw new Problem(
      "unknown-format-version",
      "The approval file does not have format version " +
        `${ffiApprovalFormatVersion}, the only one that this compiler reads.`,
      version.line,
    );
  }
  const top = fields(
    root,
    ["oseoFfiApproval", "packages"],
    "The approval file",
  );
  const packageNodes = top.get("packages")!;
  const packages = list(packageNodes, "The packages", approvedPackage);
  ascending(
    packages,
    itemNodes(packageNodes),
    (entry) => entry.instancePath,
    "The package record",
    "duplicate-package",
  );
  const folded = new Map<string, string>();
  for (const [index, entry] of packages.entries()) {
    const key = fold(entry.instancePath);
    const other = folded.get(key);
    if (other != null) {
      throw new Problem(
        "confusable-path",
        `The instance paths ${quote(other)} and ` +
          `${quote(entry.instancePath)} differ only in case or Unicode form.`,
        itemNodes(packageNodes)[index]!.line,
      );
    }
    folded.set(key, entry.instancePath);
  }
  const recorded = new Set(packages.map((entry) => entry.instancePath));
  const wrapping = new Set<string>();
  for (const [index, entry] of packages.entries()) {
    const { line: at } = itemNodes(packageNodes)[index]!;
    for (const binding of entry.bindings) {
      for (const wrapper of binding.wrappers) {
        if (wrapper === entry.instancePath) {
          throw new Problem(
            "self-wrapper",
            `The package ${quote(wrapper)} is listed as a wrapper of its ` +
              "own binding.",
            at,
          );
        }
        if (!recorded.has(wrapper)) {
          throw new Problem(
            "unknown-wrapper",
            `The wrapper ${quote(wrapper)} has no package record.`,
            at,
          );
        }
        wrapping.add(wrapper);
      }
    }
  }
  for (const [index, entry] of packages.entries()) {
    if (entry.bindings.length === 0 && !wrapping.has(entry.instancePath)) {
      throw new Problem(
        "unused-package",
        `The package record ${quote(entry.instancePath)} owns no binding ` +
          "and wraps none.",
        itemNodes(packageNodes)[index]!.line,
      );
    }
  }
  const canonical = formatFfiApproval(packages).split("\n");
  const written = source.split("\n");
  // The text after the last line feed is a line only when it holds a byte.
  const lines = written.length - (written.at(-1) === "" ? 1 : 0);
  const length = Math.max(canonical.length, written.length);
  for (let index = 0; index < length; index++) {
    if (canonical[index] !== written[index]) {
      throw new Problem(
        "noncanonical",
        "The line is not in the canonical form of the format.",
        Math.max(1, Math.min(index + 1, lines)),
      );
    }
  }
  return {
    kind: "approval",
    packages,
    digest: ffiApprovalDigest(bytes),
  };
}

/** `sha256:` and the digest of an approval file's bytes. */
export function ffiApprovalDigest(bytes: Uint8Array): string {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

/**
 * Read an approval file from its bytes. The whole file is refused when any
 * part of it is not in the canonical form of format version 1: an unknown
 * version or field, a repeated key, record, or binding, a value that no
 * build could observe, a byte that is not printable ASCII, or an order or
 * layout other than the one {@link formatFfiApproval} writes. Nothing is
 * repaired or ignored, so what a reviewer reads is what the build uses.
 *
 * Read the file once and keep the bytes. Compare
 * {@link ffiApprovalDigest} of a second read with the result's `digest`
 * before a C tool runs, and refuse the build if the file changed.
 */
export function parseFfiApproval(
  bytes: Uint8Array,
): FfiApproval | FfiApprovalRefusal {
  try {
    return parse(bytes);
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    return refuse(error.reason, error.message, [], error.line);
  }
}

/**
 * Check where the approval file is. `filePath` is the file's real path
 * relative to the project's real root, in the spelling of an instance
 * path, as `derivePackageInstancePath()` writes it. The file must be
 * inside the project and outside every instance that it approves.
 */
export function ffiApprovalLocationProblem(
  approval: FfiApproval,
  filePath: string,
): FfiApprovalRefusal | undefined {
  const parts = filePath.split("/");
  if (!isCanonicalPackageInstancePath(filePath) || parts[0] === "..") {
    return refuse(
      "approval-outside-project",
      `The approval file ${quote(filePath)} is not inside the root project.`,
    );
  }
  for (const entry of approval.packages) {
    const root = entry.instancePath.split("/");
    if (root.every((part, index) => part === parts[index])) {
      return refuse(
        "approval-inside-package",
        `The approval file ${quote(filePath)} is inside the package ` +
          `${quote(entry.instancePath)} that it approves.`,
      );
    }
  }
  return undefined;
}

/** What a build knows about one binding before it observes the binding. */
export interface FfiBindingSource {
  /** The snapshot of the instance that owns the declaration. */
  readonly instance: PackageFfiInstance;
  /** The `oseo.ffi` entry that declares the binding. */
  readonly declaration: string;
  /** The binding as parsed from the snapshot's text of that entry. */
  readonly binding: { readonly name: string; readonly symbol: string };
  readonly target: Pick<TargetDescription, "abi" | "name">;
  readonly provider:
    | {
        readonly kind: "system";
        /** The library as a linked image names it. */
        readonly library: string;
        /**
         * The version that the library gives the symbol, or null for none.
         * It has no default: a build that cannot observe it cannot
         * observe the binding.
         */
        readonly symbolVersion: string | null;
      }
    | {
        readonly kind: "sdk";
        /** The verified snapshot of the SDK that the build links. */
        readonly sdk: Pick<PreparedProviderSdk, "sdk" | "symbols">;
      };
}

/**
 * Where an SDK directory lies. Both paths are real paths: the snapshot
 * names the instance's real directory, and the native input snapshot
 * refuses an SDK directory that is not its own real path.
 */
type SdkPlace =
  | { readonly kind: "inside"; readonly directory: string }
  | { readonly kind: "outside" }
  | { readonly kind: "unknown" };

/**
 * Place an SDK directory relative to the instance. The instance directory
 * itself counts as inside, so that no spelling of a package's own bytes is
 * taken for an SDK of the project. A root that the host cannot convert is
 * unknown, which the caller refuses.
 */
function placeSdk(rootUrl: string, directory: string): SdkPlace {
  let root: string;
  try {
    root = fileURLToPath(rootUrl);
  } catch {
    return { kind: "unknown" };
  }
  const path = relative(root, directory);
  if (path === "") return { kind: "inside", directory: "." };
  const parts = path.split(sep);
  // Another drive leaves an absolute path, which is outside as well.
  if (parts[0] === ".." || isAbsolute(path)) return { kind: "outside" };
  return { kind: "inside", directory: "./" + parts.join("/") };
}

/**
 * Describe one binding in the terms of an approval, from the instance
 * snapshot and the native input snapshot of the same build. The result
 * holds only values that those snapshots verified. A binding that the
 * format cannot spell has no observation and so cannot be approved.
 */
export function observeFfiBinding(
  source: FfiBindingSource,
): FfiBindingObservation | FfiApprovalRefusal {
  const observed = observe(source);
  if (observed.kind === "refused") return observed;
  // The snapshots admit longer paths than a record may hold.
  return unspellable(unspellableField(observed), "observation") ?? observed;
}

function observe(
  source: FfiBindingSource,
): FfiBindingObservation | FfiApprovalRefusal {
  const { instance, binding, target } = source;
  if (!instance.declarations.some((d) => d.path === source.declaration)) {
    return refuse(
      "unlisted-declaration",
      `The package's oseo.ffi list has no entry ${quote(source.declaration)}.`,
    );
  }
  if (!bindingName.test(binding.name) || !symbolName.test(binding.symbol)) {
    return refuse(
      "unrepresentable-binding",
      `The binding ${quote(binding.name)} of the symbol ` +
        `${quote(binding.symbol)} has a name that an approval cannot hold.`,
    );
  }
  const common = {
    kind: "observed" as const,
    instance: instance.identity,
    declaration: source.declaration,
    binding: binding.name,
    target: target.name,
    linkKind: nativeLinkKind(target, source.provider.kind),
    symbol: binding.symbol,
  };
  if (source.provider.kind === "system") {
    const library = source.provider.library.split("/").at(-1)!;
    const version = source.provider.symbolVersion;
    if (
      !fileName.test(library) ||
      (version !== null && !symbolVersionName.test(version))
    ) {
      return refuse(
        "unrepresentable-provider",
        `The library ${quote(library)} or the symbol version has a name ` +
          "that an approval cannot hold.",
      );
    }
    return {
      ...common,
      provider: { kind: "system", library },
      symbolVersion: version,
      nativeInputs: null,
    };
  }
  const { sdk, symbols } = source.provider.sdk;
  if (sdk.target !== target.name) {
    return refuse(
      "sdk-target",
      `The SDK is for ${quote(sdk.target)} and the build is for ` +
        `${quote(target.name)}.`,
    );
  }
  const definitions = symbols.get(binding.symbol) ?? [];
  const [definition] = definitions;
  // A hidden definition, or one that only a versioned reference reaches,
  // is not the one that an adapter's plain reference binds.
  if (
    definitions.length !== 1 ||
    definition?.binding !== "strong" ||
    definition.hidden ||
    definition.versionedOnly
  ) {
    return refuse(
      "ambiguous-symbol",
      "The SDK does not have exactly one strong, visible, default " +
        `definition of ${quote(binding.symbol)}.`,
    );
  }
  const version = definition.version ?? null;
  if (
    !archiveName.test(definition.archive) ||
    !fileName.test(definition.member) ||
    (version !== null && !symbolVersionName.test(version)) ||
    sdk.deploymentDependencies.some((name) => !fileName.test(name)) ||
    sdk.headers.some((file) => !headerName.test(file.name)) ||
    sdk.archives.some((file) => !archiveName.test(file.name)) ||
    [...sdk.headers, ...sdk.archives].some((f) => !sha256Digest.test(f.sha256))
  ) {
    return refuse(
      "unrepresentable-provider",
      `The SDK that defines ${quote(binding.symbol)} has a file, member, ` +
        "version, or dependency name that an approval cannot hold.",
    );
  }
  const observed = {
    ...common,
    provider: {
      kind: "sdk" as const,
      archive: definition.archive,
      member: definition.member,
    },
    symbolVersion: version,
  };
  const deploymentDependencies =
    sdk.deploymentDependencies.toSorted(compareText);
  const place = placeSdk(instance.rootUrl, sdk.directory);
  if (place.kind === "unknown") {
    return refuse(
      "uncovered-native-input",
      "The SDK directory cannot be placed relative to the package.",
    );
  }
  if (place.kind === "outside") {
    const label = ffiSdkVersion(sdk.id);
    if (label == null) {
      return refuse(
        "unversioned-sdk",
        `The SDK ID ${quote(sdk.id)} is not the name of an SDK, a ` +
          "hyphen and a version that a range can hold.",
      );
    }
    return {
      ...observed,
      nativeInputs: {
        owner: "project",
        sdk: label.name,
        version: label.version,
        deploymentDependencies,
      },
    };
  }
  // The identity must cover the bytes that the build stages. Every file
  // of the SDK directory is in the instance snapshot with this digest, and
  // the snapshot has no other file there. An SDK directory is flat, so a
  // file at any depth below it counts as another file.
  const { directory } = place;
  const files = [...sdk.headers, ...sdk.archives];
  const prefix = directory.slice(2) + "/";
  const covered = [...instance.files.keys()].filter((path) =>
    path.startsWith(prefix),
  );
  if (
    !isPackageDirectory(directory) ||
    covered.length !== files.length ||
    files.some(
      (file) =>
        instance.files.get(prefix + file.name) !== "sha256:" + file.sha256,
    )
  ) {
    return refuse(
      "uncovered-native-input",
      `The SDK directory ${quote(directory)} does not hold exactly the ` +
        "files and bytes that the package's content digest covers.",
    );
  }
  return {
    ...observed,
    nativeInputs: {
      owner: "package",
      directory,
      headers: sdk.headers
        .toSorted((a, b) => compareText(a.name, b.name))
        .map(plainFile),
      archives: sdk.archives.map(plainFile),
      deploymentDependencies,
    },
  };
}

/** A part of an observation that is an object. */
type ObservedPart =
  | FfiBindingObservation
  | PackageFfiIdentity
  | FfiApprovedProvider
  | NonNullable<FfiObservedNativeInputs>
  | FfiApprovedFile;

/**
 * A value as a caller may pass it. The types of this module do not hold a
 * caller to them, so a check of an observation asks each value what it is.
 */
type Loose =
  | ObservedPart
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Loose[];

function isObject(value: Loose): value is ObservedPart {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: Loose): value is string {
  return typeof value === "string";
}

function isNamed(value: Loose, pattern: RegExp): value is string {
  return isString(value) && pattern.test(value);
}

/** Whether names are in the format's order, each once. */
function isAscending(names: readonly string[]): boolean {
  return names.every(
    (name, index) => index === 0 || compareText(names[index - 1]!, name) < 0,
  );
}

/**
 * Whether a value is a list of names in the format's order, each once.
 * The list is read by index and no further than its first element that is
 * no such name. A hole is one, so a list of holes costs one read whatever
 * its length, where `filter()` or `Array.from()` would visit all of it.
 */
function isNames(value: Loose, pattern: RegExp): boolean {
  if (!Array.isArray(value)) return false;
  let last: string | undefined;
  for (let index = 0; index < value.length; index++) {
    const name: Loose = value[index];
    if (!isNamed(name, pattern)) return false;
    if (last !== undefined && compareText(last, name) >= 0) return false;
    last = name;
  }
  return true;
}

/**
 * Whether a value is a list of files, each with a name and a digest. It
 * is read like a list of names, and stops at its first hole.
 */
function isFiles(value: Loose, pattern: RegExp): boolean {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    const file: Loose = value[index];
    if (!isObject(file)) return false;
    // SAFETY: the two fields are asked what they are on the next lines.
    const { name, sha256 } = file as FfiApprovedFile;
    if (!isNamed(name, pattern) || !isNamed(sha256, sha256Digest)) return false;
  }
  return true;
}

/** The names of a list of files that {@link isFiles} admitted. */
function fileNames(files: readonly FfiApprovedFile[]): readonly string[] {
  return files.map((file) => file.name);
}

/** The longest instance path that a record holds, in code units. */
const instancePathLimit = 4096;

const identityNames = [
  "instancePath",
  "name",
  "version",
  "contentDigest",
] as const;

/** The field of an identity that no package record could hold. */
function unspellableIdentity(identity: PackageFfiIdentity): string | undefined {
  if (
    !isObject(identity) ||
    !identityNames.every((field) => isString(identity[field]))
  )
    return "instance";
  // No longer value is handed on, to be compared or put into a message.
  const long = identityNames.find(
    (field) => identity[field].length > instancePathLimit,
  );
  if (long != null) return long;
  const problem = storedPackageFfiIdentityProblem(identity)?.reason;
  return problem == null ? undefined : identityFields.get(problem);
}

/** The field of an observation's native inputs that no entry could hold. */
function unspellableInputs(
  inputs: FfiObservedNativeInputs,
): string | undefined {
  if (inputs === null) return undefined;
  if (!isObject(inputs)) return "nativeInputs";
  if (!isNames(inputs.deploymentDependencies, fileName))
    return "nativeInputs.deploymentDependencies";
  if (inputs.owner === "package") {
    if (!isString(inputs.directory) || !isPackageDirectory(inputs.directory))
      return "nativeInputs.directory";
    if (
      !isFiles(inputs.headers, headerName) ||
      !isAscending(fileNames(inputs.headers))
    )
      return "nativeInputs.headers";
    if (
      !isFiles(inputs.archives, archiveName) ||
      new Set(fileNames(inputs.archives)).size !== inputs.archives.length
    )
      return "nativeInputs.archives";
    return undefined;
  }
  if (inputs.owner !== "project") return "nativeInputs.owner";
  if (!isNamed(inputs.sdk, sdkName) || inputs.sdk.length > 214)
    return "nativeInputs.sdk";
  return isString(inputs.version) && isSdkVersion(inputs.version)
    ? undefined
    : "nativeInputs.version";
}

/** The field of an observation's provider that no entry could hold. */
function unspellableProvider(source: FfiApprovedProvider): string | undefined {
  if (!isObject(source)) return "provider";
  if (source.kind === "system") {
    return isNamed(source.library, fileName) ? undefined : "provider.library";
  }
  if (source.kind !== "sdk") return "provider.kind";
  if (!isNamed(source.archive, archiveName)) return "provider.archive";
  return isNamed(source.member, fileName) ? undefined : "provider.member";
}

/** The field of an observation that no entry could hold. */
function unspellableField(observed: FfiBindingObservation): string | undefined {
  if (!isObject(observed) || observed.kind !== "observed") return "kind";
  const identity = unspellableIdentity(observed.instance);
  if (identity != null) return identity;
  if (
    !isString(observed.declaration) ||
    !isDeclarationPath(observed.declaration)
  )
    return "declaration";
  if (!isNamed(observed.binding, bindingName)) return "binding";
  if (!targets.some((name) => name === observed.target)) return "target";
  const source = unspellableProvider(observed.provider);
  if (source != null) return source;
  if (observed.linkKind !== "dynamic" && observed.linkKind !== "static")
    return "linkKind";
  if (!isNamed(observed.symbol, symbolName)) return "symbol";
  if (
    observed.symbolVersion !== null &&
    !isNamed(observed.symbolVersion, symbolVersionName)
  )
    return "symbolVersion";
  return unspellableInputs(observed.nativeInputs);
}

/**
 * Refuse an observation that the format cannot spell, before any of its
 * values is compared or shown. The types do not hold a caller to them, and
 * a value of another type could otherwise pass for an approved one, as
 * `undefined` passes for `null` in a loose comparison. The refusal names
 * the field and repeats no value.
 */
function unspellable(
  field: string | undefined,
  whose: string,
): FfiApprovalRefusal | undefined {
  return field == null
    ? undefined
    : refuse(
        "invalid-observation",
        `The ${whose} has a value for ${field} that no approval can hold.`,
      );
}

interface Difference {
  readonly field: FfiApprovalField;
  readonly text: string;
}

/** The most names of one list that a message shows. */
const listLimit = 4;

/** A list as a message shows it: its first names and how many follow. */
function listed(names: readonly string[]): string {
  const rest = names.length - listLimit;
  return (
    quote(names.slice(0, listLimit).join(", ")) +
    (rest > 0 ? ` and ${rest} more` : "")
  );
}

function show(value: string | null): string {
  return value === null ? "none" : quote(value);
}

function changed(
  field: FfiApprovalField,
  approved: string | null,
  observed: string | null,
): readonly Difference[] {
  if (approved === observed) return [];
  return [
    {
      field,
      text:
        `${field} is approved as ${show(approved)} and observed as ` +
        `${show(observed)}`,
    },
  ];
}

/** A digest is named and never repeated, so no message can be pasted. */
function filesChanged(
  field: FfiApprovalField,
  approved: readonly FfiApprovedFile[],
  observed: readonly FfiApprovedFile[],
): readonly Difference[] {
  if (
    approved.length !== observed.length ||
    approved.some((file, index) => file.name !== observed[index]!.name)
  ) {
    return [{ field, text: `${field} lists other files than were approved` }];
  }
  const other = approved.find(
    (file, index) => file.sha256 !== observed[index]!.sha256,
  );
  return other == null
    ? []
    : [{ field, text: `${field} has other bytes for ${quote(other.name)}` }];
}

function inputsChanged(
  approved: FfiApprovedNativeInputs,
  observed: FfiObservedNativeInputs,
): readonly Difference[] {
  if (approved === null || observed === null) {
    return approved === null && observed === null
      ? []
      : changed(
          "nativeInputs.owner",
          approved?.owner ?? null,
          observed?.owner ?? null,
        );
  }
  // The lists are compared name by name. They are joined only to be shown.
  const wanted = approved.deploymentDependencies;
  const found = observed.deploymentDependencies;
  const field = "nativeInputs.deploymentDependencies";
  const dependencyChange: readonly Difference[] =
    wanted.length === found.length &&
    wanted.every((name, index) => name === found[index])
      ? []
      : [
          {
            field,
            text:
              `${field} are approved as ${listed(wanted)} and ` +
              `observed as ${listed(found)}`,
          },
        ];
  if (approved.owner === "package" && observed.owner === "package") {
    return [
      ...changed(
        "nativeInputs.directory",
        approved.directory,
        observed.directory,
      ),
      ...filesChanged(
        "nativeInputs.headers",
        approved.headers,
        observed.headers,
      ),
      ...filesChanged(
        "nativeInputs.archives",
        approved.archives,
        observed.archives,
      ),
      ...dependencyChange,
    ];
  }
  if (approved.owner === "project" && observed.owner === "project") {
    const { atLeast, below } = approved.versions;
    const inside =
      compareVersions(observed.version, atLeast) >= 0 &&
      compareVersions(observed.version, below) < 0;
    return [
      ...changed("nativeInputs.sdk", approved.sdk, observed.sdk),
      ...(inside
        ? []
        : [
            {
              field: "nativeInputs.versions" as const,
              text:
                `nativeInputs.versions admits ${quote(atLeast)} to below ` +
                `${quote(below)} and the SDK has version ` +
                quote(observed.version),
            },
          ]),
      ...dependencyChange,
    ];
  }
  return [
    ...changed("nativeInputs.owner", approved.owner, observed.owner),
    ...dependencyChange,
  ];
}

function providerChanged(
  approved: FfiApprovedProvider,
  observed: FfiApprovedProvider,
): readonly Difference[] {
  if (approved.kind === "system" && observed.kind === "system") {
    return changed("provider.library", approved.library, observed.library);
  }
  if (approved.kind === "sdk" && observed.kind === "sdk") {
    return [
      ...changed("provider.archive", approved.archive, observed.archive),
      ...changed("provider.member", approved.member, observed.member),
    ];
  }
  return changed("provider.kind", approved.kind, observed.kind);
}

function subject(observed: FfiBindingObservation): string {
  return (
    `the binding ${quote(observed.binding)} of ` +
    `${quote(observed.declaration)} in the package at ` +
    `${quote(observed.instance.instancePath)} for ${observed.target}`
  );
}

function sentence(differences: readonly Difference[]): string {
  return differences.map((difference) => difference.text).join("; ") + ".";
}

function identityChanged(
  approved: PackageFfiIdentity,
  observed: PackageFfiIdentity,
): readonly Difference[] {
  return packageFfiIdentityDifference(approved, observed).map((field) =>
    field === "contentDigest"
      ? { field, text: "contentDigest differs from the approved content" }
      : changed(field, approved[field], observed[field])[0]!,
  );
}

/** The record at an observed path, and how its identity differs. */
interface FoundPackage {
  readonly kind: "found";
  readonly entry: FfiApprovedPackage;
  readonly differences: readonly Difference[];
}

/** The most other paths that one message lists. */
const pathListLimit = 4;

function findPackage(
  approval: FfiApproval,
  observed: PackageFfiIdentity,
  what: string,
): FoundPackage | FfiApprovalRefusal {
  const entry = approval.packages.find(
    (candidate) => candidate.instancePath === observed.instancePath,
  );
  if (entry == null) {
    // The same package approved at another path is named, so that a copied
    // record is told apart from a package that nobody approved.
    const elsewhere = approval.packages.filter(
      (candidate) =>
        packageFfiIdentityDifference(candidate, observed).join() ===
        "instancePath",
    );
    if (elsewhere.length > 0) {
      const rest = elsewhere.length - pathListLimit;
      return refuse(
        "instance-moved",
        `The approval does not cover ${what}: instancePath is approved as ` +
          elsewhere
            .slice(0, pathListLimit)
            .map((other) => quote(other.instancePath))
            .join(" and ") +
          (rest > 0 ? ` and ${rest} more` : "") +
          ` and observed as ${quote(observed.instancePath)}.`,
        ["instancePath"],
      );
    }
    return refuse(
      "unapproved-instance",
      `No approval names ${what}: no record has that instancePath.`,
      ["instancePath"],
    );
  }
  return {
    kind: "found",
    entry,
    differences: identityChanged(entry, observed),
  };
}

function differing(
  reason: FfiApprovalRefusalReason,
  what: string,
  differences: readonly Difference[],
): FfiApprovalRefusal {
  return refuse(
    reason,
    `The approval does not cover ${what}: ${sentence(differences)}`,
    differences.map((difference) => difference.field),
  );
}

/**
 * Compare one observed binding with the approval. The result is a grant
 * only when a record names the instance's path and equals its identity,
 * and one of its bindings equals the observation in every field. An SDK of
 * the project matches when its version is inside the approved range. An
 * SDK of the package matches only by exact content.
 *
 * A refusal names every field that differs. It never repeats an observed
 * digest and never says how to approve.
 *
 * An observation is plain data, as {@link observeFfiBinding} returns it.
 * The check refuses a value that the format cannot hold. It does not
 * defend against an object that runs code when it is read or that
 * replaces a method of its own type: code that can build one can as well
 * not call the check.
 */
export function checkFfiApproval(
  approval: FfiApproval,
  observed: FfiBindingObservation,
): FfiApprovalGrant | FfiApprovalRefusal {
  const malformed = unspellable(unspellableField(observed), "observation");
  if (malformed != null) return malformed;
  const what = subject(observed);
  const found = findPackage(approval, observed.instance, what);
  if (found.kind === "refused") return found;
  const { entry } = found;
  const key = bindingKey(observed);
  const binding = entry.bindings.find(
    (candidate) => bindingKey(candidate) === key,
  );
  if (binding == null) {
    // Name the first part of the key that no entry has.
    const sameName = entry.bindings.filter(
      (candidate) =>
        candidate.declaration === observed.declaration &&
        candidate.binding === observed.binding,
    );
    const sameFile = entry.bindings.some(
      (candidate) => candidate.declaration === observed.declaration,
    );
    const field: FfiApprovalField =
      sameName.length > 0 ? "target" : sameFile ? "binding" : "declaration";
    // Another binding may have the target, and another declaration the
    // name, so the sentence says where the part is missing.
    const scope =
      field === "target"
        ? "for the binding"
        : field === "binding"
          ? "for the declaration"
          : "of the package";
    const missing = `no entry ${scope} has this ${field}`;
    const others =
      field === "target"
        ? " It is approved for " +
          sameName.map((candidate) => candidate.target).join(" and ") +
          " only."
        : "";
    if (found.differences.length > 0) {
      // A changed instance is named first, and the missing entry with it.
      return differing("instance-changed", what, [
        ...found.differences,
        { field, text: missing },
      ]);
    }
    return refuse(
      "unapproved-binding",
      `No approval names ${what}: ${missing}.${others}`,
      [field],
    );
  }
  const differences = [
    ...providerChanged(binding.provider, observed.provider),
    ...changed("linkKind", binding.linkKind, observed.linkKind),
    ...changed("symbol", binding.symbol, observed.symbol),
    ...changed("symbolVersion", binding.symbolVersion, observed.symbolVersion),
    ...inputsChanged(binding.nativeInputs, observed.nativeInputs),
  ];
  if (found.differences.length > 0) {
    // Every field is named in one refusal, the identity first.
    return differing("instance-changed", what, [
      ...found.differences,
      ...differences,
    ]);
  }
  if (differences.length > 0) {
    return differing("binding-changed", what, differences);
  }
  return { kind: "approved", package: entry, binding };
}

/** The findings about a package, named for a wrapper. */
const wrapperReasons = new Map<
  FfiApprovalRefusalReason,
  FfiApprovalRefusalReason
>([
  ["unapproved-instance", "unapproved-wrapper-instance"],
  ["instance-moved", "wrapper-moved"],
]);

/**
 * Check that an installed wrapper may reach a binding. The binding itself
 * must pass {@link checkFfiApproval}, the wrapper's own record must equal
 * its observed identity, and the binding's entry must list the wrapper.
 * A grant to one wrapper and one binding covers no other pair.
 */
export function checkFfiWrapperApproval(
  approval: FfiApproval,
  wrapper: PackageFfiIdentity,
  observed: FfiBindingObservation,
): FfiApprovalGrant | FfiApprovalRefusal {
  const granted = checkFfiApproval(approval, observed);
  if (granted.kind === "refused") return granted;
  const malformed = unspellable(unspellableIdentity(wrapper), "wrapper");
  if (malformed != null) return malformed;
  const what = `the wrapper at ${quote(wrapper.instancePath)}`;
  const found = findPackage(approval, wrapper, what);
  if (found.kind === "refused") {
    // The same findings, named for the wrapper and not the owner.
    return {
      ...found,
      reason: wrapperReasons.get(found.reason) ?? found.reason,
    };
  }
  if (found.differences.length > 0) {
    return differing("wrapper-changed", what, found.differences);
  }
  const { entry } = found;
  if (!granted.binding.wrappers.includes(entry.instancePath)) {
    return refuse(
      "unapproved-wrapper",
      `The approval of ${subject(observed)} does not list ${what} among ` +
        "its wrappers.",
      ["wrappers"],
    );
  }
  return { ...granted, wrapper: entry };
}

/**
 * Compare an approved binding with the provider that the linker chose, as
 * the symbol checks report it after the link and before publication. The
 * result names the fields that differ. A symbol that was not linked has no
 * report and nothing to compare.
 *
 * A reviewed replacement from the toolchain, which the symbol checks admit
 * for a system binding, is not a difference. The report has no version for
 * a system symbol, so that field is compared only for an SDK.
 */
export function linkedFfiApprovalDifference(
  binding: FfiApprovedBinding,
  linked: NativeSymbolProvider | undefined,
): readonly FfiApprovalField[] {
  if (linked == null) return [];
  if (linked.symbol !== binding.symbol) return ["symbol"];
  const approved = binding.provider;
  if (approved.kind === "system") {
    if (linked.kind === "toolchain") return [];
    if (linked.kind !== "system") return ["provider.kind"];
    return linked.library.split("/").at(-1) === approved.library
      ? []
      : ["provider.library"];
  }
  if (linked.kind !== "sdk") return ["provider.kind"];
  return [
    ...(linked.archive === approved.archive
      ? []
      : ["provider.archive" as const]),
    ...(linked.member === approved.member ? [] : ["provider.member" as const]),
    ...((linked.version ?? null) === binding.symbolVersion
      ? []
      : ["symbolVersion" as const]),
  ];
}

function grantKey(
  entry: FfiApprovedPackage,
  binding: FfiApprovedBinding,
): string {
  return `${entry.instancePath}\n${bindingKey(binding)}`;
}

/** One approved binding that a build for its target did not use. */
export interface UnusedFfiApproval {
  readonly instancePath: string;
  readonly declaration: string;
  readonly binding: string;
  readonly target: TargetName;
}

/**
 * List the bindings approved for a target that no grant of one build
 * used, in the order of the file. Such an entry may be stale, as after its
 * package was removed, or may belong to another entry point. It grants
 * nothing unless the same instance returns, so this is a report for a
 * reviewer and not a refusal. Nothing here edits the file.
 */
export function unusedFfiApprovals(
  approval: FfiApproval,
  target: TargetName,
  grants: readonly FfiApprovalGrant[],
): readonly UnusedFfiApproval[] {
  // Grants are matched by what they name, so that a grant made from an
  // earlier read of the same file still counts.
  const used = new Set(
    grants.map((grant) => grantKey(grant.package, grant.binding)),
  );
  return approval.packages.flatMap((entry) =>
    entry.bindings
      .filter(
        (binding) =>
          binding.target === target && !used.has(grantKey(entry, binding)),
      )
      .map((binding) => ({
        instancePath: entry.instancePath,
        declaration: binding.declaration,
        binding: binding.binding,
        target,
      })),
  );
}
