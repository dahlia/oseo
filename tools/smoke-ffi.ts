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

/**
 * The root-project FFI fixture, and a smoke that builds and runs it with a
 * packaged `oseo`. The release staging runs the smoke through the installed
 * npm CLI and through the offline standalone archive. By hand:
 *
 *     node tools/smoke-ffi.ts ZIG OSEO [ARG...]
 *
 * `ZIG` is an installed Zig executable. `OSEO` and its arguments are the
 * command to test, such as `node "$PWD/node_modules/@oseo/cli/dist/main.js"`.
 * The command runs in the project's directory, so its paths must be absolute.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import type { NativeSdk, TargetName } from "../packages/compiler/src/index.ts";

/** The only header of the project's SDK, *sdk/add.h*. */
export const ffiProjectHeader: string = `int add_one(int);
int user_calls(void);
`;

/** The C source of the project's only archive, *sdk/add.a*. */
export const ffiProjectProvider: string = `${ffiProjectHeader}static int calls;
int add_one(int n) {
  ++calls;
  return n < 100 ? n + 1 : n;
}
int user_calls(void) { return calls; }
`;

interface FfiProjectSources {
  readonly "add.ffi.d.ts": string;
  readonly "main.ts": string;
  readonly "math.ffi.d.ts": string;
  readonly "other.js": string;
}

/**
 * The project's own sources. Two modules call the archive, one typed and
 * one not, and one calls the system's `ldexp()`.
 */
export const ffiProjectSources: FfiProjectSources = {
  "math.ffi.d.ts": `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
`,
  "add.ffi.d.ts": `// @oseo-ffi-version 2
// @oseo-ffi-include "add.h"
// @oseo-ffi add_one
// @oseo-ffi-abi (int) -> int
export function inc(n: number): number;
// @oseo-ffi user_calls
// @oseo-ffi-abi () -> int
export function calls(): number;
`,
  "other.js": `import { inc as next } from "./add.ffi.js";
export function other(n) { return next(n); }`,
  "main.ts": `import { scale } from "./math.ffi.js";
import { inc, calls } from "./add.ffi.js";
import { other } from "./other.js";
function typed(n: number) { return inc(n); }
function shadow(inc) { return inc(9); }
console.log(typed(2), other(3), scale(2, 3), shadow(x => x));
for (const f of [typed, other]) {
  try { f({valueOf() { console.log("converted"); }}); }
  catch (e) { console.log(e.name); }
  try { f(0.5); } catch (e) { console.log(e.name); }
}
console.log(calls());`,
};

/** What the project prints. Refused calls leave the last number at two. */
export const ffiProjectOutput =
  "3 4 16 9\nTypeError\nRangeError\nTypeError\nRangeError\n2\n";

/** The project's registration, as its *ffi.json* spells it. */
export interface FfiProjectManifest {
  readonly declarations: readonly string[];
  readonly importers: readonly string[];
  readonly sdk: NativeSdk;
}

function sha256(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Write the project around an archive that was built for `target`. */
export async function writeFfiProject(
  root: string,
  target: TargetName,
  archive: Uint8Array,
): Promise<FfiProjectManifest> {
  const manifest: FfiProjectManifest = {
    declarations: ["add.ffi.d.ts", "math.ffi.d.ts"],
    importers: ["main.ts", "other.js"],
    sdk: {
      directory: "sdk",
      id: "test-1",
      target,
      headers: [{ name: "add.h", sha256: sha256(ffiProjectHeader) }],
      archives: [{ name: "add.a", sha256: sha256(archive) }],
      deploymentDependencies: [],
    },
  };
  await mkdir(join(root, "sdk"));
  await Promise.all([
    writeFile(join(root, "sdk", "add.h"), ffiProjectHeader),
    writeFile(join(root, "sdk", "add.a"), archive),
    writeFile(join(root, "ffi.json"), JSON.stringify(manifest)),
    ...Object.entries(ffiProjectSources).map(([name, source]) =>
      writeFile(join(root, name), source),
    ),
  ]);
  return manifest;
}

/** A packaged `oseo` and the environment that it runs in. */
export interface SmokeCommand {
  /** The executable and any arguments before the CLI's own. */
  readonly command: readonly [string, ...string[]];
  /** Replaces the whole environment when it is given. */
  readonly env?: NodeJS.ProcessEnv;
}

/** Oseo's name for this host and Zig's. */
function hostTarget(): readonly [oseo: TargetName, zig: string] {
  if (process.platform === "linux" && process.arch === "x64")
    return ["linux-x86_64-gnu", "x86_64-linux-gnu"];
  if (process.platform === "darwin" && process.arch === "arm64")
    return ["macos-aarch64", "aarch64-macos"];
  throw new Error(`Unsupported FFI host: ${process.platform}/${process.arch}.`);
}

/**
 * Build and run the project with a packaged `oseo` in the configurations
 * given, then check what the same executable must refuse. `directory` must
 * exist and be empty.
 */
export async function smokeFfi(
  directory: string,
  zig: string,
  { command: [executable, ...prefix], env = process.env }: SmokeCommand,
  configurations: readonly ("checked" | "optimized")[],
): Promise<void> {
  const [target, zigTarget] = hostTarget();
  const parent = await realpath(directory);
  const native = join(parent, "native");
  const root = join(parent, "app");
  await Promise.all([mkdir(native), mkdir(root)]);
  const tool = (...args: string[]) =>
    execFileSync(zig, args, {
      cwd: native,
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
  await writeFile(join(native, "add.c"), ffiProjectProvider);
  tool("cc", "-target", zigTarget, "-O2", "-c", "add.c", "-o", "add.o");
  tool("ar", "rcs", "add.a", "add.o");
  await writeFfiProject(root, target, await readFile(join(native, "add.a")));

  const oseo = (...args: string[]) =>
    spawnSync(executable, [...prefix, ...args], {
      cwd: root,
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10 * 60 * 1000,
    });
  for (const configuration of configurations) {
    const shared = ["--zig", zig, "--build-config", configuration];
    const ran = oseo("run", ...shared, "--ffi", "ffi.json", "main.ts");
    assert.equal(ran.stderr, "");
    assert.equal(ran.stdout, ffiProjectOutput);
    assert.equal(ran.status, 0);
    const name = `program-${configuration}`;
    const output = ["-o", name, "main.ts"];
    const built = oseo("build", ...shared, "--ffi", "ffi.json", ...output);
    assert.equal(built.stderr, "");
    assert.equal(built.status, 0);
    assert.equal(
      execFileSync(join(root, name), { encoding: "utf8" }),
      ffiProjectOutput,
    );
  }

  const refuse = async (reason: RegExp, ...args: string[]) => {
    const refused = oseo("build", "--zig", zig, "-o", "no", ...args);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, reason);
    await assert.rejects(access(join(root, "no")));
  };
  // The option is the only way in, and it grants what the file lists.
  await refuse(/OSEO3001.*could not be read/u, "main.ts");
  const other = ["--target", "linux-aarch64-musl", "--ffi", "ffi.json"];
  await refuse(/OSEO3002.*SDK target differs/u, ...other, "main.ts");
  await writeFile(
    join(root, "outside.js"),
    'import { inc } from "./add.ffi.js"; inc(1);',
  );
  await refuse(/OSEO\d+.*trusted/u, "--ffi", "ffi.json", "outside.js");
  await writeFile(join(root, "sdk", "add.h"), `${ffiProjectHeader}\n`);
  await refuse(/OSEO\d+.*digest/u, "--ffi", "ffi.json", "main.ts");
  // No refusal may leave an adapter or an output in the project.
  const files = new Set(await readdir(root));
  for (const configuration of configurations)
    files.delete(`program-${configuration}`);
  const expected = [...Object.keys(ffiProjectSources), "ffi.json", "sdk"];
  assert.deepEqual(
    [...files].toSorted(),
    [...expected, "outside.js"].toSorted(),
  );
}

if (
  process.argv[1] != null &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [, , zig, executable, ...args] = process.argv;
  if (zig == null || executable == null)
    throw new Error("Usage: node tools/smoke-ffi.ts ZIG OSEO [ARG...]");
  const scratch = await mkdtemp(join(tmpdir(), "oseo-ffi-smoke-"));
  try {
    await smokeFfi(scratch, resolve(zig), { command: [executable, ...args] }, [
      "checked",
      "optimized",
    ]);
    console.log("Passed the root-project FFI smoke.");
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}
