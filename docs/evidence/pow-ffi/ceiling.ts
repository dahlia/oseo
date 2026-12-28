// Check each public C path independently of the paired power experiment.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runNativeUnits } from "../../../packages/cli/src/index.ts";
import { createNodeHost } from "../../../packages/host/src/index.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "../../../tests/native-toolchain.ts";

assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
const source = await readFile(new URL("ceiling.c", import.meta.url), "utf8");
const result = await runNativeUnits(
  {
    sources: [{ source, sourceName: "ceiling.c" }],
    prebuiltObjectPaths: [],
  },
  "ceiling.c",
  createNodeHost(),
  nativeToolchain,
  "enabled",
  undefined,
  nativeBuildConfiguration,
  { environment: { variables: { OSEO_GC_EVERY_SAFEPOINT: "1" } } },
);
assert.equal(result.exitStatus, 0, result.stderr);
assert.equal(result.stderr, "");
assert.equal(new Set(result.stdout.trimEnd().split("\n")).size, 37);
process.stdout.write(result.stdout);
