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

import { globSync } from "node:fs";
import { sep } from "node:path";
import type { TestShard } from "./shard.ts";

const privateRuntime = "tests/private-runtime-native.test.ts";
const userRoot = "tests/user-ffi-root.test.ts";
const userApproval = "tests/user-ffi-approval.test.ts";
const userGraph = "tests/user-ffi-graph.test.ts";
const combinations = "tests/ffi-combinations.test.ts";
const symbolProvenance = "tests/ffi-symbol-provenance.test.ts";
/** Other FFI tests that link the runtime, each in its own run. */
const linkedFfi = [
  userRoot,
  userApproval,
  userGraph,
  combinations,
  symbolProvenance,
];

// Summed top-level durations rounded up from the serial Linux sanitizer
// step in run 52624984845. Use the same partition on both hosts until
// there are corresponding macOS measurements.
const runtimeSeconds = new Map<string, number>([
  ["tests/runtime-archive-cache.test.ts", 1],
  ["tests/runtime-dense-index.test.ts", 41],
  ["tests/runtime-environment-bitmap.test.ts", 39],
  ["tests/runtime-ephemeron.test.ts", 39],
  ["tests/runtime-ffi-arena.test.ts", 42],
  ["tests/runtime-ffi-bigint-probe.test.ts", 44],
  ["tests/runtime-ffi-bytes.test.ts", 89],
  ["tests/runtime-ffi-capabilities.test.ts", 41],
  ["tests/runtime-ffi-completion.test.ts", 92],
  ["tests/runtime-ffi-cstring.test.ts", 1],
  ["tests/runtime-ffi-decimal-probe.test.ts", 88],
  ["tests/runtime-ffi-digest-probe.test.ts", 46],
  ["tests/runtime-ffi-format.test.ts", 41],
  ["tests/runtime-ffi-handles.test.ts", 50],
  ["tests/runtime-ffi-hook.test.ts", 83],
  ["tests/runtime-ffi-inventory.test.ts", 40],
  ["tests/runtime-ffi-lease.test.ts", 43],
  ["tests/runtime-ffi-limbs.test.ts", 42],
  ["tests/runtime-ffi-outputs.test.ts", 43],
  ["tests/runtime-ffi-read-at-probe.test.ts", 44],
  ["tests/runtime-ffi-record.test.ts", 84],
  ["tests/runtime-ffi-reentrant-probe.test.ts", 89],
  ["tests/runtime-ffi-regexp-probe.test.ts", 110],
  ["tests/runtime-ffi-scalars.test.ts", 83],
  ["tests/runtime-ffi-table.test.ts", 40],
  ["tests/runtime-ffi-unicode-probe.test.ts", 62],
  ["tests/runtime-ffi-utf16.test.ts", 42],
  ["tests/runtime-generator-dispatch-stack.test.ts", 108],
  ["tests/runtime-heap.test.ts", 58],
  ["tests/runtime-internal-ffi.test.ts", 41],
  ["tests/runtime-module-driver.test.ts", 40],
  ["tests/runtime-private-realm.test.ts", 56],
  ["tests/runtime-private-string-builder.test.ts", 41],
  ["tests/runtime-promises.test.ts", 39],
  ["tests/runtime-scalar-entry.test.ts", 86],
  ["tests/runtime-string-table.test.ts", 39],
  ["tests/runtime-symbol-registry.test.ts", 40],
  ["tests/runtime-tail-calls.test.ts", 39],
  ["tests/runtime-typed-array-clone.test.ts", 39],
  ["tests/runtime-weak-collection.test.ts", 75],
  [privateRuntime, 81],
  [userRoot, 43],
  // From the runtime sanitizer jobs of run 52880360982.
  [userApproval, 75],
  [userGraph, 35],
]);

// Allow for several sanitizer builds in a newly discovered file.
const newFileSeconds = 180;

function weight(path: string): number {
  return runtimeSeconds.get(path) ?? newFileSeconds;
}

/** Node invocations for one runtime sanitizer shard, or the whole suite. */
export function sanitizerRuntimeCommands(
  cwd: string,
  shard?: TestShard,
): readonly (readonly string[])[] {
  const runtime = globSync("tests/runtime-*.test.ts", { cwd })
    .map((file) => (sep === "/" ? file : file.split(sep).join("/")))
    .toSorted();
  const inventory = [...runtime, privateRuntime, ...linkedFfi];
  let selected = inventory;
  if (shard != null) {
    const partitions: { readonly files: string[]; seconds: number }[] =
      Array.from({ length: shard.total }, () => ({ files: [], seconds: 0 }));
    const ordered = inventory.toSorted(
      (a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0),
    );
    for (const file of ordered) {
      const earliest = partitions.reduce((a, b) =>
        a.seconds <= b.seconds ? a : b,
      );
      earliest.files.push(file);
      earliest.seconds += weight(file);
    }
    selected = partitions[shard.index - 1]!.files;
  }

  const commands: string[][] = [];
  const runtimeFiles = runtime.filter((file) => selected.includes(file));
  if (runtimeFiles.length > 0) {
    commands.push(["--test", "--test-concurrency=1", ...runtimeFiles]);
  }
  if (selected.includes(privateRuntime)) {
    commands.push([
      "--test",
      "--test-name-pattern=composed private FFI",
      privateRuntime,
    ]);
  }
  for (const file of linkedFfi) {
    if (selected.includes(file)) commands.push(["--test", file]);
  }
  return commands;
}
