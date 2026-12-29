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

/** One table row as the document spells it. */
export interface PublishedCombination {
  readonly target: string;
  readonly toolchain: string;
  readonly provider: string;
  readonly link: string;
  readonly configurations: readonly string[];
  readonly status: string;
  /** Link destinations in the evidence cell, without their fragments. */
  readonly evidence: readonly string[];
}

const codeSpans = (cell: string): readonly string[] =>
  [...cell.matchAll(/`([^`]+)`/gu)].map((match) => match[1]!);

const keyOf = (
  row: Pick<PublishedCombination, "target" | "toolchain" | "provider" | "link">,
): string => [row.target, row.toolchain, row.provider, row.link].join("/");

/**
 * Read the table whose first header cell is “Target”. Its columns are the
 * target, toolchain, provider kind, link kind, configurations, status,
 * deployment dependency, and evidence. Each of the first four and the status
 * hold one code span.
 */
export function parseCombinationTable(
  text: string,
): readonly PublishedCombination[] | undefined {
  const lines = text.split(/\r?\n/u);
  const header = lines.findIndex((line) => /^\|\s*Target\s*\|/u.test(line));
  if (header < 0) return undefined;
  const rows: PublishedCombination[] = [];
  for (const line of lines.slice(header + 2)) {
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
 * Compare the published rows with the table that admits builds, and require
 * every row to link a record. `read` returns a repository file's text, or
 * undefined when the file does not exist.
 */
export async function checkCombinationRows(
  text: string,
  admitted: readonly NativeCombination[],
  read: (path: string) => Promise<string | undefined>,
): Promise<readonly string[]> {
  const published = parseCombinationTable(text);
  if (published == null)
    return [`${combinationsDocument} has no combination table.`];
  const problems: string[] = [];
  const expected = admitted.map(keyOf);
  const found = published.map(keyOf);
  if (expected.join("\n") !== found.join("\n")) {
    for (const key of expected) {
      if (!found.includes(key)) problems.push(`${key} is not published.`);
    }
    for (const key of found) {
      if (!expected.includes(key))
        problems.push(`${key} is published, but no build admits it.`);
    }
    if (problems.length === 0)
      problems.push("The published rows repeat or reorder the admitted rows.");
    return problems;
  }
  const directory = posix.dirname(combinationsDocument);
  for (const [index, row] of published.entries()) {
    const key = keyOf(row);
    const admission = admitted[index]!;
    if (row.status !== admission.status)
      problems.push(
        `${key} is published as ${row.status}, ` +
          `not as ${admission.status}.`,
      );
    if (row.configurations.join(",") !== admission.configurations.join(","))
      problems.push(`${key} publishes other build configurations.`);
    if (row.evidence.length === 0)
      problems.push(`${key} links no evidence file.`);
    for (const link of row.evidence) {
      const path = posix.normalize(posix.join(directory, link));
      if (
        /^[a-z][a-z0-9+.-]*:/iu.test(link) ||
        !path.startsWith(evidenceRoot)
      ) {
        problems.push(`${key} links ${link}, which is not an evidence record.`);
        continue;
      }
      // eslint-disable-next-line no-await-in-loop -- Problems stay in order.
      const record = await read(path);
      if (record == null)
        problems.push(`${key} links ${path}, which is missing.`);
      else if (!record.includes(row.target))
        problems.push(`${key} links ${path}, which never names ${row.target}.`);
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
