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
import { test } from "node:test";
import {
  installWithRetries,
  retryDelays,
} from "../tools/install-dependencies.ts";

const notFound = [
  "Error: ERR_PNPM_TARBALL_HTTP_STATUS",
  "  × installing dependencies",
  "  ╰─▶ Tarball server returned HTTP 404 for https://pkg.pr.new/name@rev",
].join("\n");

async function install(outputs: readonly string[]) {
  const waits: number[] = [];
  let attempts = 0;
  const status = await installWithRetries(
    async () => {
      const output = outputs[attempts] ?? "";
      attempts += 1;
      return { output, status: output === "" ? 0 : 1 };
    },
    retryDelays,
    async (seconds) => {
      waits.push(seconds);
    },
  );
  return { attempts, status, waits };
}

test("a failed dependency download is tried again", async () => {
  assert.deepEqual(await install([]), { attempts: 1, status: 0, waits: [] });
  assert.deepEqual(await install([notFound, notFound]), {
    attempts: 3,
    status: 0,
    waits: retryDelays.slice(0, 2),
  });
});

test("dependency downloads stop after the last delay", async () => {
  const attempts = retryDelays.length + 1;
  assert.deepEqual(await install(Array(attempts + 1).fill(notFound)), {
    attempts,
    status: 1,
    waits: retryDelays,
  });
});

for (const code of [
  "ERR_PNPM_OUTDATED_LOCKFILE",
  "ERR_PNPM_TARBALL_INTEGRITY",
  "ELIFECYCLE",
]) {
  test(`an installation is not repeated after ${code}`, async () => {
    const result = await install([`Error: ${code}`]);
    assert.deepEqual(result, { attempts: 1, status: 1, waits: [] });
  });
}

function read(path: string): Promise<string> {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("mise and CI install through the retrying tool", async () => {
  assert.match(
    await read("mise.toml"),
    /^run = "node tools\/install-dependencies\.ts"$/mu,
  );
  const workflows = await Promise.all([
    read(".github/workflows/main.yaml"),
    read(".github/workflows/native-optimized.yaml"),
  ]);
  assert.doesNotMatch(workflows.join("\n"), /pnpm install/u);
});
