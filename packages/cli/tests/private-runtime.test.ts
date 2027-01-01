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
  PrivateFfiEntry,
  PrivateIntrinsicRegistration,
  PrivateRuntimeEntry,
  RuntimeArchiveKeyInput,
  RuntimeInputProvider,
} from "@oseo/compiler";
import {
  describeTarget,
  privateIntrinsicModules,
  privateStringModuleId,
} from "@oseo/compiler";
import { babelFrontend } from "@oseo/parser-babel";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeCli,
  runNativeUnits,
} from "../src/index.ts";
import {
  generatePrivateRuntimeEntry,
  GeneratedRuntimeInputError,
  privateRuntimeEntryGenerator,
} from "../src/private-runtime.ts";

// Fixture files live under a platform-native absolute path, so their file
// URLs convert to paths on POSIX and Windows alike. Nothing is written there.
const fixtureRoot = resolve("/oseo-private-runtime-fixture");
const entryPath = join(fixtureRoot, "runtime", "private", "test-entry.ts");
const entryUrl = pathToFileURL(entryPath);
const mainModuleUrl = pathToFileURL(join(fixtureRoot, "work", "main.mjs")).href;
const otherModulePath = join(fixtureRoot, "work", "other.mjs");
const entry: PrivateRuntimeEntry = {
  kind: "private-entry",
  name: "runtime_private_test_entry.c",
  exportName: "entry",
  symbol: "oseo_private_entry_test",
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
    "oseo_private_entry_test",
    "oseo_private_entry_test",
  ]);
  assert.doesNotMatch(unit, /\bint main\(/u);
  assert.match(unit, /^static OseoResult oseo_function_0\(/mu);
  assert.match(unit, /oseo_function_create\(context, SIZE_MAX,/u);
  assert.match(unit, /return oseo_call_complete\(context, result\);\n\}\n$/u);
  assert.equal(generate(entrySource), unit, "generation is deterministic");
});

test("a call left in tail position is completed by the wrapper", () => {
  const unit = generate(
    '"use strict";\nfunction entry(left, right) { return right(left); }\n',
  );
  assert.match(unit, /oseo_tail_call\(/u);
  assert.match(unit, /return oseo_call_complete\(context, result\);/u);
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
    [
      '"use strict"; function entry(a) { console.log(a); }',
      {},
      /own parameters and locals/u,
    ],
    [
      '"use strict"; function entry(a) { return setTimeout(a); }',
      {},
      /own parameters and locals/u,
    ],
    [
      '"use strict"; function entry(a) { return Object.keys(a); }',
      {},
      /own parameters and locals/u,
    ],
    [
      'function entry() { "use strict"; return arguments.length; }',
      {},
      /arguments object/u,
    ],
    [entrySource, { symbol: "entry_symbol" }, /oseo_private_entry_/u],
    [entrySource, { symbol: "oseo_private_get" }, /oseo_private_entry_/u],
    [entrySource, { name: "../escape.c" }, /portable C file name/u],
    [entrySource, { name: "-private.c" }, /portable C file name/u],
    [`${entrySource}// \uFFFD\n`, {}, /without U\+FFFD/u],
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

/** Callbacks a test installs to act while the fixture runs a request. */
interface FixtureHooks {
  onBuild?: () => void;
}

/** A host and toolchain that record staging and keys without native tools. */
function fixture(initialEntry: string) {
  const files = new Map<string, string>([[entryUrl.href, initialEntry]]);
  const writes = new Map<string, string>();
  const keys: RuntimeArchiveKeyInput[] = [];
  const plans: NativeBuildInput[] = [];
  const runs: string[][] = [];
  const sizes = new Map<string, number>();
  const hidden = new Set<string>();
  const hooks: FixtureHooks = {};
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
    // Each path is its own file, so the import guard can tell them apart.
    describeFile: async (path) =>
      hidden.has(path)
        ? undefined
        : {
            ...fingerprint,
            inode: [...path].reduce(
              (sum, unit) => (sum * 31 + unit.charCodeAt(0)) >>> 0,
              7,
            ),
            size: sizes.get(path) ?? 1,
          },
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    readTextFile: async (path) =>
      files.get(String(path)) ?? `/* ${String(path)} */`,
    remove: async () => {},
    run: async (request) => {
      runs.push([request.command, ...request.args]);
      if (request.args[0] === "build") hooks.onBuild?.();
      return request.args[0] === "identity"
        ? { exitStatus: 0, stderr: "", stdout: "cc identity" }
        : { exitStatus: 0, stderr: "", stdout: "ran\n" };
    },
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
        requests: [
          { args: ["build"], command: "cc", cwd: "/work" },
          { args: ["link"], command: "cc", cwd: "/work" },
        ],
        target: input.target,
      };
    },
  };
  return {
    files,
    hidden,
    hooks,
    host,
    keys,
    plans,
    runs,
    sizes,
    toolchain,
    writes,
  };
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

const stringReadSource =
  'import { codeUnitAt as read } from "oseo:private/string";\n' +
  "export function entry(text, index) { return read(text, index); }\n";
const stringReadEntry: PrivateFfiEntry = {
  ...entry,
  kind: "private-ffi-entry",
};
const stringReadRuntime: RuntimeInputProvider = {
  getRuntimeInput: () => ({
    ...defaultComponents.runtime.getRuntimeInput(),
    generatedInputs: [stringReadEntry],
    privateIntrinsicModule: {
      canonicalId: privateStringModuleId,
      trustedImporters: [entryUrl.href],
    },
  }),
};

test("code-unit reads require an authorized entry", async () => {
  const state = fixture(stringReadSource);
  const prepare = (runtime: RuntimeInputProvider) =>
    prepareNativeRuntime(state.host, state.toolchain, target, runtime);
  const registered = stringReadRuntime.getRuntimeInput();
  await assert.rejects(
    prepare({
      getRuntimeInput: () => ({
        ...defaultComponents.runtime.getRuntimeInput(),
        generatedInputs: [stringReadEntry],
      }),
    }),
    { message: /Module absent from the closed source snapshot/u },
  );
  await assert.rejects(
    prepare({
      getRuntimeInput: () => ({
        ...registered,
        privateIntrinsicModule: {
          canonicalId: privateStringModuleId,
          trustedImporters: [],
        },
      }),
    }),
    { message: /trusted module may import this private intrinsic/u },
  );
  const prepared = await prepare(stringReadRuntime);
  const generated = prepared.assets.at(-1);
  assert.equal(generated?.generated?.generator, "oseo-private-ffi/3");
  assert.match(generated?.contents ?? "", /oseo-private-runtime-entry\/3/u);
  assert.match(generated?.contents ?? "", /oseo_private_string_code_unit\(/u);
  const result = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "enabled",
    prepared,
    "checked",
    undefined,
    stringReadRuntime,
  );
  assert.equal(result.stdout, "ran\n");
  assert.ok(state.writes.has("/work/runtime_private_string.h"));
});

test("editing the string header invalidates a prepared archive", async () => {
  const state = fixture(stringReadSource);
  const header = stringReadRuntime
    .getRuntimeInput()
    .assets.find((asset) => asset.name === "runtime_private_string.h");
  assert.ok(header);
  const prepare = () =>
    prepareNativeRuntime(
      state.host,
      state.toolchain,
      target,
      stringReadRuntime,
    );
  const prepared = await prepare();
  state.hooks.onBuild = () => {
    // Model a decoder that hides a leading BOM from the staging text.
    state.sizes.set(fileURLToPath(header.url), 4);
  };
  await assert.rejects(
    runNativeUnits(
      units,
      "main.c",
      state.host,
      state.toolchain,
      "enabled",
      prepared,
      "checked",
      undefined,
      stringReadRuntime,
    ),
    {
      name: "PreparedNativeRuntimeMismatchError",
      message: /private string header/u,
    },
  );
  assert.ok(state.runs.some((run) => run[1] === "build"));
  assert.ok(state.runs.every((run) => run[1] !== "link"));
  assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
  assert.notDeepEqual(
    state.keys[0]?.runtimeAssets,
    state.keys[1]?.runtimeAssets,
  );
  assert.equal(
    state.keys[0]?.runtimeAssets.find((asset) => asset.name === header.name)
      ?.contents,
    state.keys[1]?.runtimeAssets.find((asset) => asset.name === header.name)
      ?.contents,
  );
});

test("the private module trust mapping reaches the archive key", async () => {
  const state = fixture(stringReadSource);
  const otherUrl = new URL("other-entry.ts", entryUrl);
  state.files.set(otherUrl.href, "export function entry() { return 0; }");
  const input = stringReadRuntime.getRuntimeInput();
  const prepare = (trustedImporters: readonly string[]) =>
    prepareNativeRuntime(state.host, state.toolchain, target, {
      getRuntimeInput: () => ({
        ...input,
        generatedInputs: [
          stringReadEntry,
          {
            ...stringReadEntry,
            url: otherUrl,
            name: "other-entry.c",
            symbol: "oseo_private_entry_other",
          },
        ],
        privateIntrinsicModule: {
          canonicalId: privateStringModuleId,
          trustedImporters,
        },
      }),
    });
  await prepare([entryUrl.href]);
  await prepare([entryUrl.href, otherUrl.href]);
  assert.notDeepEqual(
    state.keys[0]?.runtimeAssets,
    state.keys[1]?.runtimeAssets,
  );
});

test("an unprepared build checks the private module registration", async () => {
  const state = fixture(stringReadSource);
  const input = stringReadRuntime.getRuntimeInput();
  const result = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "enabled",
    undefined,
    "checked",
    undefined,
    { getRuntimeInput: () => ({ ...input, generatedInputs: [] }) },
  );
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /Invalid private intrinsic registration/u);
  assert.deepEqual(state.plans, []);
});

const withRegistration = (
  privateIntrinsicModule: PrivateIntrinsicRegistration,
): RuntimeInputProvider => ({
  getRuntimeInput: () => ({
    ...stringReadRuntime.getRuntimeInput(),
    privateIntrinsicModule,
  }),
});
const stringRegistration = {
  canonicalId: privateStringModuleId,
  trustedImporters: [entryUrl.href],
} as const;

test("a listed registration is the single registration", async () => {
  const state = fixture(stringReadSource);
  const prepare = (runtime: RuntimeInputProvider) =>
    prepareNativeRuntime(state.host, state.toolchain, target, runtime);
  const listed = withRegistration([stringRegistration]);
  const single = await prepare(stringReadRuntime);
  await prepare(listed);
  assert.deepEqual(state.keys[0], state.keys[1]);
  const run = (runtime: RuntimeInputProvider) =>
    runNativeUnits(
      units,
      "main.c",
      state.host,
      state.toolchain,
      "enabled",
      single,
      "checked",
      undefined,
      runtime,
    );
  assert.equal((await run(listed)).stdout, "ran\n");
  const plans = state.plans.length;
  for (const changed of [[], [{ ...stringRegistration, trustedImporters: [] }]])
    // eslint-disable-next-line no-await-in-loop -- Each refusal is independent.
    await assert.rejects(run(withRegistration(changed)), {
      name: "PreparedNativeRuntimeMismatchError",
      message: /private intrinsic registration/u,
    });
  assert.equal(state.plans.length, plans);
});

test("private module registrations name each table module once", async () => {
  const state = fixture(stringReadSource);
  const absent = {
    ...stringRegistration,
    canonicalId: "oseo:private/absent",
  } as const;
  for (const [registration, location] of [
    [absent, absent.canonicalId],
    [[stringRegistration, absent], absent.canonicalId],
    [[stringRegistration, stringRegistration], privateStringModuleId],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Each refusal is independent.
    await assert.rejects(
      prepareNativeRuntime(
        state.host,
        state.toolchain,
        target,
        withRegistration(registration),
      ),
      { location, message: "Invalid private intrinsic registration." },
    );
  }
  assert.deepEqual(state.keys, []);
});

test("private intrinsics require plain calls of the right arity", async () => {
  const cases = [
    ["return read;", /only be called directly/u],
    ["return new read(text, index);", /only be called directly/u],
    ["return read`unit`;", /only be called directly/u],
    ["return read?.(text, index);", /only be called directly/u],
    ["return read(...text);", /only be called directly/u],
    ["return read(text);", /requires exactly 2 arguments/u],
    ["return read(text, index, 0);", /requires exactly 2 arguments/u],
    [
      'return import("oseo:private/string");',
      /absent from the closed source snapshot/u,
    ],
  ] as const;
  for (const [body, message] of cases) {
    const state = fixture(
      stringReadSource.replace("return read(text, index);", body),
    );
    // eslint-disable-next-line no-await-in-loop -- Each refusal is independent.
    await assert.rejects(
      prepareNativeRuntime(
        state.host,
        state.toolchain,
        target,
        stringReadRuntime,
      ),
      (error) =>
        error instanceof GeneratedRuntimeInputError &&
        error.diagnostic?.code === "OSEO1001" &&
        error.diagnostic.sourceId === entryUrl.href &&
        error.diagnostic.range.start.line === 2 &&
        message.test(error.message),
    );
  }
});

test("private intrinsics refuse unknown names and re-exports", async () => {
  const cases = [
    [
      stringReadSource.replace("codeUnitAt", "unknownIntrinsic"),
      /Unknown private/u,
    ],
    [stringReadSource + "export { read };", /one private entry function/u],
    [
      stringReadSource + 'export { codeUnitAt } from "oseo:private/string";',
      /one private entry function/u,
    ],
  ] as const;
  for (const [source, message] of cases) {
    const state = fixture(source);
    // eslint-disable-next-line no-await-in-loop -- Each refusal is independent.
    await assert.rejects(
      prepareNativeRuntime(
        state.host,
        state.toolchain,
        target,
        stringReadRuntime,
      ),
      (error) =>
        error instanceof GeneratedRuntimeInputError &&
        error.diagnostic?.sourceId === entryUrl.href &&
        error.diagnostic.byteRange.start > 0 &&
        message.test(error.message),
    );
  }
});

const builderImports =
  "import { appendUnit as append, finishString as finish } " +
  'from "oseo:private/string";\n';

test("builder calls require the declared arities", async () => {
  const cases = [
    ["return append(1, 2);", /appendUnit requires exactly 1 argument\./u],
    ["return append();", /appendUnit requires exactly 1 argument\./u],
    ["return finish(1);", /finishString requires exactly 0 arguments\./u],
    ["return finish;", /only be called directly/u],
    ["return append?.(1);", /only be called directly/u],
  ] as const;
  await Promise.all(
    cases.map(async ([body, message]) => {
      const state = fixture(
        builderImports + `export function entry() { ${body} }`,
      );
      await assert.rejects(
        prepareNativeRuntime(
          state.host,
          state.toolchain,
          target,
          stringReadRuntime,
        ),
        (error) =>
          error instanceof GeneratedRuntimeInputError &&
          error.diagnostic?.sourceId === entryUrl.href &&
          error.diagnostic.range.start.line === 2 &&
          message.test(error.message),
      );
    }),
  );
});

test("private string entries refuse lexical loop declarations", async () => {
  const loops = [
    "for (let i = 0; i < 1; ++i) {}",
    "for (const [i] of text) {}",
    "for (let i in text) {}",
    "while (text) { try {} catch ({message}) {} }",
    "while (text) { class Box {} }",
    "do { if (text) { { const i = 0; } } } while (text);",
    "while (text) { switch (text) { default: let i = 0; } }",
    "while (text) { const [i] = text; }",
    "while (text) { let i = 0, j = 1; }",
    "while (text) { function nested() {} }",
  ];
  await Promise.all(
    loops.map(async (loop) => {
      const state = fixture(
        builderImports +
          "export function entry(text) {\n" +
          `  ${loop}\n  return finish();\n}`,
      );
      await assert.rejects(
        prepareNativeRuntime(
          state.host,
          state.toolchain,
          target,
          stringReadRuntime,
        ),
        (error) =>
          error instanceof GeneratedRuntimeInputError &&
          error.diagnostic?.code === "OSEO1001" &&
          error.diagnostic.range.start.line === 3 &&
          /cannot declare lexical bindings in a loop/u.test(error.message),
        loop,
      );
    }),
  );
});

test("private string entries allow var and bindingless catch", async () => {
  const state = fixture(
    builderImports +
      `export function entry(text) {
    const count = text.length;
    for (var i = 0; i < count; ++i) {
      try { append(i); } catch { var caught = true; }
    }
    return finish();
  }`,
  );
  const runtime = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
    stringReadRuntime,
  );
  const source = runtime.assets.at(-1)?.contents ?? "";
  assert.match(source, /oseo_private_string_append_unit\(/u);
  assert.match(source, /oseo_private_string_finish\(/u);
});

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
  assert.ok(
    result.stderr.startsWith(
      `${entryUrl.href}:1:1: error[OSEO3001]: ` +
        "The private runtime entry was refused:",
    ),
    result.stderr,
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

test("an input edited during the build stops it before the link", async () => {
  const state = fixture(entrySource);
  const prepared = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
    privateRuntime,
  );
  state.hooks.onBuild = () => {
    state.files.set(entryUrl.href, `${entrySource}// edited mid-build\n`);
  };
  await assert.rejects(
    runNativeUnits(
      units,
      "main.c",
      state.host,
      state.toolchain,
      "enabled",
      prepared,
      "checked",
      undefined,
      privateRuntime,
    ),
    {
      message: /generated runtime input/u,
      name: "PreparedNativeRuntimeMismatchError",
    },
  );
  const steps = new Set(state.runs.map((run) => run[1]));
  assert.ok(steps.has("build"));
  assert.ok(!steps.has("link"), "the link never starts");
  assert.ok(!state.runs.some((run) => run[0] === "/work/program"));
});

test("generation refuses repeated symbols and unreadable entries", async () => {
  const twice: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      generatedInputs: [entry, { ...entry, name: "runtime_private_other.c" }],
    }),
  };
  const missing: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      generatedInputs: [{ ...entry, url: new URL("file:///missing.ts") }],
    }),
  };
  for (const [runtime, reason] of [
    [twice, /registered twice/u],
    [missing, /could not be read/u],
  ] as const) {
    const state = fixture(entrySource);
    const readTextFile = state.host.readTextFile.bind(state.host);
    const host: CompilerHost = {
      ...state.host,
      readTextFile: async (path) => {
        if (String(path) === "file:///missing.ts") throw new Error("ENOENT");
        return await readTextFile(path);
      },
    };
    // eslint-disable-next-line no-await-in-loop -- Independent fixtures.
    const result = await runNativeUnits(
      units,
      "main.c",
      host,
      state.toolchain,
      "enabled",
      undefined,
      "checked",
      undefined,
      runtime,
    );
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, reason);
    assert.equal(state.plans.length, 0);
  }
});

test("one CLI invocation reads its runtime registration once", async () => {
  const state = fixture(entrySource);
  let calls = 0;
  const shifting: RuntimeInputProvider = {
    getRuntimeInput: () => {
      calls += 1;
      return calls === 1
        ? privateRuntime.getRuntimeInput()
        : defaultComponents.runtime.getRuntimeInput();
    },
  };
  const result = await runNativeCli(
    {
      args: ["run", "/work/main.js"],
      source: "console.log(1);\n",
      version: "0.0.0",
    },
    state.host,
    state.toolchain,
    undefined,
    { runtime: shifting },
  );
  assert.equal(result.stdout, "ran\n");
  assert.equal(calls, 1);
  assert.equal(
    state.plans[0]?.runtimeSourcePaths.at(-1),
    `/work/${entry.name}`,
  );
});

test("a host without file identities refuses imports", async () => {
  const state = fixture(entrySource);
  const { describeFile: _unused, ...withoutIdentity } = state.host;
  const result = await runNativeCli(
    {
      args: ["run", "--module", mainModuleUrl],
      source: 'import "./other.mjs";\n',
      version: "0.0.0",
    },
    withoutIdentity,
    state.toolchain,
    undefined,
    { runtime: privateRuntime },
  );
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /cannot identify files/u);
  assert.equal(state.plans.length, 0);
});

test("a registration mutated mid-invocation does not change it", async () => {
  const state = fixture(entrySource);
  const otherUrl = pathToFileURL(
    join(fixtureRoot, "runtime", "private", "other-entry.ts"),
  ).href;
  state.files.set(
    otherUrl,
    '"use strict";\nfunction entry(left: unknown): unknown { return left; }\n',
  );
  const registered = { ...entry, url: new URL(entryUrl.href) };
  const input = {
    ...defaultComponents.runtime.getRuntimeInput(),
    generatedInputs: [registered],
  };
  const readTextFile = state.host.readTextFile.bind(state.host);
  const host: CompilerHost = {
    ...state.host,
    // The provider's own URL object is repointed while the module graph
    // loads the user import.
    readTextFile: async (path) => {
      if (String(path) === pathToFileURL(otherModulePath).href) {
        registered.url.href = otherUrl;
      }
      return await readTextFile(path);
    },
  };
  const result = await runNativeCli(
    {
      args: ["run", "--module", mainModuleUrl],
      source: 'import "./other.mjs";\n',
      version: "0.0.0",
    },
    host,
    state.toolchain,
    undefined,
    { runtime: { getRuntimeInput: () => input } },
  );
  assert.equal(result.stdout, "ran\n");
  const staged = state.writes.get(`/work/${entry.name}`) ?? "";
  assert.match(staged, /return \+\(left as number\)|oseo_add\(/u);
  assert.doesNotMatch(staged, new RegExp(otherUrl, "u"));
});

function runModule(
  state: ReturnType<typeof fixture>,
  source: string,
  runtime: RuntimeInputProvider,
  host: CompilerHost = state.host,
) {
  return runNativeCli(
    {
      args: ["run", "--module", mainModuleUrl],
      source,
      version: "0.0.0",
    },
    host,
    state.toolchain,
    undefined,
    { runtime },
  );
}

test("user modules cannot import private intrinsics", async () => {
  const state = fixture(stringReadSource);
  const ordinaryRuntime = defaultComponents.runtime;
  for (const runtime of [ordinaryRuntime, stringReadRuntime]) {
    for (const source of [
      'import { codeUnitAt } from "oseo:private/string";',
      'await import("oseo:private/string");',
      'import("oseo:private/string");',
    ]) {
      // eslint-disable-next-line no-await-in-loop -- Ordered import cases.
      const result = await runModule(state, source, runtime);
      assert.equal(result.exitStatus, 1);
      assert.match(
        result.stderr,
        /error\[OSEO1001\]: Module absent from the closed source snapshot/u,
      );
    }
  }
  assert.deepEqual(state.plans, []);
});

test("user modules cannot import any table module", async () => {
  const state = fixture(stringReadSource);
  for (const { id, exports } of privateIntrinsicModules) {
    for (const source of [
      ...Object.keys(exports).map((name) => `import { ${name} } from "${id}";`),
      `import "${id}";`,
      `import * as all from "${id}";`,
      `export * from "${id}";`,
      `await import("${id}");`,
    ]) {
      // eslint-disable-next-line no-await-in-loop -- Ordered import cases.
      const result = await runModule(state, source, stringReadRuntime);
      assert.equal(result.exitStatus, 1, source);
      assert.match(
        result.stderr,
        /error\[OSEO1001\]: Module absent from the closed source snapshot/u,
        source,
      );
    }
  }
  assert.deepEqual(state.plans, []);
});

const ffiRuntimeForUrl = (url: URL): RuntimeInputProvider => ({
  getRuntimeInput: () => ({
    ...defaultComponents.runtime.getRuntimeInput(),
    generatedInputs: [
      {
        kind: "ffi-adapter",
        url,
        moduleIndex: 0,
        name: "internal_ffi_0.c",
        header: "string.h",
        logicalHeader: "string.h",
        trustedEntries: [],
      },
    ],
  }),
});

test("supplied FFI user inputs can have an unused file identity", async () => {
  const state = fixture(entrySource);
  const declaration = new URL("bytes.ffi.d.ts", entryUrl);
  const scriptId = new URL("prelude.js", mainModuleUrl).href;
  const host: CompilerHost = {
    ...state.host,
    describeFile: (path) =>
      path.endsWith("bytes.ffi.d.ts")
        ? state.host.describeFile!(path)
        : Promise.resolve(undefined),
    async readTextFile() {
      throw Object.assign(new Error("missing file"), { code: "ENOENT" });
    },
  };
  const invoke = (
    path: string,
    runtime = ffiRuntimeForUrl(declaration),
    activeHost = host,
    prelude = scriptId,
  ) =>
    runNativeCli(
      {
        args: ["build", "--emit-c", "--module", "--script", prelude, path],
        source: "export {};",
        scriptSource: "0;",
        version: "0.0.0",
      },
      activeHost,
      state.toolchain,
      undefined,
      { runtime },
    );
  const relative = await runNativeCli(
    {
      args: ["build", "--emit-c", "missing-user-input.js"],
      source: "1;",
      version: "0.0.0",
    },
    host,
    state.toolchain,
    undefined,
    { runtime: ffiRuntimeForUrl(declaration) },
  );
  assert.equal(relative.exitStatus, 0, relative.stderr);
  const alias = await invoke("probe:entry.js", ffiRuntimeForUrl(declaration), {
    ...host,
    describeFile: (path) =>
      host.describeFile!(
        path.endsWith("probe:entry.js") ? fileURLToPath(declaration) : path,
      ),
  });
  assert.equal(alias.exitStatus, 1);
  assert.match(alias.stderr, /private runtime entry/u);
  const spelling = "user-dir/../entry.js";
  const rawPathHost: CompilerHost = {
    ...host,
    canonicalizeFile: async (path) =>
      path === spelling ? mainModuleUrl : path,
    describeFile: (path) =>
      host.describeFile!(path === spelling ? fileURLToPath(declaration) : path),
  };
  const runtime = ffiRuntimeForUrl(declaration);
  const primary = await invoke(spelling, runtime, rawPathHost);
  const prelude = await invoke(mainModuleUrl, runtime, rawPathHost, spelling);
  for (const result of [primary, prelude]) {
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /private runtime entry/u);
  }
  const supplied = await invoke(mainModuleUrl);
  assert.equal(supplied.exitStatus, 0, supplied.stderr);
  const denied = await invoke(declaration.href);
  assert.equal(denied.exitStatus, 1);
  assert.match(denied.stderr, /private runtime entry/u);
  const virtual = await invoke(new URL("bytes.ffi.js?v=2", entryUrl).href);
  assert.equal(virtual.exitStatus, 1);
  assert.match(virtual.stderr, /private FFI binding/u);
  const unknown = await invoke(mainModuleUrl, ffiRuntimeForUrl(declaration), {
    ...host,
    async readTextFile() {
      throw new Error("permission denied");
    },
  });
  assert.equal(unknown.exitStatus, 1);
  assert.match(unknown.stderr, /could not be identified/u);
  const invalid = await invoke(mainModuleUrl, ffiRuntimeForUrl(entryUrl));
  assert.equal(invalid.exitStatus, 1);
  assert.match(invalid.stderr, /Invalid FFI declaration URL/u);
  assert.ok(invalid.stderr.includes(entryUrl.href));
});

test("a supplied input with a rounded number is told apart", async () => {
  const declaration = new URL("bytes.ffi.d.ts", entryUrl);
  const prelude = new URL("prelude.js", mainModuleUrl);
  const rounded = Number(0x1234_0000_0001_2345n);
  const entryText = "declare const own: 1;";
  const invoke = (ambiguous: string, diskText: string | undefined) => {
    const state = fixture(entrySource);
    return runNativeCli(
      {
        args: [
          "build",
          "--emit-c",
          "--module",
          "--script",
          prelude.href,
          mainModuleUrl,
        ],
        source: "export {};",
        scriptSource: "0;",
        version: "0.0.0",
      },
      {
        ...state.host,
        describeFile: async (path) => ({
          device: 1,
          inode:
            path === fileURLToPath(declaration) || path === ambiguous
              ? rounded
              : 2,
          realPath: path,
          size: 1,
          modifiedAtMilliseconds: 0,
        }),
        async readTextFile(path) {
          if (path === fileURLToPath(declaration)) return entryText;
          if (path === ambiguous && diskText != null) return diskText;
          throw new Error("permission denied");
        },
      },
      state.toolchain,
      undefined,
      { runtime: ffiRuntimeForUrl(declaration) },
    );
  };
  for (const input of [mainModuleUrl, prelude]) {
    const path = fileURLToPath(input);
    // eslint-disable-next-line no-await-in-loop -- Check each guarded input.
    const distinct = await invoke(path, "0;");
    assert.equal(distinct.exitStatus, 0, distinct.stderr);
    for (const diskText of [entryText, undefined]) {
      // eslint-disable-next-line no-await-in-loop -- Independent examples.
      const shared = await invoke(path, diskText);
      assert.equal(shared.exitStatus, 1);
      assert.match(shared.stderr, /so it cannot be checked/u);
    }
  }
});

test("disk entry and prelude consume only identity-checked text", async () => {
  const state = fixture(entrySource);
  const declaration = new URL("bytes.ffi.d.ts", entryUrl);
  const registered = { device: 1, inode: 1 };
  const allowed = { device: 1, inode: 2 };
  const prelude = new URL("prelude.js", mainModuleUrl).href;
  const runtime = ffiRuntimeForUrl(declaration);
  const checked: string[] = [];
  const checkedHost = (denied?: string): CompilerHost => ({
    ...state.host,
    describeFile: async (path) => ({
      device: 1,
      inode: path.endsWith("bytes.ffi.d.ts") ? 1 : 2,
      realPath: path,
      size: 1,
      modifiedAtMilliseconds: 0,
    }),
    async readTextFile() {
      throw new Error("unexpected pathname read");
    },
    async readIdentifiedTextFile(path, accept) {
      const name = path.endsWith("prelude.js") ? "prelude" : "entry";
      checked.push(name);
      if (!accept(denied === name ? registered : allowed)) return undefined;
      return name === "prelude" ? "0;" : "export {};";
    },
  });
  const invoke = (host: CompilerHost) =>
    runNativeCli(
      {
        args: [
          "build",
          "--emit-c",
          "--module",
          "--script",
          prelude,
          mainModuleUrl,
        ],
        version: "0.0.0",
      },
      host,
      state.toolchain,
      undefined,
      { runtime },
    );
  const result = await invoke(checkedHost());
  assert.equal(result.exitStatus, 0, result.stderr);
  assert.deepEqual(checked, ["entry", "prelude"]);
  // Two NTFS numbers that share a double still name two files.
  const large = 0x1234_0000_0001_2345n;
  const distinct = await invoke({
    ...checkedHost(),
    describeFile: async (path) => ({
      device: 1,
      inode: path.endsWith("bytes.ffi.d.ts") ? large : large + 1n,
      realPath: path,
      size: 1,
      modifiedAtMilliseconds: 0,
    }),
    readIdentifiedTextFile: async (path, accept) => {
      assert.equal(accept({ device: 1, inode: large }), false);
      assert.equal(accept({ device: 1, inode: large + 1n }), true);
      return path.endsWith("prelude.js") ? "0;" : "export {};";
    },
  });
  assert.equal(distinct.exitStatus, 0, distinct.stderr);
  // Deno reports doubles. Different ones still name two files, and equal
  // ones can hide two files, which only different texts tell apart.
  const rounded = Number(large);
  const spelled = (inode: number): CompilerHost => ({
    ...checkedHost(),
    describeFile: async (path) => ({
      device: 1,
      inode: path.endsWith("bytes.ffi.d.ts") ? rounded : inode,
      realPath: path,
      size: 1,
      modifiedAtMilliseconds: 0,
    }),
    readIdentifiedTextFile: async (path, accept) => {
      if (!accept({ device: 1, inode })) return undefined;
      return path.endsWith("prelude.js") ? "0;" : "export {};";
    },
  });
  for (const inode of [2, rounded + 4096]) {
    // eslint-disable-next-line no-await-in-loop -- Independent examples.
    const inexact = await invoke(spelled(inode));
    assert.equal(inexact.exitStatus, 0, inexact.stderr);
  }
  const withEntryText = (text: string): CompilerHost => ({
    ...spelled(rounded),
    async readTextFile(path) {
      assert.equal(path, fileURLToPath(declaration));
      return text;
    },
  });
  const neighbor = await invoke(withEntryText("declare const own: 1;"));
  assert.equal(neighbor.exitStatus, 0, neighbor.stderr);
  // The entry's text equals the main module, then the prelude, and last it
  // cannot be read.
  for (const ambiguous of [
    withEntryText("export {};"),
    withEntryText("\uFEFF\uFEFFexport {};"),
    withEntryText("0;"),
    spelled(rounded),
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Independent examples.
    const shared = await invoke(ambiguous);
    assert.equal(shared.exitStatus, 1);
    assert.match(shared.stderr, /so it cannot be checked/u);
  }
  checked.length = 0;
  const invalidInvocation = await runNativeCli(
    {
      args: ["build", "--emit-c", "--script", prelude, "plain.js"],
      version: "0.0.0",
      source: "0;",
    },
    checkedHost("prelude"),
    state.toolchain,
    undefined,
    { runtime },
  );
  assert.match(invalidInvocation.stderr, /only to a module entry/u);
  assert.deepEqual(checked, []);
  for (const role of ["entry", "prelude"]) {
    // eslint-disable-next-line no-await-in-loop -- Check each guarded input.
    const denied = await invoke(checkedHost(role));
    assert.equal(denied.exitStatus, 1);
    assert.match(denied.stderr, /private runtime entry/u);
  }
  const noIdentity = await invoke({
    ...checkedHost(),
    describeFile: async () => undefined,
  });
  assert.equal(noIdentity.exitStatus, 1);
  assert.match(noIdentity.stderr, /identify/u);
  const invalidRegistration = await invoke({
    ...checkedHost(),
    describeFile: async (path) => ({
      device: 1,
      inode: 0,
      realPath: path,
      size: 1,
      modifiedAtMilliseconds: 0,
    }),
  });
  assert.equal(invalidRegistration.exitStatus, 1);
  assert.match(invalidRegistration.stderr, /identify the private inputs/u);
  let accepted: boolean | undefined;
  const badIdentity = await invoke({
    ...checkedHost(),
    async readIdentifiedTextFile(_path, accept) {
      accepted = accept({ device: 0, inode: 0 });
      return accepted ? "export {};" : undefined;
    },
  });
  assert.equal(accepted, false);
  assert.equal(badIdentity.exitStatus, 1);
  assert.match(badIdentity.stderr, /could not be identified/u);
  const { readIdentifiedTextFile: _unused, ...unverified } = checkedHost();
  const missing = await invoke(unverified);
  assert.equal(missing.exitStatus, 1);
  assert.match(missing.stderr, /identify/u);
});

test("an import with a rounded number is told apart by its text", async () => {
  // NTFS numbers past 2^53, as Deno rounds them.
  const rounded = Number(0x1234_0000_0001_2345n);
  const otherText = "export {};\n";
  const otherModuleUrl = pathToFileURL(otherModulePath).href;
  const importWith = (
    inode: number,
    entryText: string | undefined,
    loadedText: string | null = otherText,
  ) => {
    const state = fixture(entrySource);
    return runModule(state, 'import "./other.mjs";\n', privateRuntime, {
      ...state.host,
      describeFile: async (path) => {
        const described = await state.host.describeFile?.(path);
        if (described == null) return undefined;
        if (path === entryPath) return { ...described, inode: rounded };
        return path === otherModulePath ? { ...described, inode } : described;
      },
      readTextFile: async (path) => {
        if (path === otherModulePath) return otherText;
        if (String(path) === otherModuleUrl) {
          if (loadedText == null) throw new Error("permission denied");
          return loadedText;
        }
        if (path !== entryPath) return await state.host.readTextFile(path);
        if (entryText == null) throw new Error("permission denied");
        return entryText;
      },
    });
  };
  const distinct = await importWith(rounded + 4096, otherText);
  assert.equal(distinct.exitStatus, 0, distinct.stderr);
  const neighbor = await importWith(rounded, entrySource);
  assert.equal(neighbor.exitStatus, 0, neighbor.stderr);
  const unread = await importWith(rounded, entrySource, null);
  assert.equal(unread.exitStatus, 1);
  assert.match(unread.stderr, /The module source could not be read/u);
  // The last file is replaced by the entry before the loader reads it.
  for (const [entryText, loadedText] of [
    [otherText, otherText],
    [undefined, otherText],
    [entrySource, entrySource],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Independent examples.
    const shared = await importWith(rounded, entryText, loadedText);
    assert.equal(shared.exitStatus, 1);
    assert.match(shared.stderr, /so it cannot be checked/u);
  }
});

test("a rounded number is compared with every private entry", async () => {
  const rounded = Number(0x1234_0000_0001_2345n);
  const secondUrl = new URL("second-entry.ts", entryUrl);
  const secondPath = fileURLToPath(secondUrl);
  const secondSource = `${entrySource}// The second entry.\n`;
  const importWith = async (
    loadedText: string,
    secondNumber: number | null = rounded,
  ) => {
    const state = fixture(entrySource);
    let loads = 0;
    const result = await runModule(
      state,
      'import "./other.mjs";\n',
      {
        getRuntimeInput: () => ({
          ...defaultComponents.runtime.getRuntimeInput(),
          generatedInputs: [
            entry,
            {
              ...entry,
              name: "runtime_private_second_entry.c",
              symbol: "oseo_private_entry_second",
              url: secondUrl,
            },
          ],
        }),
      },
      {
        ...state.host,
        describeFile: async (path) => {
          const described = await state.host.describeFile?.(path);
          if (described == null) return undefined;
          if (path === secondPath) {
            return secondNumber == null
              ? undefined
              : { ...described, inode: secondNumber };
          }
          return [entryPath, otherModulePath].includes(path)
            ? { ...described, inode: rounded }
            : described;
        },
        async readTextFile(path) {
          if (String(path) === pathToFileURL(otherModulePath).href) {
            loads += 1;
            return loadedText;
          }
          if (path === entryPath) return entrySource;
          if (path === secondPath || String(path) === secondUrl.href) {
            return secondSource;
          }
          return await state.host.readTextFile(path);
        },
      },
    );
    return { loads, result };
  };
  const { result: distinct } = await importWith("export {};\n");
  assert.equal(distinct.exitStatus, 0, distinct.stderr);
  // The third file is replaced by the second entry, whose number differs,
  // after the guard saw its number. An entry that cannot be identified
  // settles the refusal without a read.
  for (const [text, number, reads] of [
    [entrySource, rounded, 1],
    [secondSource, rounded, 1],
    [secondSource, 3, 1],
    ["export {};\n", null, 0],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Independent examples.
    const { loads, result: shared } = await importWith(text, number);
    assert.equal(shared.exitStatus, 1);
    assert.match(shared.stderr, /so it cannot be checked/u);
    assert.equal(loads, reads);
  }
});

test("duplicate FFI declarations identify the repeated source", async () => {
  const state = fixture(entrySource);
  const repeated = new URL("repeated.ffi.d.ts", entryUrl);
  const first = new URL("first.ffi.d.ts", entryUrl);
  const api = ffiRuntimeForUrl(first).getRuntimeInput();
  const adapter = api.generatedInputs![0]!;
  assert.ok(adapter.kind === "ffi-adapter");
  const runtime = {
    getRuntimeInput: () => ({
      ...api,
      generatedInputs: [
        adapter,
        { ...adapter, url: repeated, name: "internal_ffi_1.c", moduleIndex: 1 },
        { ...adapter, url: repeated, name: "internal_ffi_2.c", moduleIndex: 2 },
      ],
    }),
  };
  // An adapter needs a toolchain that the supported combinations list.
  const toolchain = { ...state.toolchain, adapter: "zig" };
  await assert.rejects(
    prepareNativeRuntime(state.host, toolchain, target, runtime),
    { location: repeated.href, message: /registered twice/u },
  );
});

test("an import whose identity is unknown is refused", async () => {
  const state = fixture(entrySource);
  state.hidden.add(otherModulePath);
  const result = await runModule(
    state,
    'import "./other.mjs";\n',
    privateRuntime,
  );
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /could not be identified/u);
});

test("built-in imports need no file identity", async () => {
  const state = fixture(entrySource);
  const { describeFile: _unused, ...withoutIdentity } = state.host;
  // Generation needs the entry's size, so this run reaches only the graph.
  const result = await runModule(
    state,
    'import process from "node:process";\nconsole.log(process.argv.length);\n',
    privateRuntime,
    withoutIdentity,
  );
  // The graph loaded node:process; the run stopped later, at generation.
  assert.doesNotMatch(result.stderr, /identify files/u);
  assert.match(result.stderr, /cannot describe the private runtime entry/u);
});

test("one source registered twice still admits other imports", async () => {
  const state = fixture(entrySource);
  const twice: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      generatedInputs: [
        entry,
        {
          ...entry,
          name: "runtime_private_again.c",
          symbol: "oseo_private_entry_again",
        },
      ],
    }),
  };
  const result = await runModule(state, 'import "./other.mjs";\n', twice);
  assert.equal(result.stdout, "ran\n");
});

/** A composition a test edits while the invocation is running. */
interface MutableComposition {
  runtime?: RuntimeInputProvider;
}

test("a composition changed mid-invocation keeps its runtime", async () => {
  const state = fixture(entrySource);
  const composition: MutableComposition = {
    runtime: privateRuntime,
  };
  const host: CompilerHost = {
    ...state.host,
    makeTemporaryDirectory: async (prefix) => {
      delete composition.runtime;
      return await state.host.makeTemporaryDirectory(prefix);
    },
  };
  const result = await runNativeCli(
    {
      args: ["run", "/work/main.js"],
      source: "console.log(1);\n",
      version: "0.0.0",
    },
    host,
    state.toolchain,
    undefined,
    composition,
  );
  assert.equal(result.stdout, "ran\n");
  assert.equal(
    state.plans[0]?.runtimeSourcePaths.at(-1),
    `/work/${entry.name}`,
  );
});

test("a unit renamed after validation keeps its validated name", async () => {
  const state = fixture(entrySource);
  const registered = { ...entry };
  const input = {
    ...defaultComponents.runtime.getRuntimeInput(),
    generatedInputs: [registered],
  };
  const host: CompilerHost = {
    ...state.host,
    captureEnvironment: async (policy) => {
      registered.name = "renamed.c";
      return await state.host.captureEnvironment?.(policy);
    },
  };
  const result = await runNativeUnits(
    units,
    "main.c",
    host,
    state.toolchain,
    "enabled",
    undefined,
    "checked",
    undefined,
    { getRuntimeInput: () => input },
  );
  assert.equal(result.stdout, "ran\n");
  assert.ok(state.writes.has(`/work/${entry.name}`));
  assert.ok(!state.writes.has("/work/renamed.c"));
});

test("a size-only edit, such as a stripped BOM, changes the key", async () => {
  const state = fixture(entrySource);
  const path = entryPath;
  state.sizes.set(path, entrySource.length);
  const before = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
    privateRuntime,
  );
  state.sizes.set(path, entrySource.length + 3);
  const after = await prepareNativeRuntime(
    state.host,
    state.toolchain,
    target,
    privateRuntime,
  );
  assert.notEqual(after.archiveKey, before.archiveKey);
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
});

test("generated inputs must be local files", async () => {
  const state = fixture(entrySource);
  const remote: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      generatedInputs: [
        { ...entry, url: new URL("https://example.com/entry.ts") },
      ],
    }),
  };
  const result = await runNativeUnits(
    units,
    "main.c",
    state.host,
    state.toolchain,
    "enabled",
    undefined,
    "checked",
    undefined,
    remote,
  );
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /must be a local file/u);
});

test("an entry URL with no local path is reported, not thrown", async () => {
  const state = fixture(entrySource);
  const elsewhere: RuntimeInputProvider = {
    getRuntimeInput: () => ({
      ...defaultComponents.runtime.getRuntimeInput(),
      // An encoded slash has no local path on any platform.
      generatedInputs: [
        { ...entry, url: new URL("file:///oseo-fixture/a%2Fb.ts") },
      ],
    }),
  };
  const emitted = await runNativeCli(
    {
      args: ["build", "--emit-c", "--module", mainModuleUrl],
      source: "export const ok = 42;\n",
      version: "0.0.0",
    },
    state.host,
    state.toolchain,
    undefined,
    { runtime: elsewhere },
  );
  assert.equal(emitted.exitStatus, 0);
  const imported = await runModule(state, 'import "./other.mjs";\n', elsewhere);
  assert.equal(imported.exitStatus, 1);
  assert.match(imported.stderr, /could not be identified/u);
  const ran = await runModule(state, "export const ok = 42;\n", elsewhere);
  assert.equal(ran.exitStatus, 1);
  assert.match(ran.stderr, /private runtime entry could not be read/u);
});
