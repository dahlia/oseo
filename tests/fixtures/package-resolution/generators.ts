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

import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";

import fc from "fast-check";

import { fileIdentity } from "./node-oracle.ts";
import type { FileTree, Json, Manifest } from "./trees.ts";

/**
 * Generated trees and requests on which ADR 0033 and Node.js agree. What
 * they do not agree on is left out here and tested by itself:
 *
 *  -  the conditions that Node.js activates on its own (`node`,
 *     `node-addons`, and `module-sync`);
 *  -  package names that Node.js reserves for its built-in modules;
 *  -  directories named *node_modules* directly below another one;
 *  -  requests and legacy `main` fields that end in a slash;
 *  -  an empty string as an external target;
 *  -  a dot or *node_modules* segment that a pattern passes to a package
 *     with `exports`;
 *  -  selected files outside their package or below its *node_modules*.
 */
export interface ResolutionCase {
  /** Conditions besides `default`, `import`, and `oseo`. */
  readonly extraConditions: readonly string[];
  readonly requests: readonly CaseRequest[];
  readonly tree: FileTree;
}

/** A request with an importer path relative to the root of the tree. */
export interface CaseRequest {
  /**
   * The specifier itself has a dot or *node_modules* segment. ADR 0033 checks
   * a request before its lookup, and Node.js once a pattern substitutes it,
   * so the reasons for refusing it differ.
   */
  readonly hasInvalidSegment?: true;
  readonly importer: string;
  readonly specifier: string;
}

/** The canonical URL of a path below a tree's root. */
export function treeUrl(root: string, path: string): string {
  return fileIdentity(pathToFileURL(join(root, path)).href);
}

const manifestText = (manifest: Json): string => JSON.stringify(manifest);

/** Conditions that Node.js never activates without being told to. */
const optionalConditions = ["browser", "custom", "production"] as const;
const conditionKeys = [
  "oseo",
  "import",
  "default",
  "require",
  "deno",
  "types",
  ...optionalConditions,
] as const;

/** Targets that both resolvers accept. Some name no file, or a directory. */
const localTargets = [
  "./a.js",
  "./b.mjs",
  "./lib/a.js",
  "./lib/%61.js",
  "./lib/a.js?query#hash",
  "./lib//a.js",
  "./lib\\a.js",
  "./c.cjs",
  "./data.json",
  "./missing.js",
  "./lib",
  "./lib/",
  "./",
] as const;
const patternTargets = [
  "./*",
  "./lib/*",
  "./lib/*.js",
  "./lib//*.js",
  "./*/a.js",
  "./*/*.js",
] as const;
/** Targets that Node.js rejects, some of them only once selected. */
const invalidTargets = [
  ".",
  // In `imports`, this names a package that no tree has.
  "absent-fixture/lib.js",
  "/a.js",
  "../dep/a.js",
  "./../dep/a.js",
  "./lib/../a.js",
  "./lib/./a.js",
  "./%2e%2E/dep/a.js",
  "./node_modules/a.js",
  "./%6eode_modules/a.js",
  "./lib/NODE_MODULES/a.js",
  "./lib%2fa.js",
  "./lib%5Ca.js",
  "file:///a.js",
  "node:fs",
] as const;

/** Conditional and array targets around the given strings. */
function targetArbitrary(strings: fc.Arbitrary<Json>): fc.Arbitrary<Json> {
  const { target } = fc.letrec<{ readonly target: Json }>((tie) => ({
    target: fc.oneof(
      { depthSize: "small", maxDepth: 4, withCrossShrink: true },
      { arbitrary: strings, weight: 12 },
      { arbitrary: fc.constant(null), weight: 1 },
      { arbitrary: fc.constantFrom(false, 7), weight: 1 },
      {
        arbitrary: fc.array(tie("target"), { maxLength: 4 }),
        weight: 3,
      },
      {
        arbitrary: fc
          .uniqueArray(
            fc.tuple(
              fc.oneof(
                { arbitrary: fc.constantFrom(...conditionKeys), weight: 24 },
                // An array index is refused, and "01" is not one.
                { arbitrary: fc.constantFrom("0", "01"), weight: 1 },
              ),
              tie("target"),
            ),
            { maxLength: 4, selector: ([key]) => key },
          )
          .map((entries) => Object.fromEntries(entries)),
        weight: 4,
      },
    ),
  }));
  return target;
}

const exportStrings: fc.Arbitrary<Json> = fc.oneof(
  { arbitrary: fc.constantFrom<Json[]>(...localTargets), weight: 5 },
  { arbitrary: fc.constantFrom<Json[]>(...patternTargets), weight: 4 },
  { arbitrary: fc.constantFrom<Json[]>(...invalidTargets), weight: 2 },
);

const subpathKeys = [
  ".",
  "./a",
  "./a.js",
  "./f/a",
  "./*",
  "./f/*",
  "./f/*.js",
  "./f/a*",
  "./f/*/a.js",
  "./f/*a*",
  "./f/",
] as const;

/** A map from keys to targets, in generated key order. */
function mapArbitrary(
  keys: readonly string[],
  target: fc.Arbitrary<Json>,
): fc.Arbitrary<Manifest> {
  return fc
    .uniqueArray(fc.tuple(fc.constantFrom(...keys), target), {
      maxLength: 6,
      minLength: 1,
      selector: ([key]) => key,
    })
    .map((entries) => Object.fromEntries(entries));
}

const exportsArbitrary: fc.Arbitrary<Json> = fc.oneof(
  {
    arbitrary: mapArbitrary(subpathKeys, targetArbitrary(exportStrings)),
    weight: 5,
  },
  {
    // The root shorthand: an array or a condition object. Node.js ignores a
    // top-level number or boolean, so those stay inside an array.
    arbitrary: targetArbitrary(exportStrings).map((value) =>
      value !== null && typeof value === "object" ? value : [value],
    ),
    weight: 2,
  },
  { arbitrary: exportStrings, weight: 1 },
  {
    arbitrary: fc
      .tuple(exportStrings, exportStrings)
      .map(([first, second]) => ({ "./a": first, import: second })),
    weight: 1,
  },
);

/** Subpaths that reach every generated key, or none. */
const subpaths = [
  "",
  "/a",
  "/a.js",
  "/b.mjs",
  "/f/a",
  "/f/a.js",
  "/f/ab",
  "/f/lib/a.js",
  "/f//a.js",
  "/f/lib",
  "/lib/a.js?query",
  "/f/../a.js",
  "/unknown",
] as const;

/** Describe a request, noting a segment that no request may contain. */
function caseRequest(importer: string, specifier: string): CaseRequest {
  return {
    importer,
    specifier,
    ...(/\/(?:\.\.|node_modules)\//u.test(specifier)
      ? { hasInvalidSegment: true }
      : null),
  };
}

const packageFiles: Readonly<Record<string, string>> = {
  "a.js": "",
  "b.mjs": "",
  "c.cjs": "",
  "data.json": "0",
  "lib/a.js": "",
  "lib/ab.js": "",
};

const inDirectory = (
  directory: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [
      posix.join(directory, path),
      text,
    ]),
  );

const extraConditionsArbitrary: fc.Arbitrary<readonly string[]> = fc.subarray([
  ...optionalConditions,
]);

/** A scope at the root keeps manifests above the tree out of every lookup. */
const rootManifest = { "package.json": "{}" } as const;

/** One package with a generated `exports` map, requested from its project. */
export const exportsCase: fc.Arbitrary<ResolutionCase> = fc
  .record({
    exports: exportsArbitrary,
    extraConditions: extraConditionsArbitrary,
  })
  .map(({ exports, extraConditions }) => ({
    extraConditions,
    requests: subpaths.map((subpath) =>
      caseRequest("main.mjs", `dep${subpath}`),
    ),
    tree: {
      files: {
        ...rootManifest,
        "main.mjs": "",
        ...inDirectory("node_modules/dep", {
          ...packageFiles,
          "package.json": manifestText({ name: "dep", exports }),
        }),
      },
    },
  }));

const importKeys = [
  "#a",
  "#a.js",
  "#a/*",
  "#a/*.js",
  "#a/b*",
  "#/*",
  "#f/a",
  "#f/*",
  "#f/*a*",
] as const;
const importRequests = [
  "#",
  "#a",
  "#a.js",
  "#a/a",
  "#a/a.js",
  "#a/b",
  "#a/",
  "#/a.js",
  "#/lib/a.js",
  "#f/a",
  "#f/lib",
  "#f//a",
  "#f/../a",
  "#a/node_modules/a.js",
  "#unknown",
] as const;
/** Bare targets. Only an invalid target in `dep` permits array fallback. */
const externalTargets = [
  "dep",
  "dep/a",
  "dep/f/a.js",
  "dep/f/*",
  "dep/unknown",
  "@scope/plain",
  "@scope/plain/a.js",
  "@scope/plain/*",
  "absent-fixture",
  "absent-fixture/a.js",
  "owner",
  "owner/a",
  // None of these is a package name, which ends the whole request.
  "@scope",
  ".hidden",
  "%61bsent",
] as const;

/** The target that passes its capture to a package with `exports`. */
const forwardingTarget = JSON.stringify("dep/f/*");

/** A package whose `imports` lead to its own files and to dependencies. */
export const importsCase: fc.Arbitrary<ResolutionCase> = fc
  .record({
    dependencyExports: exportsArbitrary,
    extraConditions: extraConditionsArbitrary,
    imports: mapArbitrary(
      importKeys,
      targetArbitrary(
        fc.oneof(
          { arbitrary: exportStrings, weight: 3 },
          { arbitrary: fc.constantFrom<Json[]>(...externalTargets), weight: 4 },
        ),
      ),
    ),
    // With `exports`, a bare target can name the declaring package itself.
    ownExports: fc.option(exportsArbitrary, { nil: undefined }),
  })
  .map(({ dependencyExports, extraConditions, imports, ownExports }) => {
    const owner = "node_modules/owner";
    const isForwarding = JSON.stringify(imports).includes(forwardingTarget);
    return {
      extraConditions,
      requests: importRequests
        // Dependencies are found from the manifest, not from this directory.
        .map((specifier) => caseRequest(`${owner}/lib/a.js`, specifier))
        .filter(({ hasInvalidSegment }) => !hasInvalidSegment || !isForwarding),
      tree: {
        files: {
          ...rootManifest,
          ...inDirectory(owner, {
            ...packageFiles,
            "package.json": manifestText({
              name: "owner",
              ...(ownExports === undefined ? null : { exports: ownExports }),
              imports,
            }),
          }),
          ...inDirectory(`${owner}/lib/node_modules/absent-fixture`, {
            "a.js": "",
          }),
          ...inDirectory("node_modules/dep", {
            ...packageFiles,
            "package.json": manifestText({
              name: "dep",
              exports: dependencyExports,
            }),
          }),
          ...inDirectory("node_modules/@scope/plain", {
            ...packageFiles,
            "package.json": manifestText({
              name: "@scope/plain",
              main: "./lib/a.js",
            }),
          }),
        },
      },
    };
  });

/** Not every tree has each of these, so none may exist above the tree. */
const installNames = ["one-fixture", "two-fixture", "@scope/three"] as const;

interface GeneratedPackage {
  readonly children: readonly (readonly [string, GeneratedPackage])[];
  readonly files: readonly string[];
  /** Installed as a link into a store, as pnpm does. */
  readonly linked: boolean;
  /** Absent for a directory without a *package.json*. */
  readonly manifest: ((name: string) => Manifest) | undefined;
}

const legacyMains: readonly Json[] = [
  "lib",
  "./lib",
  "lib/index.js",
  "index",
  "deep.mjs",
  "data",
  "missing",
  "",
  ".",
  7,
];

const manifestArbitrary: fc.Arbitrary<(name: string) => Manifest> = fc
  .record(
    {
      exports: fc.constantFrom<Json[]>(
        null,
        "./deep.mjs",
        { ".": "./index.js", "./deep.mjs": "./deep.mjs" },
        { "./deep.mjs": null, "./*": "./*" },
      ),
      main: fc.constantFrom(...legacyMains),
      type: fc.constantFrom<Json[]>("module", "commonjs", "other"),
      version: fc.constantFrom("1.0.0", "2.0.0"),
    },
    { requiredKeys: [] },
  )
  .chain((fields) =>
    // A manifest can claim any name. Only self-reference reads it.
    fc
      .constantFrom(undefined, undefined, ...installNames)
      .map((claimed) => (name: string): Manifest => ({
        name: claimed ?? name,
        ...fields,
      })),
  );

const { installed } = fc.letrec<{ readonly installed: GeneratedPackage }>(
  (tie) => ({
    installed: fc.record({
      children: fc.oneof(
        { maxDepth: 2, withCrossShrink: true },
        fc.constant([]),
        fc.uniqueArray(
          fc.tuple(fc.constantFrom(...installNames), tie("installed")),
          { maxLength: 2, selector: ([name]) => name },
        ),
      ),
      files: fc.subarray([
        "index.js",
        "index.json",
        "index.node",
        "lib.js",
        "lib.json",
        "lib/index.js",
        "lib/index.json",
        "data.json",
        "data.node",
        "sub/package.json",
      ]),
      linked: fc.boolean(),
      manifest: fc.option(manifestArbitrary, { freq: 5, nil: undefined }),
    }),
  }),
);

/**
 * Nested and linked copies of a few names, each requesting all of them. The
 * manifests cover the legacy entry probes, formats, and self-reference.
 */
export const installCase: fc.Arbitrary<ResolutionCase> = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...installNames), installed), {
    maxLength: 3,
    minLength: 1,
    selector: ([name]) => name,
  })
  .map((packages) => {
    const files: Record<string, string> = {
      ...rootManifest,
      "main.mjs": "",
    };
    const links: Record<string, string> = {};
    const importers = ["main.mjs"];
    let stored = 0;
    const install = (
      parent: string,
      name: string,
      { children, linked, manifest, ...rest }: GeneratedPackage,
    ): void => {
      const path = posix.join(parent, "node_modules", name);
      let directory = path;
      if (linked) {
        directory = `node_modules/.store/${stored}/node_modules/${name}`;
        stored += 1;
        links[path] = posix.relative(posix.dirname(path), directory);
      }
      for (const file of ["deep.mjs", "old.cjs", "sub/x.js", ...rest.files]) {
        files[posix.join(directory, file)] =
          file === "sub/package.json"
            ? manifestText({ type: "module" })
            : file.endsWith(".json")
              ? "0"
              : "";
      }
      if (manifest != null) {
        files[posix.join(directory, "package.json")] = manifestText(
          manifest(name),
        );
      }
      importers.push(posix.join(directory, "sub/x.js"));
      for (const [child, value] of children) install(directory, child, value);
    };
    for (const [name, value] of packages) install("", name, value);
    return {
      extraConditions: [],
      requests: importers.flatMap((importer) =>
        installNames.flatMap((name) =>
          ["", "/deep.mjs", "/old.cjs", "/sub/x.js", "/lib", "/missing.js"].map(
            (subpath) => ({ importer, specifier: `${name}${subpath}` }),
          ),
        ),
      ),
      tree: { files, links },
    };
  });
