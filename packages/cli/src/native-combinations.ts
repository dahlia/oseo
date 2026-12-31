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

import type {
  NativeBuildConfiguration,
  NativeToolchain,
  RuntimeInput,
  TargetDescription,
  TargetName,
} from "@oseo/compiler";

/**
 * Where a build takes a native symbol from: a system library of the target,
 * a registered runtime source, or a static archive of the provider SDK.
 */
export type NativeProviderKind = "system" | "bundled" | "sdk";

/** Whether the loader or the linker resolves the provider's symbols. */
export type NativeLinkKind = "dynamic" | "static";

/**
 * What the linked evidence did with a combination. Only `executed` means
 * supported: a record built the row and ran the result on its target. A
 * `link-only` row was built and its image inspected, and nothing ran it. A
 * `pending` row is built by a required test lane that no record has passed:
 * nothing has built or run it, the document lists it outside the matrix, and
 * a user-facing build must refuse it.
 */
export type NativeCombinationStatus = "executed" | "link-only" | "pending";

/**
 * One row of the matrix that *docs/evidence/ffi-rollout/COMBINATIONS.md*
 * publishes with its evidence. `mise run check:native-combinations` fails
 * when that document and this table differ.
 */
export interface NativeCombination {
  readonly target: TargetName;
  /** The `NativeToolchain.adapter` that builds the row. */
  readonly toolchain: string;
  readonly provider: NativeProviderKind;
  readonly link: NativeLinkKind;
  /** Additional system library required by a private bridge, if any. */
  readonly library: "default" | "libcrypto" | "CommonCrypto";
  readonly configurations: readonly NativeBuildConfiguration[];
  readonly status: NativeCombinationStatus;
}

const both = ["checked", "optimized"] as const;
/** The host C adapter refuses every other configuration. */
const checked = ["checked"] as const;

function row(
  target: TargetName,
  toolchain: string,
  provider: NativeProviderKind,
  link: NativeLinkKind,
  configurations: readonly NativeBuildConfiguration[],
  status: NativeCombinationStatus,
  library: NativeCombination["library"] = "default",
): NativeCombination {
  return Object.freeze({
    target,
    toolchain,
    provider,
    link,
    library,
    configurations: Object.freeze([...configurations]),
    status,
  });
}

/**
 * Every combination that a build with native inputs may use. A row admits
 * the build and claims nothing beyond its status. Add or promote a row in
 * the change that adds the evidence file its published row links.
 */
export const nativeCombinations: readonly NativeCombination[] = Object.freeze([
  row("linux-x86_64-gnu", "zig", "system", "dynamic", both, "executed"),
  row("linux-x86_64-gnu", "zig", "bundled", "static", both, "executed"),
  row("linux-x86_64-gnu", "zig", "sdk", "static", both, "executed"),
  row("linux-x86_64-gnu", "host-cc", "system", "dynamic", checked, "executed"),
  row("linux-x86_64-gnu", "host-cc", "bundled", "static", checked, "executed"),
  row("linux-x86_64-gnu", "host-cc", "sdk", "static", checked, "executed"),
  row("linux-aarch64-musl", "zig", "system", "static", both, "link-only"),
  row("linux-aarch64-musl", "zig", "bundled", "static", both, "link-only"),
  row("linux-aarch64-musl", "zig", "sdk", "static", both, "link-only"),
  row("macos-aarch64", "zig", "system", "dynamic", both, "executed"),
  row("macos-aarch64", "zig", "bundled", "static", both, "executed"),
  row("macos-aarch64", "zig", "sdk", "static", both, "executed"),
  row("macos-aarch64", "host-cc", "system", "dynamic", checked, "executed"),
  row("macos-aarch64", "host-cc", "bundled", "static", checked, "executed"),
  row(
    "linux-x86_64-gnu",
    "zig",
    "system",
    "dynamic",
    both,
    "executed",
    "libcrypto",
  ),
  row(
    "linux-x86_64-gnu",
    "host-cc",
    "system",
    "dynamic",
    checked,
    "executed",
    "libcrypto",
  ),
  row(
    "macos-aarch64",
    "zig",
    "system",
    "dynamic",
    both,
    "executed",
    "CommonCrypto",
  ),
  row(
    "macos-aarch64",
    "host-cc",
    "system",
    "dynamic",
    checked,
    "executed",
    "CommonCrypto",
  ),
]);

/**
 * Refuse a user build that a `pending` row admits. Only a required test
 * lane may build such a row, because no record has built or run it.
 */
export function refusePendingCombinations(
  rows: readonly NativeCombination[],
  configuration: NativeBuildConfiguration,
): void {
  const pending = rows.find((entry) => entry.status === "pending");
  if (pending)
    throw new Error(
      `Pending FFI combination: ${pending.target}, ` +
        `${pending.toolchain}, ${pending.provider}, ` +
        `${pending.link}, ${configuration}.`,
    );
}

/** A build whose native inputs need a row that the matrix does not list. */
export class NativeCombinationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeCombinationError";
  }
}

const providerOrder: readonly NativeProviderKind[] = [
  "system",
  "bundled",
  "sdk",
];

/**
 * The provider kinds that a runtime's registrations make a build link. An
 * adapter names a bundled source or leaves the provider to the target's
 * system library, and the inventory later refuses any other pairing.
 */
export function nativeProviderKinds(
  runtime: Pick<RuntimeInput, "generatedInputs" | "providerSdk">,
): readonly NativeProviderKind[] {
  const kinds = new Set<NativeProviderKind>();
  for (const input of runtime.generatedInputs ?? []) {
    if (input.kind !== "ffi-adapter") continue;
    kinds.add(input.provider == null ? "system" : "bundled");
  }
  if (runtime.providerSdk != null) kinds.add("sdk");
  return providerOrder.filter((kind) => kinds.has(kind));
}

/**
 * How a target links a provider. Registered sources and SDK archives are
 * always linked into the executable. A system library is loaded at run time
 * except in the static musl profile.
 */
export function nativeLinkKind(
  target: Pick<TargetDescription, "abi">,
  provider: NativeProviderKind,
): NativeLinkKind {
  return provider === "system" && target.abi !== "musl" ? "dynamic" : "static";
}

/**
 * Find the row for each provider kind that the runtime links, and refuse
 * the build when one is missing. Call this before the toolchain plans or
 * runs anything. A runtime without native inputs needs no row, so the result
 * is empty and no adapter ID is required. The result carries each row's
 * status, so a caller that serves user builds can refuse a `pending` row.
 */
export function requireNativeCombinations(
  runtime: Pick<RuntimeInput, "generatedInputs" | "providerSdk">,
  target: Pick<TargetDescription, "abi" | "name">,
  toolchain: Pick<NativeToolchain, "adapter">,
  configuration: NativeBuildConfiguration,
): readonly NativeCombination[] {
  const admitted: NativeCombination[] = [];
  const missing: string[] = [];
  const adapter = toolchain.adapter;
  const required = nativeProviderKinds(runtime).map(
    (provider): Pick<NativeCombination, "provider" | "library"> => ({
      provider,
      library: "default",
    }),
  );
  // A bundled bridge also needs its platform provider. A libc row alone
  // must never admit that dependency, particularly on static musl.
  if (
    runtime.generatedInputs?.some(
      (input) =>
        input.kind === "ffi-adapter" &&
        input.logicalHeader === "digest_bridge.h",
    )
  ) {
    required.push({
      provider: "system",
      library: target.name === "macos-aarch64" ? "CommonCrypto" : "libcrypto",
    });
  }
  for (const { provider, library } of required) {
    const link = nativeLinkKind(target, provider);
    const found = nativeCombinations.find(
      (candidate) =>
        candidate.target === target.name &&
        candidate.toolchain === adapter &&
        candidate.provider === provider &&
        candidate.link === link &&
        candidate.library === library &&
        candidate.configurations.includes(configuration),
    );
    if (found != null) {
      admitted.push(found);
      continue;
    }
    missing.push(
      `target '${target.name}', toolchain '${adapter ?? "(unnamed)"}', ` +
        `provider kind '${provider}', link kind '${link}', ` +
        (library === "default" ? "" : `library '${library}', `) +
        `build configuration '${configuration}'`,
    );
  }
  if (missing.length > 0)
    throw new NativeCombinationError(
      "The supported native input combinations have no row for " +
        `${missing.join("; or for ")}.`,
    );
  return admitted;
}
