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

import { emitPrivateUriScan } from "@oseo/backend-c";
import {
  compilePrivateFfiEntry,
  createPrivateUriScanRegistry,
} from "@oseo/compiler";
import type { Diagnostic } from "@oseo/compiler";
import { babelModuleFrontend } from "@oseo/parser-babel";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const canonicalId = "file:///oseo-runtime/uri-encode.ts";
const runtimeRoot = new URL("../../runtime-c/", import.meta.url);
const sourceFile = new URL("runtime-src/uri-encode.ts.txt", runtimeRoot);
const headerFile = new URL("native/runtime_uri_scan.generated.h", runtimeRoot);

function refused(path: string, diagnostics: readonly Diagnostic[]): Error {
  const diagnostic = diagnostics[0];
  if (diagnostic == null) return new Error(`${path}: URI scan was not proved.`);
  const { line, column } = diagnostic.range.start;
  return new Error(`${path}:${line}:${column}: ${diagnostic.message}`);
}

/** Render the checked scan for the runtime's single C include site. */
export async function renderUriScan(
  source: string,
  path: string = fileURLToPath(sourceFile),
): Promise<string> {
  if (
    !source.isWellFormed() ||
    source.startsWith("\uFEFF") ||
    source.includes("\r")
  ) {
    throw new Error(`${path}: expected well-formed UTF-8 with LF and no BOM.`);
  }
  const overlongLine = source.split("\n").findIndex((line) => line.length > 80);
  if (overlongLine >= 0) {
    throw new Error(`${path}:${overlongLine + 1}: line exceeds 80 columns.`);
  }
  const sourceDigest = createHash("sha256").update(source).digest("hex");
  const registry = createPrivateUriScanRegistry(babelModuleFrontend, {
    canonicalId,
    sourceDigest,
  });
  const loaded = await registry.buildGraph({ source, sourceId: canonicalId });
  if (loaded.graph == null) throw refused(path, loaded.diagnostics);
  const checked = compilePrivateFfiEntry(loaded.graph, [], new Map());
  if (checked.uriScan == null) throw refused(path, checked.diagnostics);
  const header = emitPrivateUriScan(checked.uriScan);
  if (header.split("\n").some((line) => line.length > 80)) {
    throw new Error(`${path}: generated URI scan exceeds 80 columns.`);
  }
  return header;
}

async function main(args: readonly string[]): Promise<void> {
  const update = args.length === 1 && args[0] === "--update";
  if (!update && args.length !== 0) {
    throw new Error("Usage: generate-uri-scan.ts [--update]");
  }

  const bytes = await readFile(sourceFile);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let source: string;
  try {
    source = decoder.decode(bytes);
  } catch {
    throw new Error(`${fileURLToPath(sourceFile)}: invalid UTF-8.`);
  }
  const header = await renderUriScan(source);
  if (update) {
    const prefix = fileURLToPath(
      new URL("runtime-src/.uri-scan-", runtimeRoot),
    );
    const directory = await mkdtemp(prefix);
    try {
      const output = join(directory, "runtime_uri_scan.generated.h");
      await writeFile(output, header, { flag: "wx" });
      await rename(output, headerFile);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    return;
  }

  let actual: Buffer | undefined;
  try {
    actual = await readFile(headerFile);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }
  if (actual?.equals(Buffer.from(header)) !== true) {
    throw new Error(
      `${fileURLToPath(headerFile)}: run mise run runtime:uri-scan:update.`,
    );
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
