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

import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as compiler from "../../packages/compiler/src/index.ts";
import { cRuntimeProvider } from "../../packages/runtime-c/src/index.ts";

/**
 * The fixture runtime of the completion contract (ADR 0039, FFI rollout
 * unit F4-09). The contract itself is in the default runtime. This module
 * adds what only a test has: the deterministic completion source, which is
 * the bridge of one probe operation, its binding declaration, and the
 * compiled entries that start an operation and map its completion.
 */
const fixture = (name: string) =>
  new URL("../fixtures/ffi-completion/" + name, import.meta.url);
const nativeIo = (name: string) => new URL(name, import.meta.url);

/** The compiled entries of the fixture. */
export interface CompletionEntries {
  /** Reserves and publishes in two binding calls, behind C start glue. */
  readonly start: URL;
  /** Maps one terminal completion to the settlement of its promise. */
  readonly settle: URL;
  /** Creates the promise, offers the operation, and starts it in one call. */
  readonly wrapper: URL;
}

export const completionEntries: CompletionEntries = {
  start: fixture("start.ts"),
  settle: fixture("settle.js"),
  wrapper: fixture("wrapper.js"),
};

/**
 * The default runtime with the deterministic completion source, its bridge
 * declaration, and the three compiled entries.
 */
export function completionFixtureRuntime(
  bridgeHeader: URL = fixture("completion_bridge.h"),
): compiler.RuntimeInputProvider {
  const original = cRuntimeProvider.getRuntimeInput();
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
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
          trustedEntries: [
            completionEntries.start.href,
            completionEntries.wrapper.href,
          ],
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
        {
          kind: "private-ffi-entry",
          url: completionEntries.wrapper,
          name: "completion_wrapper.c",
          exportName: "wrapper",
          symbol: "oseo_private_entry_ffi_completion_wrapper",
        },
      ],
      privateIntrinsicModule: [
        {
          canonicalId: "oseo:private/realm",
          trustedImporters: [
            completionEntries.settle.href,
            completionEntries.wrapper.href,
          ],
        },
        {
          canonicalId: "oseo:private/operation",
          trustedImporters: [completionEntries.wrapper.href],
        },
      ],
    }),
  };
}

/** The fixture runtime with a bridge header that a test may edit. */
export interface CompletionFixture {
  /** A private copy, so a test can make the prepared runtime stale. */
  readonly bridgeHeader: URL;
  readonly runtime: compiler.RuntimeInputProvider;
}

/** Copy the bridge header into `directory` and compose the runtime on it. */
export async function composeCompletionFixture(
  directory: string,
): Promise<CompletionFixture> {
  const bridgeHeader = pathToFileURL(join(directory, "completion_bridge.h"));
  await copyFile(fixture("completion_bridge.h"), bridgeHeader);
  return { bridgeHeader, runtime: completionFixtureRuntime(bridgeHeader) };
}
