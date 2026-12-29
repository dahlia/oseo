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

/** The resource probe of F5-13-PROTOCOL.md. It prints one report per run. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { ffiHookName } from "../../../../packages/backend-c/src/index.ts";
import { runNativeUnits } from "../../../../packages/cli/src/index.ts";
import {
  entrySymbol,
  host,
  withReentrantWorkspace,
  type ReentrantWorkspace,
} from "../../../../tests/ffi-probes/reentrant/workspace.ts";
import { runNativeCli } from "../../../../tests/native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../../tests/native-toolchain.ts";

const mode = process.argv[2];
assert.ok(
  mode === "ordinary" || mode === "forced",
  "usage: probe.ts ordinary|forced",
);
assert.equal(process.platform + process.arch, "linuxx64");
const here = (name: string) => readFile(new URL(name, import.meta.url), "utf8");
const observer = await here("../f5-07/observe.c");
const variables: Readonly<Record<string, string>> =
  mode === "forced" ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {};
/** Two shapes at four depths and three slot counts. */
const rowCount = 24;

interface Observation {
  /** Row name and outcome, allocation attempts, and heap bytes. */
  readonly rows: readonly (readonly string[])[];
  readonly slots: readonly string[];
  /** Bytes of stack that the record and the adapter charge for. */
  readonly charge: number;
  /** Peak, then live stack at each mark, in row order. */
  readonly stack: readonly (readonly number[])[];
}

/** Lazy C library state can move the heap figure between two processes. */
const withoutHeap = (line: string) => line.slice(0, line.lastIndexOf("\t"));

async function program(directory: string): Promise<string> {
  const script = join(directory, "user.js");
  await writeFile(
    script,
    "globalThis.bare = class { a; #b; c; };\n" +
      "globalThis.set = class { a = 1; #b = 2; c = 3; };\n",
  );
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", script], version: "0.0.0" },
    host,
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  // The two constructors come first, so this is the initializer of `a = 1`.
  // The driver aborts unless `a` becomes 1, and each such row has to reach it.
  const callback = "static OseoResult oseo_function_2(";
  assert.ok(emitted.stdout.includes(callback));
  return (
    (await here("driver.c")) +
    emitted.stdout
      .replace(callback, `__attribute__((noinline))\n${callback}`)
      .replaceAll(/\boseo_function_2\b/gu, "probe_callback")
  );
}

async function observe(
  directory: string,
  selection: string,
  driver: string,
  runtime: ReentrantWorkspace["control"],
): Promise<Observation> {
  const executable = join(directory, selection);
  const plain = await runNativeUnits(
    {
      sources: [
        { source: driver, sourceName: "driver.c" },
        { source: observer, sourceName: "observe.c" },
      ],
      prebuiltObjectPaths: [],
    },
    "driver.c",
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
  // GCC renames a static function that it specializes. A mark that is never
  // reached reads as zero, so the rows below check the ones they rely on.
  const at = (name: string) =>
    symbols.get(name) ??
    [...symbols].find(
      ([each]) => each.startsWith(`${name}.`) && !each.endsWith(".cold"),
    )?.[1] ??
    "0";
  const marks = [
    "probe_callback",
    ffiHookName(runtime.getRuntimeInput().abiVersion, "initialize"),
    entrySymbol,
    "oseo_call_function",
    "oseo_private_record_answer",
    // Only the insertion of `#b` reaches this function in either selection.
    "add_private_element",
  ];
  assert.notEqual(at("probe_callback"), "0");
  const observed = await host.run({
    command: executable,
    args: [],
    cwd: directory,
    environment: {
      variables: {
        ...variables,
        PROBE_SITES: `${at("probe_bare")},${at("probe_set")}`,
        PROBE_MARKS: marks.map(at).join(),
      },
    },
  });
  assert.equal(observed.exitStatus, 0, observed.stderr);
  const lines = plain.stdout.trimEnd().split("\n");
  const charge = Number(lines.pop());
  assert.deepEqual(
    observed.stdout.trimEnd().split("\n").map(withoutHeap),
    lines.slice(0, rowCount).map(withoutHeap),
  );
  const stack = observed.stderr
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\t").map(Number));
  assert.equal(stack.length, rowCount);
  return {
    rows: lines.slice(0, rowCount).map((line) => line.split("\t")),
    slots: lines.slice(rowCount),
    charge,
    stack,
  };
}

const range = (values: readonly number[]) => {
  if (values.length === 0) return "none";
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high ? String(low) : `${low}..${high}`;
};

await withReentrantWorkspace(async ({ directory, control, reentrant }) => {
  const driver = await program(directory);
  const c = await observe(directory, "c", driver, control);
  const hook = await observe(directory, "hook", driver, reentrant);
  console.log(`c: ${c.slots.join(", ")}\nhook: ${hook.slots.join(", ")}`);
  for (const kind of ["bare", "set"]) {
    const rows = c.rows.flatMap(([name], row) =>
      name!.startsWith(`${kind} `) ? [row] : [],
    );
    const same = (row: number) => c.rows[row]![0] === hook.rows[row]![0];
    const completed = rows.filter(
      (row) => same(row) && c.rows[row]![0]!.endsWith("done"),
    );
    console.log(`${kind}: ${completed.length} rows complete in both`);
    const both = (name: string, read: (from: Observation) => number[]) => {
      console.log(`  ${name}: c ${range(read(c))}, hook ${range(read(hook))}`);
    };
    const mark = (column: number) => (from: Observation) =>
      completed.map((row) => from.stack[row]![column]!);
    const cost = (column: number) => (from: Observation) =>
      completed.map((row) => Number(from.rows[row]![column]));
    both("allocations", cost(1));
    both("heap", cost(2));
    both("peak", mark(0));
    both("callback", mark(1));
    // Each selection reaches native insertion from its own frames.
    const [callback, adapter, entry, answer, insert] = [1, 2, 3, 5, 6] as const;
    for (const row of completed) {
      const used = hook.stack[row]!;
      if (kind === "set") {
        assert.ok(c.stack[row]![callback]! > 0 && used[callback]! > 0);
      }
      assert.ok(used[adapter]! > 0 && used[entry]! > used[adapter]!);
      const site = used[adapter]! - c.stack[row]![insert]!;
      const frame = used[entry]! - used[adapter]!;
      const insertion = used[insert]! - used[answer]!;
      assert.ok(c.stack[row]![insert]! > 0, "insertion was inlined in C");
      assert.ok(used[answer]! > 0 && insertion > 0, used.join());
      const added = site + frame + insertion;
      console.log(
        `  account: ${c.rows[row]![0]} | site ${site}, adapter ${frame}, ` +
          `insertion ${insertion}, ${added} <= ${hook.charge}: ` +
          String(added <= hook.charge),
      );
    }
    // The limits are per row and cover the calls that fail as well.
    for (const row of rows) {
      const [label] = c.rows[row]!;
      for (const [column, name] of ["peak", "callback"].entries()) {
        const limit = c.stack[row]![column]!;
        const used = hook.stack[row]![column]!;
        if (used > limit) {
          console.log(`  over: ${label} | ${name} ${used} > ${limit}`);
        }
      }
      if (!same(row)) {
        console.log(`  differs: C ${label} | ${hook.rows[row]![0]}`);
      }
    }
  }
});
