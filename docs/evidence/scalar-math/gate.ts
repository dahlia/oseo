// Judge the criteria that need no single-stepping. From the root:
//
//   node docs/evidence/scalar-math/gate.ts DIRECTORY
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  PreparedNativeRuntimeMismatchError,
  runNativeUnits,
} from "../../../packages/cli/src/index.ts";
import * as compiler from "../../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../../packages/host/src/index.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
  runNativeCli,
} from "../../../tests/native-toolchain.ts";
import { elfSymbols } from "../../../tests/helpers/elf-symbols.ts";
import * as fixtures from "../../../tests/native/fixtures/math-namespace.ts";
import { candidate } from "./candidate.ts";

const [, , directory] = process.argv;
assert.ok(directory);
await mkdir(directory, { recursive: true });
const original = createNodeHost();
const selected = await candidate(original);
const site = selected.runtime
  .getRuntimeInput()
  .assets.find((asset) => asset.name === "runtime_math.c");
assert.ok(site);
// The first line of the header is a stamp that covers absolute paths, and
// the adapter's name holds the runtime ABI. Neither is part of the design.
const unstamped = selected.header.slice(selected.header.indexOf("\n") + 1);
const header = unstamped.replaceAll(/oseo_ffi_m5_\d+_/gu, "oseo_ffi_");
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
console.log("scalar.h", Buffer.byteLength(unstamped), digest(header));
console.log(
  "runtime_math.c",
  digest(await selected.host.readTextFile(site.url)),
);

const operand = "const n = { valueOf() { return 2.5; } };\n";
const loop = (count: number, body: string) =>
  `let total = 0;
for (let i = 0; i < ${count}; i++) {
  ${body}
}
console.log(total);
`;
const primitive = loop(
  1_000_001,
  `const kind = i % 4;
  if (kind === 0) total = total + Math.round(2.5);
  else if (kind === 1) total = total + Math.sign(-3);
  else if (kind === 2) total = total + Math.clz32(1);
  else total = total + Math.imul(-1, 5);`,
);
const programs = {
  failures: `globalThis.operand = { valueOf() { return -1; } };\n`,
  primitive,
  coercion: operand + loop(1_000_001, "total = total + Math.round(n);"),
  error: loop(
    500_001,
    `try { Math.round(1n); } catch (e) {
    if (e instanceof TypeError) total = total + 1;
  }`,
  ),
  ...Object.fromEntries(
    fixtures.mathNamespaceFixtures.map(({ name, source }) => [name, source]),
  ),
};
const driver = await readFile(new URL("failures.c", import.meta.url), "utf8");

async function run(
  name: string,
  source: string,
  selection: typeof selected | undefined,
  forced: boolean,
) {
  const host = selection?.host ?? original;
  const saved = join(directory!, `${selection ? "ts" : "c"}-${name}`);
  const result = await runNativeUnits(
    {
      sources: [{ source, sourceName: "program.c" }],
      prebuiltObjectPaths: [],
    },
    "program.c",
    {
      ...host,
      async run(request) {
        if (request.args[0] === "gate") await copyFile(request.command, saved);
        return host.run(request);
      },
    },
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
    {
      args: ["gate"],
      environment: {
        variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
      },
    },
    selection?.runtime,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  return { text: result.stdout, bytes: (await stat(saved)).size };
}

for (const [name, text] of Object.entries(programs)) {
  const file = join(directory, `${name}.js`);
  // eslint-disable-next-line no-await-in-loop -- Bound native work.
  await writeFile(file, text);
  // eslint-disable-next-line no-await-in-loop -- Bound native work.
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", file], version: "0.2.0" },
    original,
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  const source = (name === "failures" ? driver : "") + emitted.stdout;
  // Collecting at every safepoint would only multiply the long loops.
  const modes = text.includes("let total = 0;") ? [false] : [false, true];
  for (const forced of modes) {
    // eslint-disable-next-line no-await-in-loop -- Bound native work.
    const c = await run(name, source, undefined, forced);
    // eslint-disable-next-line no-await-in-loop -- Bound native work.
    const ts = await run(name, source, selected, forced);
    assert.equal(ts.text, c.text, name);
    assert.ok(ts.bytes * 100 <= c.bytes * 101, `${name} size`);
    const lines = c.text.trimEnd().split("\n");
    if (name === "failures") {
      assert.deepEqual(
        lines.map((line) => line.split(" ").slice(0, 4).join(" ")),
        ["round 1", "sign 1", "clz32 1", "imul 1", "imul 2"].flatMap((hook) => [
          `${hook} 1 OSEO2001`,
          `${hook} 2 not`,
        ]),
      );
    }
    console.log(
      name,
      forced ? "forced" : "ordinary",
      lines.length === 1 ? lines[0] : `${lines.length} lines`,
      c.bytes,
      ts.bytes,
      (ts.bytes / c.bytes).toFixed(4),
    );
    if (name === "failures" && !forced) process.stdout.write(c.text);
  }
}

// Select from a copy, so that the stale checks never edit the checkout.
const root = fileURLToPath(new URL("../../../", import.meta.url));
const copy = await mkdtemp(join(directory, "copy-"));
await symlink(join(root, "packages"), join(copy, "packages"));
const entries = join(copy, "tests/scalar-entry");
await cp(join(root, "tests/scalar-entry"), entries, { recursive: true });
const module: typeof import("../../../tests/scalar-entry/math/select.ts") =
  await import(pathToFileURL(join(entries, "math/select.ts")).href);
const target = compiler.targetForExecutionHost(original.executionHost!)!;
const cache = original.cache!;
const published: string[] = [];
let consumed = false;
const isolated: typeof original = {
  ...original,
  run(request) {
    // Only a link names the published archive among its inputs.
    consumed ||= request.args.some((arg) => arg === published[0]);
    return original.run(request);
  },
  cache: {
    acquireFileLock: cache.acquireFileLock,
    hasFile: cache.hasFile,
    async getDirectory(name: string) {
      const path = join(copy, "cache", name);
      await mkdir(path, { recursive: true });
      return path;
    },
    async publishFile(from: string, to: string) {
      await cache.publishFile(from, to);
      published.push(to);
    },
  },
};
const fresh = await module.selectMathScalar(isolated);
const prepare = (selection?: typeof fresh) =>
  prepareNativeRuntime(
    selection?.host ?? isolated,
    nativeToolchain,
    target,
    selection?.runtime,
    nativeBuildConfiguration,
  );
const prepared = await prepare(fresh);
const control = await prepare();
assert.notEqual(prepared.archiveKey, control.archiveKey);
const emitted = await runNativeCli(
  {
    args: ["build", "--emit-c", join(directory, "math-namespace.js")],
    version: "0.2.0",
  },
  original,
);
const link = (reuse: "enabled" | "disabled") =>
  runNativeUnits(
    {
      sources: [{ source: emitted.stdout, sourceName: "program.c" }],
      prebuiltObjectPaths: [],
    },
    "program.c",
    fresh.host,
    nativeToolchain,
    reuse,
    reuse === "enabled" ? prepared : undefined,
    nativeBuildConfiguration,
    undefined,
    fresh.runtime,
  );
const cold = await link("enabled");
assert.equal(cold.exitStatus, 0, cold.stderr);
assert.equal(published.length, 1);
assert.ok(published[0]!.includes(prepared.archiveKey));
consumed = false;
assert.deepEqual(await link("enabled"), cold);
assert.equal(published.length, 1);
assert.ok(consumed, "A warm link has to use the published archive.");
consumed = false;
assert.deepEqual(await link("disabled"), cold);
assert.equal(published.length, 1);
assert.ok(!consumed);
for (const name of ["unary.ts", "product.ts", "word.ffi.d.ts"]) {
  const path = join(entries, "math", name);
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  const text = await readFile(path, "utf8");
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  await appendFile(path, "\n");
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  await assert.rejects(link("enabled"), PreparedNativeRuntimeMismatchError);
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  await writeFile(path, text);
}
assert.deepEqual(await link("enabled"), cold);
console.log("build", nativeBuildConfiguration, "passed");

if (!hostCcLane && nativeBuildConfiguration === "optimized") {
  const output = join(directory, "musl");
  const built = await runNativeCli(
    {
      args: [
        "build",
        join(directory, "primitive.js"),
        "--target",
        "linux-aarch64-musl",
        "--build-config",
        "optimized",
        "-o",
        output,
      ],
      version: "0.2.0",
    },
    selected.host,
    undefined,
    undefined,
    { runtime: selected.runtime },
  );
  assert.equal(built.exitStatus, 0, built.stderr);
  const image = await readFile(output);
  assert.equal(image.readUInt16LE(18), 183);
  const symbols = elfSymbols(image);
  assert.ok(symbols.has("oseo_scalar_product") && !symbols.has("math_imul"));
  const offset = Number(image.readBigUInt64LE(32));
  for (let i = 0; i < image.readUInt16LE(56); i++) {
    const type = image.readUInt32LE(offset + i * image.readUInt16LE(54));
    // A static executable has no dynamic segment and no interpreter.
    assert.ok(type !== 2 && type !== 3);
  }
  console.log("musl passed");
}
await rm(copy, { recursive: true });
