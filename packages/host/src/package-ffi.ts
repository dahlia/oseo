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
import { type BigIntStats, constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { fileModuleUrl } from "./module-url.ts";
import { parseLocalFileUrl } from "./package-index.ts";

/**
 * Why an installed instance has no locked identity. Each check has its own
 * reason, so a caller can name the failed rule and a test can tell a missing
 * check from a later one that happens to refuse the same input.
 */
export type PackageFfiRefusalReason =
  | "invalid-url"
  | "missing-project"
  | "missing-package"
  | "noncanonical-package-root"
  | "invalid-native-path"
  | "different-path-root"
  | "package-encloses-project"
  | "unrepresentable-instance-path"
  | "misleading-instance-path"
  | "noncanonical-instance-path"
  | "invalid-content-digest"
  | "unreadable-manifest"
  | "invalid-manifest"
  | "duplicate-manifest-key"
  | "manifest-changed"
  | "missing-name"
  | "invalid-name"
  | "missing-version"
  | "invalid-version"
  | "invalid-ffi-field"
  | "declaration-misleading-text"
  | "declaration-backslash"
  | "declaration-not-relative"
  | "declaration-url-escape"
  | "declaration-query"
  | "declaration-fragment"
  | "declaration-pattern"
  | "declaration-empty-segment"
  | "declaration-dot-segment"
  | "declaration-node-modules"
  | "declaration-suffix"
  | "declaration-duplicate"
  | "declaration-case-variant"
  | "declaration-missing"
  | "declaration-not-file"
  | "declaration-encoding"
  | "virtual-path-occupied"
  | "symlink"
  | "special-file"
  | "unreadable-entry"
  | "unrepresentable-path"
  | "ambiguous-node-modules"
  | "file-changed"
  | "directory-changed";

/** A refusal never carries a partial identity. */
export interface PackageFfiRefusal {
  readonly kind: "refused";
  readonly reason: PackageFfiRefusalReason;
  /** English text whose quoted values have their control characters escaped. */
  readonly message: string;
}

/**
 * The package portion of an approval, in its canonical field order. Two
 * identities are the same instance and content only when all four strings
 * are equal, code unit for code unit.
 */
export interface PackageFfiIdentity {
  /**
   * The instance's real directory relative to the real root project
   * directory, with `/` separators and exact spelling. Leading `..`
   * components place an instance outside the project.
   */
  readonly instancePath: string;
  /** `name` from the root manifest, exactly as observed. */
  readonly name: string;
  /** `version` from the root manifest, exactly as observed. */
  readonly version: string;
  /** `oseo-package-tree-v1:` and 64 lowercase hexadecimal digits. */
  readonly contentDigest: string;
}

/** One `oseo.ffi` entry of the root manifest. */
export interface PackageFfiDeclaration {
  /** The listed path, such as `./native/counter.ffi.d.ts`. */
  readonly path: string;
  /** The module path that the declaration reserves, ending in *.ffi.js*. */
  readonly virtualPath: string;
  /** Canonical file URL of the physical declaration. */
  readonly declarationUrl: string;
  /** Canonical file URL of the reserved module, where no file exists. */
  readonly virtualUrl: string;
  /** `sha256:` and the digest of the declaration's raw bytes. */
  readonly digest: string;
  /**
   * The digested bytes as text. The decoder rejects malformed UTF-8 and
   * keeps a byte order mark, so each text has exactly one byte sequence.
   */
  readonly source: string;
}

/** One observation of an installed instance and its declarations. */
export interface PackageFfiInstance {
  readonly kind: "instance";
  readonly identity: PackageFfiIdentity;
  /** Canonical file URL of the instance directory, ending in `/`. */
  readonly rootUrl: string;
  readonly manifestUrl: string;
  /** `sha256:` and the digest of the root manifest's raw bytes. */
  readonly manifestDigest: string;
  /** Declarations in manifest order. */
  readonly declarations: readonly PackageFfiDeclaration[];
  /**
   * Every file in the content snapshot by package-relative path, with
   * `sha256:` and the digest of its raw bytes.
   */
  readonly files: ReadonlyMap<string, string>;
}

/** The instance that the resolved graph selected. */
export interface PackageFfiRequest {
  /** Canonical file URL of the instance's real directory. */
  readonly packageRootUrl: string;
  /** File URL of the directory of the project that owns the approval. */
  readonly projectRootUrl: string;
  /**
   * The digest that the resolver recorded for the root manifest it parsed.
   * A different manifest on disk means the install changed during the build.
   */
  readonly manifestDigest: string;
}

/** The domain separator of the content snapshot, without its zero byte. */
export const packageTreeDigestVersion = "oseo-package-tree-v1";

function refuse(
  reason: PackageFfiRefusalReason,
  message: string,
): PackageFfiRefusal {
  return { kind: "refused", reason, message };
}

/**
 * Characters that can hide or reorder text shown to a reviewer: controls,
 * line and paragraph separators, bidirectional controls, and invisible
 * format characters. The ranges are fixed here so that both compiler hosts
 * agree whatever Unicode version each one ships.
 */
const misleadingRanges: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
];

function isMisleading(codePoint: number): boolean {
  return misleadingRanges.some(
    ([first, last]) => codePoint >= first && codePoint <= last,
  );
}

function hasMisleadingText(value: string): boolean {
  if (!value.isWellFormed()) return true;
  for (const character of value) {
    if (isMisleading(character.codePointAt(0)!)) return true;
  }
  return false;
}

/** Quote untrusted text so that a terminal shows what the bytes are. */
function quote(value: string): string {
  let text = '"';
  for (let index = 0; index < value.length; index++) {
    const codePoint = value.codePointAt(index)!;
    const lone = codePoint >= 0xd800 && codePoint <= 0xdfff;
    if (codePoint > 0xffff) index++;
    text +=
      lone || isMisleading(codePoint) || codePoint === 0xfffd
        ? `\\u{${codePoint.toString(16)}}`
        : codePoint === 0x22 || codePoint === 0x5c
          ? "\\" + String.fromCodePoint(codePoint)
          : String.fromCodePoint(codePoint);
  }
  return text + '"';
}

/**
 * Approximate the names that a case-insensitive volume or a reader would
 * take for one name. It is used only to refuse, never to select a file.
 */
function fold(value: string): string {
  return value.normalize("NFKC").toUpperCase().toLowerCase().normalize("NFKC");
}

/** How the host spells the native paths given to the derivation. */
export type PackagePathStyle = "posix" | "windows";

interface NativePath {
  readonly root: string;
  readonly components: readonly string[];
}

function splitNativePath(
  path: string,
  style: PackagePathStyle,
): NativePath | undefined {
  let root: string;
  let rest: string;
  if (style === "posix") {
    if (!path.startsWith("/")) return undefined;
    root = "/";
    rest = path.slice(1);
  } else {
    const prefix =
      /^[A-Za-z]:[\\/]/u.exec(path) ??
      /^[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]+(?:[\\/]|$)/u.exec(path);
    if (prefix == null) return undefined;
    root = prefix[0].replace(/[\\/]$/u, "").replaceAll("/", "\\");
    rest = path.slice(prefix[0].length);
  }
  const components =
    rest === "" ? [] : rest.split(style === "posix" ? "/" : /[\\/]/u);
  // A real path has no empty or dot component. Anything else is a caller
  // error, and normalizing it here could name another directory.
  if (components.some((part) => part === "" || part === "." || part === ".."))
    return undefined;
  return { root, components };
}

/**
 * Whether a stored instance path has the one spelling that the derivation
 * writes. A reader of an approval rejects every other spelling without
 * normalizing it.
 */
export function isCanonicalPackageInstancePath(path: string): boolean {
  if (path === "" || hasMisleadingText(path) || /[\\\uFFFD]/u.test(path))
    return false;
  const parts = path.split("/");
  const named = parts.findIndex((part) => part !== "..");
  if (named < 0) return false;
  // Parent components are allowed only before the first named component.
  if (/^[A-Za-z]:/u.test(parts[named]!)) return false;
  return parts
    .slice(named)
    .every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * Derive the approval path of a package instance from two real directory
 * paths. The function reads no file. It compares path components exactly,
 * without case folding, Unicode normalization, or URL decoding. Every path
 * it returns satisfies {@link isCanonicalPackageInstancePath}.
 */
export function derivePackageInstancePath(
  projectRoot: string,
  packageRoot: string,
  style: PackagePathStyle,
): { readonly kind: "path"; readonly path: string } | PackageFfiRefusal {
  const project = splitNativePath(projectRoot, style);
  const instance = splitNativePath(packageRoot, style);
  if (project == null || instance == null) {
    return refuse(
      "invalid-native-path",
      "Expected two absolute real directory paths.",
    );
  }
  if (project.root !== instance.root) {
    return refuse(
      "different-path-root",
      `The package under ${quote(instance.root)} and the project under ` +
        `${quote(project.root)} have no common path root.`,
    );
  }
  let common = 0;
  while (
    common < project.components.length &&
    common < instance.components.length &&
    project.components[common] === instance.components[common]
  )
    common++;
  const named = instance.components.slice(common);
  if (named.length === 0) {
    return refuse(
      "package-encloses-project",
      "The package directory contains the project, so the project's " +
        "approval file would be inside the approved package.",
    );
  }
  const unrepresentable = named.find(
    (part) =>
      !part.isWellFormed() ||
      /[\\/\uFFFD]/u.test(part) ||
      (style === "windows" && part.includes(":")),
  );
  if (unrepresentable != null || /^[A-Za-z]:/u.test(named[0]!)) {
    return refuse(
      "unrepresentable-instance-path",
      `The directory name ${quote(unrepresentable ?? named[0]!)} has no ` +
        "lossless spelling in an approval path.",
    );
  }
  const misleading = named.find(hasMisleadingText);
  if (misleading != null) {
    return refuse(
      "misleading-instance-path",
      `The directory name ${quote(misleading)} contains a control or ` +
        "invisible character.",
    );
  }
  const parents = project.components.slice(common).map(() => "..");
  return { kind: "path", path: [...parents, ...named].join("/") };
}

/** npm's rule for new package names, which is ASCII and lowercase. */
const packageName = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/u;

/** The grammar of Semantic Versioning 2.0.0, which is ASCII. */
const numeric = "(?:0|[1-9][0-9]*)";
const prerelease = `(?:${numeric}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const build = "[0-9A-Za-z-]+";
const semanticVersion = new RegExp(
  `^${numeric}\\.${numeric}\\.${numeric}` +
    `(?:-${prerelease}(?:\\.${prerelease})*)?` +
    `(?:\\+${build}(?:\\.${build})*)?$`,
  "u",
);

const contentDigest = /^oseo-package-tree-v1:[0-9a-f]{64}$/u;

function nameProblem(name: string): PackageFfiRefusal | undefined {
  return name.length <= 214 && packageName.test(name)
    ? undefined
    : refuse(
        "invalid-name",
        `The package name ${quote(name)} is not a lowercase npm name.`,
      );
}

function versionProblem(version: string): PackageFfiRefusal | undefined {
  return version.length <= 256 && semanticVersion.test(version)
    ? undefined
    : refuse(
        "invalid-version",
        `The package version ${quote(version)} is not a semantic version.`,
      );
}

/** The fields of {@link PackageFfiIdentity} in canonical order. */
export const packageFfiIdentityFields = [
  "instancePath",
  "name",
  "version",
  "contentDigest",
] as const;

/** One field of the package portion of an approval. */
export type PackageFfiIdentityField = (typeof packageFfiIdentityFields)[number];

/**
 * Name every field in which an observed identity differs from an approved
 * one, in canonical order. An empty result is the only match.
 */
export function packageFfiIdentityDifference(
  approved: PackageFfiIdentity,
  observed: PackageFfiIdentity,
): readonly PackageFfiIdentityField[] {
  return packageFfiIdentityFields.filter(
    (field) => approved[field] !== observed[field],
  );
}

/**
 * Check an identity read from an approval file. Every field must already
 * have the spelling that {@link snapshotPackageFfi} writes.
 */
export function storedPackageFfiIdentityProblem(
  identity: PackageFfiIdentity,
): PackageFfiRefusal | undefined {
  if (!isCanonicalPackageInstancePath(identity.instancePath)) {
    return refuse(
      "noncanonical-instance-path",
      `The path ${quote(identity.instancePath)} is not a canonical ` +
        "approval path.",
    );
  }
  if (!contentDigest.test(identity.contentDigest)) {
    return refuse(
      "invalid-content-digest",
      `The digest ${quote(identity.contentDigest)} is not a version 1 ` +
        "content digest.",
    );
  }
  return nameProblem(identity.name) ?? versionProblem(identity.version);
}

type Json = null | boolean | number | string | readonly Json[] | JsonObject;
interface JsonObject {
  readonly [key: string]: Json;
}

function isObject(value: Json | undefined): value is JsonObject {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isText(value: Json | undefined): value is string {
  return typeof value === "string";
}

function own(object: JsonObject, key: string): Json | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

/**
 * Whether valid JSON text gives one object the same key twice, in any
 * spelling of the key. `JSON.parse()` keeps the last value, so a reader of
 * the file and the compiler could see different manifests.
 */
function hasDuplicateKey(text: string): boolean {
  // One set of keys for each open object, and nothing for an open array.
  const scopes: (Set<string> | undefined)[] = [];
  let expectsKey = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === '"') {
      const start = index;
      for (index++; text[index] !== '"'; index++) {
        if (text[index] === "\\") index++;
      }
      if (!expectsKey) continue;
      expectsKey = false;
      const keys = scopes.at(-1)!;
      const key: Json = JSON.parse(text.slice(start, index + 1));
      if (!isText(key) || keys.has(key)) return true;
      keys.add(key);
    } else if (character === "{") {
      scopes.push(new Set());
      expectsKey = true;
    } else if (character === "[") {
      scopes.push(undefined);
    } else if (character === "}" || character === "]") {
      scopes.pop();
    } else if (character === ",") {
      expectsKey = scopes.at(-1) != null;
    }
  }
  return false;
}

const declarationSuffix = ".ffi.d.ts";

function declarationPathProblem(path: string): PackageFfiRefusal | undefined {
  const fail = (reason: PackageFfiRefusalReason, rule: string) =>
    refuse(reason, `The oseo.ffi entry ${quote(path)} ${rule}.`);
  if (hasMisleadingText(path) || path.includes("\uFFFD"))
    return fail(
      "declaration-misleading-text",
      "contains a control or invisible character",
    );
  if (path.includes("\\"))
    return fail("declaration-backslash", "contains a backslash");
  if (!path.startsWith("./"))
    return fail("declaration-not-relative", "does not begin with ./");
  if (path.includes("%"))
    return fail("declaration-url-escape", "contains a percent sign");
  if (path.includes("?")) return fail("declaration-query", "contains a query");
  if (path.includes("#"))
    return fail("declaration-fragment", "contains a fragment");
  if (path.includes("*"))
    return fail("declaration-pattern", "contains a pattern");
  const segments = path.slice(2).split("/");
  if (segments.includes(""))
    return fail("declaration-empty-segment", "has an empty segment");
  if (segments.some((part) => part === "." || part === ".."))
    return fail("declaration-dot-segment", "has a dot segment");
  if (segments.some((part) => fold(part) === "node_modules"))
    return fail("declaration-node-modules", "has a node_modules segment");
  const file = segments.at(-1)!;
  if (!file.endsWith(declarationSuffix) || file === declarationSuffix)
    return fail("declaration-suffix", "does not name a .ffi.d.ts file");
  return undefined;
}

/** What the root manifest says, before any listed file is looked at. */
export interface PackageFfiManifest {
  readonly kind: "manifest";
  readonly name: string;
  readonly version: string;
  /** Valid `oseo.ffi` entries in manifest order. */
  readonly declarations: readonly string[];
}

/**
 * Read the name, version, and `oseo.ffi` list from root manifest bytes.
 * Only this list registers declarations. The `types` field, the `types`
 * condition, nested manifests, and file names register nothing.
 */
export function readPackageFfiManifest(
  bytes: Uint8Array,
): PackageFfiManifest | PackageFfiRefusal {
  let manifest: Json;
  let text = "";
  try {
    // Decode as the resolver does, so both see the same fields.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    manifest = JSON.parse(text);
  } catch {
    manifest = null;
  }
  if (!isObject(manifest)) {
    return refuse(
      "invalid-manifest",
      "The package manifest is not a UTF-8 JSON object.",
    );
  }
  if (hasDuplicateKey(text)) {
    return refuse(
      "duplicate-manifest-key",
      "An object in the package manifest has the same key twice.",
    );
  }
  const name = own(manifest, "name");
  if (!isText(name)) {
    return refuse("missing-name", "The package manifest has no name string.");
  }
  const invalidName = nameProblem(name);
  if (invalidName != null) return invalidName;
  const version = own(manifest, "version");
  if (!isText(version)) {
    return refuse(
      "missing-version",
      "The package manifest has no version string.",
    );
  }
  const invalidVersion = versionProblem(version);
  if (invalidVersion != null) return invalidVersion;

  const oseo = own(manifest, "oseo");
  if (oseo === undefined) {
    return { kind: "manifest", name, version, declarations: [] };
  }
  if (!isObject(oseo)) {
    return refuse("invalid-ffi-field", "The oseo field is not an object.");
  }
  const list = own(oseo, "ffi");
  if (list === undefined) {
    return { kind: "manifest", name, version, declarations: [] };
  }
  if (!Array.isArray(list)) {
    return refuse("invalid-ffi-field", "The oseo.ffi field is not an array.");
  }
  const declarations: string[] = [];
  const folded = new Set<string>();
  for (const entry of list) {
    if (!isText(entry)) {
      return refuse("invalid-ffi-field", "An oseo.ffi entry is not a string.");
    }
    const problem = declarationPathProblem(entry);
    if (problem != null) return problem;
    if (declarations.includes(entry)) {
      return refuse(
        "declaration-duplicate",
        `The oseo.ffi entry ${quote(entry)} is listed twice.`,
      );
    }
    const key = fold(entry);
    if (folded.has(key)) {
      return refuse(
        "declaration-case-variant",
        `The oseo.ffi entry ${quote(entry)} differs from another entry ` +
          "only in case or Unicode form.",
      );
    }
    folded.add(key);
    declarations.push(entry);
  }
  return { kind: "manifest", name, version, declarations };
}

/** One entry of the content snapshot. */
export type PackageTreeRecord =
  | { readonly kind: "directory"; readonly path: string }
  | {
      readonly kind: "file";
      readonly path: string;
      /** The file's length in bytes. */
      readonly size: bigint;
      /** The raw 32-byte SHA-256 digest of the file's bytes. */
      readonly sha256: Uint8Array;
    };

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function uint64(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value);
  return bytes;
}

/**
 * Hash a version 1 content snapshot. The stream is the ASCII bytes of
 * `oseo-package-tree-v1`, one zero byte, then one record per entry in the
 * order of the UTF-8 bytes of its `/`-separated package-relative path. A
 * record is one kind byte (0 for a directory, 1 for a file), the path's byte
 * length, and the path bytes. A file record then has the file's byte length
 * and its raw SHA-256 digest. Lengths are unsigned 64-bit big-endian
 * integers. The instance directory itself has no record.
 */
export function packageTreeDigest(
  records: Iterable<PackageTreeRecord>,
): string {
  const encoder = new TextEncoder();
  const entries = Array.from(records, (record) => ({
    record,
    path: encoder.encode(record.path),
  })).toSorted((left, right) => compareBytes(left.path, right.path));
  const hash = createHash("sha256");
  hash.update(encoder.encode(packageTreeDigestVersion));
  hash.update(new Uint8Array(1));
  let prior: Uint8Array | undefined;
  for (const { record, path } of entries) {
    if (prior != null && compareBytes(prior, path) === 0)
      throw new Error("A content snapshot names one path twice.");
    prior = path;
    hash.update(Uint8Array.of(record.kind === "file" ? 1 : 0));
    hash.update(uint64(BigInt(path.length)));
    hash.update(path);
    if (record.kind !== "file") continue;
    if (record.sha256.length !== 32)
      throw new Error("A content snapshot needs raw SHA-256 digests.");
    hash.update(uint64(record.size));
    hash.update(record.sha256);
  }
  return `${packageTreeDigestVersion}:${hash.digest("hex")}`;
}

/** An open file whose bytes and status come from one descriptor. */
export interface PackageTreeFile {
  stat(): Promise<BigIntStats>;
  readFile(): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** The filesystem operations of one snapshot, injectable to test races. */
export interface PackageTreeAccess {
  /** The real path, or a failure when it is not valid UTF-8. */
  realpath(path: string): Promise<string>;
  /** Status of the entry itself, never of a link's target. */
  lstat(path: string): Promise<BigIntStats>;
  readdir(path: string): Promise<readonly string[]>;
  /** Open for reading without following a link at the last component. */
  open(path: string): Promise<PackageTreeFile>;
}

/** The compiler host's filesystem, on Node.js and on Deno. */
export const hostPackageTreeAccess: PackageTreeAccess = {
  async realpath(path) {
    const bytes = await realpath(path, { encoding: "buffer" });
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  },
  lstat: (path) => lstat(path, { bigint: true }),
  readdir: (path) => readdir(path),
  async open(path) {
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    return {
      stat: () => file.stat({ bigint: true }),
      readFile: () => file.readFile(),
      close: () => file.close(),
    };
  },
};

function errorCode(cause: unknown): string | undefined {
  return cause instanceof Error && "code" in cause
    ? String(cause.code)
    : undefined;
}

interface ListedEntry {
  readonly kind: "directory" | "file";
  /** Package-relative path with `/` separators. Empty for the root. */
  readonly path: string;
  readonly native: string;
  readonly status: BigIntStats;
  /** Every name that a directory held when it was listed. */
  readonly names?: readonly string[];
}

async function listTree(
  access: PackageTreeAccess,
  root: string,
  rootStatus: BigIntStats,
): Promise<readonly ListedEntry[] | PackageFfiRefusal> {
  const listed: ListedEntry[] = [
    { kind: "directory", path: "", native: root, status: rootStatus },
  ];
  // The list grows while it is walked, which visits every directory once.
  for (let next = 0; next < listed.length; next++) {
    const directory = listed[next]!;
    if (directory.kind !== "directory") continue;
    const shown = directory.path === "" ? "." : directory.path;
    let names: readonly string[];
    try {
      // eslint-disable-next-line no-await-in-loop -- Walk in a fixed order.
      names = await access.readdir(directory.native);
    } catch {
      return refuse(
        "unreadable-entry",
        `The package directory ${quote(shown)} could not be read.`,
      );
    }
    listed[next] = { ...directory, names };
    for (const name of names) {
      const path = directory.path === "" ? name : directory.path + "/" + name;
      if (!name.isWellFormed() || /[\\/\uFFFD]/u.test(name)) {
        return refuse(
          "unrepresentable-path",
          `The package entry ${quote(path)} has no lossless spelling in ` +
            "a content snapshot.",
        );
      }
      const native = join(directory.native, name);
      let status: BigIntStats;
      try {
        // eslint-disable-next-line no-await-in-loop -- Walk in a fixed order.
        status = await access.lstat(native);
      } catch {
        return refuse(
          "unreadable-entry",
          `The package entry ${quote(path)} could not be inspected.`,
        );
      }
      const container = status.isDirectory() || status.isSymbolicLink();
      // Dependencies selected from here have their own identities.
      if (container && name === "node_modules") continue;
      if (container && fold(name) === "node_modules") {
        return refuse(
          "ambiguous-node-modules",
          `The package entry ${quote(path)} is a dependency directory ` +
            "only on a case-insensitive volume.",
        );
      }
      if (status.isSymbolicLink()) {
        return refuse(
          "symlink",
          `The package entry ${quote(path)} is a symbolic link.`,
        );
      }
      if (!status.isDirectory() && !status.isFile()) {
        return refuse(
          "special-file",
          `The package entry ${quote(path)} is not a regular file.`,
        );
      }
      listed.push({
        kind: status.isDirectory() ? "directory" : "file",
        path,
        native,
        status,
      });
    }
  }
  return listed;
}

interface FileBytes {
  readonly kind: "bytes";
  readonly bytes: Uint8Array;
  /** The descriptor's status after the read. */
  readonly status: BigIntStats;
}

/** Check and read a file through its open descriptor. */
async function readOpenFile(
  file: PackageTreeFile,
  entry: ListedEntry,
): Promise<FileBytes | PackageFfiRefusal> {
  const shown = quote(entry.path);
  const before = await file.stat();
  if (!before.isFile()) {
    return refuse(
      "special-file",
      `The package entry ${shown} is no longer a regular file.`,
    );
  }
  // The descriptor must be the file that the listing saw, unchanged.
  const listed = entry.status;
  if (
    before.dev !== listed.dev ||
    before.ino !== listed.ino ||
    before.size !== listed.size ||
    before.mtimeNs !== listed.mtimeNs ||
    before.ctimeNs !== listed.ctimeNs
  ) {
    return refuse(
      "file-changed",
      `The package file ${shown} changed after it was listed.`,
    );
  }
  const bytes = await file.readFile();
  const status = await file.stat();
  if (
    before.size !== BigInt(bytes.byteLength) ||
    before.size !== status.size ||
    before.mtimeNs !== status.mtimeNs ||
    before.ctimeNs !== status.ctimeNs
  ) {
    return refuse(
      "file-changed",
      `The package file ${shown} changed while it was being read.`,
    );
  }
  return { kind: "bytes", bytes, status };
}

/** Read one listed file once, through one descriptor. */
async function readListedFile(
  access: PackageTreeAccess,
  entry: ListedEntry,
): Promise<FileBytes | PackageFfiRefusal> {
  const shown = quote(entry.path);
  let file: PackageTreeFile;
  try {
    file = await access.open(entry.native);
  } catch (cause) {
    const code = errorCode(cause);
    if (code === "ELOOP" || code === "EMLINK") {
      return refuse(
        "symlink",
        `The package entry ${shown} became a symbolic link.`,
      );
    }
    return code === "ENOENT" || code === "ENOTDIR"
      ? refuse("file-changed", `The package file ${shown} disappeared.`)
      : refuse("unreadable-entry", `The package file ${shown} is unreadable.`);
  }
  let result: FileBytes | PackageFfiRefusal;
  try {
    result = await readOpenFile(file, entry);
  } catch {
    result = refuse(
      "unreadable-entry",
      `The package file ${shown} is unreadable.`,
    );
  }
  try {
    await file.close();
  } catch {
    // A failed close can report a read error that arrived late.
    return refuse(
      "unreadable-entry",
      `The package file ${shown} could not be closed.`,
    );
  }
  return result;
}

/**
 * Prove that the bytes describe the tree as it now stands. Each directory
 * is still that directory, not a link, and holds the listed names. Each
 * path still names the file whose descriptor supplied the bytes, unchanged
 * since the read. A path that passed through a link while it was read, or
 * an entry added, removed, or replaced, fails here.
 */
async function verifyTree(
  access: PackageTreeAccess,
  listed: readonly ListedEntry[],
  read: ReadonlyMap<string, BigIntStats>,
): Promise<PackageFfiRefusal | undefined> {
  for (const entry of listed) {
    const shown = quote(entry.path || ".");
    let current: BigIntStats | undefined;
    let names: readonly string[] | undefined;
    try {
      // eslint-disable-next-line no-await-in-loop -- Report the first change.
      current = await access.lstat(entry.native);
      if (entry.kind === "directory")
        // eslint-disable-next-line no-await-in-loop -- Report the first one.
        names = await access.readdir(entry.native);
    } catch {
      current = undefined;
    }
    if (entry.kind === "directory") {
      const prior = entry.status;
      if (
        current == null ||
        !current.isDirectory() ||
        current.dev !== prior.dev ||
        current.ino !== prior.ino
      ) {
        return refuse(
          "directory-changed",
          `The package directory ${shown} was replaced while the package ` +
            "was being read.",
        );
      }
      const expected = new Set(entry.names);
      if (
        names == null ||
        names.length !== expected.size ||
        !names.every((name) => expected.has(name))
      ) {
        return refuse(
          "directory-changed",
          `The entries of the package directory ${shown} changed while ` +
            "the package was being read.",
        );
      }
      continue;
    }
    const prior = read.get(entry.path);
    if (
      current == null ||
      prior == null ||
      !current.isFile() ||
      current.dev !== prior.dev ||
      current.ino !== prior.ino ||
      current.size !== prior.size ||
      current.mtimeNs !== prior.mtimeNs ||
      current.ctimeNs !== prior.ctimeNs
    ) {
      return refuse(
        "file-changed",
        `The package file ${shown} changed after it was read.`,
      );
    }
  }
  return undefined;
}

function sha256(bytes: Uint8Array): Uint8Array {
  return createHash("sha256").update(bytes).digest();
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function directoryPath(
  value: string,
): { readonly path: string } | PackageFfiRefusal {
  const url = /^file:\//iu.test(value) ? parseLocalFileUrl(value) : undefined;
  if (url == null || url.search !== "" || url.hash !== "") {
    return refuse(
      "invalid-url",
      `${quote(value)} is not a local file URL of a directory.`,
    );
  }
  try {
    const path = fileURLToPath(url);
    const trimmed = path.replace(/[\\/]+$/u, "");
    // The filesystem root is its own spelling.
    const isRoot = trimmed === "" || /^[A-Za-z]:$/u.test(trimmed);
    return { path: isRoot ? path : trimmed };
  } catch {
    return refuse(
      "invalid-url",
      `${quote(value)} names no directory on this host.`,
    );
  }
}

/**
 * Observe one installed instance with the host's filesystem. See
 * {@link snapshotPackageFfiWithAccess}.
 */
export function snapshotPackageFfi(
  request: PackageFfiRequest,
): Promise<PackageFfiInstance | PackageFfiRefusal> {
  return snapshotPackageFfiWithAccess(request, hostPackageTreeAccess);
}

/**
 * Compute the locked identity of a resolved instance and discover its
 * declarations. Every file in the instance is read exactly once, and the
 * digests, the parsed manifest, and each declaration's text all come from
 * those bytes. The listed paths are looked up in the snapshot and are never
 * used to open a file.
 *
 * This opens nothing. A result is an observation that an approval can be
 * compared with. It registers no binding and grants no native access.
 */
export async function snapshotPackageFfiWithAccess(
  request: PackageFfiRequest,
  access: PackageTreeAccess,
): Promise<PackageFfiInstance | PackageFfiRefusal> {
  const project = directoryPath(request.projectRootUrl);
  if ("kind" in project) return project;
  const instance = directoryPath(request.packageRootUrl);
  if ("kind" in instance) return instance;

  // A project may be opened through a link. Both spellings give one key.
  let projectRoot: string;
  try {
    projectRoot = await access.realpath(project.path);
    if (!(await access.lstat(projectRoot)).isDirectory())
      throw new Error("not a directory");
  } catch {
    return refuse("missing-project", "The project root is not a directory.");
  }
  // The graph names real directories. A link here would let the snapshot
  // describe a directory other than the one the graph resolved.
  const root = instance.path;
  let rootStatus: BigIntStats;
  try {
    if ((await access.realpath(root)) !== root) {
      return refuse(
        "noncanonical-package-root",
        "The package root is not the real path of the selected instance.",
      );
    }
    rootStatus = await access.lstat(root);
    if (!rootStatus.isDirectory()) throw new Error("not a directory");
  } catch {
    return refuse("missing-package", "The package root is not a directory.");
  }
  const rootUrl = fileModuleUrl(root);
  if (rootUrl == null) {
    return refuse("invalid-url", "No file URL names the package root.");
  }

  const location = derivePackageInstancePath(
    projectRoot,
    root,
    sep === "\\" ? "windows" : "posix",
  );
  if (location.kind !== "path") return location;

  const tree = await listTree(access, root, rootStatus);
  if ("kind" in tree) return tree;
  // The instance directory itself has no record.
  const listed = tree.slice(1);
  const entries = new Map(listed.map((entry) => [entry.path, entry]));

  const manifestEntry = entries.get("package.json");
  if (manifestEntry?.kind !== "file") {
    return refuse(
      "unreadable-manifest",
      "The package root has no package.json file.",
    );
  }
  const manifestRead = await readListedFile(access, manifestEntry);
  if (manifestRead.kind !== "bytes") return manifestRead;
  const manifestSha = sha256(manifestRead.bytes);
  const manifestDigest = "sha256:" + hex(manifestSha);
  if (manifestDigest !== request.manifestDigest) {
    return refuse(
      "manifest-changed",
      "The package manifest differs from the one that the build resolved.",
    );
  }
  const manifest = readPackageFfiManifest(manifestRead.bytes);
  if (manifest.kind !== "manifest") return manifest;

  const folded = new Map(listed.map((entry) => [fold(entry.path), entry]));
  for (const path of manifest.declarations) {
    const entry = entries.get(path.slice(2));
    if (entry == null) {
      return refuse(
        "declaration-missing",
        `The oseo.ffi entry ${quote(path)} names no file with that exact ` +
          "spelling in the package.",
      );
    }
    if (entry.kind !== "file") {
      return refuse(
        "declaration-not-file",
        `The oseo.ffi entry ${quote(path)} names a directory.`,
      );
    }
    const virtual = path.slice(2, -declarationSuffix.length) + ".ffi.js";
    const occupant = folded.get(fold(virtual));
    if (occupant != null) {
      return refuse(
        "virtual-path-occupied",
        `The package entry ${quote(occupant.path)} occupies the module ` +
          `path that the oseo.ffi entry ${quote(path)} reserves.`,
      );
    }
  }

  const wanted = new Set(manifest.declarations.map((path) => path.slice(2)));
  const sources = new Map<string, Uint8Array>();
  const files = new Map<string, string>();
  const read = new Map([[manifestEntry.path, manifestRead.status]]);
  const records: PackageTreeRecord[] = [];
  for (const entry of listed) {
    if (entry.kind === "directory") {
      records.push({ kind: "directory", path: entry.path });
      continue;
    }
    let bytes: Uint8Array;
    let digest: Uint8Array;
    if (entry === manifestEntry) {
      bytes = manifestRead.bytes;
      digest = manifestSha;
    } else {
      // eslint-disable-next-line no-await-in-loop -- One file in memory.
      const next = await readListedFile(access, entry);
      if (next.kind !== "bytes") return next;
      read.set(entry.path, next.status);
      bytes = next.bytes;
      digest = sha256(bytes);
    }
    if (wanted.has(entry.path)) sources.set(entry.path, bytes);
    files.set(entry.path, "sha256:" + hex(digest));
    records.push({
      kind: "file",
      path: entry.path,
      size: BigInt(bytes.byteLength),
      sha256: digest,
    });
  }

  const changed = await verifyTree(access, tree, read);
  if (changed != null) return changed;

  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const declarations: PackageFfiDeclaration[] = [];
  for (const path of manifest.declarations) {
    const relative = path.slice(2);
    const virtualPath = path.slice(0, -declarationSuffix.length) + ".ffi.js";
    const declarationUrl = fileModuleUrl(join(root, ...relative.split("/")));
    const virtualUrl = fileModuleUrl(
      join(root, ...virtualPath.slice(2).split("/")),
    );
    if (declarationUrl == null || virtualUrl == null) {
      return refuse(
        "unrepresentable-path",
        `No file URL names the oseo.ffi entry ${quote(path)}.`,
      );
    }
    let source: string;
    try {
      source = decoder.decode(sources.get(relative)!);
    } catch {
      return refuse(
        "declaration-encoding",
        `The oseo.ffi entry ${quote(path)} is not valid UTF-8.`,
      );
    }
    declarations.push({
      path,
      virtualPath,
      declarationUrl,
      virtualUrl,
      digest: files.get(relative)!,
      source,
    });
  }

  const directoryUrl = rootUrl.endsWith("/") ? rootUrl : rootUrl + "/";
  return {
    kind: "instance",
    identity: {
      instancePath: location.path,
      name: manifest.name,
      version: manifest.version,
      contentDigest: packageTreeDigest(records),
    },
    rootUrl: directoryUrl,
    manifestUrl: directoryUrl + "package.json",
    manifestDigest,
    declarations,
    files,
  };
}

/**
 * The snapshot's digest of the file that a canonical module URL names, or
 * nothing when the URL is outside the instance or below a pruned
 * *node\_modules* directory. A graph's source digest for the same module
 * must equal it, or the build read bytes that the identity does not cover.
 */
export function packageFfiFileDigest(
  instance: PackageFfiInstance,
  canonicalUrl: string,
): string | undefined {
  let root: string;
  let path: string;
  try {
    root = fileURLToPath(instance.rootUrl);
    path = fileURLToPath(canonicalUrl);
  } catch {
    return undefined;
  }
  if (!path.startsWith(root)) return undefined;
  const digest = instance.files.get(
    path.slice(root.length).split(sep).join("/"),
  );
  // Only the canonical spelling names the module that the graph loaded.
  return fileModuleUrl(path) === canonicalUrl ? digest : undefined;
}
