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
  NativeToolchain,
  NativeBuildConfiguration,
  ProcessEnvironmentPolicy,
  TargetDescription,
} from "@oseo/compiler";
import { join } from "node:path";

function includePropertiesWhen<const Properties extends object>(
  properties: () => Properties | undefined,
): Properties | { [Key in keyof Properties]?: never } {
  return properties() ?? {};
}

/** Verified compiler inputs supplied by the composing entry point. */
export interface HostCcOptions {
  readonly compiler: string;
  readonly identity: string;
  readonly archiver: string;
  readonly target: TargetDescription;
}

/**
 * Unoptimized ASan/UBSan callable frames retain result temporaries and
 * redzones.
 * Keep the 32-slot fixed frame charge, then charge eight units per additional
 * slot without changing the runtime ceiling or the small-frame depth limit.
 * The same description applies to Linux x64 and macOS arm64 host compilers.
 */
export const hostCcCallableFrameMultiplier = 8;

/** Fixed callable overhead already covered by the logical frame floor. */
export const hostCcCallableFrameBaseSlots = 32;

/** Build environment allowlist: no ambient include or sanitizer options. */
export const hostCcEnvironment: ProcessEnvironmentPolicy = {
  inherit: ["PATH", "HOME", "TMPDIR"],
};

function requireConfiguration(configuration?: NativeBuildConfiguration): void {
  if (configuration === "optimized") {
    throw new Error(
      "Host C compiler supports only the checked build configuration.",
    );
  }
}

/** Plan instrumented builds for a compiler verified by the caller. */
export function createHostCcToolchain(options: HostCcOptions): NativeToolchain {
  const hostTarget =
    process.platform === "linux" && process.arch === "x64"
      ? "linux-x86_64-gnu"
      : process.platform === "darwin" && process.arch === "arm64"
        ? "macos-aarch64"
        : undefined;
  if (hostTarget == null || options.target.name !== hostTarget) {
    throw new Error(
      `Host C compiler requires execution host target ` +
        `${hostTarget ?? "(unsupported host)"}; got ${options.target.name}.`,
    );
  }
  const libraries = ["-lm", "-lpthread"];
  const flags = [
    "-std=c11",
    "-ffp-contract=off",
    `-DOSEO_CALLABLE_FRAME_MULTIPLIER=${hostCcCallableFrameMultiplier}u`,
    `-DOSEO_CALLABLE_FRAME_BASE_SLOTS=${hostCcCallableFrameBaseSlots}u`,
    "-Wall",
    "-Wextra",
    "-Werror",
    "-pedantic",
    "-g",
    "-fno-omit-frame-pointer",
    "-fsanitize=address,undefined",
    "-fno-sanitize-recover=all",
  ];
  function requireTarget(target: TargetDescription): void {
    const fields = [
      "name",
      "architecture",
      "operatingSystem",
      "abi",
      "atomicsPauseHint",
      "cStandard",
      "executableFormat",
    ] as const;
    if (
      fields.some((field) => target[field] !== options.target[field]) ||
      target.sanitizers.length !== options.target.sanitizers.length ||
      options.target.sanitizers.some(
        (kind) => !target.sanitizers.includes(kind),
      )
    ) {
      throw new Error(
        `Host C compiler ${options.compiler} supports only ` +
          `${options.target.name}; cannot build ${target.name}.`,
      );
    }
  }
  return {
    adapter: "host-cc",
    identity: options.identity,
    environment: hostCcEnvironment,
    createBuildPlan(input) {
      requireConfiguration(input.buildConfiguration);
      requireTarget(input.target);
      if (
        (input.prebuiltRuntimeArchivePath == null) ===
        (input.runtimeSourcePaths.length === 0)
      ) {
        throw new Error("Provide runtime sources or one prebuilt archive.");
      }
      const environment = input.environment ?? { variables: {} };
      for (const name of Object.keys(environment.variables)) {
        if (!hostCcEnvironment.inherit.includes(name)) {
          throw new Error(`Host C environment does not admit ${name}.`);
        }
      }
      const executablePath = join(input.workingDirectory, "fixture-host-cc");
      const archive =
        input.prebuiltRuntimeArchivePath ??
        join(input.workingDirectory, "liboseo-runtime-host-cc.a");
      const objects = input.runtimeSourcePaths.map((_, index) =>
        join(input.workingDirectory, `runtime-${index}.o`),
      );
      const { linkInputs } = input;
      const archives = nativeArchivePaths(input.target, linkInputs);
      const common = [
        ...flags,
        "-I",
        input.runtimeDirectory,
        ...(linkInputs ? ["-iquote", "oseo-sdk"] : []),
      ];
      // A composer that pinned this toolchain supplies the resolved path.
      const compiler = input.compilerPath ?? options.compiler;
      return {
        buildConfiguration: "checked",
        executablePath,
        ...includePropertiesWhen(() => linkInputs && { linkInputs }),
        target: input.target,
        ...includePropertiesWhen(() => {
          if (input.prebuiltRuntimeArchivePath != null) return undefined;
          return { runtimeArchivePath: archive };
        }),
        requests: [
          ...input.runtimeSourcePaths.map((source, index) => ({
            command: compiler,
            args: [...common, "-O2", "-c", source, "-o", objects[index]!],
            cwd: input.workingDirectory,
            environment,
          })),
          ...(input.prebuiltRuntimeArchivePath == null
            ? [
                {
                  command: options.archiver,
                  args: ["rcs", archive, ...objects],
                  cwd: input.workingDirectory,
                  environment,
                },
              ]
            : []),
          {
            command: compiler,
            args: [
              ...common,
              ...((input.prebuiltObjectPaths?.length ?? 0) > 0 ||
              (input.additionalGeneratedSourcePaths?.length ?? 0) > 0
                ? ["-fno-lto"]
                : []),
              input.generatedSourcePath,
              ...(input.additionalGeneratedSourcePaths ?? []),
              ...(input.prebuiltObjectPaths ?? []),
              archive,
              ...archives,
              ...libraries,
              "-o",
              executablePath,
            ],
            cwd: input.workingDirectory,
            environment,
          },
        ],
      };
    },
    harnessObjectReuse: {
      async createKey(input) {
        requireConfiguration(input.buildConfiguration);
        requireTarget(input.target);
        return await createHarnessObjectKey(input, {
          adapter: `host-cc-fragments-v1:${options.identity}`,
          compileFlags: [
            options.compiler,
            ...flags,
            "-I",
            ".",
            "-fno-lto",
            "-ffile-prefix-map=<working-directory>=/oseo/harness",
            "-c",
            "harness.c",
            "-o",
            "harness.o",
          ],
          runtimeFlags: [...flags, "-I", "<runtime-directory>", "-O2"],
          linkFlags: [
            options.compiler,
            ...flags,
            "-I",
            "<runtime-directory>",
            "-fno-lto",
            "<launcher>",
            "<case>",
            "<harness-object>",
            "<runtime-archive>",
            ...libraries,
          ],
        });
      },
      createBuildRequest(input) {
        requireConfiguration(input.buildConfiguration);
        requireTarget(input.target);
        for (const name of Object.keys(input.environment.variables)) {
          if (!hostCcEnvironment.inherit.includes(name)) {
            throw new Error(`Host C environment does not admit ${name}.`);
          }
        }
        return {
          command: input.compilerPath ?? options.compiler,
          args: [
            ...flags,
            "-I",
            ".",
            "-fno-lto",
            `-ffile-prefix-map=${input.workingDirectory}=/oseo/harness`,
            "-c",
            "harness.c",
            "-o",
            "harness.o",
          ],
          cwd: input.workingDirectory,
          environment: input.environment,
        };
      },
    },
    runtimeArchiveReuse: {
      createIdentityRequest(cwd, environment, compilerPath) {
        return {
          command: compilerPath ?? options.compiler,
          args: ["--version"],
          cwd,
          environment,
        };
      },
      pinToolchain() {
        // This adapter is composed with an already resolved compiler path,
        // so the identity text names nothing the composer does not have.
        return {
          compilerPath: options.compiler,
          watchedPaths: [options.compiler],
        };
      },
      async createKey(input) {
        requireConfiguration(input.buildConfiguration);
        requireTarget(input.target);
        const bytes = new TextEncoder().encode(
          JSON.stringify({
            adapter: "host-cc-v1",
            options,
            flags,
            libraries,
            input: {
              buildConfiguration: input.buildConfiguration ?? "checked",
              linkInputs: input.linkInputs,
              runtimeAbiVersion: input.runtimeAbiVersion,
              runtimeAssets: input.runtimeAssets,
              target: input.target,
              toolchainEnvironment: input.toolchainEnvironment,
              toolchainIdentity: input.toolchainIdentity,
            },
          }),
        );
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        return [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
      },
    },
  };
}
