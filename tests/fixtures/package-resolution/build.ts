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

import { argv, stdout } from "node:process";
import { pathToFileURL } from "node:url";

import {
  printModuleResolutionTrace,
  type CompilerHost,
  type ModuleResolutionTrace,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";
import { runNativeCli } from "../../native-cli.ts";

/** Both hosts under Deno, which also implements the Node.js APIs. */
export const hosts: readonly CompilerHost[] =
  "Deno" in globalThis
    ? [createNodeHost(), createDenoHost()]
    : [createNodeHost()];

/** Options for one build. */
export interface BuildOptions {
  readonly args?: readonly string[];
  readonly experimentalUserFfi?: boolean;
  readonly host?: CompilerHost;
}

/** What a build printed and what it observed. */
export interface Build {
  readonly exitStatus: number;
  readonly stderr: string;
  readonly stdout: string;
  readonly trace: ModuleResolutionTrace;
}

/** Compile without a native toolchain, and keep what discovery observed. */
export async function build(
  entry: string,
  options: BuildOptions = {},
): Promise<Build> {
  const traces: ModuleResolutionTrace[] = [];
  const { args = [], experimentalUserFfi = false } = options;
  const { exitStatus, stderr, ...output } = await runNativeCli(
    { args: ["build", "--dump-mir", ...args, entry], version: "test" },
    options.host ?? hosts.at(-1)!,
    undefined,
    undefined,
    {
      experimentalUserFfi,
      observeModuleResolution(trace) {
        traces.push(trace);
      },
    },
  );
  const [trace] = traces;
  if (trace == null || traces.length !== 1) {
    throw new Error(`${entry} has ${traces.length} traces.\n${stderr}`);
  }
  return { exitStatus, stderr, stdout: output.stdout, trace };
}

/** The part of a build that every compiler host must reproduce exactly. */
export function reproducible({ exitStatus, stderr, trace }: Build): string {
  return JSON.stringify({
    exitStatus,
    stderr,
    trace: printModuleResolutionTrace(trace),
  });
}

// Run as a program, build each entry in turn with this process's own host.
if (argv[1] != null && import.meta.url === pathToFileURL(argv[1]).href) {
  for (const entry of argv.slice(2)) {
    // eslint-disable-next-line no-await-in-loop -- Lines follow the arguments.
    stdout.write(`${reproducible(await build(entry))}\n`);
  }
}
