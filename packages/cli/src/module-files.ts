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
  type CompilerHost,
  type Diagnostic,
  type FileFingerprint,
  type LoadedJsonModule,
  type LoadedModuleSource,
  type ModuleFileObservation,
  type ModuleLoader,
  type ModuleResolutionResult,
  type ModuleResolver,
  type ModuleRootObservation,
} from "@oseo/compiler";
import {
  type FileModuleResolution,
  createFileModuleLoader,
  createFileModuleResolution,
  createPackageIndex,
  fileModuleResolutionFindings,
  fileModuleResolver,
  fileModuleUrl,
  hashModuleSource,
  readsLocalFiles,
} from "@oseo/host";
import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The module that an entry or Script path names. */
export interface EntryIdentity {
  /** Installed entries require the Module goal independent of syntax. */
  readonly installed?: true;
  readonly canonicalId: string;
  /** What the caller tells graph discovery about this root. */
  readonly root: ModuleRootObservation;
  /**
   * The text was supplied for a path that holds no file, so resolution has to
   * recognize this identity without looking for one.
   */
  readonly fileless: boolean;
}

/** An entry's text, identified already when one read established both. */
export interface EntryFile {
  readonly identity?: EntryIdentity;
  readonly source: string;
  readonly sourceHash: string;
}

/** An entry that the host found and refused. */
export interface EntryRefusal {
  readonly diagnostics: readonly Diagnostic[];
}

/** One build's module files. Every member shares the same observations. */
export interface ModuleFiles extends Pick<
  FileModuleResolution,
  "recordScriptGoal"
> {
  readonly loader: ModuleLoader;
  readonly resolver: ModuleResolver;
  /**
   * Identify a path whose text did not come from {@link readEntry}. Rejects
   * when the host cannot turn the path into a URL.
   */
  identifyEntry(path: string): Promise<EntryIdentity | EntryRefusal>;
  /**
   * Read an entry. Rejects when the path has no readable text. A caller that
   * checked the file while reading it passes the text that it `verified`, and
   * no other text is then accepted.
   */
  readEntry(path: string, verified?: string): Promise<EntryFile | EntryRefusal>;
}

/** An entry whose text did not come from {@link ModuleFiles.readEntry}. */
export function suppliedEntry(source: string): EntryFile {
  return { source, sourceHash: hashModuleSource(source) };
}

/** Turn a local file URL into a URL, and leave any other path as written. */
export function sourceReadLocation(sourceId: string): string | URL {
  try {
    const url = new URL(sourceId);
    return url.protocol === "file:" ? url : sourceId;
  } catch {
    return sourceId;
  }
}

/** The absolute URL of a path, compared as text. */
async function writtenUrl(host: CompilerHost, path: string): Promise<string> {
  return host.canonicalizeFile == null
    ? new URL(path).href
    : await host.canonicalizeFile(path);
}

interface EntryLocation {
  /** Whether the path as written opens something. */
  readonly opens: boolean;
  readonly url: string;
}

/**
 * Locate the file that a path opens. An operating system follows a symbolic
 * link before the ".." after it, and refuses "absent/../main.js" and
 * "main.js/". A URL expresses none of that, so the written path decides, and
 * a path that opens another file than its URL is replaced by the real path.
 */
async function locateEntry(
  host: CompilerHost,
  path: string,
): Promise<EntryLocation> {
  const url = await writtenUrl(host, path);
  // Only a file URL is read as one. "a:b" is an ordinary file name.
  if (host.describeFile == null || sourceReadLocation(path) instanceof URL) {
    return { opens: true, url };
  }
  const [written, normalized] = await Promise.all([
    host.describeFile(path),
    host.describeFile(fileURLToPath(url)),
  ]);
  if (written == null) {
    // Deno cannot name a real path that is not valid UTF-8, but opens it.
    if (await opensRegularFile(path)) {
      throw new Error("The host cannot identify the entry.");
    }
    return { opens: false, url };
  }
  if (isSameFile(written, normalized)) return { opens: true, url };
  const opened = fileModuleUrl(written.realPath);
  // A real path that is not valid UTF-8 can read as the path of another file.
  if (
    opened == null ||
    !isSameFile(written, await host.describeFile(written.realPath))
  ) {
    throw new Error("No file URL names the entry.");
  }
  return { opens: true, url: opened };
}

function isSameFile(
  left: FileFingerprint,
  right: FileFingerprint | undefined,
): boolean {
  return (
    left.realPath === right?.realPath &&
    left.device === right.device &&
    left.inode === right.inode
  );
}

/**
 * Name a file that does not exist through the real path of its nearest
 * existing directory, as the modules beside it are named.
 */
export async function filelessUrl(
  host: CompilerHost,
  path: string,
  url: string = path,
): Promise<string> {
  // A URL drops a link before ".." and a control character at the end, so
  // the search starts from the path as it was written.
  const location = sourceReadLocation(path);
  let directory: string;
  try {
    directory = location instanceof URL ? fileURLToPath(location) : location;
  } catch {
    return url;
  }
  const missing: string[] = [];
  while (dirname(directory) !== directory) {
    missing.unshift(basename(directory));
    directory = dirname(directory);
    // eslint-disable-next-line no-await-in-loop -- Stop at the nearest one.
    const existing = await host.describeFile?.(directory);
    if (existing != null) {
      return fileModuleUrl(join(existing.realPath, ...missing)) ?? url;
    }
  }
  return url;
}

const unidentifiedFile: ReadonlySet<string> = new Set([
  fileModuleResolutionFindings.directory.reason,
  fileModuleResolutionFindings.invalidFileUrl.reason,
  fileModuleResolutionFindings.missingFile.reason,
  fileModuleResolutionFindings.unreadableFile.reason,
]);

/** Whether lookup failed before it found a file to apply a policy to. */
function findsNoFile(result: ModuleResolutionResult): boolean {
  return result.diagnostics.every(({ packageProvenance }) =>
    unidentifiedFile.has(packageProvenance?.classification.reason ?? ""),
  );
}

/**
 * Whether a path opens a regular file. The index's refusal of such a file is
 * final: reading it anyway would give it an identity below the wrong
 * directory and hide that a link led to it.
 */
async function opensRegularFile(path: string): Promise<boolean> {
  try {
    return (await stat(sourceReadLocation(path))).isFile();
  } catch {
    return false;
  }
}

/**
 * The CLI chooses an entry's goal and never makes it a JSON module, so the
 * format its name suggests does not describe it.
 */
export function entryObservation(
  observation: ModuleFileObservation | undefined,
  sourceDigest?: string,
): ModuleFileObservation {
  const { format, ...facts } = observation ?? {};
  return {
    ...facts,
    ...(format == null || format === "json" ? null : { format }),
    ...(sourceDigest == null ? null : { sourceDigest }),
  };
}

/** Resolve and read files through an index of the filesystem. */
function indexedFiles(
  host: CompilerHost,
  runtimeAbiVersion: string,
  extraConditions: readonly string[],
  projectRootUrl?: string,
): ModuleFiles {
  const index = createPackageIndex();
  const files = createFileModuleResolution(index, {
    runtimeAbiVersion,
    extraConditions,
    ...(projectRootUrl == null ? null : { projectRootUrl }),
  });
  /**
   * The text of an indexed entry. The loader strips a byte order mark from a
   * JSON module, but an entry with a JSON name is still JavaScript.
   */
  const entryText = async (
    canonicalId: string,
    loaded: LoadedModuleSource | LoadedJsonModule,
  ): Promise<string> => {
    if (loaded.kind !== "json") return loaded.source;
    const file = await index.read(canonicalId);
    if (file.kind !== "file") throw new Error("The entry was not read.");
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(file.bytes);
  };
  return {
    ...files,
    async identifyEntry(path) {
      const { opens, url } = await locateEntry(host, path);
      const fileless = async (): Promise<EntryIdentity> => ({
        canonicalId: await filelessUrl(host, path, url),
        fileless: true,
        root: { writtenPath: path },
      });
      if (!opens) return await fileless();
      const result = await files.resolveEntry(url);
      const { canonicalId, observation } = result;
      if (canonicalId != null) {
        return {
          canonicalId,
          ...(result.installed ? { installed: true } : null),
          fileless: false,
          root: {
            observation: entryObservation(observation),
            writtenPath: path,
          },
        };
      }
      return findsNoFile(result) && !(await opensRegularFile(path))
        ? await fileless()
        : result;
    },
    async readEntry(path, verified) {
      // A pipe has text without being a file that the index can identify, and
      // a path that opens nothing fails here as the host reports it.
      const read = async (): Promise<EntryFile> =>
        suppliedEntry(
          verified ?? (await host.readTextFile(sourceReadLocation(path))),
        );
      const { opens, url } = await locateEntry(host, path);
      if (!opens) return await read();
      const result = await files.resolveEntry(url);
      const { canonicalId, observation } = result;
      if (canonicalId == null) {
        if (!findsNoFile(result)) return result;
        const entry = await read();
        return (await opensRegularFile(path)) ? result : entry;
      }
      const loaded = await files.loader.load(canonicalId);
      if (loaded.source == null) throw new Error("The entry was not read.");
      const source = await entryText(canonicalId, loaded.source);
      if (verified != null && verified !== source) {
        throw new Error("The entry changed while it was being read.");
      }
      return {
        identity: {
          canonicalId,
          ...(result.installed ? { installed: true } : null),
          fileless: false,
          root: {
            observation: entryObservation(
              observation,
              loaded.observation?.sourceDigest,
            ),
            writtenPath: path,
          },
        },
        source,
        sourceHash: loaded.source.sourceHash,
      };
    },
  };
}

/** Compare URLs only, for a host that supplies its own text. */
function suppliedFiles(
  host: CompilerHost,
  runtimeAbiVersion: string,
): ModuleFiles {
  return {
    loader: createFileModuleLoader(host, runtimeAbiVersion),
    resolver: fileModuleResolver,
    async identifyEntry(path) {
      return {
        canonicalId: await writtenUrl(host, path),
        fileless: false,
        root: { writtenPath: path },
      };
    },
    async readEntry(path, verified) {
      return suppliedEntry(
        verified ?? (await host.readTextFile(sourceReadLocation(path))),
      );
    },
  };
}

/** Open the module files of one build. */
export function openModuleFiles(
  host: CompilerHost,
  runtimeAbiVersion: string,
  extraConditions: readonly string[] = [],
  projectRootUrl?: string,
): ModuleFiles {
  return readsLocalFiles(host)
    ? indexedFiles(host, runtimeAbiVersion, extraConditions, projectRootUrl)
    : suppliedFiles(host, runtimeAbiVersion);
}

/** Load the entry as the text that goal selection saw. */
export function entryLoader(
  loader: ModuleLoader,
  { canonicalId, root }: EntryIdentity,
  { source, sourceHash }: EntryFile,
): ModuleLoader {
  const loaded: LoadedModuleSource = {
    source,
    sourceHash,
    sourceId: canonicalId,
  };
  return {
    load(id, referrer) {
      if (id !== canonicalId) return loader.load(id, referrer);
      return Promise.resolve({
        diagnostics: [],
        ...(root.observation && { observation: root.observation }),
        source: loaded,
      });
    },
  };
}
