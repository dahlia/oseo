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

/*
 * The C baseline for the URI Encode unit of PLAN-RUNTIME-MIGRATION.md:
 * public encodeURI and encodeURIComponent behavior that a replacement must
 * preserve, recorded in docs/evidence/uri-encode-c-baseline/.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runNativeUnits } from "../packages/cli/src/index.ts";
import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const host = process.versions.deno ? createDenoHost() : createNodeHost();

function fixture(name: string): string {
  return fileURLToPath(
    new URL(`fixtures/uri-encode-baseline/${name}`, import.meta.url),
  );
}

/**
 * Runs one fixture natively, with collection at every safepoint unless
 * `forced` is false.
 */
async function observe(args: readonly string[], forced = true) {
  return await runNativeCli(
    {
      args: ["run", ...args],
      execution: {
        // The runtime forces collection whenever the variable is present.
        environment: {
          variables: forced ? { OSEO_GC_EVERY_SAFEPOINT: "1" } : {},
        },
      },
      version: "0.2.0",
    },
    host,
  );
}

test("public Encode matches Node.js and Deno", { skip }, async () => {
  const path = fixture("behavior.js");
  const outputs: string[] = [];
  for (const [command, args] of [
    [process.execPath, [path]],
    ["deno", ["run", "--quiet", path]],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Keep reference runs serial.
    const observed = await host.run({ command, args, cwd: process.cwd() });
    assert.equal(observed.exitStatus, 0, observed.stderr);
    outputs.push(observed.stdout);
  }
  assert.equal(outputs[1], outputs[0]);
  for (const forced of [true, false]) {
    for (const policy of [[], ["--no-specialization"]]) {
      // eslint-disable-next-line no-await-in-loop -- Keep native builds serial.
      const native = await observe([...policy, path], forced);
      assert.equal(native.exitStatus, 0, native.stderr);
      assert.equal(native.stdout, outputs[0], `${forced} ${policy.join(" ")}`);
    }
  }
});

test(
  "Encode errors come from the called function's realm",
  { skip },
  async () => {
    const native = await observe(["--test262-host", fixture("realm.js")]);
    assert.equal(native.exitStatus, 0, native.stderr);
    assert.equal(
      native.stdout,
      "foreign URIError true true\n" +
        "foreign TypeError true true\n" +
        "identity true true\n",
    );
  },
);

test("public Encode at the active native frame limit", { skip }, async (t) => {
  const source = await readFile(fixture("resource.c"), "utf8");
  const result = await runNativeUnits(
    {
      sources: [{ source, sourceName: "resource.c" }],
      prebuiltObjectPaths: [],
    },
    "resource.c",
    host,
    nativeToolchain,
    "enabled",
    undefined,
    nativeBuildConfiguration,
  );
  assert.equal(result.exitStatus, 0, result.stderr);
  assert.equal(
    result.stdout,
    "encodeURI 0 %C3%A9%20/\n" +
      "encodeURI 65536 %C3%A9%20/\n" +
      "encodeURIComponent 0 %C3%A9%20%2F\n" +
      "encodeURIComponent 65536 %C3%A9%20%2F\n",
  );
  t.diagnostic(`C / ${nativeBuildConfiguration} / ${nativeTarget?.name}`);
});
