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

/**
 * The mutation check of F7-03. Each mutation removes or weakens one check
 * of the graph enforcement, and the test named for that check must then
 * fail. A mutation of the compiler's graph check runs the package tests
 * in packages/compiler/tests/. A mutation of the CLI's composition runs
 * the native tests in tests/user-ffi-graph.test.ts, which import the CLI
 * from source.
 *
 * The script edits source files in place, one mutation at a time, and
 * writes the originals back after every run and when it is interrupted.
 * Run it from the root of a built repository where those files are
 * committed, so `git checkout` can recover it whatever happens:
 *
 *     node docs/evidence/ffi-rollout/f7-03/mutations.ts
 *
 * An argument limits the run to the checks whose names contain it.
 *
 * F7-04 opened the preview and moved the checks of the graph into a part
 * that a review shares. Its own checks are the last rows.
 *
 * It prints one Markdown table row per mutation. A mutation listed as
 * expected to survive has no test that can fail in this composition, and
 * its row says why. The script exits with status 1 if the unmodified
 * tests fail, a mutation no longer applies, a mutation leaves its named
 * test passing, or an expected survivor is now caught.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const graph = "packages/compiler/src/ffi-approval-graph.ts";
const packages = "packages/cli/src/user-ffi-packages.ts";
const preview = "packages/cli/src/user-ffi.ts";
const cli = "packages/cli/src/index.ts";
const approval = "packages/cli/src/ffi-approval.ts";
const packageTests = [
  "packages/compiler/tests/ffi-approval-graph.test.ts",
  "packages/compiler/tests/ffi-approval-graph.property.test.ts",
];
const nativeTests = ["tests/user-ffi-graph.test.ts"];

interface Mutation {
  /** The check that the mutation removes or weakens. */
  readonly check: string;
  readonly file: string;
  /** Pairs of text that occurs exactly once in the file and its change. */
  readonly edits: readonly (readonly [find: string, replace: string])[];
  /** Part of the name of a test that must fail. */
  readonly test: string;
  /** Why no test can fail, for a mutation that is expected to survive. */
  readonly survives?: string;
}

const chain = "a wrapper chain builds only when";
const names = "one module under two names";
const instance = "an instance is what the graph names";
const file = "the approval file is one regular file";
const system = "a system library stays refused";
const review = "a review lists what an approval needs";

const mutations: readonly Mutation[] = [
  {
    check: "A request by `import()` is refused",
    file: graph,
    edits: [
      [
        'request.edgeKind === "evaluation" &&\n' +
          '        request.referrer.kind === "module"',
        'request.referrer.kind === "module"',
      ],
    ],
    test: "import() of a wrapper is refused whatever was decided",
  },
  {
    check: "A request of a Script is refused",
    file: graph,
    edits: [
      [
        'request.edgeKind === "evaluation" &&\n' +
          '        request.referrer.kind === "module"',
        'request.edgeKind === "evaluation"',
      ],
    ],
    test: "a Script's request is refused",
  },
  {
    check: "A Script passes no binding on to a module of its name",
    file: graph,
    edits: [['if (request.referrer.kind !== "module") continue;', ""]],
    test: "a Script's request is refused",
  },
  {
    check: "A request that reaches a binding through other modules",
    file: graph,
    edits: [
      [
        "for (const importer of importers.get(id) ?? []) " +
          "targets.add(importer);",
        "",
      ],
    ],
    test: "every request on a path to a binding needs a decision",
  },
  {
    check: "A pair without a decision is refused",
    file: graph,
    edits: [
      [
        "if (byImporter?.has(importerId) && " +
          "byImporter.get(importerId) == null) {",
        "if (byImporter?.get(importerId) == null) {",
      ],
    ],
    test: "each wrapper on the path needs its own decision",
  },
  {
    check: "A refusal is not replaced by a permit",
    file: graph,
    edits: [
      [
        "byImporter.set(importerId, byImporter.get(importerId) ?? refusal);",
        "byImporter.set(importerId, refusal);",
      ],
    ],
    test: "a permit never replaces a refusal",
  },
  {
    check: "A decision covers one binding",
    file: graph,
    edits: [
      [
        "const byImporter = decided.get(bindingId);",
        "const byImporter = decided.values().next().value;",
      ],
    ],
    test: "a decision for one binding covers no other binding",
  },
  {
    check: "A binding that no request names is refused",
    file: graph,
    edits: [
      [
        ".filter((id) => present.has(id) && !requested.has(id))",
        ".filter(() => false)",
      ],
    ],
    test: "a binding that no request names is refused",
  },
  {
    check: "Source text in a message is printable ASCII",
    file: graph,
    edits: [
      [
        '"\\\\u{" + character.codePointAt(0)!.toString(16).padStart(4, "0")' +
          ' + "}",',
        "character,",
      ],
    ],
    test: "a message shows source text as printable ASCII",
  },
  {
    check: "Only an admitted composition builds a package binding",
    file: cli,
    edits: [
      [
        "experimentalPackageFfi: admitsPackages = false,",
        "experimentalPackageFfi: admitsPackages = true,",
      ],
    ],
    test: chain,
  },
  {
    check: "An unread approval file refuses every request",
    file: packages,
    edits: [
      ["if (judge.refusal != null) return judge.refusal;", ""],
      [
        'if (approval.kind === "refused") return approval.message;',
        'if (approval.kind === "refused") return undefined;',
      ],
      [
        'if (approval.kind === "refused") throw new Error(approval.message);',
        "",
      ],
    ],
    test: chain,
  },
  {
    check: "A wrapper needs its own record and listing",
    file: packages,
    edits: [
      [
        ": checkFfiWrapperApproval(approval, wrapper, seen);",
        ": checkFfiApproval(approval, seen);",
      ],
    ],
    test: chain,
  },
  {
    check: "An emission mode is closed for a package binding",
    file: cli,
    edits: [
      [
        "if (user?.approval) return diagnosticResult(user.approval.emission);",
        "",
      ],
    ],
    test: chain,
  },
  {
    check: "Injected: the linked provider always differs",
    file: packages,
    edits: [["if (fields.length > 0) {", "if (fields.length >= 0) {"]],
    test: chain,
  },
  {
    check: "The comparison after the link is made",
    file: cli,
    edits: [["user.approval?.linked(nativeSymbols);", ""]],
    test: chain,
    survives:
      "The symbol checks report an SDK provider from the same SDK table " +
      "that the observation used, so no build yields a differing one. " +
      "The row above shows that the call runs before the program does.",
  },
  {
    check: "An inline type-only import in the owner is no request",
    file: preview,
    edits: [["if (bound == null) return true;", "return true;"]],
    test: "a type-only import builds without an approval",
  },
  {
    check: "A root module selected through a link or a query",
    file: packages,
    edits: [
      [
        "const urls = [id, ...selections.map((seen) => seen?.selectedUrl)];",
        "const urls = [id];",
      ],
    ],
    test: names,
  },
  {
    check: "A module of no package is a plain root file",
    file: packages,
    edits: [
      [
        "if (url != null && !(await isRootProjectModule(ffi.root, url))) {",
        "if (false) {",
      ],
    ],
    test: names,
  },
  {
    check: "A request enters an instance by the package's name",
    file: packages,
    edits: [
      [
        "if (request.targetId !== bindingId && !enters(request)) {",
        "if (false) {",
      ],
    ],
    test: instance,
  },
  {
    check: "An entry inside an instance was observed as its module",
    file: packages,
    edits: [["id === graph.entryId &&\n", "false &&\n"]],
    test: instance,
  },
  {
    check: "A reserved module that two packages list has no owner",
    file: packages,
    edits: [["contested.add(entry.virtualUrl);", ""]],
    test: instance,
  },
  {
    check: "Only a module of the owner drops a type-only import",
    file: packages,
    edits: [["within(importerId) &&", ""]],
    test: names,
  },
  {
    check: "A contested reserved module drops no type-only import",
    file: packages,
    edits: [["!contested.has(bindingId) &&", ""]],
    test: instance,
  },
  {
    check: "Nothing enters the owner of a dropped type-only import by path",
    file: packages,
    edits: [
      ["requests.every((r) => !within(r.targetId) || enters(r));", "true;"],
    ],
    test: "a type-only import builds without an approval",
  },
  {
    check: "An entry in the owner of a dropped type-only import is observed",
    file: packages,
    edits: [["(!within(graph.entryId) ||", "(true ||"]],
    test: "a type-only import builds without an approval",
  },
  {
    check: "A request enters through no export map but the instance's own",
    file: packages,
    edits: [["step.manifestUrl === selected.manifestUrl,", "true,"]],
    test: instance,
  },
  {
    check: "Only the owner imports the reserved module",
    file: packages,
    edits: [
      [
        'if (direct && (where.kind !== "instance" || wrapper != null)) {',
        "if (false) {",
      ],
    ],
    test: instance,
  },
  {
    check: "A loaded module has the bytes that the identity covers",
    file: packages,
    edits: [["if (read == null || read !== covered) {", "if (false) {"]],
    test: instance,
  },
  {
    check: "The approval file has one name",
    file: packages,
    edits: [
      [
        "if (!status.isFile() || status.nlink !== 1n) {",
        "if (!status.isFile()) {",
      ],
    ],
    test: file,
  },
  {
    check: "The approval file is not opened through a link",
    file: packages,
    edits: [
      [
        'if ((await lstat(path)).isSymbolicLink()) throw new Error("A link.");',
        "",
      ],
      [
        "file = await hostPackageTreeAccess.open(path);",
        "file = await hostPackageTreeAccess.open(await realpath(path));",
      ],
    ],
    test: file,
  },
  {
    check: "The approval file is where the project's real root holds it",
    file: packages,
    edits: [
      [
        "return ffiApprovalLocationProblem(approval, file.path) ?? approval;",
        "return approval;",
      ],
    ],
    test: file,
    survives:
      "The name is fixed and the file is opened in the real root without " +
      "following a link, so its place is always that name. The check is " +
      "kept because the place is still the maintainer's to change.",
  },
  {
    check: "The second read of the approval file is compared",
    file: packages,
    edits: [["ffiApprovalDigest(again.bytes) !== approval.digest", "false"]],
    test: file,
  },
  {
    check: "Each instance is observed again before the first C tool",
    file: packages,
    edits: [
      [
        "const now = await snapshotPackageFfi(request);",
        "const now = instance;",
      ],
    ],
    test: file,
  },
  {
    check: "The second read happens before the first C tool",
    file: cli,
    edits: [["if (step === 0) await user?.approval?.recheck();", ""]],
    test: file,
  },
  {
    check: "A system binding of a package is refused",
    file: packages,
    edits: [
      ["if (module.library != null) throw new Error(systemBinding);", ""],
    ],
    test: system,
  },
  {
    check: "A declaration that cannot be built refuses its import",
    file: preview,
    edits: [["if (problem) return { diagnostics: [problem] };", ""]],
    test: system,
  },
  {
    check: "An unobservable package names its reason",
    file: cli,
    edits: [
      ["if (unobserved) return { ...result, diagnostics: [unobserved] };", ""],
    ],
    test: system,
  },
  {
    check: "F7-04: a review needs the second opt-in",
    file: cli,
    edits: [
      ['if (invocation.mode === "dump-ffi" && !admitsPackages)', "if (false)"],
    ],
    test: review,
  },
  {
    check: "F7-04: a review refuses a graph that no approval could admit",
    file: packages,
    edits: [["if (first != null) throw new RegistrationError(first);", ""]],
    test: review,
  },
  {
    check: "F7-04: a review names the version of an SDK and no range",
    file: approval,
    edits: [
      ["version: inputs.version,", 'versions: { atLeast: "1", below: "2" },'],
    ],
    test: review,
  },
  {
    check: "F7-04: a review lists the wrappers on the way to a binding",
    file: packages,
    edits: [["paths.add(wrapper.instancePath);", ""]],
    test: review,
  },
  {
    check: "F7-04: a review refuses a definition that no build can use",
    file: preview,
    edits: [
      [
        "checkDefinitions(archived, sdk);\n  return listing;",
        "return listing;",
      ],
    ],
    test: review,
  },
  {
    check: "F7-04: a review refuses records that no file could hold",
    file: approval,
    edits: [['if (held.kind === "refused") return held;', ""]],
    test: review,
  },
  {
    check: "F7-04: an approval that the build did not use is named",
    file: cli,
    edits: [
      [
        "for (const note of user?.approval?.unused ?? []) " +
          "reportNote?.(note);",
        "",
      ],
    ],
    test: "a build names an approval that it does not use",
  },
];

const originals = new Map(
  [graph, packages, preview, cli, approval].map((path) => [
    path,
    readFileSync(path, "utf8"),
  ]),
);

function restore(): void {
  for (const [path, text] of originals) writeFileSync(path, text);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    restore();
    process.exit(130);
  });
}

function runTests(files: readonly string[]) {
  return spawnSync(
    process.execPath,
    ["--test", "--test-concurrency=1", "--test-reporter=tap", ...files],
    { encoding: "utf8", maxBuffer: 1 << 28, timeout: 900_000 },
  );
}

/** The names of the tests of some files that fail in the current tree. */
function failures(files: readonly string[]): readonly string[] {
  const run = runTests(files);
  // A run that was stopped names no test, so its mutation counts as one
  // that survived.
  if (run.error != null || run.signal != null) return [];
  return Array.from(
    run.stdout.matchAll(/^\s*not ok \d+ - (.+)$/gmu),
    ([, name]) => name!,
  ).filter((name) => !files.includes(name));
}

for (const files of [packageTests, nativeTests]) {
  // The status also covers a file that does not load, as in a tree whose
  // packages are not built. It names no test, so every mutation would
  // seem to survive.
  const baseline = runTests(files);
  if (baseline.status !== 0) {
    console.error(`The unmodified tests of ${files} fail:\n`, baseline.stdout);
    process.exit(1);
  }
}

let exitStatus = 0;
console.log("| Check removed | Test that failed | Failed |");
console.log("| --- | --- | --- |");
try {
  const only = process.argv[2] ?? "";
  for (const mutation of mutations) {
    if (!mutation.check.includes(only)) continue;
    let text = originals.get(mutation.file)!;
    let applies = true;
    for (const [find, replace] of mutation.edits) {
      if (text.split(find).length !== 2) applies = false;
      // A function, so that no `$` in the replacement is read as a pattern.
      text = text.replace(find, () => replace);
    }
    if (!applies) {
      console.log(`| ${mutation.check} | **does not apply** | |`);
      exitStatus = 1;
      continue;
    }
    writeFileSync(mutation.file, text);
    const failed = failures(
      mutation.file === graph ? packageTests : nativeTests,
    );
    restore();
    const named = failed.find((name) => name.includes(mutation.test));
    if ((named == null) !== (mutation.survives != null)) exitStatus = 1;
    const outcome =
      named != null
        ? `“${named}”`
        : mutation.survives == null
          ? "**survived**"
          : `None. ${mutation.survives}`;
    console.log(`| ${mutation.check} | ${outcome} | ${failed.length} |`);
  }
} finally {
  restore();
}
process.exit(exitStatus);
