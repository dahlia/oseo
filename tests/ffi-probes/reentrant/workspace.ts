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

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type {
  CompilerHost,
  RegisteredFfiCapability,
  RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";
import { runNativeCli } from "../../native-cli.ts";

export const host: CompilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();

export const fixture = (name: string): URL => new URL(name, import.meta.url);
export const entrySymbol = "oseo_private_entry_ffi_reentrant_initialize";

/** Split a text at markers that must each occur once, in order. */
function splitOnce(text: string, ...markers: readonly string[]): string[] {
  const parts: string[] = [];
  let rest = text;
  for (const marker of markers) {
    const [before, after, ...more] = rest.split(marker);
    assert.ok(before != null && after != null && more.length === 0, marker);
    parts.push(before);
    rest = after;
  }
  return [...parts, rest];
}

/**
 * Send the field loop of `oseo_initialize_instance_elements()` through the
 * registered site. The checks, the roots, and the loop over private methods
 * around it stay as the runtime has them.
 */
function reentrantSource(original: string, inserted: string): string {
  const signature = "OseoResult oseo_initialize_instance_elements(\n";
  const end = "\n/*\n * DefineField against a class constructor";
  const loop = "    for (size_t index = 0u;\n";
  const finish =
    "    if (result.status == OSEO_STATUS_NORMAL) " +
    "result = normal(frame.slots[1]);\n";
  const [before, body, after] = splitOnce(original, signature, end);
  const [head, methods, fields, ...others] = body!.split(loop);
  assert.ok(head && methods?.includes("OSEO_CLASS_ELEMENT_PRIVATE_METHOD"));
  assert.ok(fields?.includes("OSEO_CLASS_ELEMENT_PRIVATE_FIELD"));
  assert.equal(others.length, 0);
  const [, tail] = splitOnce(fields!, finish);
  return [
    before,
    inserted,
    signature,
    head,
    loop,
    methods,
    "    if (result.status == OSEO_STATUS_NORMAL) {\n",
    "        result = initialize_fields(\n",
    "            context, frame.slots[0], frame.slots[1]);\n",
    "    }\n",
    finish,
    tail,
    end,
    after,
  ].join("");
}

export interface ReentrantWorkspace {
  readonly directory: string;
  /** The default runtime with its field loop behind the helper. */
  readonly reentrant: RuntimeInputProvider;
  readonly control: RuntimeInputProvider;
}

/** Register the helper, its record, and the site in the class runtime. */
export async function withReentrantWorkspace<T>(
  body: (workspace: ReentrantWorkspace) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-ffi-reentrant-"));
  try {
    const entry = pathToFileURL(join(directory, "initialize.ts"));
    const site = pathToFileURL(join(directory, "runtime_function.c"));
    const original = cRuntimeProvider.getRuntimeInput();
    const replaced = original.assets.find(
      (asset) => asset.name === "runtime_function.c",
    )!;
    await writeFile(entry, await readFile(fixture("initialize.ts")));
    await writeFile(
      site,
      reentrantSource(
        await readFile(replaced.url, "utf8"),
        await readFile(fixture("elements.c"), "utf8"),
      ),
    );
    const trustedEntries = [entry.href];
    const ffiCapabilities: readonly RegisteredFfiCapability[] = [
      {
        id: "elements",
        capability: {
          kind: "record",
          slots: [
            "value",
            "key",
            "callable",
            "key",
            "callable",
            "key",
            "callable",
          ],
        },
        nativeInputs: ["runtime_private_record.h", "runtime_ffi_record.c"],
        trustedEntries,
      },
      {
        id: "initialize",
        capability: {
          kind: "hook",
          site: { source: "runtime_function.c", name: "elements" },
          contract: { values: 1, result: { kind: "status", failures: 0 } },
        },
        trustedEntries,
      },
    ];
    const replacement: typeof replaced = { ...replaced, url: site };
    const input = {
      ...original,
      assets: original.assets.map((asset) =>
        asset === replaced ? replacement : asset,
      ),
      privateIntrinsicModule: {
        canonicalId: "oseo:private/record" as const,
        trustedImporters: trustedEntries,
      },
      ffiCapabilities,
      generatedInputs: [
        {
          kind: "private-ffi-entry" as const,
          name: "initialize.c",
          url: entry,
          exportName: "initialize",
          symbol: entrySymbol,
        },
      ],
    };
    return await body({
      directory,
      reentrant: { getRuntimeInput: () => input },
      control: cRuntimeProvider,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Compile the program once. Both runtimes link the same text. */
export async function emitProgram(directory: string): Promise<string> {
  const path = join(directory, "program.js");
  await writeFile(path, await readFile(fixture("program.js")));
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", path], version: "0.0.0" },
    host,
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  return emitted.stdout;
}
