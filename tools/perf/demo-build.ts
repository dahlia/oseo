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

/* eslint-disable no-await-in-loop -- Demo builds run serially. */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";

import { defaultComponents } from "../../packages/cli/src/index.ts";
import {
  buildModuleGraph,
  compileModuleGraph,
  describeTarget,
} from "../../packages/compiler/src/index.ts";
import type {
  ModuleGraph,
  SpecializationMode,
} from "../../packages/compiler/src/index.ts";
import {
  createFileModuleResolution,
  createPackageIndex,
} from "../../packages/host/src/index.ts";
import { zigToolchain } from "../../packages/toolchain-zig/src/index.ts";
import { demoSources, numericForms } from "../../tests/preview-demos-cases.ts";
import type { DemoSource } from "../../tests/preview-demos-cases.ts";
import { pinnedCommand } from "./build.ts";
import { digest } from "./corpus.ts";
import { demoContractSha256, demoVariants } from "./demo-comparison.ts";
import type { DemoVariant } from "./demo-comparison.ts";
import { artifact } from "./evidence.ts";
import type { Artifact } from "./evidence.ts";
import { Journal, verifyJournal } from "./journal.ts";
import type { LaunchContext } from "./journal.ts";
import type { RawExecution } from "./observation.ts";
import type { Command } from "./plan.ts";
import { perfHost } from "./plan.ts";
import type { HostMetadata } from "./prepare.ts";

/** Commands for workload/startup or separate counter-only launches. */
export interface DemoForm {
  readonly source: DemoSource;
  readonly variant: DemoVariant;
  readonly role: "timed" | "observe";
  readonly run: Command;
  readonly sourceFile: Artifact;
  readonly launcher: Artifact;
  readonly executable: Artifact | null;
  readonly generatedC: readonly Artifact[];
  readonly identities: readonly Artifact[];
}

/** The demo seal is independent of the four-kernel BuildManifest. */
export interface DemoManifest {
  readonly schema: "preview-demo-build-v1";
  readonly host: HostMetadata;
  readonly machine: DemoMachineBinding;
  readonly contractSha256: string;
  readonly forms: readonly DemoForm[];
  readonly buildLogs: readonly Artifact[];
  readonly buildTools: readonly Artifact[];
}

/** Per-build machine proof. The platform identifier stays local. */
export interface DemoMachineBinding {
  readonly salt: string;
  readonly fingerprint: string;
}

function localMachineId(): string {
  if (platform() === "linux") {
    const id = readFileSync("/etc/machine-id", "utf8").trim().toLowerCase();
    assert.ok(/^(?!0{32}$)[a-f0-9]{32}$/u.test(id), "Invalid Linux machine ID");
    return id;
  }
  assert.equal(platform(), "darwin");
  const result = spawnSync(
    "/usr/sbin/ioreg",
    ["-rd1", "-c", "IOPlatformExpertDevice"],
    {
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.equal(result.status, 0, "Unable to read macOS platform identity");
  const id = /"IOPlatformUUID" = "([a-f0-9-]+)"/iu.exec(result.stdout)?.[1];
  assert.ok(
    id &&
      id !== "00000000-0000-0000-0000-000000000000" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(id),
    "Invalid macOS platform UUID",
  );
  return id.toLowerCase();
}

function machineFingerprint(id: string, salt: string): string {
  return createHmac("sha256", id).update(salt).digest("hex");
}

/** Generate an unlinkable proof for this build's measurement machine. */
export function bindDemoMachine(
  id: string = localMachineId(),
): DemoMachineBinding {
  const salt = randomBytes(32).toString("hex");
  return { salt, fingerprint: machineFingerprint(id, salt) };
}

/** Require the local machine that sealed the build. */
export function verifyDemoMachine(
  binding: DemoMachineBinding,
  id: string = localMachineId(),
): void {
  assert.ok(binding, "Missing demo build machine binding");
  assert.match(binding.salt, /^[a-f0-9]{64}$/u);
  assert.equal(
    machineFingerprint(id, binding.salt),
    binding.fingerprint,
    "Demo build belongs to a different machine",
  );
}

/** Stable journal key includes source form and instrumentation role. */
export function demoFormId(
  form: Pick<DemoForm, "source" | "variant" | "role">,
): string {
  return `${form.source}/${form.variant}/${form.role}`;
}

/** Node 24 SEA uses CommonJS and admits these demos' two builtin imports. */
export function seaEntry(source: string): string {
  const entry = stripTypeScriptTypes(source)
    .replace(
      /^import process from "node:process";$/mu,
      'const process = require("node:process");',
    )
    .replace(
      /^import \{ readFileSync \} from "node:fs";$/mu,
      'const { readFileSync } = require("node:fs");',
    );
  // Reject a new module dependency instead of silently transforming it.
  compileFunction(entry, ["require", "module", "exports"]);
  return entry;
}

function writeJson<Value>(path: string, value: Value): string {
  const text = JSON.stringify(value, null, 2) + "\n";
  writeFileSync(path, text, { flag: "wx" });
  return text;
}

/** Check both complete JSONL logs against records issued in this process. */
export class DemoRunJournal extends Journal {
  private readonly requests = createHash("sha256");
  private readonly launches = createHash("sha256");

  override run(command: Command, context: LaunchContext): RawExecution {
    const result = super.run(command, context);
    const record = this.lastLaunch;
    assert.ok(record);
    const {
      stdout: _stdout,
      stderr: _stderr,
      status: _status,
      signal: _signal,
      error: _error,
      startedAt: _startedAt,
      finishedAt: _finishedAt,
      monotonicStartMs: _monotonicStartMs,
      monotonicEndMs: _monotonicEndMs,
      wallMs: _wallMs,
      ...request
    } = record;
    this.requests.update(JSON.stringify(request) + "\n");
    this.launches.update(JSON.stringify(record) + "\n");
    return result;
  }

  /** Verify the issued logs and raw streams before recording evidence. */
  verify(): readonly [Artifact, Artifact] {
    const launchLog = join(this.directory, "launches.jsonl");
    verifyJournal(launchLog);
    const requests = artifact(join(this.directory, "requests.jsonl"));
    const launches = artifact(launchLog);
    assert.equal(
      requests.sha256,
      this.requests.copy().digest("hex"),
      "Demo request journal differs from issued records",
    );
    assert.equal(
      launches.sha256,
      this.launches.copy().digest("hex"),
      "Demo launch journal differs from issued records",
    );
    return [requests, launches];
  }
}

interface BuildContext {
  readonly host: HostMetadata;
  readonly env: Readonly<Record<string, string>>;
  readonly directory: string;
  readonly journal: DemoRunJournal;
  readonly toolFiles: Map<string, Artifact>;
}

function toolArtifact(context: BuildContext, command: string): Artifact {
  const path = realpathSync(command);
  const prior = context.toolFiles.get(path);
  if (prior != null) return prior;
  const file = artifact(path);
  context.toolFiles.set(path, file);
  return file;
}

function runBuild(
  context: BuildContext,
  key: string,
  recipe: Command,
  inputs: readonly Artifact[],
): void {
  const command = pinnedCommand(
    recipe,
    recipe.cwd ?? context.directory,
    recipe.env ?? context.env,
  );
  const raw = context.journal.run(command, {
    phase: "build",
    role: "build",
    artifactId: key,
    round: null,
    retained: false,
    reason: "demo-build",
    identities: [...inputs, toolArtifact(context, command.command)],
  });
  if (raw.status !== 0 || raw.signal != null || raw.error != null) {
    const stderr = new TextDecoder().decode(raw.stderr);
    throw new Error(`Demo build failed (${key}): ${raw.error ?? stderr}`);
  }
}

const denoFlags = [
  "--no-config",
  "--no-check",
  "--allow-env=DEMO_LABEL",
  "--no-prompt",
];

function buildSea(
  context: BuildContext,
  form: Pick<DemoForm, "source" | "variant" | "role">,
  source: Artifact,
  binary: string,
): readonly Artifact[] {
  const main = `${binary}.cjs`;
  const config = `${binary}.json`;
  const blob = `${binary}.blob`;
  writeFileSync(main, seaEntry(readFileSync(source.path, "utf8")), {
    flag: "wx",
  });
  writeJson(config, {
    main,
    output: blob,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  });
  const key = demoFormId(form);
  const inputs = [source, artifact(main), artifact(config)];
  const node = pinnedCommand(
    { command: "node", args: [] },
    context.directory,
    context.env,
  ).command;
  runBuild(
    context,
    key,
    {
      command: node,
      args: ["--experimental-sea-config", config],
    },
    inputs,
  );
  inputs.push(artifact(blob), toolArtifact(context, node));
  runBuild(context, key, { command: "cp", args: [node, binary] }, inputs);
  const mac = context.host.target === "macos-aarch64";
  if (mac) {
    runBuild(
      context,
      key,
      {
        command: "codesign",
        args: ["--remove-signature", binary],
      },
      inputs,
    );
  }
  runBuild(
    context,
    key,
    {
      command: "postject",
      args: [
        binary,
        "NODE_SEA_BLOB",
        blob,
        "--sentinel-fuse",
        "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
        ...(mac ? ["--macho-segment-name", "NODE_SEA"] : []),
      ],
    },
    inputs,
  );
  if (mac) {
    runBuild(
      context,
      key,
      {
        command: "codesign",
        args: ["--sign", "-", binary],
      },
      inputs,
    );
  }
  return inputs.slice(1);
}

function buildReference(
  context: BuildContext,
  source: DemoSource,
  variant: Exclude<DemoVariant, "oseo-enabled" | "oseo-disabled">,
  sourceFile: Artifact,
): DemoForm {
  const path = sourceFile.path;
  const role = "timed";
  const form = { source, variant, role } as const;
  const binary = join(context.directory, `${source}-${variant}`);
  let executable: Artifact | null = null;
  let inputs: readonly Artifact[] = [];
  let run: Command;
  switch (variant) {
    case "node":
      run = { command: "node", args: [path] };
      break;
    case "deno":
      run = { command: "deno", args: ["run", ...denoFlags, path] };
      break;
    case "bun":
      run = { command: "bun", args: ["run", "--no-env-file", path] };
      break;
    case "node-sea":
      inputs = buildSea(context, form, sourceFile, binary);
      run = { command: binary, args: [] };
      executable = artifact(binary);
      break;
    case "deno-compile":
      runBuild(
        context,
        demoFormId(form),
        {
          command: "deno",
          args: ["compile", ...denoFlags, "--output", binary, path],
        },
        [sourceFile],
      );
      run = { command: binary, args: [] };
      executable = artifact(binary);
      break;
    case "bun-compile":
      runBuild(
        context,
        demoFormId(form),
        {
          command: "bun",
          args: ["build", "--compile", path, "--outfile", binary],
        },
        [sourceFile],
      );
      run = { command: binary, args: [] };
      executable = artifact(binary);
      break;
  }
  run = pinnedCommand(run, context.directory, context.env);
  const launcher = executable ?? toolArtifact(context, run.command);
  return {
    ...form,
    run,
    sourceFile,
    launcher,
    executable,
    generatedC: [],
    identities: [sourceFile, launcher, ...inputs],
  };
}

interface DemoRuntime {
  readonly directory: string;
  readonly assets: readonly Artifact[];
  readonly sources: readonly string[];
  readonly abiVersion: string;
}

function stageRuntime(
  directory: string,
  stage: (original: URL, path: string) => Artifact,
): DemoRuntime {
  mkdirSync(directory);
  const { assets, abiVersion } = defaultComponents.runtime.getRuntimeInput();
  return {
    directory,
    abiVersion,
    assets: assets.map(({ name, url }) => stage(url, join(directory, name))),
    sources: assets
      .filter(({ kind }) => kind === "source")
      .map(({ name }) => join(directory, name)),
  };
}

function buildNative(
  context: BuildContext,
  form: Pick<DemoForm, "source" | "variant" | "role">,
  sourceFile: Artifact,
  graph: ModuleGraph,
  runtime: DemoRuntime,
): DemoForm {
  const specialization: SpecializationMode =
    form.variant === "oseo-enabled" ? "enabled" : "disabled";
  const observeSpecialization = form.role === "observe";
  const compiled = compileModuleGraph(graph, {
    specialization,
    observeSpecialization,
  });
  assert.deepEqual(compiled.diagnostics, []);
  assert.ok(compiled.mir);
  const emitted = defaultComponents.backend.emit(compiled.mir);
  const directory = join(
    context.directory,
    `${form.source}-${form.variant}-${form.role}`,
  );
  mkdirSync(directory);
  const generatedC = [emitted, ...(emitted.compilationUnits ?? [])].map(
    (unit) => {
      const path = join(directory, unit.sourceName);
      writeFileSync(path, unit.source, { flag: "wx" });
      return artifact(path);
    },
  );
  const units = emitted.compilationUnits ?? [emitted];
  const zig = pinnedCommand(
    { command: "zig", args: [] },
    directory,
    context.env,
  );
  const variables = Object.fromEntries(
    zigToolchain.environment!.inherit.flatMap((name) =>
      zig.env?.[name] == null ? [] : [[name, zig.env[name]]],
    ),
  );
  const plan = zigToolchain.createBuildPlan({
    buildConfiguration: "optimized",
    compilerPath: zig.command,
    environment: { variables },
    generatedSourcePath: join(directory, units[0]!.sourceName),
    additionalGeneratedSourcePaths: units
      .slice(1)
      .map((unit) => join(directory, unit.sourceName)),
    runtimeDirectory: runtime.directory,
    runtimeSourcePaths: runtime.sources,
    target: describeTarget(context.host.target),
    workingDirectory: directory,
  });
  const metadata = join(directory, "build.json");
  writeJson(metadata, {
    buildConfiguration: "optimized",
    specialization,
    observeSpecialization,
    runtimeAbiVersion: runtime.abiVersion,
    sourceFile,
    plan,
  });
  const inputs = [
    sourceFile,
    ...generatedC,
    ...runtime.assets,
    artifact(metadata),
  ];
  for (const request of plan.requests) {
    runBuild(
      context,
      demoFormId(form),
      {
        ...request,
        env: request.environment?.variables ?? variables,
      },
      inputs,
    );
  }
  const executable = artifact(plan.executablePath);
  const run = pinnedCommand(
    { command: executable.path, args: [] },
    context.directory,
    context.env,
  );
  return {
    ...form,
    sourceFile,
    run,
    launcher: executable,
    executable,
    generatedC,
    identities: [...inputs, toolArtifact(context, zig.command), executable],
  };
}

/** Keep explicitly selected checkouts independent of a caller's repository. */
export function isolatedDemoGitEnv(): NodeJS.ProcessEnv {
  const local = execFileSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    timeout: 30_000,
  })
    .trimEnd()
    .split("\n");
  const env = { ...process.env };
  for (const name of local) delete env[name];
  for (const name of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/u.test(name)) delete env[name];
  }
  return env;
}

/** Checkout that supplies this demo driver and its build inputs. */
export const demoCheckout: string = realpathSync(
  fileURLToPath(new URL("../../", import.meta.url)),
);

/** Reuse common metadata probes with Git confined to the demo checkout. */
export function demoHostMetadata(
  checkout: string = demoCheckout,
): HostMetadata {
  const env = isolatedDemoGitEnv();
  const workTree = realpathSync(checkout);
  const gitDirectory = execFileSync(
    "git",
    ["rev-parse", "--absolute-git-dir"],
    { cwd: workTree, env, encoding: "utf8", timeout: 30_000 },
  ).trimEnd();
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "const { hostMetadata } = await import(process.argv[1]);\n" +
        "process.stdout.write(JSON.stringify(hostMetadata()));",
      new URL("./prepare.ts", import.meta.url).href,
    ],
    {
      // Mise reads the project pins here; Git uses the selected checkout.
      cwd: demoCheckout,
      env: {
        ...env,
        GIT_DIR: gitDirectory,
        GIT_WORK_TREE: workTree,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "status.showUntrackedFiles",
        GIT_CONFIG_VALUE_0: "all",
      },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  return JSON.parse(output);
}

/** Stage one file and pin clean build inputs to the recorded Git blob. */
export function stageDemoInput(
  checkout: string,
  original: URL,
  destination: string,
  commit: string | null,
): Artifact {
  const contents = readFileSync(original);
  if (commit != null) {
    assert.match(commit, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
    const path = relative(checkout, fileURLToPath(original));
    const blob = execFileSync(
      "git",
      ["cat-file", "blob", `${commit}:${path}`],
      {
        cwd: checkout,
        env: isolatedDemoGitEnv(),
        timeout: 30_000,
      },
    );
    assert.ok(
      contents.equals(blob),
      `Demo build input differs from ${commit}: ${path}`,
    );
  }
  writeFileSync(destination, contents, { flag: "wx" });
  return {
    path: destination,
    bytes: contents.length,
    sha256: digest(contents),
  };
}

/** Build and seal all demo forms; dirty trees may build for correctness. */
export async function buildDemos(
  destination: string,
  host: HostMetadata,
  env: Readonly<Record<string, string>>,
): Promise<DemoManifest> {
  assert.equal(host.target, perfHost(platform(), arch()));
  const machine = bindDemoMachine();
  const node = pinnedCommand(
    { command: "node", args: [] },
    resolve(destination),
    env,
  );
  assert.equal(realpathSync(node.command), realpathSync(process.execPath));
  mkdirSync(destination);
  const directory = realpathSync(destination);
  const journal = new DemoRunJournal(join(directory, "builds"));
  const context = {
    directory,
    host,
    env,
    journal,
    toolFiles: new Map<string, Artifact>(),
  };
  const cleanCommit = host.dirty ? null : host.commit;
  const stagedInputs = new Map<URL, Artifact>();
  const stage = (original: URL, path: string) => {
    const staged = stageDemoInput(demoCheckout, original, path, cleanCommit);
    stagedInputs.set(original, staged);
    return staged;
  };
  const runtime = stageRuntime(join(directory, "runtime"), stage);
  const forms: DemoForm[] = [];
  for (const source of demoSources) {
    const path = join(directory, source);
    const original = new URL(`../../examples/${source}`, import.meta.url);
    const sourceFile = stage(original, path);
    // Each form gets its own index, because the staging directory still grows.
    const files = createFileModuleResolution(createPackageIndex(), {
      runtimeAbiVersion: runtime.abiVersion,
    });
    const entry = await files.resolveEntry(pathToFileURL(path).href);
    assert.deepEqual(entry.diagnostics, []);
    assert.ok(entry.canonicalId, path);
    const graph = await buildModuleGraph(
      defaultComponents.moduleFrontend,
      files.loader,
      files.resolver,
      entry.canonicalId,
    );
    assert.deepEqual(graph.diagnostics, []);
    assert.ok(graph.graph, fileURLToPath(original));
    for (const variant of demoVariants) {
      if (variant !== "oseo-enabled" && variant !== "oseo-disabled") {
        forms.push(buildReference(context, source, variant, sourceFile));
        continue;
      }
      const form = { source, variant };
      forms.push(
        buildNative(
          context,
          { ...form, role: "timed" },
          sourceFile,
          graph.graph,
          runtime,
        ),
      );
      if (numericForms.some((numeric) => source === numeric)) {
        forms.push(
          buildNative(
            context,
            { ...form, role: "observe" },
            sourceFile,
            graph.graph,
            runtime,
          ),
        );
      }
    }
  }
  const manifest: DemoManifest = {
    schema: "preview-demo-build-v1",
    host,
    machine,
    contractSha256: demoContractSha256(),
    forms,
    buildTools: [...context.toolFiles.values()],
    buildLogs: journal.verify(),
  };
  verifyDemoMachine(machine);
  verifyDemoMatrix(manifest);
  if (cleanCommit != null) {
    for (const [original, staged] of stagedInputs) {
      assert.equal(
        digest(readFileSync(original)),
        staged.sha256,
        `Demo build input changed: ${fileURLToPath(original)}`,
      );
    }
    assert.deepEqual(
      demoHostMetadata(),
      host,
      "Demo build host or checkout changed",
    );
  }
  const text = writeJson(join(directory, "built.json"), manifest);
  writeFileSync(join(directory, "built.sha256"), digest(text), { flag: "wx" });
  return manifest;
}

/** Read the demo command matrix after verifying its seal. */
export function readDemoMatrix(directory: string): DemoManifest {
  const text = readFileSync(join(directory, "built.json"), "utf8");
  assert.equal(
    digest(text),
    readFileSync(join(directory, "built.sha256"), "utf8"),
    "Demo build manifest changed",
  );
  const manifest: DemoManifest = JSON.parse(text);
  return manifest;
}

/** Check completeness, role isolation and artifact bytes before launches. */
export function verifyDemoMatrix(manifest: DemoManifest): void {
  assert.equal(manifest.schema, "preview-demo-build-v1");
  assert.equal(manifest.contractSha256, demoContractSha256());
  assert.equal(manifest.host.target, perfHost(platform(), arch()));
  const required = demoSources.flatMap((source) =>
    demoVariants.flatMap((variant) => {
      const roles =
        numericForms.some((numeric) => source === numeric) &&
        variant.startsWith("oseo-")
          ? ["timed", "observe"]
          : ["timed"];
      return roles.map((role) => `${source}/${variant}/${role}`);
    }),
  );
  assert.deepEqual(
    manifest.forms.map(demoFormId).toSorted(),
    required.toSorted(),
  );
  assert.equal(manifest.buildLogs.length, 2);
  const [requests, launches] = manifest.buildLogs;
  assert.equal(basename(launches!.path), "launches.jsonl");
  assert.equal(requests!.path, join(dirname(launches!.path), "requests.jsonl"));
  const files = new Map<string, Artifact>();
  for (const entry of [
    ...manifest.buildLogs,
    ...manifest.buildTools,
    ...manifest.forms.flatMap((form) => form.identities),
  ]) {
    const previous = files.get(entry.path);
    if (previous == null) {
      assert.deepEqual(
        artifact(entry.path),
        entry,
        `Changed demo artifact: ${entry.path}`,
      );
      files.set(entry.path, entry);
    } else {
      assert.deepEqual(entry, previous);
    }
  }
  verifyJournal(launches!.path);
  const binaries = new Set<string>();
  for (const form of manifest.forms) {
    for (const entry of [form.launcher, form.sourceFile, ...form.generatedC]) {
      assert.deepEqual(files.get(entry.path), entry);
    }
    assert.equal(realpathSync(form.run.command), form.launcher.path);
    assert.ok(form.run.cwd && form.run.env && form.run.stdin);
    const interpreted = ["node", "deno", "bun"].includes(form.variant);
    if (interpreted) {
      assert.ok(form.run.args.includes(form.sourceFile.path));
      assert.equal(form.executable, null);
    } else {
      assert.deepEqual(form.executable, form.launcher);
      assert.ok(!binaries.has(form.launcher.path), "Shared demo executable");
      binaries.add(form.launcher.path);
    }
    assert.equal(form.generatedC.length > 0, form.variant.startsWith("oseo-"));
  }
}
