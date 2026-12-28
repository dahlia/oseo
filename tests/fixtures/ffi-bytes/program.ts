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

import { emitFfiAdapter } from "../../../packages/backend-c/src/index.ts";
import {
  buildModuleGraph,
  compileModuleGraph,
  createFfiModuleLoader,
  type MirProgram,
  type RegisteredFfiModule,
  type RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import {
  fileModuleResolver,
  hashModuleSource,
} from "../../../packages/host/src/index.ts";
import {
  babelModuleFrontend,
  parseFfiDeclaration,
} from "../../../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";

const entry = new URL("trusted.js", import.meta.url).href;
const runtime = cRuntimeProvider.getRuntimeInput();

/** The checked declaration as the composition root would register it. */
export async function rangesModule(): Promise<RegisteredFfiModule> {
  const url = new URL("ranges.ffi.d.ts", import.meta.url);
  const source = await readFile(url, "utf8");
  const parsed = parseFfiDeclaration({ sourceId: url.href, source });
  assert.deepEqual(parsed.diagnostics, []);
  return {
    abiVersion: runtime.abiVersion,
    canonicalId: new URL("ranges.ffi.js", import.meta.url).href,
    declaration: parsed.declaration!,
    moduleIndex: 0,
    sourceHash: hashModuleSource(source),
    trustedImporters: new Set([entry]),
  };
}

/** Generated C for the fixture declaration. */
export function rangesAdapter(module: RegisteredFfiModule): string {
  return emitFfiAdapter(module, new Map([["ranges.h", "ranges.h"]])).source;
}

/** A trusted module and a runtime archive that holds its byte adapters. */
export async function withRangesProgram<T>(
  source: string,
  body: (input: MirProgram, provider: RuntimeInputProvider) => Promise<T>,
): Promise<T> {
  const module = await rangesModule();
  const { diagnostics, graph } = await buildModuleGraph(
    babelModuleFrontend,
    createFfiModuleLoader(
      new Map([
        [
          entry,
          {
            diagnostics: [],
            source: {
              sourceId: entry,
              source,
              sourceHash: hashModuleSource(source),
            },
          },
        ],
      ]),
      [module],
    ),
    fileModuleResolver,
    entry,
  );
  assert.deepEqual(diagnostics, []);
  const compiled = compileModuleGraph(graph!);
  assert.deepEqual(compiled.diagnostics, []);
  const directory = await mkdtemp(join(tmpdir(), "ffi-bytes-"));
  try {
    const adapter = join(directory, "internal_ffi_0.c");
    await writeFile(adapter, rangesAdapter(module));
    return await body(compiled.mir!, {
      getRuntimeInput: () => ({
        ...runtime,
        assets: [
          ...runtime.assets,
          {
            kind: "header",
            name: "ranges.h",
            url: new URL("ranges.h", import.meta.url),
          },
          {
            kind: "source",
            name: "ranges.c",
            url: new URL("ranges.c", import.meta.url),
          },
          {
            kind: "source",
            name: "internal_ffi_0.c",
            url: pathToFileURL(adapter),
          },
        ],
      }),
    });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}
