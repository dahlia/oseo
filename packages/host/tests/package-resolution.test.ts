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
  const absolute = await resolution.resolver.resolve(importer, specifier(file));
  assert.equal(absolute.canonicalId, file);
  const unsupported = ["", "/x", "data:text/plain,x", "https://example.org/a"];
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
    ["pkg", "resolution", "missing-package", "Package not found: pkg."],
    [
      "#alias",
      "resolution",
      "undefined-import",
      "The package import is not defined.",
    ],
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

test("enables extra executable conditions except types", () => {
  const index = fixture(new Map());
  assert.throws(
    () => createFileModuleResolution(index, { extraConditions: ["types"] }),
    /'types' condition/u,
  );
  assert.deepEqual(
    createFileModuleResolution(index, {
      extraConditions: ["bun", "oseo", "default", "bun"],
    }).resolver.activeConditions,
    ["bun", "import", "oseo"],
  );
});

const app = "file:///app/";
const main = app + "src/main.mjs";
const pkg = app + "node_modules/pkg/";

/** Model an install, including each directory the resolver can probe. */
function installed(
  sources: Readonly<Record<string, string>>,
  aliases: Readonly<Record<string, string>> = {},
  extraConditions: readonly string[] = [],
) {
  const files = new Map<string, FileRead>();
  const probes = new Map<string, FileProbe>();
  for (const [url, source] of Object.entries(sources)) {
    files.set(url, bytes(url, source));
    let ancestor = new URL(".", url);
    while (ancestor.pathname !== "/") {
      const canonicalUrl = ancestor.href.slice(0, -1);
      probes.set(canonicalUrl, { kind: "directory", canonicalUrl });
      ancestor = new URL("..", ancestor);
    }
  }
  for (const [url, canonicalUrl] of Object.entries(aliases))
    probes.set(url, {
      kind: files.has(canonicalUrl) ? "file" : "directory",
      canonicalUrl,
    });
  const filesPolicy = createFileModuleResolution(fixture(files, probes), {
    extraConditions,
  });
  return (value: string, from = main) =>
    filesPolicy.resolver.resolve(from, specifier(value));
}

test("a package name keeps its trailing space", async () => {
  const plain = {
    [pkg + "index.js"]: "",
    [pkg + "package.json"]: '{"type":"module"}',
  };
  const missing = await installed(plain)("pkg ");
  assert.equal(
    missing.diagnostics[0]?.packageProvenance?.classification.reason,
    "missing-package",
  );
  const spaced = app + "node_modules/pkg%20/";
  const resolve = installed({
    ...plain,
    [spaced + "package.json"]: '{"type":"module"}',
    [spaced + "index.js"]: "",
  });
  assert.equal((await resolve("pkg")).canonicalId, pkg + "index.js");
  assert.equal((await resolve("pkg ")).canonicalId, spaced + "index.js");
  const malformed = await resolve("pkg\ud800");
  assert.equal(
    malformed.diagnostics[0]?.packageProvenance?.classification.reason,
    "invalid-specifier",
  );
});

test("a missing double-slash target keeps the first choice", async () => {
  const resolve = installed({
    [pkg + "package.json"]: JSON.stringify({
      exports: {
        ".": ["./a//missing.mjs", "./ok.mjs"],
        "./*": ["./*", "./ok.mjs"],
      },
    }),
    [pkg + "ok.mjs"]: "",
  });
  for (const name of ["pkg", "pkg/a//missing.mjs"]) {
    // eslint-disable-next-line no-await-in-loop -- Exercise both keys.
    const result = await resolve(name);
    assert.equal(result.canonicalId, undefined);
    assert.equal(
      result.diagnostics[0]?.packageProvenance?.classification.reason,
      "missing-file",
    );
    assert.equal(result.observation?.selectedUrl, pkg + "a//missing.mjs");
    assert.deepEqual(result.observation?.selection?.[0]?.path, [0]);
  }
});

test("scoped exports follow manifest order", async () => {
  const root = app + "node_modules/@org/tool/";
  const resolve = installed(
    {
      [root + "package.json"]: JSON.stringify({
        name: "alias",
        version: "2",
        exports: {
          "./*": { node: "./node", bun: "./*.ts", import: "./*.mjs" },
        },
      }),
      [root + "part.ts"]: "",
    },
    {},
    ["bun"],
  );
  const result = await resolve("@org/tool/part");
  assert.equal(result.canonicalId, root + "part.ts");
  assert.deepEqual(result.observation?.package, {
    name: "alias",
    version: "2",
    requestedName: "@org/tool",
    rootUrl: root,
    manifestUrl: root + "package.json",
  });
  assert.deepEqual(result.observation?.selection, [
    {
      manifestUrl: root + "package.json",
      map: "exports",
      key: "./*",
      path: ["bun"],
    },
  ]);
});

test("a nearest package failure never tries the higher copy", async () => {
  const nearer = app + "src/node_modules/pkg/";
  for (const [manifest, reason] of [
    ['{"exports":{".":null}}', "blocked-target"],
    ['{"exports":["./absent","./ok.mjs"]}', "missing-file"],
    ['{"exports":{"./x":"./ok.mjs"}}', "not-exported"],
    ["{", "invalid-manifest"],
    ["{}", "missing-file"],
  ] as const) {
    const resolve = installed({
      [nearer + "package.json"]: manifest,
      [nearer + "ok.mjs"]: "",
      [pkg + "package.json"]: '{"exports":"./ok.mjs"}',
      [pkg + "ok.mjs"]: "",
    });
    // eslint-disable-next-line no-await-in-loop -- Fresh index per manifest.
    const result = await resolve("pkg");
    assert.equal(result.canonicalId, undefined);
    assert.equal(result.observation?.package?.rootUrl, nearer);
    assert.equal(
      result.diagnostics[0]?.packageProvenance?.classification.reason,
      reason,
    );
    if (manifest.includes("absent"))
      assert.deepEqual(result.observation?.selection?.[0]?.path, [0]);
  }
});

test("external imports start at the manifest", async () => {
  const resolve = installed({
    [app + "package.json"]: '{"imports":{"#*":{"import":["pkg/*"]}}}',
    [app + "src/node_modules/pkg/package.json"]: "{",
    [pkg + "package.json"]: '{"exports":{"./x":{"default":"./ok.mjs"}}}',
    [pkg + "ok.mjs"]: "",
  });
  const result = await resolve("#x");
  assert.equal(result.canonicalId, pkg + "ok.mjs");
  assert.deepEqual(result.observation?.selection, [
    {
      map: "imports",
      key: "#*",
      manifestUrl: app + "package.json",
      path: ["import", 0],
    },
    {
      map: "exports",
      key: "./x",
      manifestUrl: pkg + "package.json",
      path: ["default"],
    },
  ]);
});

test("only an invalid external target resumes an imports array", async () => {
  for (const [name, manifest, reason] of [
    ["pkg", '{"exports":"../invalid"}', undefined],
    ["pkg", '{"exports":{".":false}}', undefined],
    ["pkg", '{"exports":false}', "not-exported"],
    ["pkg", '{"exports":"./lib%2Fa.js"}', "invalid-specifier"],
    ["absent", "{}", "missing-package"],
    ["pkg/x", '{"exports":"./ok.mjs"}', "not-exported"],
    ["pkg", '{"exports":"./missing.mjs"}', "missing-file"],
    ["pkg", '{"exports":{".":null}}', "blocked-target"],
  ] as const) {
    const resolve = installed({
      [app + "package.json"]: JSON.stringify({
        imports: { "#a": [name, "./ok.mjs"] },
      }),
      [app + "ok.mjs"]: "",
      [pkg + "package.json"]: manifest,
    });
    // eslint-disable-next-line no-await-in-loop -- Compare lookup outcomes.
    const result = await resolve("#a");
    assert.equal(
      result.diagnostics[0]?.packageProvenance?.classification.reason,
      reason,
    );
    assert.equal(
      result.canonicalId,
      reason == null ? app + "ok.mjs" : undefined,
    );
    assert.deepEqual(result.observation?.selection?.[0]?.path, [
      reason == null ? 1 : 0,
    ]);
  }
});

test("self-reference requires a non-null exports field", async () => {
  for (const exports of [null, undefined, "./self.mjs", { ".": null }]) {
    const resolve = installed({
      [pkg + "package.json"]: JSON.stringify({ name: "pkg", exports }),
      [pkg + "self.mjs"]: "",
      [pkg + "node_modules/pkg/package.json"]: '{"main":"other.mjs"}',
      [pkg + "node_modules/pkg/other.mjs"]: "",
    });
    // eslint-disable-next-line no-await-in-loop -- Compare each scope.
    const result = await resolve("pkg", pkg + "src/a.mjs");
    assert.equal(
      result.canonicalId,
      exports == null
        ? pkg + "node_modules/pkg/other.mjs"
        : exports === "./self.mjs"
          ? pkg + "self.mjs"
          : undefined,
    );
  }
});

test("scope and package search stop at different boundaries", async () => {
  const resolve = installed({
    [app + "package.json"]: '{"imports":{"#x":"./ok.mjs"}}',
    [app + "ok.mjs"]: "",
    [pkg + "a.mjs"]: "",
    [app + "node_modules/node_modules/x/index.js"]: "",
    [app + "node_modules/x/package.json"]: '{"main":"ok.mjs"}',
    [app + "node_modules/x/ok.mjs"]: "",
  });
  const alias = await resolve("#x", pkg + "a.mjs");
  assert.equal(alias.canonicalId, undefined);
  assert.equal(
    (await resolve("x", pkg + "a.mjs")).canonicalId,
    app + "node_modules/x/ok.mjs",
  );
});

test("legacy main probes files before indexes", async () => {
  const resolve = installed({
    [pkg + "package.json"]: '{"type":"module","exports":null,"main":"lib"}',
    [pkg + "lib.json"]: "{}",
    [pkg + "lib/index.js"]: "",
    [pkg + "index.js"]: "",
    [pkg + "x.ts"]: "",
  });
  assert.equal((await resolve("pkg")).canonicalId, pkg + "lib.json");
  assert.equal(
    (await resolve("pkg/lib/index.js")).canonicalId,
    pkg + "lib/index.js",
  );
  assert.equal((await resolve("pkg/x.js")).canonicalId, undefined);
  assert.equal((await resolve("pkg/x")).canonicalId, undefined);
  const root = installed({
    [pkg + "package.json"]: '{"module":"ignored.mjs","main":"missing"}',
    [pkg + "index.json"]: "{}",
    [pkg + "ignored.mjs"]: "",
  });
  assert.equal((await root("pkg")).canonicalId, pkg + "index.json");
});

test("a selected file cannot leave its package through a link", async () => {
  for (const destination of [
    pkg + "node_modules/x/file.mjs",
    pkg.slice(0, -1) + "2/file.mjs",
  ]) {
    const resolve = installed(
      {
        [pkg + "package.json"]: '{"exports":["./link","./safe.mjs"]}',
        [pkg + "safe.mjs"]: "",
        [destination]: "",
      },
      { [pkg + "link"]: destination },
    );
    // eslint-disable-next-line no-await-in-loop -- Each link has a new index.
    const result = await resolve("pkg");
    assert.equal(result.canonicalId, undefined);
    assert.equal(
      result.diagnostics[0]?.packageProvenance?.classification.reason,
      "outside-package",
    );
    assert.deepEqual(result.observation?.selection?.[0]?.path, [0]);
  }
});

test("installed formats use the nearest scope before parsing", async () => {
  const paths = [
    ["a.js", "esm", undefined],
    ["a.mjs", "esm", undefined],
    ["sub/a.js", "commonjs", "commonjs-entry"],
    ["other/a.js", "commonjs", "commonjs-entry"],
    ["a.cjs", "commonjs", "commonjs-entry"],
    ["a.cts", "commonjs", "commonjs-entry"],
    ["a.node", "native-addon", "native-addon"],
    ["a.bin", "unknown", "unknown-extension"],
    ["a.json", "json", undefined],
    ["a.ts", "typescript", undefined],
    ["a.mts", "typescript", undefined],
    ["a.d.mts", "declaration", "declaration"],
    ["a.d.cts", "declaration", "declaration"],
    ["a.d.ts", "declaration", "declaration"],
  ] as const;
  const resolve = installed({
    [pkg + "package.json"]: '{"type":"module"}',
    [pkg + "sub/package.json"]: "{}",
    [pkg + "other/package.json"]: '{"type":"commonjs"}',
    ...Object.fromEntries(paths.map(([path]) => [pkg + path, "export {};"])),
  });
  for (const [path, format, reason] of paths) {
    // eslint-disable-next-line no-await-in-loop -- Observe the same install.
    const result = await resolve("pkg/" + path);
    assert.equal(result.observation?.format, format, path);
    assert.equal(
      result.diagnostics[0]?.packageProvenance?.classification.reason,
      reason,
      path,
    );
  }
  const internal = await resolve("./sub/a.js", pkg + "a.js");
  assert.equal(
    internal.diagnostics[0]?.packageProvenance?.classification.reason,
    "commonjs-dependency",
  );
});

test("late assignment checks siblings and scope", async () => {
  const root = app + "workspace/";
  for (const file of ["other.js", "other.mjs"]) {
    const resolve = installed(
      {
        [app + "package.json"]: '{"type":"module"}',
        [root + file]: "",
        [root + "index.json"]: "{}",
      },
      { [pkg.slice(0, -1)]: root.slice(0, -1) },
    );
    // eslint-disable-next-line no-await-in-loop -- Observe the path first.
    assert.equal((await resolve(root + file)).canonicalId, root + file);
    // eslint-disable-next-line no-await-in-loop -- Then discover its boundary.
    const result = await resolve("pkg");
    assert.equal(
      result.diagnostics[0]?.packageProvenance?.classification.reason,
      "conflicting-package",
    );
  }
});

test("explicit projects use real directory boundaries", async () => {
  const base = "file:///tree/node_modules/";
  const root = base + "a/";
  const mainFile = root + "file.js";
  const other = base + "ab/file.js";
  const nested = root + "node_modules/b/file.js";
  const alias = "file:///tree/link";
  const probes = new Map<string, FileProbe>([
    [alias, { kind: "directory", canonicalUrl: root.slice(0, -1) }],
    [root + "out.js", { kind: "file", canonicalUrl: other }],
    [base + "ab/in.js", { kind: "file", canonicalUrl: mainFile }],
    [
      root + "node_modules/self",
      { kind: "directory", canonicalUrl: root.slice(0, -1) },
    ],
  ]);
  const index = fixture(
    new Map([mainFile, other, nested].map((path) => [path, bytes(path, "")])),
    probes,
  );
  const implicit = createFileModuleResolution(index);
  const files = createFileModuleResolution(index, { projectRootUrl: alias });
  assert.equal((await implicit.resolveEntry(mainFile)).canonicalId, undefined);
  assert.equal((await implicit.loader.load(mainFile)).source, undefined);
  const entry = await files.resolveEntry(mainFile);
  assert.equal(entry.canonicalId, mainFile);
  assert.equal(entry.observation?.package?.rootUrl, root);
  assert.equal(entry.observation?.format, undefined);
  assert.equal(
    (await files.resolveEntry(base + "ab/in.js")).canonicalId,
    mainFile,
  );
  for (const id of [root + "out.js", other, nested]) {
    // eslint-disable-next-line no-await-in-loop -- Reuse the same project.
    const result = await files.resolveEntry(id);
    assert.equal(result.canonicalId, undefined);
    assert.equal(result.observation?.format, "commonjs");
  }
  const bare = await files.resolver.resolve(
    mainFile,
    specifier("self/file.js"),
  );
  assert.equal(bare.canonicalId, undefined);
  assert.equal(bare.observation?.format, "commonjs");
  for (const projectRootUrl of [
    "a",
    "file:a",
    "file://host/a",
    "https://example.org",
    mainFile,
    base + "missing",
  ]) {
    const invalid = createFileModuleResolution(index, { projectRootUrl });
    // eslint-disable-next-line no-await-in-loop -- Validate each input.
    const rejected = await invalid.resolveEntry(mainFile);
    assert.equal(
      rejected.diagnostics[0]?.packageProvenance?.classification.reason,
      "invalid-project-root",
    );
  }
});

test("nested links reject conflicting owners in both orders", async () => {
  const outer = app + "workspace/";
  const child = outer + "child/";
  for (const [first, second] of [
    ["outer", "child"],
    ["child", "outer"],
  ] as const) {
    const resolve = installed(
      {
        [outer + "package.json"]: '{"exports":"./child/one.mjs"}',
        [child + "package.json"]: '{"exports":"./two.mjs"}',
        [child + "one.mjs"]: "",
        [child + "two.mjs"]: "",
      },
      {
        [app + "node_modules/outer"]: outer.slice(0, -1),
        [app + "node_modules/child"]: child.slice(0, -1),
      },
    );
    // eslint-disable-next-line no-await-in-loop -- Establish one owner.
    const known = await resolve(first);
    assert.ok(known.canonicalId);
    // eslint-disable-next-line no-await-in-loop -- Conflict follows discovery.
    const conflict = await resolve(second);
    assert.equal(conflict.canonicalId, undefined);
    assert.equal(
      conflict.diagnostics[0]?.packageProvenance?.classification.reason,
      "conflicting-package",
    );
  }
});
