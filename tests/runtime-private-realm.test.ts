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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  defaultComponents,
  prepareNativeRuntime,
  runNativeUnits,
} from "../packages/cli/src/index.ts";
import {
  describeTarget,
  findPrivateIntrinsicModule,
  targetForExecutionHost,
  type CompilerHost,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { elfSymbols } from "./helpers/elf-symbols.ts";
import { runNativeCli } from "./native-cli.ts";
import {
  hostCcLane,
  nativeBuildConfiguration,
  nativeToolchain,
} from "./native-toolchain.ts";

const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const crossSkip =
  nativeTarget == null || hostCcLane
    ? "requires a supported native host"
    : false;
const baseHost = process.versions.deno ? createDenoHost() : createNodeHost();
const fixtures = new URL("fixtures/private-realm/", import.meta.url);
const realmModuleId = "oseo:private/realm";
const helpers = [
  "oseo_private_realm_throw_error",
  "oseo_private_realm_throw_range_error",
  "oseo_private_realm_throw_syntax_error",
  "oseo_private_realm_throw_type_error",
  "oseo_private_realm_throw_uri_error",
  "oseo_private_realm_create_promise",
  "oseo_private_realm_resolve_promise",
  "oseo_private_realm_reject_promise",
];

interface Workspace {
  readonly directory: string;
  /** Uses an archive cache that no other test shares. */
  readonly host: CompilerHost;
  /** Published archives that a later build found in the cache. */
  readonly found: readonly string[];
  /** Runtime archives published so far. */
  readonly published: readonly string[];
  readonly runtime: RuntimeInputProvider;
}

/** Compose the default runtime with one entry under both policies. */
async function withRuntime(
  source: string,
  body: (workspace: Workspace) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "oseo-private-realm-"));
  const cache = baseHost.cache;
  assert.ok(cache);
  const found: string[] = [];
  const published: string[] = [];
  try {
    const generatedInputs = await Promise.all(
      (["enabled", "disabled"] as const).map(async (specialization) => {
        const url = pathToFileURL(join(directory, `${specialization}.js`));
        await writeFile(url, source);
        return {
          kind: "private-ffi-entry" as const,
          name: `realm_${specialization}.c`,
          exportName: "entry",
          symbol: `oseo_private_entry_ffi_realm_${specialization}`,
          specialization,
          url,
        };
      }),
    );
    await body({
      directory,
      host: {
        ...baseHost,
        cache: {
          acquireFileLock: (path) => cache.acquireFileLock(path),
          getDirectory: async () => directory,
          hasFile: async (path) => {
            const exists = await cache.hasFile(path);
            if (exists) found.push(path);
            return exists;
          },
          publishFile: async (from, to) => {
            await cache.publishFile(from, to);
            published.push(to);
          },
        },
      },
      found,
      published,
      runtime: {
        getRuntimeInput: () => ({
          ...defaultComponents.runtime.getRuntimeInput(),
          generatedInputs,
          privateIntrinsicModule: {
            canonicalId: realmModuleId,
            trustedImporters: generatedInputs.map(({ url }) => url.href),
          },
        }),
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const readFixture = (name: string) => readFile(new URL(name, fixtures), "utf8");

test("the module table lists the closed set of realm services", () => {
  const module = findPrivateIntrinsicModule(realmModuleId);
  assert.equal(module?.header, "runtime_private_realm.h");
  assert.deepEqual(
    Object.entries(module?.exports ?? {}).map(
      ([name, { arity, helper, activation }]) => [
        name,
        arity,
        helper,
        activation,
      ],
    ),
    [
      ["throwError", 1, helpers[0], undefined],
      ["throwRangeError", 1, helpers[1], undefined],
      ["throwSyntaxError", 1, helpers[2], undefined],
      ["throwTypeError", 1, helpers[3], undefined],
      ["throwURIError", 1, helpers[4], undefined],
      ["createPromise", 0, helpers[5], undefined],
      ["resolvePromise", 2, helpers[6], undefined],
      ["rejectPromise", 2, helpers[7], undefined],
    ],
  );
});

test(
  "one entry throws and settles in the realm of its caller",
  { skip },
  async () => {
    assert.ok(nativeTarget);
    await withRuntime(await readFixture("entry.js"), async (workspace) => {
      const { directory, found, host, published, runtime } = workspace;
      const driver = await readFixture("driver.c");
      const prepare = () =>
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget,
          runtime,
          nativeBuildConfiguration,
        );
      const prepared = await prepare();
      const run = () =>
        runNativeUnits(
          {
            sources: [{ source: driver, sourceName: "driver.c" }],
            prebuiltObjectPaths: [],
          },
          "driver.c",
          host,
          nativeToolchain,
          "enabled",
          prepared,
          nativeBuildConfiguration,
          undefined,
          runtime,
        );
      const cold = await run();
      assert.equal(cold.exitStatus, 0, cold.stderr);
      assert.match(cold.stdout, /private realm services ok\n$/u);
      assert.match(cold.stderr, /error\[OSEO2001\]: TypeError: uncaught\n/u);
      assert.match(cold.stderr, /OSEO_THROWN TypeError\n$/u);
      assert.equal(published.length, 1, "the cold run publishes an archive");
      const lookups = found.length;
      const warm = await run();
      assert.equal(warm.exitStatus, 0, warm.stderr);
      assert.equal(warm.stdout, cold.stdout);
      assert.deepEqual(found.slice(lookups), published, "it is reused");
      assert.equal(published.length, 1, "it is not published again");

      const unit = prepared.assets.find(({ name }) => /enabled/u.test(name));
      assert.match(unit?.contents ?? "", /runtime_private_realm\.h/u);
      assert.match(unit?.contents ?? "", /private realm registration sha256/u);

      // The user program's own unit still links against this runtime.
      const program = join(directory, "program.js");
      await writeFile(program, "console.log(6 * 7);\n");
      const emitted = await runNativeCli(
        { args: ["build", "--emit-c", program], version: "0.0.0" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(emitted.exitStatus, 0, emitted.stderr);
      assert.doesNotMatch(emitted.stdout, /oseo_private_/u);
      const linked = await runNativeUnits(
        {
          sources: [{ source: emitted.stdout, sourceName: "generated.c" }],
          prebuiltObjectPaths: [],
        },
        program,
        host,
        nativeToolchain,
        "enabled",
        prepared,
        nativeBuildConfiguration,
        undefined,
        runtime,
      );
      assert.equal(linked.exitStatus, 0, linked.stderr);
      assert.equal(linked.stdout, "42\n");

      // An edited entry stops the build that still holds the preparation.
      await writeFile(
        join(directory, "enabled.js"),
        `${await readFixture("entry.js")}// edited\n`,
      );
      await assert.rejects(run(), /generated runtime input/iu);
      assert.notEqual((await prepare()).archiveKey, prepared.archiveKey);
    });
  },
);

const importTypeError = `
import { throwTypeError as fail } from "${realmModuleId}";
export function entry(mode, message) {`;

// Generation refuses each entry before it selects a native tool.
test("an entry cannot select an error kind at run time", async () => {
  const cases = [
    // The kind is the import name, so a computed kind has no spelling.
    [
      `import { throwTypeError, throwRangeError } from "${realmModuleId}";
export function entry(mode, message) {
  const fail = mode ? throwTypeError : throwRangeError;
  fail(message);
}`,
      /only be called directly/u,
    ],
    [
      `import * as realm from "${realmModuleId}";
export function entry(kind, message) { realm[kind](message); }`,
      /Expected named FFI imports/u,
    ],
    ...["throwEvalError", "throwAggregateError", "throwIntrinsic"].map(
      (name) =>
        [
          `import { ${name} as fail } from "${realmModuleId}";
export function entry(mode, message) { fail(message); }`,
          /Unknown private realm intrinsic import/u,
        ] as const,
    ),
    [`${importTypeError} return fail; }`, /only be called directly/u],
    [`${importTypeError} new fail(message); }`, /only be called directly/u],
    [`${importTypeError} fail?.(message); }`, /only be called directly/u],
    [`${importTypeError} fail(); }`, /requires exactly 1 argument\./u],
    [
      `${importTypeError} fail(message, 1); }`,
      /requires exactly 1 argument\./u,
    ],
    [
      `import { createPromise } from "${realmModuleId}";
export function entry() { return createPromise(1); }`,
      /createPromise requires exactly 0 arguments/u,
    ],
  ] as const;
  await Promise.all(
    cases.map(([source, message]) =>
      withRuntime(source, async ({ host, runtime }) => {
        await assert.rejects(
          prepareNativeRuntime(
            host,
            nativeToolchain,
            nativeTarget ?? describeTarget("linux-x86_64-gnu"),
            runtime,
            nativeBuildConfiguration,
          ),
          message,
          source,
        );
      }),
    ),
  );
});

test("a realm import needs an authorized runtime entry", async () => {
  await withRuntime(
    await readFixture("entry.js"),
    async ({ host, runtime }) => {
      const { privateIntrinsicModule, ...unauthorized } =
        runtime.getRuntimeInput();
      assert.ok(privateIntrinsicModule);
      await assert.rejects(
        prepareNativeRuntime(
          host,
          nativeToolchain,
          nativeTarget ?? describeTarget("linux-x86_64-gnu"),
          { getRuntimeInput: () => unauthorized },
          nativeBuildConfiguration,
        ),
        /absent from the closed source snapshot/u,
      );
    },
  );
});

test("user modules cannot reach the realm services", { skip }, async () => {
  await withRuntime(
    await readFixture("entry.js"),
    async ({ directory, host, published, runtime }) => {
      for (const [index, source] of [
        `import { throwTypeError } from "${realmModuleId}";`,
        `import * as realm from "${realmModuleId}";`,
        `export * from "${realmModuleId}";`,
        `await import("${realmModuleId}");`,
      ].entries()) {
        const program = join(directory, `user-${index}.mjs`);
        // eslint-disable-next-line no-await-in-loop -- Ordered refusals.
        await writeFile(program, `${source}\nconsole.log("ran");\n`);
        // eslint-disable-next-line no-await-in-loop -- Ordered refusals.
        const refused = await runNativeCli(
          { args: ["run", program], version: "0.0.0" },
          host,
          undefined,
          undefined,
          { runtime },
        );
        assert.equal(refused.exitStatus, 1, source);
        assert.equal(refused.stdout, "", source);
        assert.match(
          refused.stderr,
          /error\[OSEO1001\]: Module absent from the closed source snapshot/u,
          source,
        );
      }
      assert.deepEqual(published, []);
    },
  );
});

test(
  "cross-links the realm services for static AArch64 Linux",
  { skip: crossSkip },
  async () => {
    await withRuntime(
      await readFixture("entry.js"),
      async ({ directory, host, runtime }) => {
        const target = describeTarget("linux-aarch64-musl");
        const prepared = await prepareNativeRuntime(
          host,
          nativeToolchain,
          target,
          runtime,
          "optimized",
        );
        const sourcePath = join(directory, "driver.c");
        await writeFile(sourcePath, await readFixture("driver.c"));
        await Promise.all(
          prepared.assets.map((asset) =>
            writeFile(join(directory, asset.name), asset.contents),
          ),
        );
        const plan = nativeToolchain.createBuildPlan({
          buildConfiguration: "optimized",
          workingDirectory: directory,
          generatedSourcePath: sourcePath,
          runtimeDirectory: directory,
          runtimeSourcePaths: prepared.assets
            .filter((asset) => asset.kind === "source")
            .map((asset) => join(directory, asset.name)),
          target,
        });
        for (const request of plan.requests) {
          // eslint-disable-next-line no-await-in-loop -- Ordered native steps.
          const result = await host.run(request);
          assert.equal(result.exitStatus, 0, result.stderr);
        }
        const image = await readFile(plan.executablePath);
        assert.equal(image.readUInt16LE(18), 183, "AArch64 ELF machine");
        const headers = Number(image.readBigUInt64LE(32));
        for (let index = 0; index < image.readUInt16LE(56); index++) {
          const type = image.readUInt32LE(
            headers + index * image.readUInt16LE(54),
          );
          assert.ok(type !== 2 && type !== 3, "no dynamic loader");
        }
        const symbols = elfSymbols(image);
        for (const name of [
          ...helpers,
          "oseo_private_entry_ffi_realm_enabled",
          "oseo_private_entry_ffi_realm_disabled",
        ]) {
          assert.ok(symbols.has(name), name);
        }
      },
    );
  },
);
