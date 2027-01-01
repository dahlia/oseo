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

/*
 * These tests reach the graph enforcement as the published command does,
 * with both FFI previews set in the composition: the project registers its
 * SDK with `--ffi FILE`, and the approval file lies beside that file. The
 * approval files here are written by the test as a person would write
 * them. No function of the product does that.
 */

/* eslint-disable no-await-in-loop -- Mutations and builds must be ordered. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  ffiApprovalFileName,
  formatFfiApproval,
  observeFfiBinding,
  parseFfiApproval,
  type FfiApprovedPackage,
} from "../packages/cli/src/ffi-approval.ts";
import { defaultComponents } from "../packages/cli/src/index.ts";
import { captureProviderSdk } from "../packages/cli/src/native-inputs.ts";
import {
  targetForExecutionHost,
  type CompilerHost,
  type ProcessRequest,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  snapshotPackageFfi,
} from "../packages/host/src/index.ts";
import { parseFfiDeclaration } from "../packages/parser-babel/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const realHost = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(realHost.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const macSanitizer = hostCcLane && nativeTarget?.name === "macos-aarch64";
/** The lines that builds reported about themselves. */
const notes: string[] = [];
/** The composition of the published command. */
const admitted = {
  experimentalUserFfi: true,
  experimentalPackageFfi: true,
  reportNote: (note: string) => void notes.push(note),
} as const;

/** The processes that builds start. A refusal must start none. */
const started: ProcessRequest[] = [];
/** Runs once between the approval of the graph and the first tool. */
let afterApproval: (() => Promise<void>) | undefined;
/** Runs once between the discovery of the graph and its approval. */
let afterDiscovery: (() => Promise<void>) | undefined;
const host: CompilerHost = {
  ...realHost,
  // The SDK is captured after discovery and before the approval.
  async captureEnvironment(options) {
    const hook = afterDiscovery;
    afterDiscovery = undefined;
    await hook?.();
    return await realHost.captureEnvironment!(options);
  },
  async makeTemporaryDirectory(prefix) {
    const hook = afterApproval;
    afterApproval = undefined;
    await hook?.();
    return await realHost.makeTemporaryDirectory(prefix);
  },
  async run(request) {
    started.push(request);
    return await realHost.run(request);
  },
};

/** A host that starts no process: a build on it stops at its first tool. */
const stopped: CompilerHost = {
  ...realHost,
  run: () => Promise.reject(new Error("no tool runs in this check")),
};

const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const directoryUrl = (path: string) => pathToFileURL(path).href + "/";

const header = "int counter_next(int);\n";
const provider = header + "int counter_next(int n) { return n + 1; }\n";
const declaration = `// @oseo-ffi-version 2
// @oseo-ffi-include "counter.h"
// @oseo-ffi counter_next
// @oseo-ffi-abi (int) -> int
export function next(n: number): number;
`;
/** The manifest fields that these packages vary. */
interface ManifestFields {
  readonly exports?: string;
  readonly oseo?: { readonly ffi: readonly string[] };
}
const manifest = (name: string, more: ManifestFields = {}) =>
  JSON.stringify({
    name,
    version: "1.0.0",
    type: "module",
    exports: "./index.js",
    ...more,
  });
const counter = {
  "package.json": manifest("counter", {
    oseo: { ffi: ["./native/counter.ffi.d.ts"] },
  }),
  "index.js":
    'import { next } from "./native/counter.ffi.js";\n' +
    "export function twice(n) { return next(next(n)); }\n",
  "native/counter.ffi.d.ts": declaration,
} as const;
/** A named re-export under another name. */
const wrapper = {
  "package.json": manifest("wrapper"),
  "index.js": 'export { twice as double } from "counter";\n',
} as const;
/** A star and a namespace re-export of the first wrapper. */
const secondWrapper = {
  "package.json": manifest("second"),
  "index.js": 'export * from "wrapper";\nexport * as inner from "wrapper";\n',
} as const;
/** A package that imports nothing and calls whatever it is handed. */
const bystander = {
  "package.json": manifest("plain"),
  "index.js": "export const call = (callee, n) => callee(n);\n",
} as const;
/**
 * An alias, a namespace whose member is chosen at run time, and the
 * wrapper's function handed to a package that has no approval.
 */
const program =
  'import { double as twice } from "second";\n' +
  'import * as all from "second";\n' +
  'import { call } from "plain";\n' +
  "const pick = (object, key) => object[key];\n" +
  'const chosen = pick(all, "dou" + "ble");\n' +
  "console.log(twice(40), chosen(1), all.inner.double(0));\n" +
  "console.log(call(twice, 5));\n";

type Files = Readonly<Record<string, string | Uint8Array>>;

async function write(root: string, files: Files): Promise<void> {
  for (const [path, contents] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
}

/** Compile the provider into the static archive of the project's SDK. */
async function archive(
  directory: string,
  source = provider,
): Promise<Uint8Array> {
  await mkdir(directory);
  await write(directory, { "provider.c": source });
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    generatedSourcePath: join(directory, "unused.c"),
    runtimeDirectory: directory,
    runtimeSourcePaths: [join(directory, "provider.c")],
    workingDirectory: directory,
    target: nativeTarget!,
  });
  for (const request of plan.requests.slice(0, -1)) {
    const result = await realHost.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  return await readFile(plan.runtimeArchivePath!);
}

interface Project {
  /** The root project, which owns the SDK and the approval file. */
  readonly app: string;
  /** The directory that holds the installed packages. */
  readonly modules: string;
  /** Write the approval of owners and of the wrappers that reach them. */
  approve(
    owners: readonly string[],
    wrappers?: readonly string[],
  ): Promise<string>;
  /** Run a command on the project's entry with the admitted composition. */
  cli(...command: string[]): ReturnType<typeof runNativeCli>;
  /** Run the program that starts at another module of the project. */
  from(entry: string): ReturnType<typeof runNativeCli>;
}

let sdkArchive: Promise<Uint8Array> | undefined;

async function project(use: (project: Project) => Promise<void>) {
  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-ffi-graph-")),
  );
  try {
    sdkArchive ??= archive(join(scratch, "provider"));
    const bytes = await sdkArchive;
    const app = join(scratch, "app");
    const modules = join(app, "node_modules");
    const sdk = {
      directory: join(app, "sdk"),
      id: "counter-1.0",
      target: nativeTarget!.name,
      headers: [{ name: "counter.h", sha256: sha256(header) }],
      archives: [{ name: "counter.a", sha256: sha256(bytes) }],
      deploymentDependencies: [],
    };
    await write(app, {
      "main.ts": program,
      "sdk/counter.h": header,
      "sdk/counter.a": bytes,
      "ffi.json": JSON.stringify({
        declarations: [],
        importers: [],
        sdk: { ...sdk, directory: "sdk" },
      }),
    });
    await write(join(modules, "counter"), counter);
    await write(join(modules, "wrapper"), wrapper);
    await write(join(modules, "second"), secondWrapper);
    await write(join(modules, "plain"), bystander);
    /** Observe one instance as a reviewer's tool would. */
    const instance = async (path: string) => {
      const root = join(app, ...path.split("/"));
      const seen = await snapshotPackageFfi({
        packageRootUrl: directoryUrl(await realpath(root)),
        projectRootUrl: directoryUrl(app),
        manifestDigest:
          "sha256:" + sha256(await readFile(join(root, "package.json"))),
      });
      assert.ok(seen.kind === "instance", JSON.stringify(seen));
      return seen;
    };
    const approve: Project["approve"] = async (owners, wrappers = []) => {
      const prepared = await captureProviderSdk(
        realHost,
        { ...defaultComponents.runtime.getRuntimeInput(), providerSdk: sdk },
        nativeTarget!,
      );
      assert.ok(prepared != null);
      const records: FfiApprovedPackage[] = [];
      const paths: string[] = [];
      for (const path of wrappers) {
        const { identity } = await instance(path);
        paths.push(identity.instancePath);
        records.push({ ...identity, bindings: [] });
      }
      for (const path of owners) {
        const owner = await instance(path);
        const [listed] = owner.declarations;
        const parsed = parseFfiDeclaration({
          source: listed!.source,
          sourceId: listed!.declarationUrl,
        });
        const seen = observeFfiBinding({
          instance: owner,
          declaration: listed!.path,
          binding: parsed.declaration!.bindings[0]!,
          target: nativeTarget!,
          provider: { kind: "sdk", sdk: prepared },
        });
        assert.ok(seen.kind === "observed", JSON.stringify(seen));
        assert.ok(seen.nativeInputs?.owner === "project");
        const { kind: _, instance: identity, nativeInputs, ...rest } = seen;
        records.push({
          ...identity,
          bindings: [
            {
              ...rest,
              nativeInputs: {
                owner: "project",
                sdk: nativeInputs.sdk,
                versions: { atLeast: "1", below: "2" },
                deploymentDependencies: nativeInputs.deploymentDependencies,
              },
              wrappers: paths,
            },
          ],
        });
      }
      const text = formatFfiApproval(records);
      await writeFile(join(app, ffiApprovalFileName), text);
      return text;
    };
    const build = (command: readonly string[], entry: string, on = host) =>
      runNativeCli(
        {
          version: "test",
          args: [...command, "--module", "--ffi", join(app, "ffi.json"), entry],
        },
        on,
        undefined,
        undefined,
        admitted,
      );
    const cli: Project["cli"] = (...command) =>
      build(command, join(app, "main.ts"));
    const from: Project["from"] = (entry) => build(["run"], entry, stopped);
    // The host compiler lane of macOS has no row for a static SDK, so
    // the registration stops every build of this file there.
    if (macSanitizer) {
      assert.match((await cli("run")).stderr, /no row.*sdk/u);
      return;
    }
    await use({ app, modules, approve, cli, from });
  } finally {
    afterApproval = undefined;
    afterDiscovery = undefined;
    await rm(scratch, { recursive: true, force: true });
  }
}

const everyWrapper = ["node_modules/second", "node_modules/wrapper"];

type Result = Awaited<ReturnType<typeof runNativeCli>>;

/**
 * The build was refused at a request, with the approval's diagnostic
 * code, before any process started. The refusal names the importer and
 * never says how to approve.
 */
async function refuses(
  build: () => Promise<Result>,
  importer: string,
  pattern: RegExp,
): Promise<Result> {
  const before = started.length;
  const result = await build();
  assert.equal(result.exitStatus, 1, `no refusal like ${pattern}`);
  assert.equal(started.length, before, "a refusal started a process");
  assert.match(result.stderr, /^.+:\d+:\d+: error\[OSEO3003\]: /u);
  assert.ok(
    result.stderr.startsWith(pathToFileURL(importer).href + ":"),
    `${result.stderr} is not located in ${importer}`,
  );
  assert.match(result.stderr, pattern);
  assert.doesNotMatch(result.stderr, /sha256:|oseo-package-tree-v1:/u);
  // The located modules are named by URL, and a temporary directory such
  // as /run/user/1000 holds one of these words itself.
  const wording = result.stderr.replaceAll(/file:\/\/[^\s"]+/gu, "");
  assert.doesNotMatch(wording, /\b(add|run|write|update)\b/iu);
  return result;
}

/**
 * A module outside the one declaring package may not drop a type-only
 * import of a reserved module. The approval refuses it when the package
 * was seen before the module was parsed. The resolver does when it was
 * not, because the import then asks for a file that does not exist.
 */
async function keepsTypes(
  { app, cli }: Project,
  importer: string,
  cases: readonly (readonly [source: string, code: string])[],
): Promise<void> {
  for (const [source, code] of cases) {
    await write(app, { "main.ts": source });
    const before = started.length;
    const result = await cli("run");
    assert.equal(result.exitStatus, 1, source);
    assert.equal(started.length, before, "a refusal started a process");
    const place = `${pathToFileURL(importer).href}:1:27: error[${code}]: `;
    assert.ok(result.stderr.startsWith(place), result.stderr);
    if (code === "OSEO3003") {
      assert.match(result.stderr, /The type-only import of .* can name\./u);
    }
  }
}

/** The build went on to its tools, so the approval of its graph passed. */
async function passes(fixture: Project, start = "main.ts"): Promise<void> {
  const result = await fixture.from(join(fixture.app, ...start.split("/")));
  assert.equal(result.exitStatus, 1, JSON.stringify(result));
  assert.doesNotMatch(result.stderr, /OSEO300[23]/u);
  assert.match(result.stderr, /no tool runs in this check|toolchain/u);
}

test(
  "a wrapper chain builds only when every instance on it is approved",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const main = join(app, "main.ts");
      const run = () => cli("run");

      // Nothing is approved: no file, then a file without a record.
      await refuses(run, main, /The root project has no approval file/u);
      await writeFile(join(app, ffiApprovalFileName), formatFfiApproval([]));
      await refuses(run, main, /No approval names .*node_modules\/counter/u);

      // The owner alone is approved. The root needs no record of its
      // own, so the first refused request is a wrapper's.
      await approve(["node_modules/counter"]);
      const unwrapped = await refuses(
        run,
        join(modules, "second", "index.js"),
        /import of "wrapper" reaches the package binding .*counter\.ffi\.js/u,
      );
      assert.match(unwrapped.stderr, /No approval names the wrapper at/u);

      // Each wrapper needs its own record: approving either one leaves
      // the request of the other refused, a star re-export above and a
      // named re-export below.
      await approve(["node_modules/counter"], ["node_modules/wrapper"]);
      const upper = await refuses(
        run,
        join(modules, "second", "index.js"),
        /import of "wrapper" reaches/u,
      );
      assert.match(upper.stderr, /wrapper at "node_modules\/second"/u);
      await approve(["node_modules/counter"], ["node_modules/second"]);
      const lower = await refuses(
        run,
        join(modules, "wrapper", "index.js"),
        /import of "counter" reaches/u,
      );
      assert.match(lower.stderr, /wrapper at "node_modules\/wrapper"/u);

      // A record of a wrapper that no binding lists is not a file that
      // the format accepts, so it approves nothing at all.
      const text = await approve(["node_modules/counter"], everyWrapper);
      await writeFile(
        join(app, ffiApprovalFileName),
        text.replace(/\n\s+"node_modules\/second",/u, ""),
      );
      await refuses(run, main, /"node_modules\/second" owns no binding/u);

      // One changed byte in an approved wrapper is another wrapper.
      await writeFile(join(app, ffiApprovalFileName), text);
      const wrapperFile = join(modules, "wrapper", "index.js");
      await writeFile(wrapperFile, wrapper["index.js"] + "// patched\n");
      await refuses(run, wrapperFile, /wrapper at "node_modules\/wrapper"/u);
      await writeFile(wrapperFile, wrapper["index.js"]);

      // Everything on the path is approved.
      const before = started.length;
      const built = await run();
      assert.equal(built.stderr, "");
      // The last number came through a package that no record names.
      // The approval covers requests, not where a value goes afterwards.
      assert.equal(built.stdout, "42 3 2\n7\n");
      assert.ok(started.length > before);
      const linked = built.nativeSymbols?.find(
        (symbol) => symbol.symbol === "counter_next",
      );
      assert.deepEqual(linked?.kind, "sdk");

      // An emission is never linked, so it is closed for the same graph.
      const emitted = await cli("build", "--dump-mir");
      assert.equal(emitted.exitStatus, 1);
      assert.ok(emitted.stderr.startsWith(pathToFileURL(main).href + ":1:"));
      assert.match(
        emitted.stderr,
        /:1:(?!1:)\d+: error\[OSEO3003\]: The import of "second" reaches /u,
      );
      assert.match(emitted.stderr, /counter\.ffi\.js", which is built only/u);

      // An embedder that opens nothing refuses the option. Without it, the
      // reserved module of the package still cannot be read. Neither
      // half of the composition admits a package binding alone, and the
      // published command composes only the first half.
      const args = ["run", "--module", "--ffi", join(app, "ffi.json"), main];
      const request = { version: "test", args };
      const closed = await runNativeCli(request, host);
      assert.match(closed.stderr, /OSEO3002.*--ffi.*experimental.*not enable/u);
      const plain = await runNativeCli(
        { version: "test", args: ["build", "--module", "--dump-mir", main] },
        host,
      );
      assert.equal(plain.exitStatus, 1);
      assert.match(plain.stderr, /OSEO3001.*could not be read/u);
      for (const [composition, refusal] of [
        [{ experimentalUserFfi: true }, /OSEO3002.*Expected root FFI/u],
        [
          { experimentalPackageFfi: true },
          /OSEO3002.*--ffi.*experimental.*not enable/u,
        ],
      ] as const) {
        const half = await runNativeCli(
          request,
          host,
          undefined,
          undefined,
          composition,
        );
        assert.equal(half.exitStatus, 1);
        assert.match(half.stderr, refusal);
      }
    });
  },
);

test(
  "a review lists what an approval needs and approves nothing",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const files = async () => (await readdir(app)).toSorted();
      const before = [await files(), started.length] as const;
      const review = (...more: string[]) => cli("build", "--dump-ffi", ...more);
      const unchanged = async () =>
        assert.deepEqual([await files(), started.length], before);

      const listed = await review("--target", nativeTarget!.name);
      assert.equal(listed.stderr, "");
      assert.equal(listed.exitStatus, 0);
      assert.equal((await review()).stdout, listed.stdout);
      await unchanged();
      // The listing is not an approval, whole or with its first line
      // changed: the range of the SDK is still a person's to choose.
      const encoder = new TextEncoder();
      const opening = '{\n  "observed": [';
      assert.ok(listed.stdout.startsWith(opening));
      const renamed = listed.stdout.replace(
        opening,
        '{\n  "oseoFfiApproval": 1,\n  "packages": [',
      );
      for (const text of [listed.stdout, renamed]) {
        assert.equal(parseFfiApproval(encoder.encode(text)).kind, "refused");
      }
      // With the range it is the file that the test writes on its own.
      const chosen = renamed.replace(
        /^( +)"version": "1\.0",$/mu,
        '$1"versions": {\n$1  "atLeast": "1",\n$1  "below": "2"\n$1},',
      );
      assert.equal(
        chosen,
        await approve(["node_modules/counter"], everyWrapper),
      );
      await rm(join(app, ffiApprovalFileName));

      // An approval that exists is neither read nor changed.
      await writeFile(join(app, ffiApprovalFileName), "broken");
      assert.equal((await review()).stdout, listed.stdout);
      assert.equal(
        await readFile(join(app, ffiApprovalFileName), "utf8"),
        "broken",
      );
      await rm(join(app, ffiApprovalFileName));

      // What no approval could admit is refused and not listed.
      await write(app, { "main.ts": 'await import("wrapper");\n' });
      await refuses(
        review,
        join(app, "main.ts"),
        /Dynamic paths to package bindings are closed/u,
      );
      await write(app, { "main.ts": "console.log(1);\n" });
      assert.equal((await review()).stdout, '{\n  "observed": []\n}\n');
      await write(app, { "main.ts": program });
      const other =
        nativeTarget!.name === "macos-aarch64"
          ? "linux-x86_64-gnu"
          : "macos-aarch64";
      assert.match(
        (await review("--target", other)).stderr,
        /OSEO3002.*SDK target differs/u,
      );

      // The mode needs the registration and the second opt-in.
      const entry = join(app, "main.ts");
      const registered = ["--ffi", join(app, "ffi.json")];
      for (const [args, composition, refusal] of [
        [[], admitted, /OSEO3001.*--dump-ffi option requires --ffi/u],
        [
          registered,
          { experimentalUserFfi: true },
          /OSEO3002.*--dump-ffi.*not enable/u,
        ],
        [registered, {}, /OSEO3002.*--ffi.*not enable/u],
      ] as const) {
        const closed = await runNativeCli(
          {
            version: "test",
            args: ["build", "--dump-ffi", "--module", ...args, entry],
          },
          host,
          undefined,
          undefined,
          composition,
        );
        assert.equal(closed.exitStatus, 1);
        assert.equal(closed.stdout, "");
        assert.match(closed.stderr, refusal);
      }
      await unchanged();

      // Two paths that differ only in case cannot be approved together. A
      // file system that does not tell them apart has only one of them.
      if (process.platform === "linux") {
        for (const name of ["foo", "Foo"]) {
          const source = join(app, "ws", name);
          const installed = join(modules, name === "foo" ? "lower" : "upper");
          await write(source, {
            "package.json": JSON.stringify({
              name: installed.endsWith("lower") ? "lower" : "upper",
              version: "1.0.0",
              type: "module",
              exports: "./index.js",
            }),
            "index.js": 'import "counter";\n',
          });
          await symlink(source, installed);
        }
        await write(app, { "main.ts": 'import "lower";\n' });
        assert.match((await review()).stdout, /"ws\/foo"/u);
        await write(app, { "main.ts": 'import "lower";\nimport "upper";\n' });
        await refuses(
          review,
          join(app, "main.ts"),
          /No approval file can hold the packages\..*differ only in case/u,
        );
      }

      // A build refuses a versioned definition whatever was approved, so it
      // is not listed for approval. Mach-O has no symbol versions.
      if (process.platform === "linux") {
        const approval = await approve(["node_modules/counter"]);
        const versioned = await archive(
          join(app, "versioned"),
          "int counter_next_v2(int n) { return n + 1; }\n" +
            '__asm__(".symver counter_next_v2,counter_next@@V2");\n',
        );
        const registration = await readFile(join(app, "ffi.json"), "utf8");
        const plain = await readFile(join(app, "sdk", "counter.a"));
        await write(app, {
          "main.ts": 'import "counter";\n',
          "sdk/counter.a": versioned,
          "ffi.json": registration.replace(sha256(plain), sha256(versioned)),
        });
        await writeFile(
          join(app, ffiApprovalFileName),
          approval.replace('"symbolVersion": null', '"symbolVersion": "V2"'),
        );
        for (const refused of [await review(), await cli("run")]) {
          assert.equal(refused.exitStatus, 1);
          assert.equal(refused.stdout, "");
          assert.match(
            refused.stderr,
            /OSEO3002.*Expected one strong SDK definition of counter_next/u,
          );
        }
        await rm(join(app, ffiApprovalFileName));
        await write(app, {
          "sdk/counter.a": plain,
          "ffi.json": registration,
        });
      }

      // A name that could hide text is shown by its numbers.
      await cp(join(modules, "counter"), join(modules, "caf\u00e9"), {
        recursive: true,
      });
      await write(app, { "main.ts": 'import "caf\u00e9";\n' });
      const spelled = await review();
      assert.match(spelled.stdout, /"node_modules\/caf\\u00e9"/u);
    });
  },
);

test("a build names an approval that it does not use", { skip }, async () => {
  await project(async (fixture) => {
    const { app, modules, approve } = fixture;
    await cp(join(modules, "counter"), join(modules, "other"), {
      recursive: true,
    });
    await write(app, { "main.ts": 'import "counter";\n' });
    await approve(["node_modules/counter", "node_modules/other"]);
    await rm(join(modules, "other"), { recursive: true });
    notes.length = 0;
    await passes(fixture);
    const [note = "", ...more] = notes;
    assert.deepEqual(more, []);
    assert.ok(note.startsWith(`${join(app, ffiApprovalFileName)}: note: `));
    assert.match(note, /not use the approval of "next".*modules\/other"/u);
    assert.doesNotMatch(note, /sha256:|oseo-package-tree-v1:/u);

    // A refused build and one that uses every entry report nothing.
    notes.length = 0;
    await approve(["node_modules/counter"]);
    await passes(fixture);
    await write(app, { "main.ts": 'import "wrapper";\n' });
    await refuses(
      () => fixture.cli("run"),
      join(modules, "wrapper", "index.js"),
      /No approval names the wrapper/u,
    );
    assert.deepEqual(notes, []);
  });
});

test(
  "a type-only import builds without an approval and grants nothing",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, cli } = fixture;
      await write(app, {
        "main.ts":
          'import type { double } from "second";\n' +
          'import type * as all from "wrapper";\n' +
          'export type { double as again } from "wrapper";\n' +
          "const typed: typeof double | undefined = undefined;\n" +
          'console.log(typeof typed, "typed");\n',
      });
      const built = await cli("run");
      assert.equal(built.stderr, "");
      assert.equal(built.stdout, "undefined typed\n");
      assert.equal(
        built.nativeSymbols?.some((s) => s.symbol === "counter_next") ?? false,
        false,
      );

      // Inside the owner, an import of the reserved module that names
      // only types is no request at all, as in the root preview.
      await write(join(app, "ws", "typed"), {
        "package.json": manifest("typed", {
          exports: "./index.ts",
          oseo: { ffi: ["./native/counter.ffi.d.ts"] },
        }),
        "index.ts":
          'import { type next } from "./native/counter.ffi.js";\n' +
          "export const typed: typeof next | undefined = undefined;\n",
        "native/counter.ffi.d.ts": declaration,
      });
      await symlink(join("..", "ws", "typed"), join(modules, "typed"));
      await write(app, { "main.ts": 'import "typed";\n' });
      const erased = await cli("build", "--dump-mir");
      assert.equal(erased.stderr, "");
      // A path that leads into the package as well would let the order
      // of discovery decide whether the package was known when that
      // module was parsed. The import is refused, also when the path
      // leads to another module of the package or is the entry's own.
      const inner = join(app, "ws", "typed");
      await write(app, {
        "main.ts": 'import "typed";\nimport "./ws/typed/index.ts";\n',
      });
      await refuses(() => cli("run"), join(inner, "index.ts"), /type-only/u);
      await write(inner, {
        "index.ts": 'import "./types.ts";\n',
        "types.ts":
          'import { type next } from "./native/counter.ffi.js";\n' +
          "export const typed: typeof next | undefined = undefined;\n",
        "start.ts": 'import "via";\nimport "./types.ts";\n',
        "late.ts": 'import "./types.ts";\nimport "via";\n',
      });
      await write(join(modules, "via"), {
        "package.json": manifest("via"),
        "index.js": 'import "typed";\n',
      });
      await write(app, {
        "named.ts": 'import "typed";\n',
        "path.ts": 'import "./ws/typed/index.ts";\n',
      });
      const place = `${pathToFileURL(join(inner, "types.ts")).href}:1:27`;
      for (const [source, code] of [
        ['import "./named.ts";\nimport "./path.ts";\n', "OSEO3003"],
        ['import "./path.ts";\nimport "./named.ts";\n', "OSEO3001"],
      ] as const) {
        await write(app, { "main.ts": source });
        const result = await cli("run");
        assert.equal(result.exitStatus, 1, source);
        assert.ok(
          result.stderr.startsWith(`${place}: error[${code}]`),
          result.stderr,
        );
      }
      // An entry inside the package was not observed as the package's.
      for (const [entry, code] of [
        ["start.ts", "OSEO3003"],
        ["late.ts", "OSEO3001"],
      ] as const) {
        const result = await fixture.from(join(inner, entry));
        assert.equal(result.exitStatus, 1, entry);
        assert.ok(
          result.stderr.startsWith(`${place}: error[${code}]`),
          result.stderr,
        );
      }
      await write(app, { "main.ts": 'import "typed";\n' });
      const again = await cli("build", "--dump-mir");
      assert.equal(again.stderr, "");

      // Inline type modifiers leave the import itself, which evaluates
      // the wrapper. That request needs the approval like any other.
      await write(app, {
        "main.ts": 'import { type double } from "wrapper";\n',
      });
      await refuses(
        () => cli("run"),
        join(app, "main.ts"),
        /import of "wrapper" reaches/u,
      );
    });
  },
);

test(
  "side-effect, unused, cyclic and repeated requests need the approval",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const main = join(app, "main.ts");
      const run = () => cli("run");
      await approve(["node_modules/counter"]);
      for (const source of [
        'import "wrapper";\n',
        'import { double } from "wrapper";\n',
        'import * as all from "wrapper";\nconsole.log(all["dou" + "ble"]);\n',
        'export * from "wrapper";\n',
      ]) {
        await write(app, { "main.ts": source });
        await refuses(run, join(modules, "wrapper", "index.js"), /reaches/u);
      }
      await approve(["node_modules/counter"], ["node_modules/wrapper"]);
      await passes(fixture);

      // A root module that re-exports the wrapper to the entry is part
      // of the project and needs no record of its own.
      await write(app, {
        "main.ts": 'import { double } from "./lib.ts";\nconsole.log(double);\n',
        "lib.ts": 'export { double } from "wrapper";\n',
      });
      await passes(fixture);

      // A cycle through two wrappers: both lie on a path to the binding,
      // and the order in which they were loaded changes nothing.
      await write(join(modules, "wrapper"), {
        "index.js": 'import "second";\n' + wrapper["index.js"],
      });
      for (const first of ["second", "wrapper"]) {
        const other = first === "second" ? "wrapper" : "second";
        await write(app, {
          "main.ts": `import "${first}";\nimport "${other}";\n`,
        });
        await approve(["node_modules/counter"], ["node_modules/wrapper"]);
        await refuses(
          run,
          join(modules, "second", "index.js"),
          /wrapper at "node_modules\/second"/u,
        );
        await approve(["node_modules/counter"], everyWrapper);
        await passes(fixture);
      }
      await write(join(modules, "wrapper"), wrapper);

      // The same package at a second path is a second instance. The
      // record of the first one does not cover it.
      const other = join(modules, "other");
      await write(other, {
        "package.json": manifest("other"),
        "index.js": 'export { twice as again } from "counter";\n',
      });
      await cp(join(modules, "counter"), join(other, "node_modules/counter"), {
        recursive: true,
      });
      await write(app, {
        "main.ts": 'import "wrapper";\nimport "other";\n',
      });
      await approve(["node_modules/counter"], ["node_modules/wrapper"]);
      const moved = await refuses(run, main, /instancePath/u);
      assert.match(moved.stderr, /node_modules\/other\/node_modules\/counter/u);
      const one = await approve(
        ["node_modules/counter"],
        ["node_modules/wrapper"],
      );
      const two = await approve(
        ["node_modules/other/node_modules/counter"],
        ["node_modules/other"],
      );
      const merged = JSON.parse(one);
      merged.packages.push(...JSON.parse(two).packages);
      await writeFile(
        join(app, ffiApprovalFileName),
        formatFfiApproval(merged.packages),
      );
      await passes(fixture);
      // A wrapper is listed by the instance that it reaches. A listing
      // by the other instance of the same package opens nothing.
      await write(other, { "index.js": 'export * from "wrapper";\n' });
      const fresh = await approve(
        ["node_modules/other/node_modules/counter"],
        ["node_modules/other"],
      );
      merged.packages = [
        ...JSON.parse(one).packages,
        ...JSON.parse(fresh).packages,
      ];
      await writeFile(
        join(app, ffiApprovalFileName),
        formatFfiApproval(merged.packages),
      );
      await refuses(
        run,
        join(other, "index.js"),
        /does not list the wrapper at "node_modules\/other"/u,
      );
    });
  },
);

test(
  "import() never reaches a package binding, even through a wrapper",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const main = join(app, "main.ts");
      const run = () => cli("run");
      await approve(["node_modules/counter"], everyWrapper);
      const closed = /dynamic import of "second" reaches .* are closed/u;
      await write(app, {
        "main.ts": 'import("second").then((all) => console.log(all));\n',
      });
      await refuses(run, main, closed);
      // A computed specifier names no module of the graph. The language
      // profile refuses the expression itself, before any package loads.
      await write(app, {
        "main.ts": 'const name = "sec" + "ond";\nimport(name).then(() => 0);\n',
      });
      const computed = await cli("run");
      assert.equal(computed.exitStatus, 1);
      assert.match(computed.stderr, /main\.ts:2:1: error\[OSEO1001\]/u);
      // The static import of the same wrapper opens nothing for it.
      await write(app, {
        "main.ts":
          'import "second";\nexport const load = () => import("second");\n',
      });
      const both = await refuses(run, main, closed);
      assert.match(both.stderr, /main\.ts:2:\d+: error/u);
      // A wrapper that loads its dependency with import() is refused at
      // its own call.
      await write(app, { "main.ts": 'import "wrapper";\n' });
      await write(join(modules, "wrapper"), {
        "index.js": 'export const load = () => import("counter");\n',
      });
      await approve(["node_modules/counter"], everyWrapper);
      await refuses(
        run,
        join(modules, "wrapper", "index.js"),
        /dynamic import of "counter" reaches/u,
      );
      // import() of a package that reaches no binding is left alone.
      await write(join(modules, "wrapper"), {
        "index.js": "export const double = (n) => n * 2;\n",
      });
      await write(app, {
        "main.ts": 'import("wrapper").then((all) => console.log(all));\n',
      });
      const plain = await cli("build", "--dump-mir");
      assert.equal(plain.stderr, "");
    });
  },
);

test(
  "one module under two names is not two approved modules",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const run = () => cli("run");
      await approve(["node_modules/counter"], ["node_modules/wrapper"]);

      // A linked name of the wrapper is the wrapper: one identity.
      await symlink("wrapper", join(modules, "linked"));
      await write(app, { "main.ts": 'import "linked";\n' });
      await passes(fixture);

      // A root module selected through a link, a second name, or a
      // query is not the plain root file that needs no record.
      await write(app, { "lib.ts": 'export { double } from "wrapper";\n' });
      await symlink("lib.ts", join(app, "link.ts"));
      for (const specifier of ["./link.ts", "./lib.ts?again", "./hard.ts"]) {
        if (specifier === "./hard.ts") {
          await link(join(app, "lib.ts"), join(app, "hard.ts"));
        }
        await write(app, { "main.ts": `import "${specifier}";\n` });
        // The module that was selected that way is the refused importer.
        // A link leads to the file it names, and a second name does not.
        await refuses(
          run,
          join(app, specifier === "./hard.ts" ? "hard.ts" : "lib.ts"),
          /neither a module of the root project/u,
        );
      }

      // The raw binding stays inside its instance. No other module may
      // import the reserved module, by any spelling.
      for (const specifier of [
        "./node_modules/counter/native/counter.ffi.js",
        "counter/native/counter.ffi.js",
      ]) {
        const raw = `import { next } from "${specifier}";\n`;
        await write(app, { "main.ts": 'import "counter";\n' + raw });
        const before = started.length;
        const result = await cli("run");
        assert.equal(result.exitStatus, 1, specifier);
        assert.equal(started.length, before);
      }
      // Outside the owner, an import that names only the binding's types
      // is no way around that, whichever module is loaded first.
      await write(app, {
        "lib.ts":
          "import { type next } from " +
          '"./node_modules/counter/native/counter.ffi.js";\n' +
          "export const typed: typeof next | undefined = undefined;\n",
        "deep.ts": 'import "counter";\n',
      });
      await keepsTypes(fixture, join(app, "lib.ts"), [
        ['import "counter";\nimport "./lib.ts";\n', "OSEO3003"],
        ['import "./deep.ts";\nimport "./lib.ts";\n', "OSEO3003"],
        ['import "./lib.ts";\nimport "./deep.ts";\n', "OSEO3001"],
      ]);
      // The owner may not hand the raw binding on either.
      await write(app, { "main.ts": 'import "counter";\n' });
      await write(join(modules, "counter"), {
        "index.js": 'export { next } from "./native/counter.ffi.js";\n',
      });
      await approve(["node_modules/counter"]);
      const raw = await cli("run");
      assert.match(raw.stderr, /OSEO3002.*cannot be re-exported/u);
    });
  },
);

test(
  "an instance is what the graph names, however a request spells it",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const run = () => cli("run");
      // A workspace package is linked into the project. Its instance
      // path is where it really lies.
      const lib = join(app, "ws", "lib");
      await write(lib, {
        "package.json": manifest("lib"),
        "index.js": 'export { double } from "wrapper";\n',
      });
      await symlink(join("..", "ws", "lib"), join(modules, "lib"));
      await approve(
        ["node_modules/counter"],
        ["node_modules/wrapper", "ws/lib"],
      );
      await write(app, { "main.ts": 'import "lib";\n' });
      await passes(fixture);
      // Reached by its path alone it is no instance, and it is not a
      // module of the root project either.
      await write(app, { "main.ts": 'import "./ws/lib/index.js";\n' });
      const file = join(lib, "index.js");
      await refuses(run, file, /neither a module of the root project/u);
      // Reached both ways it is an instance, and the request that
      // enters it by a file path is refused, whichever comes first.
      const main = join(app, "main.ts");
      for (const [source, line] of [
        ['import "./ws/lib/index.js";\nimport "lib";\n', 1],
        ['import "lib";\nimport "./ws/lib/index.js";\n', 2],
        ['import "./node_modules/wrapper/index.js";\n', 1],
        ['import "wrapper";\nimport "./node_modules/wrapper/index.js?q";\n', 2],
      ] as const) {
        await write(app, { "main.ts": source });
        const result = await refuses(run, main, /does not select by name/u);
        assert.match(result.stderr, new RegExp(`main\\.ts:${line}:`, "u"));
      }

      // The root project's own maps can lead into the linked package.
      // That selects a file by its path under the root's name, and it
      // is refused in either order like the path itself.
      await write(app, {
        "package.json": JSON.stringify({
          name: "my-app",
          type: "module",
          exports: { "./lib": "./ws/lib/index.js" },
          imports: { "#lib": "./ws/lib/index.js" },
        }),
      });
      for (const [source, line] of [
        ['import "my-app/lib";\nimport "lib";\n', 1],
        ['import "lib";\nimport "my-app/lib";\n', 2],
        ['import "#lib";\nimport "lib";\n', 1],
        ['import "lib";\nimport "#lib";\n', 2],
      ] as const) {
        await write(app, { "main.ts": source });
        const result = await refuses(run, main, /does not select by name/u);
        assert.match(result.stderr, new RegExp(`main\\.ts:${line}:`, "u"));
      }
      await rm(join(app, "package.json"));

      // The entry of a build is a module like any other. Inside an
      // instance it needs that instance's approval, and the reserved
      // module is no entry at all.
      await passes(fixture, "node_modules/wrapper/index.js");
      await passes(fixture, "node_modules/counter/index.js");
      const second = join(modules, "second", "index.js");
      await refuses(() => fixture.from(second), second, /wrapper at/u);
      const raw = await fixture.from(
        join(modules, "counter", "native", "counter.ffi.js"),
      );
      assert.equal(raw.exitStatus, 1);
      assert.match(raw.stderr, /OSEO3002.*Cannot verify the FFI entry/u);
      // An entry inside a linked package is selected by its path, so it
      // is not observed as the package's. Another package that names
      // the package would make it one, or not, by the order of imports.
      const own = join(app, "ws", "own");
      await write(own, {
        ...counter,
        "package.json": manifest("own", {
          oseo: { ffi: ["./native/counter.ffi.d.ts"] },
        }),
        "start.js": 'import "via";\nimport "./index.js";\n',
        "late.js": 'import "./index.js";\nimport "via";\n',
      });
      await symlink(join("..", "ws", "own"), join(modules, "own"));
      await write(join(modules, "via"), {
        "package.json": manifest("via"),
        "index.js": 'import "own";\n',
      });
      await approve(["ws/own"], ["node_modules/via"]);
      await write(app, { "main.ts": 'import "via";\n' });
      await passes(fixture);
      const start = join(own, "start.js");
      await refuses(
        () => fixture.from(start),
        start,
        /was not selected as a module of the package/u,
      );
      const swapped = await fixture.from(join(own, "late.js"));
      assert.equal(swapped.exitStatus, 1);
      assert.match(
        swapped.stderr,
        /ws\/own\/index\.js:1:\d+: error\[OSEO3001\]/u,
      );
      await approve(
        ["node_modules/counter"],
        ["node_modules/wrapper", "ws/lib"],
      );

      // A name that leads into the owner's own directory makes a second
      // instance of its files. Even listed as a wrapper, it may not
      // import the reserved module: that is the owner's alone.
      const sub = join(modules, "counter", "sub");
      await write(sub, {
        "package.json": manifest("sub"),
        "index.js":
          'import { next } from "../native/counter.ffi.js";\n' +
          "export const once = (n) => next(n);\n",
      });
      await symlink(join("counter", "sub"), join(modules, "sub"));
      await write(app, { "main.ts": 'import "counter";\nimport "sub";\n' });
      await approve(["node_modules/counter"], ["node_modules/counter/sub"]);
      await refuses(
        run,
        join(sub, "index.js"),
        /Only a module of the package that declares a binding/u,
      );
      // Its files lie in the owner's tree, but it is not the owner: it
      // may not drop a type-only import of the reserved module either.
      await write(sub, {
        "package.json": manifest("sub", { exports: "./index.ts" }),
        "index.ts":
          'import { type next } from "../native/counter.ffi.js";\n' +
          "export const typed: typeof next | undefined = undefined;\n",
      });
      await rm(join(sub, "index.js"));
      await refuses(run, join(sub, "index.ts"), /type-only import of/u);
      await write(app, { "deep.ts": 'import "counter";\n' });
      await keepsTypes(fixture, join(sub, "index.ts"), [
        ['import "./deep.ts";\nimport "sub";\n', "OSEO3003"],
        ['import "sub";\nimport "./deep.ts";\n', "OSEO3001"],
      ]);
      await rm(sub, { recursive: true });
      await rm(join(modules, "sub"));

      // A package inside another's directory lists the same declaration
      // as the outer one. Alone it is an instance like any other. With
      // both in the graph neither owns the reserved module, in any order.
      const outer = join(modules, "outer");
      await write(outer, {
        "package.json": manifest("outer", {
          oseo: { ffi: ["./sub/native/counter.ffi.d.ts"] },
        }),
        "index.js": "export const ok = 1;\n",
        "sub/package.json": manifest("sub", {
          oseo: { ffi: ["./native/counter.ffi.d.ts"] },
        }),
        "sub/index.js": counter["index.js"],
        "sub/native/counter.ffi.d.ts": declaration,
      });
      await symlink(join("outer", "sub"), join(modules, "sub"));
      await approve(["node_modules/outer/sub"]);
      await write(app, { "main.ts": 'import "sub";\n' });
      await passes(fixture);
      for (const source of [
        'import "sub";\nimport "outer";\n',
        'import "outer";\nimport "sub";\n',
      ]) {
        await write(app, { "main.ts": source });
        await refuses(
          run,
          join(outer, "sub", "index.js"),
          /More than one installed package declares/u,
        );
      }
      // Neither may drop a type-only import of it, in any order.
      await write(outer, {
        "package.json": manifest("outer", {
          exports: "./index.ts",
          oseo: { ffi: ["./sub/native/counter.ffi.d.ts"] },
        }),
        "index.ts":
          'import { type next } from "./sub/native/counter.ffi.js";\n' +
          "export const typed: typeof next | undefined = undefined;\n",
        "sub/index.js": "export const ok = 1;\n",
      });
      await write(app, { "deep.ts": 'import "sub";\n' });
      await keepsTypes(fixture, join(outer, "index.ts"), [
        ['import "sub";\nimport "outer";\n', "OSEO3003"],
        ['import "outer";\nimport "sub";\n', "OSEO3003"],
        // The outer package is parsed before the nested one is seen.
        ['import "outer";\nimport "./deep.ts";\n', "OSEO3003"],
      ]);

      // A module of an approved wrapper changes after it was loaded and
      // before its instance is observed. The approval names the later
      // bytes, which are not the bytes that the build compiles.
      const wrapperFile = join(modules, "wrapper", "index.js");
      const late = wrapper["index.js"] + "// late\n";
      await write(app, { "main.ts": 'import "wrapper";\n' });
      await writeFile(wrapperFile, late);
      await approve(["node_modules/counter"], ["node_modules/wrapper"]);
      await writeFile(wrapperFile, wrapper["index.js"]);
      afterDiscovery = () => writeFile(wrapperFile, late);
      await refuses(run, wrapperFile, /was not read from the bytes/u);
      assert.equal(afterDiscovery, undefined, "the build captured no SDK");
    });
  },
);

test(
  "the approval file is one regular file that does not change",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, approve, cli } = fixture;
      const main = join(app, "main.ts");
      const file = join(app, ffiApprovalFileName);
      const run = () => cli("run");
      const text = await approve(["node_modules/counter"], everyWrapper);
      await passes(fixture);

      // The file is opened by its fixed name and never through a link.
      const elsewhere = join(app, "approved.json");
      await rm(file);
      await writeFile(elsewhere, text);
      await symlink("approved.json", file);
      await refuses(run, main, /cannot be opened as a regular file/u);
      await rm(file);
      await link(elsewhere, file);
      await refuses(run, main, /not a regular file with one name/u);
      await rm(file);
      await mkdir(file);
      await refuses(run, main, /not a regular file|cannot be opened/u);
      await rm(file, { recursive: true });

      // A file that the format refuses approves nothing.
      await writeFile(file, text.replace("  ", " "));
      await refuses(run, main, /Line \d+/u);
      await writeFile(file, text + text);
      await refuses(run, main, /reaches the package binding/u);

      // The file that the build checked is replaced before its tools
      // run. The second read finds other bytes and no C tool starts.
      for (const replace of [
        () => writeFile(file, text.replace('"1"', '"1.0"')),
        () => rm(file),
        () => writeFile(join(modules, "wrapper", "extra.js"), "0;\n"),
        () =>
          writeFile(
            join(modules, "counter", "index.js"),
            counter["index.js"] + "// late\n",
          ),
      ]) {
        await writeFile(file, text);
        const before = started.length;
        afterApproval = replace;
        const result = await run();
        assert.equal(afterApproval, undefined, "the build made no directory");
        assert.equal(result.exitStatus, 1);
        assert.match(
          result.stderr,
          /OSEO3003\]: The (approval file|package at "[\w/]+") changed during/u,
        );
        assert.match(result.stderr, /^file:[^\n]*\/main\.ts:1:\d+: error/u);
        const tools = started.slice(before);
        assert.ok(
          tools.every((tool) => !tool.args.some((a) => /\.[cao]$/u.test(a))),
          JSON.stringify(tools),
        );
        await rm(join(modules, "wrapper", "extra.js"), { force: true });
        await write(join(modules, "counter"), counter);
      }
    });
  },
);

test(
  "a package binding of a system library stays refused",
  { skip },
  async () => {
    await project(async (fixture) => {
      const { app, modules, cli } = fixture;
      await write(join(modules, "counter"), {
        "native/counter.ffi.d.ts": `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function next(value: number, exponent: number): number;
`,
      });
      await write(app, { "main.ts": 'import "counter";\n' });
      const owner = join(modules, "counter", "index.js");
      await refuses(
        () => cli("run"),
        owner,
        /cannot be built\. It binds a system library\..*versions/u,
      );
      // A declaration whose header the project's SDK does not hold.
      await write(join(modules, "counter"), {
        "native/counter.ffi.d.ts": declaration.replace("counter.h", "other.h"),
      });
      await refuses(() => cli("run"), owner, /cannot be built\./u);
      // Inside its owner, an import that names only its types is no
      // request, whether or not the declaration can be built.
      await write(join(modules, "counter"), {
        "package.json": manifest("counter", {
          exports: "./index.ts",
          oseo: { ffi: ["./native/counter.ffi.d.ts"] },
        }),
        "index.ts":
          'import { type next } from "./native/counter.ffi.js";\n' +
          "export const typed: typeof next | undefined = undefined;\n",
      });
      const erased = await cli("build", "--dump-mir");
      assert.equal(erased.stderr, "");
      // A package whose listed declaration is missing cannot be observed.
      await write(join(modules, "counter"), {
        "package.json": manifest("counter", {
          oseo: { ffi: ["./native/absent.ffi.d.ts"] },
        }),
        "index.js": 'import { next } from "./native/absent.ffi.js";\n',
      });
      await refuses(() => cli("run"), owner, /could not be observed/u);
      // A type-only import of the same package still builds.
      await write(app, {
        "main.ts": 'import type { twice } from "counter";\n',
      });
      const typed = await cli("build", "--dump-mir");
      assert.equal(typed.stderr, "");
    });
  },
);
