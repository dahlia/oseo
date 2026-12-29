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
  type: "OseoPrivateRecordView",
  variable: "value_record",
  release: "oseo_private_record_release",
};

function operation(name: string, arity: number) {
  return { arity, helper: `oseo_private_record_${name}`, activation };
}

/**
 * Typed access to the record of managed values that a native site lends to
 * the entry its hook calls. Each accessor takes the record's token and names
 * a slot by index. A function in the record is called through its slot and
 * is never returned.
 */
export const privateRecordModule: PrivateIntrinsicModuleDefinition = {
  id: "oseo:private/record",
  header: "runtime_private_record.h",
  exports: {
    // The entry's generated unit defines this one over its own grants.
    openRecord: operation("open", 1),
    recordLength: operation("length", 1),
    recordKey: operation("key", 2),
    recordValue: operation("value", 2),
    recordHasCallable: operation("has_callable", 2),
    recordCall: operation("call", 3),
    recordAnswer: operation("answer", 3),
  },
};
