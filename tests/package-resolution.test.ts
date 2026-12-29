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

/* eslint-disable no-await-in-loop -- Builds and mutations must be ordered. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { rm, symlink, writeFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  targetForExecutionHost,
  type ModuleResolutionTrace,
} from "../packages/compiler/src/index.ts";
import {
  build,
  hosts,
  reproducible,
  type Build,
  type BuildOptions,
} from "./fixtures/package-resolution/build.ts";
import { treeUrl } from "./fixtures/package-resolution/generators.ts";
import {
  hostFailure,
  openResolver,
  resolveSpecifier,
  type HostResolution,
} from "./fixtures/package-resolution/host-resolver.ts";
import { diamond } from "./fixtures/package-resolution/installation.ts";
import {
  adrConditions,
  oracleOutcome,
  withNodeOracle,
  type NodeOracle,
  type ResolutionFailure,
  type ResolutionOutcome,
} from "./fixtures/package-resolution/node-oracle.ts";
import {
  layOut,
  withTree,
  type FileTree,
  type Json,
  type LayoutName,
} from "./fixtures/package-resolution/trees.ts";

const skipFfi =
  targetForExecutionHost(hosts[0]!.executionHost!) == null
    ? "requires a supported native host"
    : false;

/** Build on every compiler host of this process, which must agree. */
async function observe(entry: string, options?: BuildOptions): Promise<Build> {
  const builds: Build[] = [];
  for (const host of hosts) {
    builds.push(await build(entry, { ...options, host }));
  }
  assert.equal(new Set(builds.map(reproducible)).size, 1);
  return builds[0]!;
}

/** A path below the root, or an ID that is not below it. */
function local(root: string, id: string): string;
function local(root: string, id: string | undefined): string | undefined;
function local(root: string, id: string | undefined): string | undefined {
  const base = `${treeUrl(root, ".")}/`;
  return id?.startsWith(base) === true ? id.slice(base.length) : id;
}

/** Each request as its importer, its specifier, and the file it reached. */
const requests = (root: string, trace: ModuleResolutionTrace) =>
  trace.requests.map(({ canonicalId, referrer, specifier }) => [
    local(root, referrer.id),
    specifier,
    local(root, canonicalId),
  ]);

/** The package directories that visited modules belong to, without repeats. */
function instances(
  root: string,
  trace: ModuleResolutionTrace,
  name: string,
): readonly string[] {
  return trace.packages
    .filter((candidate) => candidate.name === name)
    .map(({ rootUrl }) => local(root, rootUrl)!.replace(/\/$/u, ""))
    .toSorted();
}

/** Facts about each visited module, independent of discovery order. */
function moduleFacts(trace: ModuleResolutionTrace) {
  return trace.visits
    .map((visit) => ({
      format: visit.format,
      id: visit.canonicalId,
      outcome: visit.outcome,
      package: trace.packages[visit.package ?? -1]?.rootUrl,
      requests: trace.requests
        .filter(({ referrer }) => referrer.id === visit.canonicalId)
        .map((request) => [
          request.specifier,
          request.canonicalId,
          request.format,
        ]),
      scope: visit.scope?.url,
    }))
    .toSorted((left, right) => (left.id < right.id ? -1 : 1));
}

/** Check every file request of a trace against the pinned resolver. */
async function assertNodeAgrees(
  oracle: NodeOracle,
  trace: ModuleResolutionTrace,
): Promise<void> {
  const conditions = adrConditions();
  assert.deepEqual(trace.conditions.active, conditions);
  const answers = await oracle.resolve(
    trace.requests.map(({ referrer, specifier }) => ({
      conditions,
      importer: referrer.id,
      specifier,
    })),
  );
  for (const [index, request] of trace.requests.entries()) {
    const failure = trace.failures.find((value) => value.request === index);
    assert.deepEqual(
      request.canonicalId == null
        ? hostFailure(failure?.diagnostic)
        : { file: request.canonicalId },
      oracleOutcome(answers[index]!),
      `${request.specifier} from ${request.referrer.id}`,
    );
  }
}

const manifest = (fields: { readonly [name: string]: Json }): string =>
  JSON.stringify(fields);
const esm = (name: string, fields = {}): string =>
  manifest({ name, version: "1.0.0", type: "module", ...fields });
const project = esm("app");

/** Where each layout puts the copies that `diamond` asks for. */
const layouts = {
  "npm-hoisted": {
    pluginHosts: ["node_modules/host", "node_modules/host"],
    plugins: ["node_modules/plugin"],
    secondShared: [
      "node_modules/alias",
      "node_modules/right/node_modules/shared-fixture",
    ],
  },
  "npm-nested": {
    pluginHosts: [
      "node_modules/left/node_modules/host",
      "node_modules/right/node_modules/host",
    ],
    plugins: [
      "node_modules/left/node_modules/plugin",
      "node_modules/right/node_modules/plugin",
    ],
    secondShared: [
      "node_modules/alias",
      "node_modules/right/node_modules/shared-fixture",
    ],
  },
  pnpm: {
    pluginHosts: [
      "node_modules/.pnpm/host@1.0.0/node_modules/host",
      "node_modules/.pnpm/host@2.0.0/node_modules/host",
    ],
    plugins: [
      "node_modules/.pnpm/plugin@1.0.0_host@1.0.0/node_modules/plugin",
      "node_modules/.pnpm/plugin@1.0.0_host@2.0.0/node_modules/plugin",
    ],
    // The alias and the dependency of `right` are links to one directory.
    secondShared: [
      "node_modules/.pnpm/shared-fixture@2.0.0/node_modules/shared-fixture",
    ],
  },
} satisfies Readonly<
  Record<
    LayoutName,
    {
      /** The `host` that each side's `plugin` sees, which npm may share. */
      readonly pluginHosts: readonly [string, string];
      readonly plugins: readonly string[];
      readonly secondShared: readonly string[];
    }
  >
>;

for (const layout of ["npm-hoisted", "npm-nested", "pnpm"] as const) {
  test(`a ${layout} install keeps its package instances`, async () => {
    const expected = layouts[layout];
    await withTree(layOut(diamond, layout), async (root) => {
      const { exitStatus, stderr, trace } = await observe(
        join(root, "main.js"),
      );
      assert.equal(exitStatus, 0, stderr);
      await withNodeOracle((oracle) => assertNodeAgrees(oracle, trace));

      const reached = new Map(
        requests(root, trace).map(([from, specifier, to]) => [
          `${from} ${specifier}`,
          to,
        ]),
      );
      for (const [index, side] of ["left", "right"].entries()) {
        const from = reached.get(`main.js ${side}`);
        const plugin = reached.get(`${from} plugin`);
        assert.equal(
          reached.get(`${plugin} host`),
          `${expected.pluginHosts[index]}/index.js`,
        );
      }
      assert.deepEqual(instances(root, trace, "plugin"), expected.plugins);
      const second = trace.packages
        .filter(
          ({ name, version }) =>
            name === "shared-fixture" && version === "2.0.0",
        )
        .map(({ rootUrl }) => local(root, rootUrl)!.replace(/\/$/u, ""));
      assert.deepEqual(second.toSorted(), expected.secondShared);

      // The written alias is kept beside the name in the manifest.
      const alias = trace.requests.find(
        ({ specifier }) => specifier === "alias",
      );
      assert.equal(alias?.requestedPackage, "alias");
      assert.equal(
        trace.packages[alias?.package ?? -1]?.name,
        "shared-fixture",
      );
      const scoped = trace.requests.find(({ specifier }) =>
        specifier.startsWith("@scope/"),
      );
      assert.equal(scoped?.requestedPackage, "@scope/util");
      assert.deepEqual(
        scoped?.selection?.map(({ key, map, path }) => ({ key, map, path })),
        [{ key: ".", map: "exports", path: [] }],
      );
      // One module, and one evaluation, for each real path.
      const visited = trace.visits.map(({ canonicalId }) => canonicalId);
      assert.equal(new Set(visited).size, visited.length);
    });
  });
}

test("a transitive dependency is visible only from its real path", async () => {
  const tree = layOut(diamond, "pnpm");
  const store = "node_modules/.pnpm";
  const files = {
    ...tree.files,
    "main.js": 'import "left";\nimport "shared-fixture";\n',
  };
  await withTree({ ...tree, files }, async (root) => {
    const { exitStatus, trace } = await observe(join(root, "main.js"));
    assert.equal(exitStatus, 1);
    await withNodeOracle((oracle) => assertNodeAgrees(oracle, trace));
    const shared = trace.requests.filter(
      ({ specifier }) => specifier === "shared-fixture",
    );
    assert.deepEqual(
      shared.map(({ canonicalId, referrer }) => [
        local(root, referrer.id),
        local(root, canonicalId),
      ]),
      [
        ["main.js", undefined],
        [
          `${store}/left@1.0.0/node_modules/left/index.js`,
          `${store}/shared-fixture@1.0.0/node_modules/shared-fixture/index.js`,
        ],
      ],
    );
    assert.equal(trace.failures.length, 1);
    const provenance = trace.failures[0]?.diagnostic.packageProvenance;
    assert.equal(provenance?.classification.category, "resolution");
    assert.equal(provenance?.package?.requestedName, "shared-fixture");
    // Facts that the lookup could not establish are left out.
    assert.equal(provenance?.package?.version, undefined);
    assert.equal(provenance?.package?.rootUrl, undefined);
  });
});

const workspaceImports = {
  direct: 'import "./packages/lib/entry.mjs";\n',
  bare: 'import "lib/entry.mjs";\n',
};

/**
 * Build a linked workspace by path and by name, in each order. All requests of
 * a module resolve before the first target is visited, so two requests in one
 * entry establish the package before the workspace's own requests. The third
 * build visits the workspace first, and finds the package from another module.
 */
async function eachOrder(
  files: Readonly<Record<string, string>>,
  check: (builds: readonly Build[], root: string) => Promise<void>,
): Promise<void> {
  const { bare, direct } = workspaceImports;
  const tree: FileTree = {
    files: {
      "bare-first.mjs": bare + direct,
      "consumer.mjs": bare,
      "direct-first.mjs": direct + bare,
      "late.mjs": `${direct}import "./consumer.mjs";\n`,
      "package.json": project,
      ...files,
    },
    links: { "node_modules/lib": "../packages/lib" },
  };
  await withTree(tree, async (root) => {
    await check(
      [
        await observe(join(root, "direct-first.mjs")),
        await observe(join(root, "bare-first.mjs")),
        await observe(join(root, "late.mjs")),
      ],
      root,
    );
  });
}

test("a workspace package is one instance in each order", async () => {
  await eachOrder(
    {
      "packages/lib/entry.mjs":
        'import "#own";\nimport "dependency";\nimport "lib/own.js";\n',
      "packages/lib/own.js": "export {};\n",
      "packages/lib/package.json": esm("lib", {
        exports: { "./*": "./*" },
        imports: { "#own": "./own.js" },
      }),
      "packages/lib/node_modules/dependency/index.js": "export {};\n",
      "packages/lib/node_modules/dependency/package.json": esm("dependency"),
    },
    async (builds, root) => {
      await withNodeOracle(async (oracle) => {
        for (const { exitStatus, stderr, trace } of builds) {
          assert.equal(exitStatus, 0, stderr);
          await assertNodeAgrees(oracle, trace);
          assert.deepEqual(instances(root, trace, "lib"), ["packages/lib"]);
        }
      });
      const late = builds.at(-1)!.trace.requests;
      assert.deepEqual(
        late.map(({ specifier }) => specifier),
        [
          "./packages/lib/entry.mjs",
          "./consumer.mjs",
          "#own",
          "dependency",
          "lib/own.js",
          "lib/entry.mjs",
        ],
      );
      const [direct, ...others] = builds.map(({ trace }) =>
        moduleFacts(trace).filter(({ id }) =>
          local(root, id).startsWith("packages/"),
        ),
      );
      assert.equal(direct?.length, 3);
      for (const other of others) assert.deepEqual(other, direct);
    },
  );
});

test("conflicting views of a workspace fail in each order", async () => {
  const cases = {
    // By path this file is a module. In an installed package without a type
    // it is CommonJS.
    "no type": {
      "packages/lib/entry.mjs": 'import "./value.js";\n',
      "packages/lib/package.json": manifest({ name: "lib", version: "1.0.0" }),
      "packages/lib/value.js": "export {};\n",
    },
    // By path the project's manifest is the scope. It cannot supply the
    // scope that an installed package lacks.
    "no manifest": {
      "own.js": "export {};\n",
      "package.json": esm("app", { imports: { "#own": "./own.js" } }),
      "packages/lib/entry.mjs": 'import "#own";\n',
    },
  } satisfies Readonly<Record<string, Readonly<Record<string, string>>>>;
  for (const [name, files] of Object.entries(cases)) {
    await eachOrder(files, async (builds) => {
      for (const { exitStatus, trace } of builds) {
        assert.equal(exitStatus, 1, name);
        assert.notEqual(trace.failures.length, 0, name);
      }
      // Here the first view was already in use when the package was found.
      const [late] = builds.at(-1)!.trace.failures;
      assert.equal(
        late?.diagnostic.packageProvenance?.classification.reason,
        "conflicting-package",
        name,
      );
    });
  }
});

test("a link cannot claim files of a package below it", async () => {
  // The outer package reaches a file that the child package owns.
  const child = 'import "child";\n';
  const outer = 'import "outer/child/other.js";\n';
  for (const source of [child + outer, outer + child]) {
    const tree: FileTree = {
      files: {
        "main.js": source,
        "package.json": project,
        "packages/outer/child/index.js": "export {};\n",
        "packages/outer/child/other.js": "export {};\n",
        "packages/outer/child/package.json": esm("child"),
        "packages/outer/package.json": esm("outer"),
      },
      links: {
        "node_modules/child": "../packages/outer/child",
        "node_modules/outer": "../packages/outer",
      },
    };
    await withTree(tree, async (root) => {
      const { exitStatus, trace } = await observe(join(root, "main.js"));
      assert.equal(exitStatus, 1, source);
      assert.deepEqual(
        trace.failures.map(
          ({ diagnostic }) =>
            diagnostic.packageProvenance?.classification.reason,
        ),
        ["conflicting-package"],
        source,
      );
    });
  }
});

test("a workspace without a manifest takes no scope from above", async () => {
  await eachOrder(
    { "packages/lib/entry.mjs": "export {};\n" },
    async (builds, root) => {
      for (const { exitStatus, trace } of builds) {
        // By path the project's manifest is the scope, and by name there is
        // none. A build may refuse the two views, or settle on the package.
        if (exitStatus !== 0) {
          assert.notEqual(trace.failures.length, 0);
          continue;
        }
        const entry = moduleFacts(trace).find(({ id }) =>
          id.endsWith("/packages/lib/entry.mjs"),
        );
        assert.equal(entry?.scope, undefined);
        assert.equal(local(root, entry?.package), "packages/lib/");
      }
    },
  );
});

test("self-reference follows the package's own exports", async () => {
  const own = "node_modules/self";
  const nested = `${own}/node_modules/self`;
  const cases: readonly (readonly [string, object, string | undefined])[] = [
    ["matching", { exports: { "./*": "./*" } }, `${own}/value.js`],
    ["blocked", { exports: { "./value.js": null } }, undefined],
    ["unexported", { exports: { ".": "./value.js" } }, undefined],
    ["absent", {}, `${nested}/value.js`],
    ["null", { exports: null }, `${nested}/value.js`],
  ];
  await withNodeOracle(async (oracle) => {
    for (const [name, fields, expected] of cases) {
      const tree: FileTree = {
        files: {
          "main.js": `import "./${own}/lib/user.js";\n`,
          "package.json": project,
          [`${own}/lib/user.js`]: 'import "self/value.js";\n',
          [`${own}/package.json`]: esm("self", fields),
          [`${own}/value.js`]: "export {};\n",
          [`${nested}/package.json`]: esm("self", { version: "2.0.0" }),
          [`${nested}/value.js`]: "export {};\n",
        },
      };
      await withTree(tree, async (root) => {
        const { exitStatus, trace } = await observe(join(root, "main.js"));
        await assertNodeAgrees(oracle, trace);
        assert.equal(exitStatus, expected == null ? 1 : 0, name);
        const request = trace.requests.find(({ specifier }) =>
          specifier.startsWith("self/"),
        );
        assert.equal(local(root, request?.canonicalId), expected, name);
      });
    }
  });
});

test("a failing nearest copy is not replaced by a higher one", async () => {
  const higher = {
    "node_modules/dep/index.js": "export {};\n",
    "node_modules/dep/package.json": esm("dep", { exports: "./index.js" }),
  };
  const near = "node_modules/user/node_modules/dep";
  const cases = {
    blocked: {
      [`${near}/package.json`]: esm("dep", { exports: { ".": null } }),
    },
    empty: { [`${near}/readme.txt`]: "" },
    malformed: { [`${near}/package.json`]: "{" },
    "missing file": {
      [`${near}/package.json`]: esm("dep", {
        exports: ["./gone.js", "./a.js"],
      }),
      [`${near}/a.js`]: "export {};\n",
    },
  } satisfies Readonly<Record<string, Readonly<Record<string, string>>>>;
  await withNodeOracle(async (oracle) => {
    for (const [name, files] of Object.entries(cases)) {
      const tree: FileTree = {
        files: {
          ...higher,
          ...files,
          "main.js": 'import "dep";\nimport "user";\n',
          "node_modules/user/index.js": 'import "dep";\n',
          "node_modules/user/package.json": esm("user"),
          "package.json": project,
        },
      };
      await withTree(tree, async (root) => {
        const { exitStatus, trace } = await observe(join(root, "main.js"));
        await assertNodeAgrees(oracle, trace);
        assert.equal(exitStatus, 1, name);
        assert.deepEqual(
          requests(root, trace),
          [
            ["main.js", "dep", "node_modules/dep/index.js"],
            ["main.js", "user", "node_modules/user/index.js"],
            ["node_modules/user/index.js", "dep", undefined],
          ],
          name,
        );
      });
    }
  });
});

test("a package cannot select files outside itself", async () => {
  // Node.js follows each of these links. ADR 0033 refuses the real target.
  const dep = "node_modules/dep";
  await withTree(
    {
      files: {
        [`${dep}/index.js`]: "export {};\n",
        [`${dep}/node_modules/inner/index.mjs`]: "export {};\n",
        [`${dep}/package.json`]: esm("dep", { exports: { "./*": "./*" } }),
        "main.js": "",
        "outside.js": "export {};\n",
        "package.json": project,
      },
      links: {
        [`${dep}/escape.js`]: "../../outside.js",
        [`${dep}/inner.mjs`]: "node_modules/inner/index.mjs",
        [`${dep}/same.js`]: "index.js",
      },
    },
    async (root) => {
      const main = join(root, "main.js");
      await withNodeOracle(async (oracle) => {
        for (const [file, target] of [
          ["escape.js", "outside.js"],
          ["inner.mjs", `${dep}/node_modules/inner/index.mjs`],
        ] as const) {
          await writeFile(main, `import "dep/${file}";\n`);
          const { exitStatus, trace } = await observe(main);
          assert.equal(exitStatus, 1, file);
          assert.equal(trace.requests[0]?.canonicalId, undefined);
          assert.equal(
            local(root, trace.requests[0]?.selectedUrl),
            `${dep}/${file}`,
          );
          const provenance = trace.failures[0]?.diagnostic.packageProvenance;
          assert.equal(provenance?.package?.name, "dep");
          assert.equal(provenance.classification.reason, "outside-package");
          const [answer] = await oracle.resolve([
            {
              conditions: adrConditions(),
              importer: treeUrl(root, "main.js"),
              specifier: `dep/${file}`,
            },
          ]);
          assert.deepEqual(oracleOutcome(answer!), {
            file: treeUrl(root, target),
          });
        }
      });
      await writeFile(main, 'import "dep/same.js";\nimport "dep/index.js";\n');
      const { exitStatus, stderr, trace } = await observe(main);
      assert.equal(exitStatus, 0, stderr);
      assert.equal(trace.visits.length, 2);
    },
  );
});

test("literal import() finds packages without evaluating them", async () => {
  const tree: FileTree = {
    files: {
      "module.mjs": 'import("dep");\n',
      "script.js": 'import("dep");\n',
      "shared.mjs": 'import "dep";\nimport("dep");\n',
      "missing.js": 'import("absent-fixture");\n',
      "node_modules/dep/index.js": "export {};\n",
      "node_modules/dep/package.json": esm("dep", { exports: "./index.js" }),
      "package.json": "{}",
    },
  };
  await withTree(tree, async (root) => {
    const target = "node_modules/dep/index.js";
    for (const [entry, kind, edges] of [
      ["module.mjs", "module", ["discovery"]],
      ["script.js", "script", ["discovery"]],
      ["shared.mjs", "module", ["evaluation", "discovery"]],
    ] as const) {
      const { exitStatus, stderr, trace } = await observe(join(root, entry));
      assert.equal(exitStatus, 0, stderr);
      assert.deepEqual(
        trace.requests.map(({ edgeKind }) => edgeKind),
        edges,
      );
      for (const request of trace.requests) {
        assert.equal(request.referrer.kind, kind);
        assert.equal(local(root, request.canonicalId), target);
        assert.equal(trace.packages[request.package ?? -1]?.name, "dep");
      }
      // The static and the dynamic request share one instance.
      assert.equal(
        trace.visits.filter(({ canonicalId }) => canonicalId.endsWith(target))
          .length,
        1,
      );
    }
    const { exitStatus, trace } = await observe(join(root, "missing.js"));
    assert.equal(exitStatus, 1);
    const provenance = trace.failures[0]?.diagnostic.packageProvenance;
    assert.equal(provenance?.importerChain?.at(-1)?.edgeKind, "discovery");
    assert.equal(provenance?.importerChain?.at(-1)?.referrer.kind, "script");
  });
});

/** The audited shape of `markdown-it` 15.0.3 and its CommonJS dependency. */
const commonJsDependency: FileTree = {
  files: {
    "main.js": 'import "markdown-it";\n',
    "node_modules/markdown-it/dist/markdown-it.mjs":
      'import punycode from "punycode.js";\nexport default punycode;\n',
    "node_modules/markdown-it/package.json": manifest({
      name: "markdown-it",
      version: "15.0.3",
      exports: {
        ".": {
          import: "./dist/markdown-it.mjs",
          require: "./dist/index.cjs.js",
        },
      },
    }),
    "node_modules/punycode.js/package.json": manifest({
      name: "punycode.js",
      version: "2.3.1",
      main: "punycode.js",
      module: "punycode.es6.js",
    }),
    "node_modules/punycode.js/punycode.es6.js": "export default {};\n",
    "node_modules/punycode.js/punycode.js": "module.exports = {};\n",
    "package.json": project,
  },
};

test("a CommonJS dependency is reported with its importers", async () => {
  await withTree(commonJsDependency, async (root) => {
    const { exitStatus, stderr, trace } = await observe(join(root, "main.js"));
    assert.equal(exitStatus, 1);
    assert.match(stderr, /punycode\.js/u);
    assert.equal(trace.failures.length, 1);
    const provenance = trace.failures[0]!.diagnostic.packageProvenance;
    assert.deepEqual(provenance?.classification, {
      category: "format",
      reason: "commonjs-entry",
    });
    assert.equal(provenance?.package?.name, "punycode.js");
    assert.equal(provenance?.package?.version, "2.3.1");
    assert.equal(provenance?.importerPackage?.name, "markdown-it");
    assert.deepEqual(
      provenance?.importerChain?.map(({ referrer, specifier }) => [
        local(root, referrer.id),
        specifier,
      ]),
      [
        ["main.js", "markdown-it"],
        ["node_modules/markdown-it/dist/markdown-it.mjs", "punycode.js"],
      ],
    );
    const [first, second] = trace.requests;
    assert.deepEqual(first?.selection?.[0]?.path, ["import"]);
    // `main` selects the CommonJS file, and `module` selects nothing.
    assert.match(second?.selectedUrl ?? "", /\/punycode\.js\/punycode\.js$/u);
    assert.equal(second?.format, "commonjs");
  });
});

test("an edit between builds changes the trace", async () => {
  const dep = "node_modules/dep";
  await withTree(
    {
      files: {
        [`${dep}/a.js`]: "export {};\n",
        [`${dep}/b.js`]: "export {};\n",
        [`${dep}/package.json`]: esm("dep", { exports: "./a.js" }),
        "main.js": 'import "dep";\nimport "linked";\n',
        "package.json": project,
        "store/one/index.js": "export {};\n",
        "store/one/package.json": esm("linked", { exports: "./index.js" }),
        "store/two/index.js": "export {};\n",
        "store/two/package.json": esm("linked", { exports: "./index.js" }),
      },
      links: { "node_modules/linked": "../store/one" },
    },
    async (root) => {
      const main = join(root, "main.js");
      const link = join(root, "node_modules/linked");
      const seen = new Set<string>();
      const edits: readonly (() => Promise<void>)[] = [
        async () => {},
        () =>
          writeFile(
            join(root, dep, "package.json"),
            esm("dep", { exports: { custom: "./a.js", default: "./b.js" } }),
          ),
        () => writeFile(join(root, dep, "b.js"), "export const b = 1;\n"),
        async () => {
          await rm(link);
          await symlink(normalize("../store/two"), link, "dir");
        },
      ];
      for (const edit of edits) {
        await edit();
        const observed = await observe(main);
        assert.equal(observed.exitStatus, 0, observed.stderr);
        seen.add(reproducible(observed));
      }
      const options = { args: ["--conditions", "custom"] };
      const selected = await observe(main, options);
      assert.deepEqual(selected.trace.requests[0]?.selection?.[0]?.path, [
        "custom",
      ]);
      assert.equal(seen.size, edits.length);
      assert.ok(!seen.has(reproducible(selected)));
      // An unchanged tree gives an unchanged trace.
      assert.equal(
        reproducible(await observe(main, options)),
        reproducible(selected),
      );
    },
  );
});

test("Node.js and Deno report one tree identically", async () => {
  const tree = layOut(diamond, "pnpm");
  await withTree(
    {
      files: {
        ...tree.files,
        ...commonJsDependency.files,
        "absent.mjs": 'import "absent-fixture";\nimport "left/hidden.js";\n',
        "format.mjs": 'import "markdown-it";\n',
        "main.js": tree.files["main.js"]!,
        "script.js": 'import("@scope/util");\n',
      },
      links: tree.links!,
    },
    async (root) => {
      const program = fileURLToPath(
        new URL("fixtures/package-resolution/build.ts", import.meta.url),
      );
      const entries = ["main.js", "script.js", "absent.mjs", "format.mjs"].map(
        (name) => join(root, name),
      );
      const isDeno = "Deno" in globalThis;
      const outputs: string[] = [];
      for (const [command, args] of [
        [isDeno ? "node" : process.execPath, []],
        [isDeno ? process.execPath : "deno", ["run", "-A"]],
      ] as const) {
        const { stdout } = await promisify(execFile)(
          command,
          [...args, program, ...entries],
          { cwd: fileURLToPath(new URL("..", import.meta.url)) },
        );
        outputs.push(stdout);
      }
      assert.equal(outputs[0], outputs[1]);
      const statuses = outputs[0]!
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).exitStatus);
      assert.deepEqual(statuses, [0, 0, 1, 1]);
    },
  );
});

/** The file that a lookup admits. A refused format is an unexpected finding. */
function admittedOutcome(result: HostResolution): ResolutionOutcome {
  return result.canonicalId != null && result.diagnostics.length === 0
    ? { file: result.canonicalId }
    : hostFailure(result.diagnostics[0]);
}

/** A request on which ADR 0033 deliberately differs from Node.js. */
interface Divergence {
  /** The URL that Node.js selects, relative to the root, or its failure. */
  readonly node: string | { readonly failure: ResolutionFailure };
  /** The file that Oseo selects, or its failure. */
  readonly oseo: string | { readonly failure: ResolutionFailure };
  readonly specifier: string;
  /** Ask Node.js with its own conditions instead of Oseo's. */
  readonly nodeConditions?: true;
  readonly importer?: string;
}

const divergences = {
  "a redundant node_modules probe": {
    importer: "node_modules/dep/index.js",
    node: "node_modules/node_modules/deep-fixture/index.js",
    oseo: { failure: "missing-package" },
    specifier: "deep-fixture",
  },
  "a name that Node.js reserves": {
    node: "node:events",
    oseo: "node_modules/events/index.js",
    specifier: "events",
  },
  "a condition that only Node.js activates": {
    node: "node_modules/dep/node.js",
    nodeConditions: true,
    oseo: "node_modules/dep/index.js",
    specifier: "dep/host",
  },
  "a query on a package file": {
    node: "node_modules/dep/index.js?copy#part",
    oseo: "node_modules/dep/index.js",
    specifier: "dep/index.js?copy#part",
  },
  // Node.js tests the last character of such a path instead of the path. It
  // looks for "/", which a path does not end in on Windows.
  "a missing directory": {
    node: {
      failure: process.platform === "win32" ? "missing-file" : "directory",
    },
    oseo: { failure: "missing-file" },
    specifier: "dep/absent/",
  },
  // Node.js finds lib.js for "lib/", and then opens lib/.js.
  "a legacy main that ends in a slash": {
    node: { failure: "missing-file" },
    oseo: "node_modules/legacy/index.js",
    specifier: "legacy",
  },
  // Node.js reads a map only from a string, an array, or an object. Its
  // published algorithm has no such step, and finds no export here.
  "exports that are not a map": {
    node: "node_modules/boolean/index.js",
    oseo: { failure: "no-target" },
    specifier: "boolean",
  },
  // Oseo checks a subpath before it opens the package, which ends the
  // request. Node.js finds the invalid target first and tries the next entry.
  "a refused segment before an invalid target": {
    importer: "node_modules/forward/index.js",
    node: "node_modules/forward/index.js",
    oseo: { failure: "invalid-name" },
    specifier: "#x",
  },
  "a data URL": {
    node: "data:text/javascript,",
    oseo: { failure: "invalid-name" },
    specifier: "data:text/javascript,",
  },
  "another URL scheme": {
    node: "https://example.invalid/a.js",
    oseo: { failure: "invalid-name" },
    specifier: "https://example.invalid/a.js",
  },
} satisfies Readonly<Record<string, Divergence>>;

test("the documented differences from Node.js are still there", async () => {
  await withTree(
    {
      files: {
        "main.js": "",
        "node_modules/dep/index.js": "",
        "node_modules/dep/node.js": "",
        "node_modules/dep/package.json": esm("dep", {
          exports: {
            "./host": {
              node: "./node.js",
              "node-addons": "./node.js",
              "module-sync": "./node.js",
              default: "./index.js",
            },
            "./*": "./*",
          },
        }),
        "node_modules/events/index.js": "",
        "node_modules/events/package.json": esm("events"),
        "node_modules/boolean/index.js": "",
        "node_modules/boolean/package.json": esm("boolean", { exports: false }),
        "node_modules/forward/index.js": "",
        "node_modules/forward/package.json": esm("forward", {
          exports: { "./*": "/index.js" },
          imports: { "#x": ["forward/node_modules/a.js", "./index.js"] },
        }),
        "node_modules/legacy/index.js": "",
        "node_modules/legacy/lib.js": "",
        "node_modules/legacy/package.json": esm("legacy", { main: "lib/" }),
        "node_modules/node_modules/deep-fixture/index.js": "",
        "node_modules/node_modules/deep-fixture/package.json":
          esm("deep-fixture"),
        "package.json": project,
      },
    },
    async (root) => {
      const resolution = openResolver();
      const base = `${treeUrl(root, ".")}/`;
      await withNodeOracle(async (oracle) => {
        for (const [name, divergence] of Object.entries<Divergence>(
          divergences,
        )) {
          const { nodeConditions, specifier } = divergence;
          const importer = treeUrl(root, divergence.importer ?? "main.js");
          const [answer] = await oracle.resolve([
            {
              ...(nodeConditions === true
                ? null
                : { conditions: adrConditions() }),
              importer,
              specifier,
            },
          ]);
          assert.deepEqual(
            answer?.kind === "url"
              ? answer.url.replace(base, "")
              : oracleOutcome(answer!),
            divergence.node,
            name,
          );
          const outcome = admittedOutcome(
            await resolveSpecifier(resolution, importer, specifier),
          );
          assert.deepEqual(
            "file" in outcome ? local(root, outcome.file) : outcome,
            divergence.oseo,
            name,
          );
        }
        // An absolute path names a file only for Node.js.
        const path = pathToFileURL(join(root, "main.js")).pathname;
        const importer = treeUrl(root, "node_modules/dep/index.js");
        const [answer] = await oracle.resolve([{ importer, specifier: path }]);
        assert.equal(answer?.kind, "url");
        const refused = await resolveSpecifier(resolution, importer, path);
        assert.equal(refused.canonicalId, undefined);
        const admitted = await resolveSpecifier(
          resolution,
          importer,
          treeUrl(root, "main.js"),
        );
        assert.equal(admitted.canonicalId, treeUrl(root, "main.js"));
      });
    },
  );
});

test("primitive exports end an external array", async () => {
  // Node.js reads a number or boolean as if the field were absent. ADR 0033
  // finds no export, which does not lead to the next entry. A string without
  // "./" is an invalid package target for both, so the next entry is tried.
  const cases: readonly (readonly [Json, string, string | undefined])[] = [
    [false, "node_modules/primitive/index.js", undefined],
    [true, "node_modules/primitive/index.js", undefined],
    [0, "node_modules/primitive/index.js", undefined],
    [7, "node_modules/primitive/index.js", undefined],
    ["index.js", "own.js", "own.js"],
  ];
  await withNodeOracle(async (oracle) => {
    for (const [exports, node, oseo] of cases) {
      const tree: FileTree = {
        files: {
          "main.js": "",
          "node_modules/primitive/index.js": "",
          "node_modules/primitive/package.json": esm("primitive", { exports }),
          "own.js": "",
          "package.json": esm("app", {
            imports: { "#x": ["primitive", "./own.js"] },
          }),
        },
      };
      await withTree(tree, async (root) => {
        const resolution = openResolver();
        const importer = treeUrl(root, "main.js");
        const [answer] = await oracle.resolve([
          {
            conditions: adrConditions(),
            importer,
            specifier: "#x",
          },
        ]);
        const name = JSON.stringify(exports);
        assert.deepEqual(
          oracleOutcome(answer!),
          { file: treeUrl(root, node) },
          name,
        );
        const outcome = admittedOutcome(
          await resolveSpecifier(resolution, importer, "#x"),
        );
        assert.deepEqual(
          outcome,
          oseo == null
            ? { failure: "no-target" }
            : { file: treeUrl(root, oseo) },
          name,
        );
      });
    }
  });
});

const declaration = `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
`;

const call = (binding: string): string =>
  `import { scale } from ${JSON.stringify(binding)};\nscale(3, 2);\n`;

test(
  "an installed package reaches no binding or private module",
  { skip: skipFfi },
  async () => {
    const dep = "node_modules/dep";
    await withTree(
      {
        files: {
          [`${dep}/index.js`]: "",
          [`${dep}/own.ffi.d.ts`]: declaration,
          // Nothing reads this field before approvals exist.
          [`${dep}/package.json`]: esm("dep", {
            exports: { ".": "./index.js", "./own": "./own.ffi.js" },
            imports: {
              "#app": "app/math.ffi.js",
              "#private": "oseo:private/string",
            },
            oseo: { ffi: ["own.ffi.d.ts"] },
          }),
          "ffi.json": manifest({
            declarations: ["math.ffi.d.ts"],
            importers: ["main.ts", "wrapper.ts"],
          }),
          "main.ts": 'import "dep";\n',
          "math.ffi.d.ts": declaration,
          "package.json": project,
          "wrapper.ts": call("./math.ffi.js"),
        },
        links: { "node_modules/app": ".." },
      },
      async (root) => {
        const run = (): Promise<Build> =>
          build(join(root, "main.ts"), {
            args: ["--module", "--ffi", join(root, "ffi.json")],
            experimentalUserFfi: true,
          });
        const missing = /source could not be read\..*\n.*missing-file/u;
        const rootOnly = /Only root project modules can reach an FFI binding/u;
        const byUrl = treeUrl(root, "wrapper.ts");
        const cases: readonly (readonly [string, RegExp])[] = [
          [call("../../math.ffi.js"), /Only a registered trusted module/u],
          // No file has the name of a binding, so other requests miss it.
          [call(treeUrl(root, "math.ffi.js")), missing],
          [call("app/math.ffi.js"), missing],
          [call("#app"), missing],
          ['import "../../wrapper.ts";\n', rootOnly],
          [`import "${byUrl}";\n`, rootOnly],
          ['import "app/wrapper.ts";\n', rootOnly],
          // The package's own declaration registers nothing.
          [call("./own.ffi.js"), missing],
          [call("dep/own"), missing],
          ['import "oseo:private/string";\n', /closed source snapshot/u],
          ['import "#private";\n', /package map target is invalid/u],
        ];
        for (const [source, reason] of cases) {
          await writeFile(join(root, dep, "index.js"), source);
          const { exitStatus, stderr, stdout } = await run();
          assert.equal(exitStatus, 1, source);
          assert.match(stderr, reason, source);
          assert.doesNotMatch(stdout, /oseo_ffi_user_/u, source);
        }
        // The project itself still can, with the package in its graph.
        await writeFile(join(root, dep, "index.js"), "export {};\n");
        await writeFile(
          join(root, "main.ts"),
          'import "dep";\nimport "./wrapper.ts";\n',
        );
        const { exitStatus, stderr, stdout } = await run();
        assert.equal(exitStatus, 0, stderr);
        assert.match(stdout, /oseo_ffi_user_/u);
      },
    );
  },
);
