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
/* eslint-disable no-await-in-loop -- Builds and their steps are ordered. */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  NativeCombinationError,
  nativeCombinations,
  prepareNativeRuntime,
  runNativeUnits,
  type NativeCombination,
  type NativeSymbolProvider,
} from "../packages/cli/src/index.ts";
import {
  checkLinkedSymbols,
  checkRuntimeArchive,
  readNativeImage,
  type NativeImage,
} from "../packages/cli/src/native-symbols.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type NativeSdk,
  type ProcessRequest,
  type RuntimeAsset,
  type RuntimeInput,
  type RuntimeInputProvider,
  type TargetDescription,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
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
/** The host C compiler builds only for its own target. */
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
const original = cRuntimeProvider.getRuntimeInput();
const inventory = (name: string) =>
  new URL(`fixtures/ffi-inventory/${name}`, import.meta.url);

/** The rows that this lane's adapter and configuration build for a target. */
function laneRows(target: TargetDescription): readonly NativeCombination[] {
  return nativeCombinations.filter(
    (row) =>
      row.library === "default" &&
      row.target === target.name &&
      row.toolchain === nativeToolchain.adapter &&
      row.configurations.includes(nativeBuildConfiguration),
  );
}

/** The symbol that each provider kind supplies to the composition. */
const symbols = {
  system: "ldexp",
  bundled: "inventory_exponent",
  sdk: "sdk_answer",
} as const;

/**
 * Shared libraries that an executable without native inputs loads when Zig
 * links it. The host C lane's list depends on the compiler, so that lane is
 * compared with its own baseline only.
 */
const zigLibraries = {
  "linux-x86_64-gnu": [
    "libm.so.6",
    "libc.so.6",
    "ld-linux-x86-64.so.2",
    "libpthread.so.0",
  ],
  "linux-aarch64-musl": [],
  "macos-aarch64": ["/usr/lib/libSystem.B.dylib"],
} as const;

async function scratch(use: (directory: string) => Promise<void>) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-combinations-")),
  );
  try {
    await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function runAll(requests: readonly ProcessRequest[]) {
  for (const request of requests) {
    const result = await concrete.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
}

/** A provider SDK with one archive, built by the lane's own toolchain. */
async function sdkFor(
  parent: string,
  target: TargetDescription,
): Promise<NativeSdk> {
  const directory = await mkdtemp(join(parent, "provider-"));
  const source = join(directory, "provider.c");
  await writeFile(
    source,
    "int sdk_answer(void);\nint sdk_answer(void) { return 42; }\n",
  );
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    generatedSourcePath: join(directory, "main.c"),
    runtimeDirectory: directory,
    runtimeSourcePaths: [source],
    target,
    workingDirectory: directory,
  });
  await runAll(plan.requests.slice(0, -1));
  const bytes = await readFile(plan.runtimeArchivePath!);
  const root = await mkdtemp(join(parent, "sdk-"));
  await writeFile(join(root, "provider.a"), bytes);
  return {
    id: "combinations-1",
    directory: root,
    target: target.name,
    headers: [],
    archives: [
      {
        name: "provider.a",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ],
    deploymentDependencies: [],
  };
}

/**
 * The F4-02 entry calls a system and a bundled provider through generated
 * adapters. A runtime source calls the SDK archive when the lane has that
 * row.
 */
async function composition(
  directory: string,
  target: TargetDescription,
  rows: readonly NativeCombination[],
): Promise<RuntimeInputProvider> {
  const kinds = new Set(rows.map((row) => row.provider));
  assert.ok(kinds.has("system") && kinds.has("bundled"));
  const assets: RuntimeAsset[] = [
    ...original.assets,
    { kind: "header", name: "gated.h", url: inventory("gated.h") },
    { kind: "source", name: "gated.c", url: inventory("gated.c") },
  ];
  let providerSdk: NativeSdk | undefined;
  if (kinds.has("sdk")) {
    const consumer = join(directory, `consumer-${target.name}.c`);
    await writeFile(
      consumer,
      "int sdk_answer(void);\nint runtime_answer(void);\n" +
        "int runtime_answer(void) { return sdk_answer(); }\n",
    );
    assets.push({
      kind: "source",
      name: "consumer.c",
      url: pathToFileURL(consumer),
    });
    providerSdk = await sdkFor(directory, target);
  }
  const entry = inventory("entry.ts");
  const adapter = {
    kind: "ffi-adapter" as const,
    trustedEntries: [entry.href],
  };
  const input: RuntimeInput = {
    ...original,
    assets,
    generatedInputs: [
      {
        ...adapter,
        moduleIndex: 0,
        name: "internal_ffi_0.c",
        logicalHeader: "math.h",
        header: "math.h",
        url: inventory("math.ffi.d.ts"),
      },
      {
        ...adapter,
        moduleIndex: 1,
        name: "internal_ffi_1.c",
        logicalHeader: "gated.h",
        header: "gated.h",
        provider: "gated.c",
        url: inventory("gated.ffi.d.ts"),
      },
      {
        kind: "private-ffi-entry",
        url: entry,
        name: "inventory.c",
        exportName: "probe",
        symbol: "oseo_private_entry_inventory",
      },
    ],
  };
  const withSdk = providerSdk == null ? input : { ...input, providerSdk };
  return { getRuntimeInput: () => withSdk };
}

/** The F4-02 driver, which also calls the SDK when the lane has that row. */
async function driverSource(rows: readonly NativeCombination[]) {
  const source = await readFile(inventory("driver.c"), "utf8");
  if (!rows.some((row) => row.provider === "sdk")) return source;
  const patched = source
    .replace(
      "int main(void) {",
      "int runtime_answer(void);\n\nint main(void) {",
    )
    .replace("return valid ?", "return valid && runtime_answer() == 42 ?");
  assert.notEqual(patched, source);
  return patched;
}

const driverUnits = (source: string) => ({
  sources: [{ source, sourceName: "driver.c" }],
  prebuiltObjectPaths: [],
});

/** Build a program without native inputs and read what it loads. */
async function baseline(
  directory: string,
  target: TargetDescription,
): Promise<NativeImage> {
  const program = join(directory, `baseline-${target.name}.js`);
  const output = join(directory, `baseline-${target.name}`);
  await writeFile(program, "console.log(42);\n");
  const built = await runNativeCli(
    {
      args: ["build", program, "--target", target.name, "-o", output],
      version: "0.0.0",
    },
    concrete,
  );
  assert.deepEqual(built, { exitStatus: 0, stderr: "", stdout: "" });
  return readNativeImage(target, await readFile(output));
}

/**
 * Compare one linked image with the rows that admitted it: each provider
 * kind supplied its symbol with the row's link kind, and the native inputs
 * added no shared library to the executable.
 */
function assertRows(
  target: TargetDescription,
  rows: readonly NativeCombination[],
  providers: readonly NativeSymbolProvider[] | undefined,
  image: NativeImage,
  plain: NativeImage,
) {
  for (const row of rows) {
    const symbol = symbols[row.provider];
    const provider = providers?.find((entry) => entry.symbol === symbol);
    assert.equal(provider?.kind, row.provider, symbol);
    if (row.link === "static") {
      assert.ok(image.defined.has(symbol), symbol);
      assert.equal(image.imports.has(symbol), false, symbol);
      continue;
    }
    assert.equal(image.defined.has(symbol), false, symbol);
    const library = image.imports.get(symbol);
    assert.ok(library != null && image.libraries.includes(library), symbol);
  }
  assert.deepEqual(image.libraries, plain.libraries);
  if (!hostCcLane) assert.deepEqual(image.libraries, zigLibraries[target.name]);
}

test("the lane runs its host’s default rows", { skip }, async () => {
  await scratch(async (directory) => {
    const target = nativeTarget!;
    const rows = laneRows(target);
    const runtime = await composition(directory, target, rows);
    let executable: Uint8Array | undefined;
    const host: CompilerHost = {
      ...concrete,
      // The last request runs the executable from the build directory.
      async run(request) {
        if (request.command.startsWith(request.cwd + sep))
          executable = await readFile(request.command);
        return await concrete.run(request);
      },
    };
    const result = await runNativeUnits(
      driverUnits(await driverSource(rows)),
      "driver.c",
      host,
      nativeToolchain,
      "disabled",
      undefined,
      nativeBuildConfiguration,
      undefined,
      runtime,
    );
    assert.equal(result.exitStatus, 0, result.stderr);
    assert.equal(result.executed, true);
    assert.ok(executable != null);
    assertRows(
      target,
      rows,
      result.nativeSymbols,
      readNativeImage(target, executable),
      await baseline(directory, target),
    );
  });
});

test(
  "the lane cross-links every default row of the other targets",
  { skip: crossSkip },
  async () => {
    await scratch(async (directory) => {
      for (const name of [
        "linux-x86_64-gnu",
        "linux-aarch64-musl",
        "macos-aarch64",
      ] as const) {
        if (name === nativeTarget!.name) continue;
        const target = describeTarget(name);
        const rows = laneRows(target);
        const prepared = await prepareNativeRuntime(
          concrete,
          nativeToolchain,
          target,
          await composition(directory, target, rows),
          nativeBuildConfiguration,
        );
        const build = await mkdtemp(join(directory, "build-"));
        await prepared.providerSdk!.stage(build);
        for (const asset of prepared.assets)
          await writeFile(join(build, asset.name), asset.contents);
        const source = join(build, "driver.c");
        await writeFile(source, await driverSource(rows));
        const plan = nativeToolchain.createBuildPlan({
          buildConfiguration: nativeBuildConfiguration,
          compilerPath: prepared.compilerPath,
          environment: prepared.toolchainEnvironment,
          generatedSourcePath: source,
          linkInputs: prepared.providerSdk!.linkInputs,
          runtimeDirectory: build,
          runtimeSourcePaths: prepared.assets
            .filter((asset) => asset.kind === "source")
            .map((asset) => join(build, asset.name)),
          target,
          workingDirectory: build,
        });
        await runAll(plan.requests);
        const sdkSymbols = prepared.providerSdk!.symbols;
        const bindings = prepared.ffiBindings!;
        const references = await checkRuntimeArchive(
          target,
          plan.runtimeArchivePath!,
          sdkSymbols,
          bindings,
        );
        assertRows(
          target,
          rows,
          await checkLinkedSymbols(
            target,
            plan.executablePath,
            sdkSymbols,
            bindings,
            references,
          ),
          readNativeImage(target, await readFile(plan.executablePath)),
          await baseline(directory, target),
        );
      }
    });
  },
);

test("a combination outside the matrix runs no tool", { skip }, async () => {
  await scratch(async (directory) => {
    const target = nativeTarget!;
    const rows = laneRows(target);
    const runtime = await composition(directory, target, rows);
    const tools: string[] = [];
    const host: CompilerHost = {
      ...concrete,
      run(request) {
        tools.push(request.command);
        assert.fail("Unexpected tool invocation.");
      },
    };
    const { adapter: lane, ...unnamed } = nativeToolchain;
    const listed = rows.map(
      (row) =>
        `provider kind '${row.provider}', link kind '${row.link}', ` +
        `build configuration '${nativeBuildConfiguration}'`,
    );
    for (const [toolchain, label] of [
      [unnamed, "(unnamed)"],
      [{ ...nativeToolchain, adapter: `${lane}-next` }, `${lane}-next`],
    ] as const) {
      const message =
        "The supported native input combinations have no row for " +
        listed
          .map((row) => `target '${target.name}', toolchain '${label}', ${row}`)
          .join("; or for ") +
        ".";
      const result = await runNativeUnits(
        driverUnits(await driverSource(rows)),
        "driver.c",
        host,
        toolchain,
        "disabled",
        undefined,
        nativeBuildConfiguration,
        undefined,
        runtime,
      );
      assert.equal(result.exitStatus, 1);
      assert.ok(result.stderr.includes(message), result.stderr);
      await assert.rejects(
        prepareNativeRuntime(
          host,
          toolchain,
          target,
          runtime,
          nativeBuildConfiguration,
        ),
        (error) => {
          assert.ok(error instanceof NativeCombinationError);
          assert.equal(error.message, message);
          return true;
        },
      );
    }
    // No row pairs the host C adapter with the cross-link target.
    const musl = describeTarget("linux-aarch64-musl");
    await assert.rejects(
      prepareNativeRuntime(
        host,
        { ...nativeToolchain, adapter: "host-cc" },
        musl,
        runtime,
        "checked",
      ),
      /no row for target 'linux-aarch64-musl', toolchain 'host-cc'/u,
    );
    assert.deepEqual(tools, []);
  });
});

test(
  "a build without native inputs keeps its key and commands",
  { skip },
  async () => {
    const target = nativeTarget!;
    const { adapter: _lane, ...unnamed } = nativeToolchain;
    const observe = async (toolchain: typeof nativeToolchain) => {
      const commands: (readonly string[])[] = [];
      const host: CompilerHost = {
        ...concrete,
        async run(request) {
          commands.push(
            [request.command, ...request.args].map((text) =>
              text.replaceAll(request.cwd, "<build>"),
            ),
          );
          return await concrete.run(request);
        },
      };
      const prepared = await prepareNativeRuntime(
        host,
        toolchain,
        target,
        cRuntimeProvider,
        nativeBuildConfiguration,
      );
      const result = await runNativeUnits(
        driverUnits("int main(void) { return 0; }\n"),
        "driver.c",
        host,
        toolchain,
        // Reuse would let the second build skip what the first one compiled
        // on a cold cache, and the two command lists would then differ.
        "disabled",
        prepared,
        nativeBuildConfiguration,
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      return { commands, key: prepared.archiveKey };
    };
    const named = await observe(nativeToolchain);
    assert.ok(named.commands.length > 0);
    assert.deepEqual(await observe(unnamed), named);
  },
);
