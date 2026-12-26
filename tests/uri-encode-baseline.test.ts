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

/*
 * The C baseline for the URI Encode unit of PLAN-RUNTIME-MIGRATION.md:
 * public encodeURI and encodeURIComponent behavior that a replacement must
 * preserve, recorded in docs/evidence/uri-encode-c-baseline/.
 */

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cBackend } from "../packages/backend-c/src/index.ts";
import { prepareNativeRuntime } from "../packages/cli/src/index.ts";
import {
  compileSource,
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import type { RuntimeInputProvider } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { babelFrontend } from "../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { withNativeFixture } from "../packages/testkit/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const host = process.versions.deno ? createDenoHost() : createNodeHost();

function fixture(name: string): string {
  return fileURLToPath(
    new URL(`fixtures/uri-encode-baseline/${name}`, import.meta.url),
  );
}

/**
 * Runs one fixture natively, with collection at every safepoint unless
 * `forced` is false.
 */
async function observe(args: readonly string[], forced = true) {
  return await runNativeCli(
    {
      args: ["run", ...args],
      execution: {
        // The runtime forces collection whenever the variable is present.
        environment: {
          variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
        },
      },
      version: "0.2.0",
    },
    host,
  );
}

test("public Encode matches Node.js and Deno", { skip }, async () => {
  const path = fixture("behavior.js");
  const outputs: string[] = [];
  for (const [command, args] of [
    ["node", [path]],
    ["deno", ["run", "--quiet", path]],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Keep reference runs serial.
    const observed = await host.run({ command, args, cwd: process.cwd() });
    assert.equal(observed.exitStatus, 0, observed.stderr);
    outputs.push(observed.stdout);
  }
  assert.equal(outputs[1], outputs[0]);
  for (const forced of [true, false]) {
    for (const policy of [[], ["--no-specialization"]]) {
      // eslint-disable-next-line no-await-in-loop -- Keep native builds serial.
      const native = await observe([...policy, path], forced);
      assert.equal(native.exitStatus, 0, native.stderr);
      assert.equal(native.stdout, outputs[0], `${forced} ${policy.join(" ")}`);
    }
  }
});

const realmOutput =
  "foreign URIError true true\n" +
  "foreign TypeError true true\nidentity true true\n";

test(
  "Encode errors come from the called function's realm",
  { skip },
  async () => {
    const native = await observe(["--test262-host", fixture("realm.js")]);
    assert.equal(native.exitStatus, 0, native.stderr);
    assert.equal(native.stdout, realmOutput);
  },
);

/** Compile the same hook for native execution and cross-link inspection. */
async function resourceFixture() {
  const [source, driver] = await Promise.all([
    readFile(fixture("hook.js"), "utf8"),
    readFile(fixture("resource.c"), "utf8"),
  ]);
  const compiled = compileSource(babelFrontend, {
    source,
    sourceId: "hook.js",
  });
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
  return {
    backend: {
      emit(input: NonNullable<typeof compiled.mir>) {
        const emitted = cBackend.emit(input);
        assert.equal(emitted.compilationUnits, undefined);
        return {
          ...emitted,
          source: `${driver}\n${emitted.source}`,
        };
      },
    },
    input: compiled.mir,
    host,
    toolchain: nativeToolchain,
    runtime: cRuntimeProvider,
  };
}

const successfulHook =
  "hook entered\nnested Encode returned %20%2F\n%2520%252F";

test(
  "public Encode observes combined call depth and frame-slot limits",
  { skip },
  async (t) => {
    assert.ok(nativeTarget != null);
    const options = await resourceFixture();
    await withNativeFixture(
      { ...options, operation: "compile", target: nativeTarget },
      async ({ compilerInvocation, executablePath }) => {
        t.diagnostic(`C / ${nativeBuildConfiguration} / ${nativeTarget.name}`);
        t.diagnostic(compilerInvocation.at(-1) ?? "");
        for (const forced of [true, false]) {
          const gc = forced ? "every safepoint" : "ordinary";
          // eslint-disable-next-line no-await-in-loop -- One binary, two runs.
          const result = await host.run({
            command: executablePath,
            args: [],
            cwd: process.cwd(),
            environment: {
              variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
            },
          });
          assert.equal(result.exitStatus, 0, `${gc}: ${result.stderr}`);
          const charge = /^hook charge [1-9]\d*$/mu.exec(result.stdout)?.[0];
          assert.ok(charge, `${gc}: a roomy run measures one hook charge`);
          t.diagnostic(`${gc} GC, ${charge}`);
          assert.equal(
            result.stdout,
            [
              "primitive smoke and combined limits passed",
              "roomy",
              successfulHook,
              charge,
              "ordinary H-1",
              "ordinary H",
              successfulHook,
              "ordinary H+1",
              successfulHook,
              "253/H",
              successfulHook,
              "254/H",
              "hook entered",
              "255/H-1",
              "256/H-1",
              "",
            ].join("\n"),
            gc,
          );
          assert.equal(
            result.stderr,
            "hook.js:11:18: error[OSEO2001]: " +
              "Maximum active native frame budget exceeded.\n" +
              "hook.js:6:23: error[OSEO2001]: Maximum call depth exceeded.\n" +
              "hook.js:11:18: error[OSEO2001]: Maximum call depth exceeded.\n" +
              "hook.js:11:18: error[OSEO2001]: Maximum call depth exceeded.\n",
            gc,
          );
        }
      },
    );
  },
);

test(
  "public Encode resource fixture links as static Linux AArch64",
  {
    skip:
      nativeTarget == null || hostCcLane
        ? "requires a supported native host"
        : false,
  },
  async (t) => {
    const options = await resourceFixture();
    const target = describeTarget("linux-aarch64-musl");
    await withNativeFixture(
      { ...options, operation: "compile", target },
      async ({ compilerInvocation, executablePath }) => {
        await assertStaticAarch64(executablePath);
        t.diagnostic(`C / ${nativeBuildConfiguration} / ${target.name}`);
        t.diagnostic(compilerInvocation.at(-1) ?? "");
      },
    );
  },
);

async function assertStaticAarch64(executablePath: string) {
  const bytes = await readFile(executablePath);
  assert.equal(bytes.subarray(0, 6).toString("hex"), "7f454c460201");
  assert.equal(bytes.readUInt16LE(18), 183, "EM_AARCH64");
  const headerOffset = Number(bytes.readBigUInt64LE(32));
  const headerSize = bytes.readUInt16LE(54);
  const headerCount = bytes.readUInt16LE(56);
  assert.ok(headerCount > 0);
  for (let index = 0; index < headerCount; index++) {
    assert.notEqual(
      bytes.readUInt32LE(headerOffset + index * headerSize),
      3,
      "PT_INTERP",
    );
  }
}

/** Put a validated private asset at a distinct location for preparation. */
async function replaceAsset(
  provider: RuntimeInputProvider,
  directory: URL,
  name: string,
  kind: "header" | "source",
  before: string,
  after: string,
): Promise<RuntimeInputProvider> {
  const original = provider.getRuntimeInput();
  const [asset, ...duplicates] = original.assets.filter((a) => a.name === name);
  assert.equal(duplicates.length, 0, name);
  assert.equal(asset?.kind, kind, name);
  const contents = await readFile(asset.url, "utf8");
  assert.equal(contents.split(before).length, 2, name);
  const url = new URL(name, directory);
  await writeFile(url, contents.replace(before, after));
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: original.assets.map((a) =>
        a === asset ? { name, kind, url } : a,
      ),
    }),
  };
}

const stringLimit = "#define OSEO_MAX_STRING_LENGTH ((size_t)536870888u)\n";
const shortLimit = "#define OSEO_MAX_STRING_LENGTH ((size_t)256u)\n";

function shortStringRuntime(directory: URL) {
  return replaceAsset(
    cRuntimeProvider,
    directory,
    "runtime_internal.h",
    "header",
    stringLimit,
    shortLimit,
  );
}

test("private String cap separates prepared C archives", { skip }, async () => {
  assert.ok(nativeTarget != null);
  const path = await host.makeTemporaryDirectory("oseo-uri-cap-");
  try {
    const directory = pathToFileURL(`${path}/`);
    const runtime = await shortStringRuntime(directory);
    const ordinary = await prepareNativeRuntime(
      host,
      nativeToolchain,
      nativeTarget,
      cRuntimeProvider,
    );
    const capped = await prepareNativeRuntime(
      host,
      nativeToolchain,
      nativeTarget,
      runtime,
    );
    assert.equal(ordinary.runtimeAbiVersion, capped.runtimeAbiVersion);
    assert.deepEqual(
      capped.assets.map(({ name, kind, contents }) => ({
        name,
        kind,
        contents,
      })),
      ordinary.assets.map(({ name, kind, contents }) => ({
        name,
        kind,
        contents:
          name === "runtime_internal.h"
            ? contents.replace(stringLimit, shortLimit)
            : contents,
      })),
    );
    assert.notEqual(ordinary.assetDigest, capped.assetDigest);
    assert.notEqual(ordinary.archiveKey, capped.archiveKey);

    const entry = new URL("prepared-cap.js", directory);
    const realm = await readFile(fixture("realm.js"), "utf8");
    await writeFile(
      entry,
      `${realm}
const capPrefix = "A".repeat(253);
console.log(encodeURI(capPrefix + " ").length);
try {
  encodeURI(capPrefix + "A ");
  throw new Error("Encode used the ordinary String limit");
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
  console.log(error.name);
}
`,
    );
    const request = {
      args: ["run", "--test262-host", fileURLToPath(entry)],
      // Process startup imports environment strings under the private cap.
      execution: { environment: { variables: {} } },
      version: "0.2.0",
    };
    const mismatch = {
      name: "PreparedNativeRuntimeMismatchError",
      message: /different runtime asset set/u,
    };
    await assert.rejects(
      runNativeCli(request, host, undefined, undefined, {
        runtime,
        preparedRuntime: ordinary,
      }),
      mismatch,
    );
    await assert.rejects(
      runNativeCli(request, host, undefined, undefined, {
        runtime: cRuntimeProvider,
        preparedRuntime: capped,
      }),
      mismatch,
    );
    const boot = await runNativeCli(request, host, undefined, undefined, {
      runtime,
      preparedRuntime: capped,
    });
    assert.equal(boot.exitStatus, 0, boot.stderr);
    assert.equal(boot.stderr, "");
    assert.equal(boot.stdout, realmOutput + "256\nRangeError\n");
  } finally {
    await host.remove(path);
  }
});

const errorFactory = `OseoResult oseo_internal_throw_error(
    OseoContext *context,
    OseoErrorKind kind,
    const char *message
) {
`;

/** Compile the public-call fixture with a trace at the C factory boundary. */
async function errorFixture(directory: URL) {
  const cap = await shortStringRuntime(directory);
  const runtime = await replaceAsset(
    cap,
    directory,
    "runtime_error.c",
    "source",
    errorFactory,
    "void uri_test_observe_error_creation(\n" +
      "    const OseoContext *context, OseoErrorKind kind\n" +
      ");\n\n" +
      errorFactory +
      "    uri_test_observe_error_creation(context, kind);\n",
  );
  const [realm, errors, trace] = await Promise.all([
    readFile(fixture("realm.js"), "utf8"),
    readFile(fixture("errors.js"), "utf8"),
    readFile(fixture("error-trace.c"), "utf8"),
  ]);
  const compiled = compileSource(
    babelFrontend,
    { source: `${realm}\n${errors}`, sourceId: "uri-errors.js" },
    { test262Host: true },
  );
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir != null);
  return {
    backend: {
      emit(input: NonNullable<typeof compiled.mir>) {
        const emitted = cBackend.emit(input);
        return { ...emitted, source: `${trace}\n${emitted.source}` };
      },
    },
    input: compiled.mir,
    host,
    toolchain: nativeToolchain,
    runtime,
  };
}

test(
  "private String cap preserves public Encode errors",
  { skip },
  async (t) => {
    assert.ok(nativeTarget != null);
    const path = await host.makeTemporaryDirectory("oseo-uri-trace-");
    try {
      const options = await errorFixture(pathToFileURL(`${path}/`));
      await withNativeFixture(
        { ...options, operation: "compile", target: nativeTarget },
        async ({ compilerInvocation, executablePath }) => {
          t.diagnostic(
            `C / ${nativeBuildConfiguration} / ${nativeTarget.name}`,
          );
          t.diagnostic(compilerInvocation.at(-1) ?? "");
          for (const forced of [true, false]) {
            const gc = forced ? "every safepoint" : "ordinary";
            // eslint-disable-next-line no-await-in-loop -- Reuse one binary.
            const result = await host.run({
              command: executablePath,
              args: [],
              cwd: process.cwd(),
              environment: {
                variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
              },
            });
            assert.equal(result.exitStatus, 0, `${gc}: ${result.stderr}`);
            assert.equal(result.stderr, "", gc);
            assert.equal(
              result.stdout,
              realmOutput + "private cap 256 passed\n",
              gc,
            );
          }
        },
      );
      if (!hostCcLane) {
        const target = describeTarget("linux-aarch64-musl");
        await withNativeFixture(
          { ...options, operation: "compile", target },
          async ({ compilerInvocation, executablePath }) => {
            await assertStaticAarch64(executablePath);
            t.diagnostic(`C / ${nativeBuildConfiguration} / ${target.name}`);
            t.diagnostic(compilerInvocation.at(-1) ?? "");
          },
        );
      }
    } finally {
      await host.remove(path);
    }
  },
);
