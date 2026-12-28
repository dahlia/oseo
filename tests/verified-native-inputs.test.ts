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
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type NativeSdk,
  type RuntimeInputProvider,
  type TargetDescription,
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
const header = "int sdk_answer(void);\n";
const driver = `#include "answer.h"
int runtime_answer(void);
int main(void) {
  return runtime_answer() == 42 && sdk_answer() == 42 ? 0 : 1;
}
`;
const hash = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Build the provider with the same target and lane as the consumer. */
async function provider(directory: string, target: TargetDescription) {
  const source = join(directory, "provider.c");
  await writeFile(source, "int sdk_answer(void) { return 42; }\n");
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    generatedSourcePath: join(directory, "main.c"),
    runtimeDirectory: directory,
    runtimeSourcePaths: [source],
    target,
    workingDirectory: directory,
  });
  for (const request of plan.requests.slice(0, -1)) {
    // eslint-disable-next-line no-await-in-loop -- Archive after compilation.
    const result = await concrete.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  const root = join(directory, "sdk");
  await mkdir(root);
  const archive = join(root, "provider.a");
  await copyFile(plan.runtimeArchivePath!, archive);
  await writeFile(join(root, "answer.h"), header);
  const consumer = join(directory, "consumer.c");
  await writeFile(
    consumer,
    '#include "answer.h"\n' +
      "int runtime_answer(void) { return sdk_answer(); }\n",
  );
  const sdk: NativeSdk = {
    id: "answer-1",
    directory: await realpath(root),
    target: target.name,
    headers: [{ name: "answer.h", sha256: hash(header) }],
    archives: [{ name: "provider.a", sha256: hash(await readFile(archive)) }],
    deploymentDependencies: [],
  };
  const asset = {
    kind: "source" as const,
    name: "consumer.c",
    url: pathToFileURL(consumer),
  };
  const runtime = (
    providerSdk: NativeSdk = sdk,
    full = false,
  ): RuntimeInputProvider => ({
    getRuntimeInput() {
      const original = cRuntimeProvider.getRuntimeInput();
      return {
        ...original,
        assets: full ? [...original.assets, asset] : [asset],
        providerSdk,
      };
    },
  });
  return { archive, sdk, runtime };
}

test(
  "refuses unapproved SDK inputs before identity or build tools",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-sdk-"));
    try {
      const { sdk, archive, runtime } = await provider(
        directory,
        nativeTarget!,
      );
      let tools = 0;
      const host: CompilerHost = {
        ...concrete,
        run() {
          tools++;
          assert.fail("Unexpected tool invocation.");
        },
      };
      const prepare = (inputs = sdk) =>
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget!,
          runtime(inputs),
        );
      const foreign = describeTarget("linux-aarch64-musl");
      await assert.rejects(
        prepare({ ...sdk, target: foreign.name }),
        /target/u,
      );
      await assert.rejects(
        prepareNativeRuntime(
          host,
          {
            ...nativeToolchain,
            createBuildPlan: (input) => ({
              ...nativeToolchain.createBuildPlan(input),
              target: foreign,
            }),
          },
          nativeTarget!,
          runtime(),
        ),
        /target/u,
      );
      await Promise.all(
        [
          "LIBRARY_PATH",
          "LD_LIBRARY_PATH",
          "LD_PRELOAD",
          "LD_AUDIT",
          "DYLD_FALLBACK_LIBRARY_PATH",
          "DYLD_INSERT_LIBRARIES",
        ].map(async (name) => {
          await assert.rejects(
            prepareNativeRuntime(
              {
                ...host,
                captureEnvironment: async (policy) => ({
                  variables: policy.inherit.includes(name)
                    ? { [name]: "/host" }
                    : {},
                }),
              },
              nativeToolchain,
              nativeTarget!,
              runtime(),
            ),
            /native SDK does not admit/u,
          );
          class Execution {
            get environment() {
              return { variables: { [name]: "/host" } };
            }
          }
          const variables: Record<string, string> = {};
          if (name === "LD_AUDIT")
            Object.setPrototypeOf(variables, { [name]: "/host" });
          else variables[name] = "/host";
          if (name === "LD_PRELOAD") {
            const program = join(directory, "test.js");
            await writeFile(program, "console.log(42);");
            const cli = await runNativeCli(
              {
                version: "0.0.0",
                args: ["run", program],
                execution: new Execution(),
              },
              host,
              undefined,
              undefined,
              { runtime: runtime() },
            );
            assert.match(cli.stderr, /does not admit LD_PRELOAD/u);
          }
          const refused = await runNativeUnits(
            {
              sources: [{ source: driver, sourceName: "driver.c" }],
              prebuiltObjectPaths: [],
            },
            "driver.c",
            host,
            nativeToolchain,
            "disabled",
            undefined,
            nativeBuildConfiguration,
            name === "LD_PRELOAD"
              ? new Execution()
              : { environment: { variables } },
            runtime(),
          );
          assert.notEqual(refused.exitStatus, 0);
        }),
      );
      const extra = join(sdk.directory, "extra.h");
      await writeFile(extra, header);
      await assert.rejects(prepare(), /unapproved/u);
      await rm(extra);
      await rm(archive);
      await assert.rejects(prepare(), /Missing/u);
      await writeFile(archive, "!<thin>\n");
      await assert.rejects(prepare(), /digest/u);
      await assert.rejects(
        prepare({
          ...sdk,
          archives: [{ name: "provider.a", sha256: hash("!<thin>\n") }],
        }),
        /self-contained/u,
      );
      assert.equal(tools, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "rechecks both SDK copies between compile and link",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-sdk-"));
    try {
      const { sdk, archive, runtime } = await provider(
        directory,
        nativeTarget!,
      );
      const path = join(sdk.directory, "answer.h");
      class Execution {
        get args() {
          return ["sdk"];
        }
      }
      const execution = new Execution();
      let linked = false;
      const objects: string[] = [];
      let appendObject = false;
      let steps = 0;
      let change: ((cwd: string) => Promise<void>) | undefined;
      const host: CompilerHost = {
        ...concrete,
        async captureEnvironment(policy) {
          if (linked) {
            linked = false;
            Object.assign(execution, {
              environment: { variables: { LD_PRELOAD: "/host" } },
            });
          }
          return await concrete.captureEnvironment!(policy);
        },
        async run(request) {
          if (request.args.includes("oseo-sdk/provider.a")) linked = true;
          assert.equal(request.environment?.variables.LD_PRELOAD, undefined);
          if (request.command.includes("/fixture-"))
            assert.deepEqual(request.args, ["sdk"]);
          if (appendObject) {
            appendObject = false;
            objects.push(join(directory, "unapproved.o"));
          }
          if (!change) return await concrete.run(request);
          steps++;
          assert.ok(request.args.includes("-c"));
          const result = await concrete.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
          await change(request.cwd);
          return result;
        },
      };
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime(),
      );
      const run = (inputs = sdk) =>
        runNativeUnits(
          {
            sources: [{ source: driver, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "disabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          runtime(inputs),
        );
      appendObject = true;
      const uncached = await runNativeUnits(
        {
          sources: [{ source: driver, sourceName: "driver.c" }],
          prebuiltObjectPaths: objects,
        },
        "driver.c",
        host,
        nativeToolchain,
        "disabled",
        undefined,
        nativeBuildConfiguration,
        execution,
        runtime(),
      );
      assert.ok(Object.hasOwn(execution, "environment"));
      assert.equal(objects.length, 1);
      assert.equal(uncached.exitStatus, 0, uncached.stderr);
      change = async () => assert.fail("Unexpected build step.");
      await assert.rejects(
        run({ ...sdk, deploymentDependencies: ["changed"] }),
        /SDK registration/u,
      );
      await writeFile(path, header + "\n");
      await assert.rejects(run(), /SDK input/u);
      await writeFile(path, header);
      const other = join(directory, "other.h");
      await rename(path, other);
      await symlink(other, path);
      await assert.rejects(run(), /SDK input/u);
      await rm(path);
      await rename(other, path);
      assert.equal(steps, 0);
      change = async () => await writeFile(path, header + "\n");
      await assert.rejects(run(), /SDK input/u);
      assert.equal(steps, 1);
      await writeFile(path, header);
      change = async (cwd) =>
        await writeFile(join(cwd, "oseo-sdk", "answer.h"), "");
      await assert.rejects(run(), /SDK input/u);
      assert.equal(steps, 2);
      change = async (cwd) => await writeFile(join(cwd, "answer.h"), "");
      await assert.rejects(run(), /SDK input/u);
      assert.equal(steps, 3);
      change = async () => {
        const replacement = join(directory, "other.a");
        await writeFile(replacement, "!<arch>\n");
        await rename(replacement, archive);
      };
      await assert.rejects(run(), /SDK input/u);
      assert.equal(steps, 4);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "capabilities pin runtime assets separately from the provider SDK",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-sdk-"));
    try {
      const { sdk, runtime } = await provider(directory, nativeTarget!);
      const entry = new URL(
        "fixtures/ffi-capabilities/entry.ts",
        import.meta.url,
      );
      const selected = (name: string): RuntimeInputProvider => ({
        getRuntimeInput: () => ({
          ...runtime(sdk, true).getRuntimeInput(),
          generatedInputs: [
            {
              kind: "private-ffi-entry",
              name: "capability_entry.c",
              url: entry,
              exportName: "probe",
              symbol: "oseo_private_entry_ffi_capabilities_probe",
            },
          ],
          ffiCapabilities: [
            {
              id: "scratch",
              capability: { kind: "lease", width: 16 },
              trustedEntries: [entry.href],
              nativeInputs: [name],
            },
          ],
        }),
      });
      const prepare = (name: string) =>
        prepareNativeRuntime(
          concrete,
          nativeToolchain,
          nativeTarget!,
          selected(name),
        );
      await assert.rejects(prepare("answer.h"), /unregistered native input/u);
      const prepared = await prepare("consumer.c");
      assert.deepEqual(prepared.providerSdk!.sdk, sdk);
      assert.ok(
        prepared.assets.find((a) => a.name === "consumer.c")
          ?.capabilityInputDigest,
      );
      const run = () =>
        runNativeUnits(
          {
            sources: [{ source: driver, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          concrete,
          nativeToolchain,
          "disabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          selected("consumer.c"),
        );
      const path = join(sdk.directory, "answer.h");
      await writeFile(path, header + "\n");
      await assert.rejects(run(), /SDK input/u);
      await writeFile(path, header);
      await writeFile(join(directory, "consumer.c"), "");
      await assert.rejects(run(), /FFI capability native input/u);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "one SDK serves the cold, warm and standalone links",
  { skip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-sdk-"));
    try {
      const { sdk, archive, runtime } = await provider(
        directory,
        nativeTarget!,
      );
      const selected = runtime(sdk, true);
      const cache = concrete.cache!;
      const links: string[][] = [];
      const published: string[] = [];
      const host: CompilerHost = {
        ...concrete,
        cache: {
          acquireFileLock: (path) => cache.acquireFileLock(path),
          hasFile: (path) => cache.hasFile(path),
          getDirectory: async () => directory,
          async publishFile(source, destination) {
            await cache.publishFile(source, destination);
            published.push(destination);
          },
        },
        async run(request) {
          const result = await concrete.run(request);
          if (request.args.includes("oseo-sdk/provider.a")) {
            assert.equal(result.exitStatus, 0, result.stderr);
            const args = request.args.map((arg) =>
              arg.replaceAll(request.cwd, "<work>"),
            );
            links.push(args);
            if (links.length === 1) {
              const binary = request.args.at(-1)!;
              for (const file of [archive, binary]) {
                assert.match(
                  execFileSync("nm", ["-g", file], {
                    encoding: "utf8",
                    maxBuffer: 16 * 1024 * 1024,
                  }),
                  /\bT _?sdk_answer$/mu,
                );
              }
            }
          }
          return result;
        },
      };
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        selected,
      );
      assert.deepEqual(prepared.providerSdk!.sdk, sdk);
      const changed = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime({ ...sdk, deploymentDependencies: ["other"] }, true),
      );
      assert.notEqual(changed.archiveKey, prepared.archiveKey);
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
          undefined,
          selected,
        );
      const cold = await run(driver);
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.equal(published.length, 1);
      assert.ok(published[0]!.includes(prepared.archiveKey));
      const warm = await run(driver);
      assert.equal(warm.exitStatus, 0, warm.stderr);
      const again = await run(driver);
      assert.equal(again.exitStatus, 0, again.stderr);
      assert.equal(links.length, 3);
      assert.deepEqual(links[1], links[2]);
      assert.ok(links[1]!.includes(published[0]!));
      const program = join(directory, "main.js");
      await writeFile(program, "console.log(42);");
      const emitted = await runNativeCli(
        {
          version: "0.0.0",
          args: ["build", "--emit-c", program],
        },
        host,
        undefined,
        undefined,
        { runtime: selected },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      const standalone = await run(emitted.stdout);
      assert.equal(standalone.stdout, "42\n", standalone.stderr);
      assert.equal(links.length, 4);
      assert.equal(published.length, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "the SDK archive supplies the static musl definition",
  { skip: crossSkip },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "oseo-sdk-"));
    try {
      const target = describeTarget("linux-aarch64-musl");
      const { runtime } = await provider(directory, target);
      const prepared = await prepareNativeRuntime(
        concrete,
        nativeToolchain,
        target,
        runtime(),
      );
      const inputs = prepared.providerSdk!;
      const build = join(directory, "build");
      await mkdir(build);
      await inputs.stage(build);
      const source = join(build, "driver.c");
      const consumer = join(build, "consumer.c");
      await writeFile(source, driver);
      await writeFile(consumer, prepared.assets[0]!.contents);
      const plan = nativeToolchain.createBuildPlan({
        target,
        buildConfiguration: nativeBuildConfiguration,
        workingDirectory: build,
        runtimeDirectory: build,
        runtimeSourcePaths: [consumer],
        generatedSourcePath: source,
        compilerPath: prepared.compilerPath,
        environment: prepared.toolchainEnvironment,
        linkInputs: inputs.linkInputs,
      });
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Verify before each tool.
        await inputs.verify(build);
        // eslint-disable-next-line no-await-in-loop -- Build in order.
        const result = await concrete.run(request);
        assert.equal(result.exitStatus, 0, result.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
      assert.equal(image.readUInt16LE(18), 183);
      assert.ok(elfSymbols(image).has("sdk_answer"));
      for (let i = 0; i < image.readUInt16LE(56); i++) {
        const pos =
          Number(image.readBigUInt64LE(32)) + i * image.readUInt16LE(54);
        assert.ok(![2, 3].includes(image.readUInt32LE(pos)));
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);
