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
 * No released command admits a package binding, so this file shows "an
 * approved package builds" through a composition of its own. The function
 * compose() below is that composition and is test code: it resolves the
 * package with the real resolver, takes the instance snapshot and the
 * native input snapshot, checks the approval file, and only then hands the
 * verified bytes to the closed root preview from a staged directory. It
 * is the order of calls that the graph enforcement has to keep, and it
 * opens nothing: the released CLI refuses the same project throughout.
 */

/* eslint-disable no-await-in-loop -- Mutations and builds must be ordered. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  checkFfiApproval,
  ffiApprovalDigest,
  ffiApprovalFileName,
  ffiApprovalLocationProblem,
  formatFfiApproval,
  linkedFfiApprovalDifference,
  observeFfiBinding,
  parseFfiApproval,
  unusedFfiApprovals,
  type FfiApproval,
  type FfiApprovalGrant,
  type FfiApprovalRefusal,
  type FfiApprovedBinding,
  type FfiApprovedPackage,
  type FfiBindingObservation,
} from "../packages/cli/src/ffi-approval.ts";
import { defaultComponents } from "../packages/cli/src/index.ts";
import { captureProviderSdk } from "../packages/cli/src/native-inputs.ts";
import { readNativeImage } from "../packages/cli/src/native-symbols.ts";
import {
  describeTarget,
  targetForExecutionHost,
  type CompilerHost,
  type NativeSdk,
  type TargetDescription,
} from "../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createFileModuleResolution,
  createNodeHost,
  createPackageIndex,
  packageFfiIdentityDifference,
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
const preview = { experimentalUserFfi: true };

/** Count the processes that a build starts. A refusal must start none. */
let processes = 0;
const commands: string[] = [];
const host: CompilerHost = {
  ...realHost,
  async run(request) {
    processes++;
    commands.push(request.command);
    return await realHost.run(request);
  },
};

const sha256 = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const directoryUrl = (path: string) => pathToFileURL(path).href + "/";

const header = "int counter_next(int);\n";
const plainSource = header + "int counter_next(int n) { return n + 1; }\n";
/** The same function, published under a symbol version. ELF only. */
const versionedSource =
  "int counter_next_v2(int n) { return n + 1; }\n" +
  '__asm__(".symver counter_next_v2,counter_next@@V2");\n';
const declaration = `// @oseo-ffi-version 2
// @oseo-ffi-include "counter.h"
// @oseo-ffi counter_next
// @oseo-ffi-abi (int) -> int
export function next(n: number): number;
`;
const packageFiles = {
  "package.json": JSON.stringify({
    name: "counter",
    version: "1.0.0",
    type: "module",
    exports: "./index.js",
    oseo: { ffi: ["./native/counter.ffi.d.ts"] },
  }),
  "index.js":
    'import { next } from "./native/counter.ffi.js";\n' +
    "export function twice(n) { return next(next(n)); }\n",
  "native/counter.ffi.d.ts": declaration,
} as const;
const entrySource =
  'import { twice } from "counter";\nconsole.log(twice(40));\n';

async function write(
  root: string,
  files: Readonly<Record<string, string | Uint8Array>>,
): Promise<void> {
  for (const [path, contents] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
  }
}

/** Compile C sources into one static archive for a target. */
async function archive(
  directory: string,
  target: TargetDescription,
  sources: Readonly<Record<string, string>>,
): Promise<Uint8Array> {
  await mkdir(directory);
  await write(directory, sources);
  const plan = nativeToolchain.createBuildPlan({
    buildConfiguration: nativeBuildConfiguration,
    generatedSourcePath: join(directory, "unused.c"),
    runtimeDirectory: directory,
    runtimeSourcePaths: Object.keys(sources).map((n) => join(directory, n)),
    workingDirectory: directory,
    target,
  });
  for (const request of plan.requests.slice(0, -1)) {
    const result = await realHost.run(request);
    assert.equal(result.exitStatus, 0, result.stderr);
  }
  return await readFile(plan.runtimeArchivePath!);
}

/** A registration of the two SDK files in a directory. */
function registration(
  directory: string,
  id: string,
  target: TargetDescription,
  bytes: Uint8Array,
): NativeSdk {
  return {
    directory,
    id,
    target: target.name,
    headers: [{ name: "counter.h", sha256: sha256(header) }],
    archives: [{ name: "counter.a", sha256: sha256(bytes) }],
    deploymentDependencies: [],
  };
}

interface Project {
  /** The real path of a scratch directory that holds everything. */
  readonly scratch: string;
  /** The root project, which owns the approval file. */
  readonly app: string;
  /** The installed package that owns the binding. */
  readonly package: string;
}

async function project(use: (project: Project) => Promise<void>) {
  const scratch = await realpath(
    await mkdtemp(join(tmpdir(), "oseo-ffi-approval-")),
  );
  try {
    const app = join(scratch, "app");
    const root = join(app, "node_modules", "counter");
    await write(root, packageFiles);
    await write(app, { "main.ts": entrySource });
    await use({ scratch, app, package: root });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function specifier(value: string) {
  return {
    byteRange: { start: 0, end: 0 },
    range: { start: { line: 1, column: 1 }, end: { line: 1, column: 1 } },
    value,
  };
}

interface Composition {
  readonly app: string;
  /** The module of the project, or of a package, that imports the owner. */
  readonly importer: string;
  readonly sdk: NativeSdk;
  readonly target: TargetDescription;
  /** An empty directory for the files that the build is given. */
  readonly staged: string;
  /** Arguments of the build, given the staged directory. */
  readonly args?: (staged: string) => readonly string[];
  /** Runs between the check of the approval and its second read. */
  readonly afterCheck?: () => Promise<void>;
}

interface Built {
  readonly kind: "built";
  readonly grants: readonly FfiApprovalGrant[];
  readonly result: Awaited<ReturnType<typeof runNativeCli>>;
  readonly staged: string;
  /** The processes that the build started after the check passed. */
  readonly started: readonly string[];
}

interface Stopped {
  readonly kind: "stopped";
  readonly message: string;
}

/** Take the two snapshots and describe each binding of the package. */
async function observe(composition: Composition) {
  const { app, sdk, target } = composition;
  // The graph names the instance and the manifest that it parsed.
  const resolution = createFileModuleResolution(createPackageIndex());
  const selected = await resolution.resolver.resolve(
    pathToFileURL(composition.importer).href,
    specifier("counter"),
  );
  assert.deepEqual(selected.diagnostics, []);
  const owner = selected.observation?.package;
  const manifest = selected.observation?.manifests?.find(
    (entry) => entry.canonicalUrl === owner?.manifestUrl,
  );
  assert.ok(owner?.rootUrl != null && manifest?.digest != null);
  const request = {
    packageRootUrl: owner.rootUrl,
    projectRootUrl: directoryUrl(app),
    manifestDigest: manifest.digest,
  };
  const instance = await snapshotPackageFfi(request);
  assert.equal(instance.kind, "instance", JSON.stringify(instance));
  assert.ok(instance.kind === "instance");
  const prepared = await captureProviderSdk(
    host,
    { ...defaultComponents.runtime.getRuntimeInput(), providerSdk: sdk },
    target,
  );
  assert.ok(prepared != null);
  const observations: (FfiBindingObservation | FfiApprovalRefusal)[] = [];
  for (const entry of instance.declarations) {
    // The declaration is parsed from the bytes that the identity covers.
    const parsed = parseFfiDeclaration({
      source: entry.source,
      sourceId: entry.declarationUrl,
    });
    assert.ok(parsed.declaration != null, JSON.stringify(parsed.diagnostics));
    for (const binding of parsed.declaration.bindings) {
      observations.push(
        observeFfiBinding({
          instance,
          declaration: entry.path,
          binding,
          target,
          provider: { kind: "sdk", sdk: prepared },
        }),
      );
    }
  }
  return { request, instance, prepared, observations };
}

/** Read the approval file of a project, which must be valid. */
async function readApproval(app: string): Promise<FfiApproval> {
  const approval = parseFfiApproval(
    await readFile(join(app, ffiApprovalFileName)),
  );
  assert.ok(approval.kind === "approval", JSON.stringify(approval));
  return approval;
}

/** The approval file as the project's real path names it. */
async function approvalFile(app: string) {
  const file = join(app, ffiApprovalFileName);
  const bytes = await readFile(file);
  const path = relative(await realpath(app), await realpath(file));
  return { bytes, path: path.split(sep).join("/") };
}

/**
 * Check the approval for every binding of the package and, only when all
 * of them are approved, build the verified bytes through the root preview.
 */
async function compose(composition: Composition): Promise<Built | Refused> {
  const before = processes;
  const outcome = await composed(composition);
  // Whatever stops a build stops it before any compiler, linker or probe.
  if (outcome.kind !== "built") assert.equal(processes, before);
  return outcome;
}

async function composed(composition: Composition): Promise<Built | Refused> {
  const { app, staged } = composition;
  const before = processes;
  const { request, instance, prepared, observations } =
    await observe(composition);
  // The approval is read once. Every decision uses these bytes.
  const file = await approvalFile(app);
  const approval = parseFfiApproval(file.bytes);
  if (approval.kind === "refused") return approval;
  const misplaced = ffiApprovalLocationProblem(approval, file.path);
  if (misplaced != null) return misplaced;
  const grants: FfiApprovalGrant[] = [];
  for (const seen of observations) {
    if (seen.kind === "refused") return seen;
    const grant = checkFfiApproval(approval, seen);
    if (grant.kind === "refused") return grant;
    grants.push(grant);
  }
  await composition.afterCheck?.();
  // Nothing may have changed between the check and the first C tool: the
  // approval file, the instance, or the SDK.
  if (ffiApprovalDigest((await approvalFile(app)).bytes) !== approval.digest) {
    return { kind: "stopped", message: "The approval file changed." };
  }
  const again = await snapshotPackageFfi(request);
  if (
    again.kind !== "instance" ||
    packageFfiIdentityDifference(instance.identity, again.identity).length > 0
  ) {
    return { kind: "stopped", message: "The package changed." };
  }
  try {
    await prepared.verify();
  } catch {
    return { kind: "stopped", message: "The SDK changed." };
  }
  assert.equal(processes, before);

  // Stage the bytes that the snapshots verified, and nothing else. A
  // module of the package is read again, so its digest is compared.
  await mkdir(staged);
  const root = fileURLToPath(instance.rootUrl);
  const wrapper = await readFile(join(root, "index.js"));
  assert.equal(
    "sha256:" + sha256(wrapper),
    instance.files.get("index.js"),
    "the module is not the one that the identity covers",
  );
  const declarations = instance.declarations.map(
    (entry) => "pkg/" + entry.path.slice(2),
  );
  await write(staged, {
    "pkg/index.js": wrapper,
    ...Object.fromEntries(
      instance.declarations.map((entry, index) => [
        declarations[index]!,
        entry.source,
      ]),
    ),
    "main.ts": entrySource.replace('"counter"', '"./pkg/index.js"'),
  });
  await prepared.stage(staged);
  await writeFile(
    join(staged, "ffi.json"),
    JSON.stringify({
      declarations,
      importers: ["pkg/index.js"],
      sdk: { ...prepared.sdk, directory: "oseo-sdk" },
    }),
  );
  const args = composition.args?.(staged) ?? ["run"];
  const result = await runNativeCli(
    {
      version: "test",
      args: [
        ...args,
        "--module",
        "--ffi",
        join(staged, "ffi.json"),
        join(staged, "main.ts"),
      ],
    },
    host,
    undefined,
    undefined,
    preview,
  );
  return {
    kind: "built",
    grants,
    result,
    staged,
    started: commands.slice(before),
  };
}

type Refused = FfiApprovalRefusal | Stopped;

/**
 * Write an approval file as a person would after reviewing each value.
 * No function of the product does this.
 */
async function approve(
  app: string,
  observations: readonly FfiBindingObservation[],
  change: (
    binding: FfiApprovedBinding,
    seen: FfiBindingObservation,
  ) => FfiApprovedBinding = (binding) => binding,
): Promise<void> {
  const packages = new Map<string, FfiApprovedPackage>();
  for (const seen of observations) {
    const { kind: _, instance, nativeInputs, ...rest } = seen;
    const binding = change(
      {
        ...rest,
        nativeInputs:
          nativeInputs?.owner === "project"
            ? {
                owner: "project",
                sdk: nativeInputs.sdk,
                versions: { atLeast: "1", below: "2" },
                deploymentDependencies: nativeInputs.deploymentDependencies,
              }
            : nativeInputs,
        wrappers: [],
      },
      seen,
    );
    const entry = packages.get(instance.instancePath);
    packages.set(instance.instancePath, {
      ...instance,
      bindings: [...(entry?.bindings ?? []), binding],
    });
  }
  await writeFile(
    join(app, ffiApprovalFileName),
    formatFfiApproval([...packages.values()]),
  );
}

async function observed(composition: Composition) {
  const { observations } = await observe(composition);
  return observations.map((entry) => {
    assert.ok(entry.kind === "observed", JSON.stringify(entry));
    return entry;
  });
}

function stops(
  result: Built | Refused,
  reason: FfiApprovalRefusal["reason"],
  fields: FfiApprovalRefusal["fields"],
): FfiApprovalRefusal {
  assert.ok(result.kind === "refused", JSON.stringify(result));
  assert.equal(result.reason, reason, result.message);
  assert.deepEqual(result.fields, fields, result.message);
  for (const field of fields) assert.ok(result.message.includes(field));
  return result;
}

/** The check passed, so the composition started the build. */
function ran(result: Built | Refused): Built {
  assert.ok(result.kind === "built", JSON.stringify(result));
  return result;
}

/** The build ran, printed the result, and linked what was approved. */
function builds(result: Built | Refused, stdout = "42\n"): Built {
  const built = ran(result);
  assert.equal(built.result.exitStatus, 0, built.result.stderr);
  assert.equal(built.result.stdout, stdout);
  linkedAsApproved(built);
  return built;
}

/** The build compiled and linked, and the linker chose what was approved. */
function linkedAsApproved(built: Built): void {
  assert.ok(built.started.length > 0, "the build started no process");
  assert.ok(built.grants.length > 0);
  for (const grant of built.grants) {
    const linked = built.result.nativeSymbols?.find(
      (entry) => entry.symbol === grant.binding.symbol,
    );
    assert.equal(linked?.kind, "sdk");
    assert.deepEqual(linkedFfiApprovalDifference(grant.binding, linked), []);
  }
}

test(
  "an approved package binding builds, and each change stops the build",
  { skip },
  async () => {
    await project(async ({ scratch, app, package: root }) => {
      const target = nativeTarget!;
      const bytes = await archive(join(scratch, "c1"), target, {
        "provider.c": plainSource,
      });
      // The package ships its SDK, so its bytes are part of its identity.
      const sdkDirectory = join(root, "native", "sdk");
      await write(sdkDirectory, { "counter.h": header, "counter.a": bytes });
      const sdk = registration(sdkDirectory, "counter", target, bytes);
      let stage = 0;
      const composition = (change: Partial<Composition> = {}): Composition => ({
        app,
        importer: join(app, "main.ts"),
        sdk,
        target,
        staged: join(scratch, `staged${stage++}`),
        ...change,
      });
      const [binding] = await observed(composition());
      assert.equal(binding!.instance.instancePath, "node_modules/counter");
      assert.equal(binding!.nativeInputs?.owner, "package");
      assert.equal(binding!.linkKind, "static");

      // Without an approval for it, the binding does not build.
      await writeFile(join(app, ffiApprovalFileName), formatFfiApproval([]));
      stops(await compose(composition()), "unapproved-instance", [
        "instancePath",
      ]);

      await approve(app, [binding!]);
      const approvalText = await readFile(
        join(app, ffiApprovalFileName),
        "utf8",
      );
      // The file holds no path of this machine and nothing outside ASCII.
      assert.ok(!approvalText.includes(scratch));
      assert.match(approvalText, /^[\n -~]*$/u);
      const first = await compose(composition());
      if (macSanitizer) {
        assert.match(ran(first).result.stderr, /no row.*sdk/u);
        return;
      }
      const built = builds(first);
      assert.deepEqual(
        unusedFfiApprovals(await readApproval(app), target.name, built.grants),
        [],
      );

      // The released command line refuses the same project, with or
      // without the approval file, and with the preview composed in.
      for (const options of [undefined, preview]) {
        const closed = await runNativeCli(
          {
            version: "test",
            args: ["build", "--module", "--dump-mir", join(app, "main.ts")],
          },
          host,
          undefined,
          undefined,
          options,
        );
        assert.equal(closed.exitStatus, 1);
        assert.match(closed.stderr, /OSEO3001.*could not be read/u);
      }

      // The approval names one target. The host compiler lane cannot
      // compile the archive of another target.
      if (!hostCcLane) {
        const cross = describeTarget("linux-aarch64-musl");
        const crossBytes = await archive(join(scratch, "c2"), cross, {
          "provider.c": plainSource,
        });
        const crossSdk = await sdkCopy(scratch, "cross", crossBytes);
        stops(
          await compose(
            composition({
              target: cross,
              sdk: registration(
                crossSdk.directory,
                "counter-1.0",
                cross,
                crossBytes,
              ),
            }),
          ),
          "unapproved-binding",
          ["target"],
        );
      }

      // Each edit of the file is one approved field that no longer
      // matches the build. The file is restored after each.
      const edits: readonly (readonly [
        FfiApprovalRefusal["reason"],
        FfiApprovalRefusal["fields"][number],
        (text: string) => string,
      ])[] = [
        [
          "binding-changed",
          "linkKind",
          (text) => text.replace('"static"', '"dynamic"'),
        ],
        [
          "binding-changed",
          "symbol",
          (text) => text.replace('"counter_next"', '"counter_last"'),
        ],
        [
          "binding-changed",
          "symbolVersion",
          (text) =>
            text.replace('"symbolVersion": null', '"symbolVersion": "V1"'),
        ],
        [
          "binding-changed",
          "provider.archive",
          (text) =>
            text.replace('"archive": "counter.a"', '"archive": "other.a"'),
        ],
        [
          "binding-changed",
          "provider.member",
          (text) => text.replace(/"member": "[^"]+"/u, '"member": "other.o"'),
        ],
        [
          "binding-changed",
          "nativeInputs.directory",
          (text) => text.replace('"./native/sdk"', '"./native/sdk2"'),
        ],
        [
          "binding-changed",
          "nativeInputs.headers",
          (text) => text.replace(sha256(header), sha256("other")),
        ],
        [
          "binding-changed",
          "nativeInputs.archives",
          (text) => text.replace(sha256(bytes), sha256("other")),
        ],
        [
          "unapproved-binding",
          "binding",
          (text) => text.replace('"binding": "next"', '"binding": "other"'),
        ],
        [
          "instance-changed",
          "version",
          (text) => text.replace('"1.0.0"', '"1.0.1"'),
        ],
        [
          "instance-changed",
          "name",
          (text) => text.replace('"name": "counter"', '"name": "counters"'),
        ],
        [
          "instance-changed",
          "contentDigest",
          (text) =>
            text.replace(
              binding!.instance.contentDigest,
              "oseo-package-tree-v1:" + sha256("other"),
            ),
        ],
      ];
      for (const [reason, field, edit] of edits) {
        const edited = edit(approvalText);
        assert.notEqual(edited, approvalText, field);
        await writeFile(join(app, ffiApprovalFileName), edited);
        stops(await compose(composition()), reason, [field]);
      }
      await writeFile(join(app, ffiApprovalFileName), approvalText);

      // A file that changes after the check is not the file that was
      // checked, whatever it then says.
      const late = await compose(
        composition({
          afterCheck: () =>
            writeFile(join(app, ffiApprovalFileName), approvalText + "\n"),
        }),
      );
      assert.deepEqual(late, {
        kind: "stopped",
        message: "The approval file changed.",
      });
      await writeFile(join(app, ffiApprovalFileName), approvalText);

      // Nor is a package that changes after the check the package that
      // was checked.
      const patchedLate = await compose(
        composition({
          afterCheck: () =>
            writeFile(
              join(root, "index.js"),
              packageFiles["index.js"] + "// late\n",
            ),
        }),
      );
      assert.deepEqual(patchedLate, {
        kind: "stopped",
        message: "The package changed.",
      });
      await writeFile(join(root, "index.js"), packageFiles["index.js"]);

      // The approval file may not lie inside a package that it approves.
      const inside = ffiApprovalLocationProblem(
        await readApproval(app),
        "node_modules/counter/approval.json",
      );
      assert.equal(inside?.reason, "approval-inside-package");

      // The same package at another path is another instance. Its bytes,
      // name and version are equal, and the approval does not cover it.
      const other = join(app, "node_modules", "other");
      const copy = join(other, "node_modules", "counter");
      await cp(root, copy, { recursive: true });
      await write(other, {
        "package.json": JSON.stringify({ name: "other", version: "1.0.0" }),
        "index.js": 'export { twice } from "counter";\n',
      });
      const moved = stops(
        await compose(
          composition({
            importer: join(other, "index.js"),
            sdk: { ...sdk, directory: join(copy, "native", "sdk") },
          }),
        ),
        "instance-moved",
        ["instancePath"],
      );
      assert.match(
        moved.message,
        /"node_modules\/counter" and observed as "node_modules\/other\/node/u,
      );

      // One changed byte in a module of the package is changed content.
      await writeFile(
        join(root, "index.js"),
        packageFiles["index.js"] + "// patched\n",
      );
      const changed = stops(await compose(composition()), "instance-changed", [
        "contentDigest",
      ]);
      // The refusal does not print the digest that would make it pass.
      const [patched] = await observed(composition());
      assert.notEqual(
        patched!.instance.contentDigest,
        binding!.instance.contentDigest,
      );
      assert.ok(
        !changed.message.includes(
          patched!.instance.contentDigest.split(":")[1]!,
        ),
      );
      // The file on disk is what it was: a failed check writes nothing.
      assert.equal(
        await readFile(join(app, ffiApprovalFileName), "utf8"),
        approvalText,
      );
      await writeFile(join(root, "index.js"), packageFiles["index.js"]);

      // A package removed from the project leaves a stale record. It
      // grants nothing and is reported as unused.
      await rm(root, { recursive: true });
      const approval = await readApproval(app);
      assert.deepEqual(unusedFfiApprovals(approval, target.name, []), [
        {
          instancePath: "node_modules/counter",
          declaration: "./native/counter.ffi.d.ts",
          binding: "next",
          target: target.name,
        },
      ]);
    });
  },
);

/** Write an SDK of the project into a directory of its own. */
async function sdkCopy(parent: string, name: string, bytes: Uint8Array) {
  const directory = join(parent, name);
  await write(directory, { "counter.h": header, "counter.a": bytes });
  return { directory };
}

test(
  "an SDK update is reused inside the approved range only",
  { skip },
  async () => {
    await project(async ({ scratch, app }) => {
      const target = nativeTarget!;
      const elf = target.executableFormat === "elf";
      const bytes = await archive(join(scratch, "c1"), target, {
        "provider.c": plainSource,
      });
      // The project registers the SDK, outside the package.
      let stage = 0;
      const composition = (
        id: string,
        directory: string,
        archiveBytes: Uint8Array,
      ): Composition => ({
        app,
        importer: join(app, "main.ts"),
        sdk: registration(directory, id, target, archiveBytes),
        target,
        staged: join(scratch, `staged${stage++}`),
      });
      const v10 = await sdkCopy(app, "sdk-1.0", bytes);
      const base = composition("counter-1.0", v10.directory, bytes);
      const [binding] = await observed(base);
      assert.deepEqual(binding!.nativeInputs, {
        owner: "project",
        sdk: "counter",
        version: "1.0",
        deploymentDependencies: [],
      });
      // The range is 1 to below 2.
      await approve(app, [binding!]);
      const approvalText = await readFile(
        join(app, ffiApprovalFileName),
        "utf8",
      );
      assert.match(approvalText, /"atLeast": "1",\n\s+"below": "2"/u);
      // Neither the SDK directory nor a digest of its files is recorded.
      assert.ok(!approvalText.includes(sha256(bytes)));
      assert.ok(!approvalText.includes("sdk-1.0"));
      const first = await compose(base);
      if (macSanitizer) {
        assert.match(ran(first).result.stderr, /no row.*sdk/u);
        return;
      }
      builds(first);

      // A newer SDK inside the range, with other bytes, the same link
      // symbol, symbol version and provider: the approval is reused.
      const newer = await archive(join(scratch, "c2"), target, {
        "provider.c":
          plainSource + "int counter_revision(void) { return 15; }\n",
      });
      assert.notEqual(sha256(newer), sha256(bytes));
      const v15 = await sdkCopy(app, "sdk-1.5", newer);
      builds(await compose(composition("counter-1.5", v15.directory, newer)));

      // An SDK that changes after the check is not the SDK that was
      // checked, inside the range or not.
      const lateSdk = await compose({
        ...composition("counter-1.5", v15.directory, newer),
        afterCheck: () =>
          writeFile(join(v15.directory, "counter.h"), header + "// late\n"),
      });
      assert.deepEqual(lateSdk, {
        kind: "stopped",
        message: "The SDK changed.",
      });
      await writeFile(join(v15.directory, "counter.h"), header);

      // The same bytes outside the range are refused.
      for (const id of ["counter-2.0", "counter-0.9", "counter-10"]) {
        stops(
          await compose(composition(id, v15.directory, newer)),
          "binding-changed",
          ["nativeInputs.versions"],
        );
      }
      // An ID without a version cannot be compared with a range.
      stops(
        await compose(composition("counter-nightly", v15.directory, newer)),
        "unversioned-sdk",
        [],
      );
      // Another SDK of the same version is another SDK.
      stops(
        await compose(composition("tally-1.5", v15.directory, newer)),
        "binding-changed",
        ["nativeInputs.sdk"],
      );

      // Inside the range, a definition that moved to another member is a
      // changed provider.
      const movedBytes = await archive(join(scratch, "c3"), target, {
        "pad.c": "int counter_pad(void) { return 0; }\n",
        "relocated.c": plainSource,
      });
      const v16 = await sdkCopy(app, "sdk-1.6", movedBytes);
      const relocated = composition("counter-1.6", v16.directory, movedBytes);
      const [after] = await observed(relocated);
      assert.notDeepEqual(after!.provider, binding!.provider);
      stops(await compose(relocated), "binding-changed", ["provider.member"]);

      // Inside the range, a symbol that gained a version is a changed
      // symbol version. Mach-O has no symbol versions.
      if (elf) {
        const versioned = await archive(join(scratch, "c4"), target, {
          "provider.c": versionedSource,
        });
        const v17 = await sdkCopy(app, "sdk-1.7", versioned);
        const refusal = stops(
          await compose(composition("counter-1.7", v17.directory, versioned)),
          "binding-changed",
          ["symbolVersion"],
        );
        assert.match(refusal.message, /approved as none and observed as "V2"/u);
      }

      // The SDK of the project does not move the identity of the package.
      const [later] = await observed(
        composition("counter-1.5", v15.directory, newer),
      );
      assert.deepEqual(later!.instance, binding!.instance);
    });
  },
);

test(
  "an approval for a cross target links for that target",
  {
    skip:
      nativeTarget == null || hostCcLane
        ? "requires a supported native host"
        : false,
  },
  async () => {
    await project(async ({ scratch, app, package: root }) => {
      const target = describeTarget("linux-aarch64-musl");
      const bytes = await archive(join(scratch, "c1"), target, {
        "provider.c": plainSource,
      });
      const sdkDirectory = join(root, "native", "sdk");
      await write(sdkDirectory, { "counter.h": header, "counter.a": bytes });
      const output = join(scratch, "linked");
      let stage = 0;
      const composition = (): Composition => ({
        app,
        importer: join(app, "main.ts"),
        sdk: registration(sdkDirectory, "counter", target, bytes),
        target,
        staged: join(scratch, `staged${stage++}`),
        args: () => ["build", "--target", target.name, "-o", output],
      });
      const [binding] = await observed(composition());
      assert.equal(binding!.target, "linux-aarch64-musl");
      assert.equal(binding!.linkKind, "static");

      // An approval for another target does not cover this one.
      await approve(app, [binding!], (entry) => ({
        ...entry,
        target: "linux-x86_64-gnu",
      }));
      const refusal = stops(
        await compose(composition()),
        "unapproved-binding",
        ["target"],
      );
      assert.match(refusal.message, /approved for linux-x86_64-gnu only/u);

      await approve(app, [binding!]);
      const built = ran(await compose(composition()));
      assert.equal(built.result.exitStatus, 0, built.result.stderr);
      linkedAsApproved(built);
      const image = readNativeImage(target, await readFile(output));
      assert.deepEqual(image.libraries, []);
      assert.ok(image.defined.has("counter_next"));
    });
  },
);
