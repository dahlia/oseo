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

/** Virtual module identity reserved for the runtime's realm services. */
export const privateRealmModuleId = "oseo:private/realm";

/**
 * Errors and promises of the running realm, which is the realm of the
 * built-in that called the entry. No helper reads a global binding.
 *
 * Each error kind is its own export, so the import list closes the set and
 * an entry cannot select a kind at run time. The kinds are the ones a
 * built-in throws with a message alone. A helper charges no frame slots of
 * its own beyond the ones its entry already holds.
 */
export const privateRealmModule: PrivateIntrinsicModuleDefinition = {
  id: privateRealmModuleId,
  header: "runtime_private_realm.h",
  exports: {
    throwError: { arity: 1, helper: "oseo_private_realm_throw_error" },
    throwRangeError: {
      arity: 1,
      helper: "oseo_private_realm_throw_range_error",
    },
    throwSyntaxError: {
      arity: 1,
      helper: "oseo_private_realm_throw_syntax_error",
    },
    throwTypeError: { arity: 1, helper: "oseo_private_realm_throw_type_error" },
    throwURIError: { arity: 1, helper: "oseo_private_realm_throw_uri_error" },
    createPromise: { arity: 0, helper: "oseo_private_realm_create_promise" },
    resolvePromise: { arity: 2, helper: "oseo_private_realm_resolve_promise" },
    rejectPromise: { arity: 2, helper: "oseo_private_realm_reject_promise" },
  },
};
