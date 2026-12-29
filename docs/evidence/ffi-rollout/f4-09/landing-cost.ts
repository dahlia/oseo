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

/**
 * Compares the default runtime with the one of a base revision for
 * programs that start no native operation: the size of the runtime archive
 * and of two executables, and the output of *loop.c*, which counts
 * instructions and reports the stack and the frame accounting at the
 * callback edges of the event loop. See *../F4-09.md* for the result.
 *
 * Usage:
 *
 * ~~~~ sh
 * git archive BASE packages/runtime-c | tar -x -C BASE_DIRECTORY
 * node docs/evidence/ffi-rollout/f4-09/landing-cost.ts \
 *   BASE_DIRECTORY/packages/runtime-c WORK_DIRECTORY
 * ~~~~
 *
 * Both runtimes are built from source by the selected toolchain, in the
 * checked and the optimized configuration, with nothing taken from the
 * archive cache.
 */

import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { prepareNativeRuntime } from "../../../../packages/cli/src/index.ts";
import {
  targetForExecutionHost,
  type RuntimeInputProvider,
} from "../../../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../../../packages/host/src/index.ts";
import { cRuntimeProvider } from "../../../../packages/runtime-c/src/index.ts";
import { elfSymbols } from "../../../../tests/helpers/elf-symbols.ts";
import { runNativeCli } from "../../../../tests/native-cli.ts";
import { nativeToolchain } from "../../../../tests/native-toolchain.ts";

const [, , baseDirectory, workDirectory] = process.argv;
assert.ok(
  baseDirectory && workDirectory,
  "usage: landing-cost.ts BASE_RUNTIME_C_DIRECTORY WORK_DIRECTORY",
);
const host = createNodeHost();
const target = targetForExecutionHost(host.executionHost!);
assert.ok(target, "requires a supported native host");
const repository = (path: string) =>
  new URL("../../../../" + path, import.meta.url);
const base: { readonly cRuntimeProvider: RuntimeInputProvider } = await import(
  pathToFileURL(resolve(baseDirectory, "src/index.ts")).href
);

/** A program with timers, promise jobs, and `await`, and no operation. */
const program = `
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

interface Built {
  readonly bytes: number;
  readonly sections: string;
  readonly stdout: string;
}

/** The text, data, and bss sizes that binutils reports for one file. */
async function sections(path: string): Promise<string> {
  const sized = await host.run({
    command: "size",
    args: ["-t", path],
    cwd: workDirectory!,
    environment: { variables: {} },
  });
  assert.equal(sized.exitStatus, 0, sized.stderr);
  const [text, data, bss] = sized.stdout
    .trim()
    .split("\n")
    .at(-1)!
    .split(/\s+/u)
    .filter(Boolean);
  return `text ${text} data ${data} bss ${bss}`;
}

async function measure(
  label: string,
  runtime: RuntimeInputProvider,
  configuration: "checked" | "optimized",
  emitted: string,
): Promise<void> {
  const prepared = await prepareNativeRuntime(
    host,
    nativeToolchain,
    target!,
    runtime,
    configuration,
  );
  const staged = join(workDirectory!, `${label}-${configuration}`);
  await mkdir(staged, { recursive: true });
  await Promise.all(
    prepared.assets.map((asset) =>
      writeFile(join(staged, asset.name), asset.contents),
    ),
  );
  /* The driver includes the deterministic clock, which is no asset. */
  for (const name of ["deterministic-clock.h", "deterministic-clock.c"]) {
    // eslint-disable-next-line no-await-in-loop -- Two small files.
    await copyFile(repository("tests/native-io/" + name), join(staged, name));
  }
  const sources = new Map([
    [
      "loop.c",
      (await readFile(new URL("loop.c", import.meta.url), "utf8")) +
        '\n#include "deterministic-clock.c"\n',
    ],
    ["program.c", emitted],
  ]);
  const built = new Map<string, Built>();
  let archive = "";
  for (const [name, source] of sources) {
    const path = join(staged, name);
    // eslint-disable-next-line no-await-in-loop -- Build in a fixed order.
    await writeFile(path, source);
    const plan = nativeToolchain.createBuildPlan({
      buildConfiguration: configuration,
      compilerPath: prepared.compilerPath,
      environment: prepared.toolchainEnvironment,
      generatedSourcePath: path,
      runtimeDirectory: staged,
      runtimeSourcePaths: prepared.assets
        .filter((asset) => asset.kind === "source")
        .map((asset) => join(staged, asset.name)),
      target: target!,
      workingDirectory: staged,
    });
    /* The archive is built once; a later program only links against it. */
    const requests = archive === "" ? plan.requests : plan.requests.slice(-1);
    for (const request of requests) {
      // eslint-disable-next-line no-await-in-loop -- Build in plan order.
      const result = await host.run(request);
      assert.equal(result.exitStatus, 0, result.stderr);
      const made = request.args.find((argument) => argument.endsWith(".a"));
      if (made != null) archive = made;
    }
    // eslint-disable-next-line no-await-in-loop -- Run in a fixed order.
    const ran = await host.run({
      command: plan.executablePath,
      args: [],
      cwd: staged,
      environment: { variables: {} },
    });
    assert.equal(ran.exitStatus, 0, ran.stderr);
    // eslint-disable-next-line no-await-in-loop -- One file at a time.
    const image = await readFile(plan.executablePath);
    /* Neither program has a bridge, so neither links the completion unit. */
    assert.ok(!elfSymbols(image).has("oseo_ffi_completion_post"));
    built.set(name, {
      bytes: image.length,
      // eslint-disable-next-line no-await-in-loop -- One file at a time.
      sections: await sections(plan.executablePath),
      stdout: ran.stdout,
    });
  }
  const input = runtime.getRuntimeInput();
  console.log(`## ${label} ${configuration}`);
  console.log("abi", input.abiVersion, "assets", input.assets.length);
  console.log(
    "archive bytes",
    (await stat(archive)).size,
    await sections(archive),
  );
  for (const [name, { bytes, sections: sized, stdout }] of built) {
    console.log(name, "executable bytes", bytes, sized);
    console.log(stdout.trimEnd());
  }
}

await mkdir(workDirectory, { recursive: true });
const source = join(workDirectory, "program.mjs");
await writeFile(source, program);
const emitted = await runNativeCli(
  { version: "0.0.0", args: ["build", "--emit-c", source] },
  host,
);
assert.equal(emitted.exitStatus, 0, emitted.stderr);
console.log("target", target.name, "toolchain", nativeToolchain.adapter);
for (const configuration of ["checked", "optimized"] as const) {
  // eslint-disable-next-line no-await-in-loop -- Print in a fixed order.
  await measure("base", base.cRuntimeProvider, configuration, emitted.stdout);
  // eslint-disable-next-line no-await-in-loop -- Print in a fixed order.
  await measure("landed", cRuntimeProvider, configuration, emitted.stdout);
}
