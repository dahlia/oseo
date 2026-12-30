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

/** The facts of a file status that a fingerprint uses. */
export interface FileStatus {
  readonly ctimeMs: number;
  readonly dev: number;
  readonly ino: number | bigint;
  readonly mtimeMs: number;
  readonly size: number;
}

/** The same facts as `stat()` reports them with `bigint`. */
export interface ExactFileStatus {
  readonly ctimeNs: bigint;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
}

function milliseconds(nanoseconds: bigint): number {
  const unit = 1_000_000n;
  return Number(nanoseconds / unit) + Number(nanoseconds % unit) / 1e6;
}

/**
 * Report a file status whose file number has all its digits. `query` asks
 * for the exact status, and runs only when the ordinary number is not exact.
 * Every fact then comes from that one answer, so a file replaced between the
 * two queries is described as a whole and never mixed with the old one.
 *
 * Node.js passes a bigint through a signed 64-bit integer, so a number with
 * the highest bit set arrives negative and is read as unsigned again.
 *
 * Deno's status passes through a double, and its Node.js layer may turn that
 * double into a bigint. Such a value looks exact, so `mayQuery` is false
 * there, and the inexact number identifies no file.
 */
export async function exactFileStatus<Status extends FileStatus>(
  status: Status,
  query: () => Promise<ExactFileStatus>,
  mayQuery: boolean = !("Deno" in globalThis),
): Promise<Status | FileStatus> {
  if (Number.isSafeInteger(status.ino) || !mayQuery) return status;
  const exact = await query();
  // The new file's number can be exact as a double. It then has the form
  // that the next ordinary query reports, because callers compare with ===.
  const ino = BigInt.asUintN(64, exact.ino);
  return {
    ctimeMs: milliseconds(exact.ctimeNs),
    dev: Number(BigInt.asUintN(64, exact.dev)),
    ino: Number.isSafeInteger(Number(ino)) ? Number(ino) : ino,
    mtimeMs: milliseconds(exact.mtimeNs),
    size: Number(exact.size),
  };
}
