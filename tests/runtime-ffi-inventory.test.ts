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
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  ffiAdapterName,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
const fixture = (name: string) =>
  new URL("fixtures/ffi-inventory/" + name, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();
const entryUrl = fixture("entry.ts");
function inventoryRuntime(header: URL): RuntimeInputProvider {
  return {
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: "gated.h", url: header },
        { kind: "source", name: "gated.c", url: fixture("gated.c") },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: "math.h",
          header: "math.h",
          url: fixture("math.ffi.d.ts"),
          trustedEntries: [entryUrl.href],
        },
        {
          kind: "ffi-adapter",
          moduleIndex: 1,
          name: "internal_ffi_1.c",
          logicalHeader: "gated.h",
          header: "gated.h",
          provider: "gated.c",
          url: fixture("gated.ffi.d.ts"),
          trustedEntries: [entryUrl.href],
        },
        {
          kind: "private-ffi-entry",
          url: entryUrl,
          name: "inventory.c",
          exportName: "probe",
          symbol: "oseo_private_entry_inventory",
        },
      ],
    }),
  };
}

function inspectProvider(path: string, executable: string, log: string) {
  const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 } as const;
  if (nativeTarget?.operatingSystem === "linux") {
    const versions = execFileSync(
      "readelf",
      ["-W", "--dyn-syms", "-V", path],
      options,
    );
    const index = /UND ldexp@GLIBC_2\.2\.5 \((\d+)\)/u.exec(versions)?.[1];
    assert.ok(index);
    const math = versions.split("File: libm.so.6")[1]?.split("File:")[0];
    assert.ok(
      math
        ?.split("\n")
        .some(
          (line) =>
            line.includes("Name: GLIBC_2.2.5 ") &&
            line.trimEnd().endsWith("Version: " + index),
        ),
    );
    const binding = log
      .split("\n")
      .find(
        (line) =>
          line.includes("binding file " + executable + " ") &&
          line.includes("symbol `ldexp'"),
      );
    assert.match(binding ?? "", /to .*\/libm\.so\.6 .*GLIBC_2\.2\.5/u);
  } else {
    const symbols = execFileSync("nm", ["-m", path], options);
    assert.match(
      symbols,
      /\(undefined\) external _ldexp \(from libSystem\)$/mu,
    );
    assert.match(log, /libSystem\.B\.dylib/u);
  }
}

test(
  "the composed adapters use the approved libraries and archive",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-inventory-"));
    try {
      const header = pathToFileURL(join(directory, "gated.h"));
      await copyFile(fixture("gated.h"), header);
      const runtime = inventoryRuntime(header);
      const cache = concrete.cache!;
      const published: string[] = [];
      const compiled: string[] = [];
      let links = 0;
      let executable = "";
      const saved = join(directory, "cold");
      const host: CompilerHost = {
        ...concrete,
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
            published.push(destination);
          },
        },
        async run(request) {
          if (request.args.includes("-c")) {
            compiled.push(
              ...request.args.filter((arg) => /internal_ffi_\d\.c$/u.test(arg)),
            );
          }
          if (
            request.args.some((arg) => arg.endsWith(".a")) &&
            request.args.includes("-o")
          )
            links++;
          if (
            !hostCcLane &&
            links === 1 &&
            request.command.includes("/fixture-") &&
            !request.args.length
          ) {
            executable = request.command;
            await copyFile(executable, saved);
          }
          return concrete.run(request);
        },
      };
      const prepare = () =>
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
      const input = runtime.getRuntimeInput();
      await assert.rejects(
        prepareNativeRuntime(
          {
            ...host,
            run() {
              assert.fail("Unexpected tool invocation.");
            },
          },
          nativeToolchain,
          nativeTarget!,
          {
            getRuntimeInput: () => ({
              ...input,
              assets: [
                ...input.assets,
                { kind: "header", name: "math.h", url: header },
              ],
            }),
          },
        ),
        /Unregistered FFI target header/u,
      );
      const prepared = await prepare();
      const gated = prepared.assets.find((a) => a.name === "internal_ffi_1.c")!;
      assert.match(
        gated.contents,
        /#define _POSIX_C_SOURCE 200809L\n#include "runtime_internal.h"/u,
      );
      const driver = await readFile(fixture("driver.c"), "utf8");
      const variables = hostCcLane
        ? {}
        : nativeTarget!.operatingSystem === "linux"
          ? { LD_DEBUG: "bindings" }
          : { DYLD_PRINT_LIBRARIES: "1" };
      const run = (source: string) =>
        runNativeUnits(
          {
            sources: [{ source, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          { environment: { variables } },
          runtime,
        );
      const cold = await run(driver);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(compiled.length, 2);
      assert.equal(published.length, 1);
      assert.ok(published[0]!.includes(prepared.archiveKey));
      if (!hostCcLane) {
        assert.ok(executable);
        inspectProvider(saved, executable, cold.stderr);
        const symbols = execFileSync("nm", ["-A", "-g", published[0]!], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });
        assert.match(symbols, /internal_ffi_0-.*\bU _?ldexp$/mu);
        assert.match(symbols, /internal_ffi_1-.*\bU _?inventory_exponent$/mu);
        assert.match(symbols, /gated-.*\bT _?inventory_exponent$/mu);
      }
      const warm = await run(driver);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      const program = join(directory, "main.js");
      await writeFile(program, "console.log(42);");
      const emitted = await runNativeCli(
        { version: "0.0.0", args: ["build", "--emit-c", program] },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.doesNotMatch(emitted.stdout, /oseo_ffi_|oseo_private_entry_/u);
      const linked = await run(emitted.stdout);
      assert.equal(linked.stdout, "42\n", linked.stderr);
      assert.equal(compiled.length, 2);
      assert.equal(links, 3);
      await writeFile(header, (await readFile(header, "utf8")) + "\n");
      await assert.rejects(run(driver), /generated runtime input/u);
      assert.equal(links, 3);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "musl libc supplies ldexp to the static AArch64 link",
  { skip: crossSkip },
  async () => {
    const target = describeTarget("linux-aarch64-musl");
    const directory = await mkdtemp(
      join(tmpdir(), `oseo.a musl inventory -o fixture-${target.name} `),
    );
    try {
      const prepared = await prepareNativeRuntime(
        concrete,
        nativeToolchain,
        target,
        inventoryRuntime(fixture("gated.h")),
        "optimized",
      );
      const source = join(directory, "driver.c");
      await copyFile(fixture("driver.c"), source);
      await Promise.all(
        prepared.assets.map((a) =>
          writeFile(join(directory, a.name), a.contents),
        ),
      );
      const plan = nativeToolchain.createBuildPlan({
        buildConfiguration: "optimized",
        compilerPath: prepared.compilerPath,
        environment: prepared.toolchainEnvironment,
        generatedSourcePath: source,
        runtimeDirectory: directory,
        runtimeSourcePaths: prepared.assets
          .filter((a) => a.kind === "source")
          .map((a) => join(directory, a.name)),
        target,
        workingDirectory: directory,
      });
      const requests = [...plan.requests];
      const link = requests.pop()!;
      for (const request of requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const result = await concrete.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      // Zig's ELF driver prints the explicit -o value before the input
      // files. Use a bare filename so this boundary has no temporary
      // directory spelling or unquoted whitespace to recover.
      const output = basename(plan.executablePath);
      const built = await concrete.run({
        ...link,
        args: [
          ...link.args.map((arg) =>
            arg === plan.executablePath ? output : arg,
          ),
          "-v",
        ],
      });
      assert.equal(built.exitStatus, 0, built.stderr);
      const image = await readFile(plan.executablePath);
      assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
      assert.equal(image.readUInt16LE(18), 183);
      const symbols = elfSymbols(image);
      assert.ok(symbols.has(ffiAdapterName(original.abiVersion, 0, 0)));
      assert.ok(symbols.has("ldexp") && symbols.has("inventory_exponent"));
      // Zig cc does not forward --trace-symbol. Repeat its LLD invocation
      // with tracing and compare every loadable segment with the original.
      const invocation = built.stderr
        .split("\n")
        .find((line) => line.startsWith("ld.lld "));
      assert.ok(invocation, built.stderr);
      // Zig prints unquoted paths, including its cache directories.
      // After the output, this static link takes object files, archives
      // and single-word flags. Keep spaces inside each input path.
      const outputOption = ` -o ${output} `;
      const boundary = invocation.indexOf(outputOption);
      assert.ok(boundary > 0, invocation);
      const flags = invocation.slice(0, boundary);
      const inputs = invocation.slice(boundary + outputOption.length);
      assert.ok(inputs, invocation);
      const archive = realpathSync(plan.runtimeArchivePath!);
      const { variables } = prepared.toolchainEnvironment;
      const paths = [
        archive,
        plan.runtimeArchivePath,
        variables.ZIG_GLOBAL_CACHE_DIR,
        variables.ZIG_LOCAL_CACHE_DIR,
        variables.XDG_CACHE_HOME,
        variables.HOME,
      ];
      const files: string[] = [];
      let containsArchive = false;
      let path = "";
      for (const word of inputs.split(" ")) {
        if (!path && (word === "--as-needed" || word === "-L/")) {
          files.push(word);
          continue;
        }
        path = path ? path + " " + word : word;
        if (!/\.[oa]$/u.test(path)) continue;
        // A shorter prefix can itself be an unrelated existing file.
        if (paths.some((input) => input?.startsWith(path + " "))) continue;
        const input = resolve(link.cwd, path);
        if (!statSync(input, { throwIfNoEntry: false })?.isFile()) continue;
        containsArchive ||= realpathSync(input) === archive;
        files.push(path);
        path = "";
      }
      assert.equal(path, "", `unrecognized Zig linker input: ${invocation}`);
      assert.ok(containsArchive, invocation);
      const traced = await concrete.run({
        ...link,
        args: [
          ...flags.split(" "),
          "-o",
          output,
          ...files,
          "--trace-symbol=ldexp",
          "--trace-symbol=inventory_exponent",
        ],
      });
      assert.equal(traced.exitStatus, 0, traced.stderr);
      const trace = traced.stdout + traced.stderr;
      assert.match(trace, /internal_ffi_0-.*: reference to ldexp/u);
      assert.match(trace, /\/libc\.a\(.*\/ldexp\.o\): definition of ldexp/u);
      assert.match(trace, /gated-.*: definition of inventory_exponent/u);
      const replay = await readFile(plan.executablePath);
      assert.equal(elfSymbols(replay).get("ldexp"), symbols.get("ldexp"));
      for (let i = 0; i < image.readUInt16LE(56); i++) {
        const entry =
          Number(image.readBigUInt64LE(32)) + i * image.readUInt16LE(54);
        const type = image.readUInt32LE(entry);
        assert.ok(type !== 2 && type !== 3, "no dynamic loader");
        if (type !== 1) continue;
        const start = Number(image.readBigUInt64LE(entry + 8));
        const end = start + Number(image.readBigUInt64LE(entry + 32));
        assert.ok(
          image.subarray(start, end).equals(replay.subarray(start, end)),
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
