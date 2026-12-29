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

import assert from "node:assert/strict";
import test from "node:test";

import type {
  CompilerHost,
  FfiRecordField,
  FfiRecordLayout,
  FfiScalarBits,
  FfiTableElement,
  FfiValueSlot,
  NativeBuildInput,
  NativeToolchain,
  PrivateFfiEntry,
  FfiCapability,
  FfiHookContract,
  GeneratedRuntimeInput,
  RegisteredFfiCapability,
  RuntimeArchiveKeyInput,
  RuntimeInputProvider,
} from "@oseo/compiler";
import {
  checkFfiCapabilities,
  describeTarget,
  ffiCapabilitiesFor,
  ffiCapabilityLimits,
  ffiCapabilityRecord,
} from "@oseo/compiler";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
} from "../src/index.ts";
import type { PreparedNativeRuntime } from "../src/index.ts";

// Fixture files live under a platform-native absolute path, so their file
// URLs convert to paths on POSIX and Windows alike. Nothing is written there.
const fixtureRoot = resolve("/oseo-ffi-capability-fixture");
const fileUrl = (name: string) => pathToFileURL(join(fixtureRoot, name));
const entryUrl = fileUrl("entry.ts");
const otherUrl = fileUrl("other.ts");
const tableUrl = fileUrl("capability_table.h");
const siteUrl = fileUrl("capability_site.c");
const entry: PrivateFfiEntry = {
  kind: "private-ffi-entry",
  name: "capability_entry.c",
  exportName: "entry",
  symbol: "oseo_private_entry_ffi_capabilities_probe",
  url: entryUrl,
};
const other: PrivateFfiEntry = {
  ...entry,
  name: "capability_other.c",
  symbol: "oseo_private_entry_ffi_capabilities_other",
  url: otherUrl,
};
const entrySource = "export function entry(value) { return value; }\n";
const trustedEntries = [entryUrl.href];

const caseRecord: FfiRecordLayout = {
  name: "CapabilityCase",
  size: 8,
  alignment: 4,
  fields: [
    { name: "code", bits: 32, signed: false, offset: 0 },
    { name: "delta", bits: 16, signed: true, offset: 4 },
    { name: "flags", bits: 8, signed: false, offset: 6 },
  ],
};
const instruction: FfiRecordLayout = {
  name: "CapabilityInstruction",
  size: 16,
  alignment: 8,
  fields: [
    { name: "opcode", bits: 8, signed: false, offset: 0 },
    { name: "operand", bits: 64, signed: true, offset: 8 },
  ],
};

/** One capability of each kind, all granted to the same entry. */
const registry = [
  { id: "scratch", capability: { kind: "lease", width: 16 }, trustedEntries },
  {
    id: "work",
    capability: { kind: "arena", records: [instruction] },
    trustedEntries,
  },
  {
    id: "case_table",
    capability: {
      kind: "table",
      table: {
        name: "capability_cases",
        element: { kind: "record", record: caseRecord },
      },
    },
    trustedEntries,
    nativeInputs: ["capability_table.h"],
  },
  {
    id: "convert",
    capability: {
      kind: "hook",
      site: { source: "capability_site.c", name: "convert" },
    },
    trustedEntries,
  },
  {
    id: "fields",
    capability: { kind: "record", slots: ["key", "callable", "value"] },
    trustedEntries,
  },
] as const satisfies readonly RegisteredFfiCapability[];
const [scratch, work, caseTable, convert, fields] = registry;

type Registry = readonly RegisteredFfiCapability[];

function runtimeWith(
  ffiCapabilities: Registry,
  generatedInputs: readonly GeneratedRuntimeInput[] = [entry, other],
): RuntimeInputProvider {
  const original = defaultComponents.runtime.getRuntimeInput();
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "capability_table.h", url: tableUrl },
        { kind: "source", name: "capability_site.c", url: siteUrl },
        { kind: "source", name: "capability_second.c", url: siteUrl },
      ],
      generatedInputs,
      ffiCapabilities,
    }),
  };
}

interface FixtureHooks {
  onBuild?: () => void;
}

/** A host and toolchain that record keys and requests without C tools. */
function fixture() {
  const keys: RuntimeArchiveKeyInput[] = [];
  const plans: NativeBuildInput[] = [];
  const runs: string[] = [];
  const sizes = new Map<string, number>();
  const hooks: FixtureHooks = {};
  const host: CompilerHost = {
    cache: {
      acquireFileLock: async () => ({ release: async () => {} }),
      getDirectory: async () => "/cache",
      hasFile: async () => false,
      publishFile: async () => {},
    },
    captureEnvironment: async () => ({ variables: { PATH: "/opt" } }),
    describeFile: async (path) => ({
      changedAtMilliseconds: 1,
      device: 1,
      inode: 1,
      modifiedAtMilliseconds: 1,
      realPath: "/opt/cc",
      size: sizes.get(path) ?? 1,
    }),
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    readTextFile: async (path) =>
      String(path).endsWith(".ts") ? entrySource : `/* ${String(path)} */`,
    remove: async () => {},
    run: async (request) => {
      const step = request.args[0] ?? "";
      runs.push(step);
      if (step === "build") hooks.onBuild?.();
      return step === "identity"
        ? { exitStatus: 0, stderr: "", stdout: "cc identity" }
        : { exitStatus: 0, stderr: "", stdout: "ran\n" };
    },
    writeTextFile: async () => {},
  };
  const toolchain: NativeToolchain = {
    environment: { inherit: ["PATH"] },
    runtimeArchiveReuse: {
      createIdentityRequest: (cwd, environment, compilerPath) => ({
        args: ["identity"],
        command: compilerPath ?? "cc",
        cwd,
        environment,
      }),
      pinToolchain: () => ({
        compilerPath: "/opt/cc",
        watchedPaths: ["/opt/cc"],
      }),
      createKey: async (input) => {
        keys.push(input);
        return String(keys.length);
      },
    },
    createBuildPlan(input) {
      plans.push(input);
      return {
        executablePath: "/work/program",
        requests: [
          { args: ["build"], command: "cc", cwd: "/work" },
          { args: ["link"], command: "cc", cwd: "/work" },
        ],
        target: input.target,
      };
    },
  };
  const prepare = (runtime: RuntimeInputProvider) =>
    prepareNativeRuntime(host, toolchain, target, runtime);
  const run = (
    runtime: RuntimeInputProvider,
    prepared?: PreparedNativeRuntime,
  ) =>
    runNativeUnits(
      units,
      "main.c",
      host,
      toolchain,
      "enabled",
      prepared,
      "checked",
      undefined,
      runtime,
    );
  return { hooks, keys, plans, prepare, run, runs, sizes };
}

const units = {
  prebuiltObjectPaths: [],
  sources: [{ source: "int main(void) { return 0; }", sourceName: "main.c" }],
} as const;
const target = describeTarget("linux-x86_64-gnu");

function unitOf(key: RuntimeArchiveKeyInput | undefined, name: string): string {
  return (
    key?.runtimeAssets.find((asset) => asset.name === name)?.contents ?? ""
  );
}

const mismatch = (subject: RegExp) => ({
  name: "PreparedNativeRuntimeMismatchError",
  message: subject,
});

test("a runtime registers one capability of each kind", async () => {
  const state = fixture();
  const runtime = runtimeWith(registry);
  const prepared = await state.prepare(runtime);
  const unit = unitOf(state.keys[0], entry.name);
  assert.deepEqual(
    [
      ...unit.matchAll(/; ffi capability (\w+) registration sha256 \w{64}/gu),
    ].map((match) => match[1]),
    ["scratch", "work", "case_table", "convert", "fields"],
  );
  // Only an entry that a capability trusts carries its record.
  assert.doesNotMatch(unitOf(state.keys[0], other.name), /ffi capability/u);
  assert.deepEqual(prepared.ffiCapabilities, registry);
  assert.ok(Object.isFrozen(prepared.ffiCapabilities?.[2]?.capability));
  assert.deepEqual(
    prepared.assets
      .filter((asset) => asset.capabilityInputDigest != null)
      .map((asset) => asset.name),
    ["capability_table.h", "capability_site.c"],
  );
  assert.equal((await state.run(runtime, prepared)).stdout, "ran\n");
  assert.deepEqual(
    ffiCapabilitiesFor(prepared.ffiCapabilities, entryUrl.href).map(
      ({ capability }) => capability.kind,
    ),
    ["lease", "arena", "table", "hook", "record"],
  );
  assert.deepEqual(ffiCapabilitiesFor(registry, otherUrl.href), []);
});

const moved = (record: FfiRecordLayout): FfiRecordLayout => ({
  ...record,
  fields: record.fields.map((field) =>
    field.name === "flags" ? { ...field, offset: 7 } : field,
  ),
});
const table = (element: FfiTableElement): RegisteredFfiCapability => ({
  ...caseTable,
  capability: {
    kind: "table",
    table: { name: "capability_cases", element },
  },
});
const hook = (source: string, name: string): RegisteredFfiCapability => ({
  ...convert,
  capability: { kind: "hook", site: { source, name } },
});
/** A contract that the fixture entry's one parameter satisfies. */
const contract = {
  values: 0,
  lease: { access: "inout", width: 16 },
  result: { kind: "status", failures: 2 },
} as const satisfies FfiHookContract;
const contracted = (value: FfiHookContract): RegisteredFfiCapability => ({
  ...convert,
  capability: { ...convert.capability, contract: value },
});
const withHook = (value: FfiHookContract): Registry => [
  scratch,
  work,
  caseTable,
  contracted(value),
  fields,
];
const changes: readonly (readonly [string, Registry])[] = [
  ["hook contract", withHook(contract)],
  [
    "table layout",
    [
      scratch,
      work,
      table({ kind: "record", record: moved(caseRecord) }),
      convert,
      fields,
    ],
  ],
  [
    "table element",
    [
      scratch,
      work,
      table({ kind: "scalar", scalar: { bits: 32, signed: false } }),
      convert,
      fields,
    ],
  ],
  [
    "hook site",
    [scratch, work, caseTable, hook("capability_site.c", "format"), fields],
  ],
  [
    "hook source",
    [scratch, work, caseTable, hook("capability_second.c", "convert"), fields],
  ],
  [
    "lease width",
    [
      { ...scratch, capability: { kind: "lease", width: 32 } },
      work,
      caseTable,
      convert,
      fields,
    ],
  ],
  [
    "arena record",
    [
      scratch,
      {
        ...work,
        capability: {
          kind: "arena",
          records: [{ ...instruction, name: "CapabilityStep" }],
        },
      },
      caseTable,
      convert,
      fields,
    ],
  ],
  [
    "value record",
    [
      scratch,
      work,
      caseTable,
      convert,
      {
        ...fields,
        capability: { kind: "record", slots: ["key", "value", "callable"] },
      },
    ],
  ],
  [
    "trusted entry",
    [
      { ...scratch, trustedEntries: [entryUrl.href, otherUrl.href] },
      work,
      caseTable,
      convert,
      fields,
    ],
  ],
  [
    "native input",
    [
      { ...scratch, nativeInputs: ["capability_table.h"] },
      work,
      caseTable,
      convert,
      fields,
    ],
  ],
  [
    "listed hook source",
    [
      scratch,
      work,
      caseTable,
      { ...convert, nativeInputs: ["capability_site.c"] },
      fields,
    ],
  ],
  [
    "identity",
    [{ ...scratch, id: "scratch2" }, work, caseTable, convert, fields],
  ],
  ["order", [work, scratch, caseTable, convert, fields]],
  ["removal", [scratch, work, caseTable, convert]],
  ["empty registry", []],
];

test("a changed registration refuses the earlier preparation", async () => {
  const state = fixture();
  const prepared = await state.prepare(runtimeWith(registry));
  for (const [subject, changed] of changes) {
    const runtime = runtimeWith(changed);
    // oxlint-disable-next-line no-await-in-loop -- Each case is independent.
    await assert.rejects(
      state.run(runtime, prepared),
      mismatch(/FFI capability registration/u),
      subject,
    );
    // oxlint-disable-next-line no-await-in-loop -- Keys are compared in order.
    await state.prepare(runtime);
    assert.notEqual(
      unitOf(state.keys.at(-1), entry.name),
      unitOf(state.keys[0], entry.name),
      subject,
    );
  }
  // No build plan was made, so no compile or link request ever existed.
  assert.deepEqual(state.plans, []);
  assert.ok(state.runs.every((step) => step === "identity"));
});

test("a hook contract extends only its own record", async () => {
  // The record of a bare site is what it was before contracts existed.
  assert.deepEqual(ffiCapabilityRecord(convert), [
    "convert",
    ["hook", "capability_site.c", "convert"],
    [entryUrl.href],
    [],
  ]);
  const contracts: readonly FfiHookContract[] = [
    contract,
    { ...contract, values: 1 },
    { ...contract, lease: { access: "out", width: 16 } },
    { ...contract, lease: { access: "inout", width: 8 } },
    { ...contract, result: { kind: "status", failures: 3 } },
    { values: 0, result: contract.result },
    { values: 1, result: { kind: "value" } },
    { values: 1, result: { kind: "number" } },
  ];
  const records = [convert, ...contracts.map(contracted)].map((hooked) =>
    JSON.stringify(ffiCapabilityRecord(hooked)),
  );
  assert.equal(new Set(records).size, records.length);

  const state = fixture();
  const prepared = await state.prepare(runtimeWith(withHook(contract)));
  assert.deepEqual(prepared.ffiCapabilities, withHook(contract));
  const unit = unitOf(state.keys[0], entry.name);
  // The adapter lives in the entry's own translation unit.
  assert.match(unit, /oseo_ffi_site_convert = oseo_ffi_\w+_hconvert;/u);
  assert.doesNotMatch(unitOf(state.keys[0], other.name), /oseo_ffi_site_/u);
  await assert.rejects(
    state.run(
      runtimeWith(
        withHook({ ...contract, result: { kind: "status", failures: 3 } }),
      ),
      prepared,
    ),
    mismatch(/FFI capability registration/u),
  );
  // An unknown property is neither copied nor keyed.
  const respelled = { flags: 1, ...contract };
  assert.equal(
    (await state.run(runtimeWith(withHook(respelled)), prepared)).stdout,
    "ran\n",
  );
});

test("only the fields of the record reach the key", async () => {
  const state = fixture();
  const respelled = [
    {
      trustedEntries: [...trustedEntries],
      // A property the record does not define is neither copied nor keyed.
      flags: "-lm",
      capability: { width: 16, kind: "lease" },
      id: "scratch",
    },
    work,
    caseTable,
    convert,
    fields,
  ] as const;
  const prepared = await state.prepare(runtimeWith(registry));
  const again = await state.prepare(runtimeWith(respelled));
  assert.deepEqual(state.keys[0], state.keys[1]);
  assert.deepEqual(again.ffiCapabilities, registry);
  const result = await state.run(runtimeWith(respelled), prepared);
  assert.equal(result.stdout, "ran\n");
});

test("a runtime without capabilities keeps its key and record", async () => {
  const state = fixture();
  const original = defaultComponents.runtime.getRuntimeInput();
  const plain: RuntimeInputProvider = {
    getRuntimeInput: () => ({ ...original, generatedInputs: [entry] }),
  };
  const empty: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...plain.getRuntimeInput(),
      ffiCapabilities: [],
    }),
  };
  const prepared = await state.prepare(plain);
  const explicit = await state.prepare(empty);
  await state.prepare(defaultComponents.runtime);
  await state.prepare({
    getRuntimeInput: () => ({ ...original, ffiCapabilities: [] }),
  });
  assert.deepEqual(state.keys[0], state.keys[1]);
  assert.deepEqual(state.keys[2], state.keys[3]);
  assert.doesNotMatch(unitOf(state.keys[0], entry.name), /ffi capability/u);
  for (const record of [prepared, explicit]) {
    assert.ok(!("ffiCapabilities" in record));
    assert.ok(
      record.assets.every((asset) => asset.capabilityInputDigest == null),
    );
  }
  assert.equal((await state.run(empty, prepared)).stdout, "ran\n");
  assert.equal((await state.run(plain, explicit)).stdout, "ran\n");
  await assert.rejects(
    state.run(runtimeWith(registry), prepared),
    mismatch(/runtime asset set/u),
  );
});

/** Replace one registration of the valid registry. */
function withEntry(
  index: number,
  replacement: RegisteredFfiCapability,
): Registry {
  return registry.map((registration, position) =>
    position === index ? replacement : registration,
  );
}
/** A capability whose closed-set values the type does not constrain. */
interface UncheckedCapability {
  readonly kind: string;
  readonly width?: number;
  readonly records?: readonly UncheckedLayout[];
  readonly table?: UncheckedTable;
  readonly slots?: readonly string[];
  readonly site?: { readonly source: string; readonly name: string };
  readonly contract?: UncheckedContract;
}
interface UncheckedContract {
  readonly values: number | string;
  readonly lease?: { readonly access: string; readonly width: number };
  readonly result: { readonly kind: string; readonly failures?: number };
}
interface UncheckedLayout extends Omit<
  FfiRecordLayout,
  "alignment" | "fields"
> {
  readonly alignment: number;
  readonly fields: readonly UncheckedField[];
}
interface UncheckedField extends Omit<FfiRecordField, "bits" | "signed"> {
  readonly bits: number | bigint;
  readonly signed: boolean | string | number;
}
interface UncheckedTable {
  readonly name: string | number;
  readonly element: UncheckedElement;
}
interface UncheckedElement {
  readonly kind: string;
  readonly scalar?: Omit<UncheckedField, "name" | "offset">;
}
// SAFETY: The validator also judges values that the type excludes, so
// these cases build them; nothing reads one before the validator does.
const untyped = (capability: UncheckedCapability) =>
  capability as FfiCapability;
interface UncheckedRegistration extends Omit<RegisteredFfiCapability, "id"> {
  // oxlint-disable-next-line no-wrapper-object-types -- A boxed identity.
  readonly id: string | boolean | String;
}
interface UnlinkedRegistration extends Omit<
  RegisteredFfiCapability,
  "trustedEntries"
> {
  readonly trustedEntries: readonly (string | URL)[];
}
interface UnlistedRegistration extends Omit<
  RegisteredFfiCapability,
  "nativeInputs" | "trustedEntries"
> {
  readonly nativeInputs?: readonly string[] | string;
  readonly trustedEntries: readonly string[] | string;
}
// SAFETY: As above, for a list given as one string.
const unlisted = (registration: UnlistedRegistration) =>
  registration as RegisteredFfiCapability;
// SAFETY: As above, for a trusted entry that is not text.
const unlinked = (registration: UnlinkedRegistration) =>
  registration as RegisteredFfiCapability;
// SAFETY: As above, for an identity that is not text.
const unnamed = (registration: UncheckedRegistration) =>
  registration as RegisteredFfiCapability;
/** A list of one hole, which its element type permits. */
function sparse<T>(): readonly T[] {
  // oxlint-disable-next-line unicorn/no-new-array -- The hole is the case.
  return new Array<T>(1);
}
const lease = (capability: FfiCapability) =>
  withEntry(0, { ...scratch, capability });
const arena = (record: FfiRecordLayout) =>
  withEntry(1, { ...work, capability: { kind: "arena", records: [record] } });
const slots = (kinds: readonly FfiValueSlot[]) =>
  withEntry(4, { ...fields, capability: { kind: "record", slots: kinds } });
const site = { source: "capability_site.c", name: "convert" };
const unchecked = (value: UncheckedContract) =>
  withEntry(3, {
    ...convert,
    capability: untyped({ kind: "hook", site, contract: value }),
  });
const field = (name: string, offset: number, bits: FfiScalarBits = 8) => ({
  name,
  bits,
  signed: false,
  offset,
});

/** The same site name in another registered source. */
const elsewhere = (value?: FfiHookContract): RegisteredFfiCapability => ({
  ...convert,
  id: "convert_again",
  capability: {
    kind: "hook",
    site: { source: "capability_second.c", name: "convert" },
    ...(value == null ? undefined : { contract: value }),
  },
});
const refusals: readonly (readonly [string, Registry, RegExp])[] = [
  [
    "an unregistered trusted entry",
    withEntry(0, { ...scratch, trustedEntries: [fileUrl("absent.ts").href] }),
    /scratch names an unregistered trusted entry/u,
  ],
  [
    "a trusted entry that is only a runtime asset",
    withEntry(0, { ...scratch, trustedEntries: [siteUrl.href] }),
    /scratch names an unregistered trusted entry/u,
  ],
  [
    "no trusted entry",
    withEntry(0, { ...scratch, trustedEntries: [] }),
    /scratch needs a list of distinct trusted entries/u,
  ],
  [
    "a repeated trusted entry",
    withEntry(0, {
      ...scratch,
      trustedEntries: [entryUrl.href, entryUrl.href],
    }),
    /scratch needs a list of distinct trusted entries/u,
  ],
  [
    "two capabilities with one identity",
    withEntry(1, { ...work, id: "scratch" }),
    /scratch is registered twice/u,
  ],
  [
    "a hook site in an unregistered source",
    withEntry(3, hook("absent.c", "convert")),
    /convert names a hook site outside the registered runtime sources/u,
  ],
  [
    "a hook site in a header",
    withEntry(3, hook("capability_table.h", "convert")),
    /outside the registered runtime sources/u,
  ],
  [
    "a hook site in a generated unit",
    withEntry(3, hook(entry.name, "convert")),
    /outside the registered runtime sources/u,
  ],
  [
    "a hook site with a path",
    withEntry(3, hook("../capability_site.c", "convert")),
    /outside the registered runtime sources/u,
  ],
  [
    "a hook site name that is not an identifier",
    withEntry(3, hook("capability_site.c", "convert */ int x;")),
    /convert has an invalid hook site/u,
  ],
  [
    "a negative value count",
    unchecked({ ...contract, values: -1 }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a fractional value count",
    unchecked({ ...contract, values: 0.5 }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a value count that is not a number",
    unchecked({ ...contract, values: "1" }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a value count past its bound",
    unchecked({ ...contract, values: ffiCapabilityLimits.hookValues + 1 }),
    /convert has an invalid hook contract/u,
  ],
  [
    "an unknown lease access",
    unchecked({ ...contract, lease: { access: "own", width: 16 } }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a hook lease of 24 bits",
    unchecked({ ...contract, lease: { access: "in", width: 24 } }),
    /convert has an invalid hook contract/u,
  ],
  [
    "an unknown result",
    unchecked({ values: 1, result: { kind: "pointer" } }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a status without a failure count",
    unchecked({ values: 1, result: { kind: "status" } }),
    /convert has an invalid hook contract/u,
  ],
  [
    "too many failures",
    unchecked({ values: 1, result: { kind: "status", failures: 256 } }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a writable lease without a length",
    unchecked({ ...contract, result: { kind: "value" } }),
    /convert has an invalid hook contract/u,
  ],
  [
    "a contract whose hook trusts two entries",
    withEntry(3, {
      ...contracted(contract),
      trustedEntries: [entryUrl.href, otherUrl.href],
    }),
    /convert needs exactly one entry for its hook/u,
  ],
  [
    "one contracted site name in two sources",
    [...withHook(contract), elsewhere(contract)],
    /convert_again shares a contracted hook site's name/u,
  ],
  [
    "a bare site after a contracted site of its name",
    [...withHook(contract), elsewhere()],
    /convert_again shares a contracted hook site's name/u,
  ],
  [
    "a contracted site after a bare site of its name",
    [...registry, elsewhere(contract)],
    /convert_again shares a contracted hook site's name/u,
  ],
  [
    "a contract with more values than its entry has parameters",
    withHook({ ...contract, values: 1 }),
    /convert does not match its entry's parameters/u,
  ],
  [
    "a contract whose lease its entry is not granted",
    withHook({ ...contract, lease: { access: "in", width: 32 } }),
    /convert lends a 32-bit lease that its entry has no grant for/u,
  ],
  [
    "a hook site registered twice",
    [...registry, { ...convert, id: "convert_again" }],
    /convert_again registers a hook site twice/u,
  ],
  [
    "a native table registered twice",
    [...registry, { ...caseTable, id: "case_table_again" }],
    /case_table_again registers a native table twice/u,
  ],
  [
    "an identity that is not a lowercase C identifier",
    withEntry(0, { ...scratch, id: "Scratch" }),
    /invalid identity/u,
  ],
  [
    "an identity that would end a comment",
    withEntry(0, { ...scratch, id: "a*/" }),
    /invalid identity/u,
  ],
  [
    "an identity that only converts to an identifier",
    [unnamed({ ...scratch, id: true }), { ...work, id: "true" }],
    /invalid identity/u,
  ],
  [
    "a table name that only converts to an identifier",
    lease(
      untyped({
        kind: "table",
        table: {
          name: 7e30,
          element: { kind: "scalar", scalar: { bits: 8, signed: false } },
        },
      }),
    ),
    /table layout/u,
  ],
  [
    "a registry past its bound",
    Array.from({ length: ffiCapabilityLimits.capabilities + 1 }, () => scratch),
    /registry is too long/u,
  ],
  [
    "an unknown kind",
    lease(untyped({ kind: "pointer" })),
    /scratch has an unknown kind/u,
  ],
  [
    "a lease width of 24",
    lease(untyped({ kind: "lease", width: 24 })),
    /scratch has an invalid lease width/u,
  ],
  [
    "native inputs given as one string",
    withEntry(0, unlisted({ ...scratch, nativeInputs: "capability_table.h" })),
    /scratch needs a list of native inputs/u,
  ],
  [
    "trusted entries given as one string",
    withEntry(0, unlisted({ ...scratch, trustedEntries: entryUrl.href })),
    /scratch needs a list of distinct trusted entries/u,
  ],
  [
    "an unregistered native input",
    withEntry(0, { ...scratch, nativeInputs: ["absent.h"] }),
    /scratch names an unregistered native input/u,
  ],
  [
    "a native input named twice",
    withEntry(2, {
      ...caseTable,
      nativeInputs: ["capability_table.h", "capability_table.h"],
    }),
    /case_table names an unregistered native input/u,
  ],
  [
    "overlapping fields",
    arena({ ...instruction, fields: [field("a", 0, 16), field("b", 1)] }),
    /work has an invalid arena record layout/u,
  ],
  [
    "fields out of offset order",
    arena({ ...instruction, fields: [field("a", 4), field("b", 0)] }),
    /arena record layout/u,
  ],
  [
    "a misaligned field",
    arena({ ...instruction, fields: [field("a", 2, 32)] }),
    /arena record layout/u,
  ],
  [
    "a field past the record size",
    arena({ ...instruction, fields: [field("a", 16)] }),
    /arena record layout/u,
  ],
  [
    "a field wider than the record alignment",
    arena({ ...instruction, alignment: 4, fields: [field("a", 0, 64)] }),
    /arena record layout/u,
  ],
  [
    "a size that is not a multiple of the alignment",
    arena({ ...instruction, size: 12 }),
    /arena record layout/u,
  ],
  [
    "an alignment that is not a power of two",
    lease(
      untyped({
        kind: "arena",
        records: [{ ...instruction, size: 12, alignment: 3 }],
      }),
    ),
    /arena record layout/u,
  ],
  [
    "a field width of 24 bits",
    lease(
      untyped({
        kind: "arena",
        records: [{ ...instruction, fields: [{ ...field("a", 0), bits: 24 }] }],
      }),
    ),
    /arena record layout/u,
  ],
  [
    "a field whose signedness is a string",
    lease(
      untyped({
        kind: "arena",
        records: [
          { ...instruction, fields: [{ ...field("a", 0), signed: "false" }] },
        ],
      }),
    ),
    /arena record layout/u,
  ],
  [
    "a field width that is not a number",
    lease(
      untyped({
        kind: "arena",
        records: [{ ...instruction, fields: [{ ...field("a", 0), bits: 8n }] }],
      }),
    ),
    /arena record layout/u,
  ],
  [
    "an arena whose record list has a hole",
    withEntry(1, {
      ...work,
      capability: { kind: "arena", records: sparse<FfiRecordLayout>() },
    }),
    /arena record layout/u,
  ],
  [
    "a record whose field list has a hole",
    arena({ ...instruction, fields: sparse<FfiRecordField>() }),
    /arena record layout/u,
  ],
  [
    "a trusted entry list with a hole",
    withEntry(0, { ...scratch, trustedEntries: sparse<string>() }),
    /scratch names an unregistered trusted entry/u,
  ],
  [
    "a native input list with a hole",
    withEntry(0, { ...scratch, nativeInputs: sparse<string>() }),
    /scratch names an unregistered native input/u,
  ],
  ["a registry with a hole", sparse<RegisteredFfiCapability>(), /is missing/u],
  [
    "a record past the size bound",
    arena({ ...instruction, size: ffiCapabilityLimits.recordBytes + 8 }),
    /arena record layout/u,
  ],
  ["a record without fields", arena({ ...instruction, fields: [] }), /arena/u],
  [
    "a record past the field bound",
    arena({
      ...instruction,
      size: 128,
      fields: Array.from(
        { length: ffiCapabilityLimits.recordFields + 1 },
        (_, index) => field(`f${index}`, index),
      ),
    }),
    /arena record layout/u,
  ],
  [
    "a repeated field name",
    arena({ ...instruction, fields: [field("a", 0), field("a", 1)] }),
    /arena record layout/u,
  ],
  [
    "a field name that is not a C identifier",
    arena({ ...instruction, fields: [field("a; int b", 0)] }),
    /arena record layout/u,
  ],
  [
    "a record type name that is not a C identifier",
    arena({ ...instruction, name: "struct X" }),
    /arena record layout/u,
  ],
  [
    "a fractional offset",
    arena({ ...instruction, fields: [field("a", 0.5)] }),
    /arena record layout/u,
  ],
  [
    "two arena records with one name",
    withEntry(1, {
      ...work,
      capability: { kind: "arena", records: [instruction, instruction] },
    }),
    /arena record layout/u,
  ],
  [
    "an arena past its record bound",
    withEntry(1, {
      ...work,
      capability: {
        kind: "arena",
        records: Array.from(
          { length: ffiCapabilityLimits.arenaRecords + 1 },
          (_, index) => ({ ...instruction, name: `Record${index}` }),
        ),
      },
    }),
    /arena record layout/u,
  ],
  [
    "a table whose record layout is invalid",
    withEntry(2, table({ kind: "record", record: { ...caseRecord, size: 6 } })),
    /case_table has an invalid table layout/u,
  ],
  [
    "a table name that is not a C identifier",
    withEntry(2, {
      ...caseTable,
      capability: {
        kind: "table",
        table: {
          name: "cases[0]",
          element: { kind: "scalar", scalar: { bits: 8, signed: false } },
        },
      },
    }),
    /table layout/u,
  ],
  [
    "a table element of an unknown kind",
    lease(
      untyped({
        kind: "table",
        table: { name: "other_cases", element: { kind: "pointer" } },
      }),
    ),
    /table layout/u,
  ],
  [
    "a table scalar whose signedness is a number",
    lease(
      untyped({
        kind: "table",
        table: {
          name: "other_cases",
          element: { kind: "scalar", scalar: { bits: 32, signed: 1 } },
        },
      }),
    ),
    /table layout/u,
  ],
  [
    "a value record with a hole",
    slots(sparse<FfiValueSlot>()),
    /value record/u,
  ],
  ["an empty value record", slots([]), /fields has an invalid value record/u],
  [
    "an unknown slot kind",
    lease(untyped({ kind: "record", slots: ["key", "pointer"] })),
    /value record/u,
  ],
  [
    "a value record past its bound",
    slots(
      Array.from({ length: ffiCapabilityLimits.valueSlots + 1 }, () => "key"),
    ),
    /value record/u,
  ],
];

test("an invalid registry is refused before any tool runs", async () => {
  const state = fixture();
  for (const [subject, registrations, message] of refusals) {
    // oxlint-disable-next-line no-await-in-loop -- Each case is independent.
    await assert.rejects(
      state.prepare(runtimeWith(registrations)),
      { name: "GeneratedRuntimeInputError", message },
      subject,
    );
  }
  assert.deepEqual(state.runs, []);
  assert.deepEqual(state.keys, []);
  // The registry authenticates like a private binding: without a registered
  // module entry there is nothing a capability can trust.
  await assert.rejects(
    state.prepare(runtimeWith(registry, [])),
    /scratch names an unregistered trusted entry/u,
  );
  await assert.rejects(
    state.prepare(runtimeWith(registry, [{ ...entry, kind: "private-entry" }])),
    /scratch names an unregistered trusted entry/u,
  );
  // Two units generated from one source would both define the hook site.
  const twice = [entry, { ...other, url: entryUrl }];
  await assert.rejects(
    state.prepare(runtimeWith(withHook(contract), twice)),
    /convert hooks an entry that is generated twice/u,
  );
  assert.deepEqual(state.runs, []);
  await state.prepare(runtimeWith(registry, twice));
});

test("an unprepared build validates the registry", async () => {
  const state = fixture();
  const refused = await state.run(
    runtimeWith(lease(untyped({ kind: "lease", width: 24 }))),
  );
  assert.equal(refused.exitStatus, 1);
  assert.match(refused.stderr, /oseo:ffi-capability\/scratch/u);
  assert.match(refused.stderr, /scratch has an invalid lease width/u);
  const bare = await state.run({
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      ffiCapabilities: registry,
    }),
  });
  assert.match(bare.stderr, /scratch names an unregistered trusted entry/u);
  assert.deepEqual(state.plans, []);
  assert.deepEqual(state.runs, []);
  const built = await state.run(runtimeWith(registry));
  assert.equal(built.stdout, "ran\n");
  assert.match(unitOf(state.keys[0], entry.name), /ffi capability convert /u);
});

test("the validator reads only the registration it is given", () => {
  const context = {
    assets: [{ kind: "source", name: "capability_site.c" }] as const,
    entries: new Set([entryUrl.href]),
  };
  assert.equal(checkFfiCapabilities([scratch, convert], context), undefined);
  assert.equal(checkFfiCapabilities([], context), undefined);
  // Two bare sites may share a name, as they could before contracts.
  assert.equal(
    checkFfiCapabilities([convert, elsewhere()], {
      ...context,
      assets: [
        ...context.assets,
        { kind: "source", name: "capability_second.c" },
      ],
    }),
    undefined,
  );
  assert.deepEqual(checkFfiCapabilities([caseTable], context), {
    id: "case_table",
    reason: "FFI capability case_table names an unregistered native input.",
  });
  assert.deepEqual(checkFfiCapabilities([{ ...scratch, id: "" }], context), {
    reason: "An FFI capability has an invalid identity.",
  });
});

test("prepared reuse admits no registry a fresh build refuses", async () => {
  const state = fixture();
  const prepared = await state.prepare(runtimeWith(registry));
  // Both lists pin the same file, but only the first is a valid registry.
  const repeated = runtimeWith(
    withEntry(2, {
      ...caseTable,
      nativeInputs: ["capability_table.h", "capability_table.h"],
    }),
  );
  await assert.rejects(
    state.run(repeated, prepared),
    mismatch(/FFI capability registration/u),
  );
  await assert.rejects(
    state.prepare(repeated),
    /case_table names an unregistered native input/u,
  );
  // Neither value is the string that was validated, though each prints as
  // it does, so comparing canonical text alone would admit both.
  const boxed = runtimeWith([
    unnamed({ ...scratch, id: new String("scratch") }),
    work,
    caseTable,
    convert,
    fields,
  ]);
  const linked = runtimeWith(
    withEntry(0, unlinked({ ...scratch, trustedEntries: [entryUrl] })),
  );
  // Spreading this string would pin the assets named by its characters.
  const spelled = runtimeWith(
    withEntry(0, unlisted({ ...scratch, nativeInputs: "capability_table.h" })),
  );
  for (const runtime of [boxed, linked, spelled]) {
    // oxlint-disable-next-line no-await-in-loop -- Each case is independent.
    await assert.rejects(
      state.run(runtime, prepared),
      mismatch(/FFI capability registration/u),
    );
    // oxlint-disable-next-line no-await-in-loop -- Each case is independent.
    await assert.rejects(state.prepare(runtime), {
      name: "GeneratedRuntimeInputError",
    });
  }
  assert.deepEqual(state.plans, []);
});

interface MutableLease {
  kind: "lease";
  width: FfiScalarBits;
}

test("a registration mutated after preparation is refused", async () => {
  const state = fixture();
  const live: MutableLease = { kind: "lease", width: 16 };
  const runtime = runtimeWith(lease(live));
  const prepared = await state.prepare(runtime);
  assert.equal((await state.run(runtime, prepared)).stdout, "ran\n");
  // A provider that changes its own record mid-build cannot change the
  // invocation that already copied it.
  state.hooks.onBuild = () => {
    live.width = 64;
  };
  assert.equal((await state.run(runtime, prepared)).stdout, "ran\n");
  delete state.hooks.onBuild;
  const plans = state.plans.length;
  const steps = state.runs.length;
  await assert.rejects(
    state.run(runtime, prepared),
    mismatch(/FFI capability registration/u),
  );
  assert.equal(state.plans.length, plans);
  assert.equal(state.runs.length, steps);
  assert.deepEqual(prepared.ffiCapabilities, registry);
});

test("an edited native input refuses the earlier preparation", async () => {
  const state = fixture();
  const runtime = runtimeWith(registry);
  const prepared = await state.prepare(runtime);
  // Model a decoder that hides a leading BOM: the staged text is the same
  // and only the file's size shows the edit.
  state.hooks.onBuild = () => {
    state.sizes.set(fileURLToPath(tableUrl), 4);
  };
  await assert.rejects(
    state.run(runtime, prepared),
    mismatch(/FFI capability native input/u),
  );
  assert.ok(state.runs.includes("build"));
  assert.ok(!state.runs.includes("link"));
  delete state.hooks.onBuild;
  const plans = state.plans.length;
  await assert.rejects(
    state.run(runtime, prepared),
    mismatch(/FFI capability native input/u),
  );
  assert.equal(state.plans.length, plans);
  const again = await state.prepare(runtime);
  assert.notEqual(again.archiveKey, prepared.archiveKey);
  assert.equal(
    unitOf(state.keys[0], "capability_table.h"),
    unitOf(state.keys[1], "capability_table.h"),
  );
  assert.notEqual(
    unitOf(state.keys[0], entry.name),
    unitOf(state.keys[1], entry.name),
  );
  // A hook site's source is pinned without being listed.
  state.sizes.set(fileURLToPath(siteUrl), 9);
  await assert.rejects(
    state.run(runtime, again),
    mismatch(/FFI capability native input/u),
  );
  assert.equal(state.plans.length, plans);
});
