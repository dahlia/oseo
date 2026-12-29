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
import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import { host, withReadProbe } from "./native-io/probes/read-at/runtime.ts";

const nativeTarget = targetForExecutionHost(host.executionHost!);

test(
  "positioned reads keep the file and buffer until terminal cleanup",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async (t) => {
    await withReadProbe(true, async (compare, report) => {
      t.diagnostic(report);
      assert.match(report, /read-at ok/u);
      assert.match(report, /backend=(io_uring|pread|dispatch_io)/u);
      for (const [size, offset, length] of [
        [8192, 4096, 4096],
        [4097, 4096, 4096],
        [4096, 4096, 1],
        [0, 0, 1],
        [7, 2 ** 32 + 1, 3],
        [32, 0, 65536],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- One file per process.
        await compare({ size, offset, length, seed: 87 });
      }
    });
  },
);
