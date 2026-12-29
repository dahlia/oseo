// Judge the criteria that need no single-stepping. From the root:
//
//   node docs/evidence/scalar-math/gate.ts DIRECTORY
import assert from "node:assert/strict";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  PreparedNativeRuntimeMismatchError,
  runNativeUnits,
  defaultComponents,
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
import {
  controlDigest,
  controlSource,
  generatedHeader,
  selectMathControl,
  sha256,
} from "../../../tests/scalar-entry/math/control.ts";

const [, , directory] = process.argv;
assert.ok(directory);
await mkdir(directory, { recursive: true });
const original = createNodeHost();
const control = await selectMathControl(original);
assert.equal(sha256(await controlSource()), controlDigest);

/** The default runtime. The control differs from it in the unit alone. */
const base = defaultComponents.runtime.getRuntimeInput();
const shipped = base.assets.some(({ name }) => name === generatedHeader);
{
  const { abiVersion, assets } = control.runtime.getRuntimeInput();
  assert.equal(abiVersion, base.abiVersion);
  const changed = new Set([generatedHeader, "runtime_math.c"]);
  assert.deepEqual(
    assets.filter(({ name }) => !changed.has(name)),
    base.assets.filter(({ name }) => !changed.has(name)),
  );
  assert.equal(base.assets.length - assets.length, shipped ? 1 : 0);
}
for (const { name, url } of base.assets) {
  if (name !== generatedHeader && name !== "runtime_math.c") continue;
  // eslint-disable-next-line no-await-in-loop -- Print in asset order.
  const text = await readFile(url, "utf8");
  console.log(name, Buffer.byteLength(text), sha256(text));
}

const input = (path: string) =>
  readFile(new URL(path, import.meta.url), "utf8");
const programs = {
  failures: `globalThis.operand = { valueOf() { return -1; } };\n`,
  primitive: await input("adoption/primitive.js"),
  coercion: await input("adoption/coercion.js"),
  error: await input("adoption/error.js"),
  mixed: await input("adoption/mixed.js"),
  ...Object.fromEntries(
    fixtures.mathNamespaceFixtures.map(({ name, source }) => [name, source]),
  ),
};
const driver = await input("failures.c");

async function run(
  name: string,
  source: string,
  selection: typeof control | undefined,
  forced: boolean,
) {
  const host = selection?.host ?? original;
  const saved = join(directory!, `${selection ? "c" : "ts"}-${name}`);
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
  const loop = text.includes("console.log(") && /_00[01]/u.test(text);
  const modes = loop ? [false] : [false, true];
  for (const forced of modes) {
    // eslint-disable-next-line no-await-in-loop -- Bound native work.
    const c = await run(name, source, control, forced);
    // eslint-disable-next-line no-await-in-loop -- Bound native work.
    const ts = await run(name, source, undefined, forced);
    assert.equal(ts.text, c.text, name);
    assert.ok(ts.bytes * 100 <= c.bytes * 101, `${name} size`);
    const lines = c.text.trimEnd().split("\n");
    if (loop) assert.equal(c.text, "true\n");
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

// Serve the native assets from a copy, so that an edit spares the checkout.
const copy = await mkdtemp(join(directory, "copy-"));
await cp(
  new URL("../../../packages/runtime-c/native/", import.meta.url),
  join(copy, "native"),
  { recursive: true },
);
const provider: compiler.RuntimeInputProvider = {
  getRuntimeInput: () => ({
    ...base,
    assets: base.assets.map(({ kind, name }) => ({
      kind,
      name,
      url: pathToFileURL(join(copy, "native", name)),
    })),
  }),
};
const target = compiler.targetForExecutionHost(original.executionHost!)!;
const cache = original.cache!;
const published: string[] = [];
let consumed = false;
// Another directory makes the next build cold.
let cacheName = "cache";
// One host for both runtimes. It also serves the control's source.
const isolated: typeof original = {
  ...control.host,
  run(request) {
    // Only a link names the published archive among its inputs.
    consumed ||= request.args.some((arg) => arg === published.at(-1));
    return original.run(request);
  },
  cache: {
    acquireFileLock: cache.acquireFileLock,
    hasFile: cache.hasFile,
    async getDirectory(name: string) {
      const path = join(copy, cacheName, name);
      await mkdir(path, { recursive: true });
      return path;
    },
    async publishFile(from: string, to: string) {
      await cache.publishFile(from, to);
      published.push(to);
    },
  },
};
const prepare = (selection?: typeof control) =>
  prepareNativeRuntime(
    isolated,
    nativeToolchain,
    target,
    selection?.runtime ?? provider,
    nativeBuildConfiguration,
  );
const prepared = await prepare();
const other = await prepare(control);
assert.equal(prepared.archiveKey !== other.archiveKey, shipped);
const emitted = await runNativeCli(
  {
    args: ["build", "--emit-c", join(directory, "math-namespace.js")],
    version: "0.2.0",
  },
  original,
);
const link = (
  reuse: "enabled" | "disabled",
  preparation: typeof prepared | undefined,
) =>
  runNativeUnits(
    {
      sources: [{ source: emitted.stdout, sourceName: "program.c" }],
      prebuiltObjectPaths: [],
    },
    "program.c",
    isolated,
    nativeToolchain,
    reuse,
    preparation,
    nativeBuildConfiguration,
    undefined,
    provider,
  );
const cold = await link("enabled", prepared);
assert.equal(cold.exitStatus, 0, cold.stderr);
assert.equal(published.length, 1);
assert.ok(published[0]!.includes(prepared.archiveKey));
consumed = false;
assert.deepEqual(await link("enabled", prepared), cold);
assert.equal(published.length, 1);
assert.ok(consumed, "A warm link has to use the published archive.");
consumed = false;
assert.deepEqual(await link("disabled", undefined), cold);
assert.equal(published.length, 1);
assert.ok(!consumed);
// An unprepared build of the packaged runtime takes the same archive.
consumed = false;
assert.deepEqual(await link("enabled", undefined), cold);
assert.equal(published.length, 1);
assert.ok(consumed);
// It also publishes and then consumes one of its own, under the same key.
cacheName = "unprepared";
assert.deepEqual(await link("enabled", undefined), cold);
assert.equal(published.length, 2);
assert.ok(published[1]!.includes(prepared.archiveKey));
consumed = false;
assert.deepEqual(await link("enabled", undefined), cold);
assert.equal(published.length, 2);
assert.ok(consumed);
// A preparation of the other implementation never links.
if (shipped) {
  await assert.rejects(
    link("enabled", other),
    PreparedNativeRuntimeMismatchError,
  );
}
for (const name of ["runtime_math.c", generatedHeader]) {
  if (name === generatedHeader && !shipped) continue;
  // An edit changes the next key. The old preparation keeps its snapshot, and
  // it has to compile it, because the cache is empty.
  const path = join(copy, "native", name);
  const count = published.length;
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  const text = await readFile(path, "utf8");
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  await writeFile(path, text + "\n#error stale\n");
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
  cacheName = `edited-${name}`;
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  assert.deepEqual(await link("enabled", prepared), cold);
  assert.equal(published.length, count + 1);
  assert.ok(published.at(-1)!.includes(prepared.archiveKey));
  // The edit is a compile error for a build without that preparation.
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  assert.notEqual((await link("enabled", undefined)).exitStatus, 0);
  // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
  await writeFile(path, text);
}
assert.equal((await prepare()).archiveKey, prepared.archiveKey);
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
    original,
  );
  assert.equal(built.exitStatus, 0, built.stderr);
  const image = await readFile(output);
  assert.equal(image.readUInt16LE(18), 183);
  const symbols = elfSymbols(image);
  assert.equal(symbols.has("oseo_scalar_product"), shipped);
  assert.equal(symbols.has("math_imul"), !shipped);
  const offset = Number(image.readBigUInt64LE(32));
  for (let i = 0; i < image.readUInt16LE(56); i++) {
    const type = image.readUInt32LE(offset + i * image.readUInt16LE(54));
    // A static executable has no dynamic segment and no interpreter.
    assert.ok(type !== 2 && type !== 3);
  }
  console.log("musl passed");
}
await rm(copy, { recursive: true });
