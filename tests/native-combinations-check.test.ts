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
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  nativeCombinations,
  type NativeCombination,
} from "../packages/cli/src/native-combinations.ts";
import {
  checkCombinationRows,
  checkNativeCombinations,
  combinationsDocument,
  parseCombinationTable,
} from "../tools/check-native-combinations.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const published = await readFile(
  new URL(`../${combinationsDocument}`, import.meta.url),
  "utf8",
);

const admitted: readonly NativeCombination[] = [
  {
    target: "linux-x86_64-gnu",
    toolchain: "zig",
    provider: "system",
    link: "dynamic",
    configurations: ["checked", "optimized"],
    status: "executed",
  },
  {
    target: "macos-aarch64",
    toolchain: "zig",
    provider: "sdk",
    link: "static",
    configurations: ["checked"],
    status: "link-only",
  },
];

const table = (rows: readonly string[]) =>
  [
    "Matrix",
    "------",
    "",
    "| Target | Toolchain | Provider kind | Link kind | Build configurations " +
      "| Status | Deployment dependency added | Evidence |",
    "| - | - | - | - | - | - | - | - |",
    ...rows,
    "",
    "Text after the table.",
  ].join("\n");

const first =
  "| `linux-x86_64-gnu` | `zig` | `system` | `dynamic` " +
  "| `checked`, `optimized` | `executed` | None " +
  "| [A](./A.md#ran), [B](../other/B.md) |";
const second =
  "| `macos-aarch64` | `zig` | `sdk` | `static` | `checked` | `link-only` " +
  "| None | [B](../other/B.md) |";

const records = new Map([
  ["docs/evidence/ffi-rollout/A.md", "Ran on `linux-x86_64-gnu`."],
  ["docs/evidence/other/B.md", "linux-x86_64-gnu and macos-aarch64 linked."],
  ["docs/adr/C.md", "linux-x86_64-gnu"],
]);
const read = async (path: string) => records.get(path);
const check = (rows: readonly string[]) =>
  checkCombinationRows(table(rows), admitted, read);

test("the checked-in matrix matches the rows that admit builds", async () => {
  assert.deepEqual(await checkNativeCombinations(root), []);
  const rows = parseCombinationTable(published);
  assert.equal(rows?.length, nativeCombinations.length);
  for (const row of rows ?? []) assert.ok(row.evidence.length > 0);
});

test("a row is read with its links and without their fragments", async () => {
  assert.deepEqual(parseCombinationTable(table([first, second])), [
    {
      target: "linux-x86_64-gnu",
      toolchain: "zig",
      provider: "system",
      link: "dynamic",
      configurations: ["checked", "optimized"],
      status: "executed",
      evidence: ["./A.md", "../other/B.md"],
    },
    {
      target: "macos-aarch64",
      toolchain: "zig",
      provider: "sdk",
      link: "static",
      configurations: ["checked"],
      status: "link-only",
      evidence: ["../other/B.md"],
    },
  ]);
  assert.deepEqual(await check([first, second]), []);
  assert.equal(parseCombinationTable("No table here.\n"), undefined);
});

test("a row without an evidence file fails", async () => {
  assert.deepEqual(
    await check([first, second.replace("[B](../other/B.md)", "F6-02")]),
    ["macos-aarch64/zig/sdk/static links no evidence file."],
  );
  assert.deepEqual(await check([first, second.replace("B.md", "missing.md")]), [
    "macos-aarch64/zig/sdk/static links " +
      "docs/evidence/other/missing.md, which is missing.",
  ]);
});

test("evidence is a record that names the row's target", async () => {
  assert.deepEqual(
    await check([first, second.replace("../other/B.md", "./A.md")]),
    [
      "macos-aarch64/zig/sdk/static links docs/evidence/ffi-rollout/A.md, " +
        "which never names macos-aarch64.",
    ],
  );
  await Promise.all(
    [
      "../../adr/C.md",
      "../../../tests/ffi-combinations.test.ts",
      "https://example.com/docs/evidence/run",
    ].map(async (link) => {
      assert.deepEqual(
        await check([first.replace("./A.md#ran", link), second]),
        [
          `linux-x86_64-gnu/zig/system/dynamic links ${link}, ` +
            "which is not an evidence record.",
        ],
      );
    }),
  );
});

test("the published rows are the admitted rows, in order", async () => {
  assert.deepEqual(await check([first]), [
    "macos-aarch64/zig/sdk/static is not published.",
  ]);
  assert.deepEqual(
    await check([first, second, second.replace("`sdk`", "`bundled`")]),
    ["macos-aarch64/zig/bundled/static is published, but no build admits it."],
  );
  assert.deepEqual(await check([second, first]), [
    "The published rows repeat or reorder the admitted rows.",
  ]);
  assert.deepEqual(await check([first, first, second]), [
    "The published rows repeat or reorder the admitted rows.",
  ]);
  assert.deepEqual(
    await checkCombinationRows("No table here.\n", admitted, read),
    [`${combinationsDocument} has no combination table.`],
  );
});

test("a status or configuration cannot differ from the admission", async () => {
  assert.deepEqual(
    await check([first, second.replace("`link-only`", "`executed`")]),
    [
      "macos-aarch64/zig/sdk/static is published as executed, " +
        "not as link-only.",
    ],
  );
  assert.deepEqual(
    await check([first.replace("`checked`, `optimized`", "`checked`"), second]),
    [
      "linux-x86_64-gnu/zig/system/dynamic publishes other build " +
        "configurations.",
    ],
  );
});
