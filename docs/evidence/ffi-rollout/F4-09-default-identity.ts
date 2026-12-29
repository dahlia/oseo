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
 * Prints the identity of the default runtime for FFI rollout unit F4-09:
 * the archive key and one digest over every prepared asset, for each
 * target and build configuration. F4-09 must leave both unchanged, so the
 * output of this script is compared between the base revision and the
 * unit's revision. See *F4-09.md* for the procedure and the result.
 *
 * Usage: `node docs/evidence/ffi-rollout/F4-09-default-identity.ts`
 */

import { createHash } from "node:crypto";
import process from "node:process";

import {
  defaultComponents,
  prepareNativeRuntime,
} from "../../../packages/cli/src/index.ts";
import { describeTarget } from "../../../packages/compiler/src/index.ts";
import {
  createDenoHost,
  createNodeHost,
} from "../../../packages/host/src/index.ts";

const { runtime, toolchain } = defaultComponents;
const host =
  process.versions.deno == null ? createNodeHost() : createDenoHost();
const input = runtime.getRuntimeInput();
console.log("abi", input.abiVersion, "assets", input.assets.length);
for (const target of [
  "linux-x86_64-gnu",
  "linux-aarch64-musl",
  "macos-aarch64",
] as const) {
  for (const configuration of ["checked", "optimized"] as const) {
    // eslint-disable-next-line no-await-in-loop -- Print in a fixed order.
    const prepared = await prepareNativeRuntime(
      host,
      toolchain,
      describeTarget(target),
      runtime,
      configuration,
    );
    const digest = createHash("sha256");
    for (const { contents, kind, name } of prepared.assets) {
      digest.update(`${kind}\0${name}\0${contents.length}\0`);
      digest.update(contents);
    }
    console.log(
      target,
      configuration,
      prepared.archiveKey,
      prepared.assets.length,
      digest.digest("hex"),
    );
  }
}
