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

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  RuntimeAsset,
  RuntimeInputProvider,
} from "../../packages/compiler/src/index.ts";
import { cRuntimeProvider } from "../../packages/runtime-c/src/index.ts";

/**
 * Composition of the F4-09 completion candidate. Gate G-NIO is closed, so
 * the candidate is not a runtime asset: it is two new files and one patch
 * to six default assets, all under *tests/native-io/completion-candidate/*.
 * Only this module applies the patch, and it writes the patched copies
 * outside the repository.
 */
const candidate = new URL("completion-candidate/", import.meta.url);
const prefix = "packages/runtime-c/native/";

/** One hunk as the exact lines it replaces and the lines it leaves. */
interface Hunk {
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/** The hunks of *default-runtime.patch*, keyed by runtime asset name. */
export function parseCandidatePatch(
  patch: string,
): ReadonlyMap<string, readonly Hunk[]> {
  const files = new Map<string, Hunk[]>();
  let hunks: Hunk[] | undefined;
  let before: string[] | undefined;
  let after: string[] | undefined;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("--- ")) {
      if (!line.startsWith("--- a/" + prefix)) {
        throw new Error("The candidate patch names a foreign file: " + line);
      }
      const name = line.slice(("--- a/" + prefix).length);
      if (files.has(name) || name.includes("/")) {
        throw new Error("The candidate patch repeats or nests " + name + ".");
      }
      hunks = [];
      before = undefined;
      files.set(name, hunks);
    } else if (line.startsWith("+++ ")) {
      const name = [...files.keys()].at(-1);
      if (line !== "+++ b/" + prefix + name || before != null) {
        throw new Error("The candidate patch renames a file: " + line);
      }
    } else if (line.startsWith("@@")) {
      if (hunks == null) throw new Error("A hunk precedes its file header.");
      before = [];
      after = [];
      hunks.push({ before, after });
    } else if (before == null || after == null) {
      throw new Error("Unexpected candidate patch line: " + line);
    } else if (line.startsWith("-")) {
      before.push(line.slice(1));
    } else if (line.startsWith("+")) {
      after.push(line.slice(1));
    } else if (line === "" || line.startsWith(" ")) {
      before.push(line.slice(1));
      after.push(line.slice(1));
    } else {
      throw new Error("Unexpected candidate patch line: " + line);
    }
  }
  return files;
}

/**
 * Apply hunks by content. Each hunk's old lines must occur exactly once,
 * after the previous hunk, so drift in a default asset fails here and is
 * never patched at a guessed position.
 */
export function applyCandidateHunks(
  name: string,
  source: string,
  hunks: readonly Hunk[],
): string {
  const lines = source.split("\n");
  let from = 0;
  for (const [index, hunk] of hunks.entries()) {
    const matches: number[] = [];
    for (let at = 0; at + hunk.before.length <= lines.length; at += 1) {
      if (hunk.before.every((line, offset) => lines[at + offset] === line)) {
        matches.push(at);
      }
    }
    const [at] = matches;
    if (matches.length !== 1 || at == null || at < from) {
      throw new Error(
        `Hunk ${index + 1} of ${name} matches ${matches.length} places; ` +
          "regenerate the completion candidate patch.",
      );
    }
    lines.splice(at, hunk.before.length, ...hunk.after);
    from = at + hunk.after.length;
  }
  return lines.join("\n");
}

/** The candidate's own runtime files, which a landing would add as assets. */
export const completionCandidateAssets: readonly RuntimeAsset[] = [
  {
    kind: "header",
    name: "runtime_ffi_completion.h",
    url: new URL("runtime_ffi_completion.h", candidate),
  },
  {
    kind: "source",
    name: "runtime_ffi_completion.c",
    url: new URL("runtime_ffi_completion.c", candidate),
  },
];

/** Names of the default assets the candidate patch changes. */
export async function patchedAssetNames(): Promise<readonly string[]> {
  const patch = await readFile(
    new URL("default-runtime.patch", candidate),
    "utf8",
  );
  return [...parseCandidatePatch(patch).keys()];
}

/**
 * Writes the patched copies of the default assets into `directory` and
 * returns the candidate runtime's complete asset list: every default
 * asset, with the patched ones replaced, followed by the candidate's own.
 */
export async function composeCompletionCandidate(
  directory: string,
): Promise<readonly RuntimeAsset[]> {
  const patch = await readFile(
    new URL("default-runtime.patch", candidate),
    "utf8",
  );
  const files = parseCandidatePatch(patch);
  const defaults = cRuntimeProvider.getRuntimeInput().assets;
  for (const name of files.keys()) {
    if (!defaults.some((asset) => asset.name === name)) {
      throw new Error("The candidate patch names no default asset: " + name);
    }
  }
  const assets = await Promise.all(
    defaults.map(async (asset): Promise<RuntimeAsset> => {
      const hunks = files.get(asset.name);
      if (hunks == null) return asset;
      const source = await readFile(asset.url, "utf8");
      const path = join(directory, asset.name);
      await writeFile(path, applyCandidateHunks(asset.name, source, hunks));
      return { kind: asset.kind, name: asset.name, url: pathToFileURL(path) };
    }),
  );
  return [...assets, ...completionCandidateAssets];
}

const fixture = (name: string) =>
  new URL("../fixtures/ffi-completion/" + name, import.meta.url);
const nativeIo = (name: string) => new URL(name, import.meta.url);

/** The compiled entries of the fixture: the start glue and the mapping. */
export interface CompletionEntries {
  readonly start: URL;
  readonly settle: URL;
}

export const completionEntries: CompletionEntries = {
  start: fixture("start.ts"),
  settle: fixture("settle.js"),
};

/**
 * The fixture runtime over `assets`: the deterministic completion source,
 * its bridge declaration, and the two compiled entries.
 */
export function completionFixtureRuntime(
  assets: readonly RuntimeAsset[],
  bridgeHeader: URL = fixture("completion_bridge.h"),
): RuntimeInputProvider {
  const original = cRuntimeProvider.getRuntimeInput();
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...assets,
        {
          kind: "header",
          name: "deterministic-clock.h",
          url: nativeIo("deterministic-clock.h"),
        },
        {
          kind: "source",
          name: "deterministic-clock.c",
          url: nativeIo("deterministic-clock.c"),
        },
        {
          kind: "header",
          name: "deterministic-completion.h",
          url: nativeIo("deterministic-completion.h"),
        },
        {
          kind: "source",
          name: "deterministic-completion.c",
          url: nativeIo("deterministic-completion.c"),
        },
        { kind: "header", name: "completion_bridge.h", url: bridgeHeader },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "completion_bridge.h",
          header: "completion_bridge.h",
          provider: "deterministic-completion.c",
          url: fixture("bridge.ffi.d.ts"),
          trustedEntries: [completionEntries.start.href],
        },
        {
          kind: "private-ffi-entry",
          url: completionEntries.start,
          name: "completion_start.c",
          exportName: "bridge",
          symbol: "oseo_private_entry_ffi_completion_bridge",
        },
        {
          kind: "private-ffi-entry",
          url: completionEntries.settle,
          name: "completion_settle.c",
          exportName: "settle",
          symbol: "oseo_private_entry_ffi_completion_settle",
        },
      ],
      privateIntrinsicModule: {
        canonicalId: "oseo:private/realm",
        trustedImporters: [completionEntries.settle.href],
      },
    }),
  };
}

/** The candidate and the fixture staged under one new directory. */
export interface CompletionFixture {
  /** A private copy, so a test can make the prepared runtime stale. */
  readonly bridgeHeader: URL;
  readonly runtime: RuntimeInputProvider;
}

/** Stage the patched assets and the bridge header under `directory`. */
export async function composeCompletionFixture(
  directory: string,
): Promise<CompletionFixture> {
  const patched = join(directory, "patched");
  await mkdir(patched);
  const bridgeHeader = pathToFileURL(join(directory, "completion_bridge.h"));
  await copyFile(fixture("completion_bridge.h"), bridgeHeader);
  return {
    bridgeHeader,
    runtime: completionFixtureRuntime(
      await composeCompletionCandidate(patched),
      bridgeHeader,
    ),
  };
}
