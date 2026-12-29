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

import { cRuntimeProvider } from "@oseo/runtime-c";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  readMathScalarSources,
  renderMathScalar,
} from "../tools/generate-math-scalar.ts";
import { ScalarError } from "../tools/scalar-entry.ts";

const runtime = new URL("../../runtime-c/", import.meta.url);
const digest = /Source SHA-256\n   [a-f0-9]{64}/u;
const sources = await readMathScalarSources();
const header = await renderMathScalar(sources);

test("the scalar Math sources regenerate the shipped header", async () => {
  const path = new URL("native/runtime_math_scalar.generated.h", runtime);
  assert.equal(header, await readFile(path, "utf8"));
  assert.match(header, /SPDX-License-Identifier: MIT \*\//u);
  assert.match(header, digest);
  // A runtime ABI change of another unit must leave the header alone.
  const { abiVersion } = cRuntimeProvider.getRuntimeInput();
  assert.ok(!header.includes(abiVersion.replace("-", "_")));
  assert.doesNotMatch(header, /Oseo(?:Context|Result|Value)|oseo_roots/u);
});

test("the fingerprint covers all three sources", async () => {
  const body = header.replace(digest, "");
  for (const name of ["word", "unary", "product"] as const) {
    // eslint-disable-next-line no-await-in-loop -- Change one input at a time.
    const changed = await renderMathScalar({
      ...sources,
      [name]: `${sources[name]}\n`,
    });
    assert.notEqual(changed.match(digest)?.[0], header.match(digest)?.[0]);
    assert.equal(changed.replace(digest, ""), body);
  }
  const annotated = sources.unary.replace("x: number", "x: boolean");
  assert.notEqual(annotated, sources.unary);
  const hinted = await renderMathScalar({ ...sources, unary: annotated });
  assert.equal(hinted.replace(digest, ""), body);
});

test("the generator refuses a body outside scalar admission", async () => {
  const product = sources.product.replace("return (", "return {} + (");
  assert.notEqual(product, sources.product);
  await assert.rejects(renderMathScalar({ ...sources, product }), ScalarError);
});
