// Save one executable for the observer. From the repository root:
//
//   node docs/evidence/scalar-math/build.ts DIRECTORY c|ts PROGRAM
//
// PROGRAM is screen, math, or mixed. c is the C control, and ts is the default
// runtime.
import assert from "node:assert/strict";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runNativeUnits } from "../../../packages/cli/src/index.ts";
import { createNodeHost } from "../../../packages/host/src/index.ts";
import { runNativeCli } from "../../../tests/native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../tests/native-toolchain.ts";
import { selectMathControl } from "../../../tests/scalar-entry/math/control.ts";

const [, , directory, selection, program] = process.argv;
assert.ok(directory);
assert.ok(selection === "c" || selection === "ts");
assert.ok(program && ["screen", "math", "mixed"].includes(program));
const mac = process.platform === "darwin";
assert.ok(mac || process.platform === "linux");
assert.equal(process.arch, mac ? "arm64" : "x64");
const original = createNodeHost();
const text = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
const control =
  selection === "c" ? await selectMathControl(original) : undefined;
const host = control?.host ?? original;

let script = await text(
  program === "mixed" ? "adoption/mixed.js" : "screen.js",
);
if (program === "mixed") {
  // Each dispatch is stepped one instruction at a time, so run few rounds.
  script = script
    .replace("100_001", "8")
    .replace(/digest === "[^"]*"/u, "digest");
}
let driver = "";
if (program === "math") {
  const edges = await text("../pow-ffi/edges.js");
  script =
    edges.slice(0, edges.indexOf("if (!closed")) + (await text("math.js"));
  driver = (await text("../scalar-entry/limits.c")) + "\n";
}
const file = join(directory, `${program}.js`);
await writeFile(file, script);
const emitted = await runNativeCli(
  { args: ["build", "--emit-c", file], version: "0.2.0" },
  original,
);
assert.equal(emitted.exitStatus, 0, emitted.stderr);
const source = driver + emitted.stdout;
const name = `${selection}-${program}`;
await writeFile(join(directory, `${name}.c`), source);
const result = await runNativeUnits(
  {
    sources: [
      { source, sourceName: "program.c" },
      ...(mac
        ? []
        : [{ source: await text("observe.c"), sourceName: "observe.c" }]),
    ],
    prebuiltObjectPaths: mac ? [join(directory, "observe.o")] : [],
  },
  "program.c",
  {
    ...host,
    async run(request) {
      if (request.args[0] === "save-executable") {
        await copyFile(request.command, join(directory, name));
      }
      return host.run(request);
    },
  },
  nativeToolchain,
  "enabled",
  undefined,
  nativeBuildConfiguration,
  { args: ["save-executable"] },
  control?.runtime,
);
assert.equal(result.exitStatus, 0, result.stderr);
assert.equal(result.stderr, "");
await writeFile(join(directory, `${name}.out`), result.stdout);
