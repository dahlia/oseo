// Save one executable for the observer. From the repository root:
//
//   node docs/evidence/scalar-math/build.ts DIRECTORY c|ts screen|math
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

const [, , directory, selection, program] = process.argv;
assert.ok(directory);
assert.ok(selection === "c" || selection === "ts");
assert.ok(program === "screen" || program === "math");
assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
const original = createNodeHost();
const text = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
// The candidate lands after PROTOCOL.md, so this import is not a literal.
const { candidate }: { candidate?: typeof import("./candidate.ts").candidate } =
  selection === "ts"
    ? await import(new URL("candidate.ts", import.meta.url).href)
    : {};
const selected = await candidate?.(original);
const host = selected?.host ?? original;

let script = await text("screen.js");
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
      { source: await text("observe.c"), sourceName: "observe.c" },
    ],
    prebuiltObjectPaths: [],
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
  selected?.runtime,
);
assert.equal(result.exitStatus, 0, result.stderr);
assert.equal(result.stderr, "");
await writeFile(join(directory, `${name}.out`), result.stdout);
