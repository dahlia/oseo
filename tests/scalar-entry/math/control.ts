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
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { defaultComponents } from "../../../packages/cli/src/index.ts";
import type {
  CompilerHost,
  RuntimeInputProvider,
} from "../../../packages/compiler/src/index.ts";

/** SHA-256 of the *runtime_math.c* that computed the four functions in C. */
export const controlDigest =
  "a99bcac6400de899d667ef9c129f2b5d4f0f4644da912c84407beefa6a5f96b2";

export const generatedHeader = "runtime_math_scalar.generated.h";

const site = "runtime_math.c";
const include = `#include "${generatedHeader}"\n\n`;

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Put the C helpers of the `math-scalar` unit back into *runtime_math.c*.
 * The comparison needs them until the unit is adopted, so they live here and
 * not in the runtime package. Later edits elsewhere in the file carry over.
 */
export async function controlSource(): Promise<string> {
  const asset = defaultComponents.runtime
    .getRuntimeInput()
    .assets.find(({ name }) => name === site);
  assert.ok(asset);
  let source = await readFile(asset.url, "utf8");
  if (!source.includes(include)) return source;
  const replaceOnce = (from: string, to: string) => {
    assert.equal(source.split(from).length, 2, from);
    source = source.replace(from, () => to);
  };
  replaceOnce(
    include,
    await readFile(new URL("control.c.txt", import.meta.url), "utf8"),
  );
  replaceOnce("    double selector;\n", "");
  for (const [index, name] of ["round", "sign", "clz32"].entries()) {
    replaceOnce(`selector = ${index}.0; break;`, `return math_${name}(value);`);
  }
  replaceOnce("    return oseo_scalar_unary(selector, value);\n", "");
  replaceOnce("oseo_scalar_product(first, second)", "math_imul(first, second)");
  return source;
}

/** The default runtime with the unit's C helpers, for tests and evidence. */
export async function selectMathControl(host: CompilerHost): Promise<{
  readonly host: CompilerHost;
  readonly runtime: RuntimeInputProvider;
}> {
  const text = await controlSource();
  const url = new URL(`math-control:${sha256(text)}/${site}`);
  return {
    host: {
      ...host,
      readTextFile: async (path) =>
        String(path) === url.href ? text : await host.readTextFile(path),
    },
    runtime: {
      getRuntimeInput() {
        const base = defaultComponents.runtime.getRuntimeInput();
        return {
          ...base,
          assets: base.assets
            .filter(({ name }) => name !== generatedHeader)
            .map((asset) =>
              asset.name === site ? { kind: "source", name: site, url } : asset,
            ),
        };
      },
    },
  };
}
