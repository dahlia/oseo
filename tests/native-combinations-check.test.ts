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
  awaitingHeading,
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
    library: "default",
    configurations: ["checked", "optimized"],
    status: "executed",
  },
  {
    target: "macos-aarch64",
    toolchain: "zig",
    provider: "sdk",
    link: "static",
    library: "default",
    configurations: ["checked"],
    status: "link-only",
  },
  {
    target: "macos-aarch64",
    toolchain: "host-cc",
    provider: "bundled",
    link: "static",
    library: "default",
    configurations: ["checked"],
    status: "pending",
  },
];

const header = (last = "Evidence") => [
  "| Target | Toolchain | Provider kind | Link kind | " +
    "Library | Build configurations " +
    `| Status | Deployment dependency added | ${last} |`,
  "| - | - | - | - | - | - | - | - | - |",
];

const first =
  "| `linux-x86_64-gnu` | `zig` | `system` | `dynamic` | `default` " +
  "| `checked`, `optimized` | `executed` | None " +
  "| [A](./A.md#ran), [B](../other/B.md) |";
const second =
  "| `macos-aarch64` | `zig` | `sdk` | `static` | " +
  "`default` | `checked` | `link-only` " +
  "| None | [B](../other/B.md) |";
const third =
  "| `macos-aarch64` | `host-cc` | `bundled` | `static` | " +
  "`default` | `checked` " +
  "| `pending` | None | [B](../other/B.md#open) |";

/** A document with the matrix rows and, when given, the awaiting rows. */
const page = (rows: readonly string[], awaiting?: readonly string[]) =>
  [
    "Matrix",
    "------",
    "",
    ...header(),
    ...rows,
    "",
    "Text after the table.",
    ...(awaiting == null
      ? []
      : [
          "",
          awaitingHeading,
          "-".repeat(30),
          "",
          ...header("Open in"),
          ...awaiting,
        ]),
    "",
    "Later section",
    "-------------",
    "",
    "| Target | Shared libraries |",
    "| - | - |",
    "| `linux-x86_64-gnu` | *libc.so.6* |",
    "",
  ].join("\n");

const records = new Map([
  ["docs/evidence/ffi-rollout/A.md", "Ran on `linux-x86_64-gnu`."],
  ["docs/evidence/other/B.md", "linux-x86_64-gnu and macos-aarch64 linked."],
  ["docs/adr/C.md", "linux-x86_64-gnu"],
  [combinationsDocument, "linux-x86_64-gnu and macos-aarch64"],
]);
const read = async (path: string) => records.get(path);
const check = (
  rows: readonly string[],
  awaiting: readonly string[] = [third],
) => checkCombinationRows(page(rows, awaiting), admitted, read);

test("the checked-in matrix matches the rows that admit builds", async () => {
  assert.deepEqual(await checkNativeCombinations(root), []);
  const matrix = parseCombinationTable(published) ?? [];
  const awaiting = parseCombinationTable(published, awaitingHeading) ?? [];
  assert.equal(matrix.length + awaiting.length, nativeCombinations.length);
  // Nothing that no record passed sits beside the rows that evidence passed.
  assert.ok(matrix.every((row) => row.status !== "pending"));
  assert.ok(awaiting.every((row) => row.status === "pending"));
  for (const row of [...matrix, ...awaiting])
    assert.ok(row.evidence.length > 0);
});

test("a row is read with its links and without their fragments", async () => {
  assert.deepEqual(parseCombinationTable(page([first, second], [third])), [
    {
      target: "linux-x86_64-gnu",
      toolchain: "zig",
      provider: "system",
      link: "dynamic",
      library: "default",
      configurations: ["checked", "optimized"],
      status: "executed",
      evidence: ["./A.md", "../other/B.md"],
    },
    {
      target: "macos-aarch64",
      toolchain: "zig",
      provider: "sdk",
      link: "static",
      library: "default",
      configurations: ["checked"],
      status: "link-only",
      evidence: ["../other/B.md"],
    },
  ]);
  assert.deepEqual(
    parseCombinationTable(page([first, second], [third]), awaitingHeading),
    [
      {
        target: "macos-aarch64",
        toolchain: "host-cc",
        provider: "bundled",
        link: "static",
        library: "default",
        configurations: ["checked"],
        status: "pending",
        evidence: ["../other/B.md"],
      },
    ],
  );
  assert.deepEqual(await check([first, second]), []);
  assert.equal(parseCombinationTable("No table here.\n"), undefined);
  // A table of a later section is not the matrix.
  assert.equal(
    parseCombinationTable(page([first]).replace("Matrix", "Rows")),
    undefined,
  );
});

test("a row without an evidence file fails", async () => {
  assert.deepEqual(
    await check([first, second.replace("[B](../other/B.md)", "F6-02")]),
    ["macos-aarch64/zig/sdk/static/default links no evidence file."],
  );
  assert.deepEqual(await check([first, second.replace("B.md", "missing.md")]), [
    "macos-aarch64/zig/sdk/static/default links " +
      "docs/evidence/other/missing.md, which is missing.",
  ]);
  assert.deepEqual(
    await check(
      [first, second],
      [third.replace("[B](../other/B.md#open)", "")],
    ),
    [
      "macos-aarch64/host-cc/bundled/static/default links " +
        "no record of what is open.",
    ],
  );
  // A link inside a code span is text.
  assert.deepEqual(
    await check([
      first,
      second.replace("[B](../other/B.md)", "`[B](../other/B.md)`"),
    ]),
    ["macos-aarch64/zig/sdk/static/default links no evidence file."],
  );
});

test("evidence is a record that names the row's target", async () => {
  assert.deepEqual(
    await check([first, second.replace("../other/B.md", "./A.md")]),
    [
      "macos-aarch64/zig/sdk/static/default links " +
        "docs/evidence/ffi-rollout/A.md, " +
        "which never names macos-aarch64.",
    ],
  );
  await Promise.all(
    [
      "../../adr/C.md",
      "../../../tests/ffi-combinations.test.ts",
      "https://example.com/docs/evidence/run",
      // An absolute destination does not resolve beside the matrix.
      "/A.md",
      // The matrix names every target, so it cannot be its own evidence.
      "./COMBINATIONS.md",
      "#matrix",
    ].map(async (link) => {
      assert.deepEqual(
        await check([
          first.replace("[A](./A.md#ran), [B](../other/B.md)", `[A](${link})`),
          second,
        ]),
        [
          "linux-x86_64-gnu/zig/system/dynamic/default links " +
            `${link === "#matrix" ? "this document" : link}, ` +
            "which is not an evidence record.",
        ],
      );
    }),
  );
});

test("the published rows are the admitted rows, in order", async () => {
  assert.deepEqual(await check([first]), [
    "macos-aarch64/zig/sdk/static/default is not published.",
  ]);
  assert.deepEqual(
    await check([first, second, second.replace("`sdk`", "`bundled`")]),
    [
      "macos-aarch64/zig/bundled/static/default is " +
        "published, but no build admits it.",
    ],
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
  // An indented line still belongs to the table that Markdown renders.
  assert.deepEqual(
    await check([first, second, ` ${second.replace("`sdk`", "`bundled`")}`]),
    [
      "macos-aarch64/zig/bundled/static/default is " +
        "published, but no build admits it.",
    ],
  );
});

test("a pending row is published only outside the matrix", async () => {
  assert.deepEqual(await check([first, second, third], []), [
    "macos-aarch64/host-cc/bundled/static/default is " +
      "pending and belongs under " +
      `“${awaitingHeading}”.`,
  ]);
  // Calling the row supported does not move it into the matrix.
  assert.deepEqual(
    await check([first, second, third.replace("`pending`", "`executed`")]),
    [
      "macos-aarch64/host-cc/bundled/static/default is " +
        "pending and belongs under " +
        `“${awaitingHeading}”.`,
    ],
  );
  assert.deepEqual(await check([first], [second, third]), [
    "macos-aarch64/zig/sdk/static/default is link-only and " +
      "belongs in the matrix.",
  ]);
  assert.deepEqual(await check([first, second], []), [
    "macos-aarch64/host-cc/bundled/static/default is not published.",
  ]);
  assert.deepEqual(
    await checkCombinationRows(page([first, second]), admitted, read),
    [`${combinationsDocument} has no table under “${awaitingHeading}”.`],
  );
  assert.deepEqual(
    await check([first, second], [third.replace("`pending`", "`executed`")]),
    [
      "macos-aarch64/host-cc/bundled/static/default is " +
        "published as executed, " +
        "not as pending.",
    ],
  );
  // Without pending rows the section may be left out.
  assert.deepEqual(
    await checkCombinationRows(
      page([first, second]),
      admitted.slice(0, 2),
      read,
    ),
    [],
  );
});

test("a status or configuration cannot differ from the admission", async () => {
  assert.deepEqual(
    await check([first, second.replace("`link-only`", "`executed`")]),
    [
      "macos-aarch64/zig/sdk/static/default is published as executed, " +
        "not as link-only.",
    ],
  );
  assert.deepEqual(
    await check([first.replace("`checked`, `optimized`", "`checked`"), second]),
    [
      "linux-x86_64-gnu/zig/system/dynamic/default publishes other build " +
        "configurations.",
    ],
  );
  // One span that names two configurations is neither of them.
  assert.deepEqual(
    await check([
      first.replace("`checked`, `optimized`", "`checked,optimized`"),
      second,
    ]),
    [
      "linux-x86_64-gnu/zig/system/dynamic/default publishes other build " +
        "configurations.",
    ],
  );
  // A configuration outside a code span is still a published one.
  assert.deepEqual(
    await check([
      first,
      second.replace("| `checked` |", "| `checked`, optimized |"),
    ]),
    [
      "macos-aarch64/zig/sdk/static/default publishes " +
        "other build configurations.",
    ],
  );
  assert.deepEqual(
    await check([first, second.replace("`link-only`", "`link-only` (ran)")]),
    [
      "macos-aarch64/zig/sdk/static/default is published " +
        "as , not as link-only.",
    ],
  );
});

const outside = (line: number) =>
  `Line ${line} publishes a status outside the two tables.`;

test("the table has the shape that is compared", async () => {
  const columns =
    "Target, Toolchain, Provider kind, Link kind, Library, " +
    "Build configurations, " +
    "Status, Deployment dependency added, ";
  // Swapped headings would label a status as a configuration.
  assert.deepEqual(
    await checkCombinationRows(
      page([first, second], [third]).replace(
        "| Build configurations | Status |",
        "| Status | Build configurations |",
      ),
      admitted,
      read,
    ),
    [`The table under “Matrix” must have the columns ${columns}Evidence.`],
  );
  assert.deepEqual(
    await checkCombinationRows(
      page([first, second], [third]).replace("| Open in |", "| Evidence |"),
      admitted,
      read,
    ),
    [
      `The table under “${awaitingHeading}” must have the columns ` +
        `${columns}Open in.`,
    ],
  );
  // Markdown reads a row without its leading pipe, so the check refuses it.
  const stray =
    "A line under “Matrix” holds a | outside the section's one table, " +
    "whose rows each start with |.";
  assert.deepEqual(
    await check([
      first,
      second,
      third.replace("`pending`", "`executed`").slice(2),
    ]),
    [stray, outside(8)],
  );
  assert.deepEqual(
    await check([first, second, "", "Another table.", "", ...header(), third]),
    [stray, outside(13)],
  );
  const twice = await checkCombinationRows(
    `${page([first, second], [third])}\n${page([first, second], [third])}`,
    admitted,
    read,
  );
  assert.deepEqual(twice.slice(0, 2), [
    `${combinationsDocument} has two “Matrix” sections.`,
    `${combinationsDocument} has two “${awaitingHeading}” sections.`,
  ]);
  // The second copy's three rows are compared with nothing.
  assert.equal(twice.length, 5);
  // A comment could hide a row, or pretend to, so none may be there.
  const comment = "A line under “Matrix” holds a comment delimiter.";
  assert.deepEqual(await check([first, second, `<!-- ${third} -->`]), [
    comment,
    stray,
    outside(8),
  ]);
  assert.deepEqual(
    await check([
      first,
      second.replace("[B](../other/B.md)", "<!-- [B](../other/B.md) -->"),
    ]),
    [comment],
  );
  // Delimiters inside code spans hide nothing, and the rows stay visible.
  assert.deepEqual(
    await check([
      first,
      second.replace("| None |", "| `<!--` |"),
      third.replace("`pending`", "`executed`").replace("| None |", "| `-->` |"),
    ]),
    [comment],
  );
  // A rule inside a fence reads as the next heading and ends the section
  // early. The row after it is still a status row that nothing compared.
  assert.deepEqual(
    await check([
      first,
      second,
      "",
      "~~~~ text",
      "---",
      "~~~~",
      "",
      ...header(),
      third.replace("`pending`", "`executed`"),
    ]),
    [outside(15)],
  );
  // A status row is compared wherever the document puts it.
  assert.deepEqual(
    await checkCombinationRows(
      `${page([first, second], [third])}\nLast\n----\n\n${second}\n`,
      admitted,
      read,
    ),
    [outside(28)],
  );
});

test("the library is part of the published row key", async () => {
  const changed = first.replace("`default`", "`libcrypto`");
  assert.deepEqual(await check([changed, second]), [
    "linux-x86_64-gnu/zig/system/dynamic/default is not published.",
    "linux-x86_64-gnu/zig/system/dynamic/libcrypto is published, " +
      "but no build admits it.",
  ]);
});
