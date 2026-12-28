// Structural probe for the Type 2 migration triage. Run from the repository
// root after `mise run build`:
//
//   mise exec -- node docs/evidence/runtime-type2/probe.ts
//
// It takes no timings. The first part runs public.js on the C runtime, once
// normally and once with 65,536 frame slots active for the whole program. The
// second links one private entry per Type 2 function into the runtime archive
// and compares each with the C function cut from the current sources. Set
// OSEO_NATIVE_BUILD_CONFIG=optimized for the optimized build.

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cBackend } from "../../../packages/backend-c/src/index.ts";
import {
  defaultComponents,
  runNativeUnits,
} from "../../../packages/cli/src/index.ts";
import {
  compileSource,
  targetForExecutionHost,
  type RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import {
  createNodeHost,
  normalizeExecutionHost,
} from "../../../packages/host/src/index.ts";
import { babelFrontend } from "../../../packages/parser-babel/src/index.ts";
import { withNativeFixture } from "../../../packages/testkit/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../tests/native-toolchain.ts";
import { bodies, type ProbeBody } from "./bodies.ts";

interface InventoryFunction {
  readonly path: string;
  readonly symbol: string;
  readonly start: number;
  readonly end: number;
  readonly sourceBlob: string;
}

const root = new URL("../../../", import.meta.url);
const host = createNodeHost();
const target = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
if (target == null) throw new Error("The probe needs a native host.");

const inventory: {
  readonly functions: readonly InventoryFunction[];
} = JSON.parse(
  await readFile(new URL("inventory.json", import.meta.url), "utf8"),
);

/** Force every operation of the emitted top level to the slot ceiling. */
const ceilingPrefix = `
#include "oseo_runtime.h"
static size_t probe_saved;
static int probe_level;
__attribute__((unused))
static OseoResult probe_enter(OseoContext *context, size_t slots) {
    OseoResult result = oseo_frame_enter(context, slots);
    if (result.status == OSEO_STATUS_NORMAL && probe_level++ == 0) {
        probe_saved = context->active_frame_slots;
        if (getenv("OSEO_TYPE2_CEILING") != NULL)
            context->active_frame_slots = OSEO_MAX_ACTIVE_FRAME_SLOTS;
    }
    return result;
}
__attribute__((unused))
static void probe_leave(OseoContext *context, size_t slots) {
    if (--probe_level == 0) context->active_frame_slots = probe_saved;
    oseo_frame_leave(context, slots);
}
#define oseo_frame_enter probe_enter
#define oseo_frame_leave probe_leave
`;

async function publicCalls(): Promise<void> {
  const url = new URL("public.js", import.meta.url);
  const source = await readFile(url, "utf8");
  const compiled = compileSource(babelFrontend, {
    source,
    sourceId: "public.js",
  });
  if (compiled.mir == null) throw new Error("public.js did not compile.");
  await withNativeFixture(
    {
      backend: {
        emit(input: NonNullable<typeof compiled.mir>) {
          const emitted = cBackend.emit(input);
          return {
            ...emitted,
            source: `#include <stdlib.h>\n${ceilingPrefix}\n${emitted.source}`,
          };
        },
      },
      input: compiled.mir,
      host,
      toolchain: nativeToolchain,
      runtime: defaultComponents.runtime,
      operation: "compile",
      target: target!,
    },
    async ({ executablePath }) => {
      const run = async (variables: Readonly<Record<string, string>>) =>
        await host.run({
          command: executablePath,
          args: [],
          cwd: process.cwd(),
          environment: { variables },
        });
      const ordinary = await run({});
      const ceiling = await run({ OSEO_TYPE2_CEILING: "1" });
      const forced = await run({
        OSEO_TYPE2_CEILING: "1",
        OSEO_GC_EVERY_SAFEPOINT: "1",
      });
      // The pinned Node.js release has no Uint8Array.fromBase64.
      const deno = execFileSync("deno", ["run", fileURLToPath(url)], {
        encoding: "utf8",
      });
      const expected = deno.trimEnd().split("\n");
      const atCeiling = ceiling.stdout.trimEnd().split("\n");
      const units = new Set<string>();
      for (const [index, line] of expected.entries()) {
        const unit = line.split(" ")[0]!;
        if (unit === "compiled-call") continue;
        if (atCeiling[index] !== line) {
          console.log(`C at 65536 differs: ${line} | ${atCeiling[index]}`);
          process.exitCode = 1;
        }
        units.add(unit);
      }
      console.log(`public C: matches Deno ${ordinary.stdout === deno}`);
      console.log(`public C at 65536, units: ${[...units].join(" ")}`);
      console.log(`forced collection: ${forced.stdout === ceiling.stdout}`);
      console.log(`compiled call at 65536: exit ${ceiling.exitStatus}`);
      console.log(ceiling.stderr.trim());
    },
  );
}

/** A floor row: a private entry whose body does nothing. */
const floors: readonly ProbeBody[] = ["script", "module"].map((form) => ({
  symbol: `floor_${form}`,
  unit: "floor",
  parameters: "",
  body: "return;",
  control: "normal(oseo_undefined())",
  pools: [],
}));

async function driver(rows: readonly ProbeBody[]): Promise<string> {
  const names = new Set(rows.map((row) => row.symbol));
  const probed = inventory.functions.filter((entry) => names.has(entry.symbol));
  // An exported function is linked from the archive, so it is not cut, but
  // its source must still be the one the inventory describes.
  const wanted = probed.filter(
    (entry) => !entry.symbol.startsWith("oseo_internal_"),
  );
  const paths = [...new Set(wanted.map((entry) => entry.path))];
  for (const entry of probed) {
    const blob = execFileSync("git", ["hash-object", entry.path], {
      cwd: fileURLToPath(root),
      encoding: "utf8",
    }).trim();
    if (blob !== entry.sourceBlob) {
      throw new Error(`${entry.path} changed since the inventory.`);
    }
  }
  const pieces = await Promise.all(
    paths.map(async (path) => {
      const lines = (await readFile(new URL(path, root), "utf8")).split("\n");
      const cut = wanted
        .filter((entry) => entry.path === path)
        .toSorted((left, right) => left.start - right.start)
        .map((entry) => lines.slice(entry.start - 1, entry.end).join("\n"));
      const text = cut.join("\n");
      const defines = lines.filter((line) => {
        const name = /^#define ([A-Z]\w+) \S+$/u.exec(line)?.[1];
        const table = /^static const char (\w+)\[\] = .*;$/u.exec(line)?.[1];
        const used = name ?? table;
        return used != null && text.includes(used);
      });
      // The two helpers the cut functions call that are not Type 2.
      const helpers = ["uri_member", "builtin_argument"].flatMap((name) => {
        if (!text.includes(`${name}(`)) return [];
        const from = lines.findIndex((line) =>
          new RegExp(`^static \\w+ ${name}\\(`, "u").test(line),
        );
        return lines.slice(from, lines.indexOf("}", from) + 1);
      });
      return [...defines, ...helpers, text].join("\n");
    }),
  );
  const pools = [
    ...new Set([...rows.flatMap((row) => row.pools), "DIVISOR", "NONE"]),
  ].map((pool) => `POOL_${pool}`);
  return `
#include "runtime_internal.h"
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
${pieces.join("\n")}
#define REAL(i) number_value(a[i])
#define UNIT(i) ((uint16_t)number_value(a[i]))
#define NUMBER(value) normal(oseo_number((double)(value)))
#define BOOL(value) normal(oseo_boolean(value))
static OseoResult typed_array_integer(OseoContext *context, OseoValue value) {
    double integer = 0.0;
    OseoResult result =
        typed_array_integer_or_infinity(context, value, &integer);
    return result.status == OSEO_STATUS_NORMAL ? NUMBER(integer) : result;
}
static OseoResult atomics_integer(OseoContext *context, OseoValue value) {
    double integer = 0.0;
    OseoResult result = atomics_integer_or_infinity(context, value, &integer);
    return result.status == OSEO_STATUS_NORMAL ? NUMBER(integer) : result;
}
static OseoResult buffer_size(OseoValue value) {
    size_t size = 0u;
    return array_buffer_size(number_value(value), &size)
        ? NUMBER(size) : NUMBER(-1.0);
}
static OseoResult view_size(OseoValue value) {
    size_t size = 0u;
    return typed_array_size(number_value(value), &size)
        ? NUMBER(size) : NUMBER(-1.0);
}
typedef OseoResult (*Entry)(
    OseoContext *, OseoValue, size_t, const OseoValue *);
typedef enum { ${pools.join(", ")} } Pool;
typedef struct {
    const char *unit;
    const char *name;
    Entry control;
    Entry entry;
    size_t argc;
    Pool pools[4];
} Row;
${rows
  .map(
    (row) => `
OseoResult oseo_private_entry_probe_${row.symbol}(
    OseoContext *, OseoValue, size_t, const OseoValue *);
static OseoResult control_${row.symbol}(OseoContext *context,
    OseoValue receiver, size_t argc, const OseoValue *a) {
    (void)context; (void)receiver; (void)argc; (void)a;
    return ${row.control};
}`,
  )
  .join("\n")}
static const Row rows[] = {
${rows
  .map((row) => {
    const operands = Array.from(
      { length: 4 },
      (_, index) => `POOL_${row.pools[index] ?? "NONE"}`,
    );
    return (
      `    {"${row.unit}", "${row.symbol}", control_${row.symbol}, ` +
      `oseo_private_entry_probe_${row.symbol}, ${row.pools.length}u, ` +
      `{${operands.join(", ")}}},`
    );
  })
  .join("\n")}
};
${await readFile(new URL("probe.c", import.meta.url), "utf8")}`;
}

async function privateEntries(): Promise<void> {
  const rows = [...floors, ...bodies];
  const directory = await mkdtemp(join(tmpdir(), "oseo-type2-"));
  try {
    const generatedInputs = await Promise.all(
      rows.map(async (row) => {
        const module = row.symbol === "floor_module";
        const url = pathToFileURL(join(directory, `${row.symbol}.js`));
        const definition = `function probe(${row.parameters}) { ${row.body} }`;
        await writeFile(
          url,
          module ? `export ${definition}\n` : `"use strict";\n${definition}\n`,
        );
        return {
          kind: module
            ? ("private-ffi-entry" as const)
            : ("private-entry" as const),
          name: `probe_${row.symbol}.c`,
          exportName: "probe",
          symbol: `oseo_private_entry_probe_${row.symbol}`,
          url,
        };
      }),
    );
    const runtime: RuntimeInputProvider = {
      getRuntimeInput: () => ({
        ...defaultComponents.runtime.getRuntimeInput(),
        generatedInputs,
      }),
    };
    const result = await runNativeUnits(
      {
        prebuiltObjectPaths: [],
        sources: [{ source: await driver(rows), sourceName: "probe.c" }],
      },
      "probe.c",
      host,
      nativeToolchain,
      "enabled",
      undefined,
      nativeBuildConfiguration,
      undefined,
      runtime,
    );
    if (result.exitStatus !== 0) {
      throw new Error(`The probe driver failed: ${result.stderr}`);
    }
    process.stderr.write(result.stderr);
    process.stdout.write(result.stdout);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

console.log(`${target.name} ${nativeBuildConfiguration}`);
await publicCalls();
await privateEntries();
