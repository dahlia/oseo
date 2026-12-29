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
  type: "OseoPrivateArena",
  variable: "work_arena",
  release: "oseo_private_arena_release",
};

function operation(name: string, arity: number) {
  return { arity, helper: `oseo_private_arena_${name}`, activation };
}

/** One builder per activation. Publication consumes the entire builder. */
export const privateArenaModule: PrivateIntrinsicModuleDefinition = {
  id: "oseo:private/arena",
  header: "runtime_private_arena.h",
  exports: {
    defineArray: operation("define", 3),
    reserveNext: operation("reserve", 1),
    writeField: operation("write", 4),
    readField: operation("read", 3),
    publishArena: operation("publish", 0),
  },
};
