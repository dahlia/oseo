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

import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  CompilerHost,
  GeneratedRuntimeInput,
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

export const fixture = (name: string): URL => new URL(name, import.meta.url);
export const entryNames = ["decimal_parse", "decimal_format"] as const;

interface DecimalWorkspace {
  readonly directory: string;
  readonly runtime: RuntimeInputProvider;
  readonly site: URL;
}

/** Compose the two sites with the reviewed system-provider declarations. */
export async function withDecimalWorkspace<T>(
  body: (workspace: DecimalWorkspace) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-decimal-"));
  try {
    const site = pathToFileURL(join(directory, "site-input.c"));
    await copyFile(fixture("site.c"), site);
    const original = cRuntimeProvider.getRuntimeInput();
    const entryUrl = (name: string) => fixture(name + ".ts.txt");
    const trustedEntries = entryNames.map((name) => entryUrl(name).href);
    const generatedInputs: readonly GeneratedRuntimeInput[] = [
      ...(["stdlib", "stdio"] as const).map(
        (header, moduleIndex): GeneratedRuntimeInput => ({
          kind: "ffi-adapter",
          moduleIndex,
          name: "internal_ffi_" + moduleIndex + ".c",
          logicalHeader: header + ".h",
          header: header + ".h",
          url: new URL(
            "../../fixtures/ffi-" +
              (header === "stdlib" ? "cstring" : "format") +
              "/" +
              header +
              ".ffi.d.ts",
            import.meta.url,
          ),
          trustedEntries,
        }),
      ),
      ...entryNames.map((name): GeneratedRuntimeInput => ({
        kind: "private-ffi-entry",
        name: name + ".c",
        exportName: name,
        symbol: "oseo_private_entry_" + name,
        url: entryUrl(name),
      })),
    ];
    return await body({
      directory,
      site,
      runtime: {
        getRuntimeInput: () => ({
          ...original,
          assets: [
            ...original.assets,
            { kind: "source", name: "site.c", url: site },
          ],
          generatedInputs,
          privateIntrinsicModule: {
            canonicalId: "oseo:private/lease",
            trustedImporters: trustedEntries,
          },
          ffiCapabilities: [
            {
              id: "decimal_bytes",
              capability: { kind: "lease", width: 8 },
              trustedEntries,
              nativeInputs: ["runtime_private_lease.h", "runtime_ffi_lease.c"],
            },
            ...entryNames.map((name, index) => ({
              id: name,
              trustedEntries: [trustedEntries[index]!],
              nativeInputs: ["runtime_ffi_hook.c"],
              capability: {
                kind: "hook" as const,
                site: { source: "site.c", name },
                contract:
                  name === "decimal_parse"
                    ? ({
                        values: 1,
                        lease: { access: "in", width: 8 },
                        result: { kind: "number" },
                      } as const)
                    : ({
                        values: 3,
                        lease: { access: "inout", width: 8 },
                        result: { kind: "status", failures: 2 },
                      } as const),
              },
            })),
          ],
        }),
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function hexBits(number: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, number);
  return view.getBigUint64(0).toString(16);
}

/** Send Number inputs as bits and decimal inputs as bounded ASCII bytes. */
export function decimalRow(value: number, text?: string): string {
  const formatted = String(value);
  const input = text ?? (Object.is(value, -0) ? "-0" : formatted);
  const bytes = Array.from(input, (character) =>
    character.charCodeAt(0).toString(16).padStart(2, "0"),
  ).join("");
  return (
    [hexBits(value), formatted, hexBits(Number(input)), bytes || "-"].join(
      " ",
    ) + "\n"
  );
}
