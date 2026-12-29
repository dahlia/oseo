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

/* eslint-disable no-await-in-loop -- Edits and observations are ordered. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, sep } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { targetForExecutionHost } from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createFileModuleResolution,
  createNodeHost,
  createPackageIndex,
  derivePackageInstancePath,
  hostPackageTreeAccess,
  isCanonicalPackageInstancePath,
  packageFfiFileDigest,
  packageFfiIdentityDifference,
  packageTreeDigest,
  readPackageFfiManifest,
  snapshotPackageFfi,
  snapshotPackageFfiWithAccess,
  storedPackageFfiIdentityProblem,
  type PackageFfiInstance,
  type PackageFfiRefusal,
  type PackageFfiRefusalReason,
  type PackageTreeAccess,
} from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";

const host = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);
const posixHost = sep === "/";
const unprivileged = posixHost && process.getuid?.() !== 0;

const declaration = `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
`;

interface Tree {
  readonly [path: string]: string | Uint8Array;
}

const counterManifest = {
  name: "@example/native-counter",
  version: "1.0.0",
  type: "module",
  oseo: { ffi: ["./native/counter.ffi.d.ts"] },
  exports: { ".": "./index.js" },
};

const counter = {
  "package.json": JSON.stringify(counterManifest),
  "index.js":
    'import { scale } from "./native/counter.ffi.js";\n' +
    "export const twice = (value) => scale(value, 1);\n",
  "native/counter.ffi.d.ts": declaration,
} satisfies Tree;

async function write(root: string, tree: Tree): Promise<void> {
  for (const [path, contents] of Object.entries(tree)) {
    const file = join(root, ...path.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
}

/** A project at *app/* inside a real scratch directory. */
async function workspace(
  use: (scratch: string, app: string) => Promise<void>,
): Promise<void> {
  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-package-ffi-")),
  );
  try {
    const app = join(scratch, "app");
    await mkdir(app);
    await use(scratch, app);
  } finally {
    await chmod(scratch, 0o700);
    await rm(scratch, { recursive: true, force: true });
  }
}

function directoryUrl(path: string): string {
  return pathToFileURL(path).href + "/";
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Observe as a build would, with the manifest digest of the same install. */
async function observe(
  app: string,
  root: string,
  access: PackageTreeAccess = hostPackageTreeAccess,
): Promise<PackageFfiInstance | PackageFfiRefusal> {
  const manifest = await readFile(join(root, "package.json")).catch(
    () => new Uint8Array(),
  );
  return await snapshotPackageFfiWithAccess(
    {
      packageRootUrl: directoryUrl(root),
      projectRootUrl: directoryUrl(app),
      manifestDigest: "sha256:" + sha256(manifest),
    },
    access,
  );
}

async function instance(app: string, root: string) {
  const result = await observe(app, root);
  assert.equal(result.kind, "instance", JSON.stringify(result));
  return result;
}

/** The whole observation is refused, for exactly this rule. */
function refused(
  result: PackageFfiRefusal | { readonly kind: "instance" | "manifest" },
  reason: PackageFfiRefusalReason,
  message?: RegExp,
): PackageFfiRefusal {
  assert.equal(result.kind, "refused", "expected a refusal for " + reason);
  assert.equal(result.reason, reason, result.message);
  if (message != null) assert.match(result.message, message);
  // Nothing quoted in a refusal may reorder or hide the surrounding text.
  // eslint-disable-next-line no-control-regex -- That is what this rejects.
  assert.doesNotMatch(result.message, /[\0-\x1f\x7f-\x9f\u2028-\u202e]/u);
  return result;
}

function specifier(value: string) {
  return {
    byteRange: { start: 0, end: 0 },
    range: { start: { line: 1, column: 1 }, end: { line: 1, column: 1 } },
    value,
  };
}

/** Resolve one request and observe the instance that the graph selected. */
async function resolved(app: string, importer: string, request: string) {
  const resolution = createFileModuleResolution(createPackageIndex());
  const result = await resolution.resolver.resolve(
    pathToFileURL(importer).href,
    specifier(request),
  );
  assert.deepEqual(result.diagnostics, []);
  const selected = result.observation?.package;
  const manifest = result.observation?.manifests?.find(
    (entry) => entry.canonicalUrl === selected?.manifestUrl,
  );
  assert.ok(selected?.rootUrl != null && manifest?.digest != null);
  const observed = await snapshotPackageFfi({
    packageRootUrl: selected.rootUrl,
    projectRootUrl: directoryUrl(app),
    manifestDigest: manifest.digest,
  });
  assert.equal(observed.kind, "instance", JSON.stringify(observed));
  assert.equal(observed.rootUrl, selected.rootUrl);
  assert.equal(observed.identity.name, selected.name);
  assert.equal(observed.identity.version, selected.version);
  return { resolution, moduleId: result.canonicalId!, observed };
}

test("one package installed at two paths has two identities", async () => {
  await workspace(async (_, app) => {
    const first = join(app, "node_modules", "a");
    const second = join(app, "node_modules", "b");
    const copy = "node_modules/@example/native-counter";
    for (const consumer of [first, second]) {
      await write(consumer, { "index.js": "" });
      await write(join(consumer, ...copy.split("/")), counter);
    }
    const one = await resolved(
      app,
      join(first, "index.js"),
      "@example/native-counter",
    );
    const two = await resolved(
      app,
      join(second, "index.js"),
      "@example/native-counter",
    );
    assert.deepEqual(one.observed.identity, {
      instancePath: "node_modules/a/" + copy,
      name: "@example/native-counter",
      version: "1.0.0",
      contentDigest: one.observed.identity.contentDigest,
    });
    assert.equal(two.observed.identity.instancePath, "node_modules/b/" + copy);
    // Equal name, version and bytes never merge two instances.
    assert.equal(
      two.observed.identity.contentDigest,
      one.observed.identity.contentDigest,
    );
    assert.deepEqual(
      packageFfiIdentityDifference(
        one.observed.identity,
        two.observed.identity,
      ),
      ["instancePath"],
    );
    const [left] = one.observed.declarations;
    const [right] = two.observed.declarations;
    assert.equal(left?.digest, right?.digest);
    assert.notEqual(left?.declarationUrl, right?.declarationUrl);
    assert.notEqual(left?.virtualUrl, right?.virtualUrl);
    assert.equal(
      left?.virtualUrl,
      one.observed.rootUrl + "native/counter.ffi.js",
    );

    // The graph's source digest and the snapshot cover the same bytes.
    const loaded = await one.resolution.loader.load(one.moduleId);
    assert.equal(
      packageFfiFileDigest(one.observed, one.moduleId),
      loaded.observation?.sourceDigest,
    );
    // Another instance and another spelling of the URL name no such file.
    assert.equal(packageFfiFileDigest(two.observed, one.moduleId), undefined);
    for (const url of [
      one.moduleId + "?v=1",
      one.moduleId.replace("index.js", "%69ndex.js"),
      "https://example.com/index.js",
    ]) {
      assert.equal(packageFfiFileDigest(one.observed, url), undefined);
    }
  });
});

test("pnpm links and hard-linked copies keep their own paths", async () => {
  await workspace(async (_, app) => {
    const store = join(app, "node_modules", ".pnpm");
    const peers = ["counter@1.0.0_peer@1", "counter@1.0.0_peer@2"].map((name) =>
      join(store, name, "node_modules", "counter"),
    );
    const manifest = JSON.stringify({ ...counterManifest, name: "counter" });
    await write(peers[0]!, { ...counter, "package.json": manifest });
    for (const path of Object.keys(counter)) {
      const target = join(peers[1]!, ...path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await link(join(peers[0]!, ...path.split("/")), target);
    }
    await symlink(peers[0]!, join(app, "node_modules", "counter"), "dir");
    await symlink(peers[0]!, join(app, "node_modules", "alias"), "dir");
    await write(app, { "main.js": "" });

    const direct = await resolved(app, join(app, "main.js"), "counter");
    const alias = await resolved(app, join(app, "main.js"), "alias");
    // Two links to one real root are one instance.
    assert.deepEqual(alias.observed.identity, direct.observed.identity);
    assert.equal(
      direct.observed.identity.instancePath,
      "node_modules/.pnpm/counter@1.0.0_peer@1/node_modules/counter",
    );
    const peer = await instance(app, peers[1]!);
    assert.deepEqual(
      packageFfiIdentityDifference(direct.observed.identity, peer.identity),
      ["instancePath"],
    );
  });
});

function length(value: number) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
}

/** An independent spelling of the version 1 stream. */
function expectedTreeDigest(
  entries: readonly (readonly [string, Uint8Array | string | null])[],
): string {
  const chunks = [Buffer.from("oseo-package-tree-v1\0", "latin1")];
  const ordered = entries
    .map(([path, contents]) => [Buffer.from(path, "utf8"), contents] as const)
    .toSorted(([left], [right]) => Buffer.compare(left, right));
  for (const [path, contents] of ordered) {
    chunks.push(Buffer.of(contents == null ? 0 : 1), length(path.length), path);
    if (contents == null) continue;
    const bytes = Buffer.from(contents);
    chunks.push(length(bytes.length));
    chunks.push(createHash("sha256").update(bytes).digest());
  }
  return (
    "oseo-package-tree-v1:" +
    createHash("sha256").update(Buffer.concat(chunks)).digest("hex")
  );
}

test("the content digest follows the version 1 encoding", async () => {
  await workspace(async (_, app) => {
    const root = join(app, "node_modules", "counter");
    const manifest = JSON.stringify({ name: "counter", version: "1.0.0" });
    // U+FF5E sorts after U+1F600 by UTF-16 code unit and before it by
    // UTF-8 byte. "a-b" sorts between "a" and "a/c" only by whole path.
    const files = {
      "package.json": manifest,
      "a/c": "nested",
      "a-b": "sibling",
      "\u{1f600}.txt": "astral",
      "\uff5e.txt": "fullwidth",
      "lib/node_modules": "a regular file keeps its bytes",
      "empty.bin": new Uint8Array(),
    } satisfies Tree;
    await write(root, files);
    await mkdir(join(root, "hollow"));
    await write(join(root, "node_modules", "dep"), { "index.js": "pruned" });
    await symlink(root, join(root, "a", "node_modules"), "dir");

    const expected = expectedTreeDigest([
      ...Object.entries(files),
      ["a", null],
      ["lib", null],
      ["hollow", null],
    ]);
    const observed = await instance(app, root);
    assert.equal(observed.identity.contentDigest, expected);
    assert.equal(
      expected,
      "oseo-package-tree-v1:" +
        "17a71046a2b248dbed7e5561f9d6b8ce42fc75dc5655f8a8059c60a85c5b3982",
    );
    assert.deepEqual(
      [...observed.files.keys()].toSorted(),
      Object.keys(files).toSorted(),
    );
    assert.equal(observed.manifestDigest, "sha256:" + sha256(manifest));
    assert.equal(observed.files.get("package.json"), observed.manifestDigest);
    assert.deepEqual(observed.declarations, []);
  });
  assert.throws(() =>
    packageTreeDigest([
      { kind: "directory", path: "a" },
      { kind: "directory", path: "a" },
    ]),
  );
  // Two vectors that a reader can check by hand. An empty tree hashes
  // the 21-byte prefix alone.
  assert.equal(
    packageTreeDigest([]),
    "oseo-package-tree-v1:" +
      "181bc63a741ce83f090dab583e8a8dd3b57a56a075b8e5f130c264b8630ed03f",
  );
  const bytes = encode('{"name":"counter","version":"1.0.0"}');
  assert.equal(
    packageTreeDigest([
      {
        kind: "file",
        path: "package.json",
        size: 36n,
        sha256: createHash("sha256").update(bytes).digest(),
      },
      { kind: "directory", path: "lib" },
    ]),
    "oseo-package-tree-v1:" +
      "1c650a741d733d214464d2d78db2f1c202f11c47d017677859b6572a79f292e8",
  );
});

test("only content and location change an identity", async () => {
  await workspace(async (scratch, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, counter);
    await write(join(root, "node_modules", "dep"), { "index.js": "1" });
    const before = await instance(app, root);
    const difference = async () =>
      packageFfiIdentityDifference(
        before.identity,
        (await instance(app, root)).identity,
      );

    // Times, a nested dependency and an unrelated sibling are outside it.
    await utimes(join(root, "index.js"), new Date(0), new Date(0));
    await write(join(root, "node_modules", "dep"), { "index.js": "2" });
    await write(join(app, "node_modules", "other"), { "index.js": "" });
    assert.deepEqual(await difference(), []);

    const edits: readonly (() => Promise<void>)[] = [
      () => appendFile(join(root, "index.js"), "\n"),
      () => writeFile(join(root, "README.md"), ""),
      () => mkdir(join(root, "empty")),
      () => rename(join(root, "index.js"), join(root, "main.js")),
      // A byte order mark is content, although a parser may skip it.
      () =>
        writeFile(
          join(root, "native", "counter.ffi.d.ts"),
          "\ufeff" + declaration,
        ),
    ];
    for (const edit of edits) {
      await rm(root, { recursive: true });
      await write(root, counter);
      assert.deepEqual(await difference(), []);
      await edit();
      assert.deepEqual(await difference(), ["contentDigest"]);
    }
    const marked = (await instance(app, root)).declarations[0];
    assert.equal(marked?.source, "\ufeff" + declaration);
    assert.equal(marked?.digest, "sha256:" + sha256("\ufeff" + declaration));

    await write(root, {
      ...counter,
      "package.json": JSON.stringify({ ...counterManifest, version: "1.0.1" }),
    });
    assert.deepEqual(await difference(), ["version", "contentDigest"]);
    await write(root, counter);

    // A checkout at another absolute location keeps the approval, and so
    // does the same checkout opened through a link.
    const moved = join(scratch, "elsewhere", "deep", "app");
    await mkdir(dirname(moved), { recursive: true });
    await cp(app, moved, { recursive: true });
    const there = await instance(moved, join(moved, "node_modules", "counter"));
    assert.deepEqual(there.identity, before.identity);
    await symlink(app, join(scratch, "link"), "dir");
    const linked = await instance(join(scratch, "link"), root);
    assert.deepEqual(linked.identity, before.identity);

    // Hoisting selects another real path, which needs its own approval.
    const hoisted = join(app, "node_modules", "wrapper", "node_modules", "c");
    await mkdir(dirname(hoisted), { recursive: true });
    await rename(root, hoisted);
    assert.deepEqual(
      packageFfiIdentityDifference(
        before.identity,
        (await instance(app, hoisted)).identity,
      ),
      ["instancePath"],
    );
  });
});

test("an instance outside the project keeps parent components", async () => {
  await workspace(async (scratch, app) => {
    const shared = join(scratch, "shared", "bindings");
    await write(shared, counter);
    await mkdir(join(app, "node_modules"));
    await symlink(shared, join(app, "node_modules", "counter"), "dir");
    await write(app, { "main.js": "" });
    const { observed } = await resolved(app, join(app, "main.js"), "counter");
    assert.equal(observed.identity.instancePath, "../shared/bindings");
    assert.equal(storedPackageFfiIdentityProblem(observed.identity), undefined);

    // A store outside the project is machine-specific but still one key.
    const store = join(scratch, "store", "v10", "links", "counter");
    await write(store, counter);
    const deep = join(app, "packages", "tool");
    await mkdir(deep, { recursive: true });
    assert.equal(
      (await instance(deep, store)).identity.instancePath,
      "../../../store/v10/links/counter",
    );

    // A consumer inside the package cannot keep its approval outside it.
    const nested = join(shared, "examples", "app");
    await mkdir(nested, { recursive: true });
    refused(await observe(nested, shared), "package-encloses-project");
    refused(await observe(shared, shared), "package-encloses-project");
  });
});

test("only oseo.ffi registers a declaration", async () => {
  await workspace(async (_, app) => {
    const root = join(app, "node_modules", "counter");
    const second = "./native/extra/second.ffi.d.ts";
    await write(root, {
      ...counter,
      "package.json": JSON.stringify({
        ...counterManifest,
        name: "counter",
        types: "./types/typed.ffi.d.ts",
        oseo: { ffi: [second, "./native/counter.ffi.d.ts"], other: true },
        exports: {
          ".": "./index.js",
          "./typed": { types: "./types/typed.ffi.d.ts" },
          "./both": {
            types: "./types/typed.ffi.d.ts",
            default: "./portable.js",
          },
          "./declaration": "./native/counter.ffi.d.ts",
          "./virtual": "./native/counter.ffi.js",
        },
      }),
      "portable.js": "export const twice = (value) => value * 2;\n",
      "native/extra/second.ffi.d.ts": declaration,
      "types/typed.ffi.d.ts": declaration,
      "unlisted.ffi.d.ts": declaration,
      // A nested manifest cannot add to the list.
      "nested/package.json": JSON.stringify({
        name: "nested",
        version: "1.0.0",
        oseo: { ffi: ["./inner.ffi.d.ts"] },
      }),
      "nested/inner.ffi.d.ts": declaration,
    });
    await write(app, { "main.js": "" });
    const { observed, resolution } = await resolved(
      app,
      join(app, "main.js"),
      "counter",
    );
    assert.deepEqual(
      observed.declarations.map((entry) => [entry.path, entry.virtualPath]),
      [
        [second, "./native/extra/second.ffi.js"],
        ["./native/counter.ffi.d.ts", "./native/counter.ffi.js"],
      ],
    );
    for (const entry of observed.declarations) {
      assert.equal(entry.source, declaration);
      assert.equal(entry.digest, "sha256:" + sha256(declaration));
      assert.equal(
        entry.declarationUrl,
        observed.rootUrl + entry.path.slice(2),
      );
      assert.equal(
        packageFfiFileDigest(observed, entry.declarationUrl),
        entry.digest,
      );
      assert.equal(packageFfiFileDigest(observed, entry.virtualUrl), undefined);
    }

    // A types condition is no route to a value, and no registration.
    const request = (value: string) =>
      resolution.resolver.resolve(
        pathToFileURL(join(app, "main.js")).href,
        specifier(value),
      );
    const reason = async (value: string) =>
      (await request(value)).diagnostics[0]?.packageProvenance?.classification
        .reason;
    assert.equal(await reason("counter/typed"), "not-exported");
    assert.equal(
      (await request("counter/both")).canonicalId,
      observed.rootUrl + "portable.js",
    );
    assert.equal(await reason("counter/declaration"), "declaration");
    assert.equal(await reason("counter/virtual"), "missing-file");
    assert.throws(() =>
      createFileModuleResolution(createPackageIndex(), {
        extraConditions: ["types"],
      }),
    );
  });
});

type Field =
  | null
  | boolean
  | number
  | string
  | readonly Field[]
  | { readonly [key: string]: Field | undefined };

/** Fields that replace those of a valid manifest. */
interface ManifestChange {
  readonly [key: string]: Field | undefined;
}

function listed(...entries: readonly Field[]): ManifestChange {
  return { oseo: { ffi: entries } };
}
const ok = "./a.ffi.d.ts";

const manifestCases: readonly (readonly [
  string,
  PackageFfiRefusalReason,
  readonly ManifestChange[],
])[] = [
  [
    "an absolute, bare, parent or URL path",
    "declaration-not-relative",
    [
      listed("/etc/a.ffi.d.ts"),
      listed("native/a.ffi.d.ts"),
      listed("../a.ffi.d.ts"),
      listed("C:/a.ffi.d.ts"),
      listed("file:///a.ffi.d.ts"),
      listed(""),
    ],
  ],
  [
    "a dot segment",
    "declaration-dot-segment",
    [
      listed("./../a.ffi.d.ts"),
      listed("./native/../../a.ffi.d.ts"),
      listed("./native/./a.ffi.d.ts"),
    ],
  ],
  [
    "a backslash",
    "declaration-backslash",
    [
      listed(".\\native\\a.ffi.d.ts"),
      listed("./native\\a.ffi.d.ts"),
      listed("C:\\a.ffi.d.ts"),
      listed("\\\\server\\share\\a.ffi.d.ts"),
    ],
  ],
  [
    "an encoded separator or other URL escape",
    "declaration-url-escape",
    [
      listed("./native%2Fa.ffi.d.ts"),
      listed("./native%5ca.ffi.d.ts"),
      listed("./%2e%2e/a.ffi.d.ts"),
      listed("./100%.ffi.d.ts"),
    ],
  ],
  ["a query", "declaration-query", [listed("./a.ffi.d.ts?v=1")]],
  ["a fragment", "declaration-fragment", [listed("./a.ffi.d.ts#b")]],
  [
    "a pattern",
    "declaration-pattern",
    [listed("./native/*.ffi.d.ts"), listed("./*/a.ffi.d.ts")],
  ],
  [
    "an empty segment",
    "declaration-empty-segment",
    [listed(".//a.ffi.d.ts"), listed("./native//a.ffi.d.ts")],
  ],
  [
    "a node_modules segment",
    "declaration-node-modules",
    [
      listed("./node_modules/dep/a.ffi.d.ts"),
      listed("./native/Node_Modules/a.ffi.d.ts"),
      // A long s and a fullwidth letter fold to the same name.
      listed("./node_module\u017f/a.ffi.d.ts"),
      listed("./\uff4eode_modules/a.ffi.d.ts"),
    ],
  ],
  [
    "another suffix",
    "declaration-suffix",
    [
      listed("./a.d.ts"),
      listed("./a.ffi.js"),
      listed("./a.FFI.D.TS"),
      listed("./native/.ffi.d.ts"),
      listed("./a.ffi.d.ts/b"),
    ],
  ],
  [
    "a line break, bidirectional control or invisible character",
    "declaration-misleading-text",
    [
      listed("./a\nb.ffi.d.ts"),
      listed("./a\u202eb.ffi.d.ts"),
      listed("./a\u2066b.ffi.d.ts"),
      listed("./a\u200bb.ffi.d.ts"),
      listed("./a\u2028b.ffi.d.ts"),
      listed("./a\u0085b.ffi.d.ts"),
      listed("./a\ud800.ffi.d.ts"),
      listed("./a\ufffd.ffi.d.ts"),
    ],
  ],
  [
    "a duplicate entry",
    "declaration-duplicate",
    [listed(ok, "./b.ffi.d.ts", ok)],
  ],
  [
    "a case or Unicode variant of another entry",
    "declaration-case-variant",
    [
      listed(ok, "./A.ffi.d.ts"),
      listed("./native/a.ffi.d.ts", "./Native/a.ffi.d.ts"),
      listed("./caf\u00e9.ffi.d.ts", "./cafe\u0301.ffi.d.ts"),
      listed("./stra\u00dfe.ffi.d.ts", "./strasse.ffi.d.ts"),
    ],
  ],
  [
    "a list or entry of another type",
    "invalid-ffi-field",
    [
      { oseo: { ffi: ok } },
      { oseo: { ffi: { 0: ok, length: 1 } } },
      { oseo: { ffi: null } },
      { oseo: { ffi: true } },
      { oseo: ok },
      { oseo: [ok] },
      { oseo: null },
      listed(1),
      listed(null),
      listed([ok]),
      listed({ path: ok }),
      listed(ok, false),
    ],
  ],
  [
    "no name",
    "missing-name",
    [{ name: undefined }, { name: 1 }, { name: null }, { name: ["counter"] }],
  ],
  [
    "a name outside the npm grammar",
    "invalid-name",
    [
      { name: "" },
      { name: "Counter" },
      { name: "counter\n" },
      { name: "coun\u202eter" },
      { name: "c\u043eunter" },
      { name: "@scope" },
      { name: "@scope/a/b" },
      { name: ".counter" },
      { name: "counter " },
      { name: "a".repeat(215) },
    ],
  ],
  [
    "no version",
    "missing-version",
    [{ version: undefined }, { version: 1 }, { version: null }],
  ],
  [
    "a version outside the semantic version grammar",
    "invalid-version",
    [
      { version: "" },
      { version: "1.0" },
      { version: "v1.0.0" },
      { version: "01.0.0" },
      { version: "1.0.0 " },
      { version: "1.0.0\n" },
      { version: "1.0.0-\u202e" },
      { version: "\uff11.0.0" },
      { version: "1.0.0+" + "a".repeat(256) },
    ],
  ],
];

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function read(change: ManifestChange) {
  return readPackageFfiManifest(
    encode(JSON.stringify({ name: "counter", version: "1.0.0", ...change })),
  );
}

for (const [title, reason, changes] of manifestCases) {
  test(`a manifest with ${title} is refused`, () => {
    for (const change of changes) {
      const result = read(change);
      assert.equal(result.kind, "refused", JSON.stringify(change));
      refused(result, reason);
    }
  });
}

test("a manifest that is not a UTF-8 JSON object is refused", () => {
  for (const bytes of [
    encode("{"),
    encode("[]"),
    encode('"counter"'),
    encode("null"),
    Uint8Array.of(0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d),
  ]) {
    refused(readPackageFfiManifest(bytes), "invalid-manifest");
  }
});

function list(name: string): string {
  return `{"ffi":["./${name}.ffi.d.ts"]}`;
}

test("a manifest with a duplicate key is refused", () => {
  const start = '{"name":"counter","version":"1.0.0",';
  for (const text of [
    `${start}"oseo":${list("a")},"oseo":${list("b")}}`,
    // The same key in another spelling.
    `${start}"oseo":${list("a")},"\\u006fseo":${list("b")}}`,
    `${start}"oseo":{"ffi":["./a.ffi.d.ts"],"ffi":[]}}`,
    `${start}"name":"other"}`,
    `${start}"exports":{".":{"default":"./a.js","default":"./b.js"}}}`,
    `${start}"list":[{"a":1,"b":[],"a":2}]}`,
    `${start}"":1,"":2}`,
  ]) {
    assert.doesNotThrow(() => JSON.parse(text), text);
    refused(readPackageFfiManifest(encode(text)), "duplicate-manifest-key");
  }
  // Equal keys in different objects, and key text inside a value, are fine.
  for (const text of [
    `${start}"a":{"x":1,"y":{"x":2}},"b":{"x":3},"c":[{"x":4},{"x":5}]}`,
    `${start}"description":"\\"name\\":\\"x\\",{\\"name\\":1}\\\\","x":"name"}`,
    `${start}"a":["name","version",["oseo"]],"b":{},"c":[]}`,
    ` {\n "name" : "counter" ,\n "version" : "1.0.0" ,\n "x" : [ ] }\n`,
  ]) {
    assert.doesNotThrow(() => JSON.parse(text), text);
    assert.equal(readPackageFfiManifest(encode(text)).kind, "manifest", text);
  }
});

test("an inherited field is not a manifest field", () => {
  const prototype: { oseo?: Field; name?: Field } = Object.prototype;
  prototype.oseo = { ffi: ["./inherited.ffi.d.ts"] };
  prototype.name = "inherited";
  try {
    const result = read({});
    assert.equal(result.kind, "manifest");
    assert.deepEqual(result.declarations, []);
    refused(
      readPackageFfiManifest(encode('{"version":"1.0.0"}')),
      "missing-name",
    );
  } finally {
    delete prototype.oseo;
    delete prototype.name;
  }
});

test("a valid manifest lists its declarations in order", () => {
  assert.deepEqual(read({}), {
    kind: "manifest",
    name: "counter",
    version: "1.0.0",
    declarations: [],
  });
  for (const change of [{ oseo: {} }, { oseo: { ffi: [] } }]) {
    const result = read(change);
    assert.equal(result.kind, "manifest");
    assert.deepEqual(result.declarations, []);
  }
  const names = ["./b.ffi.d.ts", ok, "./caf\u00e9/100 [x].ffi.d.ts"];
  const result = read({
    name: "@example/native-counter",
    version: "1.0.0-rc.1+build.5",
    oseo: { ffi: names },
  });
  assert.equal(result.kind, "manifest");
  assert.deepEqual(result.declarations, names);
  // A key that names the prototype is an ordinary absent field.
  const inherited = readPackageFfiManifest(
    encode(
      '{"name":"counter","version":"1.0.0",' +
        '"__proto__":{"oseo":{"ffi":["./inherited.ffi.d.ts"]}}}',
    ),
  );
  assert.equal(inherited.kind, "manifest");
  assert.deepEqual(inherited.declarations, []);
});

/** One package whose only fault is the entry that the test adds. */
async function faulty(
  reason: PackageFfiRefusalReason,
  fault: (root: string, scratch: string) => Promise<void>,
  message?: RegExp,
): Promise<void> {
  await workspace(async (scratch, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, counter);
    assert.equal((await observe(app, root)).kind, "instance");
    await fault(root, scratch);
    refused(await observe(app, root), reason, message);
  });
}

const file = (root: string) => join(root, "native", "counter.ffi.d.ts");

test("a listed file that does not exist is refused", async () => {
  await faulty("declaration-missing", (root) => rm(file(root)));
});

test("a listed file with another spelling is refused", async () => {
  await faulty("declaration-missing", (root) =>
    rename(file(root), join(root, "native", "Counter.ffi.d.ts")),
  );
});

test("a listed directory is refused", async () => {
  await faulty("declaration-not-file", async (root) => {
    await rm(file(root));
    await mkdir(file(root));
  });
});

test("a listed file that is not UTF-8 is refused", async () => {
  await faulty("declaration-encoding", (root) =>
    writeFile(file(root), Uint8Array.of(0x2f, 0x2f, 0xff, 0x0a)),
  );
});

test("an entry at the reserved module path is refused", async () => {
  for (const name of ["counter.ffi.js", "Counter.FFI.js"]) {
    await faulty("virtual-path-occupied", (root) =>
      writeFile(join(root, "native", name), ""),
    );
    await faulty("virtual-path-occupied", (root) =>
      mkdir(join(root, "native", name)),
    );
  }
});

test(
  "a listed link that leaves the package is refused",
  { skip: !posixHost },
  async () => {
    await faulty("symlink", async (root, scratch) => {
      await write(scratch, { "outside.ffi.d.ts": declaration });
      await rm(file(root));
      await symlink(join(scratch, "outside.ffi.d.ts"), file(root));
    });
    // A link is refused wherever it points, even at a file beside it.
    await faulty("symlink", async (root) => {
      await rename(file(root), join(root, "native", "real.ffi.d.ts"));
      await symlink("real.ffi.d.ts", file(root));
    });
  },
);

test(
  "a linked directory that leaves the package is refused",
  { skip: !posixHost },
  async () => {
    await faulty("symlink", async (root, scratch) => {
      await write(join(scratch, "outside"), {
        "counter.ffi.d.ts": declaration,
      });
      await rm(join(root, "native"), { recursive: true });
      await symlink(join(scratch, "outside"), join(root, "native"), "dir");
    });
  },
);

test(
  "a link that enters a nested node_modules is refused",
  { skip: !posixHost },
  async () => {
    await faulty("symlink", async (root) => {
      const dependency = join(root, "node_modules", "dep", "native");
      await write(dependency, { "counter.ffi.d.ts": declaration });
      await rm(join(root, "native"), { recursive: true });
      await symlink(dependency, join(root, "native"), "dir");
    });
  },
);

test("a file inside a nested node_modules is not in the package", async () => {
  const manifest = {
    ...counterManifest,
    oseo: { ffi: ["./vendor/node_modules/dep/counter.ffi.d.ts"] },
  };
  await workspace(async (_, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, {
      ...counter,
      "package.json": JSON.stringify(manifest),
      "vendor/node_modules/dep/counter.ffi.d.ts": declaration,
    });
    refused(await observe(app, root), "declaration-node-modules");
  });
});

test(
  "a case variant of node_modules is refused",
  { skip: !posixHost },
  async () => {
    await faulty("ambiguous-node-modules", (root) =>
      mkdir(join(root, "native", "Node_Modules")),
    );
    await faulty("ambiguous-node-modules", (root, scratch) =>
      symlink(scratch, join(root, "NODE_MODULES"), "dir"),
    );
    await faulty("ambiguous-node-modules", (root) =>
      mkdir(join(root, "node_module\u017f")),
    );
  },
);

test("a special file is refused", { skip: !posixHost }, async () => {
  await faulty(
    "special-file",
    async (root) => {
      execFileSync("mkfifo", [join(root, "pipe")]);
    },
    /is not a regular file/u,
  );
});

test(
  "a file name that a snapshot cannot spell is refused",
  { skip: !posixHost },
  async () => {
    await faulty("unrepresentable-path", (root) =>
      writeFile(join(root, "native", "a\\b.txt"), ""),
    );
    await faulty("unrepresentable-path", (root) =>
      writeFile(join(root, "replaced\ufffd.txt"), ""),
    );
  },
);

test("an unreadable entry is refused", { skip: !unprivileged }, async () => {
  for (const path of ["native", "index.js"]) {
    await workspace(async (_, app) => {
      const root = join(app, "node_modules", "counter");
      await write(root, counter);
      await chmod(join(root, path), 0);
      try {
        refused(await observe(app, root), "unreadable-entry");
      } finally {
        await chmod(join(root, path), 0o700);
      }
    });
  }
});

test("a manifest other than the resolved one is refused", async () => {
  await workspace(async (_, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, counter);
    const request = {
      packageRootUrl: directoryUrl(root),
      projectRootUrl: directoryUrl(app),
      manifestDigest: "sha256:" + sha256(counter["package.json"]!),
    };
    assert.equal((await snapshotPackageFfi(request)).kind, "instance");
    // The install changed after the graph read the manifest.
    await write(root, {
      "package.json": JSON.stringify({
        ...counterManifest,
        oseo: { ffi: [] },
      }),
    });
    refused(await snapshotPackageFfi(request), "manifest-changed");
    await rm(join(root, "package.json"));
    refused(await snapshotPackageFfi(request), "unreadable-manifest");
  });
});

test("a root that the graph did not select is refused", async () => {
  await workspace(async (scratch, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, counter);
    const digest = "sha256:" + sha256(counter["package.json"]!);
    const snapshot = (packageRootUrl: string, projectRootUrl: string) =>
      snapshotPackageFfi({
        packageRootUrl,
        projectRootUrl,
        manifestDigest: digest,
      });
    const project = directoryUrl(app);
    const good = directoryUrl(root);
    assert.equal((await snapshot(good, project)).kind, "instance");
    assert.equal((await snapshot(good.slice(0, -1), project)).kind, "instance");

    await symlink(root, join(scratch, "alias"), "dir");
    refused(
      await snapshot(directoryUrl(join(scratch, "alias")), project),
      "noncanonical-package-root",
    );
    refused(await snapshot(good + "missing/", project), "missing-package");
    refused(await snapshot(good + "index.js", project), "missing-package");
    refused(await snapshot(good, project + "missing/"), "missing-project");
    refused(await snapshot(good, good + "index.js"), "missing-project");
    for (const url of [
      "https://example.com/counter/",
      root,
      good + "?v=1",
      good + "#a",
      good.replace("node_modules/", "node_modules%2F"),
      good + "%ZZ/",
      "file://host" + root + "/",
    ]) {
      const message = /is not a local file URL/u;
      refused(await snapshot(url, project), "invalid-url", message);
      refused(await snapshot(good, url), "invalid-url", message);
    }
  });
});

test(
  "a location that could mislead a reader is refused",
  { skip: !posixHost },
  async () => {
    for (const name of ["line\nbreak", "right\u202eleft", "zero\u200bwidth"]) {
      await workspace(async (scratch, app) => {
        const root = join(scratch, name, "counter");
        await write(root, counter);
        refused(await observe(app, root), "misleading-instance-path");
        // The project's own ancestors are not part of the key.
        const inner = join(scratch, name, "app");
        await mkdir(inner);
        assert.equal(
          (await instance(inner, root)).identity.instancePath,
          "../counter",
        );
      });
    }
    // The resolver admits no URL with an encoded separator either.
    await workspace(async (scratch, app) => {
      const root = join(scratch, "back\\slash", "counter");
      await write(root, counter);
      refused(await observe(app, root), "invalid-url");
    });
  },
);

/** Run one step right after the snapshot makes the matching call. */
function after(
  operation: "lstat" | "readdir",
  path: string,
  step: () => Promise<void>,
): PackageTreeAccess {
  let pending = true;
  return {
    ...hostPackageTreeAccess,
    async [operation](target: string) {
      const result = await hostPackageTreeAccess[operation](target);
      if (pending && target === path) {
        pending = false;
        await step();
      }
      return result;
    },
  };
}

async function raced(
  reason: PackageFfiRefusalReason,
  access: (root: string, scratch: string) => PackageTreeAccess,
  message?: RegExp,
): Promise<void> {
  await workspace(async (scratch, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, counter);
    await write(join(scratch, "outside"), {
      "counter.ffi.d.ts": declaration.replace("ldexp", "system"),
    });
    refused(await observe(app, root, access(root, scratch)), reason, message);
    // What is left on disk is refused or is the content now hashed.
    const settled = await observe(app, root);
    if (settled.kind === "instance") {
      assert.equal(
        settled.declarations[0]?.digest,
        "sha256:" + sha256(await readFile(file(root))),
      );
    }
  });
}

test(
  "a file that becomes a link after listing is refused",
  { skip: !posixHost },
  async () => {
    await raced("symlink", (root, scratch) =>
      after("lstat", file(root), async () => {
        await rm(file(root));
        await symlink(join(scratch, "outside", "counter.ffi.d.ts"), file(root));
      }),
    );
  },
);

test(
  "a directory that becomes a link after listing is refused",
  { skip: !posixHost },
  async () => {
    // The link leads back to the same files, so only the directory's own
    // status shows that the path now leaves the package.
    await raced("directory-changed", (root, scratch) =>
      after("lstat", file(root), async () => {
        await rename(join(root, "native"), join(scratch, "native"));
        await symlink(join(scratch, "native"), join(root, "native"), "dir");
      }),
    );
    // A link to other files is caught when the first of them is opened.
    await raced(
      "file-changed",
      (root, scratch) =>
        after("lstat", file(root), async () => {
          await rename(join(root, "native"), join(scratch, "native"));
          await symlink(join(scratch, "outside"), join(root, "native"), "dir");
        }),
      /changed after it was listed/u,
    );
  },
);

test("an entry added after listing is refused", async () => {
  await raced("directory-changed", (root) =>
    after("readdir", join(root, "native"), () =>
      writeFile(join(root, "native", "late.js"), ""),
    ),
  );
});

test("a file replaced or edited after listing is refused", async () => {
  const changes: readonly ((path: string) => Promise<void>)[] = [
    async (path) => {
      await writeFile(path + ".next", declaration.replace("ldexp", "system"));
      await rename(path + ".next", path);
    },
    (path) => appendFile(path, "\n"),
  ];
  for (const change of changes) {
    await raced(
      "file-changed",
      (root) => after("lstat", file(root), () => change(file(root))),
      /changed after it was listed/u,
    );
  }
});

test("a file replaced after it was read is refused", async () => {
  await raced("file-changed", (root) => ({
    ...hostPackageTreeAccess,
    async open(path) {
      const opened = await hostPackageTreeAccess.open(path);
      if (path !== file(root)) return opened;
      return {
        ...opened,
        async close() {
          await opened.close();
          await writeFile(
            path + ".next",
            declaration.replace("ldexp", "system"),
          );
          await rename(path + ".next", path);
        },
      };
    },
  }));
});

test("a file that cannot be closed is refused", async () => {
  await raced(
    "unreadable-entry",
    (root) => ({
      ...hostPackageTreeAccess,
      async open(path) {
        const opened = await hostPackageTreeAccess.open(path);
        if (path !== file(root)) return opened;
        return {
          ...opened,
          async close() {
            await opened.close();
            throw new Error("EIO");
          },
        };
      },
    }),
    /could not be closed/u,
  );
});

test("a file that changes while it is read is refused", async () => {
  await raced("file-changed", (root) => ({
    ...hostPackageTreeAccess,
    async open(path) {
      const opened = await hostPackageTreeAccess.open(path);
      if (path !== file(root)) return opened;
      return {
        ...opened,
        async readFile() {
          const bytes = await opened.readFile();
          await appendFile(path, "// later\n");
          return bytes;
        },
      };
    },
  }));
});

test(
  "a file that becomes a pipe after listing is refused",
  { skip: !posixHost },
  async () => {
    await raced("special-file", (root) =>
      after("lstat", file(root), async () => {
        await rm(file(root));
        execFileSync("mkfifo", [file(root)]);
      }),
    );
  },
);

test("a file edited after the snapshot does not reach its text", async () => {
  await workspace(async (_, app) => {
    const root = join(app, "node_modules", "counter");
    await write(root, counter);
    const first = await instance(app, root);
    const edited = declaration.replace("ldexp", "system");
    await writeFile(file(root), edited);
    // One read supplied both the digest and the text that a parser sees.
    const [entry] = first.declarations;
    assert.equal(entry?.source, declaration);
    assert.equal(entry?.digest, "sha256:" + sha256(entry.source));
    assert.equal(first.files.get("native/counter.ffi.d.ts"), entry?.digest);
    const second = await instance(app, root);
    assert.equal(second.declarations[0]?.source, edited);
    assert.deepEqual(
      packageFfiIdentityDifference(first.identity, second.identity),
      ["contentDigest"],
    );
  });
});

/** The derived path, or the reason that there is none. */
function derive(
  project: string,
  root: string,
  style: "posix" | "windows" = "posix",
): string {
  const result = derivePackageInstancePath(project, root, style);
  if (result.kind !== "path") return result.reason;
  assert.ok(isCanonicalPackageInstancePath(result.path), result.path);
  if (style === "posix")
    assert.equal(posix.resolve(project, result.path), root);
  return result.path;
}

test("approval paths have one spelling on each kind of host", () => {
  for (const [project, root, expected] of [
    ["/w/app", "/w/app/node_modules/pkg", "node_modules/pkg"],
    ["/w/app", "/w/app/node_modules/@s/pkg", "node_modules/@s/pkg"],
    // A project that moves keeps the path of an instance outside it only
    // while the relative path between the two stays the same.
    ["/w/app", "/w/shared/bindings", "../shared/bindings"],
    ["/w/new", "/w/shared/bindings", "../shared/bindings"],
    ["/w/deep/new", "/w/shared/bindings", "../../shared/bindings"],
    ["/w/app/sub", "/x/pkg", "../../../x/pkg"],
    ["/", "/pkg", "pkg"],
    ["/w/app", "/w/app/caf\u00e9/100%25 a", "caf\u00e9/100%25 a"],
    ["/w/app", "/w/app/..hidden/a:b", "..hidden/a:b"],
    ["/w/app", "/w/app", "package-encloses-project"],
    ["/w/app/examples/one", "/w/app", "package-encloses-project"],
    ["/w/app", "/", "package-encloses-project"],
    ["/w/app", "/w/app/a\\b", "unrepresentable-instance-path"],
    ["/w/app", "/w/app/C:/pkg", "unrepresentable-instance-path"],
    ["/w/app", "/w/app/a\ufffd", "unrepresentable-instance-path"],
    ["/w/app", "/w/app/a\ud800", "unrepresentable-instance-path"],
    ["/w/app", "/w/app/a\nb", "misleading-instance-path"],
    ["/w/app", "/w/app/a\u202eb", "misleading-instance-path"],
    ["/w/app", "/w/app/a\u00adb", "misleading-instance-path"],
    ["w/app", "/w/app/pkg", "invalid-native-path"],
    ["/w/app", "/w/app/../pkg", "invalid-native-path"],
    ["/w/app", "/w/app//pkg", "invalid-native-path"],
    ["/w/app", "/w/app/./pkg", "invalid-native-path"],
    ["/w/app", "C:\\w\\app\\pkg", "invalid-native-path"],
  ] as const) {
    assert.equal(derive(project, root), expected, project + " " + root);
  }
  for (const [project, root, expected] of [
    [
      "C:\\team\\app",
      "C:\\team\\app\\node_modules\\caf\u00e9",
      "node_modules/caf\u00e9",
    ],
    ["C:\\team\\app", "C:/team/app/node_modules/pkg", "node_modules/pkg"],
    ["C:\\team\\app", "C:\\team\\shared\\pkg", "../shared/pkg"],
    ["C:\\", "C:\\pkg", "pkg"],
    ["\\\\srv\\share\\app", "\\\\srv\\share\\lib\\pkg", "../lib/pkg"],
    ["C:\\team\\app", "D:\\team\\app\\pkg", "different-path-root"],
    ["C:\\team\\app", "c:\\team\\app\\pkg", "different-path-root"],
    ["\\\\srv\\one\\app", "\\\\srv\\two\\pkg", "different-path-root"],
    ["C:\\team\\app", "\\\\srv\\share\\pkg", "different-path-root"],
    ["C:\\team\\app", "C:\\team\\app\\a:b", "unrepresentable-instance-path"],
    ["C:\\team\\app", "C:\\team", "package-encloses-project"],
    ["C:\\team\\app", "\\\\?\\C:\\team\\app\\pkg", "invalid-native-path"],
    ["C:\\team\\app", "\\\\.\\C:\\pkg", "invalid-native-path"],
    ["C:\\team\\app", "C:team\\pkg", "invalid-native-path"],
    ["C:\\team\\app", "\\team\\app\\pkg", "invalid-native-path"],
    ["C:\\team\\app", "/team/app/pkg", "invalid-native-path"],
    ["C:\\team\\app", "C:\\team\\app\\..\\pkg", "invalid-native-path"],
  ] as const) {
    assert.equal(derive(project, root, "windows"), expected, root);
  }
});

test("a stored approval path is never normalized on read", () => {
  for (const path of [
    "node_modules/pkg",
    "node_modules/@scope/pkg",
    "../shared/bindings",
    "../../a",
    "a/..b/c..",
    "caf\u00e9/100%25 a",
    "ab:c",
    "1:a",
  ]) {
    assert.ok(isCanonicalPackageInstancePath(path), path);
  }
  for (const path of [
    "",
    ".",
    "./a",
    "a/",
    "/a",
    "a//b",
    "a/./b",
    "a/../b",
    "a/..",
    "..",
    "../..",
    "../",
    "../a/../b",
    "C:/a",
    "c:a",
    "a:b",
    "../C:/a",
    "a\\b",
    "..\\a",
    "//srv/share/a",
    "a\nb",
    "a\u202eb",
    "a\u200db",
    "a\ud800",
    "a\ufffd",
  ]) {
    assert.ok(!isCanonicalPackageInstancePath(path), JSON.stringify(path));
  }
});

test("a stored identity is checked field by field", () => {
  const identity = {
    instancePath: "node_modules/counter",
    name: "counter",
    version: "1.0.0",
    contentDigest: "oseo-package-tree-v1:" + "0".repeat(64),
  };
  assert.equal(storedPackageFfiIdentityProblem(identity), undefined);
  for (const [field, value, reason] of [
    ["instancePath", "node_modules/../counter", "noncanonical-instance-path"],
    ["instancePath", "/abs/counter", "noncanonical-instance-path"],
    ["name", "Counter", "invalid-name"],
    ["version", "1", "invalid-version"],
    ["contentDigest", "sha256:" + "0".repeat(64), "invalid-content-digest"],
    [
      "contentDigest",
      "oseo-package-tree-v1:" + "A".repeat(64),
      "invalid-content-digest",
    ],
    [
      "contentDigest",
      "oseo-package-tree-v2:" + "0".repeat(64),
      "invalid-content-digest",
    ],
  ] as const) {
    const problem = storedPackageFfiIdentityProblem({
      ...identity,
      [field]: value,
    });
    assert.equal(problem?.reason, reason, field + " " + value);
    assert.deepEqual(
      packageFfiIdentityDifference(identity, { ...identity, [field]: value }),
      [field],
    );
  }
});

test(
  "no command admits a binding that a package declares",
  { skip: nativeTarget == null ? "requires a supported native host" : false },
  async () => {
    await workspace(async (_, app) => {
      const root = join(app, "node_modules", "counter");
      await write(root, {
        ...counter,
        "package.json": JSON.stringify({
          ...counterManifest,
          name: "counter",
          exports: {
            ".": "./index.js",
            "./raw": { oseo: "./native/counter.ffi.js" },
            "./declaration": "./native/counter.ffi.d.ts",
          },
        }),
      });
      assert.equal((await instance(app, root)).declarations.length, 1);
      const entry = join(app, "main.ts");
      const registration = join(app, "ffi.json");
      const build = async (source: string, declarations: readonly string[]) => {
        await writeFile(entry, source);
        await writeFile(
          registration,
          JSON.stringify({ declarations, importers: ["main.ts"] }),
        );
        const run = (args: readonly string[], experimentalUserFfi: boolean) =>
          runNativeCli(
            { version: "test", args: ["build", "--module", ...args, entry] },
            host,
            undefined,
            undefined,
            { experimentalUserFfi },
          );
        const results = [
          await run(["--dump-mir"], false),
          await run(["--dump-mir"], true),
          await run(["--dump-mir", "--ffi", registration], true),
        ];
        for (const result of results) assert.equal(result.exitStatus, 1);
        return results.map((result) => result.stderr);
      };

      // The wrapper's private import and the exported virtual path both
      // name a module that only a registration could supply.
      for (const source of [
        'import { twice } from "counter"; twice(1);',
        'import { scale } from "counter/raw"; scale(1, 2);',
      ]) {
        const [plain, enabled, registered] = await build(source, [
          "node_modules/counter/native/counter.ffi.d.ts",
        ]);
        assert.match(plain!, /OSEO3001.*could not be read/u);
        assert.match(enabled!, /OSEO3001.*could not be read/u);
        assert.match(registered!, /Outside the root project/u);
      }
      const [plain, enabled] = await build(
        'import { scale } from "counter/declaration"; scale(1, 2);',
        [],
      );
      assert.match(plain!, /declarations are not executable modules/u);
      assert.match(enabled!, /declarations are not executable modules/u);
    });
  },
);
