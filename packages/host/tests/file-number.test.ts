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
import test from "node:test";
import { exactFileNumber } from "../src/file-number.ts";

// An NTFS number whose entry was reused 0x1234 times.
const exact = 0x1234_0000_0001_2345n;

const unexpected = () => Promise.reject(new Error("unexpected query"));

const report = (ino: bigint) =>
  exactFileNumber(Number(ino), async () => ({ ino }), true);

test("an exact file number needs no second query", async () => {
  for (const inode of [0, 7, Number.MAX_SAFE_INTEGER]) {
    // eslint-disable-next-line no-await-in-loop -- Independent examples.
    assert.equal(await exactFileNumber(inode, unexpected, true), inode);
  }
});

test("two files that share a double keep distinct numbers", async () => {
  const other = exact + 1n;
  assert.equal(Number(exact), Number(other));
  assert.equal(await report(exact), exact);
  assert.equal(await report(other), other);
});

test("a file replaced between the queries stays inexact", async () => {
  const inode = Number(exact);
  const replaced = async () => ({ ino: exact + (1n << 32n) });
  assert.equal(await exactFileNumber(inode, replaced, true), inode);
});

test("a host without exact numbers keeps the inexact one", async () => {
  const inode = Number(exact);
  const query = async () => ({ ino: BigInt(inode) });
  assert.equal(await exactFileNumber(inode, query, false), inode);
});
