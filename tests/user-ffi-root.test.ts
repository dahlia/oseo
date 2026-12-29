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

/* eslint-disable no-await-in-loop -- Mutations and builds must be ordered. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
  PreparedNativeRuntimeMismatchError,
} from "../packages/cli/src/index.ts";
import { registerUserFfi } from "../packages/cli/src/user-ffi.ts";
import { readNativeImage } from "../packages/cli/src/native-symbols.ts";
import {
  describeTarget,
  ffiAdapterName,
  targetForExecutionHost,
  type TargetDescription,
  type CompilerHost,
} from "../packages/compiler/src/index.ts";
import { createDenoHost, createNodeHost } from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const host = Object.getOwnPropertyDescriptor(globalThis, "Deno")?.value
  ? createDenoHost()
  : createNodeHost();
const nativeTarget = targetForExecutionHost(host.executionHost!);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const preview = { experimentalUserFfi: true };
const macSanitizer = hostCcLane && nativeTarget?.name === "macos-aarch64";
const math = `// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
`;
const call = 'import { scale } from "./math.ffi.js";\n';
const registration = {
  declarations: ["math.ffi.d.ts"],
  importers: ["main.ts"],
};

async function project(use: (root: string) => Promise<void>) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "oseo-ffi-")));
  const root = join(parent, "app");
  try {
    await mkdir(root);
    await writeFile(join(root, "math.ffi.d.ts"), math);
    await writeFile(join(root, "ffi.json"), JSON.stringify(registration));
    await writeFile(join(root, "main.ts"), call + "scale(3, 2);");
    await use(root);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

function args(root: string, ...options: string[]) {
  return [
    ...options,
    "--module",
    "--experimental-ffi",
    join(root, "ffi.json"),
    join(root, "main.ts"),
  ];
}

test(
  "only an opted-in development build can resolve the binding",
  { skip },
  async () => {
    await project(async (root) => {
      const entry = join(root, "main.ts");
      const request = {
        version: "test",
        args: args(root, "build", "--dump-mir"),
      };
      const closed = await runNativeCli(request, host);
      assert.match(closed.stderr, /OSEO3002.*closed/u);
      const missing = await runNativeCli(
        { version: "test", args: ["build", "--dump-mir", entry] },
        host,
        undefined,
        undefined,
        preview,
      );
      assert.equal(missing.exitStatus, 1);
      const dump = () =>
        runNativeCli(request, host, undefined, undefined, preview);
      const ok = await dump();
      if (macSanitizer) {
        assert.match(ok.stderr, /Pending FFI combination/u);
        return;
      }
      assert.equal(ok.exitStatus, 0, ok.stderr);
      for (const source of [
        "const x = scale;",
        "scale?.(3, 2);",
        "scale(...[3, 2]);",
        "new scale();",
        "export { scale };",
      ]) {
        await writeFile(entry, call + source);
        assert.match((await dump()).stderr, /direct|re-export/u);
      }
      for (const source of [
        'import * as m from "./math.ffi.js";',
        'export * from "./math.ffi.js";',
        'import("./math.ffi.js");',
      ]) {
        await writeFile(entry, source);
        assert.match((await dump()).stderr, /named|dynamic|re-export/iu);
      }
      await writeFile(
        join(root, "wrapper.js"),
        call + "export function f() { return scale(2, 3); }",
      );
      await writeFile(
        join(root, "ffi.json"),
        JSON.stringify({
          ...registration,
          importers: ["main.ts", "wrapper.js"],
        }),
      );
      await writeFile(entry, call + 'import("./wrapper.js");');
      assert.match((await dump()).stderr, /dynamic/iu);
      await mkdir(join(root, "node_modules"));
      const dep = join(root, "node_modules", "dep.js");
      await writeFile(dep, 'import { scale } from "../math.ffi.js";');
      await writeFile(entry, call + 'import "./node_modules/dep.js";');
      assert.match((await dump()).stderr, /dep.js.*trusted/u);
      await writeFile(dep, 'import "../wrapper.js";');
      assert.match((await dump()).stderr, /dep.js.*root/u);
      await writeFile(dep, 'import type { scale } from "../math.ffi.js";');
      assert.equal((await dump()).exitStatus, 0);
      await writeFile(
        entry,
        'import type { scale } from "./math.ffi.js";\nexport const n = 1;',
      );
      const erased = await dump();
      assert.equal(erased.exitStatus, 0, erased.stderr);
      assert.doesNotMatch(erased.stdout, /oseo_ffi/u);
    });
  },
);

const unaliased = "Expected a regular unaliased root file";
const nested = "Nested package outside the root project";
const outside = "Outside the root project";

for (const [file, reason] of [
  ["node_modules/dep.ffi.d.ts", outside],
  ["../outside.ffi.d.ts", outside],
  ["alias.ffi.d.ts", unaliased],
  ["hard.ffi.d.ts", unaliased],
  ["linked/math.ffi.d.ts", unaliased],
  ["nested/math.ffi.d.ts", nested],
  ["alias.ts", unaliased],
  ["hard.ts", unaliased],
  ["linked/main.ts", unaliased],
  ["nested/main.ts", nested],
] as const) {
  test(`registration confines ${file}`, { skip }, async () => {
    await project(async (root) => {
      const declaration = file.endsWith(".d.ts");
      const entry = declaration ? "main.ts" : file;
      const binding = declaration ? file : "math.ffi.d.ts";
      const manifest = join(root, "ffi.json");
      await writeFile(
        manifest,
        JSON.stringify({
          declarations: [binding],
          importers: [entry],
        }),
      );
      await mkdir(join(root, "nested"));
      await writeFile(join(root, "nested", "package.json"), "{}");
      await mkdir(join(root, "node_modules"));
      await symlink(root, join(root, "linked"));
      const target = join(root, file);
      const original = join(
        root,
        "..",
        declaration ? "lib.ffi.d.ts" : "app.ts",
      );
      const request = declaration
        ? "./" + file.slice(0, -5) + ".js"
        : file.includes("/")
          ? "../math.ffi.js"
          : "./math.ffi.js";
      const source = `import { scale } from "${request}"; scale(3, 2);`;
      if (declaration) await writeFile(join(root, entry), source);
      await writeFile(original, declaration ? math : source);
      if (file.startsWith("alias.")) await symlink(original, target);
      else if (file.startsWith("hard.")) await link(original, target);
      else await writeFile(target, declaration ? math : source);
      const options = args(root, "build", "--dump-mir");
      options[options.length - 1] = join(root, entry);
      const result = await runNativeCli(
        { version: "test", args: options },
        host,
        undefined,
        undefined,
        preview,
      );
      assert.equal(result.exitStatus, 1);
      assert.equal(
        result.stderr,
        `${manifest}:1:1: error[OSEO3002]: ${reason}: ${file}\n`,
      );
    });
  });
}

test("root and module URLs agree with the manifest", { skip }, async () => {
  await project(async (parent) => {
    const root = join(parent, "com~apple");
    await mkdir(root);
    await writeFile(
      join(root, "ffi.json"),
      JSON.stringify({
        declarations: ["[m].ffi.d.ts", "a~b.ffi.d.ts"],
        importers: ["[id].ts", "[w~].ts"],
      }),
    );
    for (const file of ["[m].ffi.d.ts", "a~b.ffi.d.ts"])
      await writeFile(join(root, file), math);
    await writeFile(
      join(root, "[id].ts"),
      'import "./[w~].ts"; import { scale } from "./[m].ffi.js"; scale(3, 2);',
    );
    await writeFile(
      join(root, "[w~].ts"),
      'import { scale } from "./a~b.ffi.js"; scale(4, 2);',
    );
    const options = args(root, "build", "--emit-c");
    options[options.length - 1] = join(root, "[id].ts");
    const result = await runNativeCli(
      { version: "test", args: options },
      host,
      undefined,
      undefined,
      preview,
    );
    if (macSanitizer) {
      assert.match(result.stderr, /Pending FFI combination/u);
      return;
    }
    assert.equal(result.exitStatus, 0, result.stderr);
    for (const i of [0, 1]) {
      const unit = await readFile(join(root, `user_ffi_${i}.c`), "utf8");
      assert.match(unit, /OseoResult oseo_ffi_user_/u);
    }
  });
});

test("FFI preserves ordinary module identities", { skip }, async () => {
  await project(async (root) => {
    const entry = join(root, "main.ts");
    await writeFile(entry, 'import "./[lib].js"; import "./%5Blib%5D.js";');
    await writeFile(join(root, "[lib].js"), 'console.log("loaded");');
    const dump = (...options: string[]) =>
      runNativeCli(
        {
          version: "test",
          args: ["build", "--dump-mir", "--module", ...options, entry],
        },
        host,
        undefined,
        undefined,
        preview,
      );
    const ordinary = await dump();
    assert.equal(ordinary.exitStatus, 0, ordinary.stderr);
    const registered = await dump("--experimental-ffi", join(root, "ffi.json"));
    if (macSanitizer) {
      assert.match(registered.stderr, /Pending FFI combination/u);
      return;
    }
    assert.equal(registered.exitStatus, 0, registered.stderr);
    assert.equal(registered.stdout, ordinary.stdout);
  });
});

test("inline type imports do not load FFI modules", { skip }, async () => {
  await project(async (root) => {
    const dump = () =>
      runNativeCli(
        { version: "test", args: args(root, "build", "--dump-mir") },
        host,
        undefined,
        undefined,
        preview,
      );
    const entry = join(root, "main.ts");
    const type = 'import { type scale } from "./math.ffi.js";';
    await writeFile(entry, type);
    const erased = await dump();
    if (macSanitizer) {
      assert.match(erased.stderr, /Pending FFI combination/u);
      return;
    }
    assert.equal(erased.exitStatus, 0, erased.stderr);
    assert.doesNotMatch(erased.stdout, /oseo_ffi/u);
    await writeFile(join(root, "other.ts"), type);
    await writeFile(entry, 'import "./other.ts";');
    assert.equal((await dump()).exitStatus, 0);
    await writeFile(
      entry,
      'import { type A, scale } from "./math.ffi.js"; scale(3, 2);',
    );
    const mixed = await dump();
    assert.equal(mixed.exitStatus, 0, mixed.stderr);
    assert.match(mixed.stdout, /oseo_ffi_user_/u);
    for (const item of [
      'import "./math.ffi.js";',
      'import {} from "./math.ffi.js";',
    ]) {
      await writeFile(entry, type + item);
      assert.match((await dump()).stderr, /Expected a named FFI import/u);
    }
    await writeFile(entry, 'import { type A } from "./missing.js";');
    assert.equal((await dump()).exitStatus, 1);
  });
});

test("user adapters have a distinct symbol namespace", { skip }, async () => {
  await project(async (root) => {
    const result = await runNativeCli(
      { version: "test", args: args(root, "build", "--emit-c") },
      host,
      undefined,
      undefined,
      preview,
    );
    if (macSanitizer) {
      assert.match(result.stderr, /Pending FFI combination/u);
      return;
    }
    assert.equal(result.exitStatus, 0, result.stderr);
    const runtime = defaultComponents.runtime.getRuntimeInput();
    const name = ffiAdapterName(runtime.abiVersion, 0, 0);
    const unit = await readFile(join(root, "user_ffi_0.c"), "utf8");
    for (const source of [result.stdout, unit]) {
      assert.ok(!source.includes(name));
      assert.match(source, /OseoResult oseo_ffi_user_/u);
    }
  });
});

test(
  "registration refuses occupied paths and trusted descriptors",
  { skip },
  async () => {
    await project(async (root) => {
      const dump = () =>
        runNativeCli(
          { version: "test", args: args(root, "build", "--dump-mir") },
          host,
          undefined,
          undefined,
          preview,
        );
      const declaration = join(root, "math.ffi.d.ts");
      for (const path of [
        "ffi-handles/handles",
        "ffi-lease/lease",
        "ffi-format/format_probe",
        "ffi-cstring/cstring_probe",
      ]) {
        const file = new URL(`./fixtures/${path}.ffi.d.ts`, import.meta.url);
        await writeFile(declaration, await readFile(file));
        assert.match((await dump()).stderr, /trusted/u);
      }
      await writeFile(declaration, math);
      await writeFile(join(root, "math.ffi.js"), "export const scale = 1;");
      assert.match((await dump()).stderr, /real module/iu);
    });
  },
);

test("the preview rejects pending combinations", async () => {
  await project(async (root) => {
    await assert.rejects(
      registerUserFfi(
        join(root, "ffi.json"),
        defaultComponents.runtime.getRuntimeInput(),
        describeTarget("macos-aarch64"),
        { ...nativeToolchain, adapter: "host-cc" },
        "checked",
      ),
      /Pending FFI combination.*macos-aarch64.*host-cc.*system/u,
    );
  });
});

const hash = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function fixture(root: string, target: TargetDescription, weak = false) {
  const header = "int add_one(int);\nint user_calls(void);\n";
  const source = join(root, "provider.c");
  await writeFile(
    source,
    header +
      `static int calls;
${weak ? "__attribute__((weak)) " : ""}int add_one(int n) {
  ++calls;
  return n < 100 ? n + 1 : n;
}
int user_calls(void) { return calls; }
`,
  );
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    generatedSourcePath: join(root, "unused.c"),
    runtimeDirectory: root,
    runtimeSourcePaths: [source],
    workingDirectory: root,
    target,
  });
  for (const request of plan.requests.slice(0, -1)) {
    const result = await host.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  const bytes = await readFile(plan.runtimeArchivePath!);
  await mkdir(join(root, "sdk"));
  await writeFile(join(root, "sdk", "add.h"), header);
  await writeFile(join(root, "sdk", "add.a"), bytes);
  const sdk = {
    directory: "sdk",
    id: "test-1",
    target: target.name,
    headers: [{ name: "add.h", sha256: hash(header) }],
    archives: [{ name: "add.a", sha256: hash(bytes) }],
    deploymentDependencies: [],
  };
  const manifest = {
    declarations: ["add.ffi.d.ts", "math.ffi.d.ts"],
    importers: ["main.ts", "other.js"],
    sdk,
  };
  await writeFile(join(root, "ffi.json"), JSON.stringify(manifest));
  await writeFile(
    join(root, "add.ffi.d.ts"),
    `// @oseo-ffi-version 2
// @oseo-ffi-include "add.h"
// @oseo-ffi add_one
// @oseo-ffi-abi (int) -> int
export function inc(n: number): number;
// @oseo-ffi user_calls
// @oseo-ffi-abi () -> int
export function calls(): number;
`,
  );
  await writeFile(
    join(root, "other.js"),
    `import { inc as next } from "./add.ffi.js";
export function other(n) { return next(n); }`,
  );
  await writeFile(
    join(root, "main.ts"),
    call +
      `import { inc, calls } from "./add.ffi.js";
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
  );
  return manifest;
}

test("publication preserves the closed SDK directory", { skip }, async () => {
  await project(async (root) => {
    await fixture(root, nativeTarget!);
    const sdk = join(root, "sdk");
    const alias = join(root, "alias");
    await symlink(sdk, alias);
    const result = await runNativeCli(
      {
        version: "test",
        args: args(root, "build", "-o", join(alias, "program")),
      },
      {
        ...host,
        async run() {
          throw new Error("Unexpected tool.");
        },
      },
      undefined,
      undefined,
      preview,
    );
    assert.match(
      result.stderr,
      macSanitizer ? /no row.*sdk/u : /output.*SDK directory/u,
    );
    assert.deepEqual((await readdir(sdk)).toSorted(), ["add.a", "add.h"]);
  });
});

test("a manifest cannot traverse a symlink and parent", { skip }, async () => {
  await project(async (root) => {
    const directory = join(root, "..", "nested");
    await mkdir(directory);
    await symlink(directory, join(root, "alias"));
    await writeFile(
      join(root, "..", "ffi.json"),
      JSON.stringify({
        declarations: [],
        importers: [],
      }),
    );
    const options = args(root, "build", "--dump-mir");
    options[options.length - 2] = `${root}/alias/../ffi.json`;
    const result = await runNativeCli(
      { version: "test", args: options },
      host,
      undefined,
      undefined,
      preview,
    );
    assert.match(result.stderr, /OSEO3002.*manifest path/u);
  });
});

test("the opened entry must match the root importer", { skip }, async () => {
  await project(async (root) => {
    const directory = join(root, "..", "nested");
    await mkdir(directory);
    await symlink(directory, join(root, "alias"));
    await writeFile(join(root, "..", "main.ts"), call + "scale(4, 5);");
    const options = args(root, "build", "--dump-mir");
    options[options.length - 1] = `${root}/alias/../main.ts`;
    const result = await runNativeCli(
      { version: "test", args: options },
      host,
      undefined,
      undefined,
      preview,
    );
    assert.match(result.stderr, /OSEO3002.*entry/u);
  });
});

test("FFI output cannot occupy a virtual module", { skip }, async () => {
  await project(async (root) => {
    const result = await runNativeCli(
      {
        version: "test",
        args: args(root, "build", "-o", join(root, "math.ffi.js")),
      },
      {
        ...host,
        async run() {
          throw new Error("Unexpected tool.");
        },
      },
      undefined,
      undefined,
      preview,
    );
    assert.match(
      result.stderr,
      macSanitizer ? /Pending FFI combination/u : /virtual FFI module/u,
    );
  });
});

test("an importer keeps its syntax diagnostic", { skip }, async () => {
  await project(async (root) => {
    await writeFile(join(root, "main.ts"), call + "const x =");
    const result = await runNativeCli(
      {
        version: "test",
        args: args(root, "build", "--dump-mir"),
      },
      host,
      undefined,
      undefined,
      preview,
    );
    assert.match(
      result.stderr,
      macSanitizer ? /Pending FFI combination/u : /main\.ts:2:.*OSEO[01]/u,
    );
  });
});

test(
  "a weak archive definition cannot supply a binding",
  { skip },
  async () => {
    await project(async (root) => {
      await fixture(root, nativeTarget!, true);
      let tools = 0;
      const result = await runNativeCli(
        {
          version: "test",
          args: args(root, "run"),
        },
        {
          ...host,
          async run(request) {
            tools++;
            return await host.run(request);
          },
        },
        undefined,
        undefined,
        preview,
      );
      assert.match(
        result.stderr,
        macSanitizer ? /no row.*sdk/u : /one strong SDK definition of add_one/u,
      );
      assert.equal(tools, 0);
    });
  },
);

test(
  "typed and untyped calls share checks and verified providers",
  { skip },
  async () => {
    await project(async (root) => {
      const manifest = await fixture(root, nativeTarget!);
      const emitted = await runNativeCli(
        { version: "test", args: args(root, "build", "--emit-c") },
        host,
        undefined,
        undefined,
        preview,
      );
      if (macSanitizer) {
        assert.match(emitted.stderr, /no row.*sdk/u);
        return;
      }
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.match(emitted.stdout, /extern OseoResult oseo_ffi_/u);
      assert.doesNotMatch(emitted.stdout, /runtime_internal.h/u);
      assert.match(
        await readFile(join(root, "user_ffi_0.c"), "utf8"),
        /runtime_internal.h/u,
      );
      const cache = host.cache!;
      const published: string[] = [];
      const hits: string[] = [];
      const adapters: string[] = [];
      const isolated: CompilerHost = {
        ...host,
        cache: {
          getDirectory: async () => root,
          acquireFileLock: (path) => cache.acquireFileLock(path),
          async hasFile(path) {
            const hit = await cache.hasFile(path);
            if (hit) hits.push(path);
            return hit;
          },
          async publishFile(source, path) {
            await cache.publishFile(source, path);
            published.push(path);
          },
        },
        async run(request) {
          if (request.args.includes("-c")) {
            for (const arg of request.args) {
              const name = arg.match(/user_ffi_[0-9]+\.c$/u)?.[0];
              if (!name) continue;
              const expected = await readFile(join(root, name), "utf8");
              const actual = await readFile(resolve(request.cwd, arg), "utf8");
              assert.equal(actual, expected);
              adapters.push(name);
            }
          }
          return await host.run(request);
        },
      };
      const expected =
        "3 4 16 9\nTypeError\nRangeError\nTypeError\nRangeError\n2\n";
      for (const forced of [false, true]) {
        const result = await runNativeCli(
          {
            version: "test",
            args: args(root, "run"),
            execution: {
              environment: {
                variables: {
                  OSEO_GC_EVERY_SAFEPOINT: forced ? "1" : "0",
                },
              },
            },
          },
          isolated,
          undefined,
          undefined,
          preview,
        );
        assert.equal(result.exitStatus, 0, result.stderr);
        assert.equal(result.stdout, expected);
        assert.deepEqual(
          result.nativeSymbols?.map((s) => [s.symbol, s.kind]),
          [
            ["add_one", "sdk"],
            ["ldexp", "system"],
            ["user_calls", "sdk"],
          ],
        );
      }
      assert.equal(published.length, 1);
      assert.deepEqual(hits, published);
      assert.deepEqual(adapters, [
        "user_ffi_0.c",
        "user_ffi_1.c",
        "user_ffi_0.c",
        "user_ffi_1.c",
      ]);
      const provider = {
        getRuntimeInput: () => ({
          ...defaultComponents.runtime.getRuntimeInput(),
          providerSdk: { ...manifest.sdk, directory: join(root, "sdk") },
        }),
      };
      const prepared = await prepareNativeRuntime(
        isolated,
        nativeToolchain,
        nativeTarget!,
        provider,
        nativeBuildConfiguration,
      );
      const sources = await Promise.all(
        adapters.slice(0, 2).map(async (sourceName) => ({
          sourceName,
          source: await readFile(join(root, sourceName), "utf8"),
        })),
      );
      const standalone = await runNativeUnits(
        {
          sources: [
            { sourceName: "main.c", source: emitted.stdout },
            ...sources,
          ],
          prebuiltObjectPaths: [],
        },
        "main.c",
        isolated,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        undefined,
        provider,
      );
      assert.equal(standalone.exitStatus, 0, standalone.stderr);
      assert.equal(standalone.stdout, expected);
      const config = join(root, "ffi.json");
      await writeFile(
        config,
        JSON.stringify({
          ...manifest,
          sdk: { ...manifest.sdk, id: "test-2" },
        }),
      );
      await assert.rejects(
        runNativeCli(
          { version: "test", args: args(root, "run") },
          isolated,
          undefined,
          undefined,
          { ...preview, preparedRuntime: prepared },
        ),
        PreparedNativeRuntimeMismatchError,
      );
      await writeFile(config, JSON.stringify(manifest));
      await writeFile(join(root, "sdk", "add.h"), "int other(void);");
      const stale = await runNativeCli(
        { version: "test", args: args(root, "run") },
        host,
        undefined,
        undefined,
        preview,
      );
      assert.match(stale.stderr, /digest/u);
    });
  },
);

test(
  "user adapters cross-link with a static musl provider",
  {
    skip:
      nativeTarget == null || hostCcLane
        ? "requires a supported native host"
        : false,
  },
  async () => {
    await project(async (root) => {
      const target = describeTarget("linux-aarch64-musl");
      await fixture(root, target);
      const text = await runNativeCli(
        { version: "test", args: args(root, "build", "--emit-c") },
        host,
        undefined,
        undefined,
        preview,
      );
      assert.match(text.stderr, /SDK target differs/u);
      const output = join(root, "linked");
      const result = await runNativeCli(
        {
          version: "test",
          args: args(root, "build", "--target", target.name, "-o", output),
        },
        host,
        undefined,
        undefined,
        preview,
      );
      assert.equal(result.exitStatus, 0, result.stderr);
      const image = readNativeImage(target, await readFile(output));
      assert.deepEqual(image.libraries, []);
      assert.ok(image.defined.has("add_one"));
    });
  },
);
