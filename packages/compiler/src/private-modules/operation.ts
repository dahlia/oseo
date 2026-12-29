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
  type: "OseoPrivateOperation",
  variable: "native_operation",
  release: "oseo_private_operation_release",
};

/**
 * Native operations of ADR 0039 for a wrapper that returns a promise. The
 * wrapper offers the operation that will settle its promise and then calls
 * its start binding. The bridge behind that binding claims the offer, so
 * neither a promise nor a context crosses the generated adapter.
 *
 * The offer makes every reservation and returns the token. Leaving the
 * entry withdraws an offer that no bridge published, so a start that
 * fails or throws releases its reservations without a call of its own.
 * `withdrawOperation()` does the same earlier, for a wrapper that settles
 * the promise itself before it returns.
 */
export const privateOperationModule: PrivateIntrinsicModuleDefinition = {
  id: "oseo:private/operation",
  header: "runtime_private_operation.h",
  exports: {
    offerOperation: {
      arity: 3,
      helper: "oseo_private_operation_offer",
      activation,
    },
    withdrawOperation: {
      arity: 0,
      helper: "oseo_private_operation_withdraw",
      activation,
    },
    cancelOperation: { arity: 1, helper: "oseo_private_operation_cancel" },
  },
};
