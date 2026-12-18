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
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cBackend } from "../packages/backend-c/src/index.ts";
import {
  prepareNativeRuntime,
  runNativeUnits,
  type PreparedNativeRuntime,
} from "../packages/cli/src/index.ts";
import {
  privateStringHeaderName,
  privateUriScanConsumer,
  privateUriScanGenerator,
  privateUriScanHeaderDigest,
  privateUriScanHeaderName,
  privateUriScanHeaders,
  privateUriScanInternalHeader,
  privateUriScanSelection,
  privateUriScanSelectionPoint,
  registerPrivateUriScanInput,
  sha256Hex,
} from "../packages/cli/src/private-runtime.ts";
import {
  compileSource,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import type {
  CompilerHost,
  ProcessRequest,
  RuntimeAsset,
  RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { babelFrontend } from "../packages/parser-babel/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const concrete = process.versions.deno ? createDenoHost() : createNodeHost();
const fixture = new URL(
  "fixtures/private-uri-scan/encode.ts.txt",
  import.meta.url,
);
const baseline = (name: string) =>
  readFile(
    new URL(`fixtures/uri-encode-baseline/${name}`, import.meta.url),
    "utf8",
  );

async function headerDigest(assets: readonly RuntimeAsset[]) {
  const headers = await Promise.all(
    privateUriScanHeaders.map((name) => {
      const asset = assets.find((a) => a.name === name);
      assert.equal(asset?.kind, "header", name);
      return readFile(asset.url, "utf8");
    }),
  );
  return privateUriScanHeaderDigest(headers);
}

async function compose(
  directory: URL,
  source: string,
  small = false,
  original = cRuntimeProvider.getRuntimeInput(),
) {
  const url = new URL("encode.ts", directory);
  const consumer = original.assets.find(
    (a) => a.name === privateUriScanConsumer,
  );
  const internal = original.assets.find(
    (a) => a.name === privateUriScanInternalHeader,
  );
  assert.equal(consumer?.kind, "source");
  assert.equal(internal?.kind, "header");
  const originalConsumer = await readFile(consumer.url, "utf8");
  assert.equal(originalConsumer.split(privateUriScanSelectionPoint).length, 2);
  const selected = originalConsumer.replace(
    privateUriScanSelectionPoint,
    privateUriScanSelection,
  );
  const selectedUrl = new URL(consumer.name, directory);
  const internalUrl = new URL(internal.name, directory);
  const header = await readFile(internal.url, "utf8");
  const cap = "#define OSEO_MAX_STRING_LENGTH ((size_t)536870888u)\n";
  assert.equal(header.split(cap).length, 2);
  const limited = small
    ? header.replace(cap, "#define OSEO_MAX_STRING_LENGTH ((size_t)256u)\n")
    : header;
  await Promise.all([
    writeFile(url, source),
    writeFile(selectedUrl, selected),
    writeFile(internalUrl, limited),
  ]);
  const c = original.assets.map((asset) =>
    asset === internal ? { ...asset, url: internalUrl } : asset,
  );
  const [sourceDigest, consumerDigest, cHeaderDigest] = await Promise.all([
    sha256Hex(source),
    sha256Hex(selected),
    headerDigest(c),
  ]);
  const input = registerPrivateUriScanInput(
    url,
    sourceDigest,
    consumerDigest,
    cHeaderDigest,
  );
  const candidate = c.map((asset) =>
    asset === consumer ? { ...asset, url: selectedUrl } : asset,
  );
  return {
    control: { getRuntimeInput: () => ({ ...original, assets: c }) },
    runtime: {
      getRuntimeInput: () => ({
        ...original,
        assets: candidate,
        generatedInputs: [input],
      }),
    },
    input,
    internalUrl,
    selectedUrl,
  };
}

async function withWorkspace(
  action: (
    directory: URL,
    host: CompilerHost,
    requests: ProcessRequest[],
  ) => Promise<void>,
): Promise<void> {
  const path = await concrete.makeTemporaryDirectory("oseo-uri-scan-");
  const directory = pathToFileURL(`${path}/`);
  const cache = concrete.cache;
  assert.ok(cache);
  const requests: ProcessRequest[] = [];
  const host: CompilerHost = {
    ...concrete,
    cache: {
      ...cache,
      async getDirectory(name) {
        const local = join(path, name);
        await mkdir(local, { recursive: true });
        return local;
      },
    },
    run(request) {
      requests.push(request);
      return concrete.run(request);
    },
  };
  try {
    await action(directory, host, requests);
  } finally {
    await concrete.remove(path);
  }
}

function include(prepared: PreparedNativeRuntime) {
  const [header, ...others] = prepared.assets.filter(
    (asset) => asset.generated,
  );
  assert.equal(others.length, 0);
  assert.equal(header?.name, privateUriScanHeaderName);
  assert.equal(header.kind, "header");
  assert.equal(header.generated?.generator, privateUriScanGenerator);
  assert.equal(header.generated.target, prepared.target.name);
  return header;
}

test(
  "the URI include follows source operations and pins its inputs",
  { skip },
  async () => {
    assert.ok(nativeTarget);
    const target = nativeTarget;
    await withWorkspace(async (directory, host) => {
      const source = await readFile(fixture, "utf8");
      const first = await compose(directory, source);
      const prepare = (runtime: RuntimeInputProvider) =>
        prepareNativeRuntime(host, nativeToolchain, target, runtime);
      const original = await prepare(first.runtime);
      const header = include(original);
      assert.equal(header.location, first.input.url.href);
      assert.equal(header.generated?.digest, await sha256Hex(header.contents));
      assert.match(
        header.contents,
        /OSEO_MAX_STRING_LENGTH <= UINT32_C\(536870888\)/u,
      );
      assert.match(
        header.contents,
        /\(uint32_t\)string_object\(string_value\)->length/u,
      );
      assert.equal(
        header.contents.match(/string_object\(string_value\)->units\[/gu)
          ?.length,
        2,
      );
      assert.match(
        header.contents,
        /struct \{\s+uint16_t units\[3\];\s+volatile uint8_t digits\[4\]\[2\]/u,
      );
      assert.match(
        header.contents,
        /scan_span\.units\[0\] = [^;]+;\s+OseoResult appended/u,
      );
      assert.equal(
        header.contents.match(/builder, scan_span\.units, 1u\)/gu)?.length,
        1,
      );
      assert.match(header.contents, /else\s*\{\s*size_t scan_count = 0u;/u);
      for (const digit of [0, 1]) {
        const assignment = new RegExp(
          `scan_span\\.digits\\[scan_count\\]\\[${digit}\\] =\\s*\\(uint8_t\\)`,
          "gu",
        );
        assert.equal(header.contents.match(assignment)?.length, 10);
      }
      assert.equal(header.contents.match(/\+\+scan_count;/gu)?.length, 10);
      assert.match(header.contents, /scan_octet < scan_count/u);
      assert.match(header.contents, /scan_span\.units\[0\] = UINT16_C\(37\);/u);
      for (const digit of [0, 1]) {
        const digitAccess = `scan_span.digits[scan_octet][${digit}]`;
        const unitAccess = `scan_span.units[${digit + 1}]`;
        assert.ok(header.contents.includes(`${unitAccess} = ${digitAccess};`));
      }
      assert.equal(
        header.contents.match(/builder, scan_span\.units, 3u\)/gu)?.length,
        1,
      );
      assert.equal(header.contents.match(/return appended;/gu)?.length, 2);
      assert.equal(header.contents.match(/return uri_error\(/gu)?.length, 3);
      assert.match(header.contents, /return normal\(oseo_undefined\(\)\);\n$/u);
      assert.doesNotMatch(
        header.contents,
        /oseo_roots|oseo_private_|finishString/u,
      );

      const active = first.runtime.getRuntimeInput();
      await assert.rejects(
        prepare({
          getRuntimeInput: () => ({ ...active, generatedInputs: [] }),
        }),
        /needs a registered private scan/u,
      );
      const forged = { ...first.input };
      await assert.rejects(
        prepare({
          getRuntimeInput: () => ({ ...active, generatedInputs: [forged] }),
        }),
        /Invalid private URI scan registration/u,
      );
      await assert.rejects(
        prepare({
          getRuntimeInput: () => ({
            ...active,
            assets: [
              ...active.assets,
              {
                name: privateUriScanHeaderName.toUpperCase(),
                kind: "header",
                url: first.internalUrl,
              },
            ],
          }),
        }),
        /header name is reserved/u,
      );

      const alteredSource = source.replace("unit >= 65", "unit >= (60 + 6)");
      assert.notEqual(alteredSource, source);
      await writeFile(first.input.url, alteredSource);
      await assert.rejects(
        prepare(first.runtime),
        /Stale private URI scan source/u,
      );
      const altered = await compose(directory, alteredSource);
      const after = await prepare(altered.runtime);
      assert.match(include(after).contents, /UINT32_C\(60\) \+ UINT32_C\(6\)/u);
      assert.notEqual(after.archiveKey, original.archiveKey);

      const typed = await compose(
        directory,
        source.replace("text: string", "text: number"),
      );
      const annotated = await prepare(typed.runtime);
      const body = (asset: typeof header) =>
        asset.contents.slice(asset.contents.indexOf("*/\n") + 3);
      assert.equal(body(include(annotated)), body(header));
      assert.notEqual(annotated.archiveKey, original.archiveKey);
      await writeFile(typed.selectedUrl, "/* stale consumer */\n");
      await assert.rejects(
        prepare(typed.runtime),
        /Missing or stale C inputs/u,
      );
    });
  },
);

const program = `
const text = "Aaz09-_.!~*'();/?:@&=+$,# %\\0é中😀";
console.log(encodeURI(text));
console.log(encodeURIComponent(text));
console.log(encodeURIComponent(
  "\\x7f\\u0080\\u07ff\\u0800\\uffff\\u{10000}\\u{10ffff}",
));
console.log(encodeURI({
  toString() { return " /" + encodeURIComponent("/"); },
}));
for (const encode of [encodeURI, encodeURIComponent]) {
  for (const bad of ["\\ud800", "\\udfff", "\\ud800 "]) {
    try { encode(bad); }
    catch (error) { console.log(error.name, error.message); }
  }
}
`;

const smallCases = `
for (const encode of [encodeURI, encodeURIComponent]) {
  console.log(encode("A".repeat(253) + " ").length);
  for (const last of [" \\udfff", "\\ud800 "]) {
    try { encode("A".repeat(254) + last); }
    catch (error) { console.log(error.name, error.message); }
  }
  try { encode(" " + "A".repeat(254)); }
  catch (error) { console.log(error.name, error.message); }
  console.log(encode("A".repeat(244) + "\\u{1F600}").length);
  try { encode("A".repeat(251) + "\\u{1F600}"); }
  catch (error) {
    console.log("supplementary", error.name, error.message);
  }
}
`;

async function emitUser(
  host: CompilerHost,
  url: URL,
  runtime: RuntimeInputProvider,
) {
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", url.href], version: "0.0.0" },
    host,
    undefined,
    undefined,
    { runtime },
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  return emitted.stdout;
}

test(
  "URI native qualification compares public behavior and limits",
  { skip },
  async (t) => {
    assert.ok(nativeTarget);
    const target = nativeTarget;
    await withWorkspace(async (directory, host) => {
      const pair = await compose(directory, await readFile(fixture, "utf8"));
      const compare = await nativeComparison(
        host,
        target,
        pair,
        t.diagnostic.bind(t),
      );
      const path = new URL("behavior.js", directory);
      const behavior = await baseline("behavior.js");
      await writeFile(path, behavior);
      const [node, deno] = await Promise.all([
        host.run({
          command: "node",
          args: [fileURLToPath(path)],
          cwd: process.cwd(),
        }),
        host.run({
          command: "deno",
          args: ["run", "--quiet", fileURLToPath(path)],
          cwd: process.cwd(),
        }),
      ]);
      assert.equal(node.exitStatus, 0, node.stderr);
      assert.equal(deno.exitStatus, 0, deno.stderr);
      assert.equal(node.stdout, deno.stdout);
      for (const specialization of ["enabled", "disabled"] as const) {
        const source = compileFixture(behavior, "behavior.js", {
          specialization,
        });
        // eslint-disable-next-line no-await-in-loop -- Serial builds.
        await compare(
          `behavior (${specialization})`,
          source,
          (stdout, stderr) => {
            assert.equal(stdout, node.stdout);
            assert.equal(stderr, "");
          },
        );
      }

      const [driver, hook] = await Promise.all([
        baseline("resource.c"),
        baseline("hook.js"),
      ]);
      await compare(
        "resource limits",
        driver + "\n" + compileFixture(hook, "hook.js"),
        (stdout, stderr) => {
          assert.match(
            stdout,
            /^primitive smoke and combined limits passed$/mu,
          );
          assert.match(stdout, /^hook charge [1-9]\d*$/mu);
          assert.equal(
            stderr,
            "hook.js:11:18: error[OSEO2001]: " +
              "Maximum active native frame budget exceeded.\n" +
              "hook.js:6:23: error[OSEO2001]: Maximum call depth exceeded.\n" +
              "hook.js:11:18: error[OSEO2001]: Maximum call depth exceeded.\n" +
              "hook.js:11:18: error[OSEO2001]: Maximum call depth exceeded.\n",
          );
        },
      );
    });
  },
);

function compileFixture(
  source: string,
  sourceId: string,
  options?: Parameters<typeof compileSource>[2],
): string {
  const compiled = compileSource(babelFrontend, { source, sourceId }, options);
  assert.deepEqual(compiled.diagnostics, [], sourceId);
  assert.ok(compiled.mir);
  return cBackend.emit(compiled.mir).source;
}

async function nativeComparison(
  host: CompilerHost,
  target: NonNullable<typeof nativeTarget>,
  pair: Awaited<ReturnType<typeof compose>>,
  diagnostic: (message: string) => void,
) {
  const [control, selected] = await Promise.all([
    prepareNativeRuntime(host, nativeToolchain, target, pair.control),
    prepareNativeRuntime(host, nativeToolchain, target, pair.runtime),
  ]);
  assert.equal(
    control.assets.some((asset) => asset.generated != null),
    false,
  );
  const header = include(selected);
  assert.notEqual(selected.archiveKey, control.archiveKey);
  const compilerHost = process.versions.deno ? "Deno" : "Node.js";
  diagnostic(`${compilerHost} / ${target.name} / ${nativeBuildConfiguration}`);
  diagnostic(`C assets ${control.assetDigest}`);
  diagnostic(`selected assets ${selected.assetDigest}`);
  diagnostic(`generated header ${header.generated?.digest}`);
  return async (
    label: string,
    source: string,
    verify: (stdout: string, stderr: string) => void,
  ) => {
    for (const forced of [false, true]) {
      const run = (
        runtime: RuntimeInputProvider,
        prepared: PreparedNativeRuntime,
      ) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "program.c" }],
            prebuiltObjectPaths: [],
          },
          label,
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          {
            environment: {
              variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
            },
          },
          runtime,
        );
      // eslint-disable-next-line no-await-in-loop -- Serial builds.
      const base = await run(pair.control, control);
      // eslint-disable-next-line no-await-in-loop -- Serial builds.
      const candidate = await run(pair.runtime, selected);
      assert.equal(base.exitStatus, 0, `${label} C: ${base.stderr}`);
      assert.equal(
        candidate.exitStatus,
        0,
        `${label} selected: ${candidate.stderr}`,
      );
      assert.equal(base.executed, true);
      assert.equal(candidate.executed, true);
      assert.equal(candidate.stdout, base.stdout, label);
      assert.equal(candidate.stderr, base.stderr, label);
      verify(base.stdout, base.stderr);
      diagnostic(
        `${label}: matched with ${forced ? "forced" : "ordinary"} collection`,
      );
    }
  };
}

test(
  "URI native qualification stops at the first failed append",
  { skip },
  async (t) => {
    assert.ok(nativeTarget);
    const target = nativeTarget;
    await withWorkspace(async (directory, host) => {
      const original = cRuntimeProvider.getRuntimeInput();
      const asset = original.assets.find(
        (entry) => entry.name === "runtime_string.c",
      );
      assert.equal(asset?.kind, "source");
      const before =
        "    if (length == 0u) return normal(oseo_undefined());\n" +
        "    OseoResult result = " +
        "string_builder_reserve(context, builder, length);\n";
      const release =
        "void oseo_internal_string_builder_release" +
        "(OseoStringBuilder *builder) {\n";
      const code = await readFile(asset.url, "utf8");
      for (const needle of [before, release])
        assert.equal(code.split(needle).length, 2);
      const url = new URL(asset.name, directory);
      await writeFile(
        url,
        code
          .replace(
            before,
            "    extern void uri_test_before_append(" +
              "OseoContext *, const OseoStringBuilder *, size_t);\n" +
              "    extern void uri_test_after_reserve(OseoResult);\n" +
              "    uri_test_before_append(context, builder, length);\n" +
              before +
              "    uri_test_after_reserve(result);\n",
          )
          .replace(
            release,
            release +
              "    extern void uri_test_release(const OseoStringBuilder *);\n" +
              "    uri_test_release(builder);\n",
          ),
      );
      const scan = await readFile(fixture, "utf8");
      const pair = await compose(directory, scan, true, {
        ...original,
        assets: original.assets.map((entry) =>
          entry === asset ? { name: asset.name, kind: asset.kind, url } : entry,
        ),
      });
      const compare = await nativeComparison(
        host,
        target,
        pair,
        t.diagnostic.bind(t),
      );
      const driver = await readFile(
        new URL("fixtures/private-uri-scan/failed-append.c", import.meta.url),
        "utf8",
      );
      const [realm, errors] = await Promise.all([
        baseline("realm.js"),
        baseline("errors.js"),
      ]);
      const source = compileFixture(`${realm}\n${errors}`, "uri-errors.js", {
        test262Host: true,
      });
      await compare(
        "capped errors and append failures",
        `${driver}\n${source}`,
        (stdout, stderr) => {
          assert.equal(stderr, "");
          assert.equal(
            stdout,
            "append 253 failed at length 254 " +
              "and released once (both encoders)\n" +
              "append 15 failed at length 14 " +
              "and released once (both encoders)\n" +
              "foreign URIError true true\nforeign TypeError true true\n" +
              "identity true true\nprivate cap 256 passed\n",
          );
        },
      );
    });
  },
);

test(
  "private URI archives isolate the selected scan and String cap",
  { skip },
  async (t) => {
    assert.ok(nativeTarget);
    const target = nativeTarget;
    await withWorkspace(async (directory, host, requests) => {
      t.diagnostic(`${target.name} / ${nativeBuildConfiguration}`);
      const source = await readFile(fixture, "utf8");
      const cappedDir = new URL("capped/", directory);
      await mkdir(cappedDir);
      const ordinary = await compose(directory, source);
      const capped = await compose(cappedDir, source, true);
      const prepare = (runtime: RuntimeInputProvider) =>
        prepareNativeRuntime(host, nativeToolchain, target, runtime);
      const [base, cap, chosen, chosenCap] = await Promise.all([
        prepare(ordinary.control),
        prepare(capped.control),
        prepare(ordinary.runtime),
        prepare(capped.runtime),
      ]);
      assert.equal(
        new Set(
          [base, cap, chosen, chosenCap].map((runtime) => runtime.archiveKey),
        ).size,
        4,
      );
      assert.notEqual(include(chosen).contents, include(chosenCap).contents);

      const url = new URL("program.js", directory);
      await writeFile(url, program + smallCases);
      const c = await emitUser(host, url, ordinary.control);
      assert.equal(await emitUser(host, url, ordinary.runtime), c);
      assert.equal(c.match(/\nint main\(/gu)?.length, 1);
      assert.doesNotMatch(c, /runtime_uri_scan/u);
      const direct = await runNativeCli(
        {
          args: ["build", "--emit-c", ordinary.input.url.href],
          version: "0.0.0",
        },
        host,
        undefined,
        undefined,
        { runtime: ordinary.runtime },
      );
      assert.equal(direct.exitStatus, 1);
      assert.match(direct.stderr, /private runtime entry/iu);
      const execute = (
        runtime: RuntimeInputProvider,
        prepared?: PreparedNativeRuntime,
        forced = true,
        reuse: "enabled" | "disabled" = "enabled",
        sourceName = "program.c",
      ) =>
        runNativeUnits(
          {
            prebuiltObjectPaths: [],
            sources: [{ source: c, sourceName }],
          },
          url.href,
          host,
          nativeToolchain,
          reuse,
          prepared,
          nativeBuildConfiguration,
          {
            environment: {
              variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
            },
          },
          runtime,
        );
      await assert.rejects(
        execute(ordinary.runtime, base),
        /different runtime asset set/u,
      );
      await assert.rejects(
        execute(capped.runtime, chosen),
        /different runtime asset set/u,
      );
      const baseConsumer = base.assets.find(
        (asset) => asset.name === privateUriScanConsumer,
      );
      assert.ok(baseConsumer);
      assert.ok(Object.isFrozen(chosen));
      assert.ok(Object.isFrozen(chosen.assets));
      assert.ok(chosen.assets.every(Object.isFrozen));
      assert.ok(Object.isFrozen(chosen.pinnedFiles));
      for (const pin of chosen.pinnedFiles) {
        assert.ok(Object.isFrozen(pin));
        assert.ok(Object.isFrozen(pin.fingerprint));
      }
      await assert.rejects(
        execute(ordinary.runtime, {
          ...chosen,
          assets: chosen.assets.map((asset) =>
            asset.name === privateUriScanConsumer
              ? { ...asset, contents: baseConsumer.contents }
              : asset,
          ),
        }),
        /private URI scan snapshot/u,
      );
      await assert.rejects(
        execute(ordinary.control, { ...base, archiveKey: chosen.archiveKey }),
        /private URI scan snapshot/u,
      );
      await assert.rejects(
        execute(ordinary.control, {
          ...base,
          archiveKey: chosen.archiveKey.replace("-scan-", "-ſcan-"),
        }),
        /private URI scan snapshot/u,
      );
      const unregistered = {
        getRuntimeInput: () => ({
          ...ordinary.runtime.getRuntimeInput(),
          generatedInputs: [],
        }),
      };
      requests.length = 0;
      const missing = await execute(unregistered);
      assert.equal(missing.exitStatus, 1);
      assert.match(missing.stderr, /needs a registered private scan/u);
      const missingUncached = await execute(
        unregistered,
        undefined,
        true,
        "disabled",
      );
      assert.equal(missingUncached.exitStatus, 1);
      assert.match(missingUncached.stderr, /needs a registered private scan/u);
      const reserved = await execute(
        unregistered,
        undefined,
        true,
        "disabled",
        privateUriScanHeaderName.toUpperCase(),
      );
      assert.equal(reserved.exitStatus, 1);
      assert.match(reserved.stderr, /header name is reserved/u);
      assert.equal(requests.length, 0);

      const compiledUri = () =>
        requests.some((request) =>
          request.args.some(
            (arg) =>
              arg === privateUriScanConsumer ||
              arg.endsWith(`/${privateUriScanConsumer}`),
          ),
        );
      const result = await execute(ordinary.control, base);
      assert.equal(result.exitStatus, 0, result.stderr);
      assert.match(result.stdout, /%F0%9F%98%80/u);
      requests.length = 0;
      const selected = await execute(ordinary.runtime, chosen);
      assert.equal(selected.exitStatus, 0, selected.stderr);
      assert.equal(selected.stdout, result.stdout);
      assert.ok(compiledUri(), "selected archive has its own cold build");
      assert.ok(
        !requests.some((request) =>
          request.args.some((arg) => arg.endsWith(privateUriScanHeaderName)),
        ),
        "the header is never compiled as a translation unit",
      );
      requests.length = 0;
      const warm = await execute(ordinary.runtime, chosen, false);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, result.stdout);
      assert.equal(compiledUri(), false, "the selected archive is reused");
      let reads = 0;
      const swapped = await execute(ordinary.control, {
        ...base,
        get archiveKey() {
          return reads++ === 0 ? base.archiveKey : chosen.archiveKey;
        },
      });
      assert.equal(swapped.exitStatus, 0, swapped.stderr);
      assert.equal(swapped.stdout, result.stdout);
      assert.equal(reads, 1);

      const markedConsumer = chosen.assets.find(
        (asset) => asset.name === privateUriScanConsumer,
      );
      assert.ok(markedConsumer);
      const markedControl = {
        ...baseConsumer,
        contents: markedConsumer.contents,
      };
      const mismatched = await execute(ordinary.control, {
        ...base,
        assets: base.assets.map((asset) =>
          asset === baseConsumer ? markedControl : asset,
        ),
      });
      assert.equal(mismatched.exitStatus, 1);
      assert.match(mismatched.stderr, /needs a registered private scan/u);

      const small = await execute(capped.control, cap);
      assert.equal(small.exitStatus, 0, small.stderr);
      assert.match(
        small.stdout,
        /256\nRangeError Invalid string length\.\nURIError/u,
      );
      assert.equal(
        small.stdout.match(/RangeError Invalid string length\./gu)?.length,
        6,
      );
      assert.equal(
        small.stdout.match(
          /256\nsupplementary RangeError Invalid string length\./gu,
        )?.length,
        2,
      );
      const candidate = await execute(capped.runtime, chosenCap);
      assert.equal(candidate.exitStatus, 0, candidate.stderr);
      assert.equal(candidate.stdout, small.stdout);

      const altered = await compose(
        directory,
        source
          .replace("unit >= 65", "unit >= 66")
          .replace("point < 0x80", "(point >> 7) === 0")
          .replace(
            "point < 0x800",
            "point === point && point >= 0 && (point & 1) !== 2 && " +
              "(point & 15) === (point & 15) && point < 0x800",
          ),
      );
      const assets = altered.runtime.getRuntimeInput().assets;
      const transitive = assets.find(
        (asset) => asset.name === privateStringHeaderName,
      );
      assert.ok(transitive);
      const undefinesSelection = new URL(privateStringHeaderName, directory);
      await writeFile(
        undefinesSelection,
        (await readFile(transitive.url, "utf8")) +
          "\n#undef OSEO_PRIVATE_URI_SCAN\n",
      );
      const variantHeader = { ...transitive, url: undefinesSelection };
      const variantAssets = assets.map((asset) =>
        asset === transitive ? variantHeader : asset,
      );
      const variantInput = registerPrivateUriScanInput(
        altered.input.url,
        altered.input.sourceDigest,
        altered.input.consumerDigest,
        await headerDigest(variantAssets),
      );
      const variant = {
        getRuntimeInput: () => ({
          ...altered.runtime.getRuntimeInput(),
          assets: variantAssets,
          generatedInputs: [variantInput],
        }),
      };
      await assert.rejects(
        execute(ordinary.runtime, chosen),
        /generated runtime input/u,
      );
      const uncached = await execute(variant, undefined, true, "disabled");
      assert.equal(uncached.exitStatus, 0, uncached.stderr);
      assert.match(uncached.stdout, /^%41az/u);
      const changed = await prepare(variant);
      assert.notEqual(changed.archiveKey, chosen.archiveKey);
      requests.length = 0;
      const changedCold = await execute(variant, changed);
      assert.equal(changedCold.exitStatus, 0, changedCold.stderr);
      assert.equal(changedCold.stdout, uncached.stdout);
      assert.ok(compiledUri(), "the altered entry has its own archive");
      requests.length = 0;
      const changedWarm = await execute(variant, changed);
      assert.equal(changedWarm.exitStatus, 0, changedWarm.stderr);
      assert.equal(changedWarm.stdout, uncached.stdout);
      assert.equal(compiledUri(), false, "the altered archive is reused");
      await writeFile(
        undefinesSelection,
        (await readFile(undefinesSelection, "utf8")) + "\n",
      );
      await assert.rejects(
        execute(variant, changed),
        /private URI scan C input/u,
      );
      await writeFile(
        capped.internalUrl,
        (await readFile(capped.internalUrl, "utf8")) +
          "\n#undef OSEO_PRIVATE_URI_SCAN\n",
      );
      await assert.rejects(
        execute(capped.runtime, chosenCap),
        /private URI scan C input/u,
      );
      await assert.rejects(
        prepare(capped.runtime),
        /Missing or stale C inputs/u,
      );
      const recapped = await compose(cappedDir, source);
      const refreshed = await prepare(recapped.runtime);
      assert.notEqual(refreshed.archiveKey, chosenCap.archiveKey);
      assert.notEqual(include(refreshed).contents, include(chosenCap).contents);
    });
  },
);
