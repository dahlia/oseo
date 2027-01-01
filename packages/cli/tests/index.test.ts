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
  NativeBuildInput,
  NativeToolchain,
} from "@oseo/compiler";
import { cRuntimeProvider } from "@oseo/runtime-c";

import { describeTarget } from "@oseo/compiler";
import type { FileFingerprint } from "@oseo/compiler";

import {
  parseCliRequest,
  PreparedNativeRuntimeMismatchError,
  prepareNativeRuntime,
  runCli,
  runNativeCli,
  runNativeUnits,
  verifyPreparedNativeRuntime,
} from "../src/index.ts";
import type { PreparedNativeRuntime } from "../src/index.ts";
import { cliMetadata } from "../src/program-metadata.ts";

test("CLI metadata uses structured URLs", () => {
  for (const [metadata, href] of [
    [cliMetadata.author, "https://hongminhee.org/"],
    [cliMetadata.bugs, "https://github.com/dahlia/oseo/issues"],
    [cliMetadata.footer, "https://www.gnu.org/licenses/gpl-3.0.html"],
  ] as const) {
    assert.ok(metadata);
    assert.deepEqual(
      metadata
        .filter((term) => term.type === "url")
        .map((term) => term.url.href),
      [href],
    );
  }
});

test("embedded CLI shows the FFI status and license in help", () => {
  const version = "1.2.3";
  for (const args of [["--help"], ["run", "--help"], ["build", "--help"]]) {
    const parsed = parseCliRequest({ args, version });
    assert.equal(parsed.kind, "result");
    assert.equal(parsed.value.exitStatus, 0);
    assert.equal(parsed.value.stderr, "");
    const output = parsed.value.stdout;
    assert.match(output, /Root-project FFI is experimental\.$/mu);
    assert.match(output, /^ +--ffi FILE .*\(experimental\)\.$/mu);
    assert.match(output, /Copyright \(C\) 2026 Hong Minhee/u);
    assert.match(output, /ABSOLUTELY NO WARRANTY/u);
    assert.match(output, /GNU GPL, version 3 or later/u);
    assert.match(
      output,
      /<https:\/\/www\.gnu\.org\/licenses\/gpl-3\.0\.html>/u,
    );
    const footer = output.slice(output.indexOf("Copyright")).trimEnd();
    assert.ok(footer.split("\n").every((line) => line.length <= 80));
    if (args.length === 1) {
      assert.match(output, /subset of JavaScript and TypeScript/u);
      assert.match(output, /Hong Minhee <https:\/\/hongminhee\.org\/>/u);
      assert.ok(output.includes("<https://github.com/dahlia/oseo/issues>"));
    }
  }

  assert.deepEqual(parseCliRequest({ args: ["--version"], version }), {
    kind: "result",
    value: { exitStatus: 0, stdout: "1.2.3\n", stderr: "" },
  });
});

test("an embedded CLI refuses --ffi before reading the manifest", () => {
  for (const command of [[], ["run"], ["build", "--emit-c"]]) {
    const request = {
      args: [...command, "--ffi", "ffi.json", "entry.ts"],
      version: "1.2.3",
    };
    const parsed = parseCliRequest(request);
    assert.equal(parsed.kind, "invoke");
    assert.equal(parsed.value.ffi, "ffi.json");
    const result = runCli(request);
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /OSEO3002.*--ffi.*experimental.*not enable/u);
    assert.equal(result.stdout, "");
  }
});

test("prints deterministic MIR and C for accepted source", () => {
  const help = runCli({ args: ["--help"], version: "0.0.0" });
  const buildHelp = runCli({ args: ["build", "--help"], version: "0.0.0" });
  assert.ok(buildHelp.stdout.includes("--emit-c"));
  assert.ok(buildHelp.stdout.includes("--dump-mir"));
  assert.ok(help.stdout.includes("--no-specialization"));
  assert.ok(help.stdout.includes("--no-runtime-archive-reuse"));
  assert.ok(help.stdout.includes("--target"));
  const mir = runCli({
    args: ["build", "--dump-mir", "fixture.ts"],
    source: "console.log(42);",
    sourceId: "fixture.ts",
    version: "0.0.0",
  });
  assert.equal(mir.exitStatus, 0);
  assert.match(mir.stdout, /safepoint console_log/u);
  const emitted = runCli({
    args: ["build", "--emit-c", "fixture.ts"],
    source: "console.log(42);",
    sourceId: "fixture.ts",
    version: "0.0.0",
  });
  assert.equal(emitted.exitStatus, 0);
  assert.match(emitted.stdout, /oseo_console_log/u);
});

test("composes the pinned Unicode property resolver", () => {
  const accepted = runCli({
    args: ["build", "--dump-mir", "fixture.ts"],
    source: "const value = /\\p{sc=Grek}/u;",
    sourceId: "fixture.ts",
    version: "0.0.0",
  });
  assert.equal(accepted.exitStatus, 0);
  assert.equal(accepted.stderr, "");
  assert.match(accepted.stdout, /regexp-literal/u);

  const rejected = runCli({
    args: ["build", "--dump-mir", "fixture.ts"],
    source: "const value = /\\p{Latin}/u;",
    sourceId: "fixture.ts",
    version: "0.0.0",
  });
  assert.equal(rejected.exitStatus, 1);
  assert.match(rejected.stderr, /OSEO0001/u);
  assert.match(rejected.stderr, /Unicode property is not defined/u);
});

test("composes the pinned resolver for module sources", async () => {
  const host: CompilerHost = {
    canonicalizeFile() {
      return Promise.resolve("file:///work/entry.mjs");
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile() {
      return Promise.reject(new Error("unexpected read"));
    },
    remove() {
      return Promise.reject(new Error("unexpected remove"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/entry.mjs"],
      source: "export default /\\p{sc=Grek}/u;",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /regexp-literal/u);
});

test("passes an explicit generic-only policy through CLI orchestration", () => {
  const source =
    "function add(left: number, right: number) { " +
    "return left + right; } add(1, 2);";
  const enabled = runCli({
    args: ["build", "--dump-mir", "fixture.ts"],
    source,
    version: "0.0.0",
  });
  const disabled = runCli({
    args: ["build", "--no-specialization", "--dump-mir", "fixture.ts"],
    source,
    version: "0.0.0",
  });
  assert.match(enabled.stdout, /guard-smi/u);
  assert.doesNotMatch(disabled.stdout, /guard-smi/u);
  assert.match(disabled.stdout, /specialization disabled/u);
});

test("rejects invalid command-line shapes before compilation", () => {
  const unknown = runCli({
    args: ["--unknown", "fixture.ts"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(unknown.exitStatus, 1);
  assert.match(unknown.stderr, /--unknown/u);

  const missingSource = runCli({
    args: ["build", "--dump-mir"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(missingSource.exitStatus, 1);
  assert.match(missingSource.stderr, /SOURCE/u);

  const conflictingModes = runCli({
    args: ["build", "--dump-mir", "--emit-c", "fixture.ts"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(conflictingModes.exitStatus, 1);
  assert.match(conflictingModes.stderr, /--emit-c/u);

  const duplicateMode = runCli({
    args: ["build", "--dump-mir", "--dump-mir", "fixture.ts"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(duplicateMode.exitStatus, 1);
  assert.match(duplicateMode.stderr, /cannot be used multiple times/u);

  const invalidTarget = runCli({
    args: ["--target", "unknown", "fixture.ts"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(invalidTarget.exitStatus, 1);
  assert.match(invalidTarget.stderr, /unknown/u);

  const externalTarget = runCli({
    args: ["--target", "aarch64-macos", "fixture.ts"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(externalTarget.exitStatus, 1);
  assert.match(externalTarget.stderr, /aarch64-macos/u);
});

test("rejects target selection for host-neutral output", () => {
  const result = runCli({
    args: ["build", "--target", "macos-aarch64", "--emit-c", "fixture.ts"],
    source: "console.log(42);",
    version: "0.0.0",
  });
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /native output/u);
});

test("rejects unsupported target-host pairs before building", async () => {
  const cases = [
    {
      architecture: "x86_64",
      operatingSystem: "linux",
      target: "macos-aarch64",
    },
    {
      architecture: "aarch64",
      operatingSystem: "linux",
      target: "linux-aarch64-musl",
    },
  ] as const;
  await Promise.all(
    cases.map(async (fixture) => {
      let temporaryDirectoryRequested = false;
      const host: CompilerHost = {
        executionHost: fixture,
        makeTemporaryDirectory() {
          temporaryDirectoryRequested = true;
          return Promise.reject(new Error("unexpected temporary directory"));
        },
        readTextFile() {
          return Promise.reject(new Error("unexpected read"));
        },
        remove() {
          return Promise.reject(new Error("unexpected cleanup"));
        },
        run() {
          return Promise.reject(new Error("unexpected process"));
        },
        writeTextFile() {
          return Promise.reject(new Error("unexpected write"));
        },
      };
      const result = await runNativeCli(
        {
          args: ["--target", fixture.target, "fixture.ts"],
          source: "console.log(42);",
          version: "0.0.0",
        },
        host,
      );
      assert.equal(result.exitStatus, 1);
      assert.match(
        result.stderr,
        new RegExp(
          `cannot execute on ${fixture.operatingSystem}/` +
            fixture.architecture,
          "u",
        ),
      );
      assert.ok(!temporaryDirectoryRequested);
    }),
  );
});

test("accepts mode options on either side of the source argument", () => {
  for (const args of [
    ["build", "--dump-mir", "fixture.ts"],
    ["build", "fixture.ts", "--dump-mir"],
  ]) {
    const result = runCli({
      args,
      source: "console.log(42);",
      version: "0.0.0",
    });
    assert.equal(result.exitStatus, 0);
    assert.match(result.stdout, /safepoint console_log/u);
  }
});

test("separates the source path from its diagnostic identifier", async () => {
  let readPath: string | URL | undefined;
  const host: CompilerHost = {
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile(path) {
      readPath = path;
      // ADR 0016 keeps the Function constructor outside the profile, so
      // the source still ends in a source-located compile diagnostic.
      return Promise.resolve("Function(1);");
    },
    remove() {
      return Promise.reject(new Error("unexpected cleanup"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/tmp/input.ts"],
      sourceId: "display.ts",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(readPath, "/tmp/input.ts");
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /^display\.ts:/u);
});

test("reads a file URL entry as a URL", async () => {
  let readPath: string | URL | undefined;
  const host: CompilerHost = {
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile(path) {
      readPath = path;
      return Promise.resolve("console.log(42);");
    },
    remove() {
      return Promise.reject(new Error("unexpected cleanup"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "file:///work/input.ts"],
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 0);
  assert.ok(readPath instanceof URL);
  assert.equal(readPath.href, "file:///work/input.ts");
});

test("loads and lowers a closed file module graph", async () => {
  const reads: string[] = [];
  const host: CompilerHost = {
    canonicalizeFile() {
      return Promise.resolve("file:///work/entry.js");
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile(path) {
      reads.push(String(path));
      if (String(path) === "file:///work/values.js") {
        return Promise.resolve("export let answer = 42;");
      }
      return Promise.reject(new Error("unexpected module"));
    },
    remove() {
      return Promise.reject(new Error("unexpected cleanup"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/entry.js"],
      source:
        'import * as values from "./values.js"; ' +
        "console.log(values.answer);",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 0);
  assert.deepEqual(reads, ["file:///work/values.js"]);
  assert.match(result.stdout, /module-namespace-create 1 live exports/u);
  assert.match(result.stdout, /property-get generic/u);
});

test("locates unreadable dependencies at their import sites", async () => {
  const host: CompilerHost = {
    canonicalizeFile() {
      return Promise.resolve("file:///work/entry.js");
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile() {
      return Promise.reject(new Error("missing dependency"));
    },
    remove() {
      return Promise.reject(new Error("unexpected cleanup"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/entry.js"],
      source: 'console.log("before");\nimport "./missing.js";',
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 1);
  assert.match(
    result.stderr,
    /file:\/\/\/work\/entry\.js:2:\d+: error\[OSEO3001\]/u,
  );
  assert.doesNotMatch(result.stderr, /missing\.js:1:1/u);
});

test("forces the module goal symbol with --module", async () => {
  const host: CompilerHost = {
    canonicalizeFile() {
      return Promise.resolve("file:///work/entry.js");
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile() {
      return Promise.reject(new Error("unexpected read"));
    },
    remove() {
      return Promise.reject(new Error("unexpected remove"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const ambiguous = "await (0);";
  const asModule = await runNativeCli(
    {
      args: ["build", "--dump-mir", "--module", "/work/entry.js"],
      source: ambiguous,
      version: "0.0.0",
    },
    host,
  );
  assert.equal(asModule.exitStatus, 0, asModule.stderr);
  assert.match(asModule.stdout, /async function .*\*module:/u);
  assert.match(asModule.stdout, /generator-await/u);
  const asScript = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/entry.js"],
      source: ambiguous,
      version: "0.0.0",
    },
    host,
  );
  assert.doesNotMatch(asScript.stdout, /generator-await/u);
  const strictModule = await runNativeCli(
    {
      args: ["build", "--dump-mir", "--module", "/work/entry.js"],
      source: "function duplicate(parameter, parameter) {}",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(strictModule.exitStatus, 1);
  assert.match(strictModule.stderr, /error\[OSEO0001\]/u);
});

test("evaluates a --script Script before the module graph", async () => {
  const reads: string[] = [];
  const host: CompilerHost = {
    canonicalizeFile() {
      return Promise.resolve("file:///work/entry.js");
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile(path) {
      reads.push(String(path));
      return path === "/work/prelude.js"
        ? Promise.resolve("function check() {}\nlet lexical = 1;")
        : Promise.reject(new Error("unexpected read"));
    },
    remove() {
      return Promise.reject(new Error("unexpected remove"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const fromFile = await runNativeCli(
    {
      args: [
        "build",
        "--dump-mir",
        "--module",
        "--script",
        "/work/prelude.js",
        "e.js",
      ],
      source: "check(lexical);",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(fromFile.exitStatus, 0, fromFile.stderr);
  assert.deepEqual(reads, ["/work/prelude.js"]);
  assert.match(fromFile.stdout, /global-object %b\d+ check @1:1-1:20/u);
  assert.match(fromFile.stdout, /global-lexical lexical @2:5-2:16/u);
  // The module reads both names as the Script's bindings.
  assert.match(fromFile.stdout, /read check @1:1-1:6/u);
  assert.match(fromFile.stdout, /read lexical @1:7-1:14/u);
  // Without the Script, the module's own read is an unresolved global.
  const withoutScript = await runNativeCli(
    {
      args: ["build", "--dump-mir", "--module", "e.js"],
      source: "check(lexical);",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(withoutScript.exitStatus, 0, withoutScript.stderr);
  assert.doesNotMatch(withoutScript.stdout, /global-object/u);
  const inMemory = await runNativeCli(
    {
      args: [
        "build",
        "--dump-mir",
        "--module",
        "--script",
        "harness.js",
        "e.js",
      ],
      scriptSource: "var 1;",
      source: "export {};",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(inMemory.exitStatus, 1);
  assert.match(inMemory.stderr, /^harness\.js:1:5: error\[OSEO0001\]/u);
  assert.deepEqual(reads, ["/work/prelude.js"]);
  const unreadable = await runNativeCli(
    {
      args: [
        "build",
        "--dump-mir",
        "--module",
        "--script",
        "/work/absent.js",
        "e.js",
      ],
      source: "export {};",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(unreadable.exitStatus, 1);
  assert.match(unreadable.stderr, /The Script file could not be read/u);
  const scriptEntry = await runNativeCli(
    {
      args: ["build", "--dump-mir", "--script", "/work/prelude.js", "e.js"],
      source: "check();",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(scriptEntry.exitStatus, 1);
  assert.match(scriptEntry.stderr, /applies only to a module entry/u);
  const synchronous = runCli({
    args: ["--script", "prelude.js", "entry.js"],
    source: "check();",
    sourceId: "entry.js",
    version: "0.0.0",
  });
  assert.equal(synchronous.exitStatus, 1);
  assert.match(synchronous.stderr, /applies only to a module entry/u);
});

test("keeps --module outside the synchronous CLI surface", () => {
  const result = runCli({
    args: ["--module", "entry.js"],
    source: "await (0);",
    sourceId: "entry.js",
    version: "0.0.0",
  });
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /asynchronous CLI host workflow/u);
});

test("recognizes top-level await without module declarations", async () => {
  const host: CompilerHost = {
    canonicalizeFile() {
      return Promise.resolve("file:///work/await.js");
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile() {
      return Promise.reject(new Error("unexpected read"));
    },
    remove() {
      return Promise.reject(new Error("unexpected remove"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/await.js"],
      source: "await Promise.resolve(1);",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 0);
  assert.match(result.stdout, /async function .*\*module:/u);
  assert.match(result.stdout, /generator-await/u);
});

test("preserves module parsing for plain module entries", async () => {
  const host: CompilerHost = {
    canonicalizeFile(path) {
      return Promise.resolve(new URL(String(path), "file:///work/").href);
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile() {
      return Promise.reject(new Error("unexpected read"));
    },
    remove() {
      return Promise.reject(new Error("unexpected remove"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const source = "function duplicate(parameter, parameter) {}";
  const moduleResults = await Promise.all(
    [
      "entry.mjs",
      "C:\\work\\entry.mjs",
      "file:///work/entry.mjs",
      "entry.mts",
      "C:\\work\\entry.mts",
      "file:///work/entry.mts",
      "file:///work/entry%2Emjs",
      "file:///work/entry%2Emts",
    ].map((sourcePath) =>
      runNativeCli(
        {
          args: ["build", "--dump-mir", sourcePath],
          source,
          version: "0.0.0",
        },
        host,
      ),
    ),
  );
  for (const result of moduleResults) {
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /error\[OSEO0001\]/u);
  }
  const script = await runNativeCli({
    args: ["build", "--dump-mir", "entry.js"],
    source,
    version: "0.0.0",
  });
  assert.equal(script.exitStatus, 0);
});

test("normalizes process spawn failures into host diagnostics", async () => {
  let cleanupCount = 0;
  const host: CompilerHost = {
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      return Promise.resolve("/temporary/oseo-cli");
    },
    readTextFile() {
      return Promise.resolve("");
    },
    remove() {
      cleanupCount += 1;
      return Promise.resolve();
    },
    run() {
      return Promise.reject(new Error("spawn zig ENOENT"));
    },
    writeTextFile() {
      return Promise.resolve();
    },
  };
  const result = await runNativeCli(
    {
      args: ["fixture.ts"],
      source: "console.log(42);",
      sourceId: "fixture.ts",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 1);
  assert.match(result.stderr, /error\[OSEO3001\]/u);
  assert.doesNotMatch(result.stderr, /Error:| at /u);
  assert.equal(cleanupCount, 1);
});

test("names temporary process resource exhaustion", async () => {
  const host: CompilerHost = {
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      return Promise.resolve("/temporary/oseo-cli");
    },
    readTextFile() {
      return Promise.resolve("");
    },
    remove() {
      return Promise.resolve();
    },
    run() {
      return Promise.reject(
        Object.assign(new Error("spawn zig EAGAIN"), { code: "EAGAIN" }),
      );
    },
    writeTextFile() {
      return Promise.resolve();
    },
  };
  const result = await runNativeCli(
    {
      args: ["fixture.ts"],
      source: "console.log(42);",
      sourceId: "fixture.ts",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 1);
  assert.ok(
    result.stderr.includes(
      "could not be started because the host temporarily exhausted " +
        "process resources.",
    ),
  );
});

test("cleans temporary artifacts after native execution fails", async () => {
  let cleanupCount = 0;
  const host: CompilerHost = {
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      return Promise.resolve("/temporary/oseo-cli");
    },
    readTextFile() {
      return Promise.resolve("");
    },
    remove() {
      cleanupCount += 1;
      return Promise.resolve();
    },
    run(request) {
      // The fixture executable is the only non-toolchain process.
      const isExecution = request.command !== "zig";
      return Promise.resolve({
        exitStatus: isExecution ? 1 : 0,
        stderr: isExecution ? "runtime failure\n" : "",
        stdout: "",
      });
    },
    writeTextFile() {
      return Promise.resolve();
    },
  };
  const result = await runNativeCli(
    {
      args: ["fixture.ts"],
      source: "console.log(42);",
      sourceId: "fixture.ts",
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.exitStatus, 1);
  assert.equal(result.stderr, "runtime failure\n");
  assert.equal(cleanupCount, 1);
});

test("marks only a started executable as executed", async () => {
  // A runtime ADR 0016 boundary and a compile-stage rejection print the
  // same owned code; only the process boundary tells them apart.
  const runtimeBoundary =
    "fixture.ts:2:1: error[OSEO1001]: AsyncFunction compiles source " +
    "text at run time, which is outside the admitted profile.\n";
  const observe = async (
    source: string,
    outcome: "toolchain" | "start" | "program",
  ) =>
    await runNativeCli(
      {
        args: ["fixture.ts"],
        source,
        sourceId: "fixture.ts",
        version: "0.0.0",
      },
      {
        executionHost: { architecture: "x86_64", operatingSystem: "linux" },
        makeTemporaryDirectory: async () => "/temporary/oseo-cli",
        readTextFile: async () => "",
        remove: async () => {},
        async run(request) {
          if (request.command === "zig") {
            return {
              exitStatus: outcome === "toolchain" ? 1 : 0,
              stderr: outcome === "toolchain" ? runtimeBoundary : "",
              stdout: "",
            };
          }
          if (outcome === "start") throw new Error("spawn program ENOENT");
          return { exitStatus: 1, stderr: runtimeBoundary, stdout: "" };
        },
        writeTextFile: async () => {},
      },
    );
  const executed = await observe("console.log(42);", "program");
  assert.deepEqual(executed, {
    executed: true,
    exitStatus: 1,
    stderr: runtimeBoundary,
    stdout: "",
  });
  const compileRejected = await observe('new Function("");', "program");
  assert.match(compileRejected.stderr, /^fixture\.ts:1:1: error\[OSEO1001\]/u);
  assert.equal(compileRejected.executed, undefined);
  const parseRejected = await observe("let = ;", "program");
  assert.match(parseRejected.stderr, /error\[OSEO0001\]/u);
  assert.equal(parseRejected.executed, undefined);
  // Toolchain output that imitates a runtime diagnostic is still a host
  // stop before the program, as is an executable that never started.
  const stopped = await Promise.all(
    (["toolchain", "start"] as const).map(
      async (outcome) => await observe("console.log(42);", outcome),
    ),
  );
  for (const result of stopped) {
    assert.match(result.stderr, /error\[OSEO3001\]/u);
    assert.equal(result.executed, undefined);
  }
  const help = runCli({ args: ["--help"], version: "0.0.0" });
  assert.equal(help.executed, undefined);
});

test("reuses a cached archive and preserves an explicit bypass", async () => {
  let directoryIndex = 0;
  let cached = false;
  let cacheChecks = 0;
  let publications = 0;
  let cacheSetupFails = false;
  let cacheLockFails = false;
  let cacheLookupFails = false;
  let publicationFails = false;
  let runtimeWriteFails = false;
  let environmentUnavailable = false;
  let activeLocks = 0;
  let capturedEnvironment:
    | {
        readonly variables: Readonly<Record<string, string>>;
      }
    | undefined;
  const requests: string[][] = [];
  const writes: string[][] = [];
  let currentWrites: string[] = [];
  const host: CompilerHost = {
    cache: {
      acquireFileLock() {
        if (cacheLockFails) {
          return Promise.reject(new Error("cache lock unavailable"));
        }
        activeLocks += 1;
        let released = false;
        return Promise.resolve({
          release() {
            if (!released) {
              activeLocks -= 1;
              released = true;
            }
            return Promise.resolve();
          },
        });
      },
      getDirectory() {
        if (cacheSetupFails) {
          return Promise.reject(new Error("cache directory unavailable"));
        }
        return Promise.resolve("/cache/runtime-archives");
      },
      hasFile() {
        if (cacheLookupFails) {
          return Promise.reject(new Error("cache lookup unavailable"));
        }
        cacheChecks += 1;
        return Promise.resolve(cached);
      },
      publishFile() {
        if (publicationFails) {
          return Promise.reject(new Error("cache publication unavailable"));
        }
        cached = true;
        publications += 1;
        return Promise.resolve();
      },
    },
    captureEnvironment() {
      const environment = {
        variables: {
          HOME: "/home/test",
          PATH: "/opt/zig/bin",
        },
      };
      capturedEnvironment = environmentUnavailable ? undefined : environment;
      return Promise.resolve(capturedEnvironment);
    },
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      directoryIndex += 1;
      currentWrites = [];
      writes.push(currentWrites);
      return Promise.resolve(`/temporary/oseo-cli-${directoryIndex}`);
    },
    readTextFile() {
      return Promise.resolve("");
    },
    remove() {
      return Promise.resolve();
    },
    run(request) {
      if (request.command === "zig") {
        assert.equal(request.environment, capturedEnvironment);
      }
      requests.push([request.command, ...request.args]);
      return Promise.resolve({
        exitStatus: 0,
        stderr: "",
        stdout:
          request.command === "zig" && request.args[0] === "env"
            ? "zig_exe=/opt/zig/zig\nZIG_LIBC=null\n"
            : "",
      });
    },
    writeTextFile(path) {
      currentWrites.push(path);
      return runtimeWriteFails && !path.endsWith("generated.c")
        ? Promise.reject(new Error("runtime write unavailable"))
        : Promise.resolve();
    },
  };
  const invoke = async (args: readonly string[] = ["fixture.ts"]) =>
    await runNativeCli(
      {
        args,
        source: "console.log(42);",
        sourceId: "fixture.ts",
        version: "0.0.0",
      },
      host,
    );
  assert.equal((await invoke()).exitStatus, 0);
  assert.equal(cached, true);
  assert.equal(publications, 1);
  const firstRequestCount = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  const secondRequests = requests.slice(firstRequestCount);
  assert.ok(
    secondRequests.every(
      (request) => request[1] !== "ar" && !request.includes("-c"),
    ),
    JSON.stringify(secondRequests),
  );
  const runtimeSourceNames = new Set(
    cRuntimeProvider
      .getRuntimeInput()
      .assets.filter((asset) => asset.kind === "source")
      .map((asset) => asset.name),
  );
  assert.ok(
    writes[1]?.every(
      (path) => !runtimeSourceNames.has(path.slice(path.lastIndexOf("/") + 1)),
    ),
  );
  assert.equal(cacheChecks, 2);
  assert.equal(publications, 1);

  cacheSetupFails = true;
  const setupFallbackStart = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  const setupFallbackRequests = requests.slice(setupFallbackStart);
  assert.ok(setupFallbackRequests.some((request) => request[1] === "ar"));
  assert.ok(setupFallbackRequests.some((request) => request.includes("-c")));
  cacheSetupFails = false;

  cacheLockFails = true;
  const lockFallbackStart = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  const lockFallbackRequests = requests.slice(lockFallbackStart);
  assert.ok(lockFallbackRequests.some((request) => request[1] === "ar"));
  assert.ok(lockFallbackRequests.some((request) => request.includes("-c")));
  cacheLockFails = false;

  cacheLookupFails = true;
  const lookupFallbackStart = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  const lookupFallbackRequests = requests.slice(lookupFallbackStart);
  assert.ok(lookupFallbackRequests.some((request) => request[1] === "ar"));
  assert.ok(lookupFallbackRequests.some((request) => request.includes("-c")));
  cacheLookupFails = false;

  cached = false;
  publicationFails = true;
  const publicationFallbackStart = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  const publicationFallbackRequests = requests.slice(publicationFallbackStart);
  assert.ok(publicationFallbackRequests.some((request) => request[1] === "ar"));
  assert.ok(
    publicationFallbackRequests.some((request) => request.includes("-c")),
  );
  assert.equal(publications, 1);
  publicationFails = false;

  cached = false;
  runtimeWriteFails = true;
  assert.equal((await invoke()).exitStatus, 1);
  assert.equal(activeLocks, 0);
  runtimeWriteFails = false;

  const bypassStart = requests.length;
  assert.equal(
    (await invoke(["--no-runtime-archive-reuse", "fixture.ts"])).exitStatus,
    0,
  );
  const bypassRequests = requests.slice(bypassStart);
  assert.ok(bypassRequests.some((request) => request[1] === "ar"));
  assert.ok(bypassRequests.some((request) => request.includes("-c")));
  assert.equal(cacheChecks, 4);
  assert.equal(publications, 1);

  environmentUnavailable = true;
  const unavailableStart = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  const unavailableRequests = requests.slice(unavailableStart);
  assert.ok(unavailableRequests.some((request) => request[1] === "ar"));
  assert.ok(unavailableRequests.some((request) => request.includes("-c")));
  assert.equal(cacheChecks, 4);
});

test("retries a failed Zig identity probe", async () => {
  let cached = false;
  let identityProbes = 0;
  let publications = 0;
  const requests: string[][] = [];
  const host: CompilerHost = {
    cache: {
      acquireFileLock() {
        return Promise.resolve({
          release() {
            return Promise.resolve();
          },
        });
      },
      getDirectory() {
        return Promise.resolve("/cache/runtime-archives");
      },
      hasFile() {
        return Promise.resolve(cached);
      },
      publishFile() {
        cached = true;
        publications += 1;
        return Promise.resolve();
      },
    },
    captureEnvironment() {
      return Promise.resolve({
        variables: {
          HOME: "/home/test",
          PATH: "/opt/zig/bin",
        },
      });
    },
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      return Promise.resolve("/temporary/oseo-cli-retry");
    },
    readTextFile() {
      return Promise.resolve("");
    },
    remove() {
      return Promise.resolve();
    },
    run(request) {
      requests.push([request.command, ...request.args]);
      if (request.command === "zig" && request.args[0] === "env") {
        identityProbes += 1;
        return Promise.resolve({
          exitStatus: identityProbes === 1 ? 1 : 0,
          stderr: "",
          stdout:
            identityProbes === 1 ? "" : "zig_exe=/opt/zig/zig\nZIG_LIBC=null\n",
        });
      }
      return Promise.resolve({ exitStatus: 0, stderr: "", stdout: "" });
    },
    writeTextFile() {
      return Promise.resolve();
    },
  };
  const invoke = async () =>
    await runNativeCli(
      {
        args: ["fixture.ts"],
        source: "console.log(42);",
        sourceId: "fixture.ts",
        version: "0.0.0",
      },
      host,
    );
  assert.equal((await invoke()).exitStatus, 0);
  assert.equal(publications, 0);
  assert.ok(requests.some((request) => request[1] === "ar"));
  const retryStart = requests.length;
  assert.equal((await invoke()).exitStatus, 0);
  assert.equal(identityProbes, 2);
  assert.equal(publications, 1);
  assert.ok(
    requests
      .slice(retryStart)
      .some((request) => request[0] === "zig" && request[1] === "env"),
  );
  assert.equal((await invoke()).exitStatus, 0);
  assert.equal(identityProbes, 3);
  assert.equal(publications, 1);
});

test("waits for pending runtime asset writes before cleanup", async () => {
  const events: string[] = [];
  let finishHeaderWrite: (() => void) | undefined;
  let markHeaderWriteStarted: (() => void) | undefined;
  const headerWriteStarted = new Promise<void>((resolve) => {
    markHeaderWriteStarted = resolve;
  });
  let writeCount = 0;
  const host: CompilerHost = {
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      return Promise.resolve("/temporary/oseo-cli");
    },
    readTextFile(path) {
      if (String(path).endsWith("/runtime_core.c")) {
        return headerWriteStarted.then(() =>
          Promise.reject(new Error("runtime read failed")),
        );
      }
      return Promise.resolve("");
    },
    remove() {
      events.push("cleanup");
      return Promise.resolve();
    },
    run() {
      return Promise.resolve({ exitStatus: 0, stderr: "", stdout: "" });
    },
    writeTextFile() {
      writeCount += 1;
      if (writeCount !== 2) return Promise.resolve();
      events.push("header-write-started");
      markHeaderWriteStarted?.();
      return new Promise<void>((resolve) => {
        finishHeaderWrite = () => {
          events.push("header-write-finished");
          resolve();
        };
      });
    },
  };
  const resultPromise = runNativeCli(
    {
      args: ["fixture.ts"],
      source: "console.log(42);",
      sourceId: "fixture.ts",
      version: "0.0.0",
    },
    host,
  );
  await headerWriteStarted;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(finishHeaderWrite != null);
  finishHeaderWrite();
  const result = await resultPromise;
  assert.equal(result.exitStatus, 1);
  assert.ok(
    events.indexOf("header-write-finished") < events.indexOf("cleanup"),
  );
});

type HostFailure =
  | "cleanup"
  | "generated-write"
  | "runtime-read"
  | "runtime-write"
  | "temporary-directory";

function hostFailingAt(failure: HostFailure): CompilerHost {
  let writeCount = 0;
  return {
    executionHost: {
      architecture: "x86_64",
      operatingSystem: "linux",
    },
    makeTemporaryDirectory() {
      return failure === "temporary-directory"
        ? Promise.reject(new Error("temporary directory failed"))
        : Promise.resolve("/temporary/oseo-cli");
    },
    readTextFile() {
      return failure === "runtime-read"
        ? Promise.reject(new Error("runtime read failed"))
        : Promise.resolve("");
    },
    remove() {
      return failure === "cleanup"
        ? Promise.reject(new Error("cleanup failed"))
        : Promise.resolve();
    },
    run() {
      return Promise.resolve({ exitStatus: 0, stderr: "", stdout: "" });
    },
    writeTextFile() {
      writeCount += 1;
      const reject =
        (failure === "generated-write" && writeCount === 1) ||
        (failure === "runtime-write" && writeCount > 1);
      return reject
        ? Promise.reject(new Error("write failed"))
        : Promise.resolve();
    },
  };
}

for (const failure of [
  "temporary-directory",
  "generated-write",
  "runtime-read",
  "runtime-write",
  "cleanup",
] as const) {
  test(`normalizes ${failure} host failures`, async () => {
    const result = await runNativeCli(
      {
        args: ["fixture.ts"],
        source: "console.log(42);",
        sourceId: "fixture.ts",
        version: "0.0.0",
      },
      hostFailingAt(failure),
    );
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /error\[OSEO3001\]/u);
    assert.doesNotMatch(result.stderr, /Error:| at /u);
  });
}

test("native units share the existing build and cleanup workflow", async () => {
  const writes = new Map<string, string>();
  const inputs: NativeBuildInput[] = [];
  let cleaned = 0;
  const host: CompilerHost = {
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    readTextFile: async () => "runtime asset",
    writeTextFile: async (path, source) => {
      writes.set(path, source);
    },
    remove: async () => {
      cleaned += 1;
    },
    run: async () => ({ exitStatus: 0, stderr: "", stdout: "42\n" }),
  };
  const toolchain: NativeToolchain = {
    createBuildPlan(input) {
      inputs.push(input);
      return {
        executablePath: "/work/program",
        requests: [],
        target: input.target,
      };
    },
  };
  const result = await runNativeUnits(
    {
      sources: [
        { sourceName: "launcher.c", source: "launcher" },
        { sourceName: "case.c", source: "body" },
      ],
      prebuiltObjectPaths: ["/cache/harness.o"],
    },
    "original.js",
    host,
    toolchain,
  );
  assert.deepEqual(result, {
    executed: true,
    exitStatus: 0,
    stderr: "",
    stdout: "42\n",
  });
  assert.equal(writes.get("/work/case.c"), "body");
  assert.equal(inputs[0]?.generatedSourcePath, "/work/launcher.c");
  assert.deepEqual(inputs[0]?.additionalGeneratedSourcePaths, ["/work/case.c"]);
  assert.deepEqual(inputs[0]?.prebuiltObjectPaths, ["/cache/harness.o"]);
  assert.equal(cleaned, 1);
  const invalid = await runNativeUnits(
    {
      sources: [{ sourceName: "../escape.c", source: "bad" }],
      prebuiltObjectPaths: [],
    },
    "original.js",
    host,
    toolchain,
  );
  assert.match(invalid.stderr, /OSEO3001/u);
  assert.equal(inputs.length, 1);
  assert.equal(cleaned, 2);

  let nameReads = 0;
  let unitListReads = 0;
  let sourceListReads = 0;
  const composed = await runNativeUnits(
    {
      get sources() {
        sourceListReads += 1;
        if (sourceListReads > 1) {
          return [
            { sourceName: "ignored.c", source: "ignored" },
            { sourceName: "mixed.c", source: "mixed" },
          ];
        }
        return [
          {
            sourceName: "composed.c",
            source: "composed",
            get compilationUnits() {
              unitListReads += 1;
              return [
                {
                  get sourceName() {
                    nameReads += 1;
                    return nameReads === 1 ? "member.c" : "../changed.c";
                  },
                  source: "member",
                },
              ];
            },
          },
        ];
      },
      prebuiltObjectPaths: [],
    },
    "original.js",
    host,
    toolchain,
  );
  assert.equal(composed.exitStatus, 0);
  assert.equal(sourceListReads, 1);
  assert.equal(writes.has("/work/mixed.c"), false);
  assert.equal(unitListReads, 1);
  assert.equal(nameReads, 1);
  assert.equal(writes.get("/work/member.c"), "member");
  assert.equal(inputs[1]?.generatedSourcePath, "/work/member.c");
  assert.equal(cleaned, 3);
});

test("native unit setup and cleanup failures match the CLI", async () => {
  await Promise.all(
    (["setup", "cleanup"] as const).map(async (failure) => {
      const host: CompilerHost = {
        executionHost: { architecture: "x86_64", operatingSystem: "linux" },
        async makeTemporaryDirectory() {
          if (failure === "setup") throw new Error("ENOSPC");
          return "/work";
        },
        readTextFile: async () => "runtime asset",
        writeTextFile: async () => {},
        async remove() {
          throw new Error("cleanup failure");
        },
        run: async () => ({ exitStatus: 0, stderr: "", stdout: "42\n" }),
      };
      const toolchain: NativeToolchain = {
        createBuildPlan(input) {
          return {
            executablePath: "/work/program",
            requests: [],
            target: input.target,
          };
        },
      };
      const expected = await runNativeCli(
        {
          args: ["original.js"],
          source: "console.log(42);",
          sourceId: "original.js",
          version: "test",
        },
        host,
        toolchain,
      );
      const actual = await runNativeUnits(
        {
          sources: [{ sourceName: "case.c", source: "body" }],
          prebuiltObjectPaths: [],
        },
        "original.js",
        host,
        toolchain,
      );
      assert.deepEqual(actual, expected);
      assert.match(actual.stderr, /original.js:1:1: error\[OSEO3001\]/u);
      assert.match(
        actual.stderr,
        failure === "setup" ? /created/u : /removed/u,
      );
    }),
  );
});

const agentSource = [
  "for (let i = 0; i < 2; i++) {",
  "  $262.agent.start(`$262.agent.report(${i} + 1);`);",
  "}",
  '$262.agent.start("$262.agent.leaving();");',
  "$262.agent.start(`$262.agent.report(${1} + 1);`);",
  "console.log(typeof $262.agent.getReport);",
].join("\n");

test("compiles agent programs beside a test262 host program", () => {
  const help = runCli({ args: ["--help"], version: "0.0.0" });
  assert.ok(help.stdout.includes("--test262-host"));
  const mir = runCli({
    args: ["build", "--test262-host", "--dump-mir", "agents.js"],
    source: agentSource,
    sourceId: "agents.js",
    version: "0.0.0",
  });
  assert.equal(mir.exitStatus, 0, mir.stderr);
  // The repeated template compiles once, and the string literal is a
  // template without holes.
  assert.equal(mir.stdout.match(/agent-hole agent hole 0/gu)?.length, 1);
  // Each agent program is a translation unit of its own that repeats the
  // main unit's file-scope definitions, so one printed unit cannot hold
  // them, and --emit-c rejects the program instead of printing C that
  // defines the same names twice.
  const emitted = runCli({
    args: ["build", "--test262-host", "--emit-c", "agents.js"],
    source: agentSource,
    sourceId: "agents.js",
    version: "0.0.0",
  });
  assert.equal(emitted.exitStatus, 1);
  assert.equal(emitted.stdout, "");
  assert.equal(
    emitted.stderr,
    "agents.js:1:1: error[OSEO3001]: The test262 host program links " +
      "agent programs as separate translation units, which --emit-c " +
      "cannot print as one; run it natively instead.\n",
  );
  // A host program without an agent template is still one unit.
  const agentless = runCli({
    args: ["build", "--test262-host", "--emit-c", "agentless.js"],
    source: "console.log(typeof $262.agent.getReport);",
    sourceId: "agentless.js",
    version: "0.0.0",
  });
  assert.equal(agentless.exitStatus, 0, agentless.stderr);
  assert.match(
    agentless.stdout,
    /oseo_test262_host_install\(\n {8}&context, NULL, 0u\)/u,
  );
  assert.equal(agentless.stdout.match(/^int main\(/gmu)?.length, 1);
  assert.doesNotMatch(agentless.stdout, /oseo_agent_program_0/u);

  const plain = runCli({
    args: ["build", "--emit-c", "plain.js"],
    source: "console.log(1);",
    sourceId: "plain.js",
    version: "0.0.0",
  });
  assert.doesNotMatch(plain.stdout, /oseo_test262_host_install/u);
  // Without the host, `$262` is an ordinary global reference, and the
  // program installs no host object and links no agent program.
  const unhosted = runCli({
    args: ["build", "--emit-c", "unhosted.js"],
    source: agentSource,
    sourceId: "unhosted.js",
    version: "0.0.0",
  });
  assert.equal(unhosted.exitStatus, 0, unhosted.stderr);
  assert.doesNotMatch(unhosted.stdout, /oseo_test262_host_install/u);
  assert.doesNotMatch(unhosted.stdout, /oseo_agent_program_0/u);
});

test("rejects agent templates whose holes are not literal positions", () => {
  for (const [template, message] of [
    ["`let x = ${1}2;`", /hole 0 is not delimited as one numeric literal/u],
    ["`let x = a${1};`", /hole 0 is not delimited as one numeric literal/u],
    ["`let x = Math.${1};`", /hole 0 is not delimited as one numeric literal/u],
    ["`let x = ${1}.5;`", /hole 0 is not delimited as one numeric literal/u],
    ["`let x = '${1}';`", /hole 0 \(\$262AgentHole0\) is not one numeric/u],
    ["`// ${1}\n`", /hole 0 \(\$262AgentHole0\) is not one numeric/u],
    ["`let x = { ${1} };`", /OSEO0001/u],
    ["`${1} => 1;`", /OSEO0001/u],
    ["`let x; x = ${1} = 2;`", /OSEO0001/u],
    ["`with ({}) { ${1}; }`", /is not one numeric literal position/u],
    ["`delete ${1};`", /is not one numeric literal position/u],
    // An escaped spelling of a placeholder is not the hole's token.
    [
      "`// ${42}\n$262.agent.report($262AgentHole\\\\u0030);`",
      /is not one numeric literal position|Unknown binding/u,
    ],
  ] as const) {
    const rejected = runCli({
      args: ["build", "--test262-host", "--dump-mir", "template.js"],
      source: `$262.agent.start(${template});`,
      sourceId: "template.js",
      version: "0.0.0",
    });
    assert.equal(rejected.exitStatus, 1, template);
    assert.match(rejected.stderr, message, template);
  }
  // A hole the Script reads twice, through typeof and a plain read, is
  // still one placeholder per substitution.
  const accepted = runCli({
    args: ["build", "--test262-host", "--dump-mir", "template.js"],
    source: "$262.agent.start(`let x = typeof ${1} + ${2};`);",
    sourceId: "template.js",
    version: "0.0.0",
  });
  assert.equal(accepted.exitStatus, 0, accepted.stderr);
  assert.match(accepted.stdout, /agent hole 1/u);
  // An escaped identifier that decodes to a placeholder name moves the
  // placeholder instead of shadowing the hole.
  const escaped = runCli({
    args: ["build", "--test262-host", "--dump-mir", "template.js"],
    source:
      "$262.agent.start(`let $262AgentHol\\\\u{65}0 = 1; " +
      "$262.agent.report(${1} + $262AgentHol\\\\u{65}0);`);",
    sourceId: "template.js",
    version: "0.0.0",
  });
  assert.equal(escaped.exitStatus, 0, escaped.stderr);
  assert.match(escaped.stdout, /agent hole 0/u);
});

test("collects agent templates only through the host $262", () => {
  // Each start call below goes through a `$262` that is not the host
  // object, so its argument is ordinary data rather than agent source,
  // and text that is not JavaScript must not become an agent program.
  const notSource = '"this is ) not JavaScript"';
  for (const source of [
    `let $262 = { agent: { start() {} } };\n$262.agent.start(${notSource});`,
    `function f($262) { $262.agent.start(${notSource}); }`,
    `function f() { $262.agent.start(${notSource}); var $262; }`,
    `function f() { const $262 = {}; { $262.agent.start(${notSource}); } }`,
    `with ({}) { $262.agent.start(${notSource}); }`,
  ]) {
    const shadowed = runCli({
      args: ["build", "--test262-host", "--dump-mir", "shadowed.js"],
      source,
      sourceId: "shadowed.js",
      version: "0.0.0",
    });
    assert.equal(shadowed.exitStatus, 0, `${source}\n${shadowed.stderr}`);
    assert.doesNotMatch(shadowed.stdout, /shadowed\.js#agent-0/u, source);
  }
  // A Script-level `var` binding is the global object's property, which
  // still holds the host object, so a call through it is the host call.
  for (const source of [
    'var $262;\n$262.agent.start("$262.agent.leaving();");',
    'var $262;\nfunction f() { $262.agent.start("$262.agent.leaving();"); }',
  ]) {
    const global = runCli({
      args: ["build", "--test262-host", "--dump-mir", "global.js"],
      source,
      sourceId: "global.js",
      version: "0.0.0",
    });
    assert.equal(global.exitStatus, 0, `${source}\n${global.stderr}`);
    assert.match(global.stdout, /global\.js#agent-0/u, source);
  }
  // The host call beside a shadowed one is still an agent program.
  const mixed = runCli({
    args: ["build", "--test262-host", "--dump-mir", "mixed.js"],
    source:
      `function f($262) { $262.agent.start(${notSource}); }\n` +
      '$262.agent.start("$262.agent.leaving();");',
    sourceId: "mixed.js",
    version: "0.0.0",
  });
  assert.equal(mixed.exitStatus, 0, mixed.stderr);
  assert.match(mixed.stdout, /mixed\.js#agent-0/u);
  assert.doesNotMatch(mixed.stdout, /mixed\.js#agent-1/u);
});

test("links each agent unit beside the main unit", async () => {
  const writes = new Map<string, string>();
  const inputs: NativeBuildInput[] = [];
  const host: CompilerHost = {
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    readTextFile: async () => "runtime asset",
    writeTextFile: async (path, source) => {
      writes.set(path, source);
    },
    remove: async () => undefined,
    run: async () => ({ exitStatus: 0, stderr: "", stdout: "" }),
  };
  const toolchain: NativeToolchain = {
    createBuildPlan(input) {
      inputs.push(input);
      return {
        executablePath: "/work/program",
        requests: [],
        target: input.target,
      };
    },
  };
  const result = await runNativeCli(
    {
      args: ["--test262-host", "agents.js"],
      source: agentSource,
      sourceId: "agents.js",
      version: "0.0.0",
    },
    host,
    toolchain,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  assert.equal(inputs[0]?.generatedSourcePath, "/work/generated.c");
  assert.deepEqual(inputs[0]?.additionalGeneratedSourcePaths, [
    "/work/agent-0.c",
    "/work/agent-1.c",
  ]);
  const main = writes.get("/work/generated.c") ?? "";
  assert.match(
    main,
    /oseo_test262_host_install\(\n {8}&context, oseo_agent_programs, 2u\)/u,
  );
  assert.match(main, /"agents\.js#agent-1", 17u\}/u);
  assert.doesNotMatch(main, /oseo_agent_program_2/u);
  assert.match(
    writes.get("/work/agent-0.c") ?? "",
    /OseoResult oseo_agent_program_0\(OseoContext \*context\)/u,
  );
  assert.match(
    writes.get("/work/agent-0.c") ?? "",
    /result = oseo_agent_hole\(context, 0u\);/u,
  );
  assert.match(
    writes.get("/work/agent-1.c") ?? "",
    /OseoResult oseo_agent_program_1\(OseoContext \*context\)/u,
  );
  const moduleGoal = await runNativeCli(
    {
      args: ["--test262-host", "--module", "agents.js"],
      source: "export {};",
      sourceId: "agents.js",
      version: "0.0.0",
    },
    host,
    toolchain,
  );
  assert.equal(moduleGoal.exitStatus, 1);
  assert.match(moduleGoal.stderr, /applies only to Scripts/u);
});

/**
 * One recording host and toolchain pair for the prepared-runtime tests. The
 * runtime asset text is mutable so that a test can edit the runtime after
 * preparation, and the pinned toolchain's fingerprints are mutable so that a
 * test can replace the compiler after preparation.
 */
function preparedRuntimeFixture(assetText: string, cached = false) {
  const runtime = { text: assetText };
  const compilerPath = "/opt/zig/zig";
  const libraryPath = "/opt/zig/lib";
  const fingerprints = new Map<string, FileFingerprint>([
    [
      compilerPath,
      {
        changedAtMilliseconds: 900,
        device: 2049,
        inode: 101,
        modifiedAtMilliseconds: 1000,
        realPath: "/opt/zig/zig-0.16.0",
        size: 4096,
      },
    ],
    [
      libraryPath,
      {
        changedAtMilliseconds: 1900,
        device: 2049,
        inode: 102,
        modifiedAtMilliseconds: 2000,
        realPath: libraryPath,
        size: 512,
      },
    ],
  ]);
  const reads: string[] = [];
  const runs: string[][] = [];
  const writes = new Map<string, string>();
  const cacheLookups: string[] = [];
  const plans: NativeBuildInput[] = [];
  interface FixtureHooks {
    identityProbes: number;
    identityStdout?: string;
    publications: number;
    onAcquireLock?: () => void;
    onBuildRequest?: () => void;
    onIdentityProbe?: (probes: number) => void;
  }
  const hooks: FixtureHooks = { identityProbes: 0, publications: 0 };
  const host: CompilerHost = {
    cache: {
      acquireFileLock: async () => {
        hooks.onAcquireLock?.();
        return { release: async () => {} };
      },
      getDirectory: async () => "/cache/runtime-archives",
      hasFile: async (path) => {
        cacheLookups.push(path);
        return cached;
      },
      publishFile: async () => {
        hooks.publications += 1;
      },
    },
    captureEnvironment: async () => ({
      variables: { PATH: "/opt/zig/bin" },
    }),
    executionHost: { architecture: "x86_64", operatingSystem: "linux" },
    makeTemporaryDirectory: async () => "/work",
    describeFile: async (path) => fingerprints.get(path),
    readTextFile: async (path) => {
      reads.push(String(path));
      return runtime.text;
    },
    remove: async () => {},
    run: async (request) => {
      runs.push([request.command, ...request.args]);
      if (request.args[0] === "cc") hooks.onBuildRequest?.();
      if (request.args[0] !== "env") {
        return { exitStatus: 0, stderr: "", stdout: "42\n" };
      }
      hooks.identityProbes += 1;
      hooks.onIdentityProbe?.(hooks.identityProbes);
      return {
        exitStatus: 0,
        stderr: "",
        stdout: hooks.identityStdout ?? "zig_exe=/opt/zig/zig\n",
      };
    },
    writeTextFile: async (path, source) => {
      writes.set(path, source);
    },
  };
  const toolchain: NativeToolchain = {
    environment: { inherit: ["PATH"] },
    runtimeArchiveReuse: {
      createIdentityRequest: (workingDirectory, environment, pinnedPath) => ({
        args: ["env"],
        command: pinnedPath ?? "zig",
        cwd: workingDirectory,
        environment,
      }),
      pinToolchain: (identity) => ({
        compilerPath,
        watchedPaths: [
          compilerPath,
          identity.includes("relocated") ? "/opt/zig/other-lib" : libraryPath,
        ],
      }),
      createKey: async (input) =>
        [
          input.toolchainIdentity,
          input.target.name,
          input.runtimeAbiVersion,
          ...input.runtimeAssets.map(
            (asset) => `${asset.kind}:${asset.name}:${asset.contents}`,
          ),
          ...Object.entries(input.toolchainEnvironment.variables).map(
            ([name, value]) => `${name}=${value}`,
          ),
        ].join("|"),
    },
    createBuildPlan(input) {
      plans.push(input);
      return {
        executablePath: "/work/program",
        requests: [
          {
            args: ["cc"],
            command: input.compilerPath ?? "zig",
            cwd: "/work",
          },
        ],
        runtimeArchivePath: "/work/liboseo-runtime.a",
        target: input.target,
      };
    },
  };
  return {
    cacheLookups,
    fingerprints,
    host,
    plans,
    reads,
    runs,
    runtime,
    toolchain,
    writes,
    set onAcquireLock(hook: () => void) {
      hooks.onAcquireLock = hook;
    },
    set onBuildRequest(hook: () => void) {
      hooks.onBuildRequest = hook;
    },
    set onIdentityProbe(hook: (probes: number) => void) {
      hooks.onIdentityProbe = hook;
    },
    set identityStdout(stdout: string) {
      hooks.identityStdout = stdout;
    },
    get identityProbes() {
      return hooks.identityProbes;
    },
    get publications() {
      return hooks.publications;
    },
  };
}

const preparedRuntimeUnits = {
  sources: [{ sourceName: "case.c", source: "body" }],
  prebuiltObjectPaths: [],
} as const;

for (const cached of [false, true]) {
  const state = cached ? "a published" : "no";
  const name =
    "a prepared native runtime reproduces the workflow with " +
    `${state} archive`;
  test(name, async () => {
    const direct = preparedRuntimeFixture("runtime asset", cached);
    const direct2 = preparedRuntimeFixture("runtime asset", cached);
    const plain = await runNativeUnits(
      preparedRuntimeUnits,
      "original.js",
      direct.host,
      direct.toolchain,
    );
    const prepared = await prepareNativeRuntime(
      direct2.host,
      direct2.toolchain,
      describeTarget("linux-x86_64-gnu"),
    );
    const runsAfterPreparation = direct2.runs.length;
    const readsAfterPreparation = direct2.reads.length;
    const reused = await runNativeUnits(
      preparedRuntimeUnits,
      "original.js",
      direct2.host,
      direct2.toolchain,
      "enabled",
      prepared,
    );
    assert.deepEqual(reused, plain);
    assert.deepEqual(direct2.cacheLookups, direct.cacheLookups);
    assert.deepEqual(
      [...direct2.writes].toSorted(),
      [...direct.writes].toSorted(),
    );
    // The build plans agree except that the prepared one invokes the pinned
    // executable instead of letting the host resolve a search-path name.
    const { compilerPath, ...reusedPlan } = direct2.plans[0] ?? {};
    assert.deepEqual(reusedPlan, direct.plans[0]);
    assert.equal(compilerPath, prepared.compilerPath);
    assert.equal(prepared.compilerPath, "/opt/zig/zig-0.16.0");
    assert.deepEqual(
      prepared.pinnedFiles.map((entry) => entry.path),
      ["/opt/zig/zig", "/opt/zig/lib"],
    );
    assert.equal(
      prepared.archiveKey,
      direct.cacheLookups[0]
        ?.replace("/cache/runtime-archives/liboseo-runtime-", "")
        .replace(/\.a$/u, ""),
    );
    // The reused execution reads no runtime asset and starts no identity probe.
    assert.equal(direct2.reads.length, readsAfterPreparation);
    assert.deepEqual(direct2.runs.slice(runsAfterPreparation), [
      ["/opt/zig/zig-0.16.0", "cc"],
      ["/work/program"],
    ]);
    assert.ok(direct.runs.some((request) => request[1] === "env"));
    // Preparing reads exactly the assets one per-execution workflow reads.
    assert.equal(readsAfterPreparation, direct.reads.length);
    assert.equal(prepared.assetDigest.length, 64);
  });
}

test("a prepared native runtime is refused for different inputs", async () => {
  const origin = preparedRuntimeFixture("runtime asset");
  const target = describeTarget("linux-x86_64-gnu");
  const prepared = await prepareNativeRuntime(
    origin.host,
    origin.toolchain,
    target,
  );
  const refused = async (
    value: PreparedNativeRuntime,
    fixture: ReturnType<typeof preparedRuntimeFixture>,
    subject: string,
  ) => {
    let mismatch: PreparedNativeRuntimeMismatchError | undefined;
    try {
      await runNativeUnits(
        preparedRuntimeUnits,
        "original.js",
        fixture.host,
        fixture.toolchain,
        "enabled",
        value,
      );
    } catch (error) {
      if (!(error instanceof PreparedNativeRuntimeMismatchError)) throw error;
      mismatch = error;
    }
    if (mismatch == null) {
      throw new Error(`The ${subject} mismatch was accepted.`);
    }
    assert.match(mismatch.message, new RegExp(subject, "u"));
    assert.equal(fixture.plans.length, 0);
  };
  // A host that reads different runtime bytes is a different host.
  const otherContent = preparedRuntimeFixture("other runtime asset");
  await refused(prepared, otherContent, "compiler host");
  // A toolchain with different flags is a different toolchain.
  const otherToolchain = preparedRuntimeFixture("runtime asset");
  await refused(
    { ...prepared, host: otherToolchain.host },
    otherToolchain,
    "native toolchain",
  );
  // A different native target.
  const sameHost = preparedRuntimeFixture("runtime asset");
  const crossTarget = await prepareNativeRuntime(
    sameHost.host,
    sameHost.toolchain,
    describeTarget("linux-aarch64-musl"),
  );
  await refused(crossTarget, sameHost, "native target");
  // A different captured environment snapshot.
  const otherEnvironment = preparedRuntimeFixture("runtime asset");
  await refused(
    {
      ...crossTarget,
      target,
      toolchainEnvironment: { variables: { PATH: "/usr/bin" } },
      host: otherEnvironment.host,
      toolchain: otherEnvironment.toolchain,
    },
    otherEnvironment,
    "toolchain environment",
  );
  // The same target name with different sanitizers derives a different key.
  const otherSanitizers = preparedRuntimeFixture("runtime asset");
  await refused(
    {
      ...prepared,
      host: otherSanitizers.host,
      toolchain: otherSanitizers.toolchain,
      target: { ...target, sanitizers: [...target.sanitizers, "address"] },
    },
    otherSanitizers,
    "native target",
  );
  // The same target name with a different Atomics.pause hint is refused.
  const otherHint = preparedRuntimeFixture("runtime asset");
  await refused(
    {
      ...prepared,
      host: otherHint.host,
      toolchain: otherHint.toolchain,
      target: { ...target, atomicsPauseHint: "aarch64-yield" },
    },
    otherHint,
    "native target",
  );
  // Emptying the caller's sanitizer array after preparation cannot make a
  // prepared runtime derived from an unsanitized target look canonical.
  const mutated = preparedRuntimeFixture("runtime asset");
  const mutableSanitizers = [...target.sanitizers];
  const fromMutable = await prepareNativeRuntime(
    mutated.host,
    mutated.toolchain,
    { ...target, sanitizers: mutableSanitizers },
  );
  mutableSanitizers.length = 0;
  assert.deepEqual(fromMutable.target.sanitizers, target.sanitizers);
  await refused(
    {
      buildConfiguration: fromMutable.buildConfiguration,
      archiveKey: fromMutable.archiveKey,
      assetDigest: fromMutable.assetDigest,
      assets: fromMutable.assets,
      compilerPath: fromMutable.compilerPath,
      host: mutated.host,
      pinnedFiles: fromMutable.pinnedFiles,
      runtimeAbiVersion: fromMutable.runtimeAbiVersion,
      target: { ...target, sanitizers: mutableSanitizers },
      toolchain: mutated.toolchain,
      toolchainEnvironment: fromMutable.toolchainEnvironment,
      toolchainIdentity: fromMutable.toolchainIdentity,
    },
    mutated,
    "native target",
  );
  // A recorded asset location that no longer matches the provider's.
  const otherLocation = preparedRuntimeFixture("runtime asset");
  await refused(
    {
      ...prepared,
      host: otherLocation.host,
      toolchain: otherLocation.toolchain,
      assets: prepared.assets.map((asset, index) =>
        index === 0
          ? {
              contents: asset.contents,
              kind: asset.kind,
              location: "file:///elsewhere.c",
              name: asset.name,
            }
          : asset,
      ),
    },
    otherLocation,
    "runtime asset set",
  );
  // The ABI version is read once, before any await, so a provider that
  // changes it while preparation is pending cannot make the returned record
  // describe a different runtime from the one the key was derived from.
  const shifting = preparedRuntimeFixture("runtime asset");
  let abiReads = 0;
  const shiftingPrepared = await prepareNativeRuntime(
    shifting.host,
    shifting.toolchain,
    target,
    {
      getRuntimeInput: () => ({
        get abiVersion() {
          abiReads += 1;
          return abiReads === 1
            ? "not-the-reviewed-abi"
            : cRuntimeProvider.getRuntimeInput().abiVersion;
        },
        assets: cRuntimeProvider.getRuntimeInput().assets,
      }),
    },
  );
  assert.equal(abiReads, 1);
  assert.equal(shiftingPrepared.runtimeAbiVersion, "not-the-reviewed-abi");
  await refused(shiftingPrepared, shifting, "runtime ABI version");
  // A different runtime provider: a different ABI version and asset set.
  const otherRuntime = preparedRuntimeFixture("runtime asset");
  const foreign = await prepareNativeRuntime(
    otherRuntime.host,
    otherRuntime.toolchain,
    target,
    {
      getRuntimeInput: () => ({
        abiVersion: "not-the-reviewed-abi",
        assets: [
          {
            kind: "source",
            name: "foreign.c",
            url: new URL("file:///foreign.c"),
          },
        ],
      }),
    },
  );
  await refused(foreign, otherRuntime, "runtime ABI version");
});

test("a prepared native runtime builds from its snapshot bytes", async () => {
  const fixture = preparedRuntimeFixture("original runtime");
  const target = describeTarget("linux-x86_64-gnu");
  const prepared = await prepareNativeRuntime(
    fixture.host,
    fixture.toolchain,
    target,
  );
  // The runtime changes on disk after preparation, without changing any
  // asset's name, kind, location, or the ABI version.
  fixture.runtime.text = "edited runtime";
  const readsAfterPreparation = fixture.reads.length;
  const result = await runNativeUnits(
    preparedRuntimeUnits,
    "original.js",
    fixture.host,
    fixture.toolchain,
    "enabled",
    prepared,
  );
  assert.equal(result.exitStatus, 0);
  // Nothing was reread, every staged runtime file carries the snapshot
  // bytes, and the archive the build publishes to is the snapshot's key.
  assert.equal(fixture.reads.length, readsAfterPreparation);
  const staged = [...fixture.writes].filter(
    ([path]) => path !== "/work/case.c",
  );
  assert.ok(staged.length > 0);
  for (const [, contents] of staged) {
    assert.equal(contents, "original runtime");
  }
  assert.deepEqual(fixture.cacheLookups, [
    `/cache/runtime-archives/liboseo-runtime-${prepared.archiveKey}.a`,
  ]);
  // Preparing again observes the edit and derives a different key.
  const second = await prepareNativeRuntime(
    fixture.host,
    fixture.toolchain,
    target,
  );
  assert.notEqual(second.archiveKey, prepared.archiveKey);
  assert.notEqual(second.assetDigest, prepared.assetDigest);
  assert.ok(second.archiveKey.includes("edited runtime"));
  assert.ok(prepared.archiveKey.includes("original runtime"));
});

for (const swap of ["replaced", "relinked", "removed"] as const) {
  const title = `a prepared native runtime refuses a ${swap} compiler`;
  test(title, async () => {
    const fixture = preparedRuntimeFixture("runtime asset");
    const prepared = await prepareNativeRuntime(
      fixture.host,
      fixture.toolchain,
      describeTarget("linux-x86_64-gnu"),
    );
    const before = fixture.fingerprints.get("/opt/zig/zig");
    assert.ok(before != null);
    if (swap === "removed") {
      fixture.fingerprints.delete("/opt/zig/zig");
    } else if (swap === "replaced") {
      // The same path, rewritten in place: a new size and time.
      fixture.fingerprints.set("/opt/zig/zig", {
        device: before.device,
        inode: before.inode,
        modifiedAtMilliseconds: before.modifiedAtMilliseconds + 1,
        realPath: before.realPath,
        size: before.size + 1,
      });
    } else {
      // The same path, now resolving to a different file.
      fixture.fingerprints.set("/opt/zig/zig", {
        device: before.device,
        inode: Number(before.inode) + 1,
        modifiedAtMilliseconds: before.modifiedAtMilliseconds,
        realPath: "/opt/zig/zig-0.17.0",
        size: before.size,
      });
    }
    let mismatch: PreparedNativeRuntimeMismatchError | undefined;
    try {
      await runNativeUnits(
        preparedRuntimeUnits,
        "original.js",
        fixture.host,
        fixture.toolchain,
        "enabled",
        prepared,
      );
    } catch (error) {
      if (!(error instanceof PreparedNativeRuntimeMismatchError)) throw error;
      mismatch = error;
    }
    if (mismatch == null) throw new Error(`A ${swap} compiler was accepted.`);
    assert.match(mismatch.message, /pinned native toolchain/u);
    assert.equal(fixture.plans.length, 0);
    // Restoring the pinned file makes the same prepared runtime usable again.
    fixture.fingerprints.set("/opt/zig/zig", before);
    const result = await runNativeUnits(
      preparedRuntimeUnits,
      "original.js",
      fixture.host,
      fixture.toolchain,
      "enabled",
      prepared,
    );
    assert.equal(result.exitStatus, 0);
    assert.equal(fixture.plans.length, 1);
  });
}

for (const moment of ["lock", "publish", "cached", "disabled"] as const) {
  const swapTitle =
    "a prepared native runtime refuses a compiler swapped at " + moment;
  test(swapTitle, async () => {
    // "cached" consumes an existing archive and "disabled" turns archive
    // reuse off, so neither reaches the publication branch; the build still
    // has to have run under the pinned compiler.
    const fixture = preparedRuntimeFixture(
      "runtime asset",
      moment === "cached",
    );
    const prepared = await prepareNativeRuntime(
      fixture.host,
      fixture.toolchain,
      describeTarget("linux-x86_64-gnu"),
    );
    const original = fixture.fingerprints.get("/opt/zig/zig");
    assert.ok(original != null);
    const swap = () => {
      fixture.fingerprints.set("/opt/zig/zig", {
        device: original.device,
        inode: original.inode,
        modifiedAtMilliseconds: original.modifiedAtMilliseconds + 1,
        realPath: original.realPath,
        size: original.size + 1,
      });
    };
    // The swap lands while the cache lock is being acquired, or after the
    // build has run and before its archive would be published.
    if (moment === "lock") fixture.onAcquireLock = swap;
    else fixture.onBuildRequest = swap;
    let mismatch: PreparedNativeRuntimeMismatchError | undefined;
    try {
      await runNativeUnits(
        preparedRuntimeUnits,
        "original.js",
        fixture.host,
        fixture.toolchain,
        moment === "disabled" ? "disabled" : "enabled",
        prepared,
      );
    } catch (error) {
      if (!(error instanceof PreparedNativeRuntimeMismatchError)) throw error;
      mismatch = error;
    }
    if (mismatch == null) {
      throw new Error(`A compiler swapped at ${moment} was accepted.`);
    }
    assert.match(mismatch.message, /pinned native toolchain/u);
    assert.equal(fixture.publications, 0);
    if (moment === "lock") assert.equal(fixture.plans.length, 0);
  });
}

const pinMoveTitle = "preparing refuses a toolchain that moves while pinned";
test(pinMoveTitle, async () => {
  const fixture = preparedRuntimeFixture("runtime asset");
  const original = fixture.fingerprints.get("/opt/zig/zig");
  assert.ok(original != null);
  // Preparation fingerprints the pinned paths, confirms the identity through
  // the resolved executable, and fingerprints again. A replacement inside
  // that confirming probe is the window a single probe would leave open: the
  // recorded identity would then describe a file the fingerprint does not.
  fixture.onIdentityProbe = (probes) => {
    if (probes !== 2) return;
    fixture.fingerprints.set("/opt/zig/zig", {
      device: original.device,
      inode: original.inode,
      modifiedAtMilliseconds: original.modifiedAtMilliseconds + 1,
      realPath: original.realPath,
      size: original.size + 1,
    });
  };
  await assert.rejects(
    async () =>
      await prepareNativeRuntime(
        fixture.host,
        fixture.toolchain,
        describeTarget("linux-x86_64-gnu"),
      ),
    /changed while it was being pinned/u,
  );
  // The confirming probe runs through the resolved executable, not the name
  // the search path would resolve again.
  assert.deepEqual(
    fixture.runs.filter((request) => request[1] === "env"),
    [
      ["zig", "env"],
      ["/opt/zig/zig-0.16.0", "env"],
    ],
  );
});

const relocatedTitle =
  "preparing refuses a confirming probe that watches other paths";
test(relocatedTitle, async () => {
  const fixture = preparedRuntimeFixture("runtime asset");
  // The confirming probe names the same executable but a different library
  // directory. Keeping the first probe's fingerprints would leave the
  // recorded key describing a directory nothing ever rechecks.
  fixture.onIdentityProbe = (probes) => {
    if (probes === 2) fixture.identityStdout = "zig_exe=/opt/zig/zig relocated";
  };
  await assert.rejects(
    async () =>
      await prepareNativeRuntime(
        fixture.host,
        fixture.toolchain,
        describeTarget("linux-x86_64-gnu"),
      ),
    /changed while it was being pinned/u,
  );
});

const inPlaceTitle =
  "a prepared native runtime refuses a rewrite that keeps size and time";
test(inPlaceTitle, async () => {
  const fixture = preparedRuntimeFixture("runtime asset");
  const prepared = await prepareNativeRuntime(
    fixture.host,
    fixture.toolchain,
    describeTarget("linux-x86_64-gnu"),
  );
  const before = fixture.fingerprints.get("/opt/zig/zig");
  assert.ok(before != null);
  // Only the inode change time moves, which is what an in-place rewrite that
  // restores the size and the modification time leaves behind.
  fixture.fingerprints.set("/opt/zig/zig", {
    changedAtMilliseconds: (before.changedAtMilliseconds ?? 0) + 1,
    device: before.device,
    inode: before.inode,
    modifiedAtMilliseconds: before.modifiedAtMilliseconds,
    realPath: before.realPath,
    size: before.size,
  });
  let mismatch: PreparedNativeRuntimeMismatchError | undefined;
  try {
    await runNativeUnits(
      preparedRuntimeUnits,
      "original.js",
      fixture.host,
      fixture.toolchain,
      "enabled",
      prepared,
    );
  } catch (error) {
    if (!(error instanceof PreparedNativeRuntimeMismatchError)) throw error;
    mismatch = error;
  }
  if (mismatch == null) throw new Error("An in-place rewrite was accepted.");
  assert.match(mismatch.message, /pinned native toolchain/u);
  assert.equal(fixture.plans.length, 0);
});

const noChangeTimeTitle =
  "preparing refuses a host that reports no inode change time";
test(noChangeTimeTitle, async () => {
  const fixture = preparedRuntimeFixture("runtime asset");
  for (const [path, fingerprint] of fixture.fingerprints) {
    const { changedAtMilliseconds: _dropped, ...rest } = fingerprint;
    fixture.fingerprints.set(path, rest);
  }
  await assert.rejects(
    async () =>
      await prepareNativeRuntime(
        fixture.host,
        fixture.toolchain,
        describeTarget("linux-x86_64-gnu"),
      ),
    /does not report inode change times/u,
  );
});

/**
 * A host that reaches its own state through `this` inside `describeFile`,
 * which the `CompilerHost` contract permits. Every fingerprint read, in
 * preparation and in each later recheck, has to keep that receiver.
 */
interface SelfReadingHost extends CompilerHost {
  readonly table: ReadonlyMap<string, FileFingerprint>;
}

const receiverTitle =
  "a prepared native runtime keeps the host receiver while rechecking";
test(receiverTitle, async () => {
  const fixture = preparedRuntimeFixture("runtime asset");
  const host: SelfReadingHost = {
    ...fixture.host,
    table: fixture.fingerprints,
    describeFile(path: string): Promise<FileFingerprint | undefined> {
      return Promise.resolve(this.table.get(path));
    },
  };
  // A call that drops the receiver must not report a file, so the recheck
  // paths below prove they kept it rather than that the host ignores `this`.
  const unbound: CompilerHost["describeFile"] = host.describeFile;
  await assert.rejects(async () => await unbound?.("/opt/zig/zig"), TypeError);
  const prepared = await prepareNativeRuntime(
    host,
    fixture.toolchain,
    describeTarget("linux-x86_64-gnu"),
  );
  assert.deepEqual(
    prepared.pinnedFiles.map((entry) => entry.path),
    ["/opt/zig/zig", "/opt/zig/lib"],
  );
  // The composer entry point rechecks once, and each native execution
  // rechecks again, so all three paths call describeFile on the host.
  await verifyPreparedNativeRuntime(prepared);
  const first = await runNativeUnits(
    preparedRuntimeUnits,
    "original.js",
    host,
    fixture.toolchain,
    "enabled",
    prepared,
  );
  const second = await runNativeUnits(
    preparedRuntimeUnits,
    "original.js",
    host,
    fixture.toolchain,
    "enabled",
    prepared,
  );
  assert.equal(first.exitStatus, 0);
  assert.deepEqual(second, first);
  assert.equal(first.stdout, "42\n");
  assert.equal(fixture.plans.length, 2);
});

test("a script entry resolves import() against its own path", async () => {
  const reads: string[] = [];
  const host: CompilerHost = {
    canonicalizeFile(path) {
      return Promise.resolve(new URL(`file://${path}`).href);
    },
    makeTemporaryDirectory() {
      return Promise.reject(new Error("unexpected temporary directory"));
    },
    readTextFile(location) {
      const path = String(location);
      reads.push(path);
      return path === "file:///work/lazy.mjs"
        ? Promise.resolve("export const lazy = 1;")
        : Promise.reject(new Error(`unexpected read ${path}`));
    },
    remove() {
      return Promise.reject(new Error("unexpected remove"));
    },
    run() {
      return Promise.reject(new Error("unexpected process"));
    },
    writeTextFile() {
      return Promise.reject(new Error("unexpected write"));
    },
  };
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/script.js"],
      source: 'var p = import("./lazy.mjs");',
      version: "0.0.0",
    },
    host,
  );
  assert.equal(result.stderr, "");
  assert.equal(result.exitStatus, 0);
  assert.match(result.stdout, /call module_import /u);
  assert.match(result.stdout, /\*module:file:\/\/\/work\/lazy\.mjs\*/u);
  assert.deepEqual(reads, ["file:///work/lazy.mjs"]);

  // A computed specifier stays outside the admitted subset.
  const computed = await runNativeCli(
    {
      args: ["build", "--dump-mir", "/work/script.js"],
      source: 'var name = "./lazy.mjs";\nimport(name);',
      version: "0.0.0",
    },
    host,
  );
  assert.equal(computed.exitStatus, 1);
  assert.match(computed.stderr, /OSEO1001.*ImportExpression/u);
});

test("rejects invalid or text-mode build configuration", async () => {
  const host = preparedRuntimeFixture("runtime asset").host;
  let reads = 0;
  const countingHost = {
    ...host,
    readTextFile: async () => {
      reads++;
      return "";
    },
  };
  const results = await Promise.all(
    [
      ["--emit-c", "--build-config", "optimized", "case.js"],
      ["--dump-mir", "--build-config", "checked", "case.js"],
      ["--build-config", "fast", "case.js"],
      ["--build-config", "checked", "--build-config", "optimized", "case.js"],
    ].map((args) => runNativeCli({ args, version: "0.0.0" }, countingHost)),
  );
  assert.ok(results.every((result) => result.exitStatus === 1));
  assert.equal(reads, 0);
});

test("validates and forwards native build configuration", async () => {
  const fixture = preparedRuntimeFixture("runtime asset");
  const prepared = await prepareNativeRuntime(
    fixture.host,
    fixture.toolchain,
    describeTarget("linux-x86_64-gnu"),
    undefined,
    "optimized",
  );
  assert.equal(prepared.buildConfiguration, "optimized");
  await assert.rejects(
    runNativeUnits(
      preparedRuntimeUnits,
      "case.js",
      fixture.host,
      fixture.toolchain,
      "enabled",
      prepared,
    ),
    /different native build configuration/u,
  );
  assert.equal(fixture.plans.length, 0);
  const run = await runNativeUnits(
    preparedRuntimeUnits,
    "case.js",
    fixture.host,
    fixture.toolchain,
    "enabled",
    prepared,
    "optimized",
  );
  assert.equal(run.exitStatus, 0);
  assert.equal(fixture.plans.at(-1)!.buildConfiguration, "optimized");
  const cli = await runNativeCli(
    {
      args: ["--build-config", "optimized", "case.js"],
      source: "console.log(42);",
      version: "0.0.0",
    },
    fixture.host,
    fixture.toolchain,
  );
  assert.equal(cli.exitStatus, 0);
  assert.equal(fixture.plans.at(-1)!.buildConfiguration, "optimized");
});
