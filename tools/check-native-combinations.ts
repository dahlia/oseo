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

import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";
import {
  nativeCombinations,
  type NativeCombination,
} from "../packages/cli/src/native-combinations.ts";

/** The published matrix, relative to the repository root. */
export const combinationsDocument = "docs/evidence/ffi-rollout/COMBINATIONS.md";

/** Evidence is a checked-in record, never a test or a source file. */
const evidenceRoot = "docs/evidence/";

/** The section whose table lists the rows that linked evidence passed. */
export const matrixHeading = "Matrix";

/** The section whose table lists the admitted rows that nothing has passed. */
export const awaitingHeading = "Combinations awaiting evidence";

/** One table row as the document spells it. */
export interface PublishedCombination {
  readonly target: string;
  readonly toolchain: string;
  readonly provider: string;
  readonly link: string;
  readonly library: string;
  readonly configurations: readonly string[];
  readonly status: string;
  /** Link destinations in the last cell, without their fragments. */
  readonly evidence: readonly string[];
}

/**
 * The values of a cell that holds only comma-separated code spans. Any other
 * text makes the cell hold nothing, so a value outside a span cannot be
 * published beside the ones that are compared.
 */
const codeSpans = (cell: string): readonly string[] =>
  /^`[^`]+`(?:, `[^`]+`)*$/u.test(cell)
    ? [...cell.matchAll(/`([^`]+)`/gu)].map((match) => match[1]!)
    : [];

const keyOf = (
  row: Pick<
    PublishedCombination,
    "target" | "toolchain" | "provider" | "link" | "library"
  >,
): string =>
  [row.target, row.toolchain, row.provider, row.link, row.library].join("/");

/** Whether a line is the rule under a first-level or second-level heading. */
const headingRule = (line: string | undefined): boolean =>
  /^(?:-{3,}|={3,})\s*$/u.test(line ?? "");

/** The header cells that every combination table starts with. */
const sharedHeader = [
  "Target",
  "Toolchain",
  "Provider kind",
  "Link kind",
  "Library",
  "Build configurations",
  "Status",
  "Deployment dependency added",
];

/** The header of the last column: evidence in the matrix, open work after. */
const lastHeader = (heading: string): string =>
  heading === matrixHeading ? "Evidence" : "Open in";

const cellsOf = (line: string): readonly string[] =>
  line
    .slice(1, line.lastIndexOf("|"))
    .split("|")
    .map((cell) => cell.trim());

/** A section's rows, and what keeps its table from being read as written. */
interface PublishedSection {
  readonly rows: readonly PublishedCombination[];
  /** The document line of each row, counted from zero. */
  readonly rowLines: readonly number[];
  readonly problems: readonly string[];
}

/** Every status, so a new one cannot be published without being read. */
const statuses = {
  executed: true,
  "link-only": true,
  pending: true,
} satisfies Record<NativeCombination["status"], true>;

/** Whether a line has the form of a table row that publishes a status. */
const publishesStatus = (line: string): boolean =>
  line.includes("|") &&
  Object.keys(statuses).some((status) => line.includes(`\`${status}\``));

/**
 * Read the one table of the second-level section with this heading. A
 * section runs to the next first-level or second-level heading, which
 * Hongdown writes as a text line over a rule of `=` or `-`.
 *
 * The check compares what a reader sees, so the table must have the shape
 * Hongdown gives it. Every row starts with `|`, the header names the nine
 * columns in order, and no other line of the section holds a `|`: a second
 * table, or a row Markdown accepts without its leading `|`, would otherwise
 * be published without being compared. A comment delimiter is refused
 * anywhere in the section, because telling a comment that hides a row from
 * the same characters inside a code span takes a Markdown parser.
 *
 * The end of a section is read without a Markdown parser too, so a rule
 * inside a code fence ends it early. `checkCombinationRows()` therefore also
 * refuses a status row on any line that no section read.
 */
function readSection(
  text: string,
  heading: string,
): PublishedSection | undefined {
  const lines = text.split(/\r?\n/u);
  const starts = lines.flatMap((line, index) =>
    line.trim() === heading && headingRule(lines[index + 1]) ? [index] : [],
  );
  if (starts.length === 0) return undefined;
  const after = lines.slice(starts[0]! + 2);
  const next = after.findIndex(
    (line, index) => line.trim() !== "" && headingRule(after[index + 1]),
  );
  const body = (next < 0 ? after : after.slice(0, next)).map((line) =>
    line.trim(),
  );
  const header = body.findIndex((line) => line.startsWith("|"));
  if (header < 0) return undefined;
  const problems: string[] = [];
  if (starts.length > 1)
    problems.push(`${combinationsDocument} has two “${heading}” sections.`);
  const expected = [...sharedHeader, lastHeader(heading)];
  if (cellsOf(body[header]!).join("|") !== expected.join("|"))
    problems.push(
      `The table under “${heading}” must have the columns ` +
        `${expected.join(", ")}.`,
    );
  const rows: PublishedCombination[] = [];
  let end = header + 2;
  for (; end < body.length && body[end]!.startsWith("|"); end++) {
    const cells = cellsOf(body[end]!);
    const single = (index: number) => {
      const spans = codeSpans(cells[index] ?? "");
      return spans.length === 1 ? spans[0]! : "";
    };
    rows.push({
      target: single(0),
      toolchain: single(1),
      provider: single(2),
      link: single(3),
      library: single(4),
      configurations: codeSpans(cells[5] ?? ""),
      status: single(6),
      // A link written inside a code span is text, not a link.
      evidence: [
        ...(cells[8] ?? "")
          .replace(/`[^`]*`/gu, "")
          .matchAll(/\]\(([^)\s]+)\)/gu),
      ].map((match) => match[1]!.replace(/#.*$/u, "")),
    });
  }
  const stray = [...body.slice(0, header), ...body.slice(end)].some((line) =>
    line.includes("|"),
  );
  if (body.some((line) => line.includes("<!--") || line.includes("-->")))
    problems.push(`A line under “${heading}” holds a comment delimiter.`);
  if (stray)
    problems.push(
      `A line under “${heading}” holds a | outside the section's one ` +
        "table, whose rows each start with |.",
    );
  const firstRow = starts[0]! + 2 + header + 2;
  return {
    rows,
    rowLines: rows.map((_, index) => firstRow + index),
    problems,
  };
}

/**
 * The rows of the table in the section with this heading, or undefined when
 * the section or its table is missing. The columns are the target,
 * toolchain, provider kind, link kind, library, configurations, status,
 * deployment dependency, and records. The first five cells and the status
 * each hold one code span and nothing else.
 */
export function parseCombinationTable(
  text: string,
  heading: string = matrixHeading,
): readonly PublishedCombination[] | undefined {
  return readSection(text, heading)?.rows;
}

/**
 * Compare the published rows with the table that admits builds. The matrix
 * section must hold exactly the admitted rows whose status is not `pending`,
 * each linking a record, and the awaiting section exactly the `pending`
 * ones, so a row that nothing has passed is never published beside the rows
 * that evidence did pass. `read` returns a repository file's text, or
 * undefined when the file does not exist.
 */
export async function checkCombinationRows(
  text: string,
  admitted: readonly NativeCombination[],
  read: (path: string) => Promise<string | undefined>,
): Promise<readonly string[]> {
  const matrixSection = readSection(text, matrixHeading);
  const matrix = matrixSection?.rows;
  if (matrix == null)
    return [`${combinationsDocument} has no combination table.`];
  const passed = admitted.filter((row) => row.status !== "pending");
  const pending = admitted.filter((row) => row.status === "pending");
  const awaitingSection = readSection(text, awaitingHeading);
  const awaiting = awaitingSection?.rows;
  if (awaiting == null && pending.length > 0)
    return [`${combinationsDocument} has no table under “${awaitingHeading}”.`];
  const sections = [
    { published: matrix, expected: passed, other: pending, pending: false },
    {
      published: awaiting ?? [],
      expected: pending,
      other: passed,
      pending: true,
    },
  ];
  const problems: string[] = [
    ...matrixSection!.problems,
    ...(awaitingSection?.problems ?? []),
  ];
  // Whatever ends a section early, a status row past that end is not read
  // above, so no line of the document may publish one outside the tables.
  const compared = new Set([
    ...matrixSection!.rowLines,
    ...(awaitingSection?.rowLines ?? []),
  ]);
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (!compared.has(index) && publishesStatus(line))
      problems.push(
        `Line ${index + 1} publishes a status outside the two tables.`,
      );
  }
  if (problems.length > 0) return problems;
  for (const [index, section] of sections.entries()) {
    const expected = section.expected.map(keyOf);
    const found = section.published.map(keyOf);
    // A row of the other section is reported once, where it is published.
    const elsewhere = new Map(
      section.other.map((row) => [keyOf(row), row.status]),
    );
    const publishedElsewhere = new Set(
      sections[1 - index]!.published.map(keyOf),
    );
    for (const key of found) {
      const status = elsewhere.get(key);
      if (status == null) continue;
      problems.push(
        section.pending
          ? `${key} is ${status} and belongs in the matrix.`
          : `${key} is pending and belongs under “${awaitingHeading}”.`,
      );
    }
    const missing = expected.filter((key) => !found.includes(key));
    const extra = found.filter((key) => !expected.includes(key));
    for (const key of missing) {
      if (!publishedElsewhere.has(key))
        problems.push(`${key} is not published.`);
    }
    for (const key of extra) {
      if (!elsewhere.has(key))
        problems.push(`${key} is published, but no build admits it.`);
    }
    if (
      missing.length === 0 &&
      extra.length === 0 &&
      expected.join("\n") !== found.join("\n")
    )
      problems.push("The published rows repeat or reorder the admitted rows.");
  }
  if (problems.length > 0) return problems;
  const directory = posix.dirname(combinationsDocument);
  for (const section of sections) {
    for (const [index, row] of section.published.entries()) {
      const key = keyOf(row);
      const admission = section.expected[index]!;
      if (row.status !== admission.status)
        problems.push(
          `${key} is published as ${row.status}, ` +
            `not as ${admission.status}.`,
        );
      if (
        row.configurations.length !== admission.configurations.length ||
        row.configurations.some(
          (configuration, at) => configuration !== admission.configurations[at],
        )
      )
        problems.push(`${key} publishes other build configurations.`);
      if (row.evidence.length === 0)
        problems.push(
          section.pending
            ? `${key} links no record of what is open.`
            : `${key} links no evidence file.`,
        );
      for (const link of row.evidence) {
        const path = posix.normalize(posix.join(directory, link));
        // A bare fragment links this document, which names every target.
        if (
          /^[a-z][a-z0-9+.-]*:/iu.test(link) ||
          link.startsWith("/") ||
          !path.startsWith(evidenceRoot) ||
          link === "" ||
          path === combinationsDocument
        ) {
          problems.push(
            `${key} links ${link === "" ? "this document" : link}, ` +
              "which is not an evidence record.",
          );
          continue;
        }
        // eslint-disable-next-line no-await-in-loop -- Problems stay in order.
        const record = await read(path);
        if (record == null)
          problems.push(`${key} links ${path}, which is missing.`);
        else if (!record.includes(row.target))
          problems.push(
            `${key} links ${path}, which never names ${row.target}.`,
          );
      }
    }
  }
  return problems;
}

/** Check the checked-in document against the table in the CLI package. */
export async function checkNativeCombinations(
  root: string,
): Promise<readonly string[]> {
  const read = async (path: string) => {
    try {
      return await readFile(posix.join(root, path), "utf8");
    } catch {
      return undefined;
    }
  };
  const text = await read(combinationsDocument);
  if (text == null) return [`${combinationsDocument} is missing.`];
  return await checkCombinationRows(text, nativeCombinations, read);
}

const entryPath = process.argv[1];
if (entryPath != null && pathToFileURL(entryPath).href === import.meta.url) {
  const problems = await checkNativeCombinations(process.cwd());
  if (problems.length > 0) throw new Error(problems.join("\n"));
  console.log("native-input-combinations=valid");
}
