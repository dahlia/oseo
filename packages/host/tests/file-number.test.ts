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
import { exactFileStatus } from "../src/file-number.ts";

// An NTFS number whose entry was reused 0x1234 times.
const large = 0x1234_0000_0001_2345n;

const ordinary = (ino: number) =>
  ({ ctimeMs: 1.5, dev: 3, ino, mtimeMs: 2.5, size: 4 }) as const;

const exact = (ino: bigint) =>
  ({
    ctimeNs: 1_250_000n,
    dev: 5n,
    ino,
    mtimeNs: 7_500_000n,
    size: 6n,
  }) as const;

const unexpected = () => Promise.reject(new Error("unexpected query"));

test("an exact file number needs no second query", async () => {
  for (const ino of [0, 7, Number.MAX_SAFE_INTEGER]) {
    const status = ordinary(ino);
    // eslint-disable-next-line no-await-in-loop -- Independent examples.
    assert.equal(await exactFileStatus(status, unexpected, true), status);
  }
});

test("two files that share a double keep distinct numbers", async () => {
  assert.equal(Number(large), Number(large + 1n));
  for (const ino of [large, large + 1n]) {
    const query = async () => exact(ino);
    // The file may have been replaced since the first query by one with the
    // same double, so no fact of that query is kept.
    assert.deepEqual(
      // eslint-disable-next-line no-await-in-loop -- Independent examples.
      await exactFileStatus(ordinary(Number(large)), query, true),
      { ctimeMs: 1.25, dev: 5, ino, mtimeMs: 7.5, size: 6 },
    );
  }
});

test("a host without exact numbers keeps the inexact one", async () => {
  const status = ordinary(Number(large));
  assert.equal(await exactFileStatus(status, unexpected, false), status);
});
