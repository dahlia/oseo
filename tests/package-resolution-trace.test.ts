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
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize, relative, sep } from "node:path";
import { chdir, cwd, platform } from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  printModuleResolutionTrace,
  targetForExecutionHost,
  type CompilerHost,
  type ModuleResolutionTrace,
} from "../packages/compiler/src/index.ts";
import {
  canonicalizeFileModuleUrl,
  createDenoHost,
  createNodeHost,
} from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";

/** Both hosts under Deno, which also implements the Node.js APIs. */
const hosts: readonly CompilerHost[] =
  "Deno" in globalThis
    ? [createNodeHost(), createDenoHost()]
    : [createNodeHost()];
const host = hosts.at(-1)!;
const skipFfi =
  targetForExecutionHost(host.executionHost!) == null
    ? "requires a supported native host"
    : false;

/** Write files below a real temporary directory, and remove it afterwards. */
async function tree(
  files: Readonly<Record<string, string>>,
  use: (root: string) => Promise<void>,
): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oseo-trace-")));
  try {
    for (const [name, text] of Object.entries(files)) {
      const path = join(root, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const fileId = (...parts: readonly string[]): string =>
  canonicalizeFileModuleUrl(pathToFileURL(join(...parts)));

const digest = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

interface BuildOptions {
  readonly args?: readonly string[];
  readonly experimentalUserFfi?: boolean;
  readonly host?: CompilerHost;
  readonly source?: string;
}

/** Compile without a native toolchain, and keep what discovery observed. */
async function build(entry: string, options: BuildOptions = {}) {
  const traces: ModuleResolutionTrace[] = [];
  const { source } = options;
  const result = await runNativeCli(
    {
      args: ["build", "--dump-mir", ...(options.args ?? []), entry],
      ...(source == null ? null : { source }),
      version: "test",
    },
    options.host ?? host,
    undefined,
    undefined,
    {
      experimentalUserFfi: options.experimentalUserFfi === true,
      observeModuleResolution(trace) {
        traces.push(trace);
      },
    },
  );
  return { ...result, traces };
}

const targets = (trace: ModuleResolutionTrace | undefined) =>
  trace?.requests.map(({ canonicalId, specifier }) => [specifier, canonicalId]);

test("a build traces its entry and files by real path", async () => {
  const main =
    'import { value } from "./link.js";\n' +
    'import { value as same } from "./lib/value.js?copy#part";\n' +
    "console.log(value === same);\n";
  await tree(
    {
      "app/lib/value.js": "export const value = {};\n",
      "app/main.mjs": main,
      "app/package.json": '{"name":"app","version":"1.2.3"}',
    },
    async (root) => {
      const app = join(root, "app");
      await symlink(normalize("lib/value.js"), join(app, "link.js"), "file");
      await symlink(normalize("app/main.mjs"), join(root, "start.js"), "file");
      const entry = join(root, "start.js");
      const printed: string[] = [];
      for (const each of hosts) {
        const { exitStatus, stderr, stdout, traces } = await build(entry, {
          host: each,
        });
        // The entry's real name, which the link hides, selects the goal.
        assert.equal(exitStatus, 0, stderr);
        assert.equal(traces.length, 1);
        const trace = traces[0]!;
        const mainId = fileId(app, "main.mjs");
        const valueId = fileId(app, "lib/value.js");
        assert.deepEqual(trace.conditions.active, ["import", "oseo"]);
        const [entryRoot] = trace.roots;
        assert.equal(trace.roots.length, 1);
        assert.equal(entryRoot?.canonicalId, mainId);
        assert.equal(entryRoot?.selectedUrl, fileId(entry));
        assert.equal(entryRoot?.writtenPath, entry);
        assert.equal(entryRoot?.sourceDigest, digest(main));
        assert.deepEqual(
          trace.visits.map(({ canonicalId, outcome, sourceDigest }) => [
            canonicalId,
            outcome,
            sourceDigest,
          ]),
          [
            [mainId, "parsed", digest(main)],
            [valueId, "parsed", digest("export const value = {};\n")],
          ],
        );
        assert.deepEqual(targets(trace), [
          ["./link.js", valueId],
          ["./lib/value.js?copy#part", valueId],
        ]);
        assert.equal(trace.requests[0]?.selectedUrl, fileId(app, "link.js"));
        const scope = trace.manifests.find(({ name }) => name === "app");
        assert.equal(scope?.version, "1.2.3");
        assert.equal(entryRoot?.scope?.manifest, scope?.index);
        // Step 2 has no package lookup, so files stay outside every package.
        assert.deepEqual(trace.packages, []);
        assert.match(stdout, /value/u);
        printed.push(printModuleResolutionTrace(trace));
      }
      assert.equal(new Set(printed).size, 1);
    },
  );
});

test("a Script referrer is traced by its real path", async () => {
  const script = 'import("./dependency.js");\n';
  await tree(
    {
      "scripts/dependency.js": "export const value = 1;\n",
      "scripts/run.js": script,
    },
    async (root) => {
      await symlink(normalize("scripts/run.js"), join(root, "run.js"), "file");
      const { exitStatus, stderr, traces } = await build(join(root, "run.js"));
      assert.equal(exitStatus, 0, stderr);
      const [trace] = traces;
      const [referrer] = trace?.roots ?? [];
      assert.equal(referrer?.kind, "script");
      assert.equal(referrer?.canonicalId, fileId(root, "scripts/run.js"));
      assert.equal(referrer?.writtenPath, join(root, "run.js"));
      assert.equal(referrer?.sourceDigest, digest(script));
      assert.deepEqual(targets(trace), [
        ["./dependency.js", fileId(root, "scripts/dependency.js")],
      ]);
    },
  );
});

test("an entry path is followed as the filesystem follows it", async () => {
  const behind = 'import "./dependency.js";\n';
  const beside = 'import "./dependency.js";\nthrow 1;\n';
  await tree(
    {
      "actual/main.mjs": behind,
      "actual/nested/keep.txt": "",
      "dependency.js": "throw 1;\n",
      "actual/dependency.js": "export {};\n",
      "main.mjs": beside,
    },
    async (root) => {
      await symlink(normalize("actual/nested"), join(root, "link"), "dir");
      // Normalizing the text would open main.mjs beside the link instead,
      // which is what Windows itself does before it follows a link.
      const written = `${root}/link/../main.mjs`;
      const opened = platform === "win32" ? root : join(root, "actual");
      for (const each of hosts) {
        const { stderr, traces } = await build(written, { host: each });
        assert.equal(stderr, "");
        assert.equal(
          traces[0]?.roots[0]?.canonicalId,
          fileId(opened, "main.mjs"),
        );
        assert.equal(traces[0]?.roots[0]?.writtenPath, written);
        assert.equal(
          traces[0]?.roots[0]?.sourceDigest,
          digest(platform === "win32" ? beside : behind),
        );
        assert.deepEqual(targets(traces[0]), [
          ["./dependency.js", fileId(opened, "dependency.js")],
        ]);
      }
      const before = cwd();
      chdir(root);
      try {
        const { stderr, traces } = await build("main.mjs");
        assert.equal(stderr, "");
        assert.equal(traces[0]?.roots[0]?.writtenPath, "main.mjs");
        assert.equal(
          traces[0]?.roots[0]?.canonicalId,
          fileId(root, "main.mjs"),
        );
      } finally {
        chdir(before);
      }
    },
  );
});

test("an entry path that opens nothing is refused", async () => {
  await tree({ "main.mjs": "export {};\n" }, async (root) => {
    // Each names main.mjs once its text is normalized. Windows normalizes
    // a path before it opens one, so there only an absent name opens nothing.
    const paths =
      platform === "win32"
        ? [join(root, "absent.mjs"), join(root, "absent", "main.mjs")]
        : [
            `${root}/absent/../main.mjs`,
            `${root}/main.mjs/../main.mjs`,
            `${root}/main.mjs/`,
            // A colon does not make this name a URL.
            `absent:${"/..".repeat(cwd().split(sep).length)}${root}/main.mjs`,
          ];
    for (const written of paths) {
      for (const each of hosts) {
        const { exitStatus, stderr, traces } = await build(written, {
          host: each,
        });
        assert.equal(exitStatus, 1, written);
        assert.match(stderr, /could not be read|ENOENT|ENOTDIR/u);
        assert.deepEqual(traces, []);
      }
    }
  });
});

test(
  "an entry name keeps a character that a URL trims",
  { skip: platform === "win32" ? "Windows has no such file name" : false },
  async () => {
    await tree(
      { "main.mjs": "throw 1;\n", "main.mjs\u0001": "export {};\n" },
      async (root) => {
        for (const each of hosts) {
          const { traces } = await build(join(root, "main.mjs\u0001"), {
            host: each,
          });
          const [entry] = traces[0]?.roots ?? [];
          assert.equal(entry?.canonicalId, `${fileId(root, "main.mjs")}%01`);
          assert.equal(entry?.sourceDigest, digest("export {};\n"));
        }
      },
    );
  },
);

test(
  "an entry whose real path the index refuses is not read",
  { skip: platform === "win32" ? "Windows has no such file name" : false },
  async () => {
    await tree(
      {
        "app/dep.js": "export {};\n",
        "real/a\\b.mjs": 'import "./dep.js";\n',
        "real/dep.js": "export {};\n",
      },
      async (root) => {
        const entry = join(root, "app/main.mjs");
        await symlink(join(root, "real/a\\b.mjs"), entry);
        for (const source of [undefined, 'import "./dep.js";\n']) {
          const { exitStatus, stderr, traces } = await build(entry, {
            ...(source == null ? null : { source }),
          });
          assert.equal(exitStatus, 1);
          assert.match(stderr, /does not have an admitted file URL\./u);
          assert.deepEqual(traces, []);
        }
      },
    );
  },
);

test("a module entry with a JSON name can import itself", async () => {
  await tree(
    { "main.json": 'import "./main.json";\nexport {};\n' },
    async (root) => {
      const { stderr, traces } = await build(join(root, "main.json"));
      assert.equal(stderr, "");
      assert.deepEqual(targets(traces[0]), [
        ["./main.json", fileId(root, "main.json")],
      ]);
    },
  );
});

test(
  "an entry never stands for another file with a similar name",
  { skip: platform === "linux" ? false : "requires names that are not UTF-8" },
  async () => {
    await tree(
      { "actual/\uFFFD/main.mjs": "export const replacement = true;\n" },
      async (root) => {
        // Deno cannot create a name that is not valid UTF-8.
        await promisify(execFile)("node", [
          "-e",
          `const { mkdirSync, symlinkSync, writeFileSync } = require("node:fs");
          const root = process.argv[1];
          const parent = Buffer.concat([
            Buffer.from(root + "/actual/"),
            Buffer.from([0xff]),
          ]);
          const nested = Buffer.concat([parent, Buffer.from("/nested")]);
          mkdirSync(nested, { recursive: true });
          writeFileSync(
            Buffer.concat([parent, Buffer.from("/main.mjs")]),
            "export const original = true;",
          );
          symlinkSync(nested, root + "/link");`,
          root,
        ]);
        for (const each of hosts) {
          const { exitStatus, traces } = await build(
            `${root}/link/../main.mjs`,
            { host: each },
          );
          assert.equal(exitStatus, 1);
          assert.deepEqual(traces, []);
        }
      },
    );
  },
);

test("an entry with a JSON name keeps its byte order mark", async () => {
  await tree({ "main.json": "\uFEFFexport const x = ;\n" }, async (root) => {
    for (const each of hosts) {
      const { exitStatus, stderr } = await build(join(root, "main.json"), {
        args: ["--module"],
        host: each,
      });
      assert.equal(exitStatus, 1);
      // The mark takes the first column, as it does in the file.
      assert.match(stderr, /main\.json:1:19: error\[OSEO0001\]/u);
    }
  });
});

test("supplied text keeps the path that it was written with", async () => {
  await tree(
    {
      "actual/nested/keep.txt": "",
      "actual/value.js": "export {};\n",
      "main.mjs": "export {};\n",
      "value.js": "export {};\n",
    },
    async (root) => {
      await symlink("actual", join(root, "alias"), "dir");
      const aliased = await build(join(root, "alias/absent.mjs"), {
        source: 'import "../alias/absent.mjs";\nexport {};\n',
      });
      assert.equal(aliased.stderr, "");
      assert.deepEqual(targets(aliased.traces[0]), [
        ["../alias/absent.mjs", fileId(root, "actual/absent.mjs")],
      ]);
      await symlink(normalize("actual/nested"), join(root, "link"), "dir");
      const linked = await build(`${root}/link/../absent.mjs`, {
        source: 'import "./value.js";\n',
      });
      assert.equal(linked.stderr, "");
      // Windows drops the link and the ".." after it from the text.
      const directory = platform === "win32" ? root : join(root, "actual");
      assert.equal(
        linked.traces[0]?.roots[0]?.canonicalId,
        fileId(directory, "absent.mjs"),
      );
      assert.deepEqual(targets(linked.traces[0]), [
        ["./value.js", fileId(directory, "value.js")],
      ]);
      if (platform === "win32") return;
      // A URL would trim the last character and name the file beside it.
      const similar = await build(`${root}/main.mjs\u0001`, {
        source: 'import "./main.mjs";\n',
      });
      assert.equal(similar.stderr, "");
      const id = fileId(root, "main.mjs");
      assert.equal(similar.traces[0]?.roots[0]?.canonicalId, `${id}%01`);
      assert.deepEqual(targets(similar.traces[0]), [["./main.mjs", id]]);
    },
  );
});

test("a cycle through supplied text ignores a query", async () => {
  await tree({}, async (root) => {
    for (const suffix of ["?x", "#x"]) {
      const { stderr, traces } = await build(
        `${fileId(root, "absent.mjs")}${suffix}`,
        { source: `import "./absent.mjs${suffix}";\nexport {};\n` },
      );
      assert.equal(stderr, "");
      assert.deepEqual(targets(traces[0]), [
        [`./absent.mjs${suffix}`, fileId(root, "absent.mjs")],
      ]);
    }
    // A URL can leave a character literal that an identity escapes, or the
    // other way around.
    for (const name of ["absent[1].mjs", "absent%21.mjs"]) {
      const { stderr } = await build(`${pathToFileURL(root).href}/${name}`, {
        source: `import "./${name}";\nexport {};\n`,
      });
      assert.equal(stderr, "");
    }
  });
});

test("supplied text belongs to the path it was given for", async () => {
  await tree({ "lib/value.js": "export const value = 1;\n" }, async (root) => {
    await symlink("lib", join(root, "link"), "dir");
    // No such file exists, so only the supplied text can satisfy the cycle.
    const source =
      'import { value } from "./value.js";\n' +
      'import * as self from "./absent.mjs";\n' +
      "export const total = value; console.log(self);\n";
    const { stderr, traces } = await build(join(root, "link/absent.mjs"), {
      source,
    });
    assert.equal(stderr, "");
    const id = fileId(root, "lib/absent.mjs");
    assert.equal(traces[0]?.roots[0]?.canonicalId, id);
    assert.deepEqual(targets(traces[0]), [
      ["./value.js", fileId(root, "lib/value.js")],
      ["./absent.mjs", id],
    ]);
  });
});

test("file names map to one identity each through the CLI", async () => {
  const names = {
    "a b.js": "a%20b.js",
    "a#b.js": "a%23b.js",
    "a%7Eb.js": "a%257Eb.js",
    "a~b.js": "a~b.js",
    "é.js": "%C3%A9.js",
    "한.js": "한.js",
  };
  const imports = Object.values(names)
    .map((name) => `import "./${name}";\n`)
    .join("");
  await tree(
    {
      ...Object.fromEntries(Object.keys(names).map((name) => [name, ""])),
      "main.mjs": `${imports}import "./a%7Eb.js";\n`,
    },
    async (root) => {
      const { stderr, traces } = await build(join(root, "main.mjs"));
      assert.equal(stderr, "");
      const ids = traces[0]?.requests.map(({ canonicalId }) => canonicalId);
      const expected = Object.keys(names).map((name) => fileId(root, name));
      assert.equal(new Set(expected).size, expected.length);
      // The escape that is not part of a name decodes to the tilde.
      assert.deepEqual(ids, [...expected, fileId(root, "a~b.js")]);
      assert.equal(traces[0]?.visits.length, expected.length + 1);
    },
  );
});

test("every module diagnostic is printed with its notes", async () => {
  await tree(
    {
      "directory/keep.txt": "",
      "main.mjs":
        'import "./absent.js";\nimport "./directory";\nimport "pkg";\n' +
        'import "./wrapper.js";\n',
      "wrapper.js": 'export const load = () => import("./missing.js");\n',
    },
    async (root) => {
      const main = fileId(root, "main.mjs");
      const wrapper = fileId(root, "wrapper.js");
      const { exitStatus, stderr, traces } = await build(
        join(root, "main.mjs"),
      );
      assert.equal(exitStatus, 1);
      const unreadable = "The module source could not be read.";
      assert.deepEqual(
        stderr.split("\n").filter((line) => !line.startsWith("  ")),
        [
          `${main}:1:8: error[OSEO3001]: ${unreadable}`,
          `${main}:2:8: error[OSEO3001]: ${unreadable}`,
          `${main}:3:8: error[OSEO3001]: Package not found: pkg.`,
          `${wrapper}:1:34: error[OSEO3001]: ${unreadable}`,
          "",
        ],
      );
      assert.match(stderr, /\n {2}note: resolution finding: missing-file\n/u);
      assert.match(stderr, /\n {2}note: A module URL must name a file\.\n/u);
      assert.match(stderr, /\n {2}note: resolution finding: directory\n/u);
      assert.match(stderr, /note: resolution finding: missing-package/u);
      // The first three first lines already name the only request on the way.
      assert.equal(stderr.match(/imported by/gu)?.length, 1);
      assert.equal(traces[0]?.failures.length, 4);

      await writeFile(join(root, "main.mjs"), 'import "./wrapper.js";\n');
      const chained = await build(join(root, "main.mjs"));
      assert.deepEqual(chained.stderr.split("\n"), [
        `${wrapper}:1:34: error[OSEO3001]: ${unreadable}`,
        `  note: imported by a static request at ${main}:1:8`,
        "  note: resolution finding: missing-file",
        "",
      ]);
    },
  );
});

test("unresolved exports are all reported", async () => {
  await tree(
    {
      "main.mjs": 'import { first, second } from "./value.js";\n',
      "script.js": 'import("./main.mjs");\n',
      "value.js": "export const value = 1;\n",
    },
    async (root) => {
      const main = fileId(root, "main.mjs");
      const entry = await build(join(root, "main.mjs"));
      const lines = entry.stderr.trimEnd().split("\n");
      assert.equal(lines.length, 2);
      assert.ok(lines[0]?.startsWith(`${main}:1:`));
      assert.match(lines[0] ?? "", /Module has no export 'first'\.$/u);
      assert.match(lines[1] ?? "", /Module has no export 'second'\.$/u);
      assert.equal(entry.traces[0]?.failures.length, 0);
      const script = await build(join(root, "script.js"));
      assert.equal(script.exitStatus, 1);
      assert.match(script.stderr, /'first'\.\n {2}note: requested by import/u);
      assert.match(script.stderr, /'second'\.\n {2}note: requested by import/u);
    },
  );
});

test("an invalid manifest stops an entry before its goal", async () => {
  await tree(
    { "main.mjs": "export {};\n", "package.json": "{" },
    async (root) => {
      const { exitStatus, stderr } = await build(join(root, "main.mjs"));
      assert.equal(exitStatus, 1);
      assert.match(stderr, /OSEO3001\]: The package manifest is invalid\./u);
      assert.match(stderr, /note: convention finding: invalid-manifest/u);
      const missing = await build(join(root, "absent.mjs"));
      assert.equal(
        missing.stderr,
        `${join(root, "absent.mjs")}:1:1: error[OSEO3001]: ` +
          "The source file could not be read.\n",
      );
    },
  );
});

test("a host that supplies its own text is not indexed", async () => {
  await tree(
    { "main.mjs": "throw 1;\n", "value.js": "throw 2;\n" },
    async (root) => {
      const replaced: CompilerHost = {
        ...host,
        async readTextFile(path) {
          return String(path).endsWith("main.mjs")
            ? 'import { value } from "./value.js"; console.log(value);\n'
            : "export const value = 1;\n";
        },
      };
      const { stderr, traces } = await build(join(root, "main.mjs"), {
        host: replaced,
      });
      assert.equal(stderr, "");
      assert.equal(traces[0]?.visits.length, 2);
      assert.deepEqual(traces[0]?.manifests, []);
    },
  );
});

const declaration = `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
`;
const boundCall = (binding: string) =>
  `import { scale } from "${binding}";\nscale(3, 2);\n`;
const rootOnly = /Only root project modules can reach an FFI binding\./u;

/** Build an FFI project whose files can include other packages. */
async function ffiProject(
  files: Readonly<Record<string, string>>,
  importers: readonly string[],
  use: (
    app: string,
    run: (entry?: string) => ReturnType<typeof build>,
  ) => Promise<void>,
): Promise<void> {
  await tree(
    {
      "app/ffi.json": JSON.stringify({
        declarations: ["a~b.ffi.d.ts"],
        importers,
      }),
      "app/a~b.ffi.d.ts": declaration,
      ...files,
    },
    async (root) => {
      const app = join(root, "app");
      await use(app, (entry = join(app, "main.ts")) =>
        build(entry, {
          args: ["--module", "--ffi", join(app, "ffi.json")],
          experimentalUserFfi: true,
        }),
      );
    },
  );
}

test(
  "FFI bindings and importers share one spelling",
  { skip: skipFfi },
  async () => {
    // Both spellings of the tilde name the registered files, and the file
    // whose own name contains the escape stays a different module.
    await ffiProject(
      {
        "app/main.ts": boundCall("./a%7Eb.ffi.js") + 'import "./w%7Er.ts";\n',
        "app/w%7Er.ts": boundCall("./a~b.ffi.js"),
        "app/w~r.ts": boundCall("./a~b.ffi.js"),
      },
      ["main.ts", "w~r.ts"],
      async (app, run) => {
        const accepted = await run();
        assert.equal(accepted.exitStatus, 0, accepted.stderr);
        assert.match(accepted.stdout, /oseo_ffi_user_/u);
        await writeFile(join(app, "main.ts"), 'import "./w%257Er.ts";\n');
        const refused = await run();
        assert.equal(refused.exitStatus, 1);
        assert.match(refused.stderr, /w%257Er\.ts:1:23: .*trusted module/u);
      },
    );
  },
);

test(
  "a real path outside the root cannot reach a binding",
  { skip: skipFfi },
  async () => {
    const outside = {
      "store/dep/index.js": 'import "../../app/wrapper.ts";\n',
      "store/direct/index.js": boundCall("../../app/a~b.ffi.js"),
    };
    await ffiProject(
      {
        ...outside,
        "app/lib/keep.txt": "",
        "app/main.ts": "",
        "app/wrapper.ts": boundCall("./a~b.ffi.js"),
      },
      ["main.ts", "wrapper.ts"],
      async (app, run) => {
        await mkdir(join(app, "node_modules"));
        const link = async (name: string, target: string) =>
          await symlink(
            relative(dirname(join(app, name)), target),
            join(app, name),
          );
        const store = join(app, "../store");
        await link("node_modules/dep", join(store, "dep"));
        await link("node_modules/direct", join(store, "direct"));
        await link("local.js", join(store, "dep/index.js"));
        await link("node_modules/self.ts", join(app, "wrapper.ts"));
        await link("alias.ts", join(app, "wrapper.ts"));
        await link("lib/up", app);
        const cases: readonly (readonly [string, RegExp])[] = [
          // A pnpm-style link, and one with an ordinary name in the root.
          ["./node_modules/dep/index.js", rootOnly],
          ["./local.js", rootOnly],
          ["./node_modules/direct/index.js", /Only a registered trusted/u],
          // The real path is a root module, but the request went around it.
          ["./node_modules/self.ts", rootOnly],
          ["./alias.ts", rootOnly],
          ["./lib/up/wrapper.ts", rootOnly],
        ];
        for (const [specifier, reason] of cases) {
          await writeFile(join(app, "main.ts"), `import "${specifier}";\n`);
          const { exitStatus, stderr } = await run();
          assert.equal(exitStatus, 1, specifier);
          assert.match(stderr, reason, specifier);
        }
        await writeFile(join(app, "main.ts"), 'import "./wrapper.ts";\n');
        assert.equal((await run()).exitStatus, 0);
        // An outside module that never reaches a binding stays usable.
        await writeFile(join(store, "dep/index.js"), "export {};\n");
        await writeFile(join(app, "main.ts"), 'import "./local.js";\n');
        assert.equal((await run()).exitStatus, 0);

        // The entry itself can be an alias of a registered importer.
        const alias = await run(join(app, "alias.ts"));
        assert.equal(alias.exitStatus, 1);
        assert.match(alias.stderr, rootOnly);
        const across = await run(join(app, "node_modules/self.ts"));
        assert.match(across.stderr, rootOnly);
      },
    );
  },
);
