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
  row: Pick<PublishedCombination, "target" | "toolchain" | "provider" | "link">,
): string => [row.target, row.toolchain, row.provider, row.link].join("/");

/** Whether a line is the rule under a first-level or second-level heading. */
const headingRule = (line: string | undefined): boolean =>
  /^(?:-{3,}|={3,})\s*$/u.test(line ?? "");

/**
 * The lines of the second-level section with this heading, up to the next
 * first-level or second-level heading. Hongdown writes both as a text line
 * over a rule of `=` or `-`.
 */
function sectionLines(
  text: string,
  heading: string,
): readonly string[] | undefined {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex(
    (line, index) => line.trim() === heading && headingRule(lines[index + 1]),
  );
  if (start < 0) return undefined;
  const body = lines.slice(start + 2);
  const next = body.findIndex(
    (line, index) => line.trim() !== "" && headingRule(body[index + 1]),
  );
  return next < 0 ? body : body.slice(0, next);
}

/**
 * Read the table of the section with this heading. The table's first header
 * cell is “Target”, and its columns are the target, toolchain, provider
 * kind, link kind, configurations, status, deployment dependency, and
 * records. Each of the first four and the status hold one code span and
 * nothing else. The table ends at the first line that is not a row, however
 * the row is indented.
 */
export function parseCombinationTable(
  text: string,
  heading: string = matrixHeading,
): readonly PublishedCombination[] | undefined {
  const lines = sectionLines(text, heading);
  if (lines == null) return undefined;
  const header = lines.findIndex((line) => /^\s*\|\s*Target\s*\|/u.test(line));
  if (header < 0) return undefined;
  const rows: PublishedCombination[] = [];
  for (const indented of lines.slice(header + 2)) {
    const line = indented.trim();
    if (!line.startsWith("|")) break;
    const cells = line
      .slice(1, line.lastIndexOf("|"))
      .split("|")
      .map((cell) => cell.trim());
    const single = (index: number) => {
      const spans = codeSpans(cells[index] ?? "");
      return spans.length === 1 ? spans[0]! : "";
    };
    rows.push({
      target: single(0),
      toolchain: single(1),
      provider: single(2),
      link: single(3),
      configurations: codeSpans(cells[4] ?? ""),
      status: single(5),
      evidence: [...(cells[7] ?? "").matchAll(/\]\(([^)\s]+)\)/gu)].map(
        (match) => match[1]!.replace(/#.*$/u, ""),
      ),
    });
  }
  return rows;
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
  const matrix = parseCombinationTable(text, matrixHeading);
  if (matrix == null)
    return [`${combinationsDocument} has no combination table.`];
  const passed = admitted.filter((row) => row.status !== "pending");
  const pending = admitted.filter((row) => row.status === "pending");
  const awaiting = parseCombinationTable(text, awaitingHeading);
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
  const problems: string[] = [];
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
      if (row.configurations.join(",") !== admission.configurations.join(","))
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
