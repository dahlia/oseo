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
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type {
  CompilerHost,
  NativeLinkInputs,
  NativeSdk,
  NativeSdkFile,
  ProcessEnvironment,
  RuntimeInput,
  TargetDescription,
} from "@oseo/compiler";
import { nativeArchivePaths } from "@oseo/compiler";
import { checkSdkArchives, type SdkSymbols } from "./native-symbols.ts";

/** The bytes stay private so no caller can mutate the next build's copy. */
export interface PreparedProviderSdk {
  readonly sdk: NativeSdk;
  readonly linkInputs: NativeLinkInputs;
  /** Definitions in the approved archives, checked for collisions. */
  readonly symbols: SdkSymbols;
  stage(directory: string): Promise<void>;
  verify(directory?: string): Promise<void>;
}

const sdkFiles = (entries: readonly NativeSdkFile[]) =>
  Object.freeze(
    entries.map(({ name, sha256 }) => Object.freeze({ name, sha256 })),
  );

/** Copy every registration field before any asynchronous reads. */
export function snapshotSdk(sdk: NativeSdk): NativeSdk {
  return Object.freeze({
    directory: sdk.directory,
    id: sdk.id,
    target: sdk.target,
    headers: sdkFiles(sdk.headers),
    archives: sdkFiles(sdk.archives),
    deploymentDependencies: Object.freeze([...sdk.deploymentDependencies]),
  });
}

/** Match the host spawn delegate, including inherited enumerable keys. */
export function snapshotSdkEnvironment(
  environment: ProcessEnvironment,
): ProcessEnvironment {
  const entries: [string, string][] = [];
  const { variables } = environment;
  for (const name in variables) {
    const value = variables[name];
    if (value != null) entries.push([name, value]);
  }
  return { variables: Object.freeze(Object.fromEntries(entries)) };
}

/** Reject overrides even when the ordinary toolchain policy filters them. */
export async function checkSdkEnvironment(
  host: CompilerHost,
  execution?: ProcessEnvironment,
): Promise<void> {
  const inherit = [
    "LIBRARY_PATH",
    "LD_LIBRARY_PATH",
    "LD_PRELOAD",
    "LD_AUDIT",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
    "DYLD_FALLBACK_LIBRARY_PATH",
    "DYLD_VERSIONED_LIBRARY_PATH",
    "SDKROOT",
    "CPATH",
    "C_INCLUDE_PATH",
  ];
  const environment = await host.captureEnvironment?.({ inherit });
  if (!environment)
    throw new Error("Cannot verify the native SDK environment.");
  for (const name of inherit) {
    if (
      environment.variables[name] != null ||
      execution?.variables[name] != null
    )
      throw new Error(`The native SDK does not admit ${name}.`);
  }
}

function digest(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * A provider SDK is a closed, flat directory. Checking its full membership
 * also detects an added header that could intercept a quoted include.
 */
async function readSdk(directory: string, files: readonly NativeSdkFile[]) {
  if ((await realpath(directory)) !== directory)
    throw new Error("The native SDK requires a canonical directory.");
  const entries = await readdir(directory);
  const approved = new Set(files.map(({ name }) => name));
  if (entries.length !== files.length || entries.some((n) => !approved.has(n)))
    throw new Error("Missing or unapproved native SDK input.");
  return await Promise.all(
    files.map(async ({ name, sha256 }) => {
      const path = join(directory, name);
      if (!(await lstat(path)).isFile())
        throw new Error(`Expected a regular native SDK file: ${name}.`);
      const bytes = await readFile(path);
      if (digest(bytes) !== sha256)
        throw new Error(`The native SDK digest changed for ${name}.`);
      // A thin archive would make the linker reopen unverified external files.
      if (
        name.endsWith(".a") &&
        bytes.subarray(0, 8).toString() !== "!<arch>\n"
      )
        throw new Error(`Expected a self-contained static archive: ${name}.`);
      return { name, bytes };
    }),
  );
}

/** Keep the approved SDK bytes for each build of this preparation. */
export async function captureProviderSdk(
  host: CompilerHost,
  runtime: RuntimeInput,
  target: TargetDescription,
): Promise<PreparedProviderSdk | undefined> {
  const sdk = runtime.providerSdk;
  if (sdk == null) return undefined;
  await checkSdkEnvironment(host);
  const { directory, ...identity } = sdk;
  const files = [...sdk.headers, ...sdk.archives];
  const reserved = new Set([
    "math.h",
    "string.h",
    ...runtime.assets.map((a) => a.name.toLowerCase()),
    ...(runtime.generatedInputs ?? []).map((a) => a.name.toLowerCase()),
  ]);
  if (
    !sdk.id.trim() ||
    !isAbsolute(directory) ||
    files.length === 0 ||
    sdk.deploymentDependencies.some((name) => !name.trim()) ||
    sdk.headers.some(
      ({ name }) =>
        !/^[A-Za-z0-9_]+\.h$/u.test(name) || reserved.has(name.toLowerCase()),
    ) ||
    new Set(files.map((f) => f.name.toLowerCase())).size !== files.length
  )
    throw new Error("Invalid native SDK registration.");
  const linkInputs = Object.freeze({
    target: sdk.target,
    sdkDigest: digest(JSON.stringify(identity)),
    archives: Object.freeze(sdk.archives.map((file) => file.name)),
  });
  nativeArchivePaths(target, linkInputs);
  const contents = await readSdk(directory, files);
  const archiveNames = new Set(linkInputs.archives);
  const symbols = checkSdkArchives(
    target,
    contents.filter(({ name }) => archiveNames.has(name)),
  );
  return Object.freeze({
    sdk,
    linkInputs,
    symbols,
    async stage(build: string) {
      const destination = join(build, "oseo-sdk");
      await mkdir(destination);
      await Promise.all(
        contents.map(({ name, bytes }) =>
          writeFile(join(destination, name), bytes, { flag: "wx" }),
        ),
      );
    },
    async verify(build?: string) {
      await readSdk(directory, files);
      if (build == null) return;
      // The including file's directory precedes every -iquote directory.
      const names = new Set((await readdir(build)).map((n) => n.toLowerCase()));
      if (sdk.headers.some((h) => names.has(h.name.toLowerCase())))
        throw new Error("A build file shadows an approved SDK header.");
      await readSdk(join(await realpath(build), "oseo-sdk"), files);
    },
  });
}
