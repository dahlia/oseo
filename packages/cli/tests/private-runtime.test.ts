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
  FileFingerprint,
  NativeBuildInput,
  NativeToolchain,
  PrivateRuntimeEntry,
  RuntimeArchiveKeyInput,
  RuntimeInputProvider,
} from "@oseo/compiler";
import { describeTarget } from "@oseo/compiler";
import { babelFrontend } from "@oseo/parser-babel";

import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
} from "../src/index.ts";
import {
  generatePrivateRuntimeEntry,
  privateRuntimeEntryGenerator,
} from "../src/private-runtime.ts";

const entryUrl = new URL("file:///runtime/private/test-entry.ts");
const entry: PrivateRuntimeEntry = {
  kind: "private-entry",
  name: "runtime_private_test_entry.c",
  exportName: "entry",
  symbol: "oseo_private_test_entry",
  url: entryUrl,
};
const entrySource =
  '"use strict";\nfunction entry(left: unknown, right: unknown): unknown ' +
  "{\n  return +(left as number) + +(right as number);\n}\n";

function generate(
  source: string,
  overrides: Partial<PrivateRuntimeEntry> = {},
) {
  return generatePrivateRuntimeEntry(
    babelFrontend,
    { ...entry, ...overrides },
    source,
    "0".repeat(64),
  );
}

test("a private entry generates one unit with a single external symbol", () => {
  const unit = generate(entrySource);
  assert.ok(
    unit.includes(
      `/* ${privateRuntimeEntryGenerator}; entry entry; input sha256 ` +
        `${"0".repeat(64)} */`,
    ),
  );
  const external = [...unit.matchAll(/^OseoResult (\w+)\(/gmu)].map(
    (match) => match[1],
  );
  // One prototype and one definition, both for the wrapper symbol.
  assert.deepEqual(external, [
    "oseo_private_test_entry",
    "oseo_private_test_entry",
  ]);
  assert.doesNotMatch(unit, /\bint main\(/u);
  assert.match(unit, /^static OseoResult oseo_function_0\(/mu);
  assert.match(unit, /oseo_function_create\(context, SIZE_MAX,/u);
  assert.equal(generate(entrySource), unit, "generation is deterministic");
});

test("private entry admission refuses what a private unit cannot run", () => {
  const refusals: [string, Partial<PrivateRuntimeEntry>, RegExp][] = [
    ["function entry(a) { return a; }", {}, /strict code/u],
    [
      '"use strict"; function entry(a) { return Math.abs(a); }',
      {},
      /own parameters and locals/u,
    ],
    [
      '"use strict"; function entry(a) { return entry; }',
      {},
      /own parameters and locals/u,
    ],
    [
      '"use strict"; function entry(a) { return () => a; }',
      {},
      /cannot create functions/u,
    ],
    [
      '"use strict"; function* entry(a) { yield a; }',
      {},
      /cannot create functions|ordinary function/u,
    ],
    [
      '"use strict"; async function entry(a) { return a; }',
      {},
      /cannot create functions|ordinary function/u,
    ],
    [
      '"use strict"; function entry(a) { return a; }\nentry(1);',
      {},
      /only the function 'entry'/u,
    ],
    ['"use strict"; function other(a) { return a; }', {}, /'entry'/u],
    [entrySource, { symbol: "entry_symbol" }, /oseo_private_/u],
    [entrySource, { name: "../escape.c" }, /portable C file name/u],
    ['"use strict"; function entry(', {}, /./u],
  ];
  for (const [source, overrides, reason] of refusals) {
    assert.throws(
      () => generate(source, overrides),
      {
        location: entryUrl.href,
        message: reason,
        name: "GeneratedRuntimeInputError",
      },
      source,
    );
  }
});

/** A host and toolchain that record staging and keys without native tools. */
function fixture(initialEntry: string) {
  const files = new Map<string, string>([[entryUrl.href, initialEntry]]);
  const writes = new Map<string, string>();
  const keys: RuntimeArchiveKeyInput[] = [];
  const plans: NativeBuildInput[] = [];
  const fingerprint: FileFingerprint = {
    changedAtMilliseconds: 1,
    device: 1,
    inode: 1,
    modifiedAtMilliseconds: 1,
    realPath: "/opt/cc",
    size: 1,
  };
  const host: CompilerHost = {
    cache: {
      acquireFileLock: async () => ({ release: async () => {} }),
      getDirectory: async () => "/cache",
      hasFile: async () => false,
      publishFile: async () => {},
    },
    captureEnvironment: async () => ({ variables: { PATH: "/opt" } }),
    describeFile: async () => fingerprint,
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    readTextFile: async (path) =>
      files.get(String(path)) ?? `/* ${String(path)} */`,
    remove: async () => {},
    run: async (request) =>
      request.args[0] === "identity"
        ? { exitStatus: 0, stderr: "", stdout: "cc identity" }
        : { exitStatus: 0, stderr: "", stdout: "ran\n" },
    writeTextFile: async (path, contents) => {
      writes.set(path, contents);
    },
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
        requests: [{ args: ["build"], command: "cc", cwd: "/work" }],
        target: input.target,
      };
    },
  };
  return { files, host, keys, plans, toolchain, writes };
}

const privateRuntime: RuntimeInputProvider = {
  getRuntimeInput: () => ({
    ...defaultComponents.runtime.getRuntimeInput(),
    generatedInputs: [entry],
  }),
};
const units = {
  prebuiltObjectPaths: [],
  sources: [{ source: "int main(void) { return 0; }", sourceName: "main.c" }],
} as const;
const target = describeTarget("linux-x86_64-gnu");

test("generated units are keyed and staged after reviewed ones", async () => {
  const state = fixture(entrySource);
  const result = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "enabled",
    undefined,
    "checked",
    undefined,
    privateRuntime,
  );
  assert.equal(result.stdout, "ran\n");
  const registered = defaultComponents.runtime.getRuntimeInput().assets;
  const keyed = state.keys[0]?.runtimeAssets ?? [];
  assert.equal(keyed.length, registered.length + 1);
  assert.equal(keyed.at(-1)?.name, entry.name);
  assert.equal(keyed.at(-1)?.kind, "source");
  const staged = state.writes.get(`/work/${entry.name}`);
  assert.equal(staged, keyed.at(-1)?.contents);
  assert.equal(
    state.plans[0]?.runtimeSourcePaths.at(-1),
    `/work/${entry.name}`,
  );
});

test("a refused entry stops the build with a diagnostic", async () => {
  const state = fixture('"use strict"; function entry() { return Math; }');
  const result = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "enabled",
    undefined,
    "checked",
    undefined,
    privateRuntime,
  );
  assert.equal(result.exitStatus, 1);
  assert.match(
    result.stderr,
    new RegExp(
      `^${entryUrl.href}:1:1: error\\[OSEO3001\\]: ` +
        "The private runtime entry was refused:",
      "u",
    ),
  );
  assert.equal(state.plans.length, 0);
});

function unitOf(input: RuntimeArchiveKeyInput | undefined): string {
  return input?.runtimeAssets.at(-1)?.contents ?? "";
}

function withoutDigest(unit: string): string {
  return unit.replace(/input sha256 [0-9a-f]{64}/u, "");
}

test("a comment-only input edit derives another archive key", async () => {
  const state = fixture(entrySource);
  const before = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
    privateRuntime,
  );
  state.files.set(entryUrl.href, `${entrySource}// comment\n`);
  const after = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
    privateRuntime,
  );
  assert.notEqual(after.archiveKey, before.archiveKey);
  const [first, second] = state.keys;
  // Only the recorded input digest differs between the two units.
  assert.notEqual(unitOf(first), unitOf(second));
  assert.equal(withoutDigest(unitOf(first)), withoutDigest(unitOf(second)));
  assert.notEqual(
    before.assets.at(-1)?.generated?.inputDigest,
    after.assets.at(-1)?.generated?.inputDigest,
  );

  // The first preparation is refused for the edited input before planning.
  await assert.rejects(
    runNativeUnits(
      units,
      "main.c",
      state.host,
      state.toolchain,
      "enabled",
      before,
      "checked",
      undefined,
      privateRuntime,
    ),
    {
      message: /generated runtime input/u,
      name: "PreparedNativeRuntimeMismatchError",
    },
  );
  assert.equal(state.plans.length, 0);

  // The second one stages its own snapshot without regenerating.
  const keysBefore = state.keys.length;
  const reused = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "enabled",
    after,
    "checked",
    undefined,
    privateRuntime,
  );
  assert.equal(reused.stdout, "ran\n");
  assert.equal(state.keys.length, keysBefore);
  assert.equal(
    state.writes.get(`/work/${entry.name}`),
    after.assets.at(-1)?.contents,
  );
});

test("a runtime without generated inputs keeps its record", async () => {
  const state = fixture(entrySource);
  const prepared = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
  );
  assert.equal("generatedInputs" in prepared, false);
  assert.ok(prepared.assets.every((asset) => asset.generated == null));
});
