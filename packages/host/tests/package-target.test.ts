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
  parseBareRequest,
  selectMap,
  type Target,
} from "../src/package-target.ts";

const directory = "file:///project/node_modules/example/";
const base = {
  manifestUrl: directory + "package.json",
  conditions: new Set(["oseo", "import"]),
  directory,
};

function choose(value: Target, key = ".") {
  return selectMap({ ...base, map: "exports", value, key });
}

test("validates a bare request before package lookup", () => {
  assert.deepEqual(parseBareRequest("@scope/name/a//b"), {
    name: "@scope/name",
    subpath: "./a//b",
  });
  for (const request of [
    "",
    ".",
    "..",
    "/name",
    "@",
    "@a",
    "@/b",
    "@a/",
    "@a/..",
    "abc%20",
    "a\\b",
    "p/a/%2E",
    "p/a/..",
    "p/%6eode_modules",
    "p/x%2Fy",
    "p/x%5cy",
    "data:text",
    "#name",
    "a?b",
  ])
    assert.equal(parseBareRequest(request), undefined, request);
});

test("conditions skip only unmatched branches in order", async () => {
  const map = {
    import: { browser: "./inactive.js" },
    default: "./first.js",
    oseo: "./last.js",
  };
  const result = await choose(map);
  assert.equal(result.selectedUrl, directory + "first.js");
  assert.deepEqual(result.selection?.[0]?.path, ["default"]);
  for (const [value, reason] of [
    [{ import: null, default: "./ok" }, "blocked-target"],
    [{ import: false, default: "./ok" }, "invalid-package-target"],
    [{ ".": "./ok", default: "./ok" }, "invalid-package-map"],
    [[{ import: "./ok", 5: "./bad" }, "./ok"], "invalid-package-map"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Check each finding.
    const failed = await choose(value);
    assert.ok(failed.kind !== "selected");
    assert.equal(failed.classification.reason, reason);
  }
});

test("exact keys, prefixes and trailers decide blocks", async () => {
  const map = {
    "./a*bc": "./short/*",
    "./ab*": "./prefix/*",
    "./ab*c": "./trailer/*/*",
    "./ab*x*c": "./ignored",
    "./abxc": null,
  };
  const blocked = await choose(map, "./abxc");
  assert.deepEqual(blocked.selection?.[0]?.key, "./abxc");
  assert.equal(blocked.kind, "failed");
  const winner = await choose(map, "./ab$x/c");
  assert.equal(winner.selectedUrl, directory + "trailer/$x//$x/");
  assert.equal(winner.selection?.[0]?.key, "./ab*c");
  assert.equal(
    (await choose(map, "./abxy")).selectedUrl,
    directory + "prefix/xy",
  );
});

test("arrays keep pending errors and blocks", async () => {
  const skip = { node: "./skip" };
  for (const [value, reason, path] of [
    [[false, null, skip], "blocked-target", [1]],
    [[false, skip], "invalid-package-target", [0]],
    [[null, false], "invalid-package-target", [1]],
    [[null, skip], "blocked-target", [0]],
    [[], "blocked-target", []],
    [[skip], "not-exported", []],
  ] satisfies [Target, string, number[]][]) {
    // eslint-disable-next-line no-await-in-loop -- Verify each array path.
    const result = await choose(value);
    assert.ok(result.kind !== "selected");
    assert.equal(result.classification.reason, reason);
    assert.deepEqual(result.selection?.[0]?.path, path);
  }
  const selected = await choose([null, "../bad", "./a//b", "./second"]);
  assert.equal(selected.selectedUrl, directory + "a//b");
  assert.deepEqual(selected.selection?.[0]?.path, [2]);
  const pattern = await choose({ "./*": ["./*", "./second"] }, "./a//b");
  assert.equal(pattern.selectedUrl, directory + "a//b");
  assert.deepEqual(pattern.selection?.[0]?.path, [0]);
});

test("rejects forbidden segments before and after substitution", async () => {
  for (const [target, key] of [
    ["./%2e/foo", "./x"],
    ["./a/../b", "./x"],

    ["./%4EODE_module%73/x", "./x"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Invalid literal targets.
    const result = await choose({ "./*": target }, key);
    assert.equal(result.kind, "invalid");
  }
  for (const [target, key] of [
    ["./node_*/x", "./modules"],
    ["./prefix*", "./%2e%2e"],
    ["./*", "./x/%5c"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Check the first target.
    const result = await choose({ "./*": target }, key);
    assert.equal(result.kind, "failed");
  }
});

test("the require-only trial never looks up an external package", async () => {
  const result = await selectMap({
    ...base,
    map: "imports",
    value: { "#dep": { require: "absent" } },
    key: "#dep",
    external: () => assert.fail("unexpected lookup"),
  });
  assert.equal(result.kind, "failed");
  assert.equal(result.classification.reason, "require-only");
  assert.equal(result.selectedUrl, undefined);
  for (const [value, reason] of [
    [{ require: "./missing" }, "require-only"],
    [{ require: "../bad" }, "not-exported"],
    [{ import: null, require: "./ok" }, "blocked-target"],
    [{ import: "../bad", require: "./ok" }, "invalid-package-target"],
    [{ require: null }, "not-exported"],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- Verify each trial.
    const failure = await choose(value);
    assert.ok(failure.kind !== "selected");
    assert.equal(failure.classification.reason, reason);
  }
});

test("a local target interprets raw backslashes as separators", async () => {
  const selected = await choose("./lib\\a.js");
  assert.equal(selected.selectedUrl, directory + "lib/a.js");
  for (const target of [".\\..\\x", "./a\\..\\..\\x", "./a\\node_modules\\b"]) {
    // eslint-disable-next-line no-await-in-loop -- Compare each target.
    const result = await choose(target);
    assert.equal(result.kind, "invalid", target);
  }
  const pattern = await choose({ "./*": "./lib\\*" }, "./dir\\a.js");
  assert.equal(pattern.selectedUrl, directory + "lib/dir/a.js");
});

test("encoded separators end the selected target array", async () => {
  for (const path of ["lib%2fa.js", "lib%5Ca.js", "lib%zz.js"]) {
    // eslint-disable-next-line no-await-in-loop -- Keep each failure distinct.
    const result = await choose(["./" + path, "./b.mjs"]);
    assert.equal(result.kind, "failed");
    assert.equal(result.classification.reason, "invalid-specifier");
    assert.deepEqual(result.selection?.[0]?.path, [0]);
  }
  const query = await choose(["./lib.js?q=%2f", "./b.mjs"]);
  assert.equal(query.selectedUrl, directory + "lib.js?q=%2f");
});

test("invalid external names terminate imports arrays", async () => {
  for (const target of [".hidden", ".", "@scope", "%61bsent", "p\\x", ".."]) {
    // eslint-disable-next-line no-await-in-loop -- Each name must fail.
    const result = await selectMap({
      ...base,
      map: "imports",
      key: "#x",
      value: { "#x": [target, "./b.mjs"] },
      external: () => assert.fail("invalid name reached package walk"),
    });
    assert.equal(result.kind, "failed", target);
    assert.equal(result.classification.reason, "invalid-specifier");
    assert.deepEqual(result.selection?.[0]?.path, [0]);
  }
  const fallback = await selectMap({
    ...base,
    map: "imports",
    key: "#x",
    value: { "#x": ["../a", "/a", "node:fs", "./b.mjs"] },
  });
  assert.equal(fallback.selectedUrl, directory + "b.mjs");
});

test("invalid wildcard requests cannot retry an external peer", async () => {
  for (const capture of [
    "../a",
    "node_modules/a",
    "%2e./a",
    "a%2fb",
    ".\\..\\x",
    "a\\..\\..\\x",
    "a\\node_modules\\b",
  ]) {
    // eslint-disable-next-line no-await-in-loop -- Test each capture.
    const result = await selectMap({
      ...base,
      map: "imports",
      key: "#x/" + capture,
      value: { "#x/*": ["./lib/*", "q/a.js"] },
      external: async () => ({
        kind: "selected",
        boundary: directory,
        selectedUrl: directory + "q/a.js",
      }),
    });
    assert.equal(result.kind, "failed", capture);
    assert.equal(result.classification.reason, "invalid-specifier");
    assert.deepEqual(result.selection?.[0]?.path, [0]);
  }
});

test("primitive exports cannot trigger external fallback", async () => {
  for (const value of [true, 12]) {
    // eslint-disable-next-line no-await-in-loop -- Compare both primitives.
    const result = await selectMap({
      ...base,
      map: "imports",
      key: "#x",
      value: { "#x": ["peer", "./b.mjs"] },
      external: () => choose(value),
    });
    assert.equal(result.kind, "failed");
    assert.equal(result.classification.reason, "not-exported");
  }
});
