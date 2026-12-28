// Keep the power probe's 37 sibling dispatches and 44 callback edges.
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

const [, , directory, mode] = process.argv;
assert.ok(directory && (mode === "c" || mode === "ts"));
assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
const original = createNodeHost();
const selected =
  mode === "ts"
    ? await (await import("./selection.ts")).candidate(original)
    : undefined;
const host = selected?.host ?? original;
if (selected) {
  console.error("Generated header bytes", Buffer.byteLength(selected.header));
}
const edges = await readFile(
  new URL("../pow-ffi/edges.js", import.meta.url),
  "utf8",
);
const script = join(directory, "edges.js");
await writeFile(
  script,
  edges.slice(0, edges.indexOf("if (!closed")) +
    `
if (!closed) throw new Error("iterator");
if (Math.round(2.5) !== 3) throw new Error("round");
if (Math.sign(-3) !== -1) throw new Error("sign");
if (Math.clz32(1) !== 31) throw new Error("clz32");
if (Math.imul(-1, 5) !== -5) throw new Error("imul");
`,
);
const emitted = await runNativeCli(
  { args: ["build", "--emit-c", script], version: "0.2.0" },
  original,
);
assert.equal(emitted.exitStatus, 0, emitted.stderr);
const driver = await readFile(new URL("limits.c", import.meta.url), "utf8");
const observer = await readFile(new URL("peaks.c", import.meta.url), "utf8");
const source = driver + "\n" + emitted.stdout;
await writeFile(join(directory, mode + ".c"), source);
for (const gc of ["ordinary", "forced"]) {
  const marker = "scalar-" + gc;
  // eslint-disable-next-line no-await-in-loop -- Keep call histories paired.
  const result = await runNativeUnits(
    {
      sources: [
        { source, sourceName: "limits.c" },
        { source: observer, sourceName: "peaks.c" },
      ],
      prebuiltObjectPaths: [],
    },
    "limits.c",
    {
      ...host,
      async run(request) {
        if (request.args[0] === marker) {
          await copyFile(request.command, join(directory, mode + "-" + gc));
        }
        return host.run(request);
      },
    },
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
    {
      args: [marker],
      environment: {
        variables: gc === "forced" ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
      },
    },
    selected?.runtime,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trimEnd().split("\n").length, 108);
  console.log(gc);
  process.stdout.write(result.stdout);
}
