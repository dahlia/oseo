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

/* eslint-disable no-await-in-loop -- Reuse one runtime archive at a time. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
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
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { defaultComponents } from "../packages/cli/src/index.ts";
import {
  printModuleResolutionTrace,
  targetForExecutionHost,
  type ModuleResolutionTrace,
  type RuntimeInputProvider,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
  normalizeExecutionHost,
} from "../packages/host/src/index.ts";
import { runNativeCli } from "./native-cli.ts";
import { hostCcLane } from "./native-toolchain.ts";

const deno = process.versions.deno != null;
const host = deno ? createDenoHost() : createNodeHost();
const nativeTarget = targetForExecutionHost(
  normalizeExecutionHost(process.platform, process.arch),
);
const skip = nativeTarget == null ? "requires a supported native host" : false;
const fixture = new URL("fixtures/package-rung-1a/", import.meta.url);
const exec = promisify(execFile);
const buildConfigurations = hostCcLane
  ? (["checked"] as const)
  : (["checked", "optimized"] as const);

interface Scenario {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly entry: string;
  readonly selection: readonly string[];
  readonly visits: number;
  readonly stdout: string;
}

const scenarios: readonly Scenario[] = [
  {
    name: "cookie",
    version: "2.0.1",
    integrity:
      "yuToqVvRrj6pfDXREyQAAv8SkAEk/8GS3jQRTiUMm66TVtBY" +
      "mqQeoEjL2Lmq8Rpo6271vH76InTChTitEAm65w==",
    entry: "dist/index.js",
    selection: [],
    visits: 1,
    stdout: '["light","hello world"]\ngreeting=hello%20world; theme=light\n',
  },
  {
    name: "regexparam",
    version: "3.0.0",
    integrity:
      "RSYAtP31mvYLkAHrOlh25pCNQ5hWnT106VukGaaFfuJrZFkG" +
      "RX5GhUAdPqpSDXxOhA2c4akmRuplv1mRqnBn6Q==",
    entry: "dist/index.mjs",
    selection: ["import"],
    visits: 1,
    stdout:
      '["id","chapter"]\n["/books/42/intro","42","intro"]\nfalse\n/books/42\n',
  },
  {
    name: "smol-toml",
    version: "1.9.1",
    integrity:
      "j7WyPdf0CJoutMzMoPLF/bVXHtKZIT9Rb4eGeEbWw8X2t5oi" +
      "rjPgpL+OpaENZrILYaXqYwnVH+qgUwVbl+pUJQ==",
    entry: "dist/index.js",
    selection: ["import"],
    visits: 9,
    stdout:
      '["Oseo",[80,443]]\n{"title":"Oseo","database":{"ports":[80,443]}}\n',
  },
];

/** The archive must match the registry bytes before tar reads it. */
async function install(scenario: Scenario, app: string): Promise<void> {
  const { name, version, integrity } = scenario;
  const archive = new URL(`${name}-${version}.tgz`, fixture);
  const actual = createHash("sha512")
    .update(await readFile(archive))
    .digest("base64");
  assert.equal(actual, integrity, `${name}@${version}`);
  const destination = join(app, "node_modules", name);
  await mkdir(destination, { recursive: true });
  await exec("tar", [
    "-xzf",
    fileURLToPath(archive),
    "--strip-components",
    "1",
    "-C",
    destination,
  ]);
}

/** Keep the consumer, its install, and each retained executable apart. */
async function workspace(
  use: (root: string, app: string) => Promise<void>,
): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "oseo-rung-1a-")));
  try {
    const app = join(root, "app");
    await mkdir(app);
    await copyFile(new URL("package.json", fixture), join(app, "package.json"));
    await use(root, app);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function checkReferences(scenario: Scenario, entry: string) {
  const denoArgs = [
    "run",
    "--no-config",
    "--cached-only",
    "--no-remote",
    "--node-modules-dir=manual",
    entry,
  ];
  for (const [command, args] of [
    ["node", [entry]],
    ["deno", denoArgs],
  ] as const) {
    const result = await exec(command, args, { timeout: 30_000 });
    assert.deepEqual(result, { stdout: scenario.stdout, stderr: "" }, command);
  }
}

function checkTrace(
  trace: ModuleResolutionTrace,
  scenario: Scenario,
  app: string,
) {
  const { name, version, selection } = scenario;
  const rootUrl = `${pathToFileURL(join(app, "node_modules", name)).href}/`;
  const request = trace.requests[0];
  assert.deepEqual(trace.conditions, {
    active: ["import", "oseo"],
    unconditional: "default",
  });
  assert.deepEqual(trace.failures, []);
  assert.equal(request?.specifier, name);
  assert.equal(request?.canonicalId, new URL(scenario.entry, rootUrl).href);
  assert.equal(request?.format, "esm");
  assert.deepEqual(
    request?.selection?.map(({ map, key, path }) => [map, key, path]),
    [["exports", ".", selection]],
  );
  assert.deepEqual(
    trace.packages.map((pkg) => [pkg.name, pkg.version, pkg.rootUrl]),
    [[name, version, rootUrl]],
  );
  assert.equal(trace.visits.length, scenario.visits + 1);
  for (const visit of trace.visits.slice(1)) {
    assert.ok(visit.canonicalId.startsWith(rootUrl), visit.canonicalId);
    assert.equal(visit.outcome, "parsed");
    assert.equal(visit.package, 0);
    assert.match(visit.sourceDigest ?? "", /^sha256:[a-f0-9]{64}$/u);
  }
}

async function assertStaticAarch64(path: string) {
  const image = await readFile(path);
  assert.equal(image.subarray(0, 6).toString("hex"), "7f454c460201");
  assert.equal(image.readUInt16LE(18), 183, "EM_AARCH64");
  const headers = Number(image.readBigUInt64LE(32));
  const size = image.readUInt16LE(54);
  const count = image.readUInt16LE(56);
  assert.ok(count > 0);
  for (let index = 0; index < count; index++) {
    assert.ok(
      ![2, 3].includes(image.readUInt32LE(headers + index * size)),
      "static executable has neither PT_DYNAMIC nor PT_INTERP",
    );
  }
}

for (const scenario of scenarios) {
  test(`rung 1a: ${scenario.name}@${scenario.version}`, { skip }, async (t) => {
    assert.ok(nativeTarget != null);
    const executionTarget = nativeTarget.name;
    const variants: readonly (readonly [target: string, generic: boolean])[] = [
      [executionTarget, false],
      [executionTarget, true],
      ...(!hostCcLane && executionTarget === "linux-x86_64-gnu"
        ? [["linux-aarch64-musl", false] as const]
        : []),
    ];
    await workspace(async (root, app) => {
      await install(scenario, app);
      const source = `${scenario.name}.mjs`;
      const entry = join(app, source);
      await copyFile(new URL(source, fixture), entry);
      await checkReferences(scenario, entry);

      let printed: string | undefined;
      function observeModuleResolution(trace: ModuleResolutionTrace) {
        checkTrace(trace, scenario, app);
        const observed = printModuleResolutionTrace(trace);
        printed ??= observed;
        assert.equal(observed, printed);
      }
      if (deno) {
        const result = await runNativeCli(
          { args: ["build", "--dump-mir", entry], version: "test" },
          createNodeHost(),
          undefined,
          undefined,
          { observeModuleResolution },
        );
        assert.equal(result.exitStatus, 0, result.stderr);
        assert.equal(result.stderr, "");
      }

      const outputs: {
        readonly cwd: string;
        readonly executable: string;
        readonly label: string;
      }[] = [];
      for (const configuration of buildConfigurations) {
        for (const [target, generic] of variants) {
          const specialization = generic ? "disabled" : "enabled";
          const label = `${target} ${configuration} ${specialization}`;
          const cwd = join(root, label.replaceAll(" ", "-"));
          await mkdir(cwd);
          const executable = join(cwd, "scenario");
          const result = await runNativeCli(
            {
              args: [
                "build",
                "--target",
                target,
                "--build-config",
                configuration,
                ...(generic ? ["--no-specialization"] : []),
                "-o",
                executable,
                entry,
              ],
              version: "test",
            },
            host,
            undefined,
            undefined,
            { observeModuleResolution },
          );
          assert.deepEqual(
            result,
            { exitStatus: 0, stdout: "", stderr: "" },
            label,
          );
          if (target === executionTarget) {
            outputs.push({ cwd, executable, label });
          } else await assertStaticAarch64(executable);
        }
      }
      assert.ok(printed != null, "builds reported a module resolution trace");
      if (process.env.OSEO_PACKAGE_RUNG_TRACE === "1") {
        t.diagnostic(
          printed
            .replaceAll(pathToFileURL(app).href, "<app-url>")
            .replaceAll(app, "<app-path>"),
        );
      }
      // The sources and installation are gone before the first execution.
      await rm(app, { recursive: true });
      for (const { cwd, executable, label } of outputs) {
        assert.deepEqual(await readdir(cwd), ["scenario"], label);
        const result = await exec(executable, [], { cwd, timeout: 30_000 });
        assert.deepEqual(
          result,
          { stdout: scenario.stdout, stderr: "" },
          label,
        );
      }
    });
  });
}

test(
  "rung 1a: installed code cannot import private runtime inputs",
  { skip },
  async () => {
    await workspace(async (_root, app) => {
      const pkg = join(app, "node_modules", "blocked");
      await mkdir(pkg, { recursive: true });
      await writeFile(
        join(pkg, "package.json"),
        '{"name":"blocked","type":"module","exports":"./index.js"}',
      );
      const entry = join(app, "main.mjs");
      const installed = join(pkg, "index.js");
      const binding = join(app, "scale.ffi.d.ts");
      const privatePath = join(app, "private.ts");
      const ffi = join(app, "ffi.json");
      await writeFile(entry, 'import "blocked";\n');
      await writeFile(
        binding,
        '// @oseo-ffi-version 1\n// @oseo-ffi-include "math.h"\n' +
          "// @oseo-ffi ldexp\n// @oseo-ffi-abi (double, int) -> double\n" +
          "export function scale(value: number, exponent: number): number;\n",
      );
      await writeFile(
        ffi,
        '{"declarations":["scale.ffi.d.ts"],"importers":["main.mjs"]}',
      );
      await writeFile(
        privatePath,
        '"use strict"; function probe() { return 42; }\n',
      );
      const runtime: RuntimeInputProvider = {
        getRuntimeInput: () => ({
          ...defaultComponents.runtime.getRuntimeInput(),
          generatedInputs: [
            {
              kind: "private-entry",
              name: "runtime_private_rung_probe.c",
              exportName: "probe",
              symbol: "oseo_private_entry_rung_probe",
              url: pathToFileURL(privatePath),
            },
          ],
        }),
      };

      await writeFile(installed, 'import "../../scale.ffi.js";\n');
      const deniedBinding = await runNativeCli(
        {
          args: ["build", "--emit-c", "--ffi", ffi, entry],
          version: "test",
        },
        host,
        undefined,
        undefined,
        { experimentalUserFfi: true },
      );
      assert.equal(deniedBinding.exitStatus, 1, deniedBinding.stderr);
      assert.match(deniedBinding.stderr, /Only a registered trusted module/u);
      assert.equal(deniedBinding.stdout, "");

      await writeFile(installed, 'import "../../private.ts";\n');
      const deniedPrivate = await runNativeCli(
        { args: ["build", "--emit-c", entry], version: "test" },
        host,
        undefined,
        undefined,
        { runtime },
      );
      assert.equal(deniedPrivate.exitStatus, 1, deniedPrivate.stderr);
      assert.match(
        deniedPrivate.stderr,
        /A private runtime entry cannot be imported by a user module/u,
      );
      assert.equal(deniedPrivate.stdout, "");
    });
  },
);

test("a private FFI binding stays private through a link", async () => {
  await workspace(async (_root, directory) => {
    const real = join(directory, "real");
    const link = join(directory, "link");
    const main = join(real, "main.mjs");
    await mkdir(real);
    await symlink(real, link, "junction");
    await writeFile(join(real, "bytes.ffi.d.ts"), "export {};\n");
    // The binding has no file, so only its path can identify a request.
    await writeFile(main, 'import "./bytes.ffi.js";\n');
    for (const registered of [real, link]) {
      const runtime: RuntimeInputProvider = {
        getRuntimeInput: () => ({
          ...defaultComponents.runtime.getRuntimeInput(),
          generatedInputs: [
            {
              kind: "ffi-adapter",
              name: "internal_ffi_0.c",
              moduleIndex: 0,
              url: pathToFileURL(join(registered, "bytes.ffi.d.ts")),
              logicalHeader: "string.h",
              header: "string.h",
              trustedEntries: [],
            },
          ],
        }),
      };
      for (const entry of [main, join(link, "main.mjs")]) {
        // eslint-disable-next-line no-await-in-loop -- Compare each spelling.
        const denied = await runNativeCli(
          { args: ["build", "--emit-c", entry], version: "test" },
          host,
          undefined,
          undefined,
          { runtime },
        );
        assert.equal(denied.exitStatus, 1);
        assert.equal(denied.stdout, "");
        assert.match(
          denied.stderr,
          /A private FFI binding cannot be imported by a user module/u,
        );
      }
    }
  });
});
