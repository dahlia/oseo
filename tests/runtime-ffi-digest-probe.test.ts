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
import {
  compareDigest,
  host,
  missingHeaders,
  withDigestProbe,
} from "./ffi-probes/digest/runtime.ts";

const nativeTarget = targetForExecutionHost(host.executionHost!);
// Deno's node:test shim counts a skip inside the callback as a pass.
if (missingHeaders) test.skip(missingHeaders);
else
  test(
    "SHA-256 copies the view before normalization and settles on delivery",
    { skip: nativeTarget == null ? "requires a supported native host" : false },
    async (t) => {
      await withDigestProbe(true, async (run, report) => {
        t.diagnostic(report.trim());
        const expected = await crypto.subtle.digest(
          "SHA-256",
          new Uint8Array(16).fill(0x5a),
        );
        assert.ok(report.includes(Buffer.from(expected).toString("hex")));
        assert.match(report, /digest ok/u);
        assert.match(
          report,
          nativeTarget!.operatingSystem === "linux"
            ? /libcrypto\.so\.[34]/u
            : /lib(commonCrypto|System)/iu,
        );
        for (const kind of ["buffer", "uint8", "uint16", "data"] as const) {
          for (const state of ["ordinary", "detached", "shared"] as const) {
            // eslint-disable-next-line no-await-in-loop -- One case at a time.
            await compareDigest(run, {
              kind,
              state,
              offset: kind === "buffer" ? 0 : 8,
              length: 16,
              seed: 0x5a,
              step: 0,
            });
          }
        }
      });
    },
  );
