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

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type {
  CompilerHost,
  RuntimeInput,
  RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";

export const host: CompilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();

export const entryName = "bigint_entry.c";
export const entrySymbol = "oseo_private_entry_ffi_bigint_probe";
export const fixture = (name: string): URL => new URL(name, import.meta.url);

interface Workspace {
  readonly directory: string;
  readonly runtime: RuntimeInputProvider;
  readonly input: RuntimeInput;
  readonly entry: URL;
}

/** Register one private entry and its separate grants. */
export async function withBigIntWorkspace<T>(
  source: string,
  exportName: string,
  body: (workspace: Workspace) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-ffi-bigint-"));
  try {
    const entry = pathToFileURL(join(directory, "entry.ts"));
    await writeFile(entry, source);
    const original = cRuntimeProvider.getRuntimeInput();
    const trustedEntries = [entry.href];
    const input: RuntimeInput = {
      ...original,
      generatedInputs: [
        {
          kind: "private-ffi-entry",
          url: entry,
          name: entryName,
          exportName,
          symbol: entrySymbol,
        },
      ],
      privateIntrinsicModule: [
        {
          canonicalId: "oseo:private/bigint",
          trustedImporters: trustedEntries,
        },
        { canonicalId: "oseo:private/lease", trustedImporters: trustedEntries },
      ],
      ffiCapabilities: [
        {
          id: "magnitudes",
          capability: { kind: "bigint-limb" },
          nativeInputs: ["runtime_private_bigint.h", "runtime_bigint.c"],
          trustedEntries,
        },
        {
          id: "result",
          capability: { kind: "lease", width: 32 },
          nativeInputs: ["runtime_private_lease.h", "runtime_ffi_lease.c"],
          trustedEntries,
        },
      ],
    };
    return await body({
      directory,
      runtime: { getRuntimeInput: () => input },
      input,
      entry,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

interface ArchiveObservation {
  readonly host: CompilerHost;
  readonly failures: readonly string[];
  readonly entryCompilations: number;
  readonly buildRequests: number;
}

/** Isolate the archive cache and count work for the generated entry. */
export function observeBigIntArchive(directory: string): ArchiveObservation {
  const cache = host.cache!;
  const failures: string[] = [];
  let entryCompilations = 0;
  let buildRequests = 0;
  return {
    host: {
      ...host,
      cache: {
        ...cache,
        async getDirectory(name) {
          const path = join(directory, "cache", name);
          await mkdir(path, { recursive: true });
          return path;
        },
      },
      async run(request) {
        if (request.args.includes("-o")) buildRequests++;
        if (
          request.args.includes("-c") &&
          request.args.some((arg) => arg.endsWith(entryName))
        ) {
          entryCompilations++;
        }
        const result = await host.run(request);
        if (result.exitStatus !== 0) failures.push(result.stderr);
        return result;
      },
    },
    failures,
    get entryCompilations() {
      return entryCompilations;
    },
    get buildRequests() {
      return buildRequests;
    },
  };
}

/** Give the native driver a signed hex pair and the host BigInt oracle. */
export function arithmeticRow(
  multiply: boolean,
  left: bigint,
  right: bigint,
): string {
  const expected = multiply ? left * right : left + right;
  const magnitude = expected < 0n ? -expected : expected;
  const answer = magnitude >> 65536n === 0n ? expected.toString(16) : "limit";
  return (
    `${Number(multiply)} ${left.toString(16)} ${right.toString(16)} ` +
    `${answer}\n`
  );
}
