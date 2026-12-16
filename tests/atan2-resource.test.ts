import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runNativeCli } from "./native-cli.ts";
import { runNativeUnits } from "../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;

const maxDepth = 256;
const maxSlots = 65_536;
const normalZero = "normal +0";
const reentered = "y nested +0 x normal +0";
const depthError = "throw undefined OSEO2001: Maximum call depth exceeded.";
const frameError =
  "throw undefined OSEO2001: Maximum active native frame budget exceeded.";

function expectedResourceRows(
  mode: string,
  hookCharge: number,
): readonly string[] {
  const primitiveOutcomes = [normalZero, normalZero, depthError];
  const nativeOutcomes = [reentered, `y ${depthError}`, depthError];
  const primitiveDepths = [0, maxDepth - 1, maxDepth];
  const nativeDepths = [0, maxDepth - 2, maxDepth - 1];
  const activeSlots = [0, maxSlots - 1, maxSlots];
  const matrix = primitiveDepths.flatMap((depth, i) =>
    activeSlots.flatMap((used) => [
      `primitive ${depth} ${used} ${primitiveOutcomes[i]}`,
      `native ${nativeDepths[i]} ${used} ${nativeOutcomes[i]}`,
    ]),
  );
  const compiled: string[] = [];
  for (const offset of [-1, 0, 1]) {
    compiled.push(`compiled free ${hookCharge + offset} hook ${hookCharge}`);
    if (offset < 0) compiled.push(frameError);
    else compiled.push("compiled entered", "compiled nested", normalZero);
  }
  return [
    mode,
    ...matrix,
    "missing 0 0 normal NaN",
    "one 0 0 normal NaN",
    "excess 0 0 normal +0",
    `null vector 0 ${maxSlots} throw undefined OSEO2001: ` +
      "Math arguments are missing.",
    ...compiled,
  ];
}

test("public atan2 at the combined resource limits", { skip }, async (t) => {
  const host = process.versions.deno ? createDenoHost() : createNodeHost();
  const resource = await readFile(
    new URL("fixtures/atan2-resource/resource.c", import.meta.url),
    "utf8",
  );
  const hook = new URL(
    "fixtures/atan2-resource/compiled-hook.js",
    import.meta.url,
  );
  const emitted = await runNativeCli(
    { args: ["build", "--emit-c", fileURLToPath(hook)], version: "0.2.0" },
    host,
  );
  assert.equal(emitted.exitStatus, 0, emitted.stderr);
  // This script defines one compiled callable, the valueOf method. Read
  // its dispatch charge and let the native compiler evaluate the cost macro.
  const charges = [
    ...emitted.stdout.matchAll(
      /oseo_frame_enter\(context, (OSEO_CALLABLE_FRAME_COST\(\d+u\))\);/gu,
    ),
  ];
  assert.equal(charges.length, 1, "expected one compiled hook entry charge");
  assert.equal(emitted.stdout.split("oseo_event_loop_run(").length, 2);
  const source =
    `#define COMPILED_HOOK_COST ${charges[0]![1]}\n` +
    resource +
    "\n" +
    emitted.stdout;
  const units = {
    sources: [{ source, sourceName: "resource.c" }],
    prebuiltObjectPaths: [],
  };

  for (const mode of ["forced", "ordinary"]) {
    const label = [mode, nativeBuildConfiguration, nativeTarget?.name].join(
      " / ",
    );
    const environment = {
      variables: mode === "forced" ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
    };
    // eslint-disable-next-line no-await-in-loop -- Keep native builds serial.
    const result = await runNativeUnits(
      units,
      "resource.c",
      host,
      nativeToolchain,
      "enabled",
      undefined,
      nativeBuildConfiguration,
      { args: [mode], environment },
    );
    assert.equal(result.exitStatus, 0, `${label}\n${result.stderr}`);
    assert.equal(result.stderr, "", label);
    const compiled = /^compiled free \d+ hook (\d+)$/mu.exec(result.stdout);
    assert.ok(compiled, `${label}\n${result.stdout}`);
    const hookCharge = Number(compiled[1]);
    assert.deepEqual(
      result.stdout.trimEnd().split("\n"),
      expectedResourceRows(mode, hookCharge),
      label,
    );
    t.diagnostic(`${label} / compiled hook ${hookCharge} slots`);
  }
});
