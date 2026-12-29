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

import type { PrivateIntrinsicModuleDefinition } from "./definition.ts";

const activation = {
  type: "OseoPrivateBigIntViews",
  variable: "bigint_views",
  release: "oseo_private_bigint_release",
};

function operation(name: string, arity: number) {
  return { arity, helper: `oseo_private_bigint_${name}`, activation };
}

/** Rooted, read-only magnitudes and publication from distinct u32 storage. */
export const privateBigIntModule: PrivateIntrinsicModuleDefinition = {
  id: "oseo:private/bigint",
  header: "runtime_private_bigint.h",
  exports: {
    openBigIntView: operation("open", 1),
    bigintLimbCount: operation("limb_count", 1),
    bigintLimbAt: operation("limb_at", 2),
    bigintIsNegative: operation("is_negative", 1),
    publishBigInt: operation("publish", 3),
  },
};
