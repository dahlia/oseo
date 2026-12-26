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
import { readFile } from "node:fs/promises";
import test from "node:test";
import { renderUriScan } from "../tools/generate-uri-scan.ts";

const runtime = new URL("../../runtime-c/", import.meta.url);
const sourcePath = new URL("runtime-src/uri-encode.ts.txt", runtime);
const headerPath = new URL("native/runtime_uri_scan.generated.h", runtime);
const sourceDigest = /Source SHA-256\n   [a-f0-9]{64}/u;

test("the private scan regenerates the shipped header", async () => {
  const [source, checked] = await Promise.all([
    readFile(sourcePath, "utf8"),
    readFile(headerPath, "utf8"),
  ]);
  const header = await renderUriScan(source);
  assert.equal(header, checked);
  assert.match(header, /SPDX-License-Identifier: MIT \*\//u);
  assert.match(header, sourceDigest);
  assert.match(header, /OSEO_MAX_STRING_LENGTH/u);
});

test("the scan source fingerprint is independent of the C body", async () => {
  const source = await readFile(sourcePath, "utf8");
  const header = await renderUriScan(source);
  const annotation = await renderUriScan(
    source.replace("text: string", "text: unknown"),
  );
  const altered = await renderUriScan(
    source.replace("unit >= 65", "unit >= 66"),
  );
  assert.notEqual(
    annotation.match(sourceDigest)?.[0],
    header.match(sourceDigest)?.[0],
  );
  assert.equal(
    annotation.replace(sourceDigest, ""),
    header.replace(sourceDigest, ""),
  );
  assert.notEqual(
    altered.replace(sourceDigest, ""),
    header.replace(sourceDigest, ""),
  );
});

test("the generator wraps a proved chain of unary operators", async () => {
  const source = await readFile(sourcePath, "utf8");
  const unary = ["!".repeat(35), "!".repeat(40), "!".repeat(26) + "reserved"];
  const header = await renderUriScan(
    source.replace("reserved !== true", unary.join("\n    ")),
  );
  assert.equal(header.match(/\(!\s/gu)?.length, 101);
  assert.ok(header.split("\n").every((line) => line.length <= 80));
});

test("the generator refuses source outside the proved scan", async () => {
  const source = await readFile(sourcePath, "utf8");
  await assert.rejects(
    renderUriScan(
      source.replace("read(text, i)", "read(text, i + 1)"),
      "scan.ts",
    ),
    /^Error: scan\.ts:\d+:\d+:/u,
  );
});
