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
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  cBackend,
  emitFfiAdapter,
} from "../../../packages/backend-c/src/index.ts";
import {
  buildModuleGraph,
  compileModuleGraph,
  createFfiModuleLoader,
  type CompilerHost,
  type RegisteredFfiModule,
  type TargetName,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  fileModuleResolver,
  hashModuleSource,
} from "../../../packages/host/src/index.ts";
import * as babel from "../../../packages/parser-babel/src/index.ts";
import {
  createFfiDeclarationParser,
  standardFfiDescriptors,
} from "../../../packages/parser-babel/src/ffi/table.ts";
import {
  scalarTypedefDescriptors,
  type FfiTypedefWidth,
} from "../../../packages/parser-babel/src/ffi/scalars.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";
import type * as kit from "../../../packages/testkit/src/index.ts";

/** One declared carrier and the independent width used by the test oracle. */
export interface ScalarCase {
  readonly id: string;
  readonly abi: string;
  readonly bits: 8 | 16 | 32 | 64;
  readonly signed: boolean;
  readonly carrier: "number" | "bigint";
}

function scalar(
  id: string,
  abi: string,
  bits: ScalarCase["bits"],
  signed: boolean,
  carrier: ScalarCase["carrier"] = "number",
): ScalarCase {
  return { id, abi, bits, signed, carrier };
}

/** Exercise defaults and both explicit carrier annotations. */
export const scalarCases: readonly ScalarCase[] = [
  scalar("i8", "int8_t", 8, true),
  scalar("u8", "uint8_t", 8, false),
  scalar("i16", "int16_t", 16, true),
  scalar("u16", "uint16_t", 16, false),
  scalar("i32", "int32_t", 32, true),
  scalar("u32", "uint32_t", 32, false),
  scalar("uint", "unsigned int", 32, false),
  scalar("i64", "int64_t", 64, true, "bigint"),
  scalar("u64", "uint64_t as bigint", 64, false, "bigint"),
  scalar("i64", "int64_t as safe", 64, true),
  scalar("u64", "uint64_t as safe", 64, false),
  scalar("size", "size_t", 64, false),
  scalar("ssize", "ssize_t as safe", 64, true),
  scalar("off", "off_t", 64, true),
  scalar("size", "size_t as bigint", 64, false, "bigint"),
  scalar("ssize", "ssize_t as bigint", 64, true, "bigint"),
  scalar("off", "off_t as bigint", 64, true, "bigint"),
  scalar("alias", "probe_count_t", 16, true),
];

const alias = new Map<string, FfiTypedefWidth>([
  ["probe_count_t", { bits: 16, signed: true }],
]);
const aliases: Readonly<
  Record<TargetName, ReadonlyMap<string, FfiTypedefWidth>>
> = {
  "linux-x86_64-gnu": alias,
  "linux-aarch64-musl": alias,
  "macos-aarch64": alias,
};

/** The host running the fixture also supplies the compiler's host adapter. */
export const scalarHost: CompilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();

/** Staged provider files used by the scalar probe. */
export const scalarFixtures: URL = new URL("./", import.meta.url);

const entry = new URL("entry.js", scalarFixtures).href;
const declarationId = new URL("probe.ffi.d.ts", scalarFixtures).href;
const runtime = cRuntimeProvider.getRuntimeInput();

/** Splice the declaration using exact C function symbol spellings. */
export function scalarDeclaration(cases: readonly ScalarCase[]): string {
  return [
    "// @oseo-ffi-version 2",
    '// @oseo-ffi-include "probe.h"',
    "// @oseo-ffi scalar_calls",
    "// @oseo-ffi-abi () -> int",
    "export function calls(): number;",
    ...cases.flatMap(({ id, abi, carrier }, index) => [
      `// @oseo-ffi scalar_put_${id}`,
      `// @oseo-ffi-abi (${abi}) -> void`,
      `export function put${index}(value: ${carrier}): void;`,
      ...["last", "min", "max"].flatMap((method) => [
        `// @oseo-ffi scalar_${method}_${id}`,
        `// @oseo-ffi-abi () -> ${abi}`,
        `export function ${method}${index}(): ${carrier};`,
      ]),
    ]),
  ].join("\n");
}

/** Emit the adapter with the trusted fixture inventory for this C target. */
export function scalarRegistration(target: TargetName): RegisteredFfiModule {
  const source = scalarDeclaration(scalarCases);
  const parse = createFfiDeclarationParser([
    ...standardFfiDescriptors,
    ...scalarTypedefDescriptors(aliases[target]),
  ]);
  const parsed = parse({ source, sourceId: declarationId });
  assert.deepEqual(parsed.diagnostics, []);
  return {
    abiVersion: runtime.abiVersion,
    canonicalId: new URL("probe.ffi.js", scalarFixtures).href,
    declaration: parsed.declaration!,
    moduleIndex: 0,
    sourceHash: hashModuleSource(source),
    trustedImporters: new Set([entry]),
  };
}

const program = [
  "import { calls, " +
    scalarCases
      .map((_, i) => `put${i}, last${i}, min${i}, max${i}`)
      .join(", ") +
    " } from './probe.ffi.js';",
  "const probes = [",
  ...scalarCases.map((_, i) => `  [put${i}, last${i}, min${i}, max${i}],`),
  "];",
  `
function observe(call) {
  try {
    const value = call();
    return Object.is(value, -0) ? "-0" : String(value);
  } catch (error) {
    return error.name;
  }
}
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 3) {
  const [put, last, min, max] = probes[Number(args[i])];
  const kind = args[i + 1];
  if (kind === "limits") {
    console.log(observe(min), observe(max));
  } else {
    const value = kind === "b" ? BigInt(args[i + 2]) : Number(args[i + 2]);
    const before = observe(last);
    const count = calls();
    const result = observe(() => put(value));
    const after = observe(last);
    console.log(result, calls() - count, result === "undefined"
      ? after
      : before === after);
  }
}
`,
].join("\n");

interface ScalarFixtureInputs extends Pick<
  kit.NativeFixtureOptions,
  "backend" | "host" | "input" | "runtime"
> {}

/** Stage one adapter and compile its trusted JavaScript probe to MIR. */
export async function withScalarInputs(
  target: TargetName,
  inspect: (inputs: ScalarFixtureInputs) => Promise<void>,
): Promise<void> {
  const module = scalarRegistration(target);
  const loader = createFfiModuleLoader(
    new Map([
      [
        entry,
        {
          diagnostics: [],
          source: {
            source: program,
            sourceId: entry,
            sourceHash: hashModuleSource(program),
          },
        },
      ],
    ]),
    [module],
  );
  const graph = await buildModuleGraph(
    babel.babelModuleFrontend,
    loader,
    fileModuleResolver,
    entry,
  );
  assert.deepEqual(graph.diagnostics, []);
  const compilation = compileModuleGraph(graph.graph!);
  assert.deepEqual(compilation.diagnostics, []);
  const adapter = emitFfiAdapter(module, new Map([["probe.h", "probe.h"]]));
  const directory = await mkdtemp(join(tmpdir(), "oseo-ffi-scalars-"));
  try {
    const url = pathToFileURL(join(directory, adapter.name));
    await writeFile(url, adapter.source);
    await inspect({
      backend: cBackend,
      host: scalarHost,
      input: compilation.mir!,
      runtime: {
        getRuntimeInput: () => ({
          ...runtime,
          assets: [
            ...runtime.assets,
            {
              kind: "header",
              name: "probe.h",
              url: new URL("probe.h", scalarFixtures),
            },
            {
              kind: "source",
              name: "probe.c",
              url: new URL("probe.c", scalarFixtures),
            },
            { kind: "source", name: adapter.name, url },
          ],
        }),
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
