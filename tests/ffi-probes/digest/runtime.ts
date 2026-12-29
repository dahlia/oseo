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
import { existsSync } from "node:fs";
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../../../packages/cli/src/index.ts";
import {
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";
import { readNativeImage } from "../../../packages/cli/src/native-symbols.ts";
import { runNativeCli } from "../../native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../native-toolchain.ts";

export const host: CompilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const target = targetForExecutionHost(host.executionHost!);
const fixture = (name: string) => new URL(name, import.meta.url);

export const missingHeaders: string | undefined =
  target?.operatingSystem === "linux" &&
  !existsSync("/usr/include/openssl/evp.h")
    ? "SHA-256 probe requires OpenSSL 3 or 4 development headers " +
      "(/usr/include/openssl/evp.h, libssl-dev or openssl-devel)"
    : undefined;

/** Expand the matching execution target's SDK into one keyed header.
 * No host header path reaches the runtime build or a cross compilation.
 */
async function sdkHeader(directory: string): Promise<URL> {
  const source = join(directory, "sdk.c");
  await copyFile(fixture("sdk.c"), source);
  const plan = nativeToolchain.createBuildPlan({
    target: target!,
    runtimeDirectory: directory,
    workingDirectory: directory,
    runtimeSourcePaths: [source],
    generatedSourcePath: join(directory, "unused.c"),
    buildConfiguration: nativeBuildConfiguration,
  });
  const compile = plan.requests[0]!;
  const flags = compile.args.slice(0, compile.args.indexOf("-c"));
  if (target!.operatingSystem === "linux") {
    flags.push(
      "-idirafter",
      "/usr/include/x86_64-linux-gnu",
      "-idirafter",
      "/usr/include",
    );
  } else {
    const sdk = await host.run({
      command: "xcrun",
      args: ["--sdk", "macosx", "--show-sdk-path"],
      cwd: directory,
    });
    assert.equal(sdk.exitStatus, 0, sdk.stderr);
    flags.push("-idirafter", join(sdk.stdout.trim(), "usr/include"));
  }
  const output = join(directory, "expanded.h");
  const preprocessed = await host.run({
    ...compile,
    args: [...flags, "-E", "-P", source, "-o", output],
  });
  assert.equal(preprocessed.exitStatus, 0, preprocessed.stderr);
  const url = pathToFileURL(join(directory, "digest_sdk.h"));
  await writeFile(
    url,
    "#pragma GCC system_header\n" + (await readFile(output, "utf8")),
  );
  return url;
}

function compose(header: URL, sdk: URL): RuntimeInputProvider {
  const wrapper = fixture("wrapper.ts.txt");
  const sync = fixture("sync.ts.txt");
  const trustedEntries = [wrapper.href, sync.href];
  const original = cRuntimeProvider.getRuntimeInput();
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "digest_bridge.h", url: header },
        { kind: "header", name: "digest_sdk.h", url: sdk },
        {
          kind: "source",
          name: "digest_bridge.c",
          url: fixture("digest_bridge.c"),
        },
        {
          kind: "source",
          name: "digest_provider.c",
          url: fixture("provider.c"),
        },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "digest_bridge.h",
          header: "digest_bridge.h",
          provider: "digest_bridge.c",
          url: fixture("digest.ffi.d.ts"),
          trustedEntries,
        },
        {
          kind: "private-ffi-entry",
          url: wrapper,
          name: "digest.c",
          exportName: "digest",
          symbol: "oseo_private_entry_ffi_digest_async",
        },
        {
          kind: "private-ffi-entry",
          url: sync,
          name: "digest_sync.c",
          exportName: "sync",
          symbol: "oseo_private_entry_ffi_digest_sync",
        },
      ],
      privateIntrinsicModule: [
        { canonicalId: "oseo:private/realm", trustedImporters: trustedEntries },
        {
          canonicalId: "oseo:private/operation",
          trustedImporters: [wrapper.href],
        },
      ],
    }),
  };
}

/** Cases use a deterministic byte pattern with guard bytes around views. */
export interface DigestCase {
  readonly kind: "buffer" | "uint8" | "uint16" | "data";
  readonly state: "ordinary" | "detached" | "shared";
  readonly offset: number;
  readonly length: number;
  readonly seed: number;
  readonly step: number;
}

export type RunDigest = (
  input: DigestCase,
  collect: boolean,
) => Promise<string>;

/** Compare the probe with the current compiler host's Web Crypto. */
export async function compareDigest(
  run: RunDigest,
  input: DigestCase,
): Promise<void> {
  const { kind, state, offset, length, seed, step } = input;
  const total = kind === "buffer" ? length : offset + length + 5;
  const storage =
    state === "shared" ? new SharedArrayBuffer(total) : new ArrayBuffer(total);
  const bytes = new Uint8Array(storage);
  for (let i = 0; i < total; i++) bytes[i] = seed + i * step;
  const data =
    kind === "buffer"
      ? storage
      : kind === "data"
        ? new DataView(storage, offset, length)
        : kind === "uint16"
          ? new Uint16Array(storage, offset, length / 2)
          : new Uint8Array(storage, offset, length);
  if (state === "detached") {
    assert.ok(storage instanceof ArrayBuffer);
    storage.transfer();
  }
  let expected: string;
  try {
    // SAFETY: Only the shared negative cases violate the input type.
    // Pass those unchanged to observe Web IDL rejection on each host.
    const source = data as Parameters<typeof crypto.subtle.digest>[1];
    const pending = crypto.subtle.digest("SHA-256", source);
    if (state === "ordinary") bytes.fill(0);
    expected = Buffer.from(await pending).toString("hex");
  } catch (error) {
    assert.ok(error instanceof TypeError);
    // Node rejects a detached DataView. Deno copies zero bytes.
    if (state === "detached" && kind === "data") {
      expected = Buffer.from(
        await crypto.subtle.digest("SHA-256", new ArrayBuffer(0)),
      ).toString("hex");
    } else {
      assert.equal(state, "shared");
      expected = "TypeError";
    }
  }
  for (const collect of [false, true]) {
    // eslint-disable-next-line no-await-in-loop -- One process at a time.
    assert.equal(await run(input, collect), expected, JSON.stringify(input));
  }
}

/** Build once and keep a private executable for generated observations. */
export async function withDigestProbe(
  archive: boolean,
  observe: (run: RunDigest, report: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-digest-"));
  try {
    const executable = join(directory, "probe");
    const header = pathToFileURL(join(directory, "digest_bridge.h"));
    await copyFile(fixture("digest_bridge.h"), header);
    const runtime = compose(header, await sdkHeader(directory));
    const cache = host.cache!;
    let published = 0;
    const isolated: CompilerHost = {
      ...host,
      cache: {
        acquireFileLock: (path) => cache.acquireFileLock(path),
        hasFile: (path) => cache.hasFile(path),
        async getDirectory(name) {
          const path = join(directory, name);
          await mkdir(path, { recursive: true });
          return path;
        },
        async publishFile(source, destination) {
          await cache.publishFile(source, destination);
          published++;
        },
      },
      async run(request) {
        if (request.command.startsWith(request.cwd + sep))
          await copyFile(request.command, executable);
        return await host.run(request);
      },
    };
    const prepare = () =>
      prepareNativeRuntime(
        isolated,
        nativeToolchain,
        target!,
        runtime,
        nativeBuildConfiguration,
      );
    const prepared = await prepare();
    const build = (source: string) =>
      runNativeUnits(
        {
          sources: [{ source, sourceName: "driver.c" }],
          prebuiltObjectPaths: [],
        },
        "driver.c",
        isolated,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        undefined,
        runtime,
      );
    const driver = await readFile(fixture("driver.c"), "utf8");
    const cold = await build(driver);
    assert.equal(cold.exitStatus, 0, cold.stderr + cold.stdout);
    assert.equal(published, 1);
    assert.ok(
      cold.nativeSymbols?.some(
        (s) =>
          s.symbol === "digest_start" &&
          s.kind === "bundled" &&
          s.source === "digest_bridge.c",
      ),
    );
    const image = readNativeImage(target!, await readFile(executable));
    assert.ok(!image.libraries.some((name) => name.includes("libcrypto")));
    if (archive) {
      const forced = await host.run({
        command: executable,
        args: [],
        cwd: directory,
        environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } },
      });
      assert.equal(forced.exitStatus, 0, forced.stderr);
      assert.match(forced.stdout, /digest ok/u);
    }
    await observe(async (input, collect) => {
      const result = await host.run({
        command: executable,
        cwd: directory,
        args: [
          input.kind,
          input.state,
          input.offset,
          input.length,
          input.seed,
          input.step,
        ].map(String),
        environment: {
          variables: collect ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
        },
      });
      assert.equal(result.exitStatus, 0, result.stderr);
      return result.stdout.trim();
    }, cold.stdout);
    if (!archive) return;
    const warm = await build(driver);
    assert.equal(warm.exitStatus, 0, warm.stderr);
    assert.equal(warm.stdout, cold.stdout);
    const program = join(directory, "main.js");
    await writeFile(program, "console.log(typeof crypto);");
    const emitted = await runNativeCli(
      { version: "0.0.0", args: ["build", "--emit-c", program] },
      isolated,
      undefined,
      undefined,
      { runtime },
    );
    assert.equal(emitted.exitStatus, 0, emitted.stderr);
    const standalone = await build(emitted.stdout);
    assert.equal(standalone.exitStatus, 0, standalone.stderr);
    assert.equal(standalone.stdout, "undefined\n");
    assert.equal(published, 1);
    await appendFile(header, "\n");
    await assert.rejects(build(driver), /generated runtime input/u);
    assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}
