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
import test from "node:test";
import {
  buildModuleGraph,
  compileModuleGraph,
  compilePrivateFfiEntry,
  createFfiModuleLoader,
  privateStringModuleId,
  type ModuleSourceFrontend,
} from "../packages/compiler/src/index.ts";
// oxfmt-ignore
import {
  createPrivateUriScanRegistry,
} from "../packages/compiler/src/private-uri-scan-registry.ts";
import { fileModuleResolver } from "../packages/host/src/index.ts";
import { babelModuleFrontend } from "../packages/parser-babel/src/index.ts";

const sourceId = "file:///runtime/encode-scan.ts";

function digit(nibble: string): string {
  return `(${nibble}) + ((${nibble}) < 10 ? 48 : 55)`;
}

function triplet(byte: string): string {
  const hi = `((${byte}) >>> 4) & 15`;
  const lo = `(${byte}) & 15`;
  return `escapeByte(37, ${digit(hi)}, ${digit(lo)});`;
}

const scan = `import {
  codeUnitAt as read, appendKept as keep, appendTriplet as escapeByte,
  unpairedSurrogate as malformed,
} from "oseo:private/string";
export function scan(text: string, reserved: boolean): void {
  const length = text.length;
  let i = 0;
  let unit = 0;
  let next = 0;
  let point = 0;
  while (i < length) {
    unit = read(text, i);
    i = i + 1;
    point = unit;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (i >= length) return malformed();
      next = read(text, i);
      if (next < 0xdc00 || next > 0xdfff) return malformed();
      point = ((unit - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
      i = i + 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return malformed();
    if (unit <= 0x7f && (unit === 65 || (!reserved && unit === 47))) {
      keep(unit);
    } else if (point < 0x80) {
      ${triplet("point")}
    } else if (point < 0x800) {
      ${triplet("0xc0 | (point >>> 6)")}
      ${triplet("0x80 | (point & 63)")}
    } else if (point < 0x10000) {
      ${triplet("0xe0 | (point >>> 12)")}
      ${triplet("0x80 | ((point >>> 6) & 63)")}
      ${triplet("0x80 | (point & 63)")}
    } else {
      ${triplet("0xf0 | (point >>> 18)")}
      ${triplet("0x80 | ((point >>> 12) & 63)")}
      ${triplet("0x80 | ((point >>> 6) & 63)")}
      ${triplet("0x80 | (point & 63)")}
    }
  }
  return;
}`;

function snapshot(source: string) {
  return { sourceId, source, sourceHash: source };
}

function registryFor(source: string, frontend = babelModuleFrontend) {
  return createPrivateUriScanRegistry(frontend, {
    canonicalId: sourceId,
    sourceDigest: createHash("sha256").update(source).digest("hex"),
  });
}

async function admitted(source: string) {
  const loaded = await registryFor(source).buildGraph(snapshot(source));
  return loaded.graph == null
    ? { diagnostics: loaded.diagnostics, uriScan: undefined, mir: undefined }
    : compilePrivateFfiEntry(loaded.graph, [], new Map());
}

test("trusted scan retains operations and resolves renamed cells", async () => {
  const result = await admitted(scan);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.uriScan);
  assert.ok(Object.isFrozen(result.uriScan.function.body));
  assert.ok(Object.isFrozen(result.uriScan.sites[0]?.call.arguments));
  assert.equal(result.mir, undefined);
  assert.equal(result.uriScan.maximumStringLength, 536_870_888);
  assert.equal(result.uriScan.registration.canonicalId, sourceId);
  assert.equal(
    result.uriScan.registration.inclusionSite,
    "runtime_uri.c#uri_encode",
  );
  assert.deepEqual(
    result.uriScan.sites.map((site) => site.operation),
    [
      "codeUnitAt",
      "unpairedSurrogate",
      "codeUnitAt",
      "unpairedSurrogate",
      "unpairedSurrogate",
      "appendKept",
      ...Array<string>(10).fill("appendTriplet"),
    ],
  );
  const altered = await admitted(
    scan
      .replace("unit === 65", "unit === (60 + 6)")
      .replace("text: string", "입력: number")
      .replace("text.length", "(text.length as number)")
      .replaceAll("text", "입력"),
  );
  assert.deepEqual(altered.diagnostics, []);
  assert.ok(altered.uriScan);
  const alteredBody = JSON.stringify(altered.uriScan.function.body);
  assert.match(alteredBody, /"value":60[,}]/u);
  assert.match(alteredBody, /"value":6[,}]/u);
});

const ordinary = {
  canonicalId: privateStringModuleId,
  trustedImporters: [sourceId],
} as const;

test("scan admission requires the original trusted graph", async () => {
  const source = snapshot(scan);
  const loaded = await registryFor(scan).buildGraph(source);
  assert.ok(loaded.graph);
  const node = loaded.graph.modules[0];
  assert.ok(node != null && node.moduleKind !== "builtin");
  assert.ok(Object.isFrozen(node.syntax));
  source.source = "";
  const proof = compilePrivateFfiEntry(loaded.graph, [], new Map()).uriScan;
  const read = proof?.sites[0]?.call.byteRange;
  assert.ok(read);
  const staleSites = new Map([[`${read.start}:${read.end}`, "keep"]]);
  const stale = compilePrivateFfiEntry(loaded.graph, [], staleSites);
  assert.equal(stale.uriScan, undefined);
  assert.match(stale.diagnostics[0]?.message ?? "", /conflicting/iu);
  const copiedGraph = structuredClone(loaded.graph);
  const copy = compilePrivateFfiEntry(copiedGraph, [], new Map());
  assert.ok(copy.diagnostics.length);
  assert.equal(copy.uriScan, undefined);
  assert.equal(copy.mir, undefined);
  for (const graph of [loaded.graph, copiedGraph]) {
    const generic = compileModuleGraph(graph);
    assert.equal(generic.diagnostics[0]?.sourceId, sourceId);
    assert.match(
      generic.diagnostics[0]?.message ?? "",
      /trusted runtime compiler/u,
    );
    assert.equal(generic.mir, undefined);
  }
  const conflict = compilePrivateFfiEntry(loaded.graph, [], new Map(), {
    privateIntrinsicModule: ordinary,
  });
  assert.match(conflict.diagnostics[0]?.message ?? "", /conflicting/iu);
});

test("rejects private string in a generic module table", async () => {
  const source = [
    'import { codeUnitAt } from "oseo:private/string";',
    "export function read(text) { return codeUnitAt(text, 0); }",
  ].join("\n");
  const sources = new Map([
    [
      sourceId,
      {
        diagnostics: [],
        source: snapshot(source),
      },
    ],
  ]);
  const loaded = await buildModuleGraph(
    babelModuleFrontend,
    createFfiModuleLoader(sources, [], ordinary),
    fileModuleResolver,
    sourceId,
  );
  assert.deepEqual(loaded.diagnostics, []);
  assert.ok(loaded.graph);
  const generic = compileModuleGraph(loaded.graph);
  assert.equal(generic.mir, undefined);
  assert.equal(generic.diagnostics[0]?.sourceId, sourceId);
  assert.match(
    generic.diagnostics[0]?.message ?? "",
    /trusted runtime compiler/u,
  );
});

test("registration refuses wrong paths and stale parses", async () => {
  const registry = registryFor(scan);
  const altered = scan.replace("unit === 65", "unit === 66");
  const cached = babelModuleFrontend.parseModule(snapshot(scan));
  const staleFrontend = { parseModule: () => cached };
  const [wrongId, wrongBytes, wrongParse] = await Promise.all([
    registry.buildGraph({ sourceId: "file:///other.ts", source: scan }),
    registry.buildGraph(snapshot(altered)),
    registryFor(altered, staleFrontend).buildGraph(snapshot(altered)),
  ]);
  assert.equal(wrongId.graph, undefined);
  assert.equal(wrongId.diagnostics[0]?.sourceId, "file:///other.ts");
  assert.match(wrongId.diagnostics[0]?.message ?? "", /outside.*registration/u);
  assert.equal(wrongBytes.graph, undefined);
  assert.equal(
    wrongBytes.diagnostics[0]?.message,
    "Stale private URI scan source.",
  );
  assert.equal(wrongParse.graph, undefined);
  assert.equal(
    wrongParse.diagnostics[0]?.message,
    "Stale private URI scan parse.",
  );
});

test("a registered scan missing imports cannot use generic MIR", async () => {
  const source = "export function scan(text, reserved) { return; }";
  const result = await registryFor(source).buildGraph(snapshot(source));
  assert.ok(result.graph);
  const scanResult = compilePrivateFfiEntry(result.graph, [], new Map());
  assert.equal(scanResult.uriScan, undefined);
  assert.match(scanResult.diagnostics[0]?.message ?? "", /incomplete/u);
  const generic = compileModuleGraph(result.graph);
  assert.equal(generic.mir, undefined);
  assert.match(
    generic.diagnostics[0]?.message ?? "",
    /trusted runtime compiler/u,
  );
});

test("admission owns syntax before the frontend returns it", async () => {
  const frontend: ModuleSourceFrontend = {
    parseModule(input, observeSource) {
      const parsed = babelModuleFrontend.parseModule(input, observeSource);
      const fn = parsed.module?.body[0];
      assert.ok(fn?.kind === "function");
      const index = fn.body[1];
      assert.ok(index?.kind === "let");
      assert.ok(index.initializer?.kind === "number");
      Object.assign(index.initializer, { value: 1 });
      return parsed;
    },
  };
  const loaded = await registryFor(scan, frontend).buildGraph(snapshot(scan));
  assert.ok(loaded.graph);
  const compiled = compilePrivateFfiEntry(loaded.graph, [], new Map());
  assert.deepEqual(compiled.diagnostics, []);
  const ownedIndex = compiled.uriScan?.function.body[1];
  assert.ok(ownedIndex?.kind === "let");
  assert.ok(ownedIndex.initializer.kind === "number");
  assert.equal(ownedIndex.initializer.value, 0);
});

test("a mutated cached parse cannot certify a nonzero index", async () => {
  const source = scan.replace("let i = 0", "let i = 1");
  const cached = babelModuleFrontend.parseModule(snapshot(source));
  const fn = cached.module?.body[0];
  assert.ok(fn?.kind === "function");
  const index = fn.body[1];
  assert.ok(index?.kind === "let");
  assert.ok(index.initializer?.kind === "number");
  Object.assign(index.initializer, { value: 0 });
  const frontend = { parseModule: () => cached };
  const loaded = await registryFor(source, frontend).buildGraph(
    snapshot(source),
  );
  assert.equal(loaded.graph, undefined);
  assert.equal(loaded.diagnostics[0]?.message, "Stale private URI scan parse.");
  const fresh = await admitted(source);
  assert.match(
    fresh.diagnostics[0]?.message ?? "",
    /index must start at zero/u,
  );
});

for (const [label, registration] of [
  ["user", undefined],
  ["ordinary private", ordinary],
] as const) {
  test(`${label} modules cannot compile scan-only imports`, async () => {
    const sources = new Map([
      [sourceId, { diagnostics: [], source: snapshot(scan) }],
    ]);
    const user = await buildModuleGraph(
      babelModuleFrontend,
      createFfiModuleLoader(sources, [], registration),
      fileModuleResolver,
      sourceId,
    );
    if (user.graph == null) {
      assert.ok(user.diagnostics.length);
    } else {
      const compiled =
        registration == null
          ? compilePrivateFfiEntry(user.graph, [], new Map())
          : compilePrivateFfiEntry(user.graph, [], new Map(), {
              privateIntrinsicModule: registration,
            });
      assert.ok(compiled.diagnostics.length);
      assert.equal(compiled.uriScan, undefined);
      assert.equal(compiled.mir, undefined);
    }
  });
}

const mutations = [
  ["module directive", "import {", '"unexpected"; import {'],
  ["function directive", "const length", '"unexpected"; const length'],
  [
    "directive introduced by erasure",
    "const length",
    '"unexpected" as string; const length',
  ],
  ["erased statement", "const length", "type Hidden = number; const length"],
  ["empty export", "  return;\n}", "  return;\n}\nexport {};"],
  ["extra module effect", "\nexport function", "\nconsume(); export function"],
  ["missing import", "codeUnitAt as read,", ""],
  ["extra import", "codeUnitAt as read,", "codeUnitAt as read, finishString,"],
  ["foreign import", "oseo:private/string", "./other.js"],
  [
    "type-only import",
    "import {",
    'import type { Hidden } from "./other.js"; import {',
  ],
  [
    "type-only specifier",
    "codeUnitAt as read,",
    "codeUnitAt as read, type Hidden,",
  ],
  [
    "empty import attributes",
    'oseo:private/string";',
    'oseo:private/string" with {};',
  ],
  [
    "comment before empty attributes",
    'oseo:private/string";',
    'oseo:private/string" with // comment\u2028{};',
  ],
  ["non-simple formal", "reserved: boolean", "reserved = false"],
  ["generator entry", "export function", "export function*"],
  ["async entry", "export function", "export async function"],
  ["rebound read", "  let unit = 0;", "  let unit = 0; let read = 0;"],
  ["indirect read", "unit = read(text, i)", "unit = (0, read)(text, i)"],
  ["member call", "unit = read(text, i)", "unit = text.charCodeAt(i)"],
  ["unrooted read", "unit = read(text, i)", 'unit = read("", i)'],
  ["computed read", "unit = read(text, i)", "unit = text[i]"],
  ["wrong length", "text.length", "reserved.length"],
  ["indexed length", "text.length", 'text["length"]'],
  ["template length key", "text.length", "text[`length`]"],
  ["mutable length", "const length", "let length"],
  ["skip first unit", "let i = 0;", "let i = 1;"],
  ["overread final unit", "while (i < length)", "while (i <= length)"],
  ["wrong first index", "unit = read(text, i)", "unit = read(text, i + 1)"],
  ["zero progress", "i = i + 1;", "i = i + 0;"],
  ["continue before pair", "point = unit;", "continue; point = unit;"],
  ["early normal exit", "point = unit;", "return; point = unit;"],
  ["lexical loop cell", "point = unit;", "let cell = 0; point = unit;"],
  ["unguarded successor", "i >= length", "i > length"],
  ["wrong low range", "next > 0xdfff", "next > 0xe000"],
  ["wrong terminal", "return malformed();", "return keep(unit);"],
  ["invalid pair advance", "      i = i + 1;", "      i = i + 2;"],
  ["numeric domain mismatch", "unit - 0xd800", "unit - 0xd801"],
  ["invalid shift", "<< 10", "<< 42"],
  ["over-wide shift", "(point) >>> 4", "(point) << 30"],
  [
    "hint hides coercion",
    "unit === 65",
    'unit === ("65" as unknown as number)',
  ],
  [
    "hint hides out-of-range",
    "unit === 65",
    "unit === (2_147_483_648 as number)",
  ],
  ["non-Boolean condition", "unit === 65", "65"],
  ["captures state", "unit === 65", "(() => unit)() === 65"],
  ["previous successor", "unit === 65", "next === 65"],
  ["missing kept guard", "unit <= 0x7f && ", ""],
  ["multiple kept appends", "keep(unit);", "keep(unit); keep(unit);"],
  ["kept append in the escape branch", triplet("point"), "keep(unit);"],
  ["unreachable effect", "  return;\n}", "  return; consume();\n}"],
  ["unreachable branch", "point < 0x80", "point < 0x80 && (true || consume())"],
  [
    "debugger branch",
    triplet("point"),
    `if (reserved) debugger; ${triplet("point")}`,
  ],
  ["non-hexadecimal ASCII", triplet("point"), "escapeByte(37, 0, 127);"],
  ["gap between hex ranges", triplet("point"), "escapeByte(37, 58, 64);"],
  [
    "unrelated hex guard",
    triplet("point"),
    "escapeByte(37, 9 + (10 < 10 ? 48 : 55), 48);",
  ],
  ["normal returned value", "  return;\n}", "  return unit;\n}"],
  [
    "too many octets",
    triplet("0xf0 | (point >>> 18)"),
    `${triplet("0xf0 | (point >>> 18)")} ${triplet("point")}`,
  ],
] as const;

for (const [name, before, after] of mutations) {
  test(`private URI scan refuses ${name}`, async () => {
    assert.ok(scan.includes(before));
    const result = await admitted(scan.replace(before, after));
    assert.ok(result.diagnostics.length);
    const diagnostic = result.diagnostics[0]!;
    assert.equal(diagnostic.sourceId, sourceId);
    assert.ok(diagnostic.range.start.line > 0);
    assert.equal(result.uriScan, undefined);
  });
}
