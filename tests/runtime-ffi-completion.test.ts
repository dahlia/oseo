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
  applyCandidateHunks,
  completionCandidateAssets,
  completionFixtureRuntime,
  composeCompletionCandidate,
  composeCompletionFixture,
  parseCandidatePatch,
  patchedAssetNames,
} from "./native-io/completion-candidate.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

/*
 * FFI rollout unit F4-09, the completion contract. Gate G-NIO is closed,
 * so nothing here is part of the default runtime. Every native test
 * composes the candidate under tests/native-io/completion-candidate/
 * with the deterministic completion source, and the first tests show
 * that the default runtime neither contains nor needs any of it.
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
const candidateMarks =
  /ffi_operations|native_settlement|oseo_ffi_completion|ffi_completion/u;

interface Workspace {
  readonly directory: string;
  /** Uses an archive cache that no other test shares. */
  readonly host: CompilerHost;
  /** Runtime archives published so far. */
  readonly published: readonly string[];
  readonly bridgeHeader: URL;
  readonly runtime: RuntimeInputProvider;
}

async function withCandidate(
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

const sixAssets = [
  "oseo_runtime.h",
  "runtime_core.c",
  "runtime_event_loop.c",
  "runtime_internal.h",
  "runtime_memory.c",
  "runtime_promise.c",
];

test("the default runtime holds no part of the candidate", async () => {
  assert.equal(original.generatedInputs, undefined);
  assert.equal(original.privateIntrinsicModule, undefined);
  for (const asset of original.assets) {
    assert.doesNotMatch(asset.name, /completion/u);
    assert.ok(asset.url.pathname.includes("/packages/runtime-c/native/"));
    // eslint-disable-next-line no-await-in-loop -- Report the first asset.
    const source = await readFile(asset.url, "utf8");
    assert.doesNotMatch(source, candidateMarks, asset.name);
  }
  assert.deepEqual(await patchedAssetNames(), sixAssets);
  for (const { url } of completionCandidateAssets) {
    assert.ok(url.pathname.includes("/tests/native-io/completion-candidate/"));
  }
});

test("the candidate patch applies only to the exact default text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "oseo-completion-patch-"));
  try {
    const assets = await composeCompletionCandidate(directory);
    assert.equal(assets.length, original.assets.length + 2);
    for (const [index, asset] of original.assets.entries()) {
      const composed = assets[index]!;
      assert.equal(composed.name, asset.name);
      assert.equal(composed.kind, asset.kind);
      const changed = sixAssets.includes(asset.name);
      assert.equal(composed.url.href === asset.url.href, !changed);
      if (!changed) continue;
      // eslint-disable-next-line no-await-in-loop -- Six small files.
      const [before, after] = await Promise.all([
        readFile(asset.url, "utf8"),
        readFile(composed.url, "utf8"),
      ]);
      assert.match(after, candidateMarks);
      assert.ok(after.length > before.length);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  const patch = [
    "--- a/packages/runtime-c/native/x.c",
    "+++ b/packages/runtime-c/native/x.c",
    "@@ -1,3 +1,4 @@",
    " a",
    "-b",
    "+c",
    "+d",
    " e",
    "",
  ].join("\n");
  const hunks = parseCandidatePatch(patch).get("x.c")!;
  assert.equal(
    applyCandidateHunks("x.c", "0\na\nb\ne\n", hunks),
    "0\na\nc\nd\ne\n",
  );
  assert.throws(
    () => applyCandidateHunks("x.c", "a\nB\ne\n", hunks),
    /0 places/u,
  );
  assert.throws(
    () => applyCandidateHunks("x.c", "a\nb\ne\na\nb\ne\n", hunks),
    /2 places/u,
  );
  assert.throws(
    () => parseCandidatePatch(patch.replaceAll("packages/runtime-c", "tools")),
    /foreign file/u,
  );
  assert.throws(
    () => parseCandidatePatch(patch.replace("b/packages", "b/other")),
    /renames a file/u,
  );
});

const parse = (text: string) =>
  parseFfiDeclaration({ source: text, sourceId: "bridge.ffi.d.ts" });

test("the inventory admits the two-step start binding", async () => {
  const source = await readFile(fixture("bridge.ffi.d.ts"), "utf8");
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const runtime = completionFixtureRuntime(original.assets).getRuntimeInput();
  const input = runtime.generatedInputs![0]!;
  assert.ok(input.kind === "ffi-adapter");
  const header = resolveFfiHeader("linux-x86_64-gnu", input, runtime.assets);
  assert.ok(header);
  const bindings = parsed.declaration!.bindings;
  assert.deepEqual(
    bindings.map((binding) => admitsFfiBinding(header, binding)),
    [true, true, true, true],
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
    ["in ubytes[size]", "out ubytes[size]"],
  ] as const) {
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
    await withCandidate(async ({ directory, host, published, runtime }) => {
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
      for (const asset of defaults.assets) {
        assert.doesNotMatch(asset.contents, candidateMarks, asset.name);
      }
      const adapter = prepared.assets.find(
        (asset) => asset.name === "internal_ffi_0.c",
      )!.contents;
      assert.ok(adapter.includes(ffiAdapterName(original.abiVersion, 0, 0)));
      const run = (source: string, candidate = true) =>
        candidate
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
      assert.match(cold.stdout, /^ffi completion ok$/mu);
      t.diagnostic(cold.stdout.trim());
      assert.equal(published.length, 1);
      assert.ok(published[0]!.includes(prepared.archiveKey));

      /* An ordinary promise allocates the same with and without it. */
      const ordinary = await readFile(fixture("ordinary.c"), "utf8");
      const [withCandidateRuntime, withDefaultRuntime] = [
        await run(ordinary),
        await run(ordinary, false),
      ];
      assert.equal(withDefaultRuntime.exitStatus, 0, withDefaultRuntime.stderr);
      assert.match(withDefaultRuntime.stdout, /^ordinary ok$/mu);
      assert.match(withDefaultRuntime.stdout, /^order ffrrtffT$/mu);
      assert.equal(withCandidateRuntime.stdout, withDefaultRuntime.stdout);
      assert.equal(withCandidateRuntime.exitStatus, 0);
      t.diagnostic(withDefaultRuntime.stdout.trim().replaceAll("\n", "; "));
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
      assert.doesNotMatch(emitted.stdout, candidateMarks);
      assert.doesNotMatch(emitted.stdout, /oseo_private_entry_/u);
      const [candidateRun, defaultRun] = [
        await run(emitted.stdout),
        await run(emitted.stdout, false),
      ];
      assert.equal(defaultRun.exitStatus, 0, defaultRun.stderr);
      assert.equal(candidateRun.exitStatus, 0, candidateRun.stderr);
      assert.equal(
        defaultRun.stdout,
        "caught, await, timer 0, job in timer, timer 1, timer 2\n",
        defaultRun.stderr,
      );
      assert.equal(candidateRun.stdout, defaultRun.stdout, candidateRun.stderr);
      assert.equal(published.length, 1);
    });
  },
);

test(
  "a stale bridge header refuses the prepared candidate",
  { skip },
  async () => {
    await withCandidate(async ({ bridgeHeader, host, runtime }) => {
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

/** Stage the prepared candidate and plan one build of the driver. */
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
    await withCandidate(async (workspace) => {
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
  "the candidate links for static AArch64 Linux",
  { skip: zigSkip },
  async () => {
    await withCandidate(async (workspace) => {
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
        "oseo_internal_ffi_completions_deliver",
        "oseo_private_entry_ffi_completion_bridge",
        "oseo_private_entry_ffi_completion_settle",
        "completion_reserve",
        ffiAdapterName(original.abiVersion, 0, 0),
      ]) {
        assert.ok(symbols.has(name), name);
      }
    });
  },
);
