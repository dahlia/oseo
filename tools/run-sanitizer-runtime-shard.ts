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

import { spawnSync } from "node:child_process";
import { sanitizerRuntimeCommands } from "./sanitizer-runtime-shard.ts";
import { parseTestShardArguments } from "./shard.ts";

const { help, shard } = parseTestShardArguments(process.argv.slice(2));
if (help) {
  console.log("Usage: mise run test:sanitizer:runtime [--shard INDEX/TOTAL]");
} else {
  for (const args of sanitizerRuntimeCommands(process.cwd(), shard)) {
    const child = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (child.error) throw child.error;
    if (child.signal != null) {
      process.kill(process.pid, child.signal);
      break;
    }
    if (child.status !== 0) {
      process.exitCode = child.status ?? 1;
      break;
    }
  }
}
