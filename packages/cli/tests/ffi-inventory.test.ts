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
import test from "node:test";
import { fileURLToPath } from "node:url";
import type {
  CompilerHost,
  PrivateFfiAdapter,
  RuntimeAsset,
  TargetName,
} from "@oseo/compiler";
import { resolveFfiHeader } from "@oseo/compiler";
import { createNodeHost } from "@oseo/host";
import { babelFrontend, parseFfiDeclaration } from "@oseo/parser-babel";
import { generateRuntimeAssets } from "../src/private-runtime.ts";

const url = new URL("./math.ffi.d.ts", import.meta.url);
const math: PrivateFfiAdapter = {
  kind: "ffi-adapter",
  name: "internal_ffi_0.c",
  moduleIndex: 0,
  url,
  trustedEntries: [],
  header: "math.h",
  logicalHeader: "math.h",
};
const declaration = `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(x: number, n: number): number;`;

async function generate(
  source: string,
  registration: PrivateFfiAdapter = math,
  assets: readonly RuntimeAsset[] = [],
  target: TargetName = "linux-x86_64-gnu",
) {
  const host: CompilerHost = {
    ...createNodeHost(),
    async readTextFile() {
      return source;
    },
    async describeFile(path) {
      if (path !== fileURLToPath(url)) return undefined;
      return {
        realPath: path,
        device: 1,
        inode: 1,
        size: source.length,
        modifiedAtMilliseconds: 0,
      };
    },
    run() {
      assert.fail("Admission must precede any C tool.");
    },
  };
  const [adapter] = await generateRuntimeAssets(
    host,
    babelFrontend,
    { abiVersion: "test", assets, generatedInputs: [registration] },
    target,
    new Map(),
  );
  return adapter!.contents;
}

test("only a reviewed header and prototype reach the C prelude", async () => {
  const output = await generate(declaration);
  assert.match(output, /_Generic\(&ldexp, double \(\*\)\(double, int\)/u);
  assert.doesNotMatch(output, /#define _POSIX_C_SOURCE/u);
  const refused = /Unregistered FFI target header/u;
  await Promise.all(
    ["stdlib.h", "other.h", "../math.h", "/math.h", "math.h -DOTHER"].map(
      (header) =>
        assert.rejects(
          generate(declaration.replace("math.h", header), {
            ...math,
            logicalHeader: header,
            header,
          }),
          refused,
        ),
    ),
  );
  await Promise.all([
    assert.rejects(
      generate(declaration, { ...math, header: "string.h" }),
      refused,
    ),
    assert.rejects(
      generate(declaration.replace("math.h", "string.h")),
      refused,
    ),
    assert.rejects(generate(declaration.replace("ldexp", "scalbn")), refused),
    assert.rejects(generate(declaration.replace("ldexp", "memcmp")), refused),
    assert.rejects(
      generate(declaration.replace("double, int", "int, int")),
      refused,
    ),
    assert.rejects(
      generate(declaration.replace("-> double", "-> int")),
      refused,
    ),
    assert.rejects(
      generate(declaration, { ...math, provider: "fake.c" }, [
        { kind: "source", name: "fake.c", url },
      ]),
      refused,
    ),
    ...["math.h", "Math.h", "STRING.H"].map((name) =>
      assert.rejects(
        generate(declaration, math, [{ kind: "header", name, url }]),
        refused,
      ),
    ),
  ]);
});

test("FFI declarations cannot request a macro or a flag", async () => {
  for (const directive of [
    "define _GNU_SOURCE",
    "define _POSIX_C_SOURCE 200809L",
    "flag -lm",
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Check each diagnostic.
    await assert.rejects(
      generate(declaration + "\n// @oseo-ffi-" + directive),
      /complete FFI binding/u,
    );
  }
});

test("bundled symbols and aliases belong to one header", async () => {
  const source = `// @oseo-ffi-version 2
// @oseo-ffi-include "probe.h"
// @oseo-ffi scalar_put_alias
// @oseo-ffi-abi (probe_count_t) -> void
export function put(n: number): void;`;
  const registration = {
    ...math,
    logicalHeader: "probe.h",
    header: "probe.h",
    provider: "probe.c",
  };
  const assets: readonly RuntimeAsset[] = [
    { kind: "header", name: "probe.h", url },
    { kind: "source", name: "probe.c", url },
  ];
  assert.equal(
    parseFfiDeclaration({ sourceId: url.href, source }).declaration,
    undefined,
  );
  const targets: readonly TargetName[] = [
    "linux-x86_64-gnu",
    "linux-aarch64-musl",
    "macos-aarch64",
  ];
  await Promise.all(
    targets.map(async (target) => {
      const text = await generate(source, registration, assets, target);
      assert.match(text, /FFI scalar width or signedness: probe_count_t/u);
    }),
  );
  const refused = /Unregistered FFI target header/u;
  await Promise.all([
    assert.rejects(generate(source, registration, assets.slice(0, 1)), refused),
    assert.rejects(generate(source, registration, assets.slice(1)), refused),
    assert.rejects(
      generate(source, registration, [
        ...assets,
        { kind: "header", name: "math.h", url },
      ]),
      refused,
    ),
    assert.rejects(
      generate(source, { ...registration, provider: "other.c" }, [
        ...assets,
        { kind: "source", name: "other.c", url },
      ]),
      refused,
    ),
    assert.rejects(
      generate(
        source.replace("scalar_put_alias", "other"),
        registration,
        assets,
      ),
      refused,
    ),
    assert.rejects(
      generate(
        source.replace("probe_count_t", "inventory_count_t"),
        registration,
        assets,
      ),
      /signature/u,
    ),
    assert.rejects(
      generate(
        declaration
          .replace("version 1", "version 2")
          .replace("double, int", "double, probe_count_t"),
      ),
      /signature/u,
    ),
  ]);
});

test("each target names its system math library", () => {
  for (const [target, library] of [
    ["linux-x86_64-gnu", "m"],
    ["linux-aarch64-musl", "c"],
    ["macos-aarch64", "System"],
  ] as const) {
    assert.deepEqual(resolveFfiHeader(target, math, [])?.provider, {
      kind: "system",
      library,
    });
  }
});
