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
import { statSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../../../packages/cli/src/index.ts";
import {
  describeTarget,
  ffiAdapterName,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../packages/runtime-c/src/index.ts";
import { elfSymbols } from "../../helpers/elf-symbols.ts";
import { runNativeCli } from "../../native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../native-toolchain.ts";

const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;

/** Exercise the private entry and both providers through the same archive. */
export function registerDecimalTests(
  root: URL,
  unit: string,
  header: string,
  symbol: string,
  probe: string,
): void {
  const fixture = (name: string) => new URL(name, root);
  const original = cRuntimeProvider.getRuntimeInput();
  const base = unit + "_probe";
  const entry = fixture("entry.ts.txt");
  const trustedEntries = [entry.href];
  const runtime = (include: URL): RuntimeInputProvider => ({
    getRuntimeInput: () => ({
      ...original,
      assets: [
        ...original.assets,
        { kind: "header", name: base + ".h", url: include },
        { kind: "source", name: base + ".c", url: fixture(base + ".c") },
      ],
      privateIntrinsicModule: {
        canonicalId: "oseo:private/lease",
        trustedImporters: trustedEntries,
      },
      ffiCapabilities: [
        {
          id: "scratch",
          capability: { kind: "lease", width: 8 },
          trustedEntries,
          nativeInputs: ["runtime_private_lease.h", "runtime_ffi_lease.c"],
        },
      ],
      generatedInputs: [
        {
          kind: "ffi-adapter",
          moduleIndex: 0,
          name: "internal_ffi_0.c",
          logicalHeader: header + ".h",
          header: header + ".h",
          url: fixture(header + ".ffi.d.ts"),
          trustedEntries,
        },
        {
          kind: "ffi-adapter",
          moduleIndex: 1,
          name: "internal_ffi_1.c",
          logicalHeader: base + ".h",
          header: base + ".h",
          provider: base + ".c",
          url: fixture(base + ".ffi.d.ts"),
          trustedEntries,
        },
        {
          kind: "private-ffi-entry",
          name: "entry.c",
          url: entry,
          exportName: "probe",
          symbol: `oseo_private_entry_ffi_${unit}_probe`,
        },
      ],
    }),
  });
  const driverSource = () => readFile(fixture("driver.c"), "utf8");

  function inspectProvider(path: string, executable: string, log: string) {
    const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 } as const;
    if (nativeTarget?.operatingSystem === "linux") {
      const versions = execFileSync(
        "readelf",
        ["-W", "--dyn-syms", path],
        options,
      );
      assert.ok(versions.includes("UND " + symbol + "@GLIBC_2.2.5"));
      const binding = log
        .split("\n")
        .find(
          (line) =>
            line.includes("binding file " + executable + " ") &&
            line.includes("symbol `" + symbol + "'"),
        );
      assert.match(binding ?? "", /to .*\/libc\.so\.6 .*GLIBC_2\.2\.5/u);
    } else {
      const symbols = execFileSync("nm", ["-m", path], options);
      assert.ok(symbols.includes("external _" + symbol + " (from libSystem)"));
      assert.match(log, /libSystem\.B\.dylib/u);
    }
  }
  test(
    symbol + " checks the private entry and archive reuse",
    { skip },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "oseo-" + unit + "-"));
      try {
        const include = pathToFileURL(join(directory, base + ".h"));
        await copyFile(fixture(base + ".h"), include);
        const composed = runtime(include);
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
                ...request.args.filter((arg) =>
                  /internal_ffi_\d\.c$/u.test(arg),
                ),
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
            composed,
            nativeBuildConfiguration,
          );
        const prepared = await prepare();
        const driver = await driverSource();
        const variables = hostCcLane
          ? {}
          : nativeTarget!.operatingSystem === "linux"
            ? { LD_DEBUG: "bindings" }
            : { DYLD_PRINT_LIBRARIES: "1" };
        const run = (source: string, trace = false) =>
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
            {
              environment: {
                variables: trace
                  ? {
                      ...variables,
                      OSEO_GC_EVERY_SAFEPOINT: "1",
                      LC_ALL: "de_DE.UTF-8",
                    }
                  : { OSEO_GC_EVERY_SAFEPOINT: "1", LC_ALL: "de_DE.UTF-8" },
              },
            },
            composed,
          );
        const cold = await run(driver, true);
        assert.equal(cold.exitStatus, 0, cold.stderr);

        assert.equal(cold.stdout, unit + " ok\n");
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

          for (const [file, kind, name] of [
            ["internal_ffi_0", "U", symbol],
            ["internal_ffi_1", "U", probe],
            [base, "T", probe],
          ]) {
            assert.ok(
              symbols
                .split("\n")
                .some(
                  (line) =>
                    line.includes(file + "-") &&
                    (line.endsWith(" " + kind + " " + name) ||
                      line.endsWith(" " + kind + " _" + name)),
                ),
            );
          }
        }
        const warm = await run(driver);
        assert.equal(warm.exitStatus, 0, warm.stderr);
        assert.equal(warm.stdout, cold.stdout);
        const program = join(directory, "main.js");
        await writeFile(program, "console.log(42);");
        const emitted = await runNativeCli(
          { version: "0.0.0", args: ["build", "--emit-c", program] },
          host,
          undefined,
          undefined,
          { runtime: composed },
        );
        assert.equal(emitted.exitStatus, 0, emitted.stderr);
        assert.doesNotMatch(emitted.stdout, /oseo_ffi_|oseo_private_entry_/u);
        const linked = await run(emitted.stdout);
        assert.equal(linked.stdout, "42\n", linked.stderr);
        assert.equal(compiled.length, 2);
        assert.equal(links, 3);
        await writeFile(include, (await readFile(include, "utf8")) + "\n");
        await assert.rejects(run(driver), /generated runtime input/u);
        assert.equal(links, 3);
        assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  test(
    symbol + " links statically for AArch64 Linux",
    { skip: crossSkip },
    async () => {
      const directory = await mkdtemp(
        join(tmpdir(), "oseo-musl-" + unit + "-"),
      );
      try {
        const target = describeTarget("linux-aarch64-musl");
        const prepared = await prepareNativeRuntime(
          concrete,
          nativeToolchain,
          target,
          runtime(fixture(base + ".h")),
          "optimized",
        );
        const source = join(directory, "driver.c");
        await writeFile(source, await driverSource());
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
        const built = await concrete.run({
          ...link,
          args: [...link.args, "-v"],
        });
        assert.equal(built.exitStatus, 0, built.stderr);
        const image = await readFile(plan.executablePath);
        assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
        assert.equal(image.readUInt16LE(18), 183);
        const symbols = elfSymbols(image);
        assert.ok(symbols.has(ffiAdapterName(original.abiVersion, 0, 0)));
        assert.ok(symbols.has(symbol) && symbols.has(probe));
        // Zig cc does not forward --trace-symbol. Repeat its LLD invocation
        // with tracing and compare every loadable segment with the original.
        const invocation = built.stderr
          .split("\n")
          .find((line) => line.startsWith("ld.lld "));
        assert.ok(invocation, built.stderr);
        // Zig prints unquoted paths, including its cache directories.
        // After the output, this static link takes object files, archives
        // and single-word flags. Keep spaces inside each input path.
        const [flags, inputs] = invocation.split(` -o ${plan.executablePath} `);
        assert.ok(flags && inputs);
        const archive = plan.runtimeArchivePath!;
        const { variables } = prepared.toolchainEnvironment;
        const paths = [
          archive,
          variables.ZIG_GLOBAL_CACHE_DIR,
          variables.ZIG_LOCAL_CACHE_DIR,
          variables.XDG_CACHE_HOME,
          variables.HOME,
        ];
        const files: string[] = [];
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
          if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
          files.push(path);
          path = "";
        }
        assert.equal(path, "", "unrecognized Zig linker input");
        assert.ok(files.includes(archive));
        const traced = await concrete.run({
          ...link,
          args: [
            ...flags.split(" "),
            "-o",
            plan.executablePath,
            ...files,
            "--trace-symbol=" + symbol,
            "--trace-symbol=" + probe,
          ],
        });
        assert.equal(traced.exitStatus, 0, traced.stderr);
        const trace = traced.stdout + traced.stderr;

        assert.ok(trace.includes(": reference to " + symbol));
        assert.ok(
          trace
            .split("\n")
            .some(
              (line) =>
                line.includes("/libc.a(") &&
                line.endsWith(": definition of " + symbol),
            ),
          trace,
        );
        assert.ok(
          trace
            .split("\n")
            .some(
              (line) =>
                line.includes(base + "-") &&
                line.endsWith(": definition of " + probe),
            ),
        );
        const replay = await readFile(plan.executablePath);
        assert.equal(elfSymbols(replay).get(symbol), symbols.get(symbol));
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
}
