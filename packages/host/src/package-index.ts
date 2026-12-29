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

import { type BigIntStats, constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { canonicalizeFileModuleUrl } from "./module-url.ts";

/** An expected failure observing a path in the package index. */
export type PackageIndexFailure =
  | { readonly kind: "missing" }
  | { readonly kind: "io-error"; readonly message: string };

type PackagePath =
  | {
      readonly kind: "file" | "directory";
      readonly canonicalUrl: string;
    }
  | PackageIndexFailure;

type PackageRead =
  | {
      readonly kind: "file";
      readonly canonicalUrl: string;
      readonly bytes: Uint8Array;
    }
  | PackageIndexFailure;

/** Per-build observations of absolute local file URLs and their real paths. */
export interface PackageIndex {
  /** Observe the presence and kind of a file or directory. */
  probe(url: string): Promise<PackagePath>;
  /** Observe the canonical file URL and its bytes as one immutable snapshot. */
  read(url: string): Promise<PackageRead>;
}

/** Preserve the observed identity until a read can capture its bytes. */
interface ObservedPath {
  readonly kind: "file" | "directory";
  readonly canonicalUrl: string;
  readonly path: string;
  readonly status: BigIntStats;
}

type PathObservation = ObservedPath | PackageIndexFailure;

function localFileUrl(value: string): URL | undefined {
  const url = URL.parse(value);
  return url?.protocol === "file:" && url.hostname === "" ? url : undefined;
}

/** Parse an admitted module URL without consulting the filesystem. */
export function parseLocalFileUrl(value: string): URL | undefined {
  const url = localFileUrl(value);
  if (url == null || /%2f|%5c|%00/iu.test(url.pathname)) return undefined;
  try {
    decodeURIComponent(url.pathname);
    return url;
  } catch {
    return undefined;
  }
}

function ioError(message: string): PackageIndexFailure {
  return { kind: "io-error", message };
}

function pathFailure(cause: Error): PackageIndexFailure {
  const code = "code" in cause ? cause.code : undefined;
  switch (code) {
    case "ENOENT":
    case "ENOTDIR":
      return { kind: "missing" };
    case "ELOOP":
      return ioError("Too many symbolic links.");
    case "EACCES":
    case "EPERM":
    case "ENOTCAPABLE":
      return ioError("Permission denied.");
    default:
      return ioError("The host could not inspect the file.");
  }
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function observationsConflict(
  left: PathObservation,
  right: PathObservation,
): boolean {
  return (
    left.kind !== right.kind ||
    ("path" in left && "path" in right && left.path !== right.path)
  );
}

/** Decode the real path without replacing bytes and selecting another file. */
async function decodeRealPath(path: string): Promise<string> {
  const bytes = await realpath(path, { encoding: "buffer" });
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
}

/**
 * Spell a real path as module identities are spelled, and accept the URL only
 * if it names that exact path. Two paths therefore never share a URL.
 */
function canonicalFileUrl(path: string): string | undefined {
  const url = canonicalizeFileModuleUrl(pathToFileURL(path));
  if (fileURLToPath(url) === path) return url;

  // A trailing sentinel keeps the URL parser from trimming a control byte
  // before it percent-encodes the path.
  const preserved = canonicalizeFileModuleUrl(pathToFileURL(path + "x")).slice(
    0,
    -1,
  );
  return fileURLToPath(preserved) === path ? preserved : undefined;
}

async function readObservedFile(path: ObservedPath): Promise<PackageRead> {
  try {
    const file = await open(
      path.path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const before = await file.stat({ bigint: true });
      if (!before.isFile() || !sameFile(before, path.status)) {
        return ioError("The file changed after its path was observed.");
      }
      const bytes = await file.readFile();
      const after = await file.stat({ bigint: true });
      const [currentPath, current] = await Promise.all([
        decodeRealPath(path.path),
        stat(path.path, { bigint: true }),
      ]);
      if (
        currentPath !== path.path ||
        !sameFile(before, current) ||
        before.size !== BigInt(bytes.byteLength) ||
        before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs
      ) {
        return ioError("The file changed while it was being read.");
      }
      return { kind: "file", canonicalUrl: path.canonicalUrl, bytes };
    } finally {
      await file.close();
    }
  } catch (cause) {
    const failure = pathFailure(cause instanceof Error ? cause : new Error());
    return failure.kind === "missing"
      ? ioError("The file disappeared after its path was observed.")
      : failure;
  }
}

type PathSpellings =
  | { readonly kind: "spellings"; readonly paths: readonly string[] }
  | PackageIndexFailure;

interface PackagePathAccess {
  readonly realpath: (path: string) => Promise<string>;
  readonly stat: (path: string) => Promise<BigIntStats>;
}

/**
 * Observe a filesystem tree on demand on either supported compiler host.
 * One index pins each spelling's real path and each real file's first read.
 */
export function createPackageIndex(): PackageIndex {
  return createPackageIndexWithPathAccess({
    realpath: decodeRealPath,
    stat: (path) => stat(path, { bigint: true }),
  });
}

/** Inject path inspection to exercise changes between filesystem operations. */
export function createPackageIndexWithPathAccess(
  access: PackagePathAccess,
): PackageIndex {
  const pendingPaths = new Map<string, Promise<PathObservation>>();
  const paths = new Map<string, PathObservation>();
  const reads = new Map<string, Promise<PackageRead>>();
  const realDirectories = new Set<string>();
  const lexicalDirectories = new Set<string>();
  // Publish path observations in order so a concurrent alias cannot leave
  // the same spelling pinned to two different real paths.
  let probeQueue = Promise.resolve();

  function requiresDirectory(path: string): boolean {
    return realDirectories.has(path) || lexicalDirectories.has(path);
  }

  function ancestorDirectories(
    path: string,
    mode: "real" | "lexical",
    staged?: ReadonlyMap<string, PathObservation>,
  ): readonly string[] | undefined {
    const ancestors: string[] = [];
    let child = path;
    let parent = dirname(child);
    while (parent !== child) {
      const prior = staged?.get(parent) ?? paths.get(parent);
      if (
        prior?.kind === "file" ||
        prior?.kind === "missing" ||
        (mode === "real" &&
          prior?.kind === "directory" &&
          prior.path !== parent)
      ) {
        return undefined;
      }
      ancestors.push(parent);
      child = parent;
      parent = dirname(child);
    }
    return ancestors;
  }

  function expectedDirectory(path: string): string | undefined {
    const known = paths.get(path);
    if (known?.kind === "directory") return known.path;
    return realDirectories.has(path) ? path : undefined;
  }

  async function verifyDirectoryAliases(
    canonicalPath: string,
    ancestors: readonly string[],
  ): Promise<PackageIndexFailure | undefined> {
    for (const ancestor of ancestors) {
      const expected = expectedDirectory(ancestor);
      if (expected == null) continue;
      const prefix = expected.endsWith(sep) ? expected : expected + sep;
      if (
        expected === ancestor &&
        (canonicalPath === expected || canonicalPath.startsWith(prefix))
      ) {
        continue;
      }
      // A child can have its own symlink. Check its parent before concluding
      // that the directory itself moved.
      try {
        // eslint-disable-next-line no-await-in-loop -- Verify in path order.
        if ((await access.realpath(ancestor)) === expected) continue;
      } catch {
        return ioError("An observed ancestor directory could not be verified.");
      }
      return ioError("An observed ancestor directory was redirected.");
    }
    return undefined;
  }

  async function missingPath(path: string): Promise<PackageIndexFailure> {
    if (requiresDirectory(path)) {
      return ioError("An observed ancestor directory disappeared.");
    }
    let child = path;
    let parent = dirname(child);
    while (parent !== child) {
      const known = paths.get(parent);
      if (known?.kind === "file" || known?.kind === "missing") break;
      if (known?.kind === "directory" || requiresDirectory(parent)) {
        const expected = expectedDirectory(parent);
        try {
          // eslint-disable-next-line no-await-in-loop -- Check the closest.
          const actual = await access.realpath(parent);
          if (expected != null && expected !== actual) {
            return ioError("An observed ancestor directory was redirected.");
          }
          // eslint-disable-next-line no-await-in-loop -- Check the closest.
          if ((await access.stat(actual)).isDirectory()) break;
        } catch {
          return ioError(
            "An observed ancestor directory could not be verified.",
          );
        }
        return ioError("An observed ancestor path is no longer a directory.");
      }
      child = parent;
      parent = dirname(child);
    }
    return { kind: "missing" };
  }

  /**
   * A newly known directory alias can connect already observed descendants.
   * Prepare the whole mapping before making any of it visible.
   */
  async function reconcileDescendants(
    alias: string,
    directory: string,
  ): Promise<PackageIndexFailure | undefined> {
    const descendants = new Map<string, PathObservation>();
    const directories = new Set<string>();
    const prefix = alias.endsWith(sep) ? alias : alias + sep;
    const known = [...paths].filter(
      ([spelling, observed]) =>
        spelling.startsWith(prefix) && observed.kind !== "io-error",
    );
    // Project directory aliases before their children can depend on them.
    known.sort(([left], [right]) => left.length - right.length);
    for (const [spelling, observed] of known) {
      const projected = join(directory, relative(alias, spelling));
      // eslint-disable-next-line no-await-in-loop -- Project in path order.
      const equivalent = await equivalentPaths(projected, descendants);
      if (equivalent.kind !== "spellings") return equivalent;
      for (const destination of equivalent.paths) {
        const prior = descendants.get(destination) ?? paths.get(destination);
        if (prior != null && observationsConflict(prior, observed)) {
          return ioError(
            "A directory alias connects conflicting observations.",
          );
        }
        if (
          observed.kind !== "directory" &&
          (directories.has(destination) || requiresDirectory(destination))
        ) {
          return ioError("An observed descendant was already a directory.");
        }
        if ("path" in observed) {
          if (
            realDirectories.has(destination) &&
            observed.path !== destination
          ) {
            return ioError("An observed descendant directory was redirected.");
          }
          const ancestors = ancestorDirectories(
            destination,
            "lexical",
            descendants,
          );
          if (ancestors == null) {
            return ioError("An ancestor of an observed descendant changed.");
          }
          for (const ancestor of ancestors) directories.add(ancestor);
        }
        descendants.set(destination, observed);
      }
    }
    for (const [spelling, observed] of descendants)
      paths.set(spelling, observed);
    for (const ancestor of directories) lexicalDirectories.add(ancestor);
    return undefined;
  }

  async function recordPath(
    path: string,
    observed: ObservedPath,
  ): Promise<PathObservation> {
    const canonicalPath = observed.path;
    if (realDirectories.has(path) && path !== canonicalPath) {
      return ioError("A directory in an observed real path was redirected.");
    }
    if (
      observed.kind === "file" &&
      (requiresDirectory(path) || requiresDirectory(canonicalPath))
    ) {
      return ioError("The file path was already observed as a directory.");
    }
    const real = ancestorDirectories(canonicalPath, "real");
    const lexical =
      path === canonicalPath ? real : ancestorDirectories(path, "lexical");
    if (real == null || lexical == null) {
      return ioError("An ancestor directory changed during the build.");
    }
    const redirected = await verifyDirectoryAliases(canonicalPath, lexical);
    if (redirected != null) return redirected;
    if (
      observed.kind === "directory" &&
      path !== canonicalPath &&
      paths.get(path)?.kind !== "directory"
    ) {
      const conflict = await reconcileDescendants(path, canonicalPath);
      if (conflict != null) return conflict;
    }
    for (const ancestor of real) realDirectories.add(ancestor);
    for (const ancestor of lexical) lexicalDirectories.add(ancestor);
    paths.set(canonicalPath, observed);
    return observed;
  }

  async function inspect(path: string): Promise<PathObservation> {
    let canonicalPath: string | undefined;
    try {
      canonicalPath = await access.realpath(path);
      const prior = paths.get(canonicalPath);
      if (prior != null) {
        if (prior.kind === "missing") {
          return ioError(
            "The file appeared after its path was observed missing.",
          );
        }
        if ("path" in prior && prior.path !== canonicalPath) {
          return ioError(
            "The canonical path was observed at another real path.",
          );
        }
        return "path" in prior ? await recordPath(path, prior) : prior;
      }
      const status = await access.stat(canonicalPath);
      const kind = status.isFile()
        ? "file"
        : status.isDirectory()
          ? "directory"
          : undefined;
      if (kind == null) {
        const failure = ioError("The path is neither a file nor a directory.");
        paths.set(canonicalPath, failure);
        return failure;
      }
      const canonicalUrl = canonicalFileUrl(canonicalPath);
      if (canonicalUrl == null) {
        const failure = ioError(
          "The real path cannot be represented as a file URL.",
        );
        paths.set(canonicalPath, failure);
        return failure;
      }
      return await recordPath(path, {
        kind,
        canonicalUrl,
        path: canonicalPath,
        status,
      });
    } catch (cause) {
      const failure = pathFailure(cause instanceof Error ? cause : new Error());
      if (canonicalPath == null) {
        return failure.kind === "missing" ? await missingPath(path) : failure;
      }

      const result =
        failure.kind === "missing"
          ? ioError("The file disappeared after its real path was observed.")
          : failure;
      paths.set(canonicalPath, result);
      return result;
    }
  }

  /** A known directory symlink makes its descendant spellings equivalent. */
  async function equivalentPaths(
    path: string,
    staged?: ReadonlyMap<string, PathObservation>,
  ): Promise<PathSpellings> {
    const spellings = [path];
    let current = path;
    while (true) {
      let projected: string | undefined;
      let child = current;
      let parent = dirname(child);
      while (parent !== child) {
        const prior = staged?.get(parent) ?? paths.get(parent);
        if (prior?.kind === "directory" && prior.path !== parent) {
          try {
            // eslint-disable-next-line no-await-in-loop -- Check each alias.
            if ((await access.realpath(parent)) !== prior.path) {
              return ioError("An observed ancestor directory was redirected.");
            }
          } catch {
            return ioError(
              "An observed ancestor directory could not be verified.",
            );
          }
          projected ??= join(prior.path, relative(parent, current));
        }
        child = parent;
        parent = dirname(child);
      }
      if (projected == null) return { kind: "spellings", paths: spellings };
      if (spellings.includes(projected)) {
        return ioError("Observed directory aliases form a cycle.");
      }
      spellings.push(projected);
      current = projected;
    }
  }

  async function inspectSpellings(path: string): Promise<PathObservation> {
    const spellings = await equivalentPaths(path);
    if (spellings.kind !== "spellings") return spellings;
    let prior: PathObservation | undefined;
    for (const spelling of spellings.paths) {
      const current = paths.get(spelling);
      if (current == null) continue;
      if (prior != null && observationsConflict(prior, current)) {
        return ioError("Equivalent path observations conflict.");
      }
      prior ??= current;
    }

    const observed =
      prior == null
        ? await inspect(path)
        : "path" in prior
          ? await recordPath(path, prior)
          : prior;
    for (const spelling of spellings.paths.slice(1)) {
      // eslint-disable-next-line no-await-in-loop -- Check each spelling.
      const checked = await checkEquivalentSpelling(spelling, observed);
      if (checked.kind === "io-error") return checked;
    }
    // An alias-specific I/O error must not replace a real path observation.
    if (observed.kind !== "io-error") {
      for (const spelling of spellings.paths) paths.set(spelling, observed);
    }
    return observed;
  }

  function checkEquivalentSpelling(
    path: string,
    observed: PathObservation,
  ): Promise<PathObservation> {
    if (observed.kind === "missing") return missingPath(path);
    if ("path" in observed) return recordPath(path, observed);
    return Promise.resolve(observed);
  }

  function observePath(path: string): Promise<PathObservation> {
    const observed = paths.get(path);
    if (observed != null) return Promise.resolve(observed);
    const pending = pendingPaths.get(path);
    if (pending != null) return pending;

    const next = probeQueue.then(async () => {
      const result = paths.get(path) ?? (await inspectSpellings(path));
      paths.set(path, result);
      pendingPaths.delete(path);
      return result;
    });
    pendingPaths.set(path, next);
    probeQueue = next.then(() => undefined);
    return next;
  }

  async function observe(url: string): Promise<PathObservation> {
    const parsed = localFileUrl(url);
    if (parsed == null) return ioError("Invalid local file URL.");
    let path: string;
    try {
      path = fileURLToPath(parsed);
    } catch {
      return ioError("Invalid local file URL for this host.");
    }
    const result = await observePath(resolve(path));
    // Trailing separators share the path observation but require a directory.
    return path.endsWith(sep) && result.kind === "file"
      ? { kind: "missing" }
      : result;
  }

  return {
    async probe(url) {
      const result = await observe(url);
      if ("canonicalUrl" in result) {
        return { kind: result.kind, canonicalUrl: result.canonicalUrl };
      }
      return result;
    },
    async read(url) {
      const result = await observe(url);
      if (!("canonicalUrl" in result)) return result;
      if (result.kind === "directory")
        return ioError("The path is a directory.");
      const pending = reads.get(result.path);
      if (pending != null) return await pending;

      const next = readObservedFile(result);
      reads.set(result.path, next);
      return await next;
    },
  };
}
