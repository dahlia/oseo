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
import { fileURLToPath, pathToFileURL } from "node:url";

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

/** Parse a local file URL without consulting the filesystem. */
export function parseLocalFileUrl(value: string): URL | undefined {
  const url = URL.parse(value);
  if (
    url?.protocol !== "file:" ||
    url.hostname !== "" ||
    /%2f|%5c|%00/iu.test(url.pathname)
  ) {
    return undefined;
  }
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
        realpath(path.path),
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

/**
 * Observe a filesystem tree on demand on either supported compiler host.
 * One index pins each spelling's real path and each real file's first read.
 */
export function createPackageIndex(): PackageIndex {
  const paths = new Map<string, Promise<PathObservation>>();
  const realPaths = new Map<string, PathObservation>();
  const reads = new Map<string, Promise<PackageRead>>();

  function remember(
    path: string,
    observation: PathObservation,
  ): PathObservation {
    const first = realPaths.get(path);
    if (first != null) return first;
    realPaths.set(path, observation);
    return observation;
  }

  async function inspect(path: string): Promise<PathObservation> {
    let canonicalPath = path;
    try {
      canonicalPath = await realpath(path);
      const prior = realPaths.get(canonicalPath);
      if (prior != null) {
        return prior.kind === "missing"
          ? ioError("The file appeared after its path was observed missing.")
          : prior;
      }
      const status = await stat(canonicalPath, { bigint: true });
      const kind = status.isFile()
        ? "file"
        : status.isDirectory()
          ? "directory"
          : undefined;
      return remember(
        canonicalPath,
        kind == null
          ? ioError("The path is neither a file nor a directory.")
          : {
              kind,
              canonicalUrl: pathToFileURL(canonicalPath).href,
              path: canonicalPath,
              status,
            },
      );
    } catch (cause) {
      return remember(
        canonicalPath,
        pathFailure(cause instanceof Error ? cause : new Error()),
      );
    }
  }

  function observe(url: string): Promise<PathObservation> {
    const parsed = parseLocalFileUrl(url);
    if (parsed == null) {
      return Promise.resolve(ioError("Invalid local file URL."));
    }
    let path: string;
    try {
      path = fileURLToPath(parsed);
    } catch {
      return Promise.resolve(ioError("Invalid local file URL for this host."));
    }
    const pending = paths.get(path);
    if (pending != null) return pending;
    const observed = realPaths.get(path);
    if (observed != null) return Promise.resolve(observed);

    const next = inspect(path);
    paths.set(path, next);
    return next;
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
