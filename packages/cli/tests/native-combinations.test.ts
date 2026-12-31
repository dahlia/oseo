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
  GeneratedRuntimeInput,
  NativeBuildConfiguration,
  NativeSdk,
  NativeToolchain,
  RuntimeInput,
  RuntimeInputProvider,
  TargetName,
} from "@oseo/compiler";
import { describeTarget } from "@oseo/compiler";

import {
  defaultComponents,
  NativeCombinationError,
  nativeCombinations,
  prepareNativeRuntime,
  runNativeUnits,
} from "../src/index.ts";
import {
  nativeLinkKind,
  nativeProviderKinds,
  refusePendingCombinations,
  requireNativeCombinations,
} from "../src/native-combinations.ts";

const targets: readonly TargetName[] = [
  "linux-x86_64-gnu",
  "linux-aarch64-musl",
  "macos-aarch64",
];
const original = defaultComponents.runtime.getRuntimeInput();
const declaration = new URL("file:///oseo-combinations/api.ffi.d.ts");

function adapter(provider?: string): GeneratedRuntimeInput {
  const system = {
    kind: "ffi-adapter" as const,
    url: declaration,
    name: "internal_ffi_0.c",
    moduleIndex: 0,
    trustedEntries: [],
    logicalHeader: "math.h",
    header: "math.h",
  };
  if (provider == null) return system;
  return {
    ...system,
    name: "internal_ffi_1.c",
    moduleIndex: 1,
    logicalHeader: "gated.h",
    header: "gated.h",
    provider,
  };
}

function sdk(target: TargetName): NativeSdk {
  return {
    id: "combinations-1",
    directory: "/oseo-combinations/sdk",
    target,
    headers: [],
    archives: [{ name: "provider.a", sha256: "0".repeat(64) }],
    deploymentDependencies: [],
  };
}

/** A runtime that links one provider of each kind. */
function everyKind(target: TargetName): RuntimeInput {
  return {
    ...original,
    generatedInputs: [adapter(), adapter("gated.c")],
    providerSdk: sdk(target),
  };
}

const key = (row: (typeof nativeCombinations)[number]) =>
  [row.target, row.toolchain, row.provider, row.link, row.library].join("/");

test("each row is a distinct combination with its derived link kind", () => {
  const keys = nativeCombinations.map(key);
  assert.equal(new Set(keys).size, keys.length);
  for (const row of nativeCombinations) {
    assert.ok(targets.includes(row.target), key(row));
    assert.equal(
      row.link,
      nativeLinkKind(describeTarget(row.target), row.provider),
      key(row),
    );
    assert.ok(row.configurations.length > 0, key(row));
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.configurations));
    // The host C adapter builds only checked code for its own host.
    if (row.toolchain !== "host-cc") continue;
    assert.deepEqual(row.configurations, ["checked"], key(row));
    assert.notEqual(row.target, "linux-aarch64-musl");
  }
  assert.ok(Object.isFrozen(nativeCombinations));
});

test("only a row with a recorded native run is executed", () => {
  // No record ran anything on an AArch64 Linux host.
  assert.deepEqual(
    [
      ...new Set(
        nativeCombinations
          .filter((row) => row.status === "executed")
          .map((row) => row.target),
      ),
    ],
    ["linux-x86_64-gnu", "macos-aarch64"],
  );
  assert.deepEqual(
    nativeCombinations.filter((row) => row.status === "pending"),
    [],
  );
});

test("a user build refuses a pending row", () => {
  const rows = nativeCombinations.filter(
    (row) => row.target === "macos-aarch64" && row.toolchain === "host-cc",
  );
  assert.doesNotThrow(() => refusePendingCombinations(rows, "checked"));
  // No row is pending now, so the refusal needs one that is made up.
  const [system, ...others] = rows;
  assert.throws(
    () =>
      refusePendingCombinations(
        [...others, { ...system!, status: "pending" }],
        "checked",
      ),
    /Pending FFI combination.*macos-aarch64.*host-cc.*system.*checked/u,
  );
});

test("a registration selects its provider kinds", () => {
  assert.deepEqual(nativeProviderKinds(original), []);
  assert.deepEqual(
    nativeProviderKinds({
      generatedInputs: [
        {
          kind: "private-entry",
          name: "entry.c",
          exportName: "entry",
          symbol: "oseo_private_entry_combinations",
          url: declaration,
        },
      ],
    }),
    [],
  );
  assert.deepEqual(nativeProviderKinds({ generatedInputs: [adapter()] }), [
    "system",
  ]);
  assert.deepEqual(
    nativeProviderKinds({ generatedInputs: [adapter("gated.c")] }),
    ["bundled"],
  );
  assert.deepEqual(
    nativeProviderKinds({ providerSdk: sdk("linux-x86_64-gnu") }),
    ["sdk"],
  );
  assert.deepEqual(nativeProviderKinds(everyKind("linux-x86_64-gnu")), [
    "system",
    "bundled",
    "sdk",
  ]);
});

test("the Zig adapter admits every provider kind on each target", () => {
  for (const name of targets) {
    for (const configuration of ["checked", "optimized"] as const) {
      const rows = requireNativeCombinations(
        everyKind(name),
        describeTarget(name),
        { adapter: "zig" },
        configuration,
      );
      assert.deepEqual(
        rows.map((row) => [row.target, row.toolchain, row.provider]),
        ["system", "bundled", "sdk"].map((kind) => [name, "zig", kind]),
      );
    }
  }
});

/** The statuses of the rows that admit a `checked` build of a runtime. */
const statuses = (
  name: TargetName,
  toolchain: string,
  runtime: Pick<RuntimeInput, "generatedInputs" | "providerSdk">,
) =>
  requireNativeCombinations(
    runtime,
    describeTarget(name),
    { adapter: toolchain },
    "checked",
  ).map((row) => row.status);

test("the lookup returns each row's status", () => {
  assert.deepEqual(
    statuses("linux-x86_64-gnu", "zig", everyKind("linux-x86_64-gnu")),
    ["executed", "executed", "executed"],
  );
  assert.deepEqual(
    statuses("macos-aarch64", "zig", everyKind("macos-aarch64")),
    ["executed", "executed", "executed"],
  );
  assert.deepEqual(
    statuses("linux-aarch64-musl", "zig", everyKind("linux-aarch64-musl")),
    ["link-only", "link-only", "link-only"],
  );
  assert.deepEqual(
    statuses("macos-aarch64", "host-cc", {
      generatedInputs: [adapter(), adapter("gated.c")],
    }),
    ["executed", "executed"],
  );
});

test("a runtime without native inputs needs no row", () => {
  for (const name of targets) {
    assert.deepEqual(
      requireNativeCombinations(original, describeTarget(name), {}, "checked"),
      [],
    );
  }
});

const refusals: readonly {
  readonly name: string;
  readonly runtime: Pick<RuntimeInput, "generatedInputs" | "providerSdk">;
  readonly target: TargetName;
  readonly adapter?: string;
  readonly configuration: NativeBuildConfiguration;
  readonly rows: readonly string[];
}[] = [
  {
    name: "a toolchain without an adapter ID",
    runtime: { generatedInputs: [adapter()] },
    target: "linux-x86_64-gnu",
    configuration: "checked",
    rows: [
      "target 'linux-x86_64-gnu', toolchain '(unnamed)', provider kind " +
        "'system', link kind 'dynamic', build configuration 'checked'",
    ],
  },
  {
    name: "an adapter that no row names",
    runtime: { generatedInputs: [adapter("gated.c")] },
    target: "linux-x86_64-gnu",
    adapter: "other-cc",
    configuration: "optimized",
    rows: [
      "target 'linux-x86_64-gnu', toolchain 'other-cc', provider kind " +
        "'bundled', link kind 'static', build configuration 'optimized'",
    ],
  },
  {
    name: "the host C adapter on the cross-link target",
    runtime: everyKind("linux-aarch64-musl"),
    target: "linux-aarch64-musl",
    adapter: "host-cc",
    configuration: "checked",
    rows: ["system", "bundled", "sdk"].map(
      (kind) =>
        "target 'linux-aarch64-musl', toolchain 'host-cc', provider kind " +
        `'${kind}', link kind 'static', build configuration 'checked'`,
    ),
  },
  {
    name: "a provider SDK in the macOS host C lane",
    runtime: everyKind("macos-aarch64"),
    target: "macos-aarch64",
    adapter: "host-cc",
    configuration: "checked",
    rows: [
      "target 'macos-aarch64', toolchain 'host-cc', provider kind 'sdk', " +
        "link kind 'static', build configuration 'checked'",
    ],
  },
  {
    name: "a configuration that the row does not cover",
    runtime: { providerSdk: sdk("linux-x86_64-gnu") },
    target: "linux-x86_64-gnu",
    adapter: "host-cc",
    configuration: "optimized",
    rows: [
      "target 'linux-x86_64-gnu', toolchain 'host-cc', provider kind 'sdk', " +
        "link kind 'static', build configuration 'optimized'",
    ],
  },
];

for (const refusal of refusals) {
  test(`the diagnostic names the missing row for ${refusal.name}`, () => {
    assert.throws(
      () =>
        requireNativeCombinations(
          refusal.runtime,
          describeTarget(refusal.target),
          refusal.adapter == null ? {} : { adapter: refusal.adapter },
          refusal.configuration,
        ),
      (error) => {
        assert.ok(error instanceof NativeCombinationError);
        assert.equal(
          error.message,
          "The supported native input combinations have no row for " +
            `${refusal.rows.join("; or for ")}.`,
        );
        return true;
      },
    );
  });
}

test("a target description cannot choose another row's link kind", () => {
  assert.throws(
    () =>
      requireNativeCombinations(
        { generatedInputs: [adapter()] },
        { ...describeTarget("linux-x86_64-gnu"), abi: "musl" },
        { adapter: "zig" },
        "checked",
      ),
    /target 'linux-x86_64-gnu', toolchain 'zig', .*link kind 'static'/u,
  );
});

/** A host and a toolchain that fail the test if a build begins. */
function fixture(adapterId?: string) {
  const touched: string[] = [];
  const touch = (what: string) => {
    touched.push(what);
    throw new Error(`Unexpected ${what}.`);
  };
  const host: CompilerHost = {
    captureEnvironment: async () => ({ variables: { PATH: "/opt" } }),
    describeFile: async () => touch("file fingerprint"),
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    readTextFile: async () => touch("read"),
    remove: async () => {},
    run: async () => touch("tool"),
    writeTextFile: async () => {},
  };
  const unnamed: NativeToolchain = {
    environment: { inherit: ["PATH"] },
    runtimeArchiveReuse: {
      createIdentityRequest: () => touch("identity request"),
      pinToolchain: () => touch("pin"),
      createKey: async () => touch("key"),
    },
    createBuildPlan: () => touch("build plan"),
  };
  const toolchain =
    adapterId == null ? unnamed : { ...unnamed, adapter: adapterId };
  return { host, toolchain, touched };
}

const units = {
  prebuiltObjectPaths: [],
  sources: [{ source: "int main(void) { return 0; }", sourceName: "main.c" }],
} as const;

for (const [name, runtime] of [
  ["an FFI adapter", { ...original, generatedInputs: [adapter()] }],
  ["a provider SDK", { ...original, providerSdk: sdk("linux-x86_64-gnu") }],
] as const) {
  const provider: RuntimeInputProvider = { getRuntimeInput: () => runtime };
  const row = name === "an FFI adapter" ? /'system'.*'dynamic'/u : /'sdk'/u;

  test(`a build with ${name} is refused before any tool`, async () => {
    const state = fixture("other-cc");
    const result = await runNativeUnits(
      units,
      "main.c",
      state.host,
      state.toolchain,
      "enabled",
      undefined,
      "checked",
      undefined,
      provider,
    );
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /OSEO3001/u);
    assert.match(result.stderr, /have no row for target 'linux-x86_64-gnu'/u);
    assert.match(result.stderr, /toolchain 'other-cc'/u);
    assert.match(result.stderr, row);
    assert.deepEqual(state.touched, []);
  });

  test(`a preparation with ${name} is refused before any read`, async () => {
    const state = fixture();
    await assert.rejects(
      prepareNativeRuntime(
        state.host,
        state.toolchain,
        describeTarget("linux-x86_64-gnu"),
        provider,
      ),
      (error) => {
        assert.ok(error instanceof NativeCombinationError);
        assert.match(error.message, /toolchain '\(unnamed\)'/u);
        assert.match(error.message, row);
        return true;
      },
    );
    assert.deepEqual(state.touched, []);
  });
}

test("a build without native inputs reaches an unnamed toolchain", async () => {
  const state = fixture();
  // The default runtime has no native inputs, so the build goes on to read
  // its assets. That read is the first thing this fixture refuses.
  const result = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "disabled",
  );
  assert.equal(result.exitStatus, 1);
  assert.doesNotMatch(result.stderr, /have no row/u);
  assert.deepEqual(state.touched, ["read"]);
});

test("a digest bridge requires its own library row", () => {
  const input = adapter("digest_bridge.c");
  assert.ok(input.kind === "ffi-adapter");
  const rows = (name: TargetName) =>
    requireNativeCombinations(
      { generatedInputs: [{ ...input, logicalHeader: "digest_bridge.h" }] },
      describeTarget(name),
      { adapter: "zig" },
      "checked",
    );
  assert.deepEqual(
    rows("linux-x86_64-gnu").map((row) => row.library),
    ["default", "libcrypto"],
  );
  assert.deepEqual(
    rows("macos-aarch64").map((row) => row.library),
    ["default", "CommonCrypto"],
  );
  assert.throws(() => rows("linux-aarch64-musl"), /library 'libcrypto'/u);
});
