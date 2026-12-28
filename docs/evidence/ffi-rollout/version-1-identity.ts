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

/*
 * Prints the version 1 adapter digests and archive keys of one source tree.
 * Run it against two trees with the same scratch directory, because the
 * registration mapping puts file URLs into the key, and compare the output:
 *
 *   node version-1-identity.ts <tree> <scratch directory to create>
 */

import { createHash } from "node:crypto";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

type Cli = typeof import("../../../packages/cli/src/index.ts");
type Compiler = typeof import("../../../packages/compiler/src/index.ts");
type Host = typeof import("../../../packages/host/src/index.ts");
type Runtime = ReturnType<
  Cli["defaultComponents"]["runtime"]["getRuntimeInput"]
>;

const [tree, scratch] = process.argv.slice(2);
if (tree == null || scratch == null) {
  throw new Error("Expected a source tree and a new scratch directory.");
}
const root = resolve(tree);
const directory = resolve(scratch);
const source = (name: string): string =>
  pathToFileURL(join(root, "packages", name, "src/index.ts")).href;
// SAFETY: each tree exports the same internal entry points.
const cli = (await import(source("cli"))) as Cli;
// SAFETY: as above.
const compiler = (await import(source("compiler"))) as Compiler;
// SAFETY: as above.
const hosts = (await import(source("host"))) as Host;

const compareSource = `import { compare as b } from "./bytes.ffi.js";
export function comparePrefix(l, r, n) { return (b)(l, r, n); }`;
const probeSource = `import { record } from "./probe.ffi.js";
export function probe(mode, arg) {
  if (mode === 1) return record();
  return record(arg(0), arg(1), arg(2), arg(3), arg(4), arg(5));
}`;

const url = (name: string) => pathToFileURL(join(directory, name));
const fixtures = join(root, "tests/fixtures/internal-ffi");
await mkdir(directory);
try {
  await Promise.all(
    ["bytes.ffi.d.ts", "probe.ffi.d.ts", "probe.h", "probe.c"].map((name) =>
      copyFile(join(fixtures, name), url(name)),
    ),
  );
  await writeFile(url("compare.ts"), compareSource);
  await writeFile(url("probe.ts"), probeSource);
  const { runtime, toolchain } = cli.defaultComponents;
  const original = runtime.getRuntimeInput();
  const composed: Runtime = {
    ...original,
    assets: [
      ...original.assets,
      { kind: "source", name: "probe.c", url: url("probe.c") },
      { kind: "header", name: "probe.h", url: url("probe.h") },
    ],
    generatedInputs: [
      {
        kind: "ffi-adapter",
        name: "internal_ffi_0.c",
        moduleIndex: 0,
        url: url("bytes.ffi.d.ts"),
        logicalHeader: "string.h",
        header: "string.h",
        trustedEntries: [url("compare.ts").href],
      },
      {
        kind: "ffi-adapter",
        name: "internal_ffi_1.c",
        moduleIndex: 1,
        url: url("probe.ffi.d.ts"),
        logicalHeader: "probe.h",
        header: "probe.h",
        provider: "probe.c",
        trustedEntries: [url("probe.ts").href],
      },
      {
        kind: "private-ffi-entry",
        name: "compare.c",
        url: url("compare.ts"),
        exportName: "comparePrefix",
        symbol: "oseo_private_entry_compare",
      },
      {
        kind: "private-ffi-entry",
        name: "probe_entry.c",
        url: url("probe.ts"),
        exportName: "probe",
        symbol: "oseo_private_entry_probe",
      },
    ],
  };
  const host =
    process.versions.deno == null
      ? hosts.createNodeHost()
      : hosts.createDenoHost();
  for (const target of [
    "linux-x86_64-gnu",
    "linux-aarch64-musl",
    "macos-aarch64",
  ] as const) {
    for (const configuration of ["checked", "optimized"] as const) {
      // eslint-disable-next-line no-await-in-loop -- Print in a fixed order.
      const prepared = await cli.prepareNativeRuntime(
        host,
        toolchain,
        compiler.describeTarget(target),
        { getRuntimeInput: () => composed },
        configuration,
      );
      console.log(target, configuration, prepared.archiveKey);
      for (const { contents, generated, name } of prepared.assets) {
        if (generated == null) continue;
        const digest = createHash("sha256").update(contents).digest("hex");
        console.log(" ", name, contents.length, digest);
      }
    }
  }
} finally {
  await rm(directory, { force: true, recursive: true });
}
