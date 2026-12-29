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

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  FfiRecordLayout,
  RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";

const file = (name: string) => new URL(name, import.meta.url);
const entry = file("entry.ts.txt");
const trustedEntries = [entry.href];
function word(name: string): FfiRecordLayout {
  return {
    name,
    size: 4,
    alignment: 4,
    fields: [{ name: "value", offset: 0, signed: false, bits: 32 }],
  };
}
const records: readonly FfiRecordLayout[] = [
  {
    name: "Instruction",
    size: 20,
    alignment: 4,
    fields: [
      { name: "opcode", bits: 8, offset: 0, signed: false },
      { name: "modifiers", bits: 8, offset: 1, signed: false },
      { name: "a", bits: 32, offset: 4, signed: false },
      { name: "b", bits: 32, offset: 8, signed: false },
      { name: "c", bits: 32, offset: 12, signed: false },
      { name: "d", bits: 32, offset: 16, signed: false },
    ],
  },
  word("Boundary"),
  word("Offset"),
  {
    name: "OseoRegExpRepeat",
    size: 24,
    alignment: 8,
    fields: [
      { name: "minimum", bits: 64, offset: 0, signed: false },
      { name: "maximum", bits: 64, offset: 8, signed: false },
      { name: "clear_from", bits: 32, offset: 16, signed: false },
      { name: "clear_to", bits: 32, offset: 20, signed: false },
    ],
  },
  {
    name: "Capture",
    size: 12,
    alignment: 4,
    fields: [
      { name: "name_offset", bits: 32, offset: 0, signed: false },
      { name: "name_length", bits: 32, offset: 4, signed: false },
      { name: "named", bits: 8, offset: 8, signed: false },
    ],
  },
  word("Label"),
  word("Block"),
  word("SetKey"),
  word("Literal"),
  word("Range"),
  word("Sorted"),
  word("Union"),
  word("Closed"),
];

/** Use the production diagnostic mapping without changing either limit. */
export async function regexpRuntime(
  directory: string,
): Promise<RuntimeInputProvider> {
  const base = cRuntimeProvider.getRuntimeInput();
  const source = base.assets.find((a) => a.name === "runtime_regexp.c")!;
  const url = pathToFileURL(join(directory, source.name));
  await writeFile(
    url,
    (await readFile(source.url, "utf8")) +
      `
OseoResult probe_validation(OseoContext *ctx, OseoRegExpValidation status) {
    return regexp_validation_result(ctx, status);
}
OseoResult probe_execution(OseoContext *ctx, OseoRegExpExecution outcome) {
    return regexp_execution_failure(ctx, outcome);
}
`,
  );
  const withDiagnostics = { ...source, url };
  return {
    getRuntimeInput: () => ({
      ...base,
      assets: [
        ...base.assets.map((a) => (a === source ? withDiagnostics : a)),
        { name: "program.h", kind: "header", url: file("program.h") },
        { name: "owner.c", kind: "source", url: file("owner.c") },
      ],
      generatedInputs: [
        {
          kind: "private-ffi-entry",
          name: "probe.c",
          exportName: "compile",
          symbol: "oseo_private_entry_compile",
          url: entry,
        },
      ],
      privateIntrinsicModule: [
        { canonicalId: "oseo:private/arena", trustedImporters: trustedEntries },
        {
          canonicalId: "oseo:private/string",
          trustedImporters: trustedEntries,
        },
      ],
      ffiCapabilities: [
        {
          id: "regexp",
          trustedEntries,
          nativeInputs: [
            "program.h",
            "owner.c",
            "runtime_private_arena.h",
            "runtime_ffi_arena.c",
            source.name,
          ],
          capability: { kind: "arena", records },
        },
      ],
    }),
  };
}
