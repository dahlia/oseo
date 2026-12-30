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
 * The mutation check of F7-02. Each mutation removes or weakens one check
 * in packages/cli/src/ffi-approval.ts, or one check of the composition in
 * tests/user-ffi-approval.test.ts. The package tests in
 * packages/cli/tests/ffi-approval.test.ts must then fail in the test named
 * for that check. A mutation that also names a native test must fail that
 * test in tests/user-ffi-approval.test.ts as well, where the same check
 * stops a composed build.
 *
 * The script edits those two files in place, one mutation at a time, and
 * writes the originals back after every run and when it is interrupted. Run
 * it from the repository root on a tree where both are committed, so
 * `git checkout` can recover it whatever happens:
 *
 *     node docs/evidence/ffi-rollout/f7-02/mutations.ts
 *
 * An argument limits the run to the checks whose names contain it.
 *
 * It prints one Markdown table row per mutation: the test named for the
 * check, what that test's first failed assertion saw, how many package
 * tests failed, and the native test that failed. It exits with status 1 if
 * the unmodified tests fail, a mutation no longer applies, or a mutation
 * leaves a named test passing.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const source = "packages/cli/src/ffi-approval.ts";
const packageTests = "packages/cli/tests/ffi-approval.test.ts";
const nativeTests = "tests/user-ffi-approval.test.ts";

interface Mutation {
  /** The check that the mutation removes or weakens. */
  readonly check: string;
  /** Text that occurs exactly once in the source file. */
  readonly find: string;
  readonly replace: string;
  /** Part of the name of a package test that must fail. */
  readonly test: string;
  /** Part of the name of a native test that must fail too. */
  readonly native?: string;
}

const never = "if (false) {";
const builds = "each change stops the build";
const range = "reused inside the approved range only";
const cross = "links for that target";

/** Remove one rule from the check of an observation's own values. */
function unspelled(
  what: string,
  find: string,
  replace: string,
  test: string,
): Mutation {
  return {
    check: "Observation " + what,
    find,
    replace,
    test: `an observation with ${test.replace(/^with /u, "")} is refused`,
  };
}

/** Remove one `...changed(...)` line from the comparison of a binding. */
function field(
  check: string,
  name: string,
  from: string,
  test: string,
  native?: string,
): Mutation {
  const key = name === "symbolVersion" ? name : name.split(".").at(-1)!;
  return {
    check,
    find: `...changed("${name}", ${from}.${key}, observed.${key}),`,
    replace: "",
    test,
    ...(native != null && { native }),
  };
}

const mutations: readonly Mutation[] = [
  {
    check: "File larger than the limit",
    find: "if (bytes.length > ffiApprovalSizeLimit) {",
    replace: never,
    test: "larger than the limit",
  },
  {
    check: "Byte outside printable ASCII",
    find: "else if (byte < 0x20 || byte > 0x7e) {",
    replace: "else if (false) {",
    test: "with a tab is refused",
  },
  {
    check: "Byte above printable ASCII",
    find: "else if (byte < 0x20 || byte > 0x7e) {",
    replace: "else if (byte < 0x20) {",
    test: "a DEL byte",
  },
  {
    check: "Control byte other than a line feed",
    find: "else if (byte < 0x20 || byte > 0x7e) {",
    replace: "else if (byte > 0x7e) {",
    test: "a carriage return",
  },
  {
    check: "String that runs past its line",
    find: 'if (character === undefined || character === "\\n")',
    replace: "if (character === undefined)",
    test: "a string across two lines",
  },
  {
    check: "Unknown escape in a string",
    find: 'if (plain == null) this.#fail("A string has an unknown escape.");',
    replace: "",
    test: "an unknown escape",
  },
  {
    check: "`\\u` escape without four digits",
    find: "if (!/^[0-9A-Fa-f]{4}$/u.test(digits))",
    replace: "if (false)",
    test: "with a short",
  },
  {
    check: "Nesting deeper than the limit",
    find: "if (depth > depthLimit)",
    replace: "if (false)",
    test: "deep nesting",
  },
  {
    check: "Duplicate key in one object",
    find: "if (entries.has(key)) {",
    replace: never,
    test: "a duplicate key",
  },
  {
    check: "Text after the JSON value",
    find: "if (this.#index < this.#text.length)",
    replace: "if (false)",
    test: "text after the value",
  },
  {
    check: "File that is not an object",
    find: "if (!(root.value instanceof Map))",
    replace: "if (false)",
    test: "another format version",
  },
  {
    check: "File without a format version",
    find: "if (version == null) {",
    replace: never,
    test: "another format version",
  },
  {
    check: "Unknown format version",
    find: "if (version.value !== ffiApprovalFormatVersion) {",
    replace: never,
    test: "another format version",
  },
  {
    check: "Format version in another spelling of the number",
    find: "String(value) === digits ? value : Number.NaN",
    replace: "value",
    test: "another format version",
  },
  {
    check: "Unknown field",
    find: "if (!keys.includes(key)) {",
    replace: never,
    test: "unknown field in a binding",
  },
  {
    check: "Missing field",
    find: "if (!value.has(key)) {",
    replace: never,
    test: "without instancePath",
  },
  {
    check: "Value that is not a string",
    find: "if (!isText(node.value))",
    replace: "if (false)",
    test: "a name that is a number",
  },
  {
    check: "Value outside its grammar",
    find: "if (!pattern.test(value))",
    replace: "if (false)",
    test: "a binding name with a dot",
  },
  {
    check: "Value that is not an array",
    find: "if (!Array.isArray(node.value))",
    replace: "if (false)",
    test: "packages that are an object",
  },
  {
    check: "Record, binding or entry listed twice",
    find: "if (order === 0) {",
    replace: never,
    test: "two entries for one binding",
  },
  {
    check: "Records, bindings or entries out of order",
    find: "if (order > 0) {",
    replace: never,
    test: "package records out of order",
  },
  {
    check: "Order by code point",
    find:
      "  const a = Array.from(left, (c) => c.codePointAt(0)!);\n" +
      "  const b = Array.from(right, (c) => c.codePointAt(0)!);",
    replace:
      "  const a = Array.from(left.split(''), (c) => c.charCodeAt(0));\n" +
      "  const b = Array.from(right.split(''), (c) => c.charCodeAt(0));",
    test: "ordered by code point",
  },
  {
    check: "Native inputs on a system binding",
    find: "if (node.value !== null)",
    replace: "if (false)",
    test: "native inputs for a system binding",
  },
  {
    check: "SDK binding without native inputs",
    find:
      "if (!(node.value instanceof Map))\n" +
      '    invalid(node, "The native inputs',
    replace: 'if (false)\n    invalid(node, "The native inputs',
    test: "no native inputs for an SDK binding",
  },
  {
    check: "Native inputs without an owner",
    find: "if (owner == null) {",
    replace: never,
    test: "a file without owner",
  },
  {
    check: "SDK directory that is not package-relative",
    find: "if (!isPackageDirectory(directory)) {",
    replace: never,
    test: "an absolute SDK directory",
  },
  {
    check: "SDK directory that is the package itself",
    find: "    path.length > 2 &&\n",
    replace: "",
    test: "an SDK directory that is the package",
  },
  {
    check: "Archive listed twice",
    find: "if (seen.has(file.name)) {",
    replace: never,
    test: "an archive listed twice",
  },
  {
    check: "Unknown owner of native inputs",
    find: 'if (owner.value !== "project")',
    replace: "if (false)",
    test: "an unknown owner",
  },
  {
    check: "Overlong SDK name",
    find: "if (name.length > 214)",
    replace: "if (false)",
    test: "an overlong SDK name",
  },
  {
    check: "Version range that holds no version",
    find: "if (compareVersions(atLeast, below) >= 0) {",
    replace: never,
    test: "holds no version",
  },
  {
    check: "Version range whose two ends are equal",
    find: "if (compareVersions(atLeast, below) >= 0) {",
    replace: "if (compareVersions(atLeast, below) > 0) {",
    test: "holds no version",
  },
  {
    check: "Provider that is not an object",
    find:
      "if (!(node.value instanceof Map))\n" +
      '    invalid(node, "The provider is not an object.");',
    replace: "",
    test: "a provider that is a string",
  },
  {
    check: "Provider without a kind",
    find: "if (kind == null) {",
    replace: never,
    test: "without provider kind",
  },
  {
    check: "Provider kind other than system or SDK",
    find: 'if (kind.value !== "sdk")',
    replace: "if (false)",
    test: "a bundled provider",
  },
  {
    check: "Declaration that is no `oseo.ffi` entry",
    find: "if (!isDeclarationPath(declaration)) {",
    replace: never,
    test: "a declaration with no leading ./",
  },
  {
    check: "Overlong declaration path",
    find: "if (path.length > declarationPathLimit) return false;",
    replace: "",
    test: "a declaration with an overlong path",
  },
  {
    check: "Target outside the closed set",
    find: "if (target == null) {",
    replace: never,
    test: "a target for all targets",
  },
  {
    check: "Link kind other than dynamic or static",
    find: 'if (link.value !== "dynamic" && link.value !== "static")',
    replace: "if (false)",
    test: "a link kind other than the two",
  },
  {
    check: "Wrapper that is no instance path",
    find: "if (path.length > 4096 || !isCanonicalPackageInstancePath(path)) {",
    replace: never,
    test: "an absolute wrapper path",
  },
  {
    check: "Stored identity that no build can observe",
    find: "if (problem != null) {",
    replace: never,
    test: "a package record with an absolute path",
  },
  {
    check: "Overlong instance path",
    find: "identity.instancePath.length > 4096",
    replace: "false",
    test: "a package record with an overlong path",
  },
  {
    check: "Two paths that differ in case or Unicode form",
    find: "if (other != null) {",
    replace: never,
    test: "a reader could confuse",
  },
  {
    check: "Unicode form in the comparison of two paths",
    find:
      'return caseless(caseless(path.normalize("NFD")).normalize("NFKD"))' +
      '.normalize(\n    "NFKD",\n  );',
    replace: "return path.toLowerCase();",
    test: "a reader could confuse",
  },
  {
    check: "Capital sharp s in the comparison of two paths",
    find: 'caseless(caseless(path.normalize("NFD")).normalize("NFKD"))',
    replace: 'caseless(path.normalize("NFD")).normalize("NFKD")',
    test: "a reader could confuse",
  },
  {
    check: "Order of marks in the comparison of two paths",
    find: 'caseless(path.normalize("NFD"))',
    replace: 'caseless(path.normalize("NFKC"))',
    test: "a reader could confuse",
  },
  {
    check: "Package listed as its own wrapper",
    find: "if (wrapper === entry.instancePath) {",
    replace: never,
    test: "a wrapper must be another recorded package",
  },
  {
    check: "Wrapper without a package record",
    find: "if (!recorded.has(wrapper)) {",
    replace: never,
    test: "a wrapper must be another recorded package",
  },
  {
    check: "Record that owns and wraps nothing",
    find:
      "if (entry.bindings.length === 0 && " +
      "!wrapping.has(entry.instancePath)) {",
    replace: never,
    test: "a record that approves nothing",
  },
  {
    check: "Text that is not in the canonical form",
    find: "if (canonical[index] !== written[index]) {",
    replace: never,
    test: "on one line is not canonical",
  },
  {
    check: "One spelling for an escape",
    find: 'return "\\\\u" + unit.toString(16).padStart(4, "0");',
    replace:
      'return "\\\\u" + unit.toString(16).toUpperCase().padStart(4, "0");',
    test: "an escape has one spelling",
  },
  {
    check: "Approval file outside the project",
    find:
      "if (!isCanonicalPackageInstancePath(filePath) || " +
      'parts[0] === "..") {',
    replace: never,
    test: "inside the project and outside its packages",
  },
  {
    check: "Approval file inside an approved package",
    find: "if (root.every((part, index) => part === parts[index])) {",
    replace: never,
    test: "inside the project and outside its packages",
    native: builds,
  },
  {
    check: "Comparison of whole path segments",
    find: "if (root.every((part, index) => part === parts[index])) {",
    replace: "if (filePath.startsWith(entry.instancePath)) {",
    test: "inside the project and outside its packages",
  },
  {
    check: "Declaration that the manifest does not list",
    find:
      "if (!instance.declarations.some(" +
      "(d) => d.path === source.declaration)) {",
    replace: never,
    test: "the manifest does not list",
  },
  {
    check: "Binding or symbol name outside the format",
    find:
      "if (!bindingName.test(binding.name) || " +
      "!symbolName.test(binding.symbol)) {",
    replace: never,
    test: "a binding that an approval cannot spell",
  },
  {
    check: "System library name outside the format",
    find: "!fileName.test(library) ||",
    replace: "false ||",
    test: "a provider that an approval cannot spell",
  },
  {
    check: "Archive name outside the format",
    find: "!archiveName.test(definition.archive) ||",
    replace: "false ||",
    test: "a provider that an approval cannot spell",
  },
  {
    check: "Archive member name outside the format",
    find: "!fileName.test(definition.member) ||",
    replace: "false ||",
    test: "a provider that an approval cannot spell",
  },
  {
    check: "Deployment dependency outside the format",
    find: "sdk.deploymentDependencies.some((name) => !fileName.test(name)) ||",
    replace: "false ||",
    test: "a provider that an approval cannot spell",
  },
  {
    check: "SDK file digest outside the format",
    find:
      "[...sdk.headers, ...sdk.archives].some(" +
      "(f) => !sha256Digest.test(f.sha256))",
    replace: "false",
    test: "a provider that an approval cannot spell",
  },
  {
    check: "SDK for another target",
    find: "if (sdk.target !== target.name) {",
    replace: never,
    test: "an SDK for another target",
  },
  {
    check: "Symbol with more than one definition",
    find: "definitions.length !== 1 ||",
    replace: "false ||",
    test: "without exactly one usable definition",
  },
  {
    check: "Symbol whose definition is not strong",
    find: 'definition?.binding !== "strong" ||',
    replace: "definition == null ||",
    test: "without exactly one usable definition",
  },
  {
    check: "Symbol whose definition is hidden",
    find: "definition.hidden ||",
    replace: "false ||",
    test: "without exactly one usable definition",
  },
  {
    check: "Symbol that only a versioned reference reaches",
    find: "definition.versionedOnly\n",
    replace: "false\n",
    test: "without exactly one usable definition",
  },
  {
    check: "SDK directory that cannot be placed",
    find: 'if (place.kind === "unknown") {',
    replace: never,
    test: "must be covered by the content digest",
  },
  {
    check: "SDK inside the package taken for one of the project",
    find: 'return { kind: "inside", directory: "./" + parts.join("/") };',
    replace: 'return { kind: "outside" };',
    test: "must be covered by the content digest",
    native: builds,
  },
  {
    check: "SDK ID without a version",
    find: "if (label == null) {",
    replace: never,
    test: "needs a name and a version",
    native: range,
  },
  {
    check: "Version taken after the last hyphen",
    find: 'const at = id.lastIndexOf("-");',
    replace: 'const at = id.indexOf("-");',
    test: "needs a name and a version",
  },
  {
    check: "SDK version that no range can end above",
    find: "sdkVersion.test(version) && version !== greatestVersion",
    replace: "sdkVersion.test(version)",
    test: "needs a name and a version",
  },
  {
    check: "Grammar of an SDK version",
    find: "sdkName.test(name) && isSdkVersion(version)",
    replace: "sdkName.test(name)",
    test: "needs a name and a version",
  },
  {
    check: "File of the package SDK that the snapshot does not list",
    find: "covered.length !== files.length ||",
    replace: "false ||",
    test: "must be covered by the content digest",
  },
  {
    check: "Bytes of the package SDK that the identity does not cover",
    find: 'instance.files.get(prefix + file.name) !== "sha256:" + file.sha256,',
    replace: "false,",
    test: "must be covered by the content digest",
  },
  {
    check: "Approval copied from another instance",
    find: "(candidate) => candidate.instancePath === observed.instancePath,",
    replace:
      "(candidate) => candidate.name === observed.name && " +
      "candidate.version === observed.version && " +
      "candidate.contentDigest === observed.contentDigest,",
    test: "copied from another instance",
    native: builds,
  },
  {
    check: "Copied approval told apart from none",
    find: "if (elsewhere.length > 0) {",
    replace: never,
    test: "copied from another instance",
    native: builds,
  },
  {
    check: "Bound on the paths that one message lists",
    find: ".slice(0, pathListLimit)",
    replace: ".slice(0)",
    test: "copied from another instance",
  },
  {
    check: "Changed package content, name or version",
    find: "differences: identityChanged(entry, observed),",
    replace: "differences: [],",
    test: "a change to package content names contentDigest",
    native: builds,
  },
  {
    check: "Observed content digest kept out of the message",
    find:
      '? { field, text: "contentDigest differs from the approved ' +
      'content" }',
    replace: "? changed(field, approved[field], observed[field])[0]!",
    test: "a change to package content names contentDigest",
    native: builds,
  },
  {
    check: "Target as part of what an entry approves",
    find:
      "return `${binding.declaration}\\n${binding.binding}\\n" +
      "${binding.target}`;",
    replace: "return `${binding.declaration}\\n${binding.binding}`;",
    test: "an approval for one target covers no other target",
    native: cross,
  },
  {
    check: "Changed provider kind",
    find: 'return changed("provider.kind", approved.kind, observed.kind);',
    replace: "return [];",
    test: "a change to the provider kind names provider.kind",
  },
  {
    check: "Changed system library",
    find:
      'return changed("provider.library", approved.library, ' +
      "observed.library);",
    replace: "return [];",
    test: "a change to the system library names provider.library",
  },
  field(
    "Changed archive",
    "provider.archive",
    "approved",
    "a change to the archive names provider.archive",
    builds,
  ),
  field(
    "Changed archive member",
    "provider.member",
    "approved",
    "a change to the archive member names provider.member",
    range,
  ),
  field(
    "Changed link kind",
    "linkKind",
    "binding",
    "a change to the link kind names linkKind",
    builds,
  ),
  field(
    "Changed link symbol",
    "symbol",
    "binding",
    "a change to the link symbol names symbol",
    builds,
  ),
  field(
    "Changed symbol version",
    "symbolVersion",
    "binding",
    "a change to the symbol version names symbolVersion",
    range,
  ),
  {
    check: "Changed native inputs",
    find: "...inputsChanged(binding.nativeInputs, observed.nativeInputs),",
    replace: "",
    test: "a change to the SDK directory names nativeInputs.directory",
    native: builds,
  },
  {
    check: "Native inputs that appear or are gone",
    find: "return approved === null && observed === null\n",
    replace: "return true\n",
    test: "native inputs that are gone",
  },
  {
    check: "Changed owner of the native inputs",
    find: '...changed("nativeInputs.owner", approved.owner, observed.owner),',
    replace: "",
    test: "a change to the owner of the native inputs names",
  },
  {
    check: "Changed dependencies beside a changed owner",
    find: "observed.owner),\n    ...dependencyChange,\n  ];",
    replace: "observed.owner),\n  ];",
    test: "one refusal names every field",
  },
  {
    check: "Entry compared when the instance changed",
    find: "      ...found.differences,\n      ...differences,\n",
    replace: "      ...found.differences,\n",
    test: "one refusal names every field",
  },
  {
    check: "Place of a missing entry in a message",
    find:
      '? "for the binding"\n        : field === "binding"\n' +
      '          ? "for the declaration"\n          : "of the package";',
    replace: '? "of the package"\n        : "of the package";',
    test: "named where it is missing",
  },
  {
    check: "Missing entry named with a changed instance",
    find:
      "    if (found.differences.length > 0) {\n" +
      "      // A changed instance is named first",
    replace: "    if (false) {\n      // A changed instance is named first",
    test: "one refusal names every field",
  },
  {
    check: "Wrapper whose identity changed",
    find:
      "  if (found.differences.length > 0) {\n" +
      '    return differing("wrapper-changed"',
    replace: '  if (false) {\n    return differing("wrapper-changed"',
    test: "a wrapper needs its own record",
  },
  {
    check: "Bound on the names of one list in a message",
    find: 'quote(names.slice(0, listLimit).join(", ")) +',
    replace: 'quote(names.join(", ")) +',
    test: "cannot mislead a reader",
  },
  {
    check: "Changed SDK directory",
    find:
      "...changed(\n" +
      '        "nativeInputs.directory",\n' +
      "        approved.directory,\n" +
      "        observed.directory,\n" +
      "      ),",
    replace: "",
    test: "a change to the SDK directory names nativeInputs.directory",
    native: builds,
  },
  {
    check: "Changed headers",
    find:
      "...filesChanged(\n" +
      '        "nativeInputs.headers",\n' +
      "        approved.headers,\n" +
      "        observed.headers,\n" +
      "      ),",
    replace: "",
    test: "a change to the bytes of a header names nativeInputs.headers",
    native: builds,
  },
  {
    check: "Changed archives",
    find:
      "...filesChanged(\n" +
      '        "nativeInputs.archives",\n' +
      "        approved.archives,\n" +
      "        observed.archives,\n" +
      "      ),",
    replace: "",
    test: "a change to the bytes of an archive names nativeInputs.archives",
    native: builds,
  },
  {
    check: "Number of SDK files",
    find: "approved.length !== observed.length ||",
    replace: "false ||",
    test: "a change to a dropped archive names nativeInputs.archives",
  },
  {
    check: "Names of SDK files",
    find: "approved.some((file, index) => file.name !== observed[index]!.name)",
    replace: "false",
    test: "the name of a header with the same bytes",
  },
  {
    check: "Bytes of SDK files",
    find: "(file, index) => file.sha256 !== observed[index]!.sha256,",
    replace: "() => false,",
    test: "a change to the bytes of a header names nativeInputs.headers",
    native: builds,
  },
  field(
    "Changed SDK name",
    "nativeInputs.sdk",
    "approved",
    "a change to the SDK name names nativeInputs.sdk",
    range,
  ),
  {
    check: "SDK update below the range",
    find: "compareVersions(observed.version, atLeast) >= 0 &&",
    replace: "",
    test: "an SDK version below the range",
    native: range,
  },
  {
    check: "SDK update outside the range",
    find: "compareVersions(observed.version, below) < 0;",
    replace: "true;",
    test: "an SDK version above the range names",
    native: range,
  },
  {
    check: "End of the range is outside it",
    find: "compareVersions(observed.version, below) < 0;",
    replace: "compareVersions(observed.version, below) <= 0;",
    test: "an SDK version at the end of the range",
  },
  {
    check: "Version components compared as numbers",
    find:
      "for (let index = 0; index < 4; index++) {\n" +
      "    if (a[index] !== b[index]) return a[index]! - b[index]!;",
    replace:
      "for (let index = 0; index < 4; index++) {\n" +
      "    if (a[index] !== b[index])\n" +
      "      return String(a[index]) < String(b[index]) ? -1 : 1;",
    test: "above the range by number, not by text",
    native: range,
  },
  {
    check: "Number of deployment dependencies",
    find: "wanted.length === found.length &&",
    replace: "",
    test: "the deployment dependencies of a package SDK",
  },
  {
    check: "Names of deployment dependencies",
    find: "wanted.every((name, index) => name === found[index])",
    replace: "true",
    test: "a replaced deployment dependency",
  },
  {
    check: "Wrapper whose binding is refused",
    find: 'if (granted.kind === "refused") return granted;',
    replace: "",
    test: "a wrapper needs its own record",
  },
  {
    check: "Wrapper without a matching record",
    find: 'if (found.kind === "refused") {',
    replace: never,
    test: "a wrapper needs its own record",
  },
  {
    check: "Wrapper that the binding does not list",
    find: "if (!granted.binding.wrappers.includes(entry.instancePath)) {",
    replace: never,
    test: "a wrapper needs its own record",
  },
  {
    check: "Linked symbol other than the approved one",
    find: 'if (linked.symbol !== binding.symbol) return ["symbol"];',
    replace: "",
    test: "the linked provider is compared",
  },
  {
    check: "System binding linked from an SDK",
    find: 'if (linked.kind !== "system") return ["provider.kind"];',
    replace: "",
    test: "the linked provider is compared",
  },
  {
    check: "SDK binding linked from elsewhere",
    find: 'if (linked.kind !== "sdk") return ["provider.kind"];',
    replace: "",
    test: "the linked provider is compared",
  },
  {
    check: "Linked from another archive member",
    find: "...(linked.member === approved.member ? [] : ",
    replace: "...(true ? [] : ",
    test: "the linked provider is compared",
  },
  {
    check: "Linked with another symbol version",
    find: "...((linked.version ?? null) === binding.symbolVersion",
    replace: "...(true",
    test: "the linked provider is compared",
  },
  {
    check: "Unused approval reported",
    find: "binding.target === target && !used.has(grantKey(entry, binding)),",
    replace: "false,",
    test: "no build used is reported",
    native: builds,
  },
  {
    check: "Character outside printable ASCII in a message",
    find: "unit < 0x20 || unit > 0x7e\n        ? escapeUnit(unit)",
    replace: "false\n        ? escapeUnit(unit)",
    test: "cannot mislead a reader",
  },
  {
    check: "Quotation mark or backslash in a quoted value",
    find: ": unit === 0x22 || unit === 0x5c",
    replace: ": false",
    test: "cannot mislead a reader",
  },
  {
    check: "Overlong value in a message",
    find: "return value.length > quoteLimit",
    replace: "return false",
    test: "cannot mislead a reader",
  },
  {
    check: "Version in a range with a trailing zero component",
    find: 'if (text(range.get(end)!, "The SDK version").endsWith(".0")) {',
    replace: never,
    test: "has one spelling",
  },
  {
    check: "SDK directory that a record cannot name",
    find: "    !isPackageDirectory(directory) ||\n",
    replace: "",
    test: "must be covered by the content digest",
  },
  {
    check: "Snapshot that a record cannot hold",
    find:
      'return unspellable(unspellableField(observed), "observation") ?? ' +
      "observed;",
    replace: "return observed;",
    test: "a snapshot that a record cannot hold",
  },
  {
    check: "Observation checked before it is compared",
    find:
      "  const malformed = unspellable(unspellableField(observed), " +
      '"observation");\n  if (malformed != null) return malformed;\n',
    replace: "",
    test: "native inputs without a field",
  },
  {
    check: "Wrapper's identity checked before it is compared",
    find: 'unspellable(unspellableIdentity(wrapper), "wrapper");',
    replace: "undefined;",
    test: "a wrapper's identity is held",
  },
  unspelled(
    "of another kind",
    'if (!isObject(observed) || observed.kind !== "observed") return "kind";',
    'if (!isObject(observed)) return "kind";',
    "with another kind",
  ),
  unspelled(
    "whose identity has a value of another type",
    "!identityNames.every((field) => isString(identity[field]))",
    "false",
    "a name that is no string",
  ),
  unspelled(
    "with an instance path beyond the limit",
    "(field) => identity[field].length > instancePathLimit,",
    "() => false,",
    "an instance path beyond the limit",
  ),
  unspelled(
    "with an identity that no build can observe",
    "  const problem = storedPackageFfiIdentityProblem(identity)?.reason;",
    "  const problem = undefined;",
    "an instance path with a parent component inside",
  ),
  unspelled(
    "with a declaration that is no `oseo.ffi` entry",
    "    !isDeclarationPath(observed.declaration)\n  )\n    return " +
      '"declaration";',
    '    false\n  )\n    return "declaration";',
    "a declaration outside the package",
  ),
  unspelled(
    "with a declaration that is no string",
    "    !isString(observed.declaration) ||\n",
    "",
    "a declaration that is absent",
  ),
  unspelled(
    "with a binding name outside the format",
    'if (!isNamed(observed.binding, bindingName)) return "binding";',
    "",
    "a binding name with a space",
  ),
  unspelled(
    "with a target outside the closed set",
    "if (!targets.some((name) => name === observed.target)) return " +
      '"target";',
    "",
    "a target that is no target",
  ),
  unspelled(
    "without a provider",
    'if (!isObject(source)) return "provider";',
    "",
    "with no provider",
  ),
  unspelled(
    "with a provider of another kind",
    'if (source.kind !== "sdk") return "provider.kind";',
    "",
    "a provider of another kind",
  ),
  unspelled(
    "with a library name outside the format",
    "return isNamed(source.library, fileName) ? undefined : " +
      '"provider.library";',
    "return undefined;",
    "a library with a directory",
  ),
  unspelled(
    "with an archive name outside the format",
    'if (!isNamed(source.archive, archiveName)) return "provider.archive";',
    "",
    "an archive of another suffix",
  ),
  unspelled(
    "with an archive member outside the format",
    "return isNamed(source.member, fileName) ? undefined : " +
      '"provider.member";',
    "return undefined;",
    "an archive member that is no string",
  ),
  unspelled(
    "with a link kind other than dynamic or static",
    'if (observed.linkKind !== "dynamic" && observed.linkKind !== ' +
      '"static")\n    return "linkKind";',
    "",
    "a link kind of another word",
  ),
  unspelled(
    "with a symbol outside the format",
    'if (!isNamed(observed.symbol, symbolName)) return "symbol";',
    "",
    "a symbol with a version suffix",
  ),
  unspelled(
    "with a symbol version outside the format",
    "    !isNamed(observed.symbolVersion, symbolVersionName)\n",
    "    false\n",
    "a symbol version with a space",
  ),
  unspelled(
    "whose native inputs are no object",
    'if (!isObject(inputs)) return "nativeInputs";',
    "",
    "native inputs that are absent",
  ),
  unspelled(
    "with a deployment dependency outside the format",
    "if (!isNames(inputs.deploymentDependencies, fileName))\n" +
      '    return "nativeInputs.deploymentDependencies";',
    "",
    "a dependency with a directory",
  ),
  unspelled(
    "with native inputs of an unknown owner",
    'if (inputs.owner !== "project") return "nativeInputs.owner";',
    "",
    "native inputs of another owner",
  ),
  unspelled(
    "with an SDK directory that a record cannot name",
    "if (!isString(inputs.directory) || " +
      "!isPackageDirectory(inputs.directory))\n" +
      '      return "nativeInputs.directory";',
    "",
    "an SDK directory with an escape",
  ),
  unspelled(
    "with an SDK directory that is no string",
    "!isString(inputs.directory) || ",
    "",
    "an SDK directory that is absent",
  ),
  unspelled(
    "with an SDK directory too long to be joined",
    "    path.length <= declarationPathLimit &&\n",
    "",
    "an SDK directory of the longest length",
  ),
  unspelled(
    "with a hole in a list of files",
    "    if (!isObject(file)) return false;\n",
    "",
    "a hole in the headers",
  ),
  unspelled(
    "with a dependency twice or out of order",
    "if (last !== undefined && compareText(last, name) >= 0) return false;",
    "",
    "a dependency twice",
  ),
  unspelled(
    "with a list read past its first hole",
    "    if (!isNamed(name, pattern)) return false;\n",
    "    if (index in value && !isNamed(name, pattern)) return false;\n",
    "dependencies that are all holes",
  ),
  unspelled(
    "with a list of files read past its first hole",
    "    if (!isObject(file)) return false;\n",
    "    if (!(index in value)) continue;\n" +
      "    if (!isObject(file)) return false;\n",
    "headers that are all holes",
  ),
  unspelled(
    "with headers out of order",
    "!isAscending(fileNames(inputs.headers))",
    "false",
    "headers out of order",
  ),
  unspelled(
    "with an archive twice",
    "new Set(fileNames(inputs.archives)).size !== inputs.archives.length",
    "false",
    "an archive twice",
  ),
  unspelled(
    "with a header name outside the format",
    "!isFiles(inputs.headers, headerName) ||",
    "false ||",
    "a header that is no header",
  ),
  unspelled(
    "with an archive entry outside the format",
    "!isFiles(inputs.archives, archiveName) ||",
    "false ||",
    "an archive digest that is no digest",
  ),
  unspelled(
    "with a file digest outside the format",
    "!isNamed(name, pattern) || !isNamed(sha256, sha256Digest)",
    "!isNamed(name, pattern)",
    "an archive digest that is no digest",
  ),
  unspelled(
    "with a file name outside the format",
    "!isNamed(name, pattern) || !isNamed(sha256, sha256Digest)",
    "!isNamed(sha256, sha256Digest)",
    "a header that is no header",
  ),
  unspelled(
    "with an SDK name outside the format",
    "if (!isNamed(inputs.sdk, sdkName) || inputs.sdk.length > 214)\n" +
      '    return "nativeInputs.sdk";',
    "",
    "an SDK name with a space",
  ),
  unspelled(
    "with an overlong SDK name",
    "if (!isNamed(inputs.sdk, sdkName) || inputs.sdk.length > 214)",
    "if (!isNamed(inputs.sdk, sdkName))",
    "an SDK name beyond the limit",
  ),
  unspelled(
    "with an SDK version outside the format",
    "return isString(inputs.version) && isSdkVersion(inputs.version)",
    "return isString(inputs.version)",
    "an SDK version that is no version",
  ),
  unspelled(
    "with an SDK version that is no string",
    "return isString(inputs.version) && isSdkVersion(inputs.version)",
    "return isSdkVersion(inputs.version)",
    "an SDK version that is a number",
  ),
  {
    check: "Digest of the approval file",
    find:
      'return "sha256:" + createHash("sha256").update(bytes)' +
      '.digest("hex");',
    replace: 'return "sha256:" + "0".repeat(64) + bytes.length * 0;',
    test: "changed after it was read",
    native: builds,
  },
];

/**
 * One check of the composition in the native test. The test file itself
 * is changed, because the checks that stop a build between the approval
 * check and the first C tool belong to the caller and not to the module.
 */
interface CompositionMutation {
  readonly check: string;
  /** Text that occurs exactly once in the native test file. */
  readonly find: string;
  readonly replace: string;
  /** Part of the name of the native test that must fail. */
  readonly native: string;
}

const compositionMutations: readonly CompositionMutation[] = [
  {
    check: "Second read of the approval file",
    find:
      "if (ffiApprovalDigest((await approvalFile(app)).bytes) !== " +
      "approval.digest) {",
    replace: never,
    native: builds,
  },
  {
    check: "Second snapshot of the package",
    find:
      "packageFfiIdentityDifference(instance.identity, again.identity)" +
      ".length > 0",
    replace: "false",
    native: builds,
  },
  {
    check: "Verification of the SDK before the build",
    find: "    await prepared.verify();\n",
    replace: "",
    native: range,
  },
];

const original = readFileSync(source, "utf8");
const originalTests = readFileSync(nativeTests, "utf8");

function restore(): void {
  writeFileSync(source, original);
  writeFileSync(nativeTests, originalTests);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    restore();
    process.exit(1);
  });
}

interface Failure {
  readonly name: string;
  /** What the first failed assertion saw and what it expected. */
  readonly actual?: string;
  readonly expected?: string;
}

/** The tests of one file that fail in the current tree. */
function failures(file: string): readonly Failure[] {
  const run = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", file],
    { encoding: "utf8", maxBuffer: 1 << 28, timeout: 900_000 },
  );
  // A run that was stopped names no test, so its mutation counts as one
  // that survived.
  if (run.error != null || run.signal != null) {
    return [{ name: "(the test run did not finish)" }];
  }
  const blocks = run.stdout.matchAll(
    /^not ok \d+ - (.+)\n {2}---\n([\s\S]*?)\n {2}\.\.\.$/gmu,
  );
  return Array.from(blocks, ([, name, block]) => ({
    name: name!,
    actual: /^ {2}actual: '([^'\n]*)'$/mu.exec(block!)?.[1],
    expected: /^ {2}expected: '([^'\n]*)'$/mu.exec(block!)?.[1],
  }));
}

/** What the named test saw when its check was gone. */
function observed({ actual, expected }: Failure): string {
  if (actual == null || expected == null) return "Another value";
  if (expected === "refused") return "Admitted";
  return `\`${actual}\` instead of \`${expected}\``;
}

let exitStatus = 0;
for (const file of [packageTests, nativeTests]) {
  const baseline = failures(file);
  if (baseline.length > 0) {
    console.error(`The unmodified tests of ${file} fail:`, baseline);
    process.exit(1);
  }
}

console.log(
  "| Check removed | Test that failed | The test saw | Failed | " +
    "Native test that failed |",
);
console.log("| --- | --- | --- | --- | --- |");
try {
  const only = process.argv[2] ?? "";
  for (const mutation of mutations) {
    if (!mutation.check.includes(only)) continue;
    if (original.split(mutation.find).length !== 2) {
      console.log(`| ${mutation.check} | **does not apply** | | | |`);
      exitStatus = 1;
      continue;
    }
    // A function, so that no `$` in the replacement is read as a pattern.
    writeFileSync(
      source,
      original.replace(mutation.find, () => mutation.replace),
    );
    const failed = failures(packageTests);
    const native =
      mutation.native == null
        ? undefined
        : failures(nativeTests).find(({ name }) =>
            name.includes(mutation.native!),
          );
    restore();
    const named = failed.find(({ name }) => name.includes(mutation.test));
    if (named == null || (mutation.native != null && native == null)) {
      exitStatus = 1;
    }
    console.log(
      `| ${mutation.check} | ` +
        (named == null
          ? "**survived** | |"
          : `“${named.name}” | ${observed(named)} |`) +
        ` ${failed.length} | ` +
        (mutation.native == null
          ? ""
          : native == null
            ? "**survived**"
            : `“${native.name}”`) +
        " |",
    );
  }
  console.log("");
  console.log(
    "| Check removed from the composition | Native test that failed |",
  );
  console.log("| --- | --- |");
  for (const mutation of compositionMutations) {
    if (!mutation.check.includes(only)) continue;
    if (originalTests.split(mutation.find).length !== 2) {
      console.log(`| ${mutation.check} | **does not apply** |`);
      exitStatus = 1;
      continue;
    }
    writeFileSync(
      nativeTests,
      originalTests.replace(mutation.find, () => mutation.replace),
    );
    const native = failures(nativeTests).find(({ name }) =>
      name.includes(mutation.native),
    );
    restore();
    if (native == null) exitStatus = 1;
    console.log(
      `| ${mutation.check} | ` +
        (native == null ? "**survived**" : `“${native.name}”`) +
        " |",
    );
  }
} finally {
  restore();
}
process.exit(exitStatus);
