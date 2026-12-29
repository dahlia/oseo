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

import {
  appendFile,
  copyFile,
  mkdir,
  open,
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
} from "../../../../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../../packages/runtime-c/src/index.ts";
import {
  readNativeImage,
  type NativeImage,
} from "../../../../packages/cli/src/native-symbols.ts";
import { runNativeCli } from "../../../native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
  hostCcLane,
} from "../../../native-toolchain.ts";

export const host: CompilerHost =
  Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value == null
    ? createNodeHost()
    : createDenoHost();
const target = targetForExecutionHost(host.executionHost!);
const fixture = (name: string) => new URL(name, import.meta.url);
const url = (entry: string) => fixture(entry + ".ts.txt");

function compose(header: URL): RuntimeInputProvider {
  const original = cRuntimeProvider.getRuntimeInput();
  const entries = ["readAt", "file", "settle", "abort"] as const;
  const trustedEntries = entries.map((entry) => url(entry).href);
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "read_bridge.h", url: header },
        {
          kind: "source",
          name: "read_bridge.c",
          url: fixture("read_bridge.c"),
        },
        { kind: "header", name: "ring.h", url: fixture("ring.h") },
        {
          kind: "header",
          name: "dispatch_io.h",
          url: fixture("dispatch_io.h"),
        },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "read_bridge.h",
          header: "read_bridge.h",
          provider: "read_bridge.c",
          url: fixture("read.ffi.d.ts"),
          trustedEntries,
        },
        ...entries.map((entry) => ({
          kind: "private-ffi-entry" as const,
          url: url(entry),
          name: "read_" + entry + ".c",
          exportName: entry,
          symbol: "oseo_private_entry_ffi_read_" + entry.toLowerCase(),
        })),
      ],
      privateIntrinsicModule: [
        { canonicalId: "oseo:private/realm", trustedImporters: trustedEntries },
        {
          canonicalId: "oseo:private/operation",
          trustedImporters: trustedEntries,
        },
      ],
    }),
  };
}

interface ReadCase {
  readonly size: number;
  readonly offset: number;
  readonly length: number;
  readonly seed: number;
}

async function crossLink(
  directory: string,
  runtime: RuntimeInputProvider,
): Promise<void> {
  const cross = describeTarget("linux-aarch64-musl");
  const prepared = await prepareNativeRuntime(
    host,
    nativeToolchain,
    cross,
    runtime,
    "optimized",
  );
  const staged = join(directory, "musl");
  await mkdir(staged);
  const driver = join(staged, "driver.c");
  await copyFile(fixture("driver.c"), driver);
  for (const asset of prepared.assets) {
    // eslint-disable-next-line no-await-in-loop -- Bound concurrent writes.
    await writeFile(join(staged, asset.name), asset.contents);
  }
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: "optimized",
    compilerPath: prepared.compilerPath,
    environment: prepared.toolchainEnvironment,
    generatedSourcePath: driver,
    runtimeDirectory: staged,
    runtimeSourcePaths: prepared.assets
      .filter((asset) => asset.kind === "source")
      .map((asset) => join(staged, asset.name)),
    workingDirectory: staged,
    target: cross,
  });
  for (const request of plan.requests) {
    // eslint-disable-next-line no-await-in-loop -- Build in plan order.
    const result = await host.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  const bytes = await readFile(plan.executablePath);
  assert.equal(bytes.readUInt16LE(18), 183);
  const image: NativeImage = readNativeImage(cross, bytes);
  assert.deepEqual(image.libraries, []);
  for (const name of [
    "read_publish",
    "oseo_private_entry_ffi_read_readat",
    "oseo_ffi_completion_post",
  ])
    assert.ok(image.defined.has(name), name);
}

/** Build the private reader once per suite. Each comparison creates a
 * regular file and observes only the bytes of one read, never a schedule. */
export async function withReadProbe(
  archive: boolean,
  observe: (
    compare: (input: ReadCase) => Promise<void>,
    report: string,
  ) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-read-"));
  try {
    const executable = join(directory, "probe");
    const header = pathToFileURL(join(directory, "read_bridge.h"));
    await copyFile(fixture("read_bridge.h"), header);
    const runtime = compose(header);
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
          s.symbol === "read_reserve" &&
          s.kind === "bundled" &&
          s.source === "read_bridge.c",
      ),
    );

    const file = join(directory, "input");
    const run = async (args: readonly string[], collect: boolean) => {
      const result = await host.run({
        command: executable,
        cwd: directory,
        args,
        environment: {
          variables: collect ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
        },
      });
      assert.equal(result.exitStatus, 0, result.stderr + result.stdout);
      return result.stdout.trim();
    };
    if (archive) assert.match(await run([], true), /read-at ok/u);
    await observe(async ({ size, offset, length, seed }) => {
      const bytes = Buffer.alloc(size);
      for (let i = 0; i < size; i++) bytes[i] = seed + i * 17 + (i >>> 8);
      await writeFile(file, bytes);
      const handle = await open(file, "r");
      const destination = Buffer.alloc(length);
      try {
        const { bytesRead } = await handle.read(destination, 0, length, offset);
        const expected = destination.subarray(0, bytesRead).toString("hex");
        for (const collect of [false, true]) {
          // eslint-disable-next-line no-await-in-loop -- One read at a time.
          const result = await run(
            [file, String(offset), String(length)],
            collect,
          );
          const [backend, actual, fallback, worker] = result.split("\n");
          assert.match(backend!, /^backend=(io_uring|pread|dispatch_io)/u);
          assert.equal(actual, expected, result);
          assert.match(fallback!, /^backend=pread fallback=[1-9]/u);
          assert.equal(worker ?? "", expected, result);
        }
      } finally {
        await handle.close();
      }
    }, cold.stdout.trim());
    if (!archive) return;
    const warm = await build(driver);
    assert.equal(warm.exitStatus, 0, warm.stderr);
    assert.match(warm.stdout, /read-at ok/u);
    const program = join(directory, "main.js");
    await writeFile(program, "console.log(typeof readAt);");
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
    if (!hostCcLane) await crossLink(directory, runtime);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}
