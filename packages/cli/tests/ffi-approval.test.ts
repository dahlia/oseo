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
import { constants } from "node:buffer";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import type { PackageFfiIdentity, PackageFfiInstance } from "@oseo/host";

import * as approvalModule from "../src/ffi-approval.ts";
import {
  checkFfiApproval,
  checkFfiWrapperApproval,
  ffiApprovalDigest,
  ffiApprovalFileName,
  ffiApprovalLocationProblem,
  ffiApprovalSizeLimit,
  ffiSdkVersion,
  formatFfiApproval,
  formatFfiReview,
  linkedFfiApprovalDifference,
  observeFfiBinding,
  parseFfiApproval,
  unusedFfiApprovals,
  type FfiApproval,
  type FfiApprovalField,
  type FfiApprovalGrant,
  type FfiApprovalRefusal,
  type FfiApprovalRefusalReason,
  type FfiApprovedBinding,
  type FfiApprovedPackage,
  type FfiBindingObservation,
  type FfiBindingSource,
  type FfiObservedNativeInputs,
} from "../src/ffi-approval.ts";
import type { SdkSymbol } from "../src/native-symbols.ts";

const hex = (digit: string) => digit.repeat(64);
const tree = (digit: string) => "oseo-package-tree-v1:" + hex(digit);
const encode = (text: string) => new TextEncoder().encode(text);

const identity: PackageFfiIdentity = {
  instancePath: "node_modules/counter",
  name: "counter",
  version: "1.0.0",
  contentDigest: tree("a"),
};
const wrapperIdentity: PackageFfiIdentity = {
  instancePath: "node_modules/wrapper",
  name: "wrapper",
  version: "2.0.0",
  contentDigest: tree("b"),
};

/** A system binding, as a build for glibc observes it. */
const system: FfiBindingObservation = {
  kind: "observed",
  instance: identity,
  declaration: "./native/math.ffi.d.ts",
  binding: "scale",
  target: "linux-x86_64-gnu",
  provider: { kind: "system", library: "libm.so.6" },
  linkKind: "dynamic",
  symbol: "ldexp",
  symbolVersion: "GLIBC_2.2.5",
  nativeInputs: null,
};

type PackageInputs = Extract<FfiObservedNativeInputs, { owner: "package" }>;
type ProjectInputs = Extract<FfiObservedNativeInputs, { owner: "project" }>;

const packageInputs: PackageInputs = {
  owner: "package",
  directory: "./native/sdk",
  headers: [{ name: "counter.h", sha256: hex("1") }],
  archives: [
    { name: "counter.a", sha256: hex("2") },
    { name: "base.a", sha256: hex("3") },
  ],
  deploymentDependencies: [],
};
const projectInputs: ProjectInputs = {
  owner: "project",
  sdk: "zlib",
  version: "1.3",
  deploymentDependencies: ["libz.so.1"],
};

/** A binding to an archive that the package ships. */
const owned: FfiBindingObservation = {
  kind: "observed",
  instance: identity,
  declaration: "./native/counter.ffi.d.ts",
  binding: "next",
  target: "linux-x86_64-gnu",
  provider: { kind: "sdk", archive: "counter.a", member: "counter.o" },
  linkKind: "static",
  symbol: "counter_next",
  symbolVersion: null,
  nativeInputs: packageInputs,
};

/** A binding to an SDK that the project registers. */
const external: FfiBindingObservation = {
  kind: "observed",
  instance: identity,
  declaration: "./native/ext.ffi.d.ts",
  binding: "inflate",
  target: "linux-x86_64-gnu",
  provider: { kind: "sdk", archive: "zlib.a", member: "inflate.o" },
  linkKind: "static",
  symbol: "inflate_one",
  symbolVersion: null,
  nativeInputs: projectInputs,
};

function approved(
  observed: FfiBindingObservation,
  wrappers: readonly string[] = [],
): FfiApprovedBinding {
  const { kind: _kind, instance: _, nativeInputs, ...rest } = observed;
  return {
    ...rest,
    nativeInputs:
      nativeInputs?.owner === "project"
        ? {
            owner: "project",
            sdk: nativeInputs.sdk,
            versions: { atLeast: "1.2", below: "2" },
            deploymentDependencies: nativeInputs.deploymentDependencies,
          }
        : nativeInputs,
    wrappers,
  };
}

/** The static musl profile links libc, which versions no symbol. */
const musl: FfiBindingObservation = {
  ...system,
  target: "linux-aarch64-musl",
  provider: { kind: "system", library: "libc.a" },
  linkKind: "static",
  symbolVersion: null,
};

/** A record of the system binding for the package at another path. */
function recordAt(instancePath: string): FfiApprovedPackage {
  return { ...identity, instancePath, bindings: [approved(system)] };
}

/** Two records: an owner of four bindings and one wrapper of the first. */
function records(): FfiApprovedPackage[] {
  return [
    {
      ...identity,
      bindings: [
        approved(owned),
        approved(external),
        approved(musl),
        approved(system, [wrapperIdentity.instancePath]),
      ],
    },
    { ...wrapperIdentity, bindings: [] },
  ];
}

const printable = /^[\u0020-\u007e]*$/u;
/** Words that would tell a reader how to make a refusal go away. */
const advice = new RegExp(
  "\\b(?:run|rerun|add|insert|copy|paste|write|update|edit|replace)\\b" +
    "|to approve|approve (?:it|this|with)|--[a-z]",
  "iu",
);

/** Everything that a function of the module can return. */
type Outcome =
  | FfiApproval
  | FfiApprovalGrant
  | FfiApprovalRefusal
  | FfiBindingObservation;

function refused(
  result: Outcome | undefined,
  reason: FfiApprovalRefusalReason,
  message?: RegExp,
): FfiApprovalRefusal {
  assert.ok(result?.kind === "refused", "expected a refusal for " + reason);
  assert.equal(result.reason, reason, result.message);
  if (message != null) assert.match(result.message, message);
  // Nothing quoted in a refusal may hide, reorder or imitate other text,
  // run on without bound, or say how to approve.
  assert.match(result.message, printable);
  assert.ok(result.message.length <= 4096, "an unbounded message");
  assert.doesNotMatch(result.message, advice);
  return result;
}

/** The file is valid. */
function valid(result: Outcome): FfiApproval {
  assert.ok(result.kind === "approval", JSON.stringify(result));
  return result;
}

/** The check granted the binding. */
function granted(result: Outcome): FfiApprovalGrant {
  assert.ok(result.kind === "approved", JSON.stringify(result));
  return result;
}

/** The build could describe the binding. */
function seen(result: Outcome): FfiBindingObservation {
  assert.ok(result.kind === "observed", JSON.stringify(result));
  return result;
}

function parsed(packages: readonly FfiApprovedPackage[] = records()) {
  return valid(parseFfiApproval(encode(formatFfiApproval(packages))));
}

/** Every digest that an observation holds, without its label. */
function digests(observed: FfiBindingObservation): readonly string[] {
  const inputs = observed.nativeInputs;
  return [
    observed.instance.contentDigest.split(":")[1]!,
    ...(inputs?.owner === "package"
      ? [...inputs.headers, ...inputs.archives].map((file) => file.sha256)
      : []),
  ];
}

/** A check refusal names its fields and repeats no observed digest. */
function differs(
  approval: FfiApproval,
  observed: FfiBindingObservation,
  reason: FfiApprovalRefusalReason,
  fields: readonly FfiApprovalField[],
  message?: RegExp,
): FfiApprovalRefusal {
  const refusal = refused(
    checkFfiApproval(approval, observed),
    reason,
    message,
  );
  assert.deepEqual(refusal.fields, fields, refusal.message);
  for (const digest of digests(observed)) {
    assert.ok(!refusal.message.includes(digest), "an observed digest");
  }
  return refusal;
}

/** The canonical text as plain JSON data, to be changed and written. */
// oxlint-disable-next-line typescript/no-explicit-any -- Arbitrary edits.
type Plain = any;

function plain(): Plain {
  return JSON.parse(formatFfiApproval(records()));
}

/** Spell every character outside printable ASCII as the format does. */
function escaped(text: string): string {
  return text.replaceAll(/[^\n -~]/gu, (character) =>
    Array.from(
      { length: character.length },
      (_, index) =>
        "\\u" + character.charCodeAt(index).toString(16).padStart(4, "0"),
    ).join(""),
  );
}

/** Write changed data in the canonical layout and key order. */
function written(change: (data: Plain) => void): Uint8Array {
  const data = plain();
  change(data);
  return encode(escaped(JSON.stringify(data, null, 2)) + "\n");
}

/** Replace text that occurs exactly once in the canonical file. */
function edited(find: string, replace: string): Uint8Array {
  const text = formatFfiApproval(records());
  assert.equal(text.split(find).length, 2, "the text to edit: " + find);
  return encode(text.replace(find, () => replace));
}

test("the module can read and compare an approval but not make one", () => {
  // A new export here is a new way to produce or change an approval, and
  // has to be argued for in the record of the unit that adds it.
  assert.deepEqual(Object.keys(approvalModule).toSorted(), [
    "checkFfiApproval",
    "checkFfiWrapperApproval",
    "ffiApprovalDigest",
    "ffiApprovalFileName",
    "ffiApprovalFormatVersion",
    "ffiApprovalLocationProblem",
    "ffiApprovalSizeLimit",
    "ffiSdkVersion",
    "formatFfiApproval",
    "formatFfiReview",
    "linkedFfiApprovalDifference",
    "observeFfiBinding",
    "parseFfiApproval",
    "unusedFfiApprovals",
  ]);
  assert.equal(ffiApprovalFileName, "oseo-ffi-approval.json");
});

test("a review spells records as the file does and is no approval", () => {
  const strange = { ...identity, instancePath: "node_modules/caf\u00e9" };
  const moved = { ...owned, instance: strange };
  const review = formatFfiReview(
    [
      { observed: system, wrappers: [wrapperIdentity.instancePath] },
      { observed: external, wrappers: [] },
      { observed: owned, wrappers: [] },
      { observed: moved, wrappers: [] },
    ],
    [wrapperIdentity],
  );
  assert.ok(review.kind === "review");
  const { text } = review;
  refused(parseFfiApproval(encode(text)), "missing-field");
  // Every line but the head and the SDK's version is the file's own.
  const expected = formatFfiApproval([
    { ...wrapperIdentity, bindings: [] },
    { ...strange, bindings: [approved(moved)] },
    {
      ...identity,
      bindings: [
        approved(system, [wrapperIdentity.instancePath]),
        approved(external),
        approved(owned),
      ],
    },
  ]);
  const range = /^( +)"versions": \{\n.*\n.*\n +\},$/mu;
  assert.match(expected, range);
  assert.equal(
    text,
    expected
      .replace('"oseoFfiApproval": 1,\n  "packages"', '"observed"')
      .replace(range, '$1"version": "1.3",'),
  );
});

test("a review refuses records that no approval file can hold", () => {
  const upper = { ...wrapperIdentity, instancePath: "node_modules/Wrapper" };
  const wrappers = [wrapperIdentity.instancePath, upper.instancePath];
  const listing = (through: readonly PackageFfiIdentity[]) =>
    formatFfiReview(
      [{ observed: owned, wrappers: wrappers.slice(0, through.length) }],
      through,
    );
  assert.equal(listing([wrapperIdentity]).kind, "review");
  const held = listing([wrapperIdentity, upper]);
  assert.ok(held.kind === "refused");
  refused(held, "confusable-path", /differ only in case/u);
  assert.deepEqual(formatFfiReview([], []), {
    kind: "review",
    text: '{\n  "observed": []\n}\n',
  });
});

test("the canonical form is fixed text", () => {
  const packages: FfiApprovedPackage[] = [
    { ...wrapperIdentity, bindings: [] },
    {
      ...identity,
      instancePath: "node_modules/caf\u00e9/\u{1f600}",
      bindings: [approved(system, [wrapperIdentity.instancePath])],
    },
  ];
  const text = formatFfiApproval(packages);
  assert.equal(
    text,
    `{
  "oseoFfiApproval": 1,
  "packages": [
    {
      "instancePath": "node_modules/caf\\u00e9/\\ud83d\\ude00",
      "name": "counter",
      "version": "1.0.0",
      "contentDigest": "${tree("a")}",
      "bindings": [
        {
          "declaration": "./native/math.ffi.d.ts",
          "binding": "scale",
          "target": "linux-x86_64-gnu",
          "provider": {
            "kind": "system",
            "library": "libm.so.6"
          },
          "linkKind": "dynamic",
          "symbol": "ldexp",
          "symbolVersion": "GLIBC_2.2.5",
          "nativeInputs": null,
          "wrappers": [
            "node_modules/wrapper"
          ]
        }
      ]
    },
    {
      "instancePath": "node_modules/wrapper",
      "name": "wrapper",
      "version": "2.0.0",
      "contentDigest": "${tree("b")}",
      "bindings": []
    }
  ]
}
`,
  );
  const approval = valid(parseFfiApproval(encode(text)));
  assert.equal(approval.digest, ffiApprovalDigest(encode(text)));
  // Records come back in the order of the file, with the text unescaped.
  assert.deepEqual(approval.packages, [packages[1], packages[0]]);
});

test("every kind of entry survives a round trip", () => {
  const text = formatFfiApproval(records());
  assert.match(text, /^[\n -~]*$/u);
  const approval = parsed();
  assert.deepEqual(formatFfiApproval(approval.packages), text);
  // Bindings are ordered by declaration, name and target. Archives keep
  // their link order, which is not the order of their names.
  assert.deepEqual(
    approval.packages[0]!.bindings.map((entry) => [
      entry.declaration,
      entry.target,
    ]),
    [
      ["./native/counter.ffi.d.ts", "linux-x86_64-gnu"],
      ["./native/ext.ffi.d.ts", "linux-x86_64-gnu"],
      ["./native/math.ffi.d.ts", "linux-aarch64-musl"],
      ["./native/math.ffi.d.ts", "linux-x86_64-gnu"],
    ],
  );
  const inputs = approval.packages[0]!.bindings[0]!.nativeInputs;
  assert.deepEqual(
    inputs?.owner === "package" && inputs.archives.map((file) => file.name),
    ["counter.a", "base.a"],
  );
  // The formatter puts records, bindings and lists into their order.
  const shuffled = records().toReversed();
  shuffled[1] = {
    ...shuffled[1]!,
    bindings: shuffled[1]!.bindings.toReversed(),
  };
  assert.equal(formatFfiApproval(shuffled), text);
});

test("a file larger than the limit is refused unread", () => {
  const large = new Uint8Array(ffiApprovalSizeLimit + 1).fill(0x20);
  refused(parseFfiApproval(large), "too-large", /4194305 bytes/u);
  // A file of exactly the limit is read, and refused for what it holds.
  refused(parseFfiApproval(large.subarray(1)), "invalid-json");
});

for (const [title, find, replace, line] of [
  ["a tab", '  "oseoFfiApproval"', '\t"oseoFfiApproval"', 2],
  [
    "a carriage return",
    '{\n  "oseoFfiApproval"',
    '{\r\n  "oseoFfiApproval"',
    1,
  ],
  [
    "a byte order mark",
    '{\n  "oseoFfiApproval"',
    '\uFEFF{\n  "oseoFfiApproval"',
    1,
  ],
  ["an unescaped letter outside ASCII", "counter.o", "count\u00e9r.o", 17],
  ["an unescaped bidirectional control", "counter.o", "\u202eo.retnuoc", 17],
  ["a NUL byte", "counter.o", "counter\u0000.o", 17],
  ["a DEL byte", "counter.o", "counter\u007f.o", 17],
] as const) {
  test(`a file with ${title} is refused`, () => {
    const refusal = refused(
      parseFfiApproval(edited(find, replace)),
      "not-ascii",
    );
    assert.equal(refusal.line, line);
  });
}

for (const [title, text] of [
  ["that ends early", '{"oseoFfiApproval": 1, "packages": ['],
  ["with text after the value", '{"oseoFfiApproval": 1, "packages": []} x'],
  ["with a second value", "{}{}"],
  ["with an unknown escape", '{"a\\x": 1}'],
  ["with a short \\u escape", '{"a\\u12zz": 1}'],
  ["with a string across two lines", '{"a\nb": 1}'],
  ["with single quotes", "{'oseoFfiApproval': 1}"],
  ["with a comment", '{"oseoFfiApproval": 1 /* one */}'],
  ["with a trailing comma", '{"oseoFfiApproval": 1,}'],
  ["with a bare word", '{"oseoFfiApproval": nul}'],
  ["with no colon", '{"oseoFfiApproval" 1}'],
  ["with no comma in an array", '{"packages": [1 2]}'],
  ["with a key that is not a string", "{1: 1}"],
  ["that is empty", ""],
] as const) {
  test(`a file ${title} is not JSON`, () => {
    refused(parseFfiApproval(encode(text)), "invalid-json", /^Line \d+: /u);
  });
}

test("deep nesting is refused without recursion", () => {
  refused(
    parseFfiApproval(encode("[".repeat(17))),
    "invalid-json",
    /nested too deeply/u,
  );
  // A depth that would overflow the stack of a recursive reader.
  refused(parseFfiApproval(encode("[".repeat(1_000_000))), "invalid-json");
  refused(parseFfiApproval(encode('{"a":'.repeat(200_000))), "invalid-json");
});

test("a file with a duplicate key is refused", () => {
  for (const [find, replace, line] of [
    // In the first object, the last object, and a nested one.
    [
      '  "oseoFfiApproval": 1,',
      '  "oseoFfiApproval": 1,\n  "oseoFfiApproval": 1,',
      3,
    ],
    [
      '      "name": "wrapper",',
      '      "name": "wrapper",\n      "name": "counter",',
      105,
    ],
    [
      '            "member": "counter.o"',
      '            "member": "counter.o",\n            "member": "counter.o"',
      18,
    ],
    // The same key in another spelling. JSON.parse() would keep the last.
    [
      '      "name": "wrapper",',
      '      "name": "wrapper",\n      "\\u006eame": "counter",',
      105,
    ],
  ] as const) {
    const refusal = refused(
      parseFfiApproval(edited(find, replace)),
      "duplicate-key",
    );
    assert.equal(refusal.line, line);
  }
  // A key named after an object's prototype is a field like any other.
  for (const key of ["__proto__", "constructor", "toString"]) {
    refused(
      parseFfiApproval(
        encode(`{"oseoFfiApproval": 1, "${key}": 1, "${key}": 2}`),
      ),
      "duplicate-key",
    );
    refused(
      parseFfiApproval(
        encode(`{"oseoFfiApproval": 1, "packages": [], "${key}": {}}`),
      ),
      "unknown-field",
    );
  }
});

test("a file of another format version is refused", () => {
  for (const version of [
    "0",
    "2",
    '"1"',
    "1.5",
    "-1",
    "null",
    "true",
    // The token is judged, not the number that it rounds to.
    "1e0",
    "1.0",
    "1.0000000000000001",
  ]) {
    const refusal = refused(
      parseFfiApproval(
        edited('"oseoFfiApproval": 1', `"oseoFfiApproval": ${version}`),
      ),
      "unknown-format-version",
    );
    assert.equal(refusal.line, 2);
  }
  refused(
    parseFfiApproval(
      encode('{"oseoFfiApproval":1.0000000000000001,"future":true}'),
    ),
    "unknown-format-version",
  );
  // The version is judged first: a later format may have other fields.
  refused(
    parseFfiApproval(encode('{"oseoFfiApproval": 2, "instances": {}}')),
    "unknown-format-version",
  );
  refused(
    parseFfiApproval(encode('{"instances": {}, "oseoFfiApproval": 2}')),
    "unknown-format-version",
  );
  refused(
    parseFfiApproval(encode('{"packages": []}')),
    "missing-field",
    /oseoFfiApproval/u,
  );
  for (const text of ["[]", '"1"', "1", "null"]) {
    refused(parseFfiApproval(encode(text)), "invalid-value");
  }
});

type Edit = readonly [title: string, change: (data: Plain) => void];

const first = (data: Plain) => data.packages[0];
const ownedEntry = (data: Plain) => first(data).bindings[0];
const externalEntry = (data: Plain) => first(data).bindings[1];
const systemEntry = (data: Plain) => first(data).bindings[3];

const unknownFields: readonly Edit[] = [
  ["the file", (data) => (data.comment = "reviewed")],
  ["a package record", (data) => (first(data).integrity = "sha512-x")],
  ["a binding", (data) => (systemEntry(data).header = "math.h")],
  ["a system provider", (data) => (systemEntry(data).provider.path = "/usr")],
  ["an SDK provider", (data) => (ownedEntry(data).provider.library = "x")],
  [
    "a system provider with the fields of an SDK",
    (data) => (systemEntry(data).provider.archive = "libm.a"),
  ],
  ["package inputs", (data) => (ownedEntry(data).nativeInputs.sdk = "x")],
  ["project inputs", (data) => (externalEntry(data).nativeInputs.id = "x")],
  [
    "project inputs with a directory",
    (data) => (externalEntry(data).nativeInputs.directory = "./sdk"),
  ],
  ["a header", (data) => (ownedEntry(data).nativeInputs.headers[0].size = 1)],
  [
    "a version range",
    (data) => (externalEntry(data).nativeInputs.versions.atMost = "3"),
  ],
];

for (const [title, change] of unknownFields) {
  test(`an unknown field in ${title} is refused`, () => {
    refused(parseFfiApproval(written(change)), "unknown-field");
  });
}

const missingFields: readonly Edit[] = [
  ["packages", (data) => delete data.packages],
  ["instancePath", (data) => delete first(data).instancePath],
  ["name", (data) => delete first(data).name],
  ["version", (data) => delete first(data).version],
  ["contentDigest", (data) => delete first(data).contentDigest],
  ["bindings", (data) => delete first(data).bindings],
  ["declaration", (data) => delete systemEntry(data).declaration],
  ["binding", (data) => delete systemEntry(data).binding],
  ["target", (data) => delete systemEntry(data).target],
  ["provider", (data) => delete systemEntry(data).provider],
  ["provider kind", (data) => delete systemEntry(data).provider.kind],
  ["library", (data) => delete systemEntry(data).provider.library],
  ["archive", (data) => delete ownedEntry(data).provider.archive],
  ["member", (data) => delete ownedEntry(data).provider.member],
  ["linkKind", (data) => delete systemEntry(data).linkKind],
  ["symbol", (data) => delete systemEntry(data).symbol],
  ["symbolVersion", (data) => delete systemEntry(data).symbolVersion],
  ["nativeInputs", (data) => delete systemEntry(data).nativeInputs],
  ["owner", (data) => delete ownedEntry(data).nativeInputs.owner],
  ["directory", (data) => delete ownedEntry(data).nativeInputs.directory],
  ["headers", (data) => delete ownedEntry(data).nativeInputs.headers],
  ["archives", (data) => delete ownedEntry(data).nativeInputs.archives],
  [
    "deploymentDependencies",
    (data) => delete ownedEntry(data).nativeInputs.deploymentDependencies,
  ],
  ["sdk", (data) => delete externalEntry(data).nativeInputs.sdk],
  ["versions", (data) => delete externalEntry(data).nativeInputs.versions],
  [
    "atLeast",
    (data) => delete externalEntry(data).nativeInputs.versions.atLeast,
  ],
  ["below", (data) => delete externalEntry(data).nativeInputs.versions.below],
  [
    "a header name",
    (data) => delete ownedEntry(data).nativeInputs.headers[0].name,
  ],
  [
    "a header digest",
    (data) => delete ownedEntry(data).nativeInputs.headers[0].sha256,
  ],
  ["wrappers", (data) => delete systemEntry(data).wrappers],
];

for (const [title, change] of missingFields) {
  test(`a file without ${title} is refused`, () => {
    refused(parseFfiApproval(written(change)), "missing-field");
  });
}

const invalidValues: readonly Edit[] = [
  ["packages that are an object", (data) => (data.packages = {})],
  ["a package record that is a string", (data) => (data.packages[0] = "x")],
  ["a name that is a number", (data) => (first(data).name = 1)],
  ["bindings that are null", (data) => (first(data).bindings = null)],
  ["a binding that is an array", (data) => (first(data).bindings[0] = [])],
  // There is no approval for all targets, and no pattern for one.
  ["a target for all targets", (data) => (systemEntry(data).target = "*")],
  ["a target named all", (data) => (systemEntry(data).target = "all")],
  ["a null target", (data) => (systemEntry(data).target = null)],
  [
    "a list of targets",
    (data) => (systemEntry(data).target = ["linux-x86_64-gnu"]),
  ],
  [
    "an unknown target",
    (data) => (systemEntry(data).target = "linux-x86_64-musl"),
  ],
  [
    "a target in other letter case",
    (data) => (systemEntry(data).target = "Linux-x86_64-gnu"),
  ],
  [
    "a binding name outside ASCII",
    (data) => (systemEntry(data).binding = "sc\u0430le"),
  ],
  ["a binding name with a dot", (data) => (systemEntry(data).binding = "a.b")],
  ["an empty binding name", (data) => (systemEntry(data).binding = "")],
  [
    "an overlong binding name",
    (data) => (systemEntry(data).binding = "a".repeat(257)),
  ],
  [
    "a symbol with a version suffix",
    (data) => (systemEntry(data).symbol = "ldexp@GLIBC_2.2.5"),
  ],
  [
    "a symbol that starts with a digit",
    (data) => (systemEntry(data).symbol = "1dexp"),
  ],
  [
    "an overlong symbol",
    (data) => (systemEntry(data).symbol = "a".repeat(257)),
  ],
  ["an empty symbol version", (data) => (systemEntry(data).symbolVersion = "")],
  [
    "a symbol version with a space",
    (data) => (systemEntry(data).symbolVersion = "GLIBC 2"),
  ],
  [
    "a symbol version that is a number",
    (data) => (systemEntry(data).symbolVersion = 2),
  ],
  [
    "a link kind other than the two",
    (data) => (systemEntry(data).linkKind = "shared"),
  ],
  [
    "a provider that is a string",
    (data) => (systemEntry(data).provider = "system"),
  ],
  // A package cannot supply a runtime source.
  [
    "a bundled provider",
    (data) => (systemEntry(data).provider.kind = "bundled"),
  ],
  [
    "a toolchain provider",
    (data) => (systemEntry(data).provider.kind = "toolchain"),
  ],
  // No value is an absolute path or names a directory.
  [
    "a library path",
    (data) => (systemEntry(data).provider.library = "/usr/lib/libm.so.6"),
  ],
  [
    "a library in a parent directory",
    (data) => (systemEntry(data).provider.library = "../libm.so.6"),
  ],
  [
    "a hidden library file",
    (data) => (systemEntry(data).provider.library = ".libm.so.6"),
  ],
  [
    "an archive without its suffix",
    (data) => (ownedEntry(data).provider.archive = "counter.so"),
  ],
  [
    "an archive path",
    (data) => (ownedEntry(data).provider.archive = "lib/counter.a"),
  ],
  [
    "a member path",
    (data) => (ownedEntry(data).provider.member = "dir/counter.o"),
  ],
  ["an empty member", (data) => (ownedEntry(data).provider.member = "")],
  [
    "native inputs for a system binding",
    (data) => (systemEntry(data).nativeInputs = {}),
  ],
  [
    "no native inputs for an SDK binding",
    (data) => (ownedEntry(data).nativeInputs = null),
  ],
  [
    "native inputs that are a list",
    (data) => (ownedEntry(data).nativeInputs = []),
  ],
  [
    "an unknown owner",
    (data) => (ownedEntry(data).nativeInputs.owner = "system"),
  ],
  [
    "an absolute SDK directory",
    (data) => (ownedEntry(data).nativeInputs.directory = "/opt/sdk"),
  ],
  [
    "an SDK directory without ./",
    (data) => (ownedEntry(data).nativeInputs.directory = "native/sdk"),
  ],
  [
    "an SDK directory in a parent",
    (data) => (ownedEntry(data).nativeInputs.directory = "./../sdk"),
  ],
  [
    "an SDK directory under node_modules",
    (data) => (ownedEntry(data).nativeInputs.directory = "./node_modules/sdk"),
  ],
  [
    "an SDK directory with a hidden character",
    (data) => (ownedEntry(data).nativeInputs.directory = "./native/s\u200bdk"),
  ],
  [
    "an SDK directory that is the package",
    (data) => (ownedEntry(data).nativeInputs.directory = "."),
  ],
  [
    "a header with another suffix",
    (data) => (ownedEntry(data).nativeInputs.headers[0].name = "counter.hpp"),
  ],
  [
    "a header path",
    (data) => (ownedEntry(data).nativeInputs.headers[0].name = "inc/counter.h"),
  ],
  [
    "an archive entry that is thin",
    (data) => (ownedEntry(data).nativeInputs.archives[0].name = "counter.so"),
  ],
  [
    "a digest in capitals",
    (data) => (ownedEntry(data).nativeInputs.headers[0].sha256 = hex("A")),
  ],
  [
    "a short digest",
    (data) =>
      (ownedEntry(data).nativeInputs.headers[0].sha256 = "1".repeat(63)),
  ],
  [
    "a labeled digest",
    (data) =>
      (ownedEntry(data).nativeInputs.headers[0].sha256 = "sha256:" + hex("1")),
  ],
  [
    "a dependency path",
    (data) =>
      (externalEntry(data).nativeInputs.deploymentDependencies = [
        "/lib/libz.so.1",
      ]),
  ],
  [
    "a dependency that is a number",
    (data) => (externalEntry(data).nativeInputs.deploymentDependencies = [1]),
  ],
  [
    "an SDK name with a space",
    (data) => (externalEntry(data).nativeInputs.sdk = "z lib"),
  ],
  [
    "an SDK name that ends in a hyphen",
    (data) => (externalEntry(data).nativeInputs.sdk = "zlib-"),
  ],
  [
    "an overlong SDK name",
    (data) => (externalEntry(data).nativeInputs.sdk = "z".repeat(215)),
  ],
  [
    "a version with a leading zero",
    (data) => (externalEntry(data).nativeInputs.versions.atLeast = "01.2"),
  ],
  [
    "a version with five components",
    (data) => (externalEntry(data).nativeInputs.versions.below = "2.0.0.0.0"),
  ],
  [
    "a prerelease version",
    (data) => (externalEntry(data).nativeInputs.versions.below = "2.0-beta"),
  ],
  [
    "a version pattern",
    (data) => (externalEntry(data).nativeInputs.versions.below = "1.x"),
  ],
  [
    "an operator in a version",
    (data) => (externalEntry(data).nativeInputs.versions.atLeast = ">=1.2"),
  ],
  [
    "an unbounded version",
    (data) => (externalEntry(data).nativeInputs.versions.below = "*"),
  ],
  [
    "a version that is a number",
    (data) => (externalEntry(data).nativeInputs.versions.below = 2),
  ],
  [
    "a version with ten digits",
    (data) => (externalEntry(data).nativeInputs.versions.below = "1234567890"),
  ],
  [
    "versions that are a string",
    (data) => (externalEntry(data).nativeInputs.versions = "^1.2"),
  ],
  [
    "wrappers that are a string",
    (data) => (systemEntry(data).wrappers = "node_modules/wrapper"),
  ],
  [
    "an absolute wrapper path",
    (data) => (systemEntry(data).wrappers = ["/w/app/node_modules/wrapper"]),
  ],
  [
    "a wrapper path with a dot segment",
    (data) => (systemEntry(data).wrappers = ["node_modules/./wrapper"]),
  ],
  [
    "a wrapper that is an object",
    (data) => (systemEntry(data).wrappers = [{}]),
  ],
];

for (const [title, change] of invalidValues) {
  test(`a file with ${title} is refused`, () => {
    refused(parseFfiApproval(written(change)), "invalid-value");
  });
}

const invalidIdentities: readonly (readonly [string, string, string])[] = [
  ["an absolute path", "instancePath", "/w/app/node_modules/counter"],
  ["a drive prefix", "instancePath", "C:/app/node_modules/counter"],
  ["a backslash", "instancePath", "node_modules\\counter"],
  ["an inner parent segment", "instancePath", "node_modules/../counter"],
  ["a leading ./", "instancePath", "./node_modules/counter"],
  ["a trailing slash", "instancePath", "node_modules/counter/"],
  ["an empty path", "instancePath", ""],
  ["only parent segments", "instancePath", "../.."],
  ["a bidirectional control", "instancePath", "node_modules/\u202ecounter"],
  ["a zero-width space", "instancePath", "node_modules/coun\u200bter"],
  ["a line break", "instancePath", "node_modules/counter\nx"],
  ["a replacement character", "instancePath", "node_modules/\ufffd"],
  ["a lone surrogate", "instancePath", "node_modules/\ud800"],
  ["an overlong path", "instancePath", "a/".repeat(2048) + "b"],
  ["a name in capitals", "name", "Counter"],
  ["a name outside ASCII", "name", "c\u043eunter"],
  ["an overlong name", "name", "c".repeat(215)],
  ["a version range as a version", "version", "^1.0.0"],
  ["a version with two components", "version", "1.0"],
  ["an overlong version", "version", "1.0.0-" + "a".repeat(256)],
  [
    "a digest of another version",
    "contentDigest",
    "oseo-package-tree-v2:" + hex("a"),
  ],
  ["a bare digest", "contentDigest", hex("a")],
  ["a digest in capitals", "contentDigest", "oseo-package-tree-v1:" + hex("A")],
  ["a short digest", "contentDigest", "oseo-package-tree-v1:" + "a".repeat(63)],
];

for (const [title, field, value] of invalidIdentities) {
  test(`a package record with ${title} is refused`, () => {
    const refusal = refused(
      parseFfiApproval(written((data) => (first(data)[field] = value))),
      "invalid-identity",
      new RegExp(`^Line \\d+: The ${field} "`, "u"),
    );
    // The stored value is never repaired into one that would match.
    assert.equal(refusal.fields.length, 0);
  });
}

for (const [title, value] of [
  ["no leading ./", "native/math.ffi.d.ts"],
  ["another suffix", "./native/math.d.ts"],
  ["a parent segment", "./../math.ffi.d.ts"],
  ["a node_modules segment", "./node_modules/x/math.ffi.d.ts"],
  ["a backslash", "./native\\math.ffi.d.ts"],
  ["a bidirectional control", "./native/\u202emath.ffi.d.ts"],
  ["a percent sign", "./native/%6dath.ffi.d.ts"],
  ["a pattern", "./native/*.ffi.d.ts"],
  ["an overlong path", "./" + "a".repeat(1024) + ".ffi.d.ts"],
] as const) {
  test(`a declaration with ${title} is refused`, () => {
    refused(
      parseFfiApproval(
        written((data) => (systemEntry(data).declaration = value)),
      ),
      "invalid-declaration",
    );
  });
}

test("a declaration is a string before it is a path", () => {
  refused(
    parseFfiApproval(written((data) => (systemEntry(data).declaration = 1))),
    "invalid-value",
  );
});

test("a version range that holds no version is refused", () => {
  for (const [atLeast, below] of [
    ["2", "2"],
    ["2", "1.9"],
    // Components are numbers: 1.10 is above 1.9.
    ["1.10", "1.9"],
  ] as const) {
    refused(
      parseFfiApproval(
        written((data) => {
          externalEntry(data).nativeInputs.versions = { atLeast, below };
        }),
      ),
      "invalid-version-range",
    );
  }
  // The narrowest range holds one version: the fourth component steps.
  const exact = parseFfiApproval(
    written((data) => {
      externalEntry(data).nativeInputs.versions = {
        atLeast: "1.3",
        below: "1.3.0.1",
      };
    }),
  );
  assert.equal(exact.kind, "approval", JSON.stringify(exact));
});

function ranged(atLeast: string, below: string) {
  return parseFfiApproval(
    written((data) => {
      externalEntry(data).nativeInputs.versions = { atLeast, below };
    }),
  );
}

test("an SDK version in a range has one spelling", () => {
  // 1 and 1.0 are one version, so only the shorter one is a spelling.
  for (const version of ["1.0", "1.0.0.0", "1.2.0", "0.0"]) {
    refused(ranged(version, "9"), "invalid-value", /zero component/u);
    refused(ranged("0", version), "invalid-value", /zero component/u);
  }
  for (const version of ["0", "1", "10", "1.0.1", "1.10"]) {
    assert.equal(ranged(version, "99").kind, "approval", version);
  }
});

const unsorted: readonly Edit[] = [
  ["package records", (data) => (data.packages = data.packages.toReversed())],
  [
    "bindings",
    (data) => (first(data).bindings = first(data).bindings.toReversed()),
  ],
  [
    "bindings of one declaration by target",
    (data) => {
      const entries = first(data).bindings;
      [entries[2], entries[3]] = [entries[3], entries[2]];
    },
  ],
  [
    "wrappers",
    (data) => {
      data.packages.push({
        ...data.packages[1],
        instancePath: "node_modules/z",
      });
      systemEntry(data).wrappers = ["node_modules/z", "node_modules/wrapper"];
    },
  ],
  [
    "headers",
    (data) => {
      ownedEntry(data).nativeInputs.headers = [
        { name: "z.h", sha256: hex("1") },
        { name: "a.h", sha256: hex("1") },
      ];
    },
  ],
  [
    "deployment dependencies",
    (data) => {
      externalEntry(data).nativeInputs.deploymentDependencies = [
        "z.so",
        "a.so",
      ];
    },
  ],
];

for (const [title, change] of unsorted) {
  test(`${title} out of order are refused`, () => {
    refused(parseFfiApproval(written(change)), "unsorted", /out of order/u);
  });
}

test("package records are ordered by code point", () => {
  // U+FF21 sorts before U+1F600 by code point and by UTF-8 bytes, and
  // after it by UTF-16 code units.
  const paths = ["node_modules/\uff21", "node_modules/\u{1f600}"];
  const packages = paths.map(recordAt);
  assert.deepEqual(
    parsed(packages).packages.map((entry) => entry.instancePath),
    paths,
  );
  const reversed = JSON.parse(formatFfiApproval(packages));
  reversed.packages.reverse();
  const text = escaped(JSON.stringify(reversed, null, 2));
  refused(parseFfiApproval(encode(text + "\n")), "unsorted");
});

test("two records for one instance are refused", () => {
  // The same record twice, and two records that disagree. Neither has an
  // order of precedence, so the file is refused whole.
  for (const change of [
    (data: Plain) => data.packages.splice(1, 0, structuredClone(first(data))),
    (data: Plain) =>
      data.packages.splice(1, 0, {
        ...structuredClone(first(data)),
        version: "1.0.1",
        contentDigest: tree("c"),
      }),
    (data: Plain) =>
      data.packages.splice(1, 0, {
        ...structuredClone(first(data)),
        bindings: [],
      }),
  ]) {
    const refusal = refused(
      parseFfiApproval(written(change)),
      "duplicate-package",
      /"node_modules\/counter" occurs twice/u,
    );
    // The line is where the second record begins.
    assert.equal(refusal.line, 102);
  }
});

test("two records that a reader could confuse are refused", () => {
  for (const [one, other] of [
    ["node_modules/Counter", "node_modules/counter"],
    // The composed and the decomposed spelling of one letter.
    ["node_modules/caf\u00e9", "node_modules/cafe\u0301"],
    // A fullwidth letter and its ASCII form.
    ["node_modules/\uff43ounter", "node_modules/counter"],
    // The long s lowers to itself and uppercases to S.
    ["node_modules/\u017fdk", "node_modules/sdk"],
    // The small sharp s uppercases to SS, and the capital one to itself.
    ["node_modules/stra\u00dfe", "node_modules/stra\u1e9ee"],
    ["node_modules/stra\u00dfe", "node_modules/strasse"],
    // A Greek capital with an iota below it, and the small letter. A mark
    // after either changes the order in which the parts are composed.
    ["node_modules/\u1fbc\u0342", "node_modules/\u1fb3\u0342"],
  ] as const) {
    const packages = [one, other].map(recordAt);
    refused(
      parseFfiApproval(encode(formatFfiApproval(packages))),
      "confusable-path",
      /differ only in case or Unicode form/u,
    );
  }
});

test("two entries for one binding are refused", () => {
  for (const change of [
    (entry: Plain) => entry,
    // A second entry with another tuple would be a second approval.
    (entry: Plain) => ({ ...entry, symbolVersion: "GLIBC_2.38" }),
    (entry: Plain) => ({ ...entry, wrappers: [] }),
  ]) {
    refused(
      parseFfiApproval(
        written((data) => {
          const copy = change(structuredClone(systemEntry(data)));
          first(data).bindings.push(copy);
        }),
      ),
      "duplicate-binding",
    );
  }
});

const duplicates: readonly Edit[] = [
  [
    "a wrapper",
    (data) => {
      systemEntry(data).wrappers = [
        "node_modules/wrapper",
        "node_modules/wrapper",
      ];
    },
  ],
  [
    "a header",
    (data) =>
      ownedEntry(data).nativeInputs.headers.push({
        name: "counter.h",
        sha256: hex("4"),
      }),
  ],
  [
    "an archive",
    (data) =>
      ownedEntry(data).nativeInputs.archives.push({
        name: "counter.a",
        sha256: hex("2"),
      }),
  ],
  [
    "a deployment dependency",
    (data) =>
      externalEntry(data).nativeInputs.deploymentDependencies.push("libz.so.1"),
  ],
];

for (const [title, change] of duplicates) {
  test(`${title} listed twice is refused`, () => {
    refused(parseFfiApproval(written(change)), "duplicate-entry", /twice/u);
  });
}

test("a wrapper must be another recorded package", () => {
  refused(
    parseFfiApproval(
      written(
        (data) => (systemEntry(data).wrappers = ["node_modules/counter"]),
      ),
    ),
    "self-wrapper",
  );
  refused(
    parseFfiApproval(
      written((data) => (systemEntry(data).wrappers = ["node_modules/other"])),
    ),
    "unknown-wrapper",
  );
  // A spelling that folds to a recorded path does not name the record.
  refused(
    parseFfiApproval(
      written(
        (data) => (systemEntry(data).wrappers = ["node_modules/Wrapper"]),
      ),
    ),
    "unknown-wrapper",
  );
});

test("a record that approves nothing is refused", () => {
  refused(
    parseFfiApproval(written((data) => (systemEntry(data).wrappers = []))),
    "unused-package",
    /"node_modules\/wrapper" owns no binding and wraps none/u,
  );
  refused(
    parseFfiApproval(written((data) => (first(data).bindings = []))),
    "unused-package",
  );
  // An empty file approves nothing and is valid.
  assert.equal(parsed([]).packages.length, 0);
});

const layouts: readonly (readonly [
  string,
  (text: string) => string,
  number,
])[] = [
  ["on one line", (text) => JSON.stringify(JSON.parse(text)) + "\n", 1],
  [
    "with four spaces",
    (text) => JSON.stringify(JSON.parse(text), null, 4) + "\n",
    2,
  ],
  ["without its last line feed", (text) => text.slice(0, -1), 110],
  ["with a blank line at the end", (text) => text + "\n", 111],
  ["with a blank line inside", (text) => text.replace("{\n", "{\n\n"), 2],
  ["with a space at a line end", (text) => text.replace("1,\n", "1, \n"), 2],
  ["with a space after the file", (text) => text + " ", 111],
  [
    "with the version last",
    (text) =>
      text
        .replace('  "oseoFfiApproval": 1,\n', "")
        .replace("  ]\n}", '  ],\n  "oseoFfiApproval": 1\n}'),
    2,
  ],
  [
    "with two fields exchanged",
    (text) =>
      text.replace(
        '      "name": "wrapper",\n      "version": "2.0.0",',
        '      "version": "2.0.0",\n      "name": "wrapper",',
      ),
    104,
  ],
  [
    "with an escaped ASCII letter",
    (text) => text.replace('"wrapper",', '"wr\\u0061pper",'),
    104,
  ],
  [
    "with an escaped slash",
    (text) =>
      text.replace('"node_modules/counter"', '"node_modules\\/counter"'),
    5,
  ],
  [
    "with an empty list on two lines",
    (text) => text.replace('"bindings": []', '"bindings": [\n      ]'),
    107,
  ],
];

for (const [title, change, line] of layouts) {
  test(`a file ${title} is not canonical`, () => {
    const refusal = refused(
      parseFfiApproval(encode(change(formatFfiApproval(records())))),
      "noncanonical",
    );
    assert.equal(refusal.line, line);
  });
}

test("an escape has one spelling", () => {
  const packages = [
    {
      ...identity,
      instancePath: "node_modules/caf\u00e9",
      bindings: [approved(system)],
    },
  ];
  const text = formatFfiApproval(packages);
  assert.match(text, /caf\\u00e9/u);
  assert.equal(parseFfiApproval(encode(text)).kind, "approval");
  refused(
    parseFfiApproval(encode(text.replace("\\u00e9", "\\u00E9"))),
    "noncanonical",
  );
});

test("a file with thousands of records is read without a stall", () => {
  const packages: FfiApprovedPackage[] = [];
  for (let index = 0; index < 6000; index++) {
    packages.push({
      ...identity,
      instancePath: "node_modules/p" + String(index).padStart(5, "0"),
      bindings: [approved(system)],
    });
  }
  const bytes = encode(formatFfiApproval(packages));
  assert.ok(bytes.length > ffiApprovalSizeLimit / 2);
  assert.ok(bytes.length <= ffiApprovalSizeLimit);
  const start = performance.now();
  const approval = parseFfiApproval(bytes);
  // A bound against a reader that stalls, as on a pattern that backtracks.
  // It is not a measurement, and at this size it cannot tell linear work
  // from quadratic work.
  assert.ok(performance.now() - start < 60_000);
  assert.equal(approval.kind, "approval");
  // A string of the whole size limit is one value, refused once.
  const long = encode(`{"oseoFfiApproval": 1, "${"a".repeat(4_000_000)}": 1}`);
  refused(parseFfiApproval(long), "unknown-field", /\(truncated\)/u);
});

test("the approval file is inside the project and outside its packages", () => {
  const approval = parsed([
    ...records(),
    {
      ...identity,
      instancePath: "../shared/bindings",
      bindings: [approved(system)],
    },
    {
      ...identity,
      instancePath: "packages/linked",
      bindings: [approved(system)],
    },
  ]);
  for (const path of [
    "oseo-ffi-approval.json",
    "config/oseo-ffi-approval.json",
    // A sibling whose name only begins like an approved instance.
    "node_modules/counter-extra/oseo-ffi-approval.json",
    "packages/linked.json",
  ]) {
    assert.equal(ffiApprovalLocationProblem(approval, path), undefined, path);
  }
  for (const path of [
    "../oseo-ffi-approval.json",
    "../shared/bindings/oseo-ffi-approval.json",
    "/w/app/oseo-ffi-approval.json",
    "./oseo-ffi-approval.json",
    "config/../oseo-ffi-approval.json",
    "config\\oseo-ffi-approval.json",
    "",
  ]) {
    refused(
      ffiApprovalLocationProblem(approval, path)!,
      "approval-outside-project",
    );
  }
  for (const path of [
    "node_modules/counter/oseo-ffi-approval.json",
    "node_modules/counter/native/oseo-ffi-approval.json",
    "node_modules/wrapper/oseo-ffi-approval.json",
    "packages/linked/oseo-ffi-approval.json",
    // The file cannot be the instance directory either.
    "packages/linked",
  ]) {
    refused(
      ffiApprovalLocationProblem(approval, path)!,
      "approval-inside-package",
      /is inside the package/u,
    );
  }
});

const root = resolve("/w/app/node_modules/counter");
const rootUrl = pathToFileURL(root).href + "/";

function instance(
  files: Readonly<Record<string, string>> = {
    "native/sdk/counter.h": hex("1"),
    "native/sdk/counter.a": hex("2"),
    "native/sdk/base.a": hex("3"),
  },
): PackageFfiInstance {
  const declarations = [owned, external, system].map((entry) => ({
    path: entry.declaration,
    virtualPath: entry.declaration.replace(/\.d\.ts$/u, ".js"),
    declarationUrl: rootUrl + entry.declaration.slice(2),
    virtualUrl: rootUrl + entry.declaration.slice(2, -5) + ".js",
    digest: "sha256:" + hex("8"),
    source: "",
  }));
  return {
    kind: "instance",
    identity,
    rootUrl,
    manifestUrl: rootUrl + "package.json",
    manifestDigest: "sha256:" + hex("9"),
    declarations,
    files: new Map(
      Object.entries({
        "package.json": hex("9"),
        "index.js": hex("7"),
        ...Object.fromEntries(
          declarations.map((entry) => [entry.path.slice(2), hex("8")]),
        ),
        ...files,
      }).map(([path, digest]) => [path, "sha256:" + digest]),
    ),
  };
}

function definition(
  name: string,
  archive: string,
  member: string,
  change: Partial<SdkSymbol> = {},
): SdkSymbol {
  return {
    name,
    binding: "strong",
    version: undefined,
    hidden: false,
    versionedOnly: false,
    archive,
    member,
    ...change,
  };
}

type SdkSource = Extract<FfiBindingSource["provider"], { kind: "sdk" }>["sdk"];

function ownedSdk(): SdkSource {
  return {
    sdk: {
      id: "counter",
      directory: join(root, "native", "sdk"),
      target: "linux-x86_64-gnu",
      headers: [{ name: "counter.h", sha256: hex("1") }],
      archives: [
        { name: "counter.a", sha256: hex("2") },
        { name: "base.a", sha256: hex("3") },
      ],
      deploymentDependencies: [],
    },
    symbols: new Map([
      ["counter_next", [definition("counter_next", "counter.a", "counter.o")]],
    ]),
  };
}

function externalSdk(id = "zlib-1.3"): SdkSource {
  return {
    sdk: {
      id,
      directory: resolve("/w/app/sdk"),
      target: "linux-x86_64-gnu",
      headers: [{ name: "zlib.h", sha256: hex("5") }],
      archives: [{ name: "zlib.a", sha256: hex("6") }],
      deploymentDependencies: ["libz.so.1"],
    },
    symbols: new Map([
      ["inflate_one", [definition("inflate_one", "zlib.a", "inflate.o")]],
    ]),
  };
}

const gnu = { name: "linux-x86_64-gnu", abi: "gnu" } as const;

function ownedSource(change: Partial<FfiBindingSource> = {}): FfiBindingSource {
  return {
    instance: instance(),
    declaration: owned.declaration,
    binding: { name: "next", symbol: "counter_next" },
    target: gnu,
    provider: { kind: "sdk", sdk: ownedSdk() },
    ...change,
  };
}

function externalSource(sdk = externalSdk()): FfiBindingSource {
  return {
    instance: instance(),
    declaration: external.declaration,
    binding: { name: "inflate", symbol: "inflate_one" },
    target: gnu,
    provider: { kind: "sdk", sdk },
  };
}

function systemSource(
  provider: Partial<
    Extract<FfiBindingSource["provider"], { kind: "system" }>
  > = {},
  target: FfiBindingSource["target"] = gnu,
  from: PackageFfiInstance = instance(),
): FfiBindingSource {
  return {
    instance: from,
    declaration: system.declaration,
    binding: { name: "scale", symbol: "ldexp" },
    target,
    provider: {
      kind: "system",
      library: "libm.so.6",
      symbolVersion: "GLIBC_2.2.5",
      ...provider,
    },
  };
}

test("a binding is observed from the two snapshots", () => {
  assert.deepEqual(observeFfiBinding(systemSource()), system);
  assert.deepEqual(observeFfiBinding(ownedSource()), owned);
  assert.deepEqual(observeFfiBinding(externalSource()), external);
  // The link kind follows the target, and a library keeps only its file
  // name, so no observation holds an absolute path.
  assert.deepEqual(
    observeFfiBinding(
      systemSource(
        { library: "libc.a", symbolVersion: null },
        { name: "linux-aarch64-musl", abi: "musl" },
      ),
    ),
    musl,
  );
  const mac = observeFfiBinding(
    systemSource(
      { library: "/usr/lib/libSystem.B.dylib", symbolVersion: null },
      { name: "macos-aarch64" },
    ),
  );
  assert.deepEqual(seen(mac).provider, {
    kind: "system",
    library: "libSystem.B.dylib",
  });
  // Every observation of this file passes the check of the base approval.
  for (const observed of [system, owned, external, musl]) {
    assert.equal(checkFfiApproval(parsed(), observed).kind, "approved");
  }
});

test("a binding that the manifest does not list is not observed", () => {
  refused(
    observeFfiBinding(
      ownedSource({ declaration: "./native/unlisted.ffi.d.ts" }),
    ),
    "unlisted-declaration",
  );
});

test("a binding that an approval cannot spell is not observed", () => {
  for (const binding of [
    { name: "n\u0435xt", symbol: "counter_next" },
    { name: "", symbol: "counter_next" },
    { name: "next", symbol: "counter-next" },
    { name: "a".repeat(257), symbol: "counter_next" },
  ]) {
    refused(
      observeFfiBinding(ownedSource({ binding })),
      "unrepresentable-binding",
    );
  }
});

test("an SDK for another target is not observed", () => {
  refused(
    observeFfiBinding(
      ownedSource({ target: { name: "linux-aarch64-musl", abi: "musl" } }),
    ),
    "sdk-target",
  );
});

test("a symbol without exactly one usable definition is not observed", () => {
  const one = definition("counter_next", "counter.a", "counter.o");
  for (const definitions of [
    [],
    [one, { ...one, member: "other.o" }],
    [{ ...one, binding: "weak" as const }],
    [{ ...one, binding: "common" as const }],
    [{ ...one, binding: "undefined" as const }],
    // A definition that a plain reference does not bind.
    [{ ...one, hidden: true }],
    [{ ...one, version: "V1", versionedOnly: true }],
  ]) {
    const sdk = {
      ...ownedSdk(),
      symbols: new Map([["counter_next", definitions]]),
    };
    refused(
      observeFfiBinding(ownedSource({ provider: { kind: "sdk", sdk } })),
      "ambiguous-symbol",
    );
  }
});

test("a provider that an approval cannot spell is not observed", () => {
  const sdk = ownedSdk();
  const one = definition("counter_next", "counter.a", "counter.o");
  const symbols = (change: Partial<SdkSymbol>) =>
    new Map([["counter_next", [{ ...one, ...change }]]]);
  for (const changed of [
    { ...sdk, symbols: symbols({ member: "dir/counter.o" }) },
    { ...sdk, symbols: symbols({ member: "counter\u202e.o" }) },
    { ...sdk, symbols: symbols({ archive: "counter.so" }) },
    { ...sdk, symbols: symbols({ version: "V 1" }) },
    { ...sdk, sdk: { ...sdk.sdk, deploymentDependencies: ["/lib/x.so"] } },
    {
      ...sdk,
      sdk: { ...sdk.sdk, headers: [{ name: "a/b.h", sha256: hex("1") }] },
    },
    {
      ...sdk,
      sdk: { ...sdk.sdk, archives: [{ name: "counter.a", sha256: "x" }] },
    },
  ]) {
    refused(
      observeFfiBinding(
        ownedSource({ provider: { kind: "sdk", sdk: changed } }),
      ),
      "unrepresentable-provider",
    );
  }
  refused(
    observeFfiBinding(systemSource({ library: "lib m.so" })),
    "unrepresentable-provider",
  );
  refused(
    observeFfiBinding(systemSource({ symbolVersion: "GLIBC 2" })),
    "unrepresentable-provider",
  );
});

test("an SDK inside the package must be covered by the content digest", () => {
  const source = (files: Readonly<Record<string, string>>) =>
    ownedSource({ instance: instance(files) });
  for (const files of [
    // The registration's digest is not the digest of the snapshot.
    {
      "native/sdk/counter.h": hex("f"),
      "native/sdk/counter.a": hex("2"),
      "native/sdk/base.a": hex("3"),
    },
    // The snapshot has no such file.
    { "native/sdk/counter.h": hex("1"), "native/sdk/counter.a": hex("2") },
    // The snapshot has a file that the registration does not list.
    {
      "native/sdk/counter.h": hex("1"),
      "native/sdk/counter.a": hex("2"),
      "native/sdk/base.a": hex("3"),
      "native/sdk/shadow.h": hex("4"),
    },
    // An SDK directory is flat. A file below it is not staged, so the
    // staged directory would not be the directory that was approved.
    {
      "native/sdk/counter.h": hex("1"),
      "native/sdk/counter.a": hex("2"),
      "native/sdk/base.a": hex("3"),
      "native/sdk/inc/extra.h": hex("4"),
    },
  ]) {
    refused(observeFfiBinding(source(files)), "uncovered-native-input");
  }
  // The package directory itself is inside the package. It is never taken
  // for an SDK of the project, whatever its ID says.
  const sdk = ownedSdk();
  refused(
    observeFfiBinding(
      ownedSource({
        provider: {
          kind: "sdk",
          sdk: {
            ...sdk,
            sdk: { ...sdk.sdk, id: "counter-1.0", directory: root },
          },
        },
      }),
    ),
    "uncovered-native-input",
  );
  // So is a directory under a nested node_modules, which the content
  // digest does not cover.
  refused(
    observeFfiBinding(
      ownedSource({
        provider: {
          kind: "sdk",
          sdk: {
            ...sdk,
            sdk: {
              ...sdk.sdk,
              id: "counter-1.0",
              directory: join(root, "node_modules", "dep"),
            },
          },
        },
      }),
    ),
    "uncovered-native-input",
  );
  // A directory that a record cannot name is no SDK directory, although
  // the snapshot lists the files below it.
  refused(
    observeFfiBinding(
      ownedSource({
        instance: instance({
          "native%sdk/counter.h": hex("1"),
          "native%sdk/counter.a": hex("2"),
          "native%sdk/base.a": hex("3"),
        }),
        provider: {
          kind: "sdk",
          sdk: {
            ...sdk,
            sdk: { ...sdk.sdk, directory: join(root, "native%sdk") },
          },
        },
      }),
    ),
    "uncovered-native-input",
  );
  // A root that is no file URL cannot place the directory at all.
  refused(
    observeFfiBinding(
      ownedSource({ instance: { ...instance(), rootUrl: "https://x.test/" } }),
    ),
    "uncovered-native-input",
  );
});

test("an SDK of the project needs a name and a version", () => {
  assert.deepEqual(ffiSdkVersion("zlib-1.3"), { name: "zlib", version: "1.3" });
  assert.deepEqual(ffiSdkVersion("add-1"), { name: "add", version: "1" });
  // The version follows the last hyphen.
  assert.deepEqual(ffiSdkVersion("lib-2-3.0.1"), {
    name: "lib-2",
    version: "3.0.1",
  });
  assert.deepEqual(ffiSdkVersion("win.sdk-10.0.26100.0"), {
    name: "win.sdk",
    version: "10.0.26100.0",
  });
  for (const id of [
    "nightly",
    "zlib",
    "zlib-",
    "-1.3",
    "zlib-1.3-beta",
    "zlib-01.3",
    "zlib-1.3.",
    "zlib-1.2.3.4.5",
    "zlib-v1.3",
    "zlib-1.x",
    "zl ib-1.3",
    "zlib-1.3\n",
    "zl\u0456b-1.3",
    "z".repeat(215) + "-1",
    "zlib-1234567890",
    // A name with an empty part.
    "my--1.4",
    // The greatest version: no range could end above it.
    "zlib-999999999.999999999.999999999.999999999",
  ]) {
    assert.equal(ffiSdkVersion(id), undefined, id);
    refused(
      observeFfiBinding(externalSource(externalSdk(id))),
      "unversioned-sdk",
      /is not the name of an SDK, a hyphen and a version that a range/u,
    );
  }
});

/** One change to what a build observes, and the field it must name. */
type Change = readonly [
  title: string,
  base: FfiBindingObservation,
  patch: Partial<FfiBindingObservation>,
  reason: FfiApprovalRefusalReason,
  field: FfiApprovalField,
];

const changes: readonly Change[] = [
  [
    "package content",
    system,
    { instance: { ...identity, contentDigest: tree("c") } },
    "instance-changed",
    "contentDigest",
  ],
  [
    "the package name",
    system,
    { instance: { ...identity, name: "counter2" } },
    "instance-changed",
    "name",
  ],
  [
    "the package version",
    system,
    { instance: { ...identity, version: "1.0.1" } },
    "instance-changed",
    "version",
  ],
  [
    "the declaration",
    system,
    { declaration: "./native/other.ffi.d.ts" },
    "unapproved-binding",
    "declaration",
  ],
  [
    "the binding name",
    system,
    { binding: "scale2" },
    "unapproved-binding",
    "binding",
  ],
  [
    "the target",
    system,
    { target: "macos-aarch64" },
    "unapproved-binding",
    "target",
  ],
  [
    "the provider kind",
    system,
    { provider: { kind: "sdk", archive: "m.a", member: "ldexp.o" } },
    "binding-changed",
    "provider.kind",
  ],
  [
    "the system library",
    system,
    { provider: { kind: "system", library: "libm.so.7" } },
    "binding-changed",
    "provider.library",
  ],
  [
    "the archive",
    owned,
    { provider: { kind: "sdk", archive: "base.a", member: "counter.o" } },
    "binding-changed",
    "provider.archive",
  ],
  [
    "the archive member",
    owned,
    { provider: { kind: "sdk", archive: "counter.a", member: "other.o" } },
    "binding-changed",
    "provider.member",
  ],
  [
    "the link kind",
    system,
    { linkKind: "static" },
    "binding-changed",
    "linkKind",
  ],
  [
    "the link kind of an SDK",
    owned,
    { linkKind: "dynamic" },
    "binding-changed",
    "linkKind",
  ],
  [
    "the link symbol",
    system,
    { symbol: "ldexpf" },
    "binding-changed",
    "symbol",
  ],
  [
    "the symbol version",
    system,
    { symbolVersion: "GLIBC_2.38" },
    "binding-changed",
    "symbolVersion",
  ],
  [
    "a lost symbol version",
    system,
    { symbolVersion: null },
    "binding-changed",
    "symbolVersion",
  ],
  [
    "a new symbol version",
    owned,
    { symbolVersion: "V2" },
    "binding-changed",
    "symbolVersion",
  ],
  [
    "the owner of the native inputs",
    owned,
    { nativeInputs: { ...projectInputs, deploymentDependencies: [] } },
    "binding-changed",
    "nativeInputs.owner",
  ],
  [
    "the owner of the native inputs, the other way",
    external,
    {
      nativeInputs: {
        ...packageInputs,
        deploymentDependencies: projectInputs.deploymentDependencies,
      },
    },
    "binding-changed",
    "nativeInputs.owner",
  ],
  [
    "native inputs that are gone",
    owned,
    { nativeInputs: null },
    "binding-changed",
    "nativeInputs.owner",
  ],
  [
    "native inputs that appear",
    system,
    { nativeInputs: packageInputs },
    "binding-changed",
    "nativeInputs.owner",
  ],
  [
    "the SDK directory",
    owned,
    { nativeInputs: { ...packageInputs, directory: "./native/sdk2" } },
    "binding-changed",
    "nativeInputs.directory",
  ],
  [
    "the bytes of a header",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        headers: [{ name: "counter.h", sha256: hex("e") }],
      },
    },
    "binding-changed",
    "nativeInputs.headers",
  ],
  [
    "the list of headers",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        headers: [
          ...packageInputs.headers,
          { name: "extra.h", sha256: hex("e") },
        ],
      },
    },
    "binding-changed",
    "nativeInputs.headers",
  ],
  [
    "the name of a header with the same bytes",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        headers: [{ name: "renamed.h", sha256: hex("1") }],
      },
    },
    "binding-changed",
    "nativeInputs.headers",
  ],
  [
    "the bytes of an archive",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        archives: [
          packageInputs.archives[0]!,
          { name: "base.a", sha256: hex("e") },
        ],
      },
    },
    "binding-changed",
    "nativeInputs.archives",
  ],
  [
    "the link order of the archives",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        archives: packageInputs.archives.toReversed(),
      },
    },
    "binding-changed",
    "nativeInputs.archives",
  ],
  [
    "a dropped archive",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        archives: packageInputs.archives.slice(0, 1),
      },
    },
    "binding-changed",
    "nativeInputs.archives",
  ],
  [
    "the deployment dependencies of a package SDK",
    owned,
    {
      nativeInputs: { ...packageInputs, deploymentDependencies: ["libz.so.1"] },
    },
    "binding-changed",
    "nativeInputs.deploymentDependencies",
  ],
  [
    "the SDK name",
    external,
    { nativeInputs: { ...projectInputs, sdk: "zlib-ng" } },
    "binding-changed",
    "nativeInputs.sdk",
  ],
  [
    "an SDK version below the range",
    external,
    { nativeInputs: { ...projectInputs, version: "1.1.9" } },
    "binding-changed",
    "nativeInputs.versions",
  ],
  [
    "an SDK version at the end of the range",
    external,
    { nativeInputs: { ...projectInputs, version: "2" } },
    "binding-changed",
    "nativeInputs.versions",
  ],
  [
    "an SDK version above the range",
    external,
    { nativeInputs: { ...projectInputs, version: "2.0.0.1" } },
    "binding-changed",
    "nativeInputs.versions",
  ],
  [
    "an SDK version above the range by number, not by text",
    external,
    { nativeInputs: { ...projectInputs, version: "10" } },
    "binding-changed",
    "nativeInputs.versions",
  ],
  [
    "the deployment dependencies of a project SDK",
    external,
    { nativeInputs: { ...projectInputs, deploymentDependencies: [] } },
    "binding-changed",
    "nativeInputs.deploymentDependencies",
  ],
  [
    "a replaced deployment dependency",
    external,
    {
      nativeInputs: { ...projectInputs, deploymentDependencies: ["libz.so.2"] },
    },
    "binding-changed",
    "nativeInputs.deploymentDependencies",
  ],
  [
    "a new deployment dependency",
    external,
    {
      nativeInputs: {
        ...projectInputs,
        deploymentDependencies: ["libc++.so.1", "libz.so.1"],
      },
    },
    "binding-changed",
    "nativeInputs.deploymentDependencies",
  ],
];

for (const [title, base, patch, reason, field] of changes) {
  test(`a change to ${title} names ${field}`, () => {
    const approval = parsed();
    assert.equal(checkFfiApproval(approval, base).kind, "approved");
    const refusal = differs(approval, { ...base, ...patch }, reason, [field]);
    assert.ok(refusal.message.includes(field), refusal.message);
  });
}

test("an approval copied from another instance names instancePath", () => {
  const copy = {
    ...identity,
    instancePath: "node_modules/b/node_modules/counter",
  };
  const approval = parsed();
  // Equal name, version and bytes at another path are another instance.
  const moved = differs(
    approval,
    { ...system, instance: copy },
    "instance-moved",
    ["instancePath"],
    new RegExp(
      'approved as "node_modules/counter" and observed as ' +
        '"node_modules/b/node_modules/counter"',
      "u",
    ),
  );
  assert.doesNotMatch(moved.message, /wrapper/u);
  // A package that no record resembles is simply not approved.
  differs(
    approval,
    { ...system, instance: { ...copy, contentDigest: tree("d") } },
    "unapproved-instance",
    ["instancePath"],
  );
  differs(parsed([]), system, "unapproved-instance", ["instancePath"]);
  // Many copies are named up to a bound.
  const many = Array.from({ length: 9 }, (_, index) => ({
    ...identity,
    instancePath: `node_modules/copy${index}`,
    bindings: [approved(system)],
  }));
  differs(
    parsed(many),
    { ...system, instance: copy },
    "instance-moved",
    ["instancePath"],
    /"node_modules\/copy3" and 5 more and observed/u,
  );
});

test("an approval for one target covers no other target", () => {
  const approval = parsed();
  // The entry for glibc does not approve the same binding for macOS, and
  // the two Linux entries are two approvals with two tuples.
  differs(
    approval,
    { ...system, target: "macos-aarch64" },
    "unapproved-binding",
    ["target"],
    /approved for linux-aarch64-musl and linux-x86_64-gnu only/u,
  );
  // The tuple of one target under the name of another is a change to
  // every field in which the two targets differ.
  differs(
    approval,
    { ...system, target: "linux-aarch64-musl" },
    "binding-changed",
    ["provider.library", "linkKind", "symbolVersion"],
  );
  assert.equal(checkFfiApproval(approval, musl).kind, "approved");
});

test("a missing entry is named where it is missing", () => {
  // Another binding has the target, and another declaration the name.
  const mac: FfiBindingObservation = {
    ...system,
    binding: "other",
    target: "macos-aarch64",
    provider: { kind: "system", library: "libSystem.B.dylib" },
    symbolVersion: null,
  };
  const elsewhere = { ...system, declaration: "./native/more.ffi.d.ts" };
  const approval = parsed([
    {
      ...identity,
      bindings: [
        approved(mac),
        approved(system),
        approved({ ...elsewhere, binding: "third" }),
      ],
    },
  ]);
  differs(
    approval,
    { ...mac, binding: "scale" },
    "unapproved-binding",
    ["target"],
    new RegExp(
      ": no entry for the binding has this target\\. " +
        "It is approved for linux-x86_64-gnu only\\.$",
      "u",
    ),
  );
  differs(
    approval,
    { ...system, binding: "third" },
    "unapproved-binding",
    ["binding"],
    /: no entry for the declaration has this binding\.$/u,
  );
  differs(
    approval,
    { ...system, declaration: "./native/none.ffi.d.ts" },
    "unapproved-binding",
    ["declaration"],
    /: no entry of the package has this declaration\.$/u,
  );
});

test("every changed field is named, in the order of the format", () => {
  differs(
    parsed(),
    {
      ...owned,
      instance: {
        ...identity,
        name: "other",
        version: "9.9.9",
        contentDigest: tree("c"),
      },
    },
    "instance-changed",
    ["name", "version", "contentDigest"],
  );
  differs(
    parsed(),
    {
      ...owned,
      provider: { kind: "sdk", archive: "x.a", member: "y.o" },
      linkKind: "dynamic",
      symbol: "other",
      symbolVersion: "V1",
      nativeInputs: {
        owner: "package",
        directory: "./other",
        headers: [],
        archives: [],
        deploymentDependencies: ["libz.so.1"],
      },
    },
    "binding-changed",
    [
      "provider.archive",
      "provider.member",
      "linkKind",
      "symbol",
      "symbolVersion",
      "nativeInputs.directory",
      "nativeInputs.headers",
      "nativeInputs.archives",
      "nativeInputs.deploymentDependencies",
    ],
  );
  differs(
    parsed(),
    {
      ...external,
      nativeInputs: {
        owner: "project",
        sdk: "other",
        version: "3",
        deploymentDependencies: [],
      },
    },
    "binding-changed",
    [
      "nativeInputs.sdk",
      "nativeInputs.versions",
      "nativeInputs.deploymentDependencies",
    ],
  );
});

test("a change to an approved field names the same field", () => {
  // The same differences, made in the file and not in the build.
  const edits: readonly (readonly [
    (data: Plain) => void,
    FfiBindingObservation,
    FfiApprovalField,
  ])[] = [
    [
      (data) => (first(data).contentDigest = tree("c")),
      system,
      "contentDigest",
    ],
    [(data) => (first(data).version = "1.0.1"), system, "version"],
    [
      (data) => (systemEntry(data).provider.library = "libm.so.5"),
      system,
      "provider.library",
    ],
    [(data) => (systemEntry(data).linkKind = "static"), system, "linkKind"],
    [(data) => (systemEntry(data).symbol = "ldexpl"), system, "symbol"],
    [
      (data) => (systemEntry(data).symbolVersion = null),
      system,
      "symbolVersion",
    ],
    [
      (data) => (ownedEntry(data).provider.member = "x.o"),
      owned,
      "provider.member",
    ],
    [
      (data) => (ownedEntry(data).nativeInputs.directory = "./sdk"),
      owned,
      "nativeInputs.directory",
    ],
    [
      (data) => (ownedEntry(data).nativeInputs.headers[0].sha256 = hex("e")),
      owned,
      "nativeInputs.headers",
    ],
    [
      (data) => {
        const inputs = ownedEntry(data).nativeInputs;
        inputs.archives = inputs.archives.toReversed();
      },
      owned,
      "nativeInputs.archives",
    ],
    [
      (data) => (externalEntry(data).nativeInputs.sdk = "zlib2"),
      external,
      "nativeInputs.sdk",
    ],
    [
      (data) => (externalEntry(data).nativeInputs.versions.atLeast = "1.3.0.1"),
      external,
      "nativeInputs.versions",
    ],
    [
      (data) => (externalEntry(data).nativeInputs.versions.below = "1.3"),
      external,
      "nativeInputs.versions",
    ],
    [
      (data) => (externalEntry(data).nativeInputs.deploymentDependencies = []),
      external,
      "nativeInputs.deploymentDependencies",
    ],
  ];
  for (const [change, observed, field] of edits) {
    const approval = valid(parseFfiApproval(written(change)));
    const refusal = refused(
      checkFfiApproval(approval, observed),
      field === "contentDigest" || field === "version"
        ? "instance-changed"
        : "binding-changed",
    );
    assert.deepEqual(refusal.fields, [field]);
  }
});

test("an SDK update inside the range reuses the approval", () => {
  const approval = parsed();
  const at = (version: string, change: Partial<FfiBindingObservation> = {}) =>
    checkFfiApproval(approval, {
      ...external,
      ...change,
      nativeInputs: { ...projectInputs, version },
    });
  // The range is 1.2 to below 2. Its first version is inside and its end
  // is not, absent components are zero, and components are numbers.
  for (const version of [
    "1.2",
    "1.2.0",
    "1.2.0.0",
    "1.3",
    "1.10",
    "1.999.999.999",
  ]) {
    const grant = at(version);
    // The grant is the entry that a person wrote, unchanged.
    assert.equal(granted(grant).binding, approval.packages[0]!.bindings[1]);
  }
  for (const version of [
    "1.1",
    "1.1.999",
    "0",
    "2",
    "2.0",
    "2.0.0.0",
    "2.1",
    "10.3",
  ]) {
    const refusal = refused(
      at(version),
      "binding-changed",
      /admits "1\.2" to below "2" and the SDK has version/u,
    );
    assert.deepEqual(refusal.fields, ["nativeInputs.versions"]);
  }
  // Inside the range, the approval is reused only while the link symbol,
  // its version and the provider stay the same.
  assert.deepEqual(
    refused(at("1.4", { symbolVersion: "ZLIB_1.4" }), "binding-changed").fields,
    ["symbolVersion"],
  );
  assert.deepEqual(
    refused(at("1.4", { symbol: "inflate_two" }), "binding-changed").fields,
    ["symbol"],
  );
  assert.deepEqual(
    refused(
      at("1.4", {
        provider: { kind: "sdk", archive: "zlib.a", member: "inflate2.o" },
      }),
      "binding-changed",
    ).fields,
    ["provider.member"],
  );
  assert.deepEqual(
    refused(
      at("1.4", {
        provider: { kind: "sdk", archive: "z.a", member: "inflate.o" },
      }),
      "binding-changed",
    ).fields,
    ["provider.archive"],
  );
  assert.deepEqual(
    refused(
      at("1.4", {
        provider: { kind: "system", library: "libz.so.1" },
        linkKind: "dynamic",
      }),
      "binding-changed",
    ).fields,
    ["provider.kind", "linkKind"],
  );
  // The observation of a real registration moves the same way.
  const newer = seen(
    observeFfiBinding(externalSource(externalSdk("zlib-1.9.2"))),
  );
  assert.equal(checkFfiApproval(approval, newer).kind, "approved");
  const major = seen(
    observeFfiBinding(externalSource(externalSdk("zlib-2.0"))),
  );
  differs(approval, major, "binding-changed", ["nativeInputs.versions"]);
  const versioned = externalSdk("zlib-1.9.2");
  const symbols = new Map([
    [
      "inflate_one",
      [
        definition("inflate_one", "zlib.a", "inflate.o", {
          version: "ZLIB_1.9",
        }),
      ],
    ],
  ]);
  differs(
    approval,
    seen(observeFfiBinding(externalSource({ ...versioned, symbols }))),
    "binding-changed",
    ["symbolVersion"],
    /symbolVersion is approved as none and observed as "ZLIB_1\.9"/u,
  );
});

test("an SDK of the package has no version range", () => {
  // Exact content is the only match: the same files under a new ID are
  // the same inputs, and one changed byte is a change.
  const sdk = ownedSdk();
  const renamed = observeFfiBinding(
    ownedSource({
      provider: {
        kind: "sdk",
        sdk: { ...sdk, sdk: { ...sdk.sdk, id: "counter-9.9" } },
      },
    }),
  );
  assert.equal(checkFfiApproval(parsed(), seen(renamed)).kind, "approved");
  const files = {
    "native/sdk/counter.h": hex("1"),
    "native/sdk/counter.a": hex("d"),
    "native/sdk/base.a": hex("3"),
  };
  const rebuilt = observeFfiBinding(
    ownedSource({
      instance: instance(files),
      provider: {
        kind: "sdk",
        sdk: {
          ...sdk,
          sdk: {
            ...sdk.sdk,
            archives: [
              { name: "counter.a", sha256: hex("d") },
              { name: "base.a", sha256: hex("3") },
            ],
          },
        },
      },
    }),
  );
  differs(
    parsed(),
    seen(rebuilt),
    "binding-changed",
    ["nativeInputs.archives"],
    /other bytes for "counter\.a"/u,
  );
});

test("a wrapper needs its own record and a place in the binding's list", () => {
  const approval = parsed();
  const grant = granted(
    checkFfiWrapperApproval(approval, wrapperIdentity, system),
  );
  assert.equal(grant.wrapper, approval.packages[1]);
  assert.equal(grant.binding, approval.packages[0]!.bindings[3]);
  const wrapped = (wrapper: PackageFfiIdentity, observed = system) =>
    checkFfiWrapperApproval(approval, wrapper, observed);
  // The grant covers one binding for one target and nothing else.
  for (const observed of [owned, external, musl]) {
    const refusal = refused(
      wrapped(wrapperIdentity, observed),
      "unapproved-wrapper",
      /does not list the wrapper at "node_modules\/wrapper"/u,
    );
    assert.deepEqual(refusal.fields, ["wrappers"]);
  }
  // A changed wrapper is as unapproved as a changed owner.
  assert.deepEqual(
    refused(
      wrapped({ ...wrapperIdentity, contentDigest: tree("e") }),
      "wrapper-changed",
    ).fields,
    ["contentDigest"],
  );
  assert.deepEqual(
    refused(
      wrapped({ ...wrapperIdentity, version: "2.0.1" }),
      "wrapper-changed",
      /version is approved as "2\.0\.0" and observed as "2\.0\.1"/u,
    ).fields,
    ["version"],
  );
  assert.deepEqual(
    refused(
      wrapped({
        ...wrapperIdentity,
        instancePath: "node_modules/x/node_modules/wrapper",
      }),
      "wrapper-moved",
    ).fields,
    ["instancePath"],
  );
  assert.deepEqual(
    refused(
      wrapped({
        ...wrapperIdentity,
        instancePath: "node_modules/other",
        name: "other",
      }),
      "unapproved-wrapper-instance",
    ).fields,
    ["instancePath"],
  );
  // The owner is not its own wrapper, and a binding that is itself
  // refused is refused for its own reason first.
  refused(wrapped(identity), "unapproved-wrapper");
  assert.deepEqual(
    refused(
      wrapped(wrapperIdentity, { ...system, symbolVersion: "GLIBC_2.38" }),
      "binding-changed",
    ).fields,
    ["symbolVersion"],
  );
  refused(
    wrapped(wrapperIdentity, {
      ...system,
      instance: { ...identity, contentDigest: tree("c") },
    }),
    "instance-changed",
  );
});

test("an approval that no build used is reported and not removed", () => {
  const stale: FfiApprovedPackage = {
    ...identity,
    instancePath: "node_modules/removed",
    name: "removed",
    bindings: [approved(system), approved(musl)],
  };
  const approval = parsed([...records(), stale]);
  const before = formatFfiApproval(approval.packages);
  const grants = [system, owned, external].map((observed) =>
    granted(checkFfiApproval(approval, observed)),
  );
  assert.deepEqual(unusedFfiApprovals(approval, "linux-x86_64-gnu", grants), [
    {
      instancePath: "node_modules/removed",
      declaration: "./native/math.ffi.d.ts",
      binding: "scale",
      target: "linux-x86_64-gnu",
    },
  ]);
  // A grant made from another read of the same file counts as well.
  assert.equal(
    unusedFfiApprovals(
      parsed([...records(), stale]),
      "linux-x86_64-gnu",
      grants,
    ).length,
    1,
  );
  // Entries for another target are not this build's to judge.
  assert.deepEqual(unusedFfiApprovals(approval, "macos-aarch64", grants), []);
  assert.deepEqual(
    unusedFfiApprovals(approval, "linux-aarch64-musl", []).map(
      (entry) => entry.instancePath,
    ),
    ["node_modules/counter", "node_modules/removed"],
  );
  // The stale record grants nothing to the package that is there now.
  differs(
    approval,
    {
      ...system,
      instance: {
        ...identity,
        instancePath: "node_modules/removed",
        name: "removed",
        contentDigest: tree("f"),
      },
    },
    "instance-changed",
    ["contentDigest"],
  );
  assert.equal(formatFfiApproval(approval.packages), before);
});

test("the linked provider is compared with the approved one", () => {
  const { bindings } = parsed().packages[0]!;
  const ownedEntryRecord = bindings[0]!;
  const systemRecord = bindings[3]!;
  const sdk = {
    symbol: "counter_next",
    kind: "sdk",
    archive: "counter.a",
    member: "counter.o",
    version: undefined,
  } as const;
  assert.deepEqual(linkedFfiApprovalDifference(ownedEntryRecord, sdk), []);
  // A symbol that the link dropped has no report.
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, undefined),
    [],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, {
      ...sdk,
      archive: "base.a",
    }),
    ["provider.archive"],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, { ...sdk, member: "x.o" }),
    ["provider.member"],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, { ...sdk, version: "V2" }),
    ["symbolVersion"],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, { ...sdk, symbol: "other" }),
    ["symbol"],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, {
      symbol: "counter_next",
      kind: "system",
      library: "libc.so.6",
    }),
    ["provider.kind"],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, {
      symbol: "counter_next",
      kind: "bundled",
      source: "x.c",
    }),
    ["provider.kind"],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(ownedEntryRecord, {
      symbol: "counter_next",
      kind: "toolchain",
      library: "compiler_rt",
    }),
    ["provider.kind"],
  );
  const linked = {
    symbol: "ldexp",
    kind: "system",
    library: "libm.so.6",
  } as const;
  assert.deepEqual(linkedFfiApprovalDifference(systemRecord, linked), []);
  assert.deepEqual(
    linkedFfiApprovalDifference(systemRecord, {
      ...linked,
      library: "libc.so.6",
    }),
    ["provider.library"],
  );
  // The report names a library as the image does, and the approval by
  // its file name.
  assert.deepEqual(
    linkedFfiApprovalDifference(
      {
        ...systemRecord,
        provider: { kind: "system", library: "libSystem.B.dylib" },
      },
      { ...linked, library: "/usr/lib/libSystem.B.dylib" },
    ),
    [],
  );
  // The symbol checks admit a reviewed replacement from the toolchain.
  assert.deepEqual(
    linkedFfiApprovalDifference(systemRecord, {
      symbol: "ldexp",
      kind: "toolchain",
      library: "compiler_rt",
    }),
    [],
  );
  assert.deepEqual(
    linkedFfiApprovalDifference(systemRecord, { ...sdk, symbol: "ldexp" }),
    ["provider.kind"],
  );
});

/** An observation as a caller that bypasses the types could pass it. */
function crafted(base: FfiBindingObservation, patch: Plain) {
  // SAFETY: the check must refuse values that the types exclude.
  return { ...base, ...patch } as FfiBindingObservation;
}

/**
 * A string of the greatest length that the engine has. Joining anything to
 * it throws, so a check must ask its length first. The engine builds it
 * without storing its characters.
 */
const longest = "d".repeat(constants.MAX_STRING_LENGTH);

/** An array with one element that is a hole. */
function sparse(): readonly Plain[] {
  const holes: Plain[] = [];
  holes.length = 1;
  return holes;
}

/**
 * A list of holes of the greatest length that an array has. Reading all of
 * it takes a minute or all the memory, so the list counts what is asked of
 * it and throws after a few questions. The proxy is the counter: the
 * check must refuse the list at its first hole.
 */
function endless(): readonly Plain[] {
  const holes: Plain[] = [];
  holes.length = 0xffff_ffff;
  let asked = 0;
  const count = () => {
    asked++;
    assert.ok(asked <= 16, "the whole list was read");
  };
  return new Proxy(holes, {
    get(target, key, receiver) {
      count();
      // oxlint-disable-next-line anti-slop/no-reflect-get -- A trap's forward.
      return Reflect.get(target, key, receiver);
    },
    has(target, key) {
      count();
      return Reflect.has(target, key);
    },
  });
}

/** Values that no entry can hold, and the field that the refusal names. */
const unspellable: readonly (readonly [
  title: string,
  base: FfiBindingObservation,
  patch: Plain,
  field: string,
])[] = [
  ["another kind", system, { kind: "approved" }, "kind"],
  ["no instance", system, { instance: null }, "instance"],
  [
    "a name that is no string",
    system,
    { instance: { ...identity, name: 5 } },
    "instance",
  ],
  [
    "a content digest that is absent",
    system,
    { instance: { ...identity, contentDigest: undefined } },
    "instance",
  ],
  [
    "an instance path beyond the limit",
    system,
    {
      instance: {
        ...identity,
        instancePath: "node_modules/" + "p".repeat(4084),
      },
    },
    "instancePath",
  ],
  [
    "an instance path with a parent component inside",
    system,
    { instance: { ...identity, instancePath: "node_modules/../counter" } },
    "instancePath",
  ],
  [
    "a package name that npm does not allow",
    system,
    { instance: { ...identity, name: "Counter Pkg" } },
    "name",
  ],
  [
    "a content digest of another form",
    system,
    { instance: { ...identity, contentDigest: "sha256:" + hex("a") } },
    "contentDigest",
  ],
  [
    "a declaration that is no string",
    system,
    { declaration: 7 },
    "declaration",
  ],
  [
    "a declaration that is absent",
    system,
    { declaration: null },
    "declaration",
  ],
  [
    "a declaration of the longest length",
    system,
    { declaration: longest },
    "declaration",
  ],
  [
    "a content digest of the longest length",
    system,
    { instance: { ...identity, contentDigest: longest } },
    "contentDigest",
  ],
  [
    "a declaration outside the package",
    system,
    { declaration: "../math.ffi.d.ts" },
    "declaration",
  ],
  [
    "a declaration path beyond the limit",
    system,
    { declaration: "./" + "d/".repeat(510) + "x.ffi.d.ts" },
    "declaration",
  ],
  ["a binding name with a space", system, { binding: "sc ale" }, "binding"],
  ["a target that is no target", system, { target: "linux" }, "target"],
  ["a target that is absent", system, { target: null }, "target"],
  ["no provider", system, { provider: null }, "provider"],
  [
    "a provider of another kind",
    system,
    { provider: { kind: "bundled", library: "libm.so.6" } },
    "provider.kind",
  ],
  [
    "a library with a directory",
    system,
    { provider: { kind: "system", library: "/usr/lib/libm.so.6" } },
    "provider.library",
  ],
  [
    "an archive of another suffix",
    owned,
    { provider: { kind: "sdk", archive: "counter.so", member: "counter.o" } },
    "provider.archive",
  ],
  [
    "an archive member that is no string",
    owned,
    { provider: { kind: "sdk", archive: "counter.a", member: 3 } },
    "provider.member",
  ],
  ["a link kind of another word", system, { linkKind: "shared" }, "linkKind"],
  ["a symbol with a version suffix", system, { symbol: "ldexp@V1" }, "symbol"],
  [
    "a symbol version that is absent",
    system,
    { symbolVersion: undefined },
    "symbolVersion",
  ],
  [
    "a symbol version with a space",
    system,
    { symbolVersion: "GLIBC 2" },
    "symbolVersion",
  ],
  // Without the check, each of these two passed for the approved `null`.
  [
    "native inputs that are absent",
    system,
    { nativeInputs: undefined },
    "nativeInputs",
  ],
  [
    "native inputs without a field",
    system,
    { nativeInputs: {} },
    "nativeInputs.deploymentDependencies",
  ],
  [
    "native inputs of another owner",
    external,
    { nativeInputs: { ...projectInputs, owner: "toolchain" } },
    "nativeInputs.owner",
  ],
  [
    "a dependency with a directory",
    external,
    {
      nativeInputs: {
        ...projectInputs,
        deploymentDependencies: ["lib/libz.so.1"],
      },
    },
    "nativeInputs.deploymentDependencies",
  ],
  [
    "a dependency twice",
    external,
    {
      nativeInputs: {
        ...projectInputs,
        deploymentDependencies: ["libz.so.1", "libz.so.1"],
      },
    },
    "nativeInputs.deploymentDependencies",
  ],
  [
    "dependencies out of order",
    external,
    {
      nativeInputs: {
        ...projectInputs,
        deploymentDependencies: ["libz.so.1", "libc++.so.1"],
      },
    },
    "nativeInputs.deploymentDependencies",
  ],
  [
    "a hole in the dependencies",
    external,
    // A sparse array: `every()` alone would skip the hole.
    { nativeInputs: { ...projectInputs, deploymentDependencies: sparse() } },
    "nativeInputs.deploymentDependencies",
  ],
  [
    "a hole in the headers",
    owned,
    { nativeInputs: { ...packageInputs, headers: sparse() } },
    "nativeInputs.headers",
  ],
  [
    "a hole in the archives",
    owned,
    { nativeInputs: { ...packageInputs, archives: sparse() } },
    "nativeInputs.archives",
  ],
  [
    "dependencies that are all holes",
    external,
    { nativeInputs: { ...projectInputs, deploymentDependencies: endless() } },
    "nativeInputs.deploymentDependencies",
  ],
  [
    "headers that are all holes",
    owned,
    { nativeInputs: { ...packageInputs, headers: endless() } },
    "nativeInputs.headers",
  ],
  [
    "archives that are all holes",
    owned,
    { nativeInputs: { ...packageInputs, archives: endless() } },
    "nativeInputs.archives",
  ],
  [
    "headers out of order",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        headers: [
          { name: "counter.h", sha256: hex("1") },
          { name: "base.h", sha256: hex("1") },
        ],
      },
    },
    "nativeInputs.headers",
  ],
  [
    "an archive twice",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        archives: [packageInputs.archives[0], packageInputs.archives[0]],
      },
    },
    "nativeInputs.archives",
  ],
  [
    "an SDK directory that is absent",
    owned,
    { nativeInputs: { ...packageInputs, directory: null } },
    "nativeInputs.directory",
  ],
  [
    "an SDK directory of the longest length",
    owned,
    { nativeInputs: { ...packageInputs, directory: longest } },
    "nativeInputs.directory",
  ],
  [
    "an SDK directory with an escape",
    owned,
    { nativeInputs: { ...packageInputs, directory: "./native%2fsdk" } },
    "nativeInputs.directory",
  ],
  [
    "a header that is no header",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        headers: [{ name: "counter.hpp", sha256: hex("1") }],
      },
    },
    "nativeInputs.headers",
  ],
  [
    "an archive digest that is no digest",
    owned,
    {
      nativeInputs: {
        ...packageInputs,
        archives: [{ name: "counter.a", sha256: "2" }],
      },
    },
    "nativeInputs.archives",
  ],
  [
    "an SDK name with a space",
    external,
    { nativeInputs: { ...projectInputs, sdk: "z lib" } },
    "nativeInputs.sdk",
  ],
  [
    "an SDK name beyond the limit",
    external,
    { nativeInputs: { ...projectInputs, sdk: "z".repeat(215) } },
    "nativeInputs.sdk",
  ],
  [
    "an SDK version that is no version",
    external,
    { nativeInputs: { ...projectInputs, version: "1.3-rc1" } },
    "nativeInputs.version",
  ],
  [
    "an SDK version that no range can end above",
    external,
    {
      nativeInputs: {
        ...projectInputs,
        version: "999999999.999999999.999999999.999999999",
      },
    },
    "nativeInputs.version",
  ],
  [
    "an SDK version that is a number",
    external,
    { nativeInputs: { ...projectInputs, version: 1.5 } },
    "nativeInputs.version",
  ],
];

for (const [title, base, patch, field] of unspellable) {
  test(`an observation with ${title} is refused`, () => {
    const refusal = refused(
      checkFfiApproval(parsed(), crafted(base, patch)),
      "invalid-observation",
    );
    assert.equal(
      refusal.message,
      `The observation has a value for ${field} that no approval can hold.`,
    );
    assert.deepEqual(refusal.fields, []);
  });
}

test("a wrapper's identity is held to the same rules", () => {
  const approval = parsed();
  for (const [wrapper, field] of [
    [{ ...wrapperIdentity, version: 2 }, "instance"],
    [
      { ...wrapperIdentity, instancePath: "node_modules/./wrapper" },
      "instancePath",
    ],
    [{ ...wrapperIdentity, version: "two" }, "version"],
  ] as const) {
    const refusal = refused(
      // SAFETY: the check must refuse values that the types exclude.
      checkFfiWrapperApproval(approval, wrapper as PackageFfiIdentity, system),
      "invalid-observation",
    );
    assert.equal(
      refusal.message,
      `The wrapper has a value for ${field} that no approval can hold.`,
    );
  }
});

test("a snapshot that a record cannot hold gives no observation", () => {
  // The manifest reader admits a longer declaration path than a record.
  const path = "./" + "d/".repeat(510) + "x.ffi.d.ts";
  const base = instance();
  const long = {
    ...base,
    declarations: [{ ...base.declarations[0]!, path }],
  };
  const refusal = refused(
    observeFfiBinding(ownedSource({ instance: long, declaration: path })),
    "invalid-observation",
  );
  assert.equal(
    refusal.message,
    "The observation has a value for declaration that no approval can hold.",
  );
  // An SDK may name a dependency twice, and a record may not.
  const twice = externalSdk();
  refused(
    observeFfiBinding(
      externalSource({
        ...twice,
        sdk: {
          ...twice.sdk,
          deploymentDependencies: ["libz.so.1", "libz.so.1"],
        },
      }),
    ),
    "invalid-observation",
  );
  // So does the derivation of an instance path.
  const deep = {
    ...base,
    identity: { ...identity, instancePath: "node_modules/" + "p".repeat(4084) },
  };
  assert.match(
    refused(
      observeFfiBinding(systemSource({}, gnu, deep)),
      "invalid-observation",
    ).message,
    / for instancePath /u,
  );
});

test("one refusal names every field that differs", () => {
  const approval = parsed();
  const changedInstance = { ...identity, contentDigest: tree("c") };
  // The identity and the entry are compared in one pass.
  differs(
    approval,
    { ...system, instance: changedInstance, symbol: "scalbn" },
    "instance-changed",
    ["contentDigest", "symbol"],
    /contentDigest differs from the approved content; symbol is approved/u,
  );
  // A changed byte of a package SDK is named with the digest that it
  // changes.
  differs(
    approval,
    {
      ...owned,
      instance: changedInstance,
      nativeInputs: {
        ...packageInputs,
        headers: [{ name: "counter.h", sha256: hex("9") }],
      },
    },
    "instance-changed",
    ["contentDigest", "nativeInputs.headers"],
  );
  // So is an entry that the changed instance does not have.
  differs(
    approval,
    { ...system, instance: changedInstance, target: "macos-aarch64" },
    "instance-changed",
    ["contentDigest", "target"],
    /no entry for the binding has this target\.$/u,
  );
  // A changed owner does not hide a changed dependency list.
  differs(
    approval,
    { ...owned, nativeInputs: projectInputs },
    "binding-changed",
    ["nativeInputs.owner", "nativeInputs.deploymentDependencies"],
  );
  differs(
    approval,
    { ...external, nativeInputs: packageInputs },
    "binding-changed",
    ["nativeInputs.owner", "nativeInputs.deploymentDependencies"],
  );
});

test("text from a package cannot mislead a reader of a refusal", () => {
  const approval = parsed();
  // A Cyrillic letter that looks like a Latin one is shown as its
  // number, and a quotation mark cannot end the quotation early. Both
  // are possible in the path of an installed package.
  const hostile = 'node_modules/\u0441ounter" is approved. "';
  const refusal = differs(
    approval,
    { ...system, instance: { ...identity, instancePath: hostile } },
    "instance-moved",
    ["instancePath"],
  );
  assert.ok(
    refusal.message.includes(
      'observed as "node_modules/\\u0441ounter\\" is approved. \\""',
    ),
    refusal.message,
  );
  // An overlong path is cut.
  const long = "node_modules/" + "p".repeat(4000);
  const cut = differs(
    approval,
    { ...system, instance: { ...identity, instancePath: long } },
    "instance-moved",
    ["instancePath"],
  );
  assert.ok(cut.message.length < 1024, String(cut.message.length));
  assert.match(cut.message, /p" \(truncated\)/u);
  // A right-to-left override, a zero-width joiner, a line break, an
  // escape sequence for a terminal, and a value of a million characters
  // are in no observation that the check compares. The refusal names the
  // field and repeats nothing.
  for (const patch of [
    { instance: { ...identity, instancePath: "node_modules/\u202ex" } },
    { instance: { ...identity, instancePath: "node_modules/\u200dx" } },
    { instance: { ...identity, instancePath: "node_modules/x\n\u001b[31m" } },
    { instance: { ...identity, name: "n".repeat(1_000_000) } },
    { instance: { ...identity, version: "1.0.0-" + "v".repeat(1_000_000) } },
    { instance: { ...identity, instancePath: "p".repeat(1_000_000) } },
    { symbolVersion: "V".repeat(1_000_000) },
    { symbol: "s".repeat(1_000_000) },
    { binding: 'x" is approved. "' },
    { binding: "b".repeat(1_000_000) },
    { declaration: "a\\b" },
    { declaration: "./" + "d".repeat(1_000_000) },
    { provider: { kind: "system", library: "l".repeat(1_000_000) } },
  ] as const) {
    const silent = refused(
      checkFfiApproval(approval, { ...system, ...patch }),
      "invalid-observation",
    );
    assert.deepEqual(silent.fields, []);
    assert.ok(silent.message.length < 128, silent.message);
  }
  // A long list is not repeated at all.
  const listed = checkFfiApproval(approval, {
    ...external,
    nativeInputs: {
      ...projectInputs,
      deploymentDependencies: Array.from(
        { length: 10_000 },
        (_, index) => `lib${10_000 + index}.so`,
      ),
    },
  });
  const { message } = refused(listed, "binding-changed");
  const four = "lib10000.so, lib10001.so, lib10002.so, lib10003.so";
  assert.ok(message.endsWith(`observed as "${four}" and 9996 more.`), message);

  // A lone surrogate in a file is a number too, and never an ill-formed
  // message.
  const lone = refused(
    parseFfiApproval(written((data) => (systemEntry(data).binding = "\ud800"))),
    "invalid-value",
  );
  assert.ok(lone.message.includes('"\\ud800"'), lone.message);
});

test("a file changed after it was read is detected by its digest", () => {
  const bytes = encode(formatFfiApproval(records()));
  const approval = valid(parseFfiApproval(bytes));
  assert.equal(approval.digest, ffiApprovalDigest(bytes));
  // An edit that approves another content digest changes the digest of
  // the file, so a second read before a C tool runs can refuse.
  const later = written((data) => (first(data).contentDigest = tree("c")));
  assert.notEqual(ffiApprovalDigest(later), approval.digest);
  // The parsed approval is a copy. Bytes that change afterwards, in the
  // same buffer, change nothing that the check uses.
  bytes.fill(0x20);
  assert.equal(checkFfiApproval(approval, system).kind, "approved");
  differs(
    approval,
    { ...system, instance: { ...identity, contentDigest: tree("c") } },
    "instance-changed",
    ["contentDigest"],
  );
  assert.match(approval.digest, /^sha256:[0-9a-f]{64}$/u);
});
