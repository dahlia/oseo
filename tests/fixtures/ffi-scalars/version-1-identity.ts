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
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { emitFfiAdapter } from "../../../packages/backend-c/src/index.ts";
import { prepareNativeRuntime } from "../../../packages/cli/src/index.ts";
import {
  describeTarget,
  type NativeBuildConfiguration,
  type RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../../packages/host/src/index.ts";
import * as babel from "../../../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";
import { nativeToolchain } from "../../native-toolchain.ts";

const fixture = (name: string) =>
  new URL("../internal-ffi/" + name, import.meta.url);
const runtime = cRuntimeProvider.getRuntimeInput();
const adapters = [
  { name: "bytes", header: "string.h" },
  { name: "probe", header: "probe.h", provider: "probe.c" },
];
const hash = (source: string) =>
  createHash("sha256").update(source).digest("hex");
const outputs = await Promise.all(
  adapters.map(async (descriptor, moduleIndex) => {
    const { name, header, provider } = descriptor;
    const url = fixture(name + ".ffi.d.ts");
    const source = await readFile(url, "utf8");
    const { declaration, diagnostics } = babel.parseFfiDeclaration({
      source,
      sourceId: url.href,
    });
    assert.deepEqual(diagnostics, []);
    assert.ok(declaration);
    const adapter = emitFfiAdapter(
      {
        abiVersion: runtime.abiVersion,
        moduleIndex,
        canonicalId: fixture(name + ".ffi.js").href,
        declaration,
        sourceHash: hash(source),
        trustedImporters: new Set(),
      },
      new Map([[header, header]]),
    );
    const input = {
      kind: "ffi-adapter" as const,
      name: adapter.name,
      moduleIndex,
      url,
      logicalHeader: header,
      header,
      ...(provider == null ? {} : { provider }),
      trustedEntries: [],
    };
    return { digest: hash(adapter.source), name, input };
  }),
);
for (const { name, digest } of outputs) console.log(name, digest);

const provider: RuntimeInputProvider = {
  getRuntimeInput: () => ({
    ...runtime,
    assets: [
      ...runtime.assets,
      { kind: "header", name: "probe.h", url: fixture("probe.h") },
      { kind: "source", name: "probe.c", url: fixture("probe.c") },
    ],
    generatedInputs: outputs.map(({ input }) => input),
  }),
};
const configurations: readonly NativeBuildConfiguration[] = [
  "checked",
  "optimized",
];
for (const configuration of configurations) {
  // eslint-disable-next-line no-await-in-loop -- Compare the same toolchain.
  const prepared = await prepareNativeRuntime(
    createNodeHost(),
    nativeToolchain,
    describeTarget("linux-x86_64-gnu"),
    provider,
    configuration,
  );
  console.log(configuration, prepared.archiveKey);
}
