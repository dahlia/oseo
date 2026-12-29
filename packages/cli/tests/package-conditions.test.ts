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
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  targetForExecutionHost,
  type ModuleResolutionTrace,
} from "@oseo/compiler";
import { createDenoHost, createNodeHost } from "@oseo/host";
import {
  defaultComponents,
  parseCliRequest,
  runNativeCli,
} from "../src/index.ts";

const host = "Deno" in globalThis ? createDenoHost() : createNodeHost();

async function withInstall(use: (root: string, pkg: string) => Promise<void>) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-conditions-")),
  );
  try {
    const pkg = join(root, "node_modules", "pkg");
    await mkdir(pkg, { recursive: true });
    await use(root, pkg);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("conditions apply to the root shortcut, run and build", () => {
  for (const command of [[], ["run"], ["build"]]) {
    const args = [
      ...command,
      "--conditions",
      "node",
      "app.js",
      "--conditions=bun",
    ];
    const parsed = parseCliRequest({ args, version: "test" });
    assert.equal(parsed.kind, "invoke");
    assert.deepEqual(parsed.value.extraConditions, ["node", "bun"]);
    const invalid = parseCliRequest({
      args: [...args, "--conditions=types"],
      version: "test",
    });
    assert.equal(invalid.kind, "result");
    assert.match(invalid.value.stderr, /'types' condition/u);
  }
});

test("package conditions select in manifest order", async () => {
  await withInstall(async (root, pkg) => {
    const entry = join(root, "entry.mjs");
    await writeFile(entry, 'import "pkg";');
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({
        exports: {
          types: "./bad",
          bun: "./bun.js",
          browser: "./bad",
          import: "./ok.js",
        },
        type: "module",
      }),
    );
    await writeFile(join(pkg, "bun.js"), "export const bun = 1;");
    await writeFile(join(pkg, "ok.js"), "export const ok = 2;");
    for (const flags of [[], ["--conditions", "browser", "--conditions=bun"]]) {
      const traces: ModuleResolutionTrace[] = [];
      // eslint-disable-next-line no-await-in-loop -- Use separate builds.
      const result = await runNativeCli(
        {
          args: ["build", "--dump-mir", ...flags, entry],
          version: "test",
        },
        host,
        undefined,
        undefined,
        {
          observeModuleResolution(trace) {
            traces.push(trace);
          },
        },
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      assert.deepEqual(
        traces[0]?.conditions.active,
        flags.length
          ? ["browser", "bun", "import", "oseo"]
          : ["import", "oseo"],
      );
      assert.deepEqual(traces[0]?.requests[0]?.selection?.[0]?.path, [
        flags.length ? "bun" : "import",
      ]);
    }
  });
});

test("installed entries use module goal and reject CommonJS", async () => {
  await withInstall(async (_root, pkg) => {
    const entry = join(pkg, "index.js");
    await writeFile(entry, "console.log(this);");
    const request = { args: ["build", "--dump-mir", entry], version: "test" };
    const rejected = await runNativeCli(request, host);
    assert.equal(rejected.exitStatus, 1);
    assert.match(rejected.stderr, /commonjs-entry/u);
    const project = await runNativeCli(request, host, undefined, undefined, {
      projectRootUrl: pathToFileURL(pkg).href,
    });
    assert.equal(project.exitStatus, 0, project.stderr);
    await writeFile(join(pkg, "package.json"), '{"type":"module"}');
    const traces: ModuleResolutionTrace[] = [];
    const built = await runNativeCli(request, host, undefined, undefined, {
      observeModuleResolution(trace) {
        traces.push(trace);
      },
    });
    assert.equal(built.exitStatus, 0, built.stderr);
    assert.equal(traces[0]?.visits[0]?.format, "esm");
  });
});

test("project format follows links in both directions", async () => {
  await withInstall(async (root, pkg) => {
    const sibling = pkg + "-other";
    await mkdir(sibling);
    const project = join(root, "project");
    await symlink(pkg, project, "dir");
    for (const location of [pkg, sibling]) {
      // eslint-disable-next-line no-await-in-loop -- Make both files ambiguous.
      await writeFile(join(location, "real.js"), "console.log(this);");
    }
    const linkedIn = join(sibling, "in.js");
    const linkedOut = join(pkg, "out.js");
    await symlink(join(pkg, "real.js"), linkedIn);
    await symlink(join(sibling, "real.js"), linkedOut);
    const build = (entry: string) =>
      runNativeCli(
        {
          args: ["build", "--dump-mir", entry],
          version: "test",
        },
        host,
        undefined,
        undefined,
        { projectRootUrl: pathToFileURL(project).href },
      );
    const accepted = await build(linkedIn);
    assert.equal(accepted.exitStatus, 0, accepted.stderr);
    const rejected = await build(linkedOut);
    assert.equal(rejected.exitStatus, 1);
    assert.match(rejected.stderr, /commonjs-entry/u);
  });
});

test("installed JSON keeps the static attribute requirement", async () => {
  await withInstall(async (root, pkg) => {
    const entry = join(root, "main.mjs");
    const request = { args: ["build", "--dump-mir", entry], version: "test" };
    await writeFile(join(pkg, "data.json"), "{}");
    await writeFile(entry, 'import "pkg/data.json";');
    const rejected = await runNativeCli(request, host);
    assert.equal(rejected.exitStatus, 1);
    assert.match(rejected.stderr, /format finding: module-kind/u);
    await writeFile(entry, 'import "pkg/data.json" with {type:"json"};');
    const built = await runNativeCli(request, host);
    assert.equal(built.exitStatus, 0, built.stderr);
  });
});

test("package exports cannot expose private runtime entries", async () => {
  await withInstall(async (root, pkg) => {
    const entry = join(root, "main.mjs");
    const secret = join(pkg, "private.ts");
    await writeFile(entry, 'import "pkg";');
    await writeFile(join(pkg, "package.json"), '{"exports":"./private.ts"}');
    await writeFile(secret, "function hidden() { return 1; }");
    const result = await runNativeCli(
      {
        args: ["build", "--dump-mir", entry],
        version: "test",
      },
      host,
      undefined,
      undefined,
      {
        runtime: {
          getRuntimeInput() {
            return {
              ...defaultComponents.runtime.getRuntimeInput(),
              generatedInputs: [
                {
                  kind: "private-entry",
                  name: "secret.c",
                  url: pathToFileURL(secret),
                  symbol: "oseo_private_entry_hidden",
                  exportName: "hidden",
                },
              ],
            };
          },
        },
      },
    );
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /private runtime entry/u);
  });
});

test(
  "a linked package cannot borrow a registered wrapper",
  {
    skip:
      targetForExecutionHost(host.executionHost!) == null
        ? "requires a supported native host"
        : false,
  },
  async () => {
    await withInstall(async (root, pkg) => {
      const entry = join(root, "entry.ts");
      const manifest = join(root, "ffi.json");
      const wrapper = join(root, "lib", "wrapper.ts");
      await mkdir(join(root, "lib"));
      await symlink(
        join(root, "lib"),
        join(root, "node_modules", "linked"),
        "dir",
      );
      await writeFile(
        manifest,
        JSON.stringify({
          declarations: ["bytes.ffi.d.ts"],
          importers: ["lib/wrapper.ts"],
        }),
      );
      await writeFile(
        join(root, "bytes.ffi.d.ts"),
        [
          "// @oseo-ffi-version 1",
          '// @oseo-ffi-include "math.h"',
          "// @oseo-ffi ldexp",
          "// @oseo-ffi-abi (double, int) -> double",
          "export function scale(value: number, exponent: number): number;",
        ].join("\n"),
      );
      await writeFile(
        wrapper,
        'import {scale} from "../bytes.ffi.js"; scale(1,2);',
      );
      const build = (projectRootUrl?: string) =>
        runNativeCli(
          {
            args: ["build", "--module", "--dump-mir", "--ffi", manifest, entry],
            version: "test",
          },
          host,
          undefined,
          undefined,
          {
            experimentalUserFfi: true,
            ...(projectRootUrl == null ? null : { projectRootUrl }),
          },
        );
      await writeFile(entry, 'import "./lib/wrapper.ts";');
      const direct = await build();
      assert.equal(direct.exitStatus, 0, direct.stderr);
      await writeFile(
        entry,
        'import "./lib/wrapper.ts"; import "linked/wrapper.ts";',
      );
      const linked = await build();
      assert.equal(linked.exitStatus, 1);
      assert.match(linked.stderr, /Only root project modules/u);
      await writeFile(join(pkg, "caller.js"), 'import "../../lib/wrapper.ts";');
      await writeFile(entry, 'import "./node_modules/pkg/caller.js";');
      const exempt = await build(pathToFileURL(pkg).href);
      assert.equal(exempt.exitStatus, 1);
      assert.match(exempt.stderr, /Only root project modules/u);
    });
  },
);

test("a late workspace lookup cannot change the Script goal", async () => {
  await withInstall(async (root) => {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await symlink(workspace, join(root, "node_modules", "linked"), "dir");
    await writeFile(join(workspace, "package.json"), '{"type":"module"}');
    const entry = join(workspace, "entry.js");
    await writeFile(entry, 'console.log(this); import("linked/dep.mjs");');
    await writeFile(join(workspace, "dep.mjs"), "export const x=1;");
    const build = (flags: readonly string[]) =>
      runNativeCli(
        {
          args: ["build", "--dump-mir", ...flags, entry],
          version: "test",
        },
        host,
      );
    const script = await build([]);
    assert.equal(script.exitStatus, 1, script.stderr);
    assert.match(script.stderr, /conflicting-package/u);
    const module = await build(["--module"]);
    assert.equal(module.exitStatus, 0, module.stderr);
  });
});

test("supplied text keeps the installed entry policy", async () => {
  await withInstall(async (_root, pkg) => {
    const entry = join(pkg, "entry.js");
    const source = "console.log(this);";
    const request = {
      args: ["build", "--dump-mir", entry],
      source,
      version: "test",
    };
    const fileless = await runNativeCli(request, host);
    assert.equal(fileless.exitStatus, 0, fileless.stderr);
    await writeFile(entry, "not the supplied source!");
    const refused = await runNativeCli(request, host);
    assert.equal(refused.exitStatus, 1);
    assert.match(refused.stderr, /commonjs-entry/u);
    const exempt = await runNativeCli(request, host, undefined, undefined, {
      projectRootUrl: pathToFileURL(pkg).href,
    });
    assert.equal(exempt.exitStatus, 0, exempt.stderr);
    assert.equal(exempt.stdout, fileless.stdout);
    await writeFile(join(pkg, "package.json"), '{"type":"module"}');
    const traces: ModuleResolutionTrace[] = [];
    const result = await runNativeCli(request, host, undefined, undefined, {
      observeModuleResolution(trace) {
        traces.push(trace);
      },
    });
    assert.equal(result.exitStatus, 0, result.stderr);
    assert.equal(traces[0]?.visits[0]?.format, "esm");
  });
});

test("a Script prelude cannot bypass installed formats", async () => {
  await withInstall(async (root, pkg) => {
    const entry = join(root, "main.mjs");
    const prelude = join(pkg, "init.cjs");
    const module = join(pkg, "init.mjs");
    await writeFile(entry, "export {};");
    await writeFile(prelude, "var init = 1;");
    await writeFile(module, "var init = 2;");
    const build = (
      path: string,
      scriptSource?: string,
      projectRootUrl?: string,
    ) =>
      runNativeCli(
        {
          args: ["build", "--dump-mir", "--script", path, entry],
          ...(scriptSource == null ? null : { scriptSource }),
          version: "test",
        },
        host,
        undefined,
        undefined,
        projectRootUrl == null ? {} : { projectRootUrl },
      );
    for (const text of [undefined, "var init = 3;"]) {
      // eslint-disable-next-line no-await-in-loop -- Both input paths.
      const commonjs = await build(prelude, text);
      assert.equal(commonjs.exitStatus, 1, commonjs.stderr);
      assert.match(commonjs.stderr, /commonjs-entry/u);
    }
    const wrongGoal = await build(module);
    assert.equal(wrongGoal.exitStatus, 1);
    assert.match(wrongGoal.stderr, /requires the Module goal/u);
    const exempt = await build(prelude, undefined, pathToFileURL(pkg).href);
    assert.equal(exempt.exitStatus, 0, exempt.stderr);
    const fileless = await build(join(pkg, "absent.js"), "var init=4;");
    assert.equal(fileless.exitStatus, 0, fileless.stderr);

    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await symlink(workspace, join(root, "node_modules", "linked"), "dir");
    const late = join(workspace, "prelude.js");
    await writeFile(late, "var init=5;");
    await writeFile(join(workspace, "package.json"), '{"type":"module"}');
    await writeFile(join(workspace, "mod.mjs"), "export {};");
    await writeFile(entry, 'import "linked/mod.mjs";');
    const result = await build(late);
    assert.equal(result.exitStatus, 1);
    assert.match(result.stderr, /conflicting-package/u);
  });
});

test("linked ESM leaf format survives both discovery orders", async () => {
  await withInstall(async (root) => {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await symlink(workspace, join(root, "node_modules", "linked"), "dir");
    const entry = join(root, "main.mjs");
    const leaf = join(workspace, "leaf.js");
    await writeFile(join(workspace, "package.json"), '{"type":"module"}');
    await writeFile(leaf, "export const value=1;");
    await writeFile(join(workspace, "other.mjs"), "export {};");
    await writeFile(join(root, "path.mjs"), 'import "./workspace/leaf.js";');
    await writeFile(join(root, "bare.mjs"), 'import "linked/other.mjs";');
    for (const [first, second] of [
      ["path", "bare"],
      ["bare", "path"],
    ]) {
      const source =
        'import "./' + first + '.mjs"; import "./' + second + '.mjs";';
      const traces: ModuleResolutionTrace[] = [];
      // eslint-disable-next-line no-await-in-loop -- Independent builds.
      const built = await runNativeCli(
        {
          args: ["build", "--dump-mir", entry],
          source,
          version: "test",
        },
        host,
        undefined,
        undefined,
        {
          observeModuleResolution(trace) {
            traces.push(trace);
          },
        },
      );
      assert.equal(built.exitStatus, 0, built.stderr);
      const trace = traces[0]!;
      const id = pathToFileURL(leaf).href;
      const visit = trace.visits.find((v) => v.canonicalId === id);
      assert.equal(visit?.format, "esm");
      assert.equal(
        trace.requests.find((r) => r.canonicalId === id)?.format,
        "esm",
      );
      assert.equal(
        trace.packages[visit.package!]?.rootUrl,
        pathToFileURL(workspace).href + "/",
      );
    }
  });
});

test("a failed self-reference keeps the installed owner", async () => {
  await withInstall(async (root, pkg) => {
    const entry = join(root, "main.mjs");
    await writeFile(entry, 'import "pkg";');
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "pkg",
        version: "2",
        exports: {
          ".": "./index.mjs",
          "./blocked": null,
          "./absent": "./absent.mjs",
        },
      }),
    );
    await writeFile(
      join(pkg, "index.mjs"),
      'import "pkg/blocked"; import "pkg/absent";',
    );
    const traces: ModuleResolutionTrace[] = [];
    const result = await runNativeCli(
      { args: ["build", "--dump-mir", entry], version: "test" },
      host,
      undefined,
      undefined,
      {
        observeModuleResolution(trace) {
          traces.push(trace);
        },
      },
    );
    assert.equal(result.exitStatus, 1);
    const trace = traces[0]!;
    assert.equal(trace.requests.length, 3);
    for (const request of trace.requests.slice(1)) {
      assert.equal(request.outcome, "unresolved");
      assert.equal(request.package, trace.requests[0]?.package);
      const owner = trace.packages[request.package!];
      assert.equal(owner?.rootUrl, pathToFileURL(pkg).href + "/");
      assert.equal(owner?.version, "2");
      assert.equal(
        owner?.manifest?.url,
        pathToFileURL(join(pkg, "package.json")).href,
      );
    }
  });
});
