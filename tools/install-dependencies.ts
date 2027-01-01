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

import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/**
 * Seconds to wait before each further CI attempt, 6.5 minutes in all. pnpm
 * itself retries some failures within seconds, but it stops at once on a 404,
 * which pkg.pr.new has returned for a published file for over 30 seconds.
 */
export const retryDelays: readonly number[] = [15, 45, 90, 120, 120];

/**
 * pnpm errors that say a download failed. A wrong checksum, an outdated
 * lockfile, and a failed script do not match: another attempt cannot fix them.
 */
const downloadFailure = new RegExp(
  `ERR_PNPM_(?:${[
    "TARBALL_(?:HTTP_STATUS|FETCH_TARBALL|IO_ERROR|SIBLING_FETCH_FAILED)",
    "FETCH_[0-9]+",
    "META_FETCH_FAIL",
    "REGISTRY_NETWORK_ERROR",
    "RESOLVING_NPM_RESOLVER_(?:NETWORK|BODY_READ)_ERROR",
  ].join("|")})(?![A-Z_])`,
  "u",
);

/** The exit status of one attempt and everything it printed. */
export interface InstallAttempt {
  readonly output: string;
  readonly status: number;
}

/** Repeat an installation whose download failed, and return its last status. */
export async function installWithRetries(
  attempt: () => Promise<InstallAttempt>,
  [seconds, ...delays]: readonly number[],
  wait: (seconds: number) => Promise<void>,
): Promise<number> {
  const { output, status } = await attempt();
  if (status === 0 || seconds == null || !downloadFailure.test(output)) {
    return status;
  }
  console.error(`A download failed. Trying again in ${seconds} seconds.`);
  await wait(seconds);
  return installWithRetries(attempt, delays, wait);
}

function runPnpm(): Promise<InstallAttempt> {
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["install", "--frozen-lockfile"], {
      stdio: ["inherit", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      process.stdout.write(text);
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      process.stderr.write(text);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ output, status: status ?? 1 }));
  });
}

if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // A developer sees the failure at once and can decide what to do.
  const delays = process.env.CI ? retryDelays : [];
  process.exitCode = await installWithRetries(runPnpm, delays, (seconds) =>
    sleep(seconds * 1000),
  );
}
