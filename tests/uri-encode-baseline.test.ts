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
import { readFile } from "node:fs/promises";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { cBackend } from "../packages/backend-c/src/index.ts";
import {
  compileSource,
  describeTarget,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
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

test(
  "Encode errors come from the called function's realm",
  { skip },
  async () => {
    const native = await observe(["--test262-host", fixture("realm.js")]);
    assert.equal(native.exitStatus, 0, native.stderr);
    assert.equal(
      native.stdout,
      "foreign URIError true true\n" +
        "foreign TypeError true true\n" +
        "identity true true\n",
    );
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
        t.diagnostic(`C / ${nativeBuildConfiguration} / ${target.name}`);
        t.diagnostic(compilerInvocation.at(-1) ?? "");
      },
    );
  },
);
