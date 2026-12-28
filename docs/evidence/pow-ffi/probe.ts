// Linux resource probe. Save exactly the executable run by the CLI so the
// debugger observes the same linked code without a second compilation.
import assert from "node:assert/strict";
import { copyFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runNativeUnits } from "../../../packages/cli/src/index.ts";
import type {
  ProcessRequest,
  RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../../packages/host/src/index.ts";
import { runNativeCli } from "../../../tests/native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../tests/native-toolchain.ts";

/** Compare each collection mode with the same public caller and seed rows. */
export async function probe(
  output: string,
  runtime?: RuntimeInputProvider,
): Promise<void> {
  assert.equal(process.platform, "linux");
  assert.equal(process.arch, "x64");
  const host = createNodeHost();
  const script = fileURLToPath(new URL("edges.js", import.meta.url));
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", script], version: "0.2.0" },
    host,
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  assert.equal(emitted.stdout.split("oseo_event_loop_run(").length, 2);
  const driver = await readFile(new URL("limits.c", import.meta.url), "utf8");
  const source = driver + "\n" + emitted.stdout;
  const units = {
    sources: [{ source, sourceName: "limits.c" }],
    prebuiltObjectPaths: [],
  };
  let ordinary: string | undefined;
  for (const mode of ["ordinary", "forced"]) {
    const marker = "pow-probe-" + mode;
    const run = async (request: ProcessRequest) => {
      if (request.args[0] === marker) {
        await copyFile(request.command, output + "-" + mode);
      }
      return await host.run(request);
    };
    const variables = mode === "forced" ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {};
    // eslint-disable-next-line no-await-in-loop -- Compare in order.
    const result = await runNativeUnits(
      units,
      "limits.c",
      { ...host, run },
      nativeToolchain,
      "enabled",
      undefined,
      nativeBuildConfiguration,
      { args: [marker], environment: { variables } },
      runtime,
    );
    assert.equal(result.exitStatus, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.trimEnd().split("\n").length, 24);
    if (ordinary == null) ordinary = result.stdout;
    else assert.equal(result.stdout, ordinary);
    console.log(mode);
    process.stdout.write(result.stdout);
  }
}
