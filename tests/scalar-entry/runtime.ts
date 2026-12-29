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

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  defaultComponents,
  PreparedNativeRuntimeMismatchError,
} from "../../packages/cli/src/index.ts";
import type {
  CompilerHost,
  RuntimeAsset,
  RuntimeInputProvider,
} from "../../packages/compiler/src/index.ts";
import { parseFfiDeclaration } from "../../packages/parser-babel/src/index.ts";
import {
  compileMergedScalars,
  compileScalar,
  ScalarError,
  type Signature,
} from "./compile.ts";

interface Entry {
  readonly entry: URL;
  readonly signature: Signature;
}

/** An entry that takes the place of one static C helper. */
interface MergedEntry extends Entry {
  readonly exportName: string;
  readonly symbol: string;
}

/** The trusted fixture, never a module requested by user code. */
interface Provider {
  readonly declaration: URL;
  readonly symbol: string;
  readonly provider: string;
  readonly header: string;
  readonly extra?: readonly RuntimeAsset[];
  readonly site: string;
  readonly include: (original: string) => string;
}

/** Declaration version 1 with one separate entry, or 2 with merged ones. */
type Registration =
  | (Provider & Entry & { readonly merged?: undefined })
  | (Provider & { readonly merged: readonly MergedEntry[] });

/** The inputs and the checking host of one selected entry. */
export interface Selection {
  readonly host: CompilerHost;
  readonly runtime: RuntimeInputProvider;
  readonly header: string;
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Capture a content-addressed header and its single inclusion site.
 * A selection must travel with its checking host. Keep this experiment
 * outside the public CLI and its registration and distribution surfaces.
 */
export async function selectScalar(
  concrete: CompilerHost,
  registration: Registration,
): Promise<Selection> {
  const base = defaultComponents.runtime.getRuntimeInput();
  const assets = [...base.assets, ...(registration.extra ?? [])];
  const captured = new Map<string, string>();
  function read(url: URL): string {
    const text = readFileSync(url, "utf8");
    if (text.includes("\uFFFD")) throw new Error("Invalid fixture text");
    captured.set(url.href, text);
    return text;
  }
  const { declaration, header, provider, site, merged } = registration;
  const virtual = new URL(
    declaration.href.replace(/\.ffi\.d\.ts$/u, ".ffi.js"),
  );
  const names = new Set(assets.map((a) => a.name.toLowerCase()));
  const h = assets.find((a) => a.kind === "header" && a.name === header);
  const c = assets.find((a) => a.kind === "source" && a.name === provider);
  if (
    !h ||
    !c ||
    names.size !== assets.length ||
    names.has("scalar.h") ||
    !virtual.href.endsWith(".ffi.js") ||
    existsSync(virtual)
  ) {
    throw new Error("Expected a unique bundled scalar registration.");
  }
  const declarationText = read(declaration);
  // The shared parser accepts both versions and erases the marker.
  const version = merged ? 2 : 1;
  const [marker] = declarationText.split(/\r?\n/u, 1);
  if (marker !== `// @oseo-ffi-version ${version}`) {
    throw new Error(`Expected the version ${version} scalar fixture header.`);
  }
  const parsed = parseFfiDeclaration({
    source: declarationText,
    sourceId: declaration.href,
  });
  if (!parsed.declaration) throw new ScalarError(parsed.diagnostics[0]!);
  const [binding] = parsed.declaration.bindings;
  if (
    parsed.declaration.header !== header ||
    parsed.declaration.bindings.length !== 1 ||
    binding?.symbol !== registration.symbol
  ) {
    throw new Error("Mismatched scalar provider.");
  }
  read(h.url);
  read(c.url);
  const original = assets.find((a) => a.name === site);
  const included = registration.include(original ? read(original.url) : "");
  const entries = merged ?? [registration];
  const inputs = entries.map(({ entry }) => ({
    source: read(entry),
    sourceId: entry.href,
  }));
  const module = {
    canonicalId: virtual.href,
    moduleIndex: 0,
    abiVersion: base.abiVersion,
    trustedImporters: new Set(entries.map(({ entry }) => entry.href)),
    sourceHash: digest(captured.get(declaration.href)!),
    declaration: parsed.declaration,
  };
  const emitted = merged
    ? await compileMergedScalars(
        merged.map((entry, index) => ({ ...entry, input: inputs[index]! })),
        module,
      )
    : await compileScalar(inputs[0]!, registration.signature, module);
  const identity = digest(
    JSON.stringify([
      merged
        ? merged.map((e) => [e.exportName, e.symbol, e.signature])
        : registration.signature,
      header,
      provider,
      site,
      registration.symbol,
      [...captured],
    ]),
  );
  const stamp = `/* oseo-private-scalar/1 sha256 ${identity} */`;
  const generated = stamp + "\n" + emitted;
  function add(name: string, kind: RuntimeAsset["kind"], text: string): void {
    const url = new URL(`scalar:${digest(text)}/${name}`);
    captured.set(url.href, text);
    const index = assets.findIndex((a) => a.name === name);
    assets.splice(index < 0 ? assets.length : index, index < 0 ? 0 : 1, {
      kind,
      name,
      url,
    });
  }
  add("scalar.h", "header", generated);
  add(site, "source", included);

  function verify(): void {
    for (const [location, text] of captured) {
      if (location.startsWith("scalar:")) continue;
      if (
        existsSync(virtual) ||
        !existsSync(new URL(location)) ||
        readFileSync(new URL(location), "utf8") !== text
      ) {
        throw new PreparedNativeRuntimeMismatchError("scalar input");
      }
    }
  }
  verify();
  return {
    runtime: {
      getRuntimeInput: () => {
        verify();
        return { ...base, assets };
      },
    },
    host: {
      ...concrete,
      readTextFile: async (path) =>
        captured.get(String(path)) ?? (await concrete.readTextFile(path)),
      run: (request) => {
        verify();
        return concrete.run(request);
      },
    },
    header: generated,
  };
}
