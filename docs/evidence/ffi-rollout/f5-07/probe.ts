// The resource probe of F5-07-PROTOCOL.md. Run it from the repository root
// after `mise run build`, with a new directory for its executables:
//
//   mise exec -- node docs/evidence/ffi-rollout/f5-07/probe.ts "$out" ordinary
//
// The second word is `ordinary` or `forced`, for collection at every
// safepoint. A forced run single-steps through each collection and takes
// many minutes.
//
// Linux x86-64 only. OSEO_NATIVE_BUILD_CONFIG and OSEO_NATIVE_TOOLCHAIN
// select the build. It takes no timings.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  defaultComponents,
  runNativeUnits,
} from "../../../../packages/cli/src/index.ts";
import { ffiHookName } from "../../../../packages/backend-c/src/index.ts";
import type {
  FfiHookContract,
  RuntimeInputProvider,
} from "../../../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../../../packages/host/src/index.ts";
import { runNativeCli } from "../../../../tests/native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../../tests/native-toolchain.ts";
import { compileScalar } from "../../../../tests/scalar-entry/compile.ts";

const [, , directory, mode] = process.argv;
assert.ok(
  directory && (mode === "ordinary" || mode === "forced"),
  "usage: probe.ts DIRECTORY ordinary|forced",
);
const forced = mode === "forced";
assert.equal(process.platform + process.arch, "linuxx64");
const host = createNodeHost();
const original = defaultComponents.runtime.getRuntimeInput();
const here = (name: string) => readFile(new URL(name, import.meta.url), "utf8");
const url = (name: string) => pathToFileURL(join(directory, name));

// `inline` is not in the protocol. It shows what the scalar function costs
// when the compiler may merge it into its caller.
const selections = ["c", "hook", "scalar", "inline"] as const;
type Selection = (typeof selections)[number];
const contracts = {
  convert: { values: 1, result: { kind: "number" } },
  digits: {
    values: 1,
    lease: { access: "out", width: 8 },
    result: { kind: "status", failures: 1 },
  },
} as const satisfies Readonly<Record<string, FfiHookContract>>;
const hooks = ["convert", "digits"] as const;

const scalar = await compileScalar(
  {
    source: `export function scalar(x: number): number {
  if (x !== x) return x;
  return x * 2 + 1;
}
`,
    sourceId: "file:///probe/scalar.ts",
  },
  { parameters: ["number"], result: "number" },
);
const noinline = "__attribute__((noinline))";
assert.equal(scalar.split(noinline).length, 2);
const prefix = {
  c: "#define SELECT_C 1\n",
  hook: "#define SELECT_HOOK 1\n",
  scalar: `#define SELECT_SCALAR 1\n${scalar}\n`,
  inline: `#define SELECT_SCALAR 1\n${scalar.replace(noinline, "")}\n`,
} satisfies Readonly<Record<Selection, string>>;
const fixtures = new URL(
  "../../../../tests/fixtures/ffi-hook/",
  import.meta.url,
);
await Promise.all(
  hooks.map((name) =>
    copyFile(new URL(`${name}.ts.txt`, fixtures), url(`${name}.ts`)),
  ),
);

async function runtimeFor(selection: Selection): Promise<RuntimeInputProvider> {
  const site = `site-${selection}.c`;
  await writeFile(url(site), prefix[selection] + (await here("site.c")));
  const base = {
    ...original,
    assets: [
      ...original.assets,
      { kind: "source" as const, name: "probe_site.c", url: url(site) },
    ],
  };
  if (selection !== "hook") return { getRuntimeInput: () => base };
  return {
    getRuntimeInput: () => ({
      ...base,
      privateIntrinsicModule: {
        canonicalId: "oseo:private/lease",
        trustedImporters: [url("digits.ts").href],
      },
      ffiCapabilities: [
        {
          id: "scratch",
          capability: { kind: "lease", width: 8 },
          trustedEntries: [url("digits.ts").href],
        },
        ...hooks.map((name) => ({
          id: name,
          capability: {
            kind: "hook" as const,
            site: { source: "probe_site.c", name },
            contract: contracts[name],
          },
          trustedEntries: [url(`${name}.ts`).href],
        })),
      ],
      generatedInputs: hooks.map((name) => ({
        kind: "private-ffi-entry" as const,
        name: `${name}.c`,
        url: url(`${name}.ts`),
        exportName: name,
        symbol: `oseo_private_entry_ffi_probe_${name}`,
      })),
    }),
  };
}

const script = join(directory, "user.js");
await writeFile(script, "globalThis.operand = { valueOf() { return 12; } };\n");
const emitted = await runNativeCli(
  { args: ["build", "--emit-c", script], version: "0.0.0" },
  host,
);
assert.equal(emitted.exitStatus, 0, emitted.stderr);
// Each private entry has a local function 0 as well, and the optimizer would
// merge this one into its dispatcher. Every selection gets the same text.
const callback = "static OseoResult oseo_function_0(";
assert.ok(emitted.stdout.includes(callback));
const program = emitted.stdout
  .replace(callback, `${noinline}\n${callback}`)
  .replaceAll(/\boseo_function_0\b/gu, "probe_callback");
const driver = (await here("driver.c")) + program;
const observer = await here("observe.c");

interface Observation {
  /** Row name, outcome, allocation attempts, and heap bytes. */
  readonly rows: readonly (readonly string[])[];
  readonly slots: readonly string[];
  /** Peak, then live stack at each mark, in row order. */
  readonly stack: readonly (readonly number[])[];
}

async function observe(
  selection: Selection,
  runtime: RuntimeInputProvider,
): Promise<Observation> {
  const executable = join(directory!, `${selection}-${mode}`);
  const variables: Record<string, string> = forced
    ? { OSEO_GC_EVERY_SAFEPOINT: "1" }
    : {};
  const plain = await runNativeUnits(
    {
      sources: [
        { source: driver, sourceName: "driver.c" },
        { source: observer, sourceName: "observe.c" },
      ],
      prebuiltObjectPaths: [],
    },
    "driver.c",
    {
      ...host,
      async run(request) {
        if (request.args[0] === "probe") {
          await copyFile(request.command, executable);
        }
        const result = await host.run(request);
        if (result.exitStatus !== 0) console.error(result.stderr);
        return result;
      },
    },
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
    { args: ["probe"], environment: { variables } },
    runtime,
  );
  assert.equal(plain.exitStatus, 0, plain.stderr);
  const symbols = new Map(
    execFileSync("nm", [executable], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.split(" "))
      .map(([address, , name]) => [name ?? "", address ?? ""]),
  );
  const at = (name: string) => symbols.get(name) ?? "0";
  assert.notEqual(at("probe_callback"), "0");
  const marks = [
    "probe_callback",
    ...hooks.map((name) => ffiHookName(original.abiVersion, name)),
    ...hooks.map((name) => `oseo_private_entry_ffi_probe_${name}`),
    "oseo_scalar",
  ];
  const observed = await host.run({
    command: executable,
    args: [],
    cwd: directory!,
    environment: {
      variables: {
        ...variables,
        PROBE_SITES: `${at("probe_convert")},${at("probe_digits")}`,
        PROBE_MARKS: marks.map(at).join(),
      },
    },
  });
  assert.equal(observed.exitStatus, 0, observed.stderr);
  const lines = plain.stdout.trimEnd().split("\n");
  assert.deepEqual(
    observed.stdout.trimEnd().split("\n").map(withoutHeap),
    lines.slice(0, 48).map(withoutHeap),
  );
  const stack = observed.stderr
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\t").map(Number));
  assert.equal(stack.length, 48);
  return {
    rows: lines.slice(0, 48).map((line) => line.split("\t")),
    slots: lines.slice(48),
    stack,
  };
}

/** Lazy C library state can move the heap figure between two processes. */
const withoutHeap = (line: string) => line.slice(0, line.lastIndexOf("\t"));

const observations = new Map<Selection, Observation>();
for (const selection of selections) {
  // oxlint-disable-next-line no-await-in-loop -- One build at a time.
  const runtime = await runtimeFor(selection);
  // oxlint-disable-next-line no-await-in-loop -- One build at a time.
  observations.set(selection, await observe(selection, runtime));
}

const range = (values: readonly number[]) => {
  if (values.length === 0) return "none";
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high ? String(low) : `${low}..${high}`;
};
/** The spread of one figure over the rows that both selections complete. */
function figure(
  name: string,
  rows: readonly number[],
  candidate: (row: number) => number,
  control?: (row: number) => number,
): string {
  const suffix = control == null ? "" : ` (C ${range(rows.map(control))})`;
  return `${name} ${range(rows.map(candidate))}${suffix}`;
}

const control = observations.get("c")!;
for (const [selection, candidate] of observations) {
  console.log(`${selection}: ${candidate.slots.join(", ")}`);
  for (const [index, site] of hooks.entries()) {
    if (site === "digits" && selection !== "c" && selection !== "hook") {
      continue;
    }
    for (const operand of ["number", "object"]) {
      const rows = control.rows.flatMap(([name], row) =>
        name!.startsWith(`${site} ${operand} `) ? [row] : [],
      );
      const same = (row: number) =>
        control.rows[row]![0] === candidate.rows[row]![0];
      // A refused call uses little stack, which would hide a regression.
      const completed = rows.filter(
        (row) => same(row) && !control.rows[row]![0]!.includes("OSEO"),
      );
      const stack = (from: Observation, column: number) => (row: number) =>
        from.stack[row]![column]!;
      const cost = (column: number) => (row: number) =>
        Number(candidate.rows[row]![column]);
      console.log(
        "  " +
          [
            `${site} ${operand}: rows ${completed.length}`,
            figure("attempts", completed, cost(1)),
            figure("heap", completed, cost(2)),
            figure("peak", completed, stack(candidate, 0), stack(control, 0)),
            figure(
              "callback",
              completed,
              stack(candidate, 1),
              stack(control, 1),
            ),
            ...(selection === "hook"
              ? [
                  figure(
                    "adapter",
                    completed,
                    (row) =>
                      stack(candidate, 4 + index)(row) -
                      stack(candidate, 2 + index)(row),
                  ),
                ]
              : [figure("scalar at", completed, stack(candidate, 6))]),
          ].join(", "),
      );
      // Ranges can overlap while one row is over, and a limit is per row.
      for (const [column, name] of ["peak", "callback"].entries()) {
        for (const row of completed) {
          const limit = stack(control, column)(row);
          const used = stack(candidate, column)(row);
          if (used > limit) {
            const [label] = control.rows[row]!;
            console.log(`    over: ${label} | ${name} ${used} > ${limit}`);
          }
        }
      }
      for (const row of rows.filter((each) => !same(each))) {
        console.log(
          `    differs: C ${control.rows[row]![0]} | ` +
            candidate.rows[row]![0],
        );
      }
    }
  }
}
