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

/**
 * The root-project FFI fixture, and a smoke that builds and runs it with a
 * packaged `oseo`. A second project installs a package that declares a
 * binding, once with npm and once with pnpm, and approves it. The release
 * staging runs the smoke through the installed npm CLI and through the
 * offline standalone archive. By hand:
 *
 *     node tools/smoke-ffi.ts ZIG OSEO [ARG...]
 *
 * `npm` and `pnpm` must be on the search path. Both install packed tarballs
 * from disk with their offline modes, so nothing needs a network.
 * `ZIG` is an installed Zig executable. `OSEO` and its arguments are the
 * command to test, such as `node "$PWD/node_modules/@oseo/cli/dist/main.js"`.
 * The command runs in the project's directory, so its paths must be absolute.
 */

import assert from "node:assert/strict";
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import type { NativeSdk, TargetName } from "../packages/compiler/src/index.ts";

/** The only header of the project's SDK, *sdk/add.h*. */
export const ffiProjectHeader: string = `int add_one(int);
int user_calls(void);
`;

/** The C source of the project's only archive, *sdk/add.a*. */
export const ffiProjectProvider: string = `${ffiProjectHeader}static int calls;
int add_one(int n) {
  ++calls;
  return n < 100 ? n + 1 : n;
}
int user_calls(void) { return calls; }
`;

interface FfiProjectSources {
  readonly "add.ffi.d.ts": string;
  readonly "main.ts": string;
  readonly "math.ffi.d.ts": string;
  readonly "other.js": string;
}

/**
 * The project's own sources. Two modules call the archive, one typed and
 * one not, and one calls the system's `ldexp()`.
 */
export const ffiProjectSources: FfiProjectSources = {
  "math.ffi.d.ts": `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
`,
  "add.ffi.d.ts": `// @oseo-ffi-version 2
// @oseo-ffi-include "add.h"
// @oseo-ffi add_one
// @oseo-ffi-abi (int) -> int
export function inc(n: number): number;
// @oseo-ffi user_calls
// @oseo-ffi-abi () -> int
export function calls(): number;
`,
  "other.js": `import { inc as next } from "./add.ffi.js";
export function other(n) { return next(n); }`,
  "main.ts": `import { scale } from "./math.ffi.js";
import { inc, calls } from "./add.ffi.js";
import { other } from "./other.js";
function typed(n: number) { return inc(n); }
function shadow(inc) { return inc(9); }
console.log(typed(2), other(3), scale(2, 3), shadow(x => x));
for (const f of [typed, other]) {
  try { f({valueOf() { console.log("converted"); }}); }
  catch (e) { console.log(e.name); }
  try { f(0.5); } catch (e) { console.log(e.name); }
}
console.log(calls());`,
};

/** What the project prints. Refused calls leave the last number at two. */
export const ffiProjectOutput =
  "3 4 16 9\nTypeError\nRangeError\nTypeError\nRangeError\n2\n";

/** The project's registration, as its *ffi.json* spells it. */
export interface FfiProjectManifest {
  readonly declarations: readonly string[];
  readonly importers: readonly string[];
  readonly sdk: NativeSdk;
}

function sha256(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The header of the archive that the installed package ships. */
const counterHeader = "int counter_next(int);\n";

const counterProvider = `${counterHeader}int counter_next(int n) {
  return n < 1000 ? n + 1 : n;
}
`;

/** The name and version of a package and what it imports of the others. */
interface PackageFields {
  readonly name: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly oseo?: { readonly ffi: readonly string[] };
}

type PackageFiles = Readonly<Record<string, string | Uint8Array>>;

/** A package whose only module forwards to one dependency. */
function wrapper(
  name: string,
  dependency: string,
  source: string,
): readonly [PackageFields, PackageFiles] {
  return [
    { name, version: "1.0.0", dependencies: { [dependency]: "^1.0.0" } },
    { "index.js": source },
  ];
}

/**
 * The packages, as their authors write them. `counter` declares the
 * binding. `doubler` calls it through `counter`, and `relay` through
 * `doubler`. `stranger` is one more importer of `counter`.
 */
function packageSources(
  archive: Uint8Array,
): readonly (readonly [PackageFields, PackageFiles])[] {
  const counter = (version: string): readonly [PackageFields, PackageFiles] => [
    { name: "counter", version, oseo: { ffi: ["./native/counter.ffi.d.ts"] } },
    {
      "index.js":
        'import { next } from "./native/counter.ffi.js";\n' +
        "export function count(n) { return next(n); }\n",
      "native/counter.ffi.d.ts": `// @oseo-ffi-version 2
// @oseo-ffi-include "counter.h"
// @oseo-ffi counter_next
// @oseo-ffi-abi (int) -> int
export function next(n: number): number;
`,
      "native/sdk/counter.h": counterHeader,
      "native/sdk/counter.a": archive,
    },
  ];
  return [
    counter("1.0.0"),
    counter("1.0.1"),
    wrapper(
      "doubler",
      "counter",
      'import { count } from "counter";\n' +
        "export const twice = (n) => count(count(n));\n",
    ),
    wrapper("relay", "doubler", 'export { twice } from "doubler";\n'),
    wrapper("stranger", "counter", 'export { count } from "counter";\n'),
  ];
}

/** The entries of the consumer. Only the first may reach the binding. */
const consumerSources = {
  "main.ts": `import { count } from "counter";
import { twice } from "doubler";
console.log(count(1), twice(40));
try { count(0.5); } catch (e) { console.log(e.name); }
`,
  "relay.ts": 'import { twice } from "relay";\nconsole.log(twice(1));\n',
  "stranger.ts": 'import { count } from "stranger";\nconsole.log(count(1));\n',
} as const;

const consumerOutput = "2 42\nRangeError\n";

/** Write the project around an archive that was built for `target`. */
export async function writeFfiProject(
  root: string,
  target: TargetName,
  archive: Uint8Array,
): Promise<FfiProjectManifest> {
  const manifest: FfiProjectManifest = {
    declarations: ["add.ffi.d.ts", "math.ffi.d.ts"],
    importers: ["main.ts", "other.js"],
    sdk: {
      directory: "sdk",
      id: "test-1",
      target,
      headers: [{ name: "add.h", sha256: sha256(ffiProjectHeader) }],
      archives: [{ name: "add.a", sha256: sha256(archive) }],
      deploymentDependencies: [],
    },
  };
  await mkdir(join(root, "sdk"));
  await Promise.all([
    writeFile(join(root, "sdk", "add.h"), ffiProjectHeader),
    writeFile(join(root, "sdk", "add.a"), archive),
    writeFile(join(root, "ffi.json"), JSON.stringify(manifest)),
    ...Object.entries(ffiProjectSources).map(([name, source]) =>
      writeFile(join(root, name), source),
    ),
  ]);
  return manifest;
}

/** A packaged `oseo` and the environment that it runs in. */
export interface SmokeCommand {
  /** The executable and any arguments before the CLI's own. */
  readonly command: readonly [string, ...string[]];
  /** Replaces the whole environment when it is given. */
  readonly env?: NodeJS.ProcessEnv;
}

/** Oseo's name for this host and Zig's. */
function hostTarget(): readonly [oseo: TargetName, zig: string] {
  if (process.platform === "linux" && process.arch === "x64")
    return ["linux-x86_64-gnu", "x86_64-linux-gnu"];
  if (process.platform === "darwin" && process.arch === "arm64")
    return ["macos-aarch64", "aarch64-macos"];
  throw new Error(`Unsupported FFI host: ${process.platform}/${process.arch}.`);
}

/** How a smoke calls the packaged `oseo` in one project. */
interface SmokeProject {
  readonly root: string;
  run(...args: string[]): SpawnSyncReturns<string>;
  /** Run and build the entry in each configuration, and compare output. */
  builds(output: string): void;
  /** A build that must fail for a reason and leave no executable. */
  refuse(reason: RegExp, ...args: string[]): Promise<string>;
}

function smokeProject(
  root: string,
  zig: string,
  { command: [executable, ...prefix], env = process.env }: SmokeCommand,
  configurations: readonly ("checked" | "optimized")[],
): SmokeProject {
  const run = (...args: string[]) =>
    spawnSync(executable, [...prefix, ...args], {
      cwd: root,
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10 * 60 * 1000,
    });
  return {
    root,
    run,
    builds(output) {
      for (const configuration of configurations) {
        const native = ["--zig", zig, "--build-config", configuration];
        const shared = [...native, "--ffi", "ffi.json"];
        const ran = run("run", ...shared, "main.ts");
        assert.equal(ran.stderr, "");
        assert.equal(ran.stdout, output);
        assert.equal(ran.status, 0);
        const name = `program-${configuration}`;
        const built = run("build", ...shared, "-o", name, "main.ts");
        assert.equal(built.stderr, "");
        assert.equal(built.status, 0);
        assert.equal(
          execFileSync(join(root, name), { encoding: "utf8" }),
          output,
        );
      }
    },
    async refuse(reason, ...args) {
      const refused = run("build", "--zig", zig, "-o", "no", ...args);
      assert.equal(refused.status, 1, refused.stderr);
      assert.equal(refused.stdout, "");
      assert.match(refused.stderr, reason);
      await assert.rejects(access(join(root, "no")));
      return refused.stderr;
    },
  };
}

/**
 * Build and run the projects with a packaged `oseo` in the configurations
 * given, then check what the same executable must refuse. `directory` must
 * exist and be empty.
 */
export async function smokeFfi(
  directory: string,
  zig: string,
  command: SmokeCommand,
  configurations: readonly ("checked" | "optimized")[],
): Promise<void> {
  const [target, zigTarget] = hostTarget();
  const parent = await realpath(directory);
  const native = join(parent, "native");
  const root = join(parent, "app");
  await Promise.all([mkdir(native), mkdir(root)]);
  const tool = (...args: string[]) =>
    execFileSync(zig, args, {
      cwd: native,
      env: command.env,
      stdio: ["ignore", "ignore", "inherit"],
    });
  const archive = async (name: string, source: string) => {
    await writeFile(join(native, `${name}.c`), source);
    const compile = ["cc", "-target", zigTarget, "-O2", "-c"];
    tool(...compile, `${name}.c`, "-o", `${name}.o`);
    tool("ar", "rcs", `${name}.a`, `${name}.o`);
    return await readFile(join(native, `${name}.a`));
  };
  await writeFfiProject(root, target, await archive("add", ffiProjectProvider));
  const { builds, refuse } = smokeProject(root, zig, command, configurations);
  builds(ffiProjectOutput);

  // The option is the only way in, and it grants what the file lists.
  await refuse(/OSEO3001.*could not be read/u, "main.ts");
  const other = ["--target", "linux-aarch64-musl", "--ffi", "ffi.json"];
  await refuse(/OSEO3002.*SDK target differs/u, ...other, "main.ts");
  await writeFile(
    join(root, "outside.js"),
    'import { inc } from "./add.ffi.js"; inc(1);',
  );
  await refuse(/OSEO\d+.*trusted/u, "--ffi", "ffi.json", "outside.js");
  await writeFile(join(root, "sdk", "add.h"), `${ffiProjectHeader}\n`);
  await refuse(/OSEO\d+.*digest/u, "--ffi", "ffi.json", "main.ts");
  // No refusal may leave an adapter or an output in the project.
  const files = new Set(await readdir(root));
  for (const configuration of configurations)
    files.delete(`program-${configuration}`);
  const expected = [...Object.keys(ffiProjectSources), "ffi.json", "sdk"];
  assert.deepEqual(
    [...files].toSorted(),
    [...expected, "outside.js"].toSorted(),
  );

  const packed = join(parent, "packed");
  await mkdir(packed);
  await packPackages(packed, await archive("counter", counterProvider));
  const identities: string[] = [];
  for (const manager of ["npm", "pnpm"] as const) {
    const consumer = join(parent, manager);
    // eslint-disable-next-line no-await-in-loop -- One project at a time.
    await mkdir(consumer);
    const project = smokeProject(consumer, zig, command, configurations);
    // eslint-disable-next-line no-await-in-loop -- One project at a time.
    identities.push(await smokeInstalledFfi(project, manager, target));
  }
  // The same tarball has one content, whoever unpacked it.
  assert.equal(identities[0], identities[1]);
}

/** Environment of a package manager that cannot reach a registry. */
function offlineEnvironment(scratch: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    npm_config_cache: join(scratch, "npm-cache"),
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_userconfig: join(scratch, "no-npmrc"),
  };
}

/** Pack each package as its author would, into *NAME-VERSION.tgz*. */
async function packPackages(
  packed: string,
  archive: Uint8Array,
): Promise<void> {
  for (const [fields, files] of packageSources(archive)) {
    const source = join(packed, "src", `${fields.name}-${fields.version}`);
    const all = {
      ...files,
      "package.json": JSON.stringify({
        ...fields,
        type: "module",
        exports: "./index.js",
        files: ["index.js", "native"],
      }),
    } satisfies PackageFiles;
    for (const [path, contents] of Object.entries(all)) {
      // eslint-disable-next-line no-await-in-loop -- Order is not at issue.
      await mkdir(dirname(join(source, path)), { recursive: true });
      // eslint-disable-next-line no-await-in-loop -- As above.
      await writeFile(join(source, path), contents);
    }
    execFileSync(
      "npm",
      ["pack", "--silent", "--ignore-scripts", "--pack-destination", packed],
      {
        cwd: source,
        env: offlineEnvironment(packed),
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
  }
}

/** Install the packed packages with one version of `counter`. */
async function install(
  root: string,
  manager: "npm" | "pnpm",
  version: string,
): Promise<void> {
  const packed = join(dirname(root), "packed");
  const tarballs = Object.fromEntries(
    ["counter", "doubler", "relay", "stranger"].map((name) => [
      name,
      `file:../packed/${name}-${name === "counter" ? version : "1.0.0"}.tgz`,
    ]),
  );
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ private: true, type: "module", dependencies: tarballs }),
  );
  // A dependency of a dependency would come from a registry. npm takes the
  // installed copy that satisfies it, and pnpm has to be told to.
  const overrides = Object.entries(tarballs).map(
    ([name, file]) => `  ${name}: "${file}"\n`,
  );
  if (manager === "pnpm") {
    await writeFile(
      join(root, "pnpm-workspace.yaml"),
      `overrides:\n${overrides.join("")}`,
    );
  }
  const options =
    manager === "npm"
      ? ["--no-audit", "--no-fund"]
      : ["--no-frozen-lockfile", "--store-dir", join(packed, "pnpm-store")];
  execFileSync(
    manager,
    ["install", "--offline", "--ignore-scripts", ...options],
    {
      cwd: root,
      env: offlineEnvironment(packed),
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
}

/** One record of the listing that `--dump-ffi` prints. */
interface ListedPackage {
  readonly instancePath: string;
  readonly name: string;
  readonly version: string;
  readonly contentDigest: string;
  readonly bindings: readonly {
    readonly nativeInputs: {
      readonly owner: string;
      readonly sdk: string;
      readonly deploymentDependencies: readonly string[];
    };
  }[];
}

const approvalFile = "oseo-ffi-approval.json";

/**
 * Write the approval as a person does who has reviewed the listing: take
 * over each record and choose the versions of the SDK that may follow.
 */
async function approveReviewed(
  root: string,
  listed: readonly ListedPackage[],
): Promise<void> {
  const packages = listed.map((entry) => ({
    ...entry,
    bindings: entry.bindings.map((binding) => {
      const { owner, sdk, deploymentDependencies } = binding.nativeInputs;
      const versions = { atLeast: "1", below: "2" };
      return {
        ...binding,
        nativeInputs: { owner, sdk, versions, deploymentDependencies },
      };
    }),
  }));
  await writeFile(
    join(root, approvalFile),
    `${JSON.stringify({ oseoFfiApproval: 1, packages }, null, 2)}\n`,
  );
}

/**
 * Install the packages into a new consumer project, approve the binding,
 * and run it. Then check each change after which the approval must not
 * hold. Returns the identity of `counter` without its place.
 */
async function smokeInstalledFfi(
  { root, run, builds, refuse }: SmokeProject,
  manager: "npm" | "pnpm",
  target: TargetName,
): Promise<string> {
  await install(root, manager, "1.0.0");
  await Promise.all(
    Object.entries(consumerSources).map(([name, source]) =>
      writeFile(join(root, name), source),
    ),
  );
  // The consumer copies the archive that the package ships and registers
  // it as an SDK of the project.
  const installed = await realpath(join(root, "node_modules", "counter"));
  await cp(join(installed, "native", "sdk"), join(root, "sdk"), {
    recursive: true,
  });
  const entry = async (name: string) => ({
    name,
    sha256: sha256(await readFile(join(root, "sdk", name))),
  });
  const registration: FfiProjectManifest = {
    declarations: [],
    importers: [],
    sdk: {
      directory: "sdk",
      id: "counter-1.0",
      target,
      headers: [await entry("counter.h")],
      archives: [await entry("counter.a")],
      deploymentDependencies: [],
    },
  };
  await writeFile(join(root, "ffi.json"), JSON.stringify(registration));
  const registered = ["--ffi", "ffi.json"];

  // Installing and registering approve nothing, and neither does a review.
  const refuseMain = (reason: RegExp) =>
    refuse(reason, ...registered, "main.ts");
  await refuse(/OSEO3001/u, "main.ts");
  await refuseMain(/OSEO3003.*has no approval file/u);
  const before = (await readdir(root)).toSorted();
  const review = (source: string) => {
    const result = run("build", "--dump-ffi", ...registered, source);
    assert.equal(result.stderr, "");
    assert.equal(result.status, 0);
    // SAFETY: the shape is checked by every use below and by the builds.
    return JSON.parse(result.stdout) as {
      readonly observed: readonly ListedPackage[];
    };
  };
  const { observed } = review("main.ts");
  assert.deepEqual((await readdir(root)).toSorted(), before);
  await refuseMain(/OSEO3003.*has no approval file/u);
  assert.deepEqual(
    observed.map(({ name, bindings }) => [name, bindings.length]),
    [
      ["counter", 1],
      ["doubler", 0],
    ],
  );

  await approveReviewed(root, observed);
  builds(consumerOutput);

  // Another importer needs a record of its own, whether it imports the
  // package itself or reaches it through an approved wrapper.
  const unnamed = /OSEO3003.*No approval names the wrapper/u;
  for (const importer of ["stranger", "relay"]) {
    // eslint-disable-next-line no-await-in-loop -- Builds are ordered.
    const refused = await refuse(unnamed, ...registered, `${importer}.ts`);
    assert.match(refused, new RegExp(`wrapper at "[^"]*/${importer}"`, "u"));
  }
  // The same holds for the wrapper that was approved, without its record.
  const [counter] = observed;
  assert.ok(counter != null);
  await approveReviewed(root, [
    {
      ...counter,
      bindings: counter.bindings.map((b) => ({ ...b, wrappers: [] })),
    },
  ]);
  await refuseMain(unnamed);
  await approveReviewed(root, observed);

  // One byte of the package changes. The file is replaced and not written
  // in place, because pnpm may have linked it to its store.
  const module = join(installed, "index.js");
  const source = await readFile(module);
  const replace = async (contents: string | Uint8Array) => {
    await rm(module);
    await writeFile(module, contents);
  };
  await replace(`${source.toString("utf8")}\n`);
  await refuseMain(/OSEO3003.*contentDigest differs/u);
  await replace(source);
  assert.deepEqual(review("main.ts").observed, observed);

  // Another version with the same modules is another package.
  await install(root, manager, "1.0.1");
  // npm puts it at the same path, and pnpm at another one.
  await refuseMain(
    manager === "npm"
      ? /version is approved as "1\.0\.0" and observed as "1\.0\.1"/u
      : /OSEO3003.*No approval names .*1\.0\.1/u,
  );
  const [next] = review("main.ts").observed;
  assert.equal(next?.version, "1.0.1");
  assert.notEqual(next?.contentDigest, counter.contentDigest);
  return [counter.name, counter.version, counter.contentDigest].join(" ");
}

if (
  process.argv[1] != null &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [, , zig, executable, ...args] = process.argv;
  if (zig == null || executable == null)
    throw new Error("Usage: node tools/smoke-ffi.ts ZIG OSEO [ARG...]");
  const scratch = await mkdtemp(join(tmpdir(), "oseo-ffi-smoke-"));
  try {
    await smokeFfi(scratch, resolve(zig), { command: [executable, ...args] }, [
      "checked",
      "optimized",
    ]);
    console.log("Passed the root-project and installed-package FFI smoke.");
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}
