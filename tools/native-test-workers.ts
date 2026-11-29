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

import { availableParallelism } from "node:os";

/** Leave half the CPUs for another local or self-hosted lane. */
export function nativeTestWorkers(
  cpus: number,
  environment: Readonly<NodeJS.ProcessEnv>,
): number {
  const dedicated =
    environment.GITHUB_ACTIONS === "true" &&
    environment.RUNNER_ENVIRONMENT !== "self-hosted";
  return Math.max(1, dedicated ? cpus : Math.floor(cpus / 2));
}

if (import.meta.main) {
  console.log(nativeTestWorkers(availableParallelism(), process.env));
}
