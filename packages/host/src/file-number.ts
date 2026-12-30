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

/** The bigint form of a file status, as `stat()` with `bigint` reports it. */
export interface ExactFileStatus {
  readonly ino: bigint;
}

/**
 * Report a file number without losing digits. `inode` is what the ordinary
 * status reported, and `query` asks for the exact one. The query runs only
 * when the ordinary number is not exact. If the file was replaced between
 * the two, the inexact number is returned, which identifies no file.
 *
 * Deno's status passes through a double, and its Node.js layer may turn that
 * double into a bigint. Such a value looks exact, so `mayQuery` is false there.
 */
export async function exactFileNumber(
  inode: number,
  query: () => Promise<ExactFileStatus>,
  mayQuery: boolean = !("Deno" in globalThis),
): Promise<number | bigint> {
  if (Number.isSafeInteger(inode) || !mayQuery) return inode;
  const { ino } = await query();
  return Number(ino) === inode ? ino : inode;
}
