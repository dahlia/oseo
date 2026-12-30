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
import { execFile } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { platform } from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  createDenoHost,
  createFileModuleLoader,
  createFileModuleResolution,
  createNodeHost,
  createPackageIndex,
  readsLocalFiles,
} from "../src/index.ts";

import { createPackageIndexWithPathAccess } from "../src/package-index.ts";

async function temporaryTree(
  run: (file: (name: string) => URL) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-package-index-"));
  try {
    const root = await realpath(directory);
    await run((name) => pathToFileURL(join(root, name)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("pins file bytes, manifest bytes and symlink targets for one build", () =>
  temporaryTree(async (file) => {
    const target = file("actual/module.ts");
    const other = file("actual/other.ts");
    const alias = file("entry.ts");
    const manifest = file("actual/package.json");
    await mkdir(file("actual"));
    await writeFile(file("package.json"), '{"name":"alias-directory"}');
    await writeFile(target, "export const value = 1;");
    await writeFile(other, "export const value = 2;");
    await writeFile(manifest, '{"name":"one","version":"1"}');
    // Deno on Windows writes a slash in the target as is, and the link breaks.
    await symlink(normalize("actual/module.ts"), alias, "file");

    const index = createPackageIndex();
    const resolution = createFileModuleResolution(index);
    const selected = await resolution.resolveEntry(alias.href);
    assert.equal(selected.canonicalId, target.href);
    assert.equal(selected.observation?.selectedUrl, alias.href);
    assert.equal(selected.observation?.scopeManifestUrl, manifest.href);
    const first = await resolution.loader.load(target.href);

    await writeFile(target, "export const value = 3;");
    await writeFile(manifest, '{"name":"two","version":"2"}');
    await rm(alias);
    await symlink(normalize("actual/other.ts"), alias, "file");
    assert.deepEqual(await resolution.resolveEntry(alias.href), selected);
    assert.deepEqual(await resolution.loader.load(target.href), first);

    const fresh = createFileModuleResolution(createPackageIndex());
    const next = await fresh.resolveEntry(alias.href);
    assert.equal(next.canonicalId, other.href);
    assert.equal(next.observation?.manifests?.[0]?.name, "two");
    assert.notEqual(
      next.observation?.manifests?.[0]?.digest,
      selected.observation?.manifests?.[0]?.digest,
    );
    const changed = await fresh.loader.load(target.href);
    assert.equal(changed.source?.source, "export const value = 3;");
    assert.notEqual(
      changed.observation?.sourceDigest,
      first.observation?.sourceDigest,
    );
  }));

test("distinguishes misses, directories, symlink loops and hard links", () =>
  temporaryTree(async (file) => {
    const index = createPackageIndex();
    const absent = file("absent.js");
    const target = file("space #%.js");
    const hardLink = file("hard-link.js");
    const alias = file("alias.js");
    const loop = file("loop.js");
    const directory = file("directory");
    await writeFile(target, "original");
    await link(target, hardLink);
    await symlink("space #%.js", alias, "file");
    await symlink("loop.js", loop, "file");
    await mkdir(directory);

    assert.deepEqual(await index.probe(absent.href), { kind: "missing" });
    await writeFile(absent, "");
    assert.deepEqual(await index.read(absent.href), { kind: "missing" });
    assert.equal((await createPackageIndex().probe(absent.href)).kind, "file");
    assert.equal((await index.probe(loop.href)).kind, "io-error");
    assert.deepEqual(await index.probe(directory.href), {
      kind: "directory",
      canonicalUrl: directory.href,
    });
    assert.equal((await index.read(directory.href)).kind, "io-error");
    assert.equal((await index.probe(directory.href + "/")).kind, "directory");
    assert.equal((await index.probe(target.href + "/")).kind, "missing");

    const resolution = createFileModuleResolution(index);
    const results = await Promise.all([
      resolution.resolveEntry(alias.href + "?alias#first"),
      resolution.resolveEntry(target.href + "#second"),
      resolution.resolveEntry(hardLink.href),
    ]);
    assert.deepEqual(
      results.map((result) => result.canonicalId),
      [target.href, target.href, hardLink.href],
    );
    const dependency = await resolution.resolver.resolve(
      file("entry.js").href,
      {
        value: "./alias.js",
        byteRange: { start: 0, end: 10 },
        range: {
          start: { line: 1, column: 1 },
          end: { line: 1, column: 11 },
        },
      },
    );
    assert.equal(dependency.canonicalId, target.href);
    assert.equal(dependency.observation?.selectedUrl, alias.href);

    const inadmissibleNames = await Promise.all([
      resolution.loader.load(alias.href),
      resolution.loader.load(target.href + "?alias"),
    ]);
    for (const result of inadmissibleNames) {
      assert.equal(result.source, undefined);
      assert.equal(result.observation?.sourceDigest, undefined);
      assert.deepEqual(result.diagnostics[0]?.packageProvenance, {
        classification: { category: "resolution", reason: "changed-identity" },
      });
      assert.equal(
        result.diagnostics[0]?.message,
        "The module source has a different canonical URL.",
      );
    }

    const directoryEntry = await resolution.resolveEntry(directory.href);
    assert.equal(directoryEntry.canonicalId, undefined);
    assert.deepEqual(directoryEntry.diagnostics[0]?.packageProvenance, {
      classification: { category: "resolution", reason: "directory" },
    });
    assert.equal(
      directoryEntry.diagnostics[0]?.message,
      "The module source could not be read.",
    );
    assert.deepEqual(directoryEntry.diagnostics[0]?.notes, [
      "A module URL must name a file.",
    ]);
    const missingEntry = await resolution.resolveEntry(absent.href);
    assert.equal(missingEntry.canonicalId, undefined);
    assert.deepEqual(missingEntry.diagnostics[0]?.packageProvenance, {
      classification: { category: "resolution", reason: "missing-file" },
    });
    assert.equal(
      missingEntry.diagnostics[0]?.message,
      "The module source could not be read.",
    );
    const [a, b] = await Promise.all([
      index.read(alias.href),
      index.read(target.href),
    ]);
    assert.equal(a.kind, "file");
    assert.equal(b.kind, "file");
    assert.equal(a.bytes, b.bytes);
    assert.equal(new TextDecoder().decode(a.bytes), "original");
  }));

test("refuses a replacement between the path probe and the byte read", () =>
  temporaryTree(async (file) => {
    const entry = file("entry.js");
    const replacement = file("replacement.js");
    await writeFile(entry, "first");
    await writeFile(replacement, "second");
    const index = createPackageIndex();
    const resolution = createFileModuleResolution(index);
    assert.equal(
      (await resolution.resolveEntry(entry.href)).canonicalId,
      entry.href,
    );
    await rename(replacement, entry);

    const failed = await resolution.loader.load(entry.href);
    assert.equal(failed.source, undefined);
    assert.equal(failed.diagnostics[0]?.sourceId, entry.href);
    assert.equal(failed.diagnostics[0]?.code, "OSEO3001");
    assert.equal(failed.observation?.sourceDigest, undefined);

    const fresh = createFileModuleResolution(createPackageIndex());
    assert.equal(
      (await fresh.loader.load(entry.href)).source?.source,
      "second",
    );
  }));

test("a disappearing manifest prevents fallback to the parent scope", () =>
  temporaryTree(async (file) => {
    const entry = file("sub/entry.mjs");
    const manifest = file("sub/package.json");
    await mkdir(file("sub"));
    await writeFile(entry, "export {};");
    await writeFile(manifest, '{"name":"child"}');
    await writeFile(file("package.json"), '{"name":"parent"}');

    const index = createPackageIndexWithPathAccess({
      async realpath(path) {
        const canonical = await realpath(path);
        if (canonical === fileURLToPath(manifest)) await rm(manifest);
        return canonical;
      },
      stat: (path) => stat(path, { bigint: true }),
    });
    const resolution = createFileModuleResolution(index);
    const result = await resolution.resolveEntry(entry.href);
    assert.equal(result.canonicalId, undefined);
    assert.deepEqual(result.observation?.manifests, [
      { observedUrl: manifest.href, outcome: "unreadable" },
    ]);
    assert.match(result.diagnostics[0]?.notes?.[0] ?? "", /disappeared/u);
    assert.equal(
      (
        await createFileModuleResolution(createPackageIndex()).resolveEntry(
          entry.href,
        )
      ).observation?.manifests?.[1]?.name,
      "parent",
    );
  }));

test("a pinned alias cannot become a second canonical path", () =>
  temporaryTree(async (file) => {
    const target = file("target.mjs");
    const first = file("first.mjs");
    const second = file("second.mjs");
    await writeFile(target, "export const original = true;");
    await symlink("target.mjs", first, "file");
    const index = createPackageIndex();
    const resolution = createFileModuleResolution(index);
    const doubled = first.href.replace("/first.mjs", "//first.mjs");
    assert.equal(
      (await resolution.resolveEntry(doubled)).canonicalId,
      target.href,
    );

    await rm(first);
    await writeFile(first, "export const original = false;");
    await symlink("first.mjs", second, "file");
    const conflict = await resolution.resolveEntry(second.href);
    assert.equal(conflict.canonicalId, undefined);
    assert.equal(conflict.observation?.selectedUrl, second.href);
    assert.match(
      conflict.diagnostics[0]?.notes?.[0] ?? "",
      /another real path/u,
    );
    assert.equal(
      (await resolution.resolveEntry(first.href)).canonicalId,
      target.href,
    );
    const fresh = createFileModuleResolution(createPackageIndex());
    assert.equal(
      (await fresh.resolveEntry(second.href)).canonicalId,
      first.href,
    );
  }));

test(
  "does not select a canonical URL the loader cannot admit",
  { skip: platform === "win32" },
  () =>
    temporaryTree(async (file) => {
      const target = file("literal\\name.mjs");
      const alias = file("alias.mjs");
      await writeFile(target, "export {};");
      await symlink("literal\\name.mjs", alias, "file");
      const index = createPackageIndex();
      assert.equal((await index.read(target.href)).kind, "file");
      const result = await createFileModuleResolution(index).resolveEntry(
        alias.href,
      );
      assert.equal(result.canonicalId, undefined);
      assert.deepEqual(result.observation, { selectedUrl: alias.href });
      assert.deepEqual(result.diagnostics[0]?.packageProvenance, {
        classification: { category: "resolution", reason: "invalid-file-url" },
      });
    }),
);

test("rejects contradictory file and ancestor directory observations", () =>
  temporaryTree(async (file) => {
    const directory = file("parent");
    const child = file("parent/child.mjs");
    await writeFile(directory, "");
    const fileFirst = createPackageIndex();
    assert.equal((await fileFirst.probe(directory.href)).kind, "file");
    await rm(directory);
    await mkdir(directory);
    await writeFile(child, "export {};");
    assert.equal((await fileFirst.probe(child.href)).kind, "io-error");

    const childFirst = createPackageIndex();
    assert.equal((await childFirst.probe(child.href)).kind, "file");
    await rm(directory, { recursive: true });
    await writeFile(directory, "");
    assert.equal((await childFirst.probe(directory.href)).kind, "io-error");
    assert.equal((await childFirst.read(child.href)).kind, "io-error");
  }));

test(
  "does not substitute a different file for an invalid UTF-8 real path",
  { skip: platform !== "linux" },
  () =>
    temporaryTree(async (file) => {
      // Both hosts use Node.js to create a path with raw invalid UTF-8 bytes.
      const writeFixture = `
      const { symlinkSync, writeFileSync } = require("node:fs");
      const directory = process.argv[1];
      const invalid = Buffer.from([0xff]);
      const filename = Buffer.concat([
        Buffer.from(directory + "/target-"),
        invalid,
        Buffer.from(".mjs"),
      ]);
      writeFileSync(filename, "original");
      symlinkSync(filename, directory + "/alias.mjs");
    `;
      await promisify(execFile)("node", [
        "-e",
        writeFixture,
        fileURLToPath(file("")),
      ]);
      const replacement = file("target-\uFFFD.mjs");
      const alias = file("alias.mjs");
      await writeFile(replacement, "export const replacement = true;");

      const resolution = createFileModuleResolution(createPackageIndex());
      const result = await resolution.resolveEntry(alias.href);
      assert.equal(result.canonicalId, undefined);
      assert.equal(
        result.diagnostics[0]?.packageProvenance?.classification.reason,
        "unreadable-file",
      );
      assert.equal(
        (await resolution.resolveEntry(replacement.href)).canonicalId,
        replacement.href,
      );
    }),
);

test(
  "preserves trailing control bytes in canonical file URLs",
  { skip: platform === "win32" },
  () =>
    temporaryTree(async (file) => {
      const prefix = file("control.mjs");
      const alias = file("alias.mjs");
      await writeFile(prefix, "export const alternate = true;");
      await writeFile(
        fileURLToPath(prefix) + "\u0001",
        "export const real = true;",
      );
      await symlink("control.mjs\u0001", alias, "file");
      const resolution = createFileModuleResolution(createPackageIndex());
      const expected = prefix.href + "%01";
      const selected = await resolution.resolveEntry(alias.href);
      assert.equal(selected.canonicalId, expected);
      const loaded = await resolution.loader.load(expected);
      assert.equal(loaded.source?.source, "export const real = true;");
    }),
);

test("an observed ancestor directory cannot turn into a miss", () =>
  temporaryTree(async (file) => {
    const manifest = file("sub/package.json");
    await mkdir(manifest, { recursive: true });
    await writeFile(file("package.json"), '{"name":"parent"}');
    const entry = file("sub/entry.mjs");
    const child = file("sub/package.json/child.mjs");
    await writeFile(entry, "export {};");
    await writeFile(child, "export {};");
    const index = createPackageIndex();
    assert.equal((await index.probe(child.href)).kind, "file");
    await rm(manifest, { recursive: true });

    const result = await createFileModuleResolution(index).resolveEntry(
      entry.href,
    );
    assert.equal(result.canonicalId, undefined);
    assert.deepEqual(result.observation?.manifests, [
      { observedUrl: manifest.href, outcome: "unreadable" },
    ]);
  }));

test("checks lexical ancestor conflicts even for a cached real target", () =>
  temporaryTree(async (file) => {
    const directory = file("prefix");
    const alias = file("prefix/alias.mjs");
    const target = file("target.mjs");
    const directoryAlias = file("directory-alias");
    await writeFile(target, "export {};");
    await writeFile(directory, "");

    const fileFirst = createPackageIndex();
    assert.equal((await fileFirst.probe(target.href)).kind, "file");
    assert.equal((await fileFirst.probe(directory.href)).kind, "file");
    await rm(directory);
    await mkdir(directory);
    await symlink(normalize("../target.mjs"), alias, "file");
    assert.equal((await fileFirst.probe(alias.href)).kind, "io-error");
    const doubleSlash = alias.href.replace("/prefix/", "/prefix//");
    assert.equal((await fileFirst.probe(doubleSlash)).kind, "io-error");

    const childFirst = createPackageIndex();
    assert.equal((await childFirst.probe(alias.href)).kind, "file");
    await symlink("prefix", directoryAlias, "dir");
    const directoryLinks = createPackageIndex();
    assert.equal(
      (await directoryLinks.probe(directoryAlias.href)).kind,
      "directory",
    );
    const linkedChild = file("directory-alias/alias.mjs");
    assert.deepEqual(await directoryLinks.probe(linkedChild.href), {
      kind: "file",
      canonicalUrl: target.href,
    });

    await rm(directory, { recursive: true });
    await writeFile(directory, "");
    assert.equal((await childFirst.probe(directory.href)).kind, "io-error");
  }));

test("rejects descendants of a redirected observed directory alias", () =>
  temporaryTree(async (file) => {
    const first = file("original");
    const second = file("original/other");
    const alias = file("link");
    const ancestor = file("original/child.mjs");
    await mkdir(first);
    await mkdir(second);
    await writeFile(ancestor, "export const source = 'first';");
    await writeFile(
      file("original/other/child.mjs"),
      "export const source = 'second';",
    );
    await symlink("original", alias, "dir");

    const index = createPackageIndex();
    const pinned = await index.probe(alias.href + "/");
    assert.deepEqual(pinned, { kind: "directory", canonicalUrl: first.href });
    assert.equal((await index.probe(ancestor.href)).kind, "file");
    await rm(alias);
    await symlink(normalize("original/other"), alias, "dir");

    const child = file("link/child.mjs");
    const result = await createFileModuleResolution(index).resolveEntry(
      child.href,
    );
    assert.equal(result.canonicalId, undefined);
    assert.match(result.diagnostics[0]?.notes?.[0] ?? "", /was redirected/u);
    assert.equal(
      (await index.probe(file("link/missing.mjs").href)).kind,
      "io-error",
    );
    assert.deepEqual(await index.probe(alias.href), pinned);
  }));

test("an ancestor becoming a file prevents manifest fallback", () =>
  temporaryTree(async (file) => {
    const directory = file("sub");
    const entry = file("sub/entry.mjs");
    const manifest = file("sub/package.json");
    await mkdir(directory);
    await writeFile(entry, "export {};");
    await writeFile(file("package.json"), '{"name":"parent"}');

    const index = createPackageIndex();
    assert.equal((await index.read(entry.href)).kind, "file");
    await rm(directory, { recursive: true });
    await writeFile(directory, "");
    const result = await createFileModuleResolution(index).resolveEntry(
      entry.href,
    );
    assert.equal(result.canonicalId, undefined);
    assert.deepEqual(result.observation?.manifests, [
      { observedUrl: manifest.href, outcome: "unreadable" },
    ]);
  }));

test("descendants of pinned aliases share file and missing observations", () =>
  temporaryTree(async (file) => {
    const real = file("real");
    const entry = file("real/entry.mjs");
    const alias = file("link");
    const target = file("other.mjs");
    await mkdir(real);
    await writeFile(entry, "export const original = true;");
    await writeFile(target, "export const alternate = true;");
    await symlink("real", alias, "dir");

    const index = createPackageIndex();
    assert.equal((await index.probe(alias.href)).kind, "directory");
    const pinned = await index.read(entry.href);
    assert.equal(pinned.kind, "file");
    await rm(entry);
    await symlink(normalize("../other.mjs"), entry, "file");
    const aliased = file("link/entry.mjs");
    assert.deepEqual(await index.read(aliased.href), pinned);

    const missing = file("link/missing.mjs");
    const realMissing = file("real/missing.mjs");
    assert.deepEqual(await index.probe(missing.href), { kind: "missing" });
    await writeFile(realMissing, "");
    assert.deepEqual(await index.probe(realMissing.href), { kind: "missing" });
    assert.equal(
      (await createPackageIndex().probe(realMissing.href)).kind,
      "file",
    );
  }));

test("rejects a pinned alias redirect above an implied lexical directory", () =>
  temporaryTree(async (file) => {
    await mkdir(file("a/sub"), { recursive: true });
    await mkdir(file("b/sub"), { recursive: true });
    const alias = file("link");
    await writeFile(file("a/sub/entry.mjs"), "export {};");
    await symlink("a", alias, "dir");

    const index = createPackageIndex();
    assert.equal((await index.probe(alias.href)).kind, "directory");
    const child = file("link/sub/entry.mjs");
    assert.equal((await index.probe(child.href)).kind, "file");
    await rm(alias);
    await symlink("b", alias, "dir");
    const manifest = file("link/sub/package.json");
    const result = await index.probe(manifest.href);
    assert.equal(result.kind, "io-error");
    assert.match(result.message, /was redirected/u);
  }));

test("checks an equivalent spelling before caching a descendant miss", () =>
  temporaryTree(async (file) => {
    const directory = file("real/sub");
    const alias = file("link");
    const entry = file("real/sub/entry.mjs");
    await mkdir(directory, { recursive: true });
    await writeFile(entry, "export {};");
    await symlink("real", alias, "dir");

    const index = createPackageIndex();
    assert.equal((await index.probe(alias.href)).kind, "directory");
    assert.equal((await index.probe(entry.href)).kind, "file");
    await rm(directory, { recursive: true });

    const manifest = file("link/sub/package.json");
    assert.equal((await index.probe(manifest.href)).kind, "io-error");
    const realManifest = file("real/sub/package.json");
    assert.equal((await index.probe(realManifest.href)).kind, "io-error");
  }));

test("checks an equivalent spelling before caching a found descendant", () =>
  temporaryTree(async (file) => {
    const directory = file("real/sub");
    const alias = file("link");
    const entry = file("entry.mjs");
    await mkdir(file("real"));
    await writeFile(entry, "export {};");
    await symlink("real", alias, "dir");

    const index = createPackageIndex();
    assert.equal((await index.probe(alias.href)).kind, "directory");
    assert.equal((await index.probe(directory.href)).kind, "missing");
    await mkdir(directory);
    await symlink(
      normalize("../../entry.mjs"),
      file("real/sub/entry.mjs"),
      "file",
    );

    const request = file("link/sub/entry.mjs");
    assert.equal((await index.probe(request.href)).kind, "io-error");
    assert.equal((await index.probe(directory.href)).kind, "missing");
  }));

test("a newly observed directory alias links earlier descendants", () =>
  temporaryTree(async (file) => {
    const alias = file("link");
    const real = file("real");
    const descendant = file("link/entry.mjs");
    const realDescendant = file("real/entry.mjs");
    await mkdir(real);
    await symlink("real", alias, "dir");

    const index = createPackageIndex();
    assert.equal((await index.probe(descendant.href)).kind, "missing");
    assert.equal((await index.probe(alias.href)).kind, "directory");
    await writeFile(realDescendant, "export {};");
    assert.equal((await index.probe(realDescendant.href)).kind, "missing");

    const conflict = createPackageIndex();
    await rm(realDescendant);
    assert.equal((await conflict.probe(descendant.href)).kind, "missing");
    await writeFile(realDescendant, "export {};");
    assert.equal((await conflict.probe(realDescendant.href)).kind, "file");
    assert.equal((await conflict.probe(alias.href)).kind, "io-error");
  }));

test("late aliases cannot project a miss onto a known directory", () =>
  temporaryTree(async (file) => {
    const alias = file("link");
    const directory = file("real/sub");
    await mkdir(file("real"));
    await symlink("real", alias, "dir");
    const index = createPackageIndex();
    assert.equal((await index.probe(file("link/sub").href)).kind, "missing");

    await mkdir(directory);
    const child = file("real/sub/entry.mjs");
    await writeFile(child, "export {};");
    assert.equal((await index.probe(child.href)).kind, "file");
    assert.equal((await index.probe(alias.href)).kind, "io-error");
    assert.equal((await index.probe(directory.href)).kind, "directory");
  }));

test("projects late alias descendants through observed nested aliases", () =>
  temporaryTree(async (file) => {
    const alias = file("link");
    const nested = file("real/sub");
    const target = file("store/entry.mjs");
    await mkdir(file("real"));
    await mkdir(file("store"));
    await symlink("real", alias, "dir");
    await symlink(normalize("../store"), nested, "dir");

    const index = createPackageIndex();
    assert.equal((await index.probe(nested.href)).kind, "directory");
    const leaf = file("link/sub/entry.mjs");
    assert.equal((await index.probe(leaf.href)).kind, "missing");
    await writeFile(target, "export {};");
    assert.equal((await index.probe(target.href)).kind, "file");
    assert.equal((await index.probe(alias.href)).kind, "io-error");
    assert.equal((await index.probe(target.href)).kind, "file");
  }));

test("spells real paths as module identities, one for each path", () =>
  temporaryTree(async (file) => {
    // A Windows file name cannot contain a question mark.
    const names = [
      ["a~b.js", "a~b.js"],
      ["a%7Eb.js", "a%257Eb.js"],
      ["a%7eb.js", "a%257eb.js"],
      ["a%257Eb.js", "a%25257Eb.js"],
      ["a b.js", "a%20b.js"],
      ["a%20b.js", "a%2520b.js"],
      ["a#b.js", "a%23b.js"],
      ["\u00e9.js", "%C3%A9.js"],
      ["e\u0301.js", "e%CC%81.js"],
      ["\ud55c.js", "%ED%95%9C.js"],
      ...(platform === "win32" ? [] : [["a?b.js", "a%3Fb.js"] as const]),
    ] as const;
    const host = createNodeHost();
    // A filesystem can treat names that differ in case or normalization as one
    // file, and an index keeps the first contents, so write every file first.
    for (const [name] of names) {
      // eslint-disable-next-line no-await-in-loop -- The last write wins.
      await writeFile(file(name), `export default ${JSON.stringify(name)};`);
    }
    const resolution = createFileModuleResolution(createPackageIndex());
    const seen = new Map<string, string>();
    for (const [name, escaped] of names) {
      // eslint-disable-next-line no-await-in-loop -- Compare each real path.
      const path = await realpath(file(name));
      // eslint-disable-next-line no-await-in-loop -- Compare each real path.
      const canonicalId = await host.canonicalizeFile?.(path);
      assert.ok(canonicalId != null);
      // eslint-disable-next-line no-await-in-loop -- Check each spelling.
      const { canonicalId: resolved } = await resolution.resolver.resolve(
        file("main.js").href,
        {
          byteRange: { end: 1, start: 0 },
          range: {
            end: { column: 2, line: 1 },
            start: { column: 1, line: 1 },
          },
          value: `./${escaped}`,
        },
      );
      assert.equal(resolved, canonicalId);
      // eslint-disable-next-line no-await-in-loop -- Check each spelling.
      const { source } = await resolution.loader.load(canonicalId);
      // eslint-disable-next-line no-await-in-loop -- Check each spelling.
      assert.equal(source?.source, await readFile(path, "utf8"));
      assert.equal(seen.get(canonicalId) ?? path, path);
      seen.set(canonicalId, path);
    }
    assert.equal(seen.size, new Set(seen.values()).size);
    if (platform === "linux") assert.equal(seen.size, names.length);

    // An escape that decodes to the same character names the same file.
    const target = file("a~b.js").href.replace(/%7e/iu, "~");
    for (const url of [
      target,
      file("a~b.js").href,
      target.replace("~", "%7e"),
    ]) {
      // eslint-disable-next-line no-await-in-loop -- Check each spelling.
      const { canonicalId } = await resolution.resolveEntry(url);
      assert.equal(canonicalId, target);
    }
  }));

test("an index serves only hosts that read the filesystem", async () => {
  const host = createNodeHost();
  assert.ok(readsLocalFiles(host));
  assert.ok(readsLocalFiles({ ...host }));
  const replaced = { ...host, readTextFile: async () => "supplied" };
  assert.ok(!readsLocalFiles(replaced));
  const loaded = await createFileModuleLoader(replaced).load("file:///a.js");
  assert.equal(loaded.source?.source, "supplied");
  if ("Deno" in globalThis) assert.ok(readsLocalFiles(createDenoHost()));
});
