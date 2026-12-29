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

import type { SyntaxModuleSpecifier } from "@oseo/compiler";

import {
  createFileModuleResolution,
  createFileModuleLoader,
  createNodeHost,
  hashModuleSource,
  type PackageIndex,
} from "../src/index.ts";

function specifier(value: string): SyntaxModuleSpecifier {
  return {
    value,
    byteRange: { start: 6, end: 15 },
    range: {
      start: { line: 1, column: 7 },
      end: { line: 1, column: 16 },
    },
  };
}

type FileRead = Awaited<ReturnType<PackageIndex["read"]>>;
type FileProbe = Awaited<ReturnType<PackageIndex["probe"]>>;

function bytes(url: string, source: string): FileRead {
  return {
    kind: "file",
    canonicalUrl: url,
    bytes: new TextEncoder().encode(source),
  };
}

function fixture(
  files: ReadonlyMap<string, FileRead>,
  probes: ReadonlyMap<string, FileProbe> = new Map(),
): PackageIndex {
  return {
    probe(url) {
      const file = files.get(url);
      return Promise.resolve(probes.get(url) ?? file ?? { kind: "missing" });
    },
    read(url) {
      return Promise.resolve(files.get(url) ?? { kind: "missing" });
    },
  };
}

function digest(source: string): string {
  return "sha256:" + createHash("sha256").update(source).digest("hex");
}

test("keeps the selected URL and real path", async () => {
  const importer = "file:///tree/src/importer.js";
  const target = "file:///tree/dependency.mjs";
  const manifest = "file:///tree/package.json";
  const manifestText = '{"name":"example","version":"1.0.0","type":"module"}';
  const sourceText = "\uFEFFexport const n = 1;";
  const resolution = createFileModuleResolution(
    fixture(
      new Map([
        [target, bytes(target, sourceText)],
        [manifest, bytes(manifest, manifestText)],
      ]),
      new Map([
        [
          "file:///tree/src/%64ep.mjs?old#keep",
          { kind: "file", canonicalUrl: target },
        ],
      ]),
    ),
  );
  const result = await resolution.resolver.resolve(
    importer,
    specifier("./%64ep.mjs?old#keep"),
  );
  assert.deepEqual(result, {
    canonicalId: target,
    diagnostics: [],
    observation: {
      selectedUrl: "file:///tree/src/%64ep.mjs?old#keep",
      format: "esm",
      scopeManifestUrl: manifest,
      manifests: [
        {
          canonicalUrl: manifest,
          digest: digest(manifestText),
          name: "example",
          observedUrl: manifest,
          outcome: "read",
          version: "1.0.0",
        },
      ],
    },
  });
  const loaded = await resolution.loader.load(target);
  assert.deepEqual(loaded.source, {
    kind: "javascript",
    source: sourceText,
    sourceHash: hashModuleSource(sourceText),
    sourceId: target,
  });
  assert.deepEqual(loaded.observation, {
    format: "esm",
    sourceDigest: digest(sourceText),
  });
  assert.deepEqual(resolution.resolver.activeConditions, ["import", "oseo"]);
});

test("distinguishes missing, unreadable and invalid manifests", async () => {
  const entry = "file:///tree/node_modules/pkg/sub/entry.ts";
  const local = "file:///tree/node_modules/pkg/sub/package.json";
  const root = "file:///tree/node_modules/pkg/package.json";
  const project = "file:///tree/package.json";
  const resolution = createFileModuleResolution(
    fixture(
      new Map([
        [entry, bytes(entry, "")],
        [local, { kind: "io-error", message: "Permission denied." }],
        [root, bytes(root, '{"bad"')],
        [project, bytes(project, '{"name":"project"}')],
      ]),
    ),
  );
  const unreadable = await resolution.resolveEntry(entry);
  assert.equal(unreadable.canonicalId, undefined);
  assert.deepEqual(unreadable.diagnostics[0]?.packageProvenance, {
    classification: { category: "resolution", reason: "unreadable-manifest" },
  });
  assert.deepEqual(unreadable.observation?.manifests, [
    { observedUrl: local, outcome: "unreadable" },
  ]);
  assert.match(
    unreadable.diagnostics[0]?.notes?.[0] ?? "",
    /Permission denied/u,
  );

  const invalid = await createFileModuleResolution(
    fixture(
      new Map([
        [entry, bytes(entry, "")],
        [root, bytes(root, '{"bad"')],
      ]),
    ),
  ).resolveEntry(entry);
  assert.equal(invalid.canonicalId, undefined);
  assert.deepEqual(invalid.diagnostics[0]?.packageProvenance, {
    classification: { category: "convention", reason: "invalid-manifest" },
  });
  assert.deepEqual(invalid.observation?.manifests, [
    { observedUrl: local, outcome: "missing" },
    {
      observedUrl: root,
      outcome: "invalid",
      canonicalUrl: root,
      digest: digest('{"bad"'),
    },
  ]);

  const unscoped = await createFileModuleResolution(
    fixture(
      new Map([
        [entry, bytes(entry, "")],
        [project, bytes(project, '{"name":"project"}')],
      ]),
    ),
  ).resolveEntry(entry);
  assert.equal(unscoped.canonicalId, entry);
  assert.deepEqual(unscoped.observation?.manifests, [
    { observedUrl: local, outcome: "missing" },
    { observedUrl: root, outcome: "missing" },
  ]);
});

test("keeps a known real path for an unreadable manifest", async () => {
  const entry = "file:///tree/entry.mjs";
  const manifest = "file:///tree/package.json";
  const realManifest = "file:///store/package.json";
  const index = fixture(
    new Map([
      [entry, bytes(entry, "")],
      [manifest, { kind: "io-error", message: "Permission denied." }],
    ]),
    new Map([[manifest, { kind: "file", canonicalUrl: realManifest }]]),
  );
  const result = await createFileModuleResolution(index).resolveEntry(entry);
  assert.equal(result.canonicalId, undefined);
  assert.deepEqual(result.observation?.manifests, [
    {
      observedUrl: manifest,
      outcome: "unreadable",
      canonicalUrl: realManifest,
    },
  ]);
});

test("keeps exact files and synthetic module identities", async () => {
  const importer = "file:///tree/main.ts";
  const file = "file:///tree/data.json";
  const source = "\uFEFF\uFEFF{}";
  const resolution = createFileModuleResolution(
    fixture(new Map([[file, bytes(file, source)]])),
    { runtimeAbiVersion: "fixture" },
  );
  const json = await resolution.resolver.resolve(
    importer,
    specifier("./data.json"),
  );
  assert.equal(json.canonicalId, file);
  assert.equal(json.observation?.format, "json");
  const loaded = await resolution.loader.load(file);
  assert.equal(loaded.source?.source, "{}");
  assert.equal(loaded.source?.sourceHash, hashModuleSource(source));
  assert.equal(loaded.observation?.sourceDigest, digest(source));

  const legacy = createFileModuleLoader(createNodeHost(), "fixture");
  for (const id of ["node:process", "node:fs", "oseo:private/string"]) {
    // eslint-disable-next-line no-await-in-loop -- Compare each synthetic ID.
    const result = await resolution.loader.load(id);
    // eslint-disable-next-line no-await-in-loop -- Compare each synthetic ID.
    assert.deepEqual(result, await legacy.load(id));
    // eslint-disable-next-line no-await-in-loop -- Compare each synthetic ID.
    const resolved = await resolution.resolver.resolve(importer, specifier(id));
    assert.deepEqual(resolved, { canonicalId: id, diagnostics: [] });
  }
  const invalidUrl = [
    "resolution",
    "invalid-file-url",
    "The module source could not be read.",
  ] as const;
  const unsupported = ["file:///tree/data.json", "pkg", "#alias"];
  const failures = [
    [
      "./data",
      "resolution",
      "missing-file",
      "The module source could not be read.",
    ],
    ["./data%2fjson", ...invalidUrl],
    ["./data%5Cjson", ...invalidUrl],
    ["./%zz", ...invalidUrl],
    ...unsupported.map(
      (value) =>
        [
          value,
          "resolution",
          "unsupported-specifier",
          `Unsupported module specifier '${value}'.`,
        ] as const,
    ),
    [
      "node:path",
      "runtime-api",
      "unsupported-builtin",
      "Only node:process and node:fs builtin modules are supported.",
    ],
  ] as const;
  for (const [value, category, reason, message] of failures) {
    const request = specifier(value);
    // eslint-disable-next-line no-await-in-loop -- Check each request location.
    const result = await resolution.resolver.resolve(importer, request);
    assert.equal(result.canonicalId, undefined);
    assert.equal(result.diagnostics[0]?.sourceId, importer);
    assert.deepEqual(result.diagnostics[0]?.byteRange, request.byteRange);
    assert.deepEqual(result.diagnostics[0]?.packageProvenance, {
      classification: { category, reason },
    });
    assert.equal(result.diagnostics[0]?.message, message);
  }
  // A note, not the first line, says that the URL itself is the problem.
  const inadmissible = await resolution.resolver.resolve(
    importer,
    specifier("./data%2fjson"),
  );
  assert.equal(inadmissible.diagnostics[0]?.notes?.length, 1);

  // The URL loader words these failures the same way.
  for (const id of ["not a URL", "https://a.test/m.js", "file://b.test/m.js"]) {
    // eslint-disable-next-line no-await-in-loop -- Compare each invalid ID.
    const [indexed, plain] = await Promise.all([
      resolution.loader.load(id),
      legacy.load(id),
    ]);
    assert.equal(plain.diagnostics.length, 1);
    assert.equal(
      indexed.diagnostics[0]?.message,
      plain.diagnostics[0]?.message,
    );
  }
});

test("gives both module loaders the same default runtime ABI", async () => {
  const { loader } = createFileModuleResolution(fixture(new Map()));
  const loaded = await loader.load("node:process");
  assert.ok(loaded.builtin?.sourceHash);
  assert.deepEqual(
    loaded,
    await createFileModuleLoader(createNodeHost()).load("node:process"),
  );
});

test("reserves extra executable conditions for installed package maps", () => {
  const index = fixture(new Map());
  assert.throws(
    () => createFileModuleResolution(index, { extraConditions: ["types"] }),
    /'types' condition/u,
  );
  assert.throws(
    () => createFileModuleResolution(index, { extraConditions: ["bun"] }),
    /require installed package resolution/u,
  );
});
