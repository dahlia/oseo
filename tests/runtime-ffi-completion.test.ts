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
  access,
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
import {
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  admitsFfiBinding,
  describeTarget,
  ffiAdapterName,
  findPrivateIntrinsic,
  findPrivateIntrinsicModule,
  resolveFfiHeader,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { cRuntimeProvider } from "../packages/runtime-c/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  completionFixtureRuntime,
  composeCompletionFixture,
} from "./native-io/completion-fixture.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

/*
 * FFI rollout unit F4-09, the completion contract of ADR 0039. The
 * contract is part of the default runtime. Every native test adds only the
 * deterministic completion source and the compiled entries of the fixture,
 * and the tests of ordinary promises pin what a program that starts no
 * native operation observed before the contract landed.
 */
const concrete = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(concrete.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const zigSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
/* ThreadSanitizer through Zig is observed on Linux only so far. */
const threadSkip =
  nativeTarget == null || hostCcLane || nativeTarget.operatingSystem !== "linux"
    ? "requires a supported native host"
    : false;
const fixture = (name: string) =>
  new URL("fixtures/ffi-completion/" + name, import.meta.url);
const original = cRuntimeProvider.getRuntimeInput();
/* Names that only the completion contract defines. */
const completionMarks =
  /ffi_operation|native_settlement|ffi_completion|private_operation/u;
const operationModuleId = "oseo:private/operation";

interface Workspace {
  readonly directory: string;
  /** Uses an archive cache that no other test shares. */
  readonly host: CompilerHost;
  /** Runtime archives published so far. */
  readonly published: readonly string[];
  readonly bridgeHeader: URL;
  readonly runtime: RuntimeInputProvider;
}

async function withFixture(
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-completion-"));
  try {
    const { bridgeHeader, runtime } = await composeCompletionFixture(directory);
    const cache = concrete.cache!;
    const published: string[] = [];
    await body({
      directory,
      host: {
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
      },
      published,
      bridgeHeader,
      runtime,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const landedAssets = [
  ["header", "runtime_ffi_completion.h"],
  ["header", "runtime_private_operation.h"],
  ["source", "runtime_ffi_completion.c"],
];

test("the default runtime carries the completion contract", async () => {
  /* It registers no entry and no module: a bridge is a later unit's. */
  assert.equal(original.generatedInputs, undefined);
  assert.equal(original.privateIntrinsicModule, undefined);
  assert.deepEqual(
    original.assets.slice(-3).map(({ kind, name }) => [kind, name]),
    landedAssets,
  );
  for (const asset of original.assets) {
    assert.ok(asset.url.pathname.includes("/packages/runtime-c/native/"));
  }
  /* The patch that composed the candidate has nothing left to apply. */
  await assert.rejects(
    access(new URL("native-io/completion-candidate/", import.meta.url)),
  );
  const module = findPrivateIntrinsicModule(operationModuleId);
  assert.equal(module?.header, "runtime_private_operation.h");
  assert.deepEqual(Object.keys(module?.exports ?? {}), [
    "offerOperation",
    "withdrawOperation",
    "cancelOperation",
  ]);
  /* The exit of an entry withdraws what it still offers. */
  assert.equal(
    findPrivateIntrinsic("offerOperation")?.activation?.release,
    "oseo_private_operation_release",
  );
  assert.equal(findPrivateIntrinsic("cancelOperation")?.activation, undefined);
});

const parse = (text: string) =>
  parseFfiDeclaration({ source: text, sourceId: "bridge.ffi.d.ts" });

test("the inventory admits the two-step start binding", async () => {
  const source = await readFile(fixture("bridge.ffi.d.ts"), "utf8");
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const runtime = completionFixtureRuntime().getRuntimeInput();
  const input = runtime.generatedInputs![0]!;
  assert.ok(input.kind === "ffi-adapter");
  const header = resolveFfiHeader("linux-x86_64-gnu", input, runtime.assets);
  assert.ok(header);
  const bindings = parsed.declaration!.bindings;
  assert.deepEqual(
    bindings.map((binding) => admitsFfiBinding(header, binding)),
    [true, true, true, true, true],
  );
  /* The start reports its token through F4-05's status-and-outputs shape. */
  assert.deepEqual(bindings[0]!.parameters[3], {
    kind: "output",
    scalar: {
      kind: "integer",
      cType: "uint64_t",
      bits: 64,
      signed: false,
      carrier: "number",
    },
  });
  for (const [before, after] of [
    ["out uint64_t as safe) -> status", "out uint64_t as safe) -> int"],
    ["(uint64_t as safe) -> void", "(uint64_t as safe) -> int"],
    ["in ubytes[size], size_t, out", "out ubytes[size], size_t, out"],
    ["in ubytes[size], size_t) -> int", "in ubytes[size], size_t) -> void"],
  ] as const) {
    assert.ok(source.includes(before), before);
    const changed = parse(source.replace(before, after));
    assert.ok(
      changed.declaration == null ||
        !changed.declaration.bindings.every((binding) =>
          admitsFfiBinding(header, binding),
        ),
      after,
    );
  }
});

/** What ordinary.c printed with the runtime of ABI m5-170. */
const ordinaryBaseline = `first promise 524
promise 1
first reaction 2
second reaction 2
fulfill 2
drain 0
pending with two reactions 5
reject 2
drain 0
thenable setup 11
resolve with a thenable 1
drain 13
reaction on a settled promise 4
timer 8
event loop 0
order ffrrtffT
ordinary ok
`;

const ordinaryProgram = `
const order = [];
setTimeout(() => order.push("timer 2"), 2);
setTimeout(() => {
  order.push("timer 0");
  Promise.resolve().then(() => order.push("job in timer"));
}, 0);
Promise.reject(new Error("x")).catch(() => order.push("caught"));
async function f() {
  await null;
  order.push("await");
  await new Promise((resolve) => setTimeout(resolve, 1));
  order.push("timer 1");
}
await f();
setTimeout(() => console.log(order.join(", ")), 3);
`;

test(
  "completions are delivered once under every schedule",
  { skip },
  async (t) => {
    await withFixture(async ({ directory, host, published, runtime }) => {
      const prepared = await prepareNativeRuntime(
        host,
        nativeToolchain,
        nativeTarget!,
        runtime,
        nativeBuildConfiguration,
      );
      const defaults = await prepareNativeRuntime(
        concrete,
        nativeToolchain,
        nativeTarget!,
        cRuntimeProvider,
        nativeBuildConfiguration,
      );
      assert.notEqual(prepared.archiveKey, defaults.archiveKey);
      const adapter = prepared.assets.find(
        (asset) => asset.name === "internal_ffi_0.c",
      )!.contents;
      assert.ok(adapter.includes(ffiAdapterName(original.abiVersion, 0, 0)));
      const run = (source: string, composed = true) =>
        composed
          ? runNativeUnits(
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
              runtime,
            )
          : runNativeUnits(
              {
                sources: [{ source, sourceName: "driver.c" }],
                prebuiltObjectPaths: [],
              },
              "driver.c",
              concrete,
              nativeToolchain,
              "enabled",
              defaults,
              nativeBuildConfiguration,
            );
      const driver = await readFile(fixture("driver.c"), "utf8");
      const cold = await run(driver);
      assert.equal(cold.exitStatus, 0, cold.stderr + cold.stdout);
      assert.match(cold.stdout, /^native: allocations: /mu);
      assert.match(cold.stdout, /^entry: allocations while collecting: /mu);
      assert.match(cold.stdout, /^wrapper: allocations while collecting: /mu);
      assert.match(cold.stdout, /^ffi completion ok$/mu);
      if (nativeTarget!.operatingSystem === "linux") {
        /*
         * How many of them failed depends on the schedule of the host. A
         * host whose clock uses no eventfd, or that hides its descriptors,
         * makes no observation, and the driver says so.
         */
        const observed =
          /^swapped wakeup descriptor: \d of 6 posts failed to wake, /mu;
        const unobserved =
          /^swapped wakeup descriptor: no eventfd of the clock found$/mu;
        assert.ok(
          observed.test(cold.stdout) || unobserved.test(cold.stdout),
          cold.stdout,
        );
      }
      t.diagnostic(cold.stdout.trim());
      assert.equal(published.length, 1);
      assert.ok(published[0]!.includes(prepared.archiveKey));

      /*
       * An ordinary promise allocates as it did before the contract
       * landed. The expected lines are what the runtime of ABI m5-170
       * printed, as docs/evidence/ffi-rollout/F4-09.md records. A change
       * that means to alter the allocation of promises updates them.
       */
      const ordinary = await readFile(fixture("ordinary.c"), "utf8");
      const [withFixtureRuntime, withDefaultRuntime] = [
        await run(ordinary),
        await run(ordinary, false),
      ];
      assert.equal(withDefaultRuntime.exitStatus, 0, withDefaultRuntime.stderr);
      assert.equal(withDefaultRuntime.stdout, ordinaryBaseline);
      assert.equal(withFixtureRuntime.stdout, withDefaultRuntime.stdout);
      assert.equal(withFixtureRuntime.exitStatus, 0);
      assert.equal(published.length, 1);

      /* A program with no operation runs the same and names none of it. */
      const program = join(directory, "main.js");
      await writeFile(program, ordinaryProgram);
      const emitted = await runNativeCli(
        { version: "0.0.0", args: ["build", "--emit-c", program] },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.doesNotMatch(emitted.stdout, completionMarks);
      assert.doesNotMatch(emitted.stdout, /oseo_private_entry_/u);
      const [fixtureRun, defaultRun] = [
        await run(emitted.stdout),
        await run(emitted.stdout, false),
      ];
      assert.equal(defaultRun.exitStatus, 0, defaultRun.stderr);
      assert.equal(fixtureRun.exitStatus, 0, fixtureRun.stderr);
      assert.equal(
        defaultRun.stdout,
        "caught, await, timer 0, job in timer, timer 1, timer 2\n",
        defaultRun.stderr,
      );
      assert.equal(fixtureRun.stdout, defaultRun.stdout, fixtureRun.stderr);
      assert.equal(published.length, 1);
    });
  },
);

test(
  "a stale bridge header refuses the prepared fixture runtime",
  { skip },
  async () => {
    await withFixture(async ({ bridgeHeader, host, runtime }) => {
      const prepare = () =>
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget!,
          runtime,
          nativeBuildConfiguration,
        );
      const prepared = await prepare();
      assert.equal((await prepare()).archiveKey, prepared.archiveKey);
      await writeFile(
        bridgeHeader,
        (await readFile(bridgeHeader, "utf8")) + "\n",
      );
      await assert.rejects(
        runNativeUnits(
          {
            sources: [
              {
                source: "int main(void) { return 0; }\n",
                sourceName: "driver.c",
              },
            ],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          runtime,
        ),
        /generated runtime input/u,
      );
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    });
  },
);

/** Stage the prepared fixture runtime and plan one build of the driver. */
async function planDriver(
  workspace: Workspace,
  target: ReturnType<typeof describeTarget>,
) {
  const prepared = await prepareNativeRuntime(
    workspace.host,
    nativeToolchain,
    target,
    workspace.runtime,
    "optimized",
  );
  const staged = join(workspace.directory, "staged");
  await mkdir(staged);
  const source = join(staged, "driver.c");
  await copyFile(fixture("driver.c"), source);
  await Promise.all(
    prepared.assets.map((asset) =>
      writeFile(join(staged, asset.name), asset.contents),
    ),
  );
  return nativeToolchain.createBuildPlan({
    buildConfiguration: "optimized",
    compilerPath: prepared.compilerPath,
    environment: prepared.toolchainEnvironment,
    generatedSourcePath: source,
    runtimeDirectory: staged,
    runtimeSourcePaths: prepared.assets
      .filter((asset) => asset.kind === "source")
      .map((asset) => join(staged, asset.name)),
    target,
    workingDirectory: staged,
  });
}

test(
  "ThreadSanitizer finds no race in the completion paths",
  { skip: threadSkip },
  async (t) => {
    await withFixture(async (workspace) => {
      const plan = await planDriver(workspace, nativeTarget!);
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const built = await concrete.run({
          ...request,
          /* The archive step between compiling and linking takes none. */
          args:
            request.args[0] === "cc"
              ? [...request.args, "-fsanitize=thread"]
              : request.args,
        });
        assert.equal(built.exitStatus, 0, built.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.ok(elfSymbols(image).has("__tsan_init"));
      const ran = await concrete.run({
        command: plan.executablePath,
        args: [],
        cwd: workspace.directory,
        environment: {
          variables: { TSAN_OPTIONS: "halt_on_error=1 exitcode=66" },
        },
      });
      assert.equal(ran.exitStatus, 0, ran.stderr);
      assert.doesNotMatch(ran.stderr, /ThreadSanitizer/u);
      assert.match(ran.stdout, /^ffi completion ok$/mu);
      t.diagnostic(ran.stdout.trim());
    });
  },
);

test(
  "the completion contract links for static AArch64 Linux",
  { skip: zigSkip },
  async () => {
    await withFixture(async (workspace) => {
      const plan = await planDriver(
        workspace,
        describeTarget("linux-aarch64-musl"),
      );
      for (const request of plan.requests) {
        // eslint-disable-next-line no-await-in-loop -- Build in plan order.
        const built = await concrete.run(request);
        assert.equal(built.exitStatus, 0, built.stderr);
      }
      const image = await readFile(plan.executablePath);
      assert.equal(image.subarray(0, 4).toString("hex"), "7f454c46");
      assert.equal(image.readUInt16LE(18), 183);
      const symbols = elfSymbols(image);
      for (const name of [
        "oseo_ffi_completion_post",
        "oseo_internal_ffi_operation_publish",
        "oseo_internal_ffi_operation_claim",
        "oseo_private_operation_offer",
        "oseo_private_entry_ffi_completion_bridge",
        "oseo_private_entry_ffi_completion_settle",
        "oseo_private_entry_ffi_completion_wrapper",
        "completion_reserve",
        "completion_start",
        ffiAdapterName(original.abiVersion, 0, 0),
      ]) {
        assert.ok(symbols.has(name), name);
      }

      /*
       * A program without a bridge links none of the unit: the scheduler
       * reaches it only through the hooks of a context's first operation.
       */
      const ordinary = join(workspace.directory, "staged", "ordinary.c");
      await copyFile(fixture("ordinary.c"), ordinary);
      const link = plan.requests.at(-1)!;
      const driver = join(workspace.directory, "staged", "driver.c");
      assert.ok(link.args.includes(driver));
      const linked = await concrete.run({
        ...link,
        args: link.args.map((argument) =>
          argument === driver
            ? ordinary
            : argument === plan.executablePath
              ? plan.executablePath + "-ordinary"
              : argument,
        ),
      });
      assert.equal(linked.exitStatus, 0, linked.stderr);
      const plain = elfSymbols(
        await readFile(plan.executablePath + "-ordinary"),
      );
      assert.ok(plain.has("oseo_event_loop_run"));
      for (const name of symbols.keys()) {
        if (completionMarks.test(name)) assert.ok(!plain.has(name), name);
      }
      assert.ok(
        [...symbols.keys()].filter((name) => completionMarks.test(name))
          .length > 20,
      );
    });
  },
);

test("an operation import needs an authorized runtime entry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-completion-"));
  try {
    const { runtime } = await composeCompletionFixture(directory);
    const input = runtime.getRuntimeInput();
    const modules = [input.privateIntrinsicModule ?? []].flat();
    assert.deepEqual(
      modules.map(({ canonicalId }) => canonicalId),
      ["oseo:private/realm", operationModuleId],
    );
    /* Only the wrapper may import it; the two other entries may not. */
    assert.equal(modules[1]!.trustedImporters.length, 1);
    assert.match(modules[1]!.trustedImporters[0]!, /wrapper\.js$/u);
    await assert.rejects(
      prepareNativeRuntime(
        concrete,
        nativeToolchain,
        nativeTarget ?? describeTarget("linux-x86_64-gnu"),
        {
          getRuntimeInput: () => ({
            ...input,
            privateIntrinsicModule: modules.slice(0, 1),
          }),
        },
        nativeBuildConfiguration,
      ),
      /absent from the closed source snapshot/u,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("user modules cannot reach the operation services", { skip }, async () => {
  await withFixture(async ({ directory, host, published, runtime }) => {
    for (const [index, source] of [
      `import { offerOperation } from "${operationModuleId}";`,
      `import * as operation from "${operationModuleId}";`,
      `export * from "${operationModuleId}";`,
      `await import("${operationModuleId}");`,
    ].entries()) {
      const program = join(directory, `user-${index}.mjs`);
      // eslint-disable-next-line no-await-in-loop -- Ordered refusals.
      await writeFile(program, `${source}\nconsole.log("ran");\n`);
      // eslint-disable-next-line no-await-in-loop -- Ordered refusals.
      const refused = await runNativeCli(
        { args: ["run", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(refused.exitStatus, 1, source);
      assert.equal(refused.stdout, "", source);
      assert.match(
        refused.stderr,
        /error\[OSEO1001\]: Module absent from the closed source snapshot/u,
        source,
      );
    }
    assert.deepEqual(published, []);
  });
});
