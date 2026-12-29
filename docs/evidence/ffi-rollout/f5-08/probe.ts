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

/** Measure the native stack that lending a three-slot record adds. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { ffiHookName } from "../../../../packages/backend-c/src/index.ts";
import { runNativeUnits } from "../../../../packages/cli/src/index.ts";
import type {
  CompilerHost,
  RuntimeInputProvider,
} from "../../../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../../packages/runtime-c/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../../tests/native-toolchain.ts";

const [, , directory, mode] = process.argv;
assert.ok(
  directory && (mode === "ordinary" || mode === "forced"),
  "usage: probe.ts DIRECTORY ordinary|forced",
);
assert.equal(process.platform + process.arch, "linuxx64");
const host: CompilerHost = createNodeHost();
const original = cRuntimeProvider.getRuntimeInput();
const here = (name: string) => readFile(new URL(name, import.meta.url), "utf8");
const entry = pathToFileURL(join(directory, "visit.ts"));
await copyFile(
  new URL(
    "../../../../tests/fixtures/ffi-record/visit.ts.txt",
    import.meta.url,
  ),
  entry,
);
// The driver is the site, so its text takes part in the archive key.
const site = pathToFileURL(join(directory, "record_probe.c"));
await copyFile(new URL("driver.c", import.meta.url), site);
const runtime: RuntimeInputProvider = {
  getRuntimeInput: () => ({
    ...original,
    assets: [
      ...original.assets,
      { kind: "source", name: "record_probe.c", url: site },
    ],
    privateIntrinsicModule: {
      canonicalId: "oseo:private/record",
      trustedImporters: [entry.href],
    },
    ffiCapabilities: [
      {
        id: "fields",
        capability: { kind: "record", slots: ["key", "value", "callable"] },
        trustedEntries: [entry.href],
      },
      {
        id: "visit",
        capability: {
          kind: "hook",
          site: { source: "record_probe.c", name: "visit" },
          contract: { values: 3, result: { kind: "value" } },
        },
        trustedEntries: [entry.href],
      },
    ],
    generatedInputs: [
      {
        kind: "private-ffi-entry",
        name: "visit.c",
        url: entry,
        exportName: "visit",
        symbol: "oseo_private_entry_ffi_record_visit",
      },
    ],
  }),
};
const variables: Readonly<Record<string, string>> =
  mode === "forced" ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {};
const executable = join(directory, `record-${mode}`);
const plain = await runNativeUnits(
  {
    sources: [{ source: await here("../f5-07/observe.c"), sourceName: "o.c" }],
    prebuiltObjectPaths: [],
  },
  "o.c",
  {
    ...host,
    async run(request) {
      if (request.args[0] === "probe") {
        await copyFile(request.command, executable);
      }
      return await host.run(request);
    },
  },
  nativeToolchain,
  "enabled",
  undefined,
  nativeBuildConfiguration,
  { args: ["probe"], environment: { variables } },
  runtime,
);
assert.equal(plain.exitStatus, 0, plain.stderr);
const symbols = new Map(
  execFileSync("nm", [executable], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.split(" "))
    .map(([address, , name]) => [name ?? "", address ?? ""]),
);
const at = (name: string) => {
  const address = symbols.get(name);
  assert.ok(address != null, name);
  return address;
};
const observed = await host.run({
  command: executable,
  args: [],
  cwd: directory,
  environment: {
    variables: {
      ...variables,
      PROBE_SITES: `${at("probe_bare")},${at("probe_lent")}`,
      PROBE_MARKS: [
        ffiHookName(original.abiVersion, "visit"),
        "oseo_internal_ffi_record_lend",
        "oseo_private_record_call",
        "oseo_call_function",
        "oseo_private_record_answer",
        "probe_answer",
      ]
        .map(at)
        .join(),
    },
  },
});
assert.equal(observed.exitStatus, 0, observed.stderr);
const lines = observed.stdout.trimEnd().split("\n");
const charge = Number(lines.pop());
const rows = observed.stderr
  .trimEnd()
  .split("\n")
  .map((line) => line.split("\t").map(Number));
assert.equal(rows.length, lines.length);
const [, bare, ignore, value, call, answer] = rows;
const helper = Math.max(call![4]! - call![3]!, answer![6]! - answer![5]!);
const added = ignore![1]! - bare![1]!;
assert.ok(call![3]! > 0 && call![4]! > 0 && answer![6]! > 0);
for (const [index, name] of lines.entries()) {
  console.log(`${name}: peak ${rows[index]![0]}, adapter ${rows[index]![1]}`);
}
console.log(`peak added with one read: ${value![0]! - bare![0]!}`);
console.log(`live stack added at the adapter: ${added}`);
console.log(`largest helper frame: ${helper}`);
console.log(
  `charge ${charge}: ${added + helper <= charge ? "covers" : "FAILS"}`,
);
