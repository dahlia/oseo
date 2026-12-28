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
import test from "node:test";

import {
  createFfiModuleLoader,
  findPrivateIntrinsic,
  findPrivateIntrinsicModule,
  isPrivateIntrinsicModuleId,
  privateIntrinsicModules,
  privateStringModuleId,
} from "../src/index.ts";
import type {
  PrivateIntrinsicActivation,
  PrivateIntrinsicModuleDefinition,
} from "../src/index.ts";
import { indexPrivateIntrinsics } from "../src/private-intrinsics.ts";

const activation: PrivateIntrinsicActivation = {
  type: "Scratch",
  variable: "scratch",
  release: "scratch_release",
};
const first: PrivateIntrinsicModuleDefinition = {
  id: "oseo:private/first",
  header: "first.h",
  exports: {
    readFirst: { arity: 1, helper: "read_first" },
    openFirst: { arity: 0, helper: "open_first", activation },
    closeFirst: { arity: 0, helper: "close_first", activation },
  },
};

test("the table lists each module and resolves its exports", () => {
  for (const module of privateIntrinsicModules) {
    assert.equal(findPrivateIntrinsicModule(module.id), module);
    for (const [name, { arity, helper }] of Object.entries(module.exports)) {
      const found = findPrivateIntrinsic(name);
      assert.equal(found?.module, module);
      assert.deepEqual([found?.arity, found?.helper], [arity, helper]);
    }
  }
  assert.ok(isPrivateIntrinsicModuleId(privateStringModuleId));
  for (const id of [undefined, "", "oseo:private/", "oseo:private/absent"]) {
    assert.equal(isPrivateIntrinsicModuleId(id), false);
  }
  for (const name of [undefined, "absent", "toString", "__proto__"]) {
    assert.equal(findPrivateIntrinsic(name), undefined);
  }
});

test("a table refuses definitions that later stages could confuse", () => {
  const second: PrivateIntrinsicModuleDefinition = {
    id: "oseo:private/second",
    header: "second.h",
    exports: { readSecond: { arity: 1, helper: "read_second" } },
  };
  const { modules, intrinsics } = indexPrivateIntrinsics([first, second]);
  assert.deepEqual([...modules.keys()], [first.id, second.id]);
  assert.equal(intrinsics.get("readSecond")?.module, second);
  assert.throws(
    () => indexPrivateIntrinsics([first, { ...second, id: first.id }]),
    /oseo:private\/first is defined twice/u,
  );
  assert.throws(
    () =>
      indexPrivateIntrinsics([
        first,
        { ...second, exports: { readFirst: { arity: 1, helper: "other" } } },
      ]),
    /readFirst is defined twice/u,
  );
  assert.throws(
    () =>
      indexPrivateIntrinsics([
        first,
        {
          ...second,
          exports: {
            openSecond: {
              arity: 0,
              helper: "open_second",
              activation: { ...activation, type: "Other" },
            },
          },
        },
      ]),
    /scratch is defined twice/u,
  );
});

test("a loader admits each table module at most once", async () => {
  const registration = {
    canonicalId: privateStringModuleId,
    trustedImporters: ["file:///entry.ts"],
  } as const;
  for (const accepted of [registration, [registration]]) {
    // eslint-disable-next-line no-await-in-loop -- Both forms are one record.
    const loaded = await createFfiModuleLoader(new Map(), [], accepted).load(
      privateStringModuleId,
    );
    assert.equal(loaded.privateIntrinsicModule, registration);
  }
  for (const registrations of [undefined, []]) {
    // eslint-disable-next-line no-await-in-loop -- Neither form authorizes.
    const { diagnostics } = await createFfiModuleLoader(
      new Map(),
      [],
      registrations,
    ).load(privateStringModuleId);
    assert.equal(diagnostics[0]?.code, "OSEO1001");
  }
  for (const refused of [
    [registration, registration],
    { ...registration, canonicalId: "oseo:private/absent" },
  ] as const) {
    assert.throws(
      () => createFfiModuleLoader(new Map(), [], refused),
      /Invalid or duplicated private intrinsic registration/u,
    );
  }
});
