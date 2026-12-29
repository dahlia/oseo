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

/*
 * Lists the external names of each target's system libraries for the
 * provider archive checks. Everything comes from the pinned Zig, so a Zig
 * update that changes a library also makes this table stale.
 */

import { describeTarget, type TargetName } from "@oseo/compiler";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { zigVersion } from "../../toolchain-zig/src/pin.generated.ts";
import { readNativeArchive } from "../src/native-symbols.ts";

const output = new URL("../src/system-symbols.generated.ts", import.meta.url);
const run = promisify(execFile);

/** Read the glibc names that Zig can link for x86-64 at any version. */
export function glibcNames(bytes: Uint8Array): ReadonlySet<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let at = 0;
  const byte = () => view.getUint8(at++);
  const text = () => {
    const end = bytes.indexOf(0, at);
    if (end < 0) throw new Error("Truncated glibc symbol list.");
    const value = new TextDecoder().decode(bytes.subarray(at, end));
    at = end + 1;
    return value;
  };
  const targetBits = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const next = byte();
      value |= BigInt(next & 127) << shift;
      if (next < 128) return value;
    }
  };
  for (let count = byte(); count > 0; count--) text();
  at += 1 + 3 * view.getUint8(at);
  const targets = Array.from({ length: byte() }, text);
  const index = targets.indexOf("x86_64-linux-gnu");
  if (index < 0) throw new Error("Zig lists no x86-64 glibc symbols.");
  const names = new Set<string>();
  // Functions come first. Data objects, then thread-local objects, also
  // record a size. Zig 0.17.1 lists no thread-local object.
  for (const objects of [false, true, true]) {
    let remaining = view.getUint16(at, true);
    at += 2;
    let name: string | undefined;
    for (; remaining > 0; remaining--) {
      name ??= text();
      const included = targetBits();
      if (objects) targetBits();
      const last = byte() >= 128;
      while (byte() < 128);
      if ((included >> BigInt(index)) & 1n) names.add(name);
      if (last) name = undefined;
    }
  }
  if (at !== bytes.length) throw new Error("Unknown glibc symbol list format.");
  return names;
}

/** Read the C and class names that the libSystem stubs export on AArch64. */
export function darwinNames(stubs: string): ReadonlySet<string> {
  const names = new Set<string>();
  let relevant = false;
  for (const [, key, list = ""] of stubs.matchAll(
    /^\s+(?:- )?([a-z-]+):\s+\[([^\]]*)\]/gmu,
  )) {
    if (key === "targets") relevant = /\barm64/u.test(list);
    const classes = key === "objc-classes";
    if (!relevant || !(classes || key?.endsWith("symbols"))) continue;
    for (const item of list.split(",")) {
      const name = item.trim().replace(/^'|'$/gu, "");
      if (classes) {
        names.add(`OBJC_CLASS_$_${name}`).add(`OBJC_METACLASS_$_${name}`);
        continue;
      }
      // Linker directives start with `$`. A suffix such as `$NOCANCEL`
      // selects a variant of the same C function.
      if (name.startsWith("_")) names.add(name.slice(1).split("$")[0]!);
      // The object reader marks a name that C cannot spell in the same way.
      else if (!name.startsWith("$") && name !== "") names.add(`asm:${name}`);
    }
  }
  return names;
}

async function compilerRuntimeNames(lib: string): Promise<ReadonlySet<string>> {
  const directory = join(lib, "compiler_rt");
  const files = (await readdir(directory))
    .filter((name) => name.endsWith(".zig"))
    .map((name) => join(directory, name));
  const names = new Set<string>();
  for (const file of [join(lib, "compiler_rt.zig"), ...files]) {
    // eslint-disable-next-line no-await-in-loop -- One small file at a time.
    const source = await readFile(file, "utf8");
    for (const [, name] of source.matchAll(
      /\bsymbol\([^\n;]*?"([A-Za-z0-9_]+)"/gu,
    ))
      names.add(name!);
  }
  return names;
}

/**
 * Read the C library archives that Zig builds and links into an executable.
 * Their names can be hidden, and Zig's lists of libc exports omit those.
 */
async function archiveNames(
  zig: string,
  targetName: TargetName,
  triple: string,
  libraries: readonly string[],
): Promise<ReadonlySet<string>> {
  const target = describeTarget(targetName);
  const directory = await mkdtemp(join(await realpath(tmpdir()), "oseo-libc-"));
  try {
    const source = join(directory, "main.c");
    await writeFile(source, "int main(void) { return 0; }\n");
    const { stderr } = await run(
      zig,
      ["cc", "-target", triple, "-v", source, "-o", "main"],
      { cwd: directory, maxBuffer: 1 << 26 },
    );
    // On a cold cache, Zig first links its own libraries.
    const link = stderr
      .split("\n")
      .findLast((line) => line.startsWith("ld.lld "));
    // Zig prints unquoted absolute paths, which can contain spaces.
    const paths = (link ?? "").split(/ (?=\/)/u).map((path) => path.trim());
    const names = new Set<string>();
    for (const library of libraries) {
      const path = paths.find((entry) => entry.endsWith(`/${library}`));
      if (path == null) throw new Error(`Zig did not link ${library}.`);
      // eslint-disable-next-line no-await-in-loop -- Read in link order.
      const bytes = await readFile(path);
      for (const { symbols } of readNativeArchive(target, bytes, library))
        for (const { binding, name } of symbols)
          if (binding !== "undefined") names.add(name);
    }
    return names;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function render(names: Iterable<string>): string {
  const lines = [""];
  for (const name of [...names].toSorted()) {
    if (!/^(?:asm:)?[A-Za-z0-9_$]+$/u.test(name))
      throw new Error(`Unexpected system symbol name: ${name}.`);
    const line = lines.at(-1)!;
    if (line !== "" && line.length + 1 + name.length <= 80)
      lines[lines.length - 1] = `${line} ${name}`;
    else lines.push(name);
  }
  return `\`${lines.join("\n")}\n\``;
}

/** Render the table from the Zig release that the repository pins. */
export async function renderSystemSymbols(zig = "zig"): Promise<string> {
  const { stdout } = await run(zig, ["env"]);
  const field = (name: string) =>
    new RegExp(`\\.${name} = "([^"]+)"`, "u").exec(stdout)?.[1];
  const lib = field("lib_dir");
  if (field("version") !== zigVersion || lib == null)
    throw new Error(`Expected Zig ${zigVersion}.`);
  const libc = join(lib, "libc");
  const systems: readonly (readonly [TargetName, ReadonlySet<string>])[] = [
    [
      "linux-aarch64-musl",
      await archiveNames(zig, "linux-aarch64-musl", "aarch64-linux-musl", [
        "libc.a",
        "libzigc.a",
      ]),
    ],
    [
      "linux-x86_64-gnu",
      // Every glibc executable also links a small static part of glibc.
      new Set([
        ...glibcNames(await readFile(join(libc, "glibc", "abilists"))),
        ...(await archiveNames(zig, "linux-x86_64-gnu", "x86_64-linux-gnu", [
          "libc_nonshared.a",
        ])),
      ]),
    ],
    [
      "macos-aarch64",
      darwinNames(
        await readFile(join(libc, "darwin", "libSystem.tbd"), "utf8"),
      ),
    ],
  ];
  // Store each name once, under the targets that share it.
  const groups = new Map<string, string[]>();
  for (const name of new Set(systems.flatMap(([, names]) => [...names]))) {
    const targets = systems.filter(([, names]) => names.has(name));
    const key = targets.map(([target]) => target).join(",");
    groups.set(key, [...(groups.get(key) ?? []), name]);
  }
  const entries = [...groups]
    .toSorted(([left], [right]) => (left < right ? -1 : 1))
    .map(([key, names]) => `  "${key}": ${render(names)},\n`);
  return (
    "// Generated by packages/cli/tools/generate-system-symbols.ts.\n" +
    `// Symbol names only, from the libraries of Zig ${zigVersion}.\n` +
    "\n/** System library names, keyed by the targets that define them. */\n" +
    "export const systemSymbolGroups = {\n" +
    `${entries.join("")}} as const;\n` +
    "\n/** Names that Zig's compiler runtime can define on any target. */\n" +
    `export const compilerRuntimeSymbols = ${render(
      await compilerRuntimeNames(lib),
    )};\n`
  );
}

if (import.meta.main) {
  const rendered = await renderSystemSymbols();
  if (process.argv.includes("--update")) await writeFile(output, rendered);
  else if ((await readFile(output, "utf8")) !== rendered)
    throw new Error(
      "The system symbol table is stale. " +
        "Run mise run system-symbols:update.",
    );
  console.log("system-symbols=valid");
}
