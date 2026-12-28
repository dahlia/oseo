/**
 * Record every byte F4-01 must not change, for comparison across revisions.
 *
 *     node docs/evidence/ffi-rollout/F4-01-snapshot.ts INPUTS OUTPUT
 *
 * INPUTS and OUTPUT are absolute directories. Generated C names its input's
 * URL, so use one INPUTS path for every revision. Run `mise run build` first:
 * the packages load each other from their built files. *F4-01.md* describes
 * the comparison.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { cBackend } from "../../../packages/backend-c/src/index.ts";
import {
  defaultComponents,
  prepareNativeRuntime,
} from "../../../packages/cli/src/index.ts";
import {
  compileSource,
  describeTarget,
  privateStringModuleId,
} from "../../../packages/compiler/src/index.ts";
import type {
  GeneratedRuntimeInput,
  RuntimeInput,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";

const { renderUriScan } =
  await import("../../../packages/cli/tools/generate-uri-scan.ts");

const [inputs, output] = process.argv.slice(2);
if (inputs == null || output == null) {
  throw new Error("Usage: F4-01-snapshot.ts INPUTS OUTPUT");
}
await mkdir(inputs, { recursive: true });
await mkdir(output, { recursive: true });

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");
const neutral = "i += 0;\n".repeat(400);

/** Entries that select each include, activation, and outlining form. */
const entries = {
  read: `import { codeUnitAt as read } from "oseo:private/string";
export function entry(text, index) { return read(text, index); }
`,
  read_outlined: `import { codeUnitAt } from "oseo:private/string";
export function entry(text, i) {
  const unit = codeUnitAt(text, i);
  ${neutral}
  return unit + i;
}
`,
  builder: `import { appendUnit, finishString } from "oseo:private/string";
export function entry(unit) {
  appendUnit(unit);
  if (unit === 66) return;
  if (unit === 67) {
    try { return unit; } finally { unit = 0; }
  }
  return finishString();
}
`,
  builder_outlined: `import { appendUnit, finishString, codeUnitAt }
  from "oseo:private/string";
export function entry(input, i, callback) {
  if (i === 9) return callback(input);
  if (i === 8) throw input;
  for (var j = 0; j < input.length; j += 1) {
    ${neutral}
    try { appendUnit(codeUnitAt(input, j)); } catch { throw input; }
  }
  return finishString();
}
`,
  plain: `export function entry(left, right) { return left + right; }
`,
} as const;

const entryInputs: GeneratedRuntimeInput[] = await Promise.all(
  Object.entries(entries).flatMap(([name, source]) =>
    (["enabled", "disabled"] as const).map(async (specialization) => {
      const url = pathToFileURL(join(inputs, `${name}_${specialization}.ts`));
      await writeFile(url, source);
      return {
        kind: "private-ffi-entry" as const,
        name: `${name}_${specialization}.c`,
        exportName: "entry",
        symbol: `oseo_private_entry_${name}_${specialization}`,
        specialization,
        url,
      };
    }),
  ),
);

/** The composed adapters of tests/private-runtime-native.test.ts. */
const fixtures = "tests/fixtures/internal-ffi/";
const ffiEntry = pathToFileURL(join(inputs, "ffi.ts"));
const declarations = await Promise.all(
  ["bytes", "probe"].map(async (name) => {
    const url = pathToFileURL(join(inputs, `${name}.ffi.d.ts`));
    await writeFile(url, await read(`${fixtures}${name}.ffi.d.ts`));
    return url;
  }),
);
const exported = async (url: URL) =>
  [...(await readFile(url, "utf8")).matchAll(/export function (\w+)\(/gu)].map(
    (match) => match[1]!,
  );
const [bytesExports, probeExports] = await Promise.all(
  declarations.map(exported),
);
await writeFile(
  ffiEntry,
  `import { ${bytesExports![0]} as first } from "./bytes.ffi.js";
import { ${probeExports![0]} as second } from "./probe.ffi.js";
import { codeUnitAt } from "oseo:private/string";
export function entry(a, b, c) {
  codeUnitAt(a, b);
  first(a, b, c);
  return second(a, b, c);
}
`,
);

const base = defaultComponents.runtime.getRuntimeInput();
/** Both fixture adapters, admitting the given entries. */
const ffiRuntime = (
  trustedEntries: readonly string[],
): RuntimeInput & {
  readonly generatedInputs: readonly GeneratedRuntimeInput[];
} => ({
  ...base,
  assets: [
    ...base.assets,
    {
      kind: "header",
      name: "probe.h",
      url: new URL(`${fixtures}probe.h`, root),
    },
    {
      kind: "source",
      name: "probe.c",
      url: new URL(`${fixtures}probe.c`, root),
    },
  ],
  generatedInputs: [
    {
      kind: "ffi-adapter",
      url: declarations[0]!,
      moduleIndex: 0,
      name: "internal_ffi_0.c",
      header: "string.h",
      logicalHeader: "string.h",
      trustedEntries,
    },
    {
      kind: "ffi-adapter",
      url: declarations[1]!,
      moduleIndex: 1,
      name: "internal_ffi_1.c",
      header: "probe.h",
      logicalHeader: "probe.h",
      provider: "probe.c",
      trustedEntries,
    },
  ],
});
const composed = ffiRuntime([ffiEntry.href]);

const privateEntry = pathToFileURL(join(inputs, "test-entry.ts"));
await writeFile(
  privateEntry,
  await read("tests/fixtures/private-runtime/test-entry.ts"),
);
const runtimes = {
  default: base,
  script: {
    ...base,
    generatedInputs: [
      {
        kind: "private-entry",
        name: "runtime_private_test_entry.c",
        exportName: "oseoPrivateTestEntry",
        symbol: "oseo_private_entry_test",
        url: privateEntry,
      },
    ],
  },
  adapters: ffiRuntime([]),
  composed: {
    ...composed,
    generatedInputs: [
      {
        kind: "private-ffi-entry",
        name: "ffi.c",
        exportName: "entry",
        symbol: "oseo_private_entry_ffi",
        url: ffiEntry,
      },
      ...composed.generatedInputs,
    ],
    privateIntrinsicModule: {
      canonicalId: privateStringModuleId,
      trustedImporters: [ffiEntry.href],
    },
  },
  string: {
    ...base,
    generatedInputs: entryInputs,
    privateIntrinsicModule: {
      canonicalId: privateStringModuleId,
      trustedImporters: entryInputs.map(({ url }) => url.href),
    },
  },
} satisfies Record<string, RuntimeInput>;

/** User C passes through the emitter and outliner that F4-01 edits. */
const programs = {
  small: "console.log(6 * 7);\n",
  outlined: `function f(i) { ${neutral} return i; }\nconsole.log(f(1));\n`,
  generator: `function* g(i) { ${neutral} yield i; ${neutral} }
for (const value of g(1)) console.log(value);
`,
} as const;

const summary: Record<string, string> = {};
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
async function record(name: string, text: string): Promise<void> {
  summary[name] = digest(text);
  await writeFile(join(output!, name), text);
}

await record(
  "uri-scan.h",
  await renderUriScan(
    await read("packages/runtime-c/runtime-src/uri-encode.ts.txt"),
  ),
);
for (const [name, source] of Object.entries(programs)) {
  const compiled = compileSource(defaultComponents.frontend, {
    source,
    sourceId: `${name}.js`,
  });
  if (compiled.mir == null) throw new Error(`${name} did not compile.`);
  // eslint-disable-next-line no-await-in-loop -- Records keep their order.
  await record(`program-${name}.c`, cBackend.emit(compiled.mir).source);
}
const host = process.versions.deno ? createDenoHost() : createNodeHost();
for (const [name, runtime] of Object.entries(runtimes)) {
  for (const target of [
    "linux-x86_64-gnu",
    "linux-aarch64-musl",
    "macos-aarch64",
  ] as const) {
    for (const configuration of ["checked", "optimized"] as const) {
      // eslint-disable-next-line no-await-in-loop -- Records keep their order.
      const prepared = await prepareNativeRuntime(
        host,
        defaultComponents.toolchain,
        describeTarget(target),
        { getRuntimeInput: () => runtime },
        configuration,
      );
      summary[`key ${name} ${target} ${configuration}`] = prepared.archiveKey;
      summary[`assets ${name} ${target} ${configuration}`] =
        prepared.assetDigest;
      for (const asset of prepared.assets) {
        if (asset.generated == null) continue;
        // eslint-disable-next-line no-await-in-loop -- As above.
        await record(`${name}-${asset.name}`, asset.contents);
      }
    }
  }
}
await writeFile(
  join(output, "summary.json"),
  `${JSON.stringify(summary, null, 2)}\n`,
);
console.log(`${Object.keys(summary).length} records`);
