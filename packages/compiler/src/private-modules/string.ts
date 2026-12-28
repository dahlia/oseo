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
  PrivateIntrinsicActivation,
  PrivateIntrinsicModuleDefinition,
} from "./definition.ts";

/** Virtual module identity reserved for the runtime's string intrinsics. */
export const privateStringModuleId = "oseo:private/string";

/** Host scratch for the UTF-16 units appended so far. */
const builder: PrivateIntrinsicActivation = {
  type: "OseoPrivateStringBuilder",
  variable: "string_builder",
  release: "oseo_private_string_release",
};

/** Raw UTF-16 reads and one bounded string builder per activation. */
export const privateStringModule: PrivateIntrinsicModuleDefinition = {
  id: privateStringModuleId,
  header: "runtime_private_string.h",
  exports: {
    codeUnitAt: { arity: 2, helper: "oseo_private_string_code_unit" },
    length: { arity: 1, helper: "oseo_private_string_length" },
    appendUnit: {
      arity: 1,
      helper: "oseo_private_string_append_unit",
      activation: builder,
    },
    finishString: {
      arity: 0,
      helper: "oseo_private_string_finish",
      activation: builder,
    },
  },
};
