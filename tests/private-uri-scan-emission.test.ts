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
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runtimeArchiveCache } from "../tools/runtime-archive-cache.ts";
import { stageJsr } from "../tools/release/stage.ts";
import { isObject } from "../tools/value-kinds.ts";
import { cBackend } from "../packages/backend-c/src/index.ts";
import {
  prepareNativeRuntime,
  runNativeUnits,
  type PreparedNativeRuntime,
} from "../packages/cli/src/index.ts";
import {
  compileSource,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import type {
  CompilerHost,
  ProcessRequest,
  RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { renderUriScan } from "../packages/cli/tools/generate-uri-scan.ts";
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
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const concrete = process.versions.deno ? createDenoHost() : createNodeHost();
const runtime = cRuntimeProvider.getRuntimeInput();
const headerName = "runtime_uri_scan.generated.h";
const consumerName = "runtime_uri.c";
const scanSource = new URL(
  "../packages/runtime-c/runtime-src/uri-encode.ts.txt",
  import.meta.url,
);
const stringLimit = "#define OSEO_MAX_STRING_LENGTH ((size_t)536870888u)\n";

async function withWorkspace(
  action: (
    directory: URL,
    host: CompilerHost,
    requests: ProcessRequest[],
    failures: string[],
  ) => Promise<void>,
): Promise<void> {
  const path = await concrete.makeTemporaryDirectory("oseo-uri-scan-");
  const cache = concrete.cache;
  assert.ok(cache);
  const requests: ProcessRequest[] = [];
  const failures: string[] = [];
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
    async run(request) {
      requests.push(request);
      const result = await concrete.run(request);
      if (result.exitStatus !== 0) failures.push(result.stderr);
      return result;
    },
  };
  try {
    await action(pathToFileURL(`${path}/`), host, requests, failures);
  } finally {
    await concrete.remove(path);
  }
}

function replaceAsset(name: string, url: URL): RuntimeInputProvider {
  assert.ok(
    runtime.assets.some((asset) => asset.name === name),
    name,
  );
  return {
    getRuntimeInput: () => ({
      ...runtime,
      assets: runtime.assets.map((asset) =>
        asset.name === name ? { ...asset, url } : asset,
      ),
    }),
  };
}

async function capRuntime(directory: URL, limit: number) {
  const name = "runtime_internal.h";
  const asset = runtime.assets.find((candidate) => candidate.name === name);
  assert.ok(asset);
  const original = await readFile(asset.url, "utf8");
  assert.equal(original.split(stringLimit).length, 2);
  const url = new URL(`runtime-internal-${limit}.h`, directory);
  await writeFile(
    url,
    original.replace(
      stringLimit,
      `#define OSEO_MAX_STRING_LENGTH ((size_t)${limit}u)\n`,
    ),
  );
  return replaceAsset(name, url);
}

function commandsRead(requests: readonly ProcessRequest[], path: string) {
  return requests.some(({ args }) =>
    args.some((arg) => arg === path || arg.endsWith(`/${path}`)),
  );
}

test("the shipped header maintains the proved URI body shape", async () => {
  const asset = runtime.assets.find(
    (candidate) => candidate.name === headerName,
  );
  assert.equal(asset?.kind, "header");
  const header = await readFile(asset.url, "utf8");
  assert.match(header, /OSEO_MAX_STRING_LENGTH <= UINT32_C\(536870888\)/u);
  assert.match(header, /\(uint32_t\)string_object\(string_value\)->length/u);
  assert.equal(
    header.match(/string_object\(string_value\)->units\[/gu)?.length,
    2,
  );
  assert.match(
    header,
    /struct \{\s+uint16_t units\[3\];\s+volatile uint8_t digits\[4\]\[2\]/u,
  );
  assert.equal(header.match(/\+\+scan_count;/gu)?.length, 10);
  assert.match(header, /scan_octet < scan_count/u);
  assert.equal(header.match(/builder, scan_span\.units, 1u\)/gu)?.length, 1);
  assert.equal(header.match(/builder, scan_span\.units, 3u\)/gu)?.length, 1);
  assert.equal(header.match(/return appended;/gu)?.length, 2);
  assert.equal(header.match(/return uri_error\(/gu)?.length, 3);
  assert.doesNotMatch(header, /oseo_roots|oseo_private_|finishString/u);
});

const program = 'console.log(encodeURIComponent("Aaz😀"));\n';
const ordinaryOutput = "Aaz%F0%9F%98%80\n";
const variantOutput = "%41az%F0%9F%98%80\n";

test(
  "the shipped URI scan participates in ordinary runtime archives",
  { skip },
  async () => {
    assert.ok(nativeTarget);
    const target = nativeTarget;
    await withWorkspace(async (directory, host, requests, failures) => {
      const url = new URL("program.js", directory);
      await writeFile(url, program);
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", url.href], version: "0.0.0" },
        host,
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.equal(emitted.stdout.match(/\nint main\(/gu)?.length, 1);
      assert.doesNotMatch(emitted.stdout, /runtime_uri_scan/u);
      const execute = (
        provider: RuntimeInputProvider,
        prepared?: PreparedNativeRuntime,
        reuse: "enabled" | "disabled" = "enabled",
        sourceName = "program.c",
      ) =>
        runNativeUnits(
          {
            prebuiltObjectPaths: [],
            sources: [{ source: emitted.stdout, sourceName }],
          },
          url.href,
          host,
          nativeToolchain,
          reuse,
          prepared,
          nativeBuildConfiguration,
          { environment: { variables: {} } },
          provider,
        );
      const workingDirectory = fileURLToPath(directory);
      const cache = await runtimeArchiveCache(
        host,
        nativeToolchain,
        cRuntimeProvider,
        target,
        workingDirectory,
      );
      const prepare = (provider: RuntimeInputProvider) =>
        prepareNativeRuntime(host, nativeToolchain, target, provider);
      const baseline = await prepare(cRuntimeProvider);
      assert.equal(cache.key, `oseo-runtime-v1-${baseline.archiveKey}`);
      const capped = await prepare(await capRuntime(directory, 256));
      const contents = (prepared: PreparedNativeRuntime) =>
        prepared.assets.find((asset) => asset.name === headerName)?.contents;
      assert.equal(contents(capped), contents(baseline));
      assert.notEqual(capped.archiveKey, baseline.archiveKey);

      requests.length = 0;
      const collision = await execute(
        cRuntimeProvider,
        undefined,
        "disabled",
        headerName.toUpperCase(),
      );
      assert.equal(collision.exitStatus, 1);
      assert.match(
        collision.stderr,
        /collides with the generated source name/u,
      );
      assert.equal(requests.length, 0);

      const run = async (
        provider: RuntimeInputProvider,
        expected: string,
        prepared?: PreparedNativeRuntime,
        reuse?: "disabled",
      ) => {
        requests.length = 0;
        const result = await execute(provider, prepared, reuse);
        assert.equal(result.exitStatus, 0, result.stderr);
        assert.equal(result.stdout, expected);
      };

      await run(cRuntimeProvider, ordinaryOutput);
      assert.ok(commandsRead(requests, consumerName));
      assert.equal(commandsRead(requests, headerName), false);
      await run(cRuntimeProvider, ordinaryOutput, baseline);
      assert.equal(commandsRead(requests, consumerName), false);
      assert.ok(commandsRead(requests, cache.path));

      requests.length = 0;
      const compiled = compileSource(babelFrontend, {
        source: program,
        sourceId: url.href,
      });
      assert.ok(compiled.mir);
      await withNativeFixture(
        {
          backend: cBackend,
          host,
          input: compiled.mir,
          operation: "execute",
          runtime: cRuntimeProvider,
          target,
          toolchain: nativeToolchain,
        },
        (result) => {
          assert.equal(result.exitStatus, 0, result.stderr);
          assert.equal(result.stdout, ordinaryOutput);
        },
      );
      assert.equal(commandsRead(requests, consumerName), false);
      assert.ok(commandsRead(requests, cache.path));

      const header = contents(baseline);
      assert.ok(header);
      const clone = new URL(headerName, directory);
      await writeFile(clone, header);
      const variant = replaceAsset(headerName, clone);
      const held = await prepare(variant);
      assert.equal(held.archiveKey, baseline.archiveKey);
      await assert.rejects(
        execute(variant, baseline),
        /different runtime asset set/u,
      );

      const source = await readFile(scanSource, "utf8");
      await writeFile(
        clone,
        await renderUriScan(source.replace("unit >= 65", "unit >= 66")),
      );
      const changed = await prepare(variant);
      assert.notEqual(changed.archiveKey, held.archiveKey);
      await run(variant, ordinaryOutput, held);
      assert.ok(commandsRead(requests, cache.path));
      await run(variant, variantOutput, changed);
      assert.ok(commandsRead(requests, consumerName));
      await run(variant, variantOutput);
      assert.equal(commandsRead(requests, consumerName), false);
      assert.ok(
        commandsRead(requests, `liboseo-runtime-${changed.archiveKey}.a`),
      );
      await run(variant, variantOutput, undefined, "disabled");
      assert.ok(commandsRead(requests, consumerName));
      assert.equal(
        commandsRead(requests, `liboseo-runtime-${changed.archiveKey}.a`),
        false,
      );
      await writeFile(clone, header);
      assert.equal((await prepare(variant)).archiveKey, baseline.archiveKey);

      const wider = await capRuntime(directory, 536_870_889);
      failures.length = 0;
      const refusal = await execute(wider, undefined, "disabled");
      assert.equal(refusal.exitStatus, 1);
      assert.match(
        failures.join("\n"),
        /The URI scan needs the proved String index range/u,
      );
    });
  },
);

test(
  "the shipped encoders stop at the second escaped triplet",
  { skip },
  async () => {
    await withWorkspace(async (directory, host) => {
      const url = new URL("cap.js", directory);
      await writeFile(
        url,
        `
for (const encode of [encodeURI, encodeURIComponent]) {
  console.log(encode("A".repeat(244) + "😀").length);
  try {
    encode("A".repeat(251) + "😀");
    throw new Error("the second triplet exceeded the String cap");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    console.log(error.name);
  }
}
`,
      );
      const result = await runNativeCli(
        {
          args: ["run", url.href],
          execution: {
            environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
          },
          version: "0.0.0",
        },
        host,
        undefined,
        undefined,
        { runtime: await capRuntime(directory, 256) },
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      assert.equal(result.stdout, "256\nRangeError\n256\nRangeError\n");
    });
  },
);

const allocationProbe = `
#include <stdio.h>
#include <stdlib.h>

static size_t uri_probe_triplets;
static bool uri_probe_released;

static OseoResult uri_probe_append(
    OseoContext *context, OseoStringBuilder *builder,
    const uint16_t *units, size_t count
) {
    if (count == 3u) {
        uri_probe_triplets++;
        if (uri_probe_triplets > 2u) abort();
        if (uri_probe_triplets == 2u) {
            if (builder->length != 254u || builder->capacity != 256u) abort();
            context->fail_allocation_at = context->allocation_attempts + 1u;
        }
    }
    return oseo_internal_string_builder_append(context, builder, units, count);
}

static void uri_probe_release(OseoStringBuilder *builder) {
    if (uri_probe_released || uri_probe_triplets != 2u) abort();
    if (builder->units == NULL || builder->length != 254u) abort();
    uri_probe_released = true;
    oseo_internal_string_builder_release(builder);
    if (builder->units != NULL) abort();
    fputs("URI probe released the String builder\\n", stderr);
}

#define oseo_internal_string_builder_release uri_probe_release
`;

test(
  "URI allocation failure releases the builder without a third append",
  { skip },
  async () => {
    await withWorkspace(async (directory, host) => {
      const consumer = runtime.assets.find(
        (asset) => asset.name === consumerName,
      );
      assert.ok(consumer);
      const original = await readFile(consumer.url, "utf8");
      const site = "static OseoResult uri_encode(";
      const include = `#include "${headerName}"`;
      assert.equal(original.split(site).length, 2);
      assert.equal(original.split(include).length, 2);
      const instrumented = original
        .replace(site, allocationProbe + site)
        .replace(
          include,
          [
            "#define oseo_internal_string_builder_append uri_probe_append",
            include,
            "#undef oseo_internal_string_builder_append",
          ].join("\n"),
        );
      const source = new URL(consumerName, directory);
      const url = new URL("fault.js", directory);
      await writeFile(source, instrumented);
      await writeFile(url, 'encodeURIComponent("A".repeat(251) + "😀");\n');
      const result = await runNativeCli(
        {
          args: ["run", url.href],
          execution: { environment: { variables: {} } },
          version: "0.0.0",
        },
        host,
        undefined,
        undefined,
        { runtime: replaceAsset(consumerName, source) },
      );
      assert.equal(result.exitStatus, 1, result.stderr);
      assert.match(result.stderr, /OSEO2001.*String allocation failed/u);
      assert.equal(
        result.stderr.match(/URI probe released the String builder/gu)?.length,
        1,
      );
    });
  },
);

test(
  "Deno reads the staged URI runtime from its remote asset URLs",
  { skip },
  async (t) => {
    if (!process.versions.deno) {
      t.skip("requires the Deno compiler host");
      return;
    }
    await withWorkspace(async (directory, host) => {
      const root = fileURLToPath(new URL("../", import.meta.url));
      const staged = new URL("jsr/", directory);
      stageJsr(
        root,
        fileURLToPath(staged),
        [
          {
            directory: "runtime-c",
            name: "@oseo/runtime-c",
            dependencies: { "@oseo/compiler": "workspace:*" },
          },
        ],
        "0.0.0",
      );
      const packageRoot = new URL("runtime-c/", staged);
      const paths = [
        "src/index.ts",
        ...runtime.assets.map(({ name }) => `native/${name}`),
      ];
      const files = new Map(
        await Promise.all(
          paths.map(
            async (path) =>
              [path, await readFile(new URL(path, packageRoot))] as const,
          ),
        ),
      );
      const observed: string[] = [];
      const server = createServer((request, response) => {
        const route = request.url ?? "";
        observed.push(route);
        const good = route.startsWith("/ok/");
        const path = route.slice(good ? "/ok/".length : "/missing/".length);
        const file = files.get(path);
        if (file == null || (!good && path === `native/${headerName}`)) {
          response.writeHead(404).end();
          return;
        }
        response.setHeader(
          "content-type",
          path.endsWith(".ts") ? "application/typescript" : "text/plain",
        );
        response.end(file);
      });
      const listening = once(server, "listening");
      server.listen(0, "127.0.0.1");
      await listening;
      try {
        const address = server.address();
        assert.ok(isObject(address));
        const origin = `http://127.0.0.1:${address.port}`;
        const programUrl = new URL("remote-uri.js", directory);
        await writeFile(programUrl, program);
        const execute = async (mode: "ok" | "missing") => {
          const moduleUrl = `${origin}/${mode}/src/index.ts`;
          const loaded: { readonly cRuntimeProvider: RuntimeInputProvider } =
            await import(moduleUrl);
          const result = await runNativeCli(
            {
              args: ["run", "--no-runtime-archive-reuse", programUrl.href],
              execution: { environment: { variables: {} } },
              version: "0.0.0",
            },
            host,
            undefined,
            undefined,
            { runtime: loaded.cRuntimeProvider },
          );
          if (result.exitStatus !== 0) throw new Error(result.stderr);
          return result.stdout;
        };
        assert.equal(await execute("ok"), ordinaryOutput);
        assert.ok(observed.includes(`/ok/native/${headerName}`));
        await assert.rejects(execute("missing"), /404/u);
        assert.ok(observed.includes(`/missing/native/${headerName}`));
      } finally {
        const closed = once(server, "close");
        server.close();
        await closed;
      }
    });
  },
);
