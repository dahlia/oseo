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

import { createHarnessObjectKey, nativeArchivePaths } from "@oseo/compiler";
import type {
  NativeBuildInput,
  NativeBuildConfiguration,
  HarnessObjectKeyInput,
  NativeBuildPlan,
  NativeToolchain,
  ProcessRequest,
  RuntimeArchiveKeyInput,
  TargetDescription,
  TargetName,
} from "@oseo/compiler";
import { posix, win32 } from "node:path";

export { resolveZigExecutable } from "./acquire.ts";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

const zigTargetNames = {
  "linux-aarch64-musl": "aarch64-linux-musl",
  "linux-x86_64-gnu": "x86_64-linux-gnu",
  "macos-aarch64": "aarch64-macos",
} as const satisfies Readonly<Record<TargetName, string>>;

/**
 * Host variables admitted to Zig subprocesses. The policy permits executable
 * selection, compiler caches, and diagnostic presentation, but excludes
 * mutable compiler inputs such as external include paths and libc
 * configuration. The resolved zig_exe identifies the PATH-selected compiler.
 */
const zigEnvironment = {
  inherit: [
    "PATH",
    "HOME",
    "XDG_CACHE_HOME",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "ZIG_GLOBAL_CACHE_DIR",
    "ZIG_LOCAL_CACHE_DIR",
    "ZIG_BUILD_ERROR_STYLE",
    "ZIG_BUILD_MULTILINE_ERRORS",
    "ZIG_VERBOSE_LINK",
    "ZIG_VERBOSE_CC",
    "ZIG_DEBUG_CMD",
    "NO_COLOR",
    "CLICOLOR_FORCE",
  ],
} as const;

function requireZigEnvironment(
  environment: NativeBuildInput["environment"],
): void {
  if (environment == null) return;
  for (const name of Object.keys(environment.variables)) {
    if (!zigEnvironment.inherit.some((admitted) => admitted === name)) {
      throw new Error(
        `Environment variable '${name}' is not admitted by the ` +
          "Zig environment policy.",
      );
    }
  }
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function pathOperations(paths: readonly string[]): typeof posix {
  if (
    paths.some(
      (path) =>
        /^(?:[A-Za-z]:[\\/]|[/\\]{2}[^/\\])/u.test(path) || path.includes("\\"),
    )
  ) {
    return win32;
  }
  if (paths.some((path) => path.startsWith("/") || path.includes("/"))) {
    return posix;
  }
  return process.platform === "win32" ? win32 : posix;
}

function join(
  operations: typeof posix,
  directory: string,
  name: string,
): string {
  return operations.join(directory, name);
}

function request(
  cwd: string,
  command: string,
  args: readonly string[],
  environment?: NativeBuildInput["environment"],
): ProcessRequest {
  requireZigEnvironment(environment);
  return {
    args,
    command,
    cwd,
    ...includePropertiesWhen(() => {
      if (environment == null) return undefined;
      return { environment };
    }),
  };
}

/**
 * Read one string field out of `zig env` output. The report is ZON, whose
 * string values use the same escapes as JSON for the characters a path can
 * contain, so an escaped value is parsed rather than taken literally.
 */
function zigEnvironmentField(
  identity: string,
  name: string,
): string | undefined {
  const match = new RegExp(`\\.${name} = ("(?:[^"\\\\]|\\\\.)*")`, "u").exec(
    identity,
  );
  const token = match?.[1];
  if (token == null) return undefined;
  // Zig writes a path's bytes, so a non-ASCII path arrives as one hex escape
  // per UTF-8 byte. The escapes are decoded into bytes first and the whole
  // sequence is decoded once, which a per-escape character conversion would
  // corrupt.
  const bytes: number[] = [];
  const body = token.slice(1, -1);
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] !== "\\") {
      bytes.push(...encoder.encode(body[index]));
      continue;
    }
    const escape = body[index + 1];
    index += 1;
    if (escape === "x") {
      bytes.push(Number.parseInt(body.slice(index + 1, index + 3), 16));
      index += 2;
    } else if (escape === "u") {
      const close = body.indexOf("}", index);
      if (close < 0) return undefined;
      const point = Number.parseInt(body.slice(index + 2, close), 16);
      bytes.push(...encoder.encode(String.fromCodePoint(point)));
      index = close;
    } else if (escape === "n") bytes.push(0x0a);
    else if (escape === "r") bytes.push(0x0d);
    else if (escape === "t") bytes.push(0x09);
    else if (escape != null) bytes.push(...encoder.encode(escape));
  }
  const value = new TextDecoder("utf-8", { fatal: false }).decode(
    Uint8Array.from(bytes),
  );
  return value === "" ? undefined : value;
}

function sanitizerFlags(target: TargetDescription): readonly string[] {
  return target.sanitizers.length === 0
    ? []
    : [`-fsanitize=${target.sanitizers.join(",")}`];
}

function commonFlags(
  target: TargetDescription,
  runtimeDirectory: string,
  configuration: NativeBuildConfiguration = "checked",
): readonly string[] {
  return [
    "-target",
    zigTargetNames[target.name],
    "-std=c11",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-pedantic",
    "-I",
    runtimeDirectory,
    "-ffp-contract=off",
    ...(configuration === "optimized"
      ? ["-O2", "-fno-sanitize=all"]
      : sanitizerFlags(target)),
  ];
}

function runtimeCompileFlags(
  target: TargetDescription,
  runtimeDirectory: string,
  configuration: NativeBuildConfiguration = "checked",
): readonly string[] {
  return [
    ...(configuration === "checked" ? ["-O2"] : []),
    ...commonFlags(target, runtimeDirectory, configuration),
  ];
}

function runtimePathFlags(): readonly string[] {
  return ["-fdebug-compilation-dir=/oseo/runtime"];
}

function relativePath(
  operations: typeof posix,
  fromDirectory: string,
  path: string,
): string {
  return operations.relative(
    operations.normalize(fromDirectory),
    operations.normalize(path),
  );
}

function archiveKeyRecord(input: RuntimeArchiveKeyInput) {
  requireZigEnvironment(input.toolchainEnvironment);
  const sdk = input.linkInputs == null ? [] : ["-iquote", "oseo-sdk"];
  const runtimeCommon = runtimeCompileFlags(
    input.target,
    ".",
    input.buildConfiguration,
  );
  const linkCommon = commonFlags(
    input.target,
    "<runtime-directory>",
    input.buildConfiguration,
  );
  return {
    buildConfiguration: input.buildConfiguration ?? "checked",
    archiveInvocation: [
      "ar",
      "rcs",
      "<runtime-archive>",
      "<ordered-runtime-objects>",
    ],
    compileInvocation: [
      "cc",
      ...runtimeCommon,
      ...sdk,
      ...runtimePathFlags(),
      "-c",
      "<runtime-source>",
      "-o",
      "<runtime-object>",
    ],
    linkInvocation: [
      "cc",
      ...linkCommon,
      ...sdk,
      "<generated-source>",
      "<runtime-archive>",
      ...nativeArchivePaths(input.target, input.linkInputs),
      "-o",
      "<executable>",
    ],
    linkInputs: input.linkInputs,
    runtimeAbiVersion: input.runtimeAbiVersion,
    runtimeAssets: input.runtimeAssets.map((asset) => ({
      contents: asset.contents,
      kind: asset.kind,
      name: asset.name,
    })),
    target: {
      abi: input.target.abi ?? null,
      architecture: input.target.architecture,
      atomicsPauseHint: input.target.atomicsPauseHint,
      cStandard: input.target.cStandard,
      executableFormat: input.target.executableFormat,
      name: input.target.name,
      operatingSystem: input.target.operatingSystem,
      sanitizers: [...input.target.sanitizers],
    },
    toolchain: "zig",
    toolchainEnvironmentPolicy: zigEnvironment.inherit,
    toolchainEnvironmentSnapshot: Object.fromEntries(
      Object.entries(input.toolchainEnvironment.variables).toSorted(
        ([left], [right]) => compareCodeUnits(left, right),
      ),
    ),
    toolchainIdentity: input.toolchainIdentity,
  };
}

async function createRuntimeArchiveKey(
  input: RuntimeArchiveKeyInput,
): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify(archiveKeyRecord(input)),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Derive a deterministic collision-free object name from one runtime
 * source path and its position in the ordered source list. The name
 * depends only on the source file name, the explicit input order, and
 * the explicit target, never on filesystem enumeration order, so
 * distinct sources sharing a base name still receive distinct objects.
 */
function objectName(
  operations: typeof posix,
  sourcePath: string,
  index: number,
  targetSuffix: string,
): string {
  const baseName = operations.basename(sourcePath);
  const stem = baseName.replace(/\.c$/u, "");
  return `${stem}-${index}-${targetSuffix}.o`;
}

/** Pinned Zig C toolchain adapter with explicit target selection. */
export const zigToolchain: NativeToolchain = {
  adapter: "zig",
  environment: zigEnvironment,
  createBuildPlan(input: NativeBuildInput): NativeBuildPlan {
    if (
      input.prebuiltRuntimeArchivePath != null &&
      input.runtimeSourcePaths.length !== 0
    ) {
      throw new Error(
        "A prebuilt runtime archive cannot be combined with runtime sources.",
      );
    }
    if (
      input.prebuiltRuntimeArchivePath == null &&
      input.runtimeSourcePaths.length === 0
    ) {
      throw new Error("A native build requires at least one runtime source.");
    }
    const { linkInputs } = input;
    const archives = nativeArchivePaths(input.target, linkInputs);
    if (linkInputs && input.environment == null)
      throw new Error("A native SDK requires a captured environment.");
    const suffix = input.target.name;
    const operations = pathOperations([
      input.generatedSourcePath,
      input.prebuiltRuntimeArchivePath ?? "",
      input.runtimeDirectory,
      ...input.runtimeSourcePaths,
      input.workingDirectory,
    ]);
    const runtimeSources = input.runtimeSourcePaths.map(
      (sourcePath, index) => ({
        objectPath: join(
          operations,
          input.workingDirectory,
          objectName(operations, sourcePath, index, suffix),
        ),
        sourceArgument: relativePath(
          operations,
          input.runtimeDirectory,
          sourcePath,
        ),
      }),
    );
    const builtArchivePath =
      input.prebuiltRuntimeArchivePath == null
        ? join(
            operations,
            input.workingDirectory,
            `liboseo_runtime-${suffix}.a`,
          )
        : undefined;
    const archivePath =
      input.prebuiltRuntimeArchivePath ?? builtArchivePath ?? "";
    const executablePath = join(
      operations,
      input.workingDirectory,
      `fixture-${suffix}`,
    );
    const runtimeCommon = runtimeCompileFlags(
      input.target,
      ".",
      input.buildConfiguration,
    );
    const linkCommon = commonFlags(
      input.target,
      input.runtimeDirectory,
      input.buildConfiguration,
    );
    const runtimePaths = runtimePathFlags();
    const sdk = join(operations, input.workingDirectory, "oseo-sdk");
    // A composer that pinned this toolchain supplies the absolute path the
    // recorded identity describes; otherwise the host resolves "zig".
    const compiler = input.compilerPath ?? "zig";
    return {
      buildConfiguration: input.buildConfiguration ?? "checked",
      executablePath,
      ...includePropertiesWhen(() => linkInputs && { linkInputs }),
      requests: [
        ...runtimeSources.map((source) =>
          request(
            input.runtimeDirectory,
            compiler,
            [
              "cc",
              ...runtimeCommon,
              ...(linkInputs
                ? [
                    "-iquote",
                    relativePath(operations, input.runtimeDirectory, sdk),
                  ]
                : []),
              ...runtimePaths,
              "-c",
              source.sourceArgument,
              "-o",
              source.objectPath,
            ],
            input.environment,
          ),
        ),
        ...(builtArchivePath == null
          ? []
          : [
              request(
                input.workingDirectory,
                compiler,
                [
                  "ar",
                  "rcs",
                  builtArchivePath,
                  ...runtimeSources.map((source) => source.objectPath),
                ],
                input.environment,
              ),
            ]),
        request(
          input.workingDirectory,
          compiler,
          [
            "cc",
            ...linkCommon,
            ...(linkInputs ? ["-iquote", "oseo-sdk"] : []),
            ...((input.prebuiltObjectPaths?.length ?? 0) > 0 ||
            (input.additionalGeneratedSourcePaths?.length ?? 0) > 0
              ? ["-fno-lto"]
              : []),
            input.generatedSourcePath,
            ...(input.additionalGeneratedSourcePaths ?? []),
            ...(input.prebuiltObjectPaths ?? []),
            archivePath,
            ...archives,
            "-o",
            executablePath,
          ],
          input.environment,
        ),
      ],
      ...includePropertiesWhen(() => {
        if (builtArchivePath == null) return undefined;
        return {
          runtimeArchivePath: builtArchivePath,
        };
      }),
      target: input.target,
    };
  },
  harnessObjectReuse: {
    async createKey(input: HarnessObjectKeyInput) {
      requireZigEnvironment(input.toolchainEnvironment);
      return await createHarnessObjectKey(input, {
        adapter: "zig-fragments-v1",
        compileFlags: [
          "cc",
          ...harnessFlags(input.target, input.buildConfiguration),
          "-ffile-prefix-map=<working-directory>=/oseo/harness",
          "-c",
          "harness.c",
          "-o",
          "harness.o",
        ],
        runtimeFlags: [
          ...runtimeCompileFlags(input.target, ".", input.buildConfiguration),
          ...runtimePathFlags(),
        ],
        linkFlags: [
          "cc",
          ...commonFlags(
            input.target,
            "<runtime-directory>",
            input.buildConfiguration,
          ),
          "-fno-lto",
          "<launcher>",
          "<case>",
          "<harness-object>",
          "<runtime-archive>",
        ],
      });
    },
    createBuildRequest(input) {
      return request(
        input.workingDirectory,
        input.compilerPath ?? "zig",
        [
          "cc",
          ...harnessFlags(input.target, input.buildConfiguration),
          `-ffile-prefix-map=${input.workingDirectory}=/oseo/harness`,
          "-c",
          "harness.c",
          "-o",
          "harness.o",
        ],
        input.environment,
      );
    },
  },
  runtimeArchiveReuse: {
    createKey: createRuntimeArchiveKey,
    createIdentityRequest(workingDirectory, environment, compilerPath) {
      return request(
        workingDirectory,
        compilerPath ?? "zig",
        ["env"],
        environment,
      );
    },
    pinToolchain(identity: string) {
      const compilerPath = zigEnvironmentField(identity, "zig_exe");
      if (compilerPath == null) return undefined;
      const libraryDirectory = zigEnvironmentField(identity, "lib_dir");
      return {
        compilerPath,
        watchedPaths:
          libraryDirectory == null
            ? [compilerPath]
            : [compilerPath, libraryDirectory],
      };
    },
  },
};

/** Use one selected Zig for identity, compilation, archiving and linking. */
export function zigToolchainAt(path: string): NativeToolchain {
  const { harnessObjectReuse, runtimeArchiveReuse } = zigToolchain;
  return {
    ...zigToolchain,
    createBuildPlan: (input) =>
      zigToolchain.createBuildPlan({
        ...input,
        compilerPath: input.compilerPath ?? path,
      }),
    ...includePropertiesWhen(() =>
      harnessObjectReuse == null
        ? undefined
        : {
            harnessObjectReuse: {
              ...harnessObjectReuse,
              createBuildRequest: (input) =>
                harnessObjectReuse.createBuildRequest({
                  ...input,
                  compilerPath: input.compilerPath ?? path,
                }),
            } satisfies typeof harnessObjectReuse,
          },
    ),
    ...includePropertiesWhen(() =>
      runtimeArchiveReuse == null
        ? undefined
        : {
            runtimeArchiveReuse: {
              ...runtimeArchiveReuse,
              createIdentityRequest: (directory, environment, compilerPath) =>
                runtimeArchiveReuse.createIdentityRequest(
                  directory,
                  environment,
                  compilerPath ?? path,
                ),
            } satisfies typeof runtimeArchiveReuse,
          },
    ),
  };
}

function harnessFlags(
  target: TargetDescription,
  configuration: NativeBuildConfiguration = "checked",
): readonly string[] {
  return [
    ...commonFlags(target, ".", configuration),
    ...(configuration === "checked" ? ["-g"] : []),
    "-fno-lto",
    "-fdebug-compilation-dir=/oseo/harness",
  ];
}
