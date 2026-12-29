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
import { pathToFileURL } from "node:url";

import {
  createFileModuleResolution,
  createPackageIndex,
  type FileModuleResolution,
} from "../packages/host/src/index.ts";

/** One entry file and the policy that resolves and reads its imports. */
export interface EntryModuleFiles extends FileModuleResolution {
  readonly entryId: string;
}

/**
 * Identify an entry or Script file as a build of it does, over an index that
 * observes the filesystem from now on.
 */
export async function openEntryFile(
  path: string,
  runtimeAbiVersion?: string,
): Promise<EntryModuleFiles> {
  const files = createFileModuleResolution(
    createPackageIndex(),
    runtimeAbiVersion == null ? {} : { runtimeAbiVersion },
  );
  const { canonicalId, diagnostics } = await files.resolveEntry(
    pathToFileURL(path).href,
  );
  assert.deepEqual(diagnostics, []);
  assert.ok(canonicalId != null);
  return { ...files, entryId: canonicalId };
}
