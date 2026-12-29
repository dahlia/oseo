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
import test from "node:test";
import { pathToFileURL } from "node:url";
import { prepareNativeRuntime } from "../packages/cli/src/index.ts";
import {
  targetForExecutionHost,
  type CompilerHost,
} from "../packages/compiler/src/index.ts";
import { createNodeHost, createDenoHost } from "../packages/host/src/index.ts";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import { nativeToolchain } from "./native-toolchain.ts";
import { registerDecimalTests } from "./fixtures/ffi-cstring/decimal.ts";

const root = new URL("./fixtures/ffi-format/", import.meta.url);
const sourceId = "stdio.ffi.d.ts";
const source = await readFile(new URL(sourceId, root), "utf8");
const invalid = [
  source.replace("version 2", "version 1"),
  ...["%s", "%n", "%f", "%.*G", "%*g", "%.*g%n", "%.18g", "%.*g\\0"].map(
    (conversion) => source.replace("%.*g", conversion),
  ),
  source.replace("int in 0..17", "int in 0..18"),
  source.replace("int in 0..17", "int in -1..17"),
  source.replace("uint8_t in 0..16", "uint8_t in 0..17"),
  source.replace("int in 0..17", "unsigned in 0..17"),
  source.replace("int in 0..17", "double"),
  source.replace("int in 0..17, ", ""),
  source.replace("17, double", "17, double, double"),
  source.replace("17, double", "17, int"),
  source.replace("(long)", "(int)"),
  source.replace("(double)", "(long)"),
  source.replace("precision: number,", ""),
  source.replace("value: number", "value: bigint"),
  source.replace("written int", "int"),
  source.replace("out lease", "in lease"),
  source.replace("u8[capacity]", "u8[output]"),
  source.replace("size_t", "int"),
  source.replace("format)", "double)"),
  source.replace(/\/\/ @oseo-ffi-format .*\n/u, ""),
];

test("constant formats match promoted arguments and bounds", () => {
  assert.deepEqual(parseFfiDeclaration({ sourceId, source }).diagnostics, []);
  for (const bad of invalid) {
    const parsed = parseFfiDeclaration({ sourceId, source: bad });
    assert.equal(parsed.declaration, undefined, bad);
    assert.ok(parsed.diagnostics[0]?.range);
  }
});

const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
test(
  "a mismatch stops preparation before the first tool probe",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-format-"));
    const url = pathToFileURL(join(directory, sourceId));
    let probes = 0;
    const host: CompilerHost = {
      ...concrete,
      run() {
        probes++;
        assert.fail("unexpected tool invocation");
      },
    };
    try {
      for (const bad of [...invalid, source.replace("snprintf", "sprintf")]) {
        // eslint-disable-next-line no-await-in-loop -- Reuse one path.
        await writeFile(url, bad);
        // eslint-disable-next-line no-await-in-loop -- Check before rewriting.
        await assert.rejects(
          prepareNativeRuntime(host, nativeToolchain, nativeTarget!, {
            getRuntimeInput: () => ({
              abiVersion: "fixture",
              assets: [],
              generatedInputs: [
                {
                  kind: "ffi-adapter",
                  moduleIndex: 0,
                  name: "internal_ffi_0.c",
                  url,
                  logicalHeader: "stdio.h",
                  header: "stdio.h",
                  trustedEntries: [],
                },
              ],
            }),
          }),
          /FFI|format/u,
        );
      }
      assert.equal(probes, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

registerDecimalTests(root, "format", "stdio", "snprintf", "print_probe");
