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
 * The mutation check of F7-01. Each mutation removes or weakens one check
 * in packages/host/src/package-ffi.ts, and tests/user-ffi-package.test.ts
 * must then fail in the test named for that check.
 *
 * The script edits the source file in place, one mutation at a time, and
 * writes the original back after every run and when it is interrupted. Run
 * it from the repository root on a tree where that file is committed, so
 * `git checkout` can recover it whatever happens:
 *
 *     node docs/evidence/ffi-rollout/f7-01/mutations.ts
 *
 * It prints one Markdown table row per mutation: the test named for the
 * check, what that test's first failed assertion saw, and how many tests
 * failed. It exits with status 1 if the unmodified tests fail, a mutation
 * no longer applies, or a mutation leaves its test passing.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const source = "packages/host/src/package-ffi.ts";
const tests = "tests/user-ffi-package.test.ts";

interface Mutation {
  /** The check that the mutation removes or weakens. */
  readonly check: string;
  /** Text that occurs exactly once in the source file. */
  readonly find: string;
  readonly replace: string;
  /** Part of the name of a test that must fail. */
  readonly test: string;
}

const never = "if (false)";
const fatal = '"utf-8", { fatal: true, ignoreBOM: true }';

const mutations: readonly Mutation[] = [
  {
    check: "Entry with a control or invisible character",
    find: 'if (hasMisleadingText(path) || path.includes("\\uFFFD"))',
    replace: never,
    test: "bidirectional control",
  },
  {
    check: "Entry with a backslash",
    find: 'if (path.includes("\\\\"))',
    replace: never,
    test: "a backslash",
  },
  {
    check: "Entry that does not begin with `./`",
    find: 'if (!path.startsWith("./"))',
    replace: never,
    test: "an absolute, bare, parent or URL path",
  },
  {
    check: "Entry with a percent sign",
    find: 'if (path.includes("%"))',
    replace: never,
    test: "an encoded separator",
  },
  {
    check: "Entry with a query",
    find: 'if (path.includes("?"))',
    replace: never,
    test: "a query",
  },
  {
    check: "Entry with a fragment",
    find: 'if (path.includes("#"))',
    replace: never,
    test: "a fragment",
  },
  {
    check: "Entry with a pattern",
    find: 'if (path.includes("*"))',
    replace: never,
    test: "a pattern",
  },
  {
    check: "Entry with an empty segment",
    find: 'if (segments.includes(""))',
    replace: never,
    test: "an empty segment",
  },
  {
    check: "Entry with a dot segment",
    find: 'if (segments.some((part) => part === "." || part === ".."))',
    replace: never,
    test: "a dot segment",
  },
  {
    check: "Entry with a *node\\_modules* segment",
    find: 'if (segments.some((part) => fold(part) === "node_modules"))',
    replace: never,
    test: "a node_modules segment",
  },
  {
    check: "Unicode case variant of a *node\\_modules* segment",
    find: 'if (segments.some((part) => fold(part) === "node_modules"))',
    replace:
      'if (segments.some((part) => part.toLowerCase() === "node_modules"))',
    test: "a node_modules segment",
  },
  {
    check: "Entry with another suffix",
    find:
      "if (!file.endsWith(declarationSuffix) || " +
      "file === declarationSuffix)",
    replace: never,
    test: "another suffix",
  },
  {
    check: "Duplicate entry",
    find: "if (exact.has(entry))",
    replace: never,
    test: "a duplicate entry",
  },
  {
    check: "Case or Unicode variant of another entry",
    find: "if (folded.has(key))",
    replace: never,
    test: "a case or Unicode variant",
  },
  {
    check: "`oseo.ffi` that is not an array",
    find: "if (!Array.isArray(list))",
    replace: never,
    test: "a list or entry of another type",
  },
  {
    check: "Entry that is not a string",
    find: "if (!isText(entry))",
    replace: never,
    test: "a list or entry of another type",
  },
  {
    check: "`oseo` that is not an object",
    find: "if (!isObject(oseo))",
    replace: never,
    test: "a list or entry of another type",
  },
  {
    check: "Only `oseo.ffi` registers (mutation adds the `types` field)",
    find: 'const list = own(oseo, "ffi");',
    replace:
      'const list = own(oseo, "ffi") && ' +
      '[own(manifest, "types")].concat(own(oseo, "ffi")).filter(Boolean);',
    test: "only oseo.ffi registers a declaration",
  },
  {
    check: "Missing name",
    find: "if (!isText(name))",
    replace: never,
    test: "with no name",
  },
  {
    check: "Name outside the npm grammar",
    find: "return name.length <= 214 && packageName.test(name)",
    replace: "return true",
    test: "a name outside the npm grammar",
  },
  {
    check: "Missing version",
    find: "if (!isText(version))",
    replace: never,
    test: "with no version",
  },
  {
    check: "Version outside the semantic version grammar",
    find: "return version.length <= 256 && semanticVersion.test(version)",
    replace: "return true",
    test: "a version outside the semantic version grammar",
  },
  {
    check: "Manifest that is not a JSON object",
    find: "if (!isObject(manifest))",
    replace: never,
    test: "not a UTF-8 JSON object",
  },
  {
    check: "Object with the same key twice",
    find: "if (hasDuplicateKey(text))",
    replace: never,
    test: "a manifest with a duplicate key",
  },
  {
    check: "Same key in another spelling",
    find: "const key: Json = JSON.parse(text.slice(start, index + 1));",
    replace: "const key: Json = text.slice(start, index + 1);",
    test: "a manifest with a duplicate key",
  },
  {
    check: "Inherited manifest field",
    find: "return Object.hasOwn(object, key) ? object[key] : undefined;",
    replace: "return object[key];",
    test: "an inherited field",
  },
  {
    check: "Manifest decoded as strict UTF-8",
    find: 'text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);',
    replace: 'text = new TextDecoder("utf-8").decode(bytes);',
    test: "not a UTF-8 JSON object",
  },
  {
    check: "Manifest other than the resolved one",
    find: "if (manifestDigest !== request.manifestDigest)",
    replace: never,
    test: "a manifest other than the resolved one",
  },
  {
    check: "Package root without a manifest file",
    find: 'if (manifestEntry?.kind !== "file")',
    replace: never,
    test: "a manifest other than the resolved one",
  },
  {
    check: "Listed file that does not exist, or has another spelling",
    find:
      "if (entry == null) {\n      return refuse(\n" +
      '        "declaration-missing"',
    replace:
      'if (false) {\n      return refuse(\n        "declaration-missing"',
    test: "a listed file that does not exist",
  },
  {
    check: "Listed directory",
    find:
      'if (entry.kind !== "file") {\n      return refuse(\n' +
      '        "declaration-not-file"',
    replace:
      'if (false) {\n      return refuse(\n        "declaration-not-file"',
    test: "a listed directory",
  },
  {
    check: "Listed file that is not UTF-8",
    find: "const decoder = new TextDecoder(" + fatal + ");",
    replace: 'const decoder = new TextDecoder("utf-8", { ignoreBOM: true });',
    test: "a listed file that is not UTF-8",
  },
  {
    check: "Entry at the reserved module path",
    find: "if (occupant != null)",
    replace: never,
    test: "an entry at the reserved module path",
  },
  {
    check: "Case variant at the reserved module path",
    find: "const occupant = folded.get(fold(virtual));",
    replace: "const occupant = entries.get(virtual);",
    test: "an entry at the reserved module path",
  },
  {
    check: "Symbolic link in the listing",
    find: "if (status.isSymbolicLink()) {",
    replace: never + " {",
    test: "a listed link that leaves the package",
  },
  {
    check: "Linked directory (mutation follows links while listing)",
    find: "lstat: (path) => lstat(path, { bigint: true }),",
    replace:
      'lstat: (path) => import("node:fs/promises").then((fs) => ' +
      "fs.stat(path, { bigint: true })),",
    test: "a linked directory that leaves the package",
  },
  {
    check: "Link into a nested *node\\_modules* (same mutation)",
    find: "lstat: (path) => lstat(path, { bigint: true }),",
    replace:
      'lstat: (path) => import("node:fs/promises").then((fs) => ' +
      "fs.stat(path, { bigint: true })),",
    test: "a link that enters a nested node_modules",
  },
  {
    check: "Nested *node\\_modules* is pruned",
    find: 'if (container && name === "node_modules") continue;',
    replace: "",
    test: "the content digest follows the version 1 encoding",
  },
  {
    check: "Case variant of *node\\_modules*",
    find: 'if (container && fold(name) === "node_modules")',
    replace: never,
    test: "a case variant of node_modules",
  },
  {
    check: "Unicode case variant of *node\\_modules*",
    find: 'if (container && fold(name) === "node_modules")',
    replace: 'if (container && name.toLowerCase() === "node_modules")',
    test: "a case variant of node_modules",
  },
  {
    check: "Special file in the listing",
    find: "if (!status.isDirectory() && !status.isFile())",
    replace: never,
    test: "a special file is refused",
  },
  {
    check: "File name that a snapshot cannot spell",
    find: "if (!name.isWellFormed() || /[\\\\/\\uFFFD]/u.test(name))",
    replace: never,
    test: "a file name that a snapshot cannot spell",
  },
  {
    check: "File that becomes a link after listing (`O_NOFOLLOW`)",
    find: "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK",
    replace: "constants.O_RDONLY | constants.O_NONBLOCK",
    test: "a file that becomes a link after listing",
  },
  {
    check: "File that becomes a pipe after listing",
    find: "if (!before.isFile())",
    replace: never,
    test: "a file that becomes a pipe after listing",
  },
  {
    check: "File replaced or edited after listing",
    find:
      "before.dev !== listed.dev ||\n" +
      "    before.ino !== listed.ino ||\n" +
      "    before.size !== listed.size ||\n" +
      "    before.mtimeNs !== listed.mtimeNs ||\n" +
      "    before.ctimeNs !== listed.ctimeNs",
    replace: "false",
    test: "a file replaced or edited after listing",
  },
  {
    check: "File whose close fails",
    find: "await file.close();\n  } catch {",
    replace: "await file.close().catch(() => {});\n  } catch {",
    test: "a file that cannot be closed",
  },
  {
    check: "Listed file's `dev` against the open file",
    find: "before.dev !== listed.dev ||",
    replace: "",
    test: "each field of a listed file is compared when it is opened",
  },
  {
    check: "Listed file's `ino` against the open file",
    find: "before.ino !== listed.ino ||",
    replace: "",
    test: "each field of a listed file is compared when it is opened",
  },
  {
    check: "Listed file's `size` against the open file",
    find: "before.size !== listed.size ||",
    replace: "",
    test: "each field of a listed file is compared when it is opened",
  },
  {
    check: "Listed file's `mtimeNs` against the open file",
    find: "before.mtimeNs !== listed.mtimeNs ||",
    replace: "",
    test: "each field of a listed file is compared when it is opened",
  },
  {
    check: "Listed file's `ctimeNs` against the open file",
    find: "before.ctimeNs !== listed.ctimeNs",
    replace: "false",
    test: "each field of a listed file is compared when it is opened",
  },
  {
    check: "File that is at another real path",
    find: 'if (location !== entry.native) return moved("file", shown);',
    replace: "",
    test: "a file reached through a linked directory is refused on this host",
  },
  {
    check: "Kept file larger than the limit",
    find: "if (keep != null && before.size > keptFileLimit)",
    replace: "if (false)",
    test: "a manifest larger than the limit",
  },
  {
    check: "Kept file of exactly the limit",
    find: "before.size > keptFileLimit",
    replace: "before.size >= keptFileLimit",
    test: "a declaration larger than the limit",
  },
  {
    check: "File that grows while it is read",
    find: "if (size > before.size)",
    replace: "if (false)",
    test: "a file that grows while it is read",
  },
  {
    check: "Every piece of a file is hashed",
    find: "hash.update(part);",
    replace: "if (size <= BigInt(chunkBytes)) hash.update(part);",
    test: "hashed in pieces",
  },
  {
    check: "Every piece of a kept file is copied",
    find: "kept.push(part.slice());",
    replace: "kept.push(part);",
    test: "a declaration larger than the limit",
  },
  {
    check: "Read that ends before the listed size",
    find: "before.size !== size ||",
    replace: "",
    test: "a file that changes while it is read",
  },
  {
    check: "Open file's `size` after the read",
    find: "before.size !== status.size ||",
    replace: "",
    test: "a file that changes while it is read",
  },
  {
    check: "Open file's `mtimeNs` after the read",
    find: "before.mtimeNs !== status.mtimeNs ||",
    replace: "",
    test: "a file that changes while it is read",
  },
  {
    check: "Open file's `ctimeNs` after the read",
    find: "before.ctimeNs !== status.ctimeNs",
    replace: "false",
    test: "a file that changes while it is read",
  },
  {
    check: "Directory replaced after its files were read",
    find:
      "current == null ||\n" +
      "        !current.isDirectory() ||\n" +
      "        current.dev !== entry.status.dev ||\n" +
      "        current.ino !== entry.status.ino",
    replace: "false",
    test: "a directory that becomes a link after its files were read",
  },
  {
    check: "Listed directory that is gone at the end",
    find: "current == null ||\n        !current.isDirectory() ||",
    replace: "!current!.isDirectory() ||",
    test: "each field of a listed directory is compared at the end",
  },
  {
    check: "Listed directory that is no directory at the end",
    find: "!current.isDirectory() ||",
    replace: "",
    test: "each field of a listed directory is compared at the end",
  },
  {
    check: "Listed directory's `dev` at the end",
    find: "current.dev !== entry.status.dev ||",
    replace: "",
    test: "each field of a listed directory is compared at the end",
  },
  {
    check: "Listed directory's `ino` at the end",
    find: "current.ino !== entry.status.ino",
    replace: "false",
    test: "each field of a listed directory is compared at the end",
  },
  {
    check: "Entries of a directory after listing",
    find:
      "names == null ||\n" +
      "        names.length !== expected.size ||\n" +
      "        !names.every((name) => expected.has(name))",
    replace: "false",
    test: "entries that change after listing",
  },
  {
    check: "Entry removed after listing",
    find: "names.length !== expected.size ||",
    replace: "",
    test: "entries that change after listing",
  },
  {
    check: "Entry renamed after listing",
    find: "!names.every((name) => expected.has(name))",
    replace: "false",
    test: "entries that change after listing",
  },
  {
    check: "File replaced after it was read",
    find:
      "current == null ||\n" +
      "      prior == null ||\n" +
      "      !current.isFile() ||\n" +
      "      current.dev !== prior.dev ||\n" +
      "      current.ino !== prior.ino ||\n" +
      "      current.size !== prior.size ||\n" +
      "      current.mtimeNs !== prior.mtimeNs ||\n" +
      "      current.ctimeNs !== prior.ctimeNs",
    replace: "false",
    test: "a file replaced after it was read",
  },
  {
    check: "Read file that is gone at the end",
    find: "current == null ||\n      prior == null ||",
    replace: "prior == null ||",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Read file that is no file at the end",
    find: "!current.isFile() ||",
    replace: "",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Read file's `dev` at the end",
    find: "current.dev !== prior.dev ||",
    replace: "",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Read file's `ino` at the end",
    find: "current.ino !== prior.ino ||",
    replace: "",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Read file's `size` at the end",
    find: "current.size !== prior.size ||",
    replace: "",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Read file's `mtimeNs` at the end",
    find: "current.mtimeNs !== prior.mtimeNs ||",
    replace: "",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Read file's `ctimeNs` at the end",
    find: "current.ctimeNs !== prior.ctimeNs",
    replace: "false",
    test: "each field of a read file is compared at the end",
  },
  {
    check: "Directory opened without following a link (`O_NOFOLLOW`)",
    find: "          constants.O_NOFOLLOW |\n",
    replace: "",
    test: "becomes a link before its listing is refused on this host",
  },
  {
    check: "Open directory that is not the listed one",
    find:
      "status.dev !== directory.status.dev ||\n" +
      "      status.ino !== directory.status.ino",
    replace: "false",
    test: "another directory behind a linked parent",
  },
  {
    check: "Open directory's `dev` against its listing",
    find: "status.dev !== directory.status.dev ||",
    replace: "",
    test: "each field of an open directory is compared",
  },
  {
    check: "Open directory's `ino` against its listing",
    find: "status.ino !== directory.status.ino",
    replace: "false",
    test: "each field of an open directory is compared",
  },
  {
    check: "Open directory that is at another real path",
    find:
      "if ((await pin.location()) !== directory.native)\n" +
      '      return moved("directory", shown);',
    replace: "",
    test: "a directory reached through a linked parent is refused on this host",
  },
  {
    check: "Directory listed through its descriptor",
    find: "return await listEntries(access, directory, pin.pinned);",
    replace: "return await listEntries(access, directory, directory.native);",
    test: "a directory is listed through its descriptor",
  },
  {
    check: "Directory at another real path, without descriptors",
    find:
      "if ((await access.realpath(directory.native)) !== directory.native)\n" +
      '        return moved("directory", shown);',
    replace: "",
    test: "becomes a link before its listing is refused on a host without",
  },
  {
    check: "Tree name that this host resolves to another file",
    find: "if (access.windowsNames === true && isUnportableName(name))",
    replace: "if (false)",
    test: "a name that this host resolves to another file",
  },
  {
    check: "Entry with a name that Windows resolves elsewhere",
    find: "if (segments.some(isUnportableName))",
    replace: "if (false)",
    test: "a name that Windows resolves to another file",
  },
  {
    check: "Name with a trailing dot or space",
    find: "/[. ]$/u.test(name) ||",
    replace: "",
    test: "a name that Windows resolves to another file",
  },
  {
    check: "Name with a colon",
    find: 'name.includes(":") ||',
    replace: "",
    test: "a name that Windows resolves to another file",
  },
  {
    check: "Device name",
    find: 'deviceName.test(name.replace(/\\..*$/su, "").trimEnd())',
    replace: "false",
    test: "a name that Windows resolves to another file",
  },
  {
    check: "Share named by a dot component",
    find: 'if (prefix == null || prefix[1] === "." || prefix[1] === "..")',
    replace: "if (prefix == null)",
    test: "approval paths have one spelling",
  },
  {
    check: "Hidden characters ignored when names are compared",
    find: 'withoutMisleading(text).normalize("NFKC")',
    replace: 'text.normalize("NFKC")',
    test: "an entry at the reserved module path",
  },
  {
    check: "Trailing dots and spaces ignored when names are compared",
    find: '.map((part) => withoutTrailing(part, ". "))',
    replace: "",
    test: "an entry at the reserved module path",
  },
  {
    check: "Variation selectors are hidden characters",
    find: "  [0xfe00, 0xfe0f],\n",
    replace: "",
    test: "every hidden character",
  },
  {
    check: "Every tag character is a hidden character",
    find: "[0xe0000, 0xe0fff],",
    replace: "[0xe0000, 0xe007f],",
    test: "every hidden character",
  },
  {
    check: "Directory opened as a directory (`O_DIRECTORY`)",
    find: "          constants.O_DIRECTORY |\n",
    replace: "",
    test: "becomes a pipe before its listing is refused on this host",
  },
  {
    check: "Instance larger than the limit",
    find: "if (total > packageSizeLimit)",
    replace: "if (false)",
    test: "an instance larger than the limit",
  },
  {
    check: "Wide directory appended without a spread",
    find: "for (const entry of listing.entries) listed.push(entry);",
    replace: "listed.push(...listing.entries);",
    test: "a very wide directory",
  },
  {
    check: "Trailing run dropped in linear time",
    find:
      "while (end > 0 && dropped.includes(text[end - 1]!)) end--;\n" +
      "  return text.slice(0, end);",
    replace: 'return text.replace(new RegExp(`[${dropped}]+$`, "u"), "");',
    test: "a long run of dots or spaces",
  },
  {
    check: "Repeated entry found in linear time",
    find: "if (exact.has(entry))",
    replace: "if (declarations.includes(entry))",
    test: "many entries are compared in linear time",
  },
  {
    check: "Colon in a later directory name on Windows",
    find: '(style === "windows" && part.includes(":")),',
    replace: "false,",
    test: "approval paths have one spelling",
  },
  {
    check: "Device name with a space before its extension",
    find: '"").trimEnd())',
    replace: '""))',
    test: "a name that Windows resolves to another file",
  },
  {
    check: "Refusal text escapes a lone surrogate",
    find: "lone || isMisleading(codePoint)",
    replace: "isMisleading(codePoint)",
    test: "bidirectional control",
  },
  {
    check: "Refusal text escapes a replacement character",
    find: " || codePoint === 0xfffd",
    replace: "",
    test: "bidirectional control",
  },
  {
    check: "Refusal text escapes quotation marks and backslashes",
    find: "codePoint === 0x22 || codePoint === 0x5c",
    replace: "false",
    test: "a refusal escapes quotation marks",
  },
  {
    check: "Refusal text repeats a bounded part of a value",
    find: "if (count++ === quoteLimit) return text + '\" (truncated)';",
    replace: "",
    test: "a refusal repeats a bounded part",
  },
  {
    check: "Package root that is a link",
    find: "if ((await access.realpath(root)) !== root)",
    replace: never,
    test: "a root that the graph did not select",
  },
  {
    check: "Package root that is not a directory",
    find: 'if (!rootStatus.isDirectory()) throw new Error("not a directory");',
    replace: "",
    test: "a root that the graph did not select",
  },
  {
    check: "Project root that is not a directory",
    find: "if (!(await access.lstat(projectRoot)).isDirectory())",
    replace: never,
    test: "a root that the graph did not select",
  },
  {
    check: "URL with a query or fragment",
    find: 'if (url == null || url.search !== "" || url.hash !== "")',
    replace: "if (url == null)",
    test: "a root that the graph did not select",
  },
  {
    check: "URL that is not local, or has an encoded separator",
    find: "/^file:\\//iu.test(value) ? parseLocalFileUrl(value) : undefined",
    replace: "URL.parse(value)",
    test: "a root that the graph did not select",
  },
  {
    check: "Package that contains the project",
    find: "if (named.length === 0)",
    replace: never,
    test: "an instance outside the project keeps parent components",
  },
  {
    check: "Different path roots",
    find: "if (project.root !== instance.root)",
    replace: never,
    test: "approval paths have one spelling",
  },
  {
    check: "Directory name with no lossless spelling",
    find: "if (unrepresentable != null || /^[A-Za-z]:/u.test(named[0]!))",
    replace: never,
    test: "approval paths have one spelling",
  },
  {
    check: "Directory name with a control or invisible character",
    find: "if (misleading != null)",
    replace: never,
    test: "a location that could mislead a reader",
  },
  {
    check: "Native path with an empty or dot component",
    find:
      'if (components.some((part) => part === "" || part === "." || ' +
      'part === ".."))',
    replace: never,
    test: "approval paths have one spelling",
  },
  {
    check: "Stored path with a control, backslash or replacement character",
    find:
      'if (path === "" || hasMisleadingText(path) || ' +
      "/[\\\\\\uFFFD]/u.test(path))",
    replace: 'if (path === "")',
    test: "a stored approval path is never normalized",
  },
  {
    check: "Stored path with a drive prefix",
    find: "if (/^[A-Za-z]:/u.test(parts[named]!)) return false;",
    replace: "",
    test: "a stored approval path is never normalized",
  },
  {
    check: "Stored path with an empty or dot component",
    find: '.every((part) => part !== "" && part !== "." && part !== "..")',
    replace: ".every(() => true)",
    test: "a stored approval path is never normalized",
  },
  {
    check: "Stored path with no named component",
    find: "if (named < 0) return false;",
    replace: "if (named < 0) return true;",
    test: "a stored approval path is never normalized",
  },
  {
    check: "Stored identity with a noncanonical path",
    find: "if (!isCanonicalPackageInstancePath(identity.instancePath))",
    replace: never,
    test: "a stored identity is checked field by field",
  },
  {
    check: "Stored identity with another digest form",
    find: "if (!contentDigest.test(identity.contentDigest))",
    replace: never,
    test: "a stored identity is checked field by field",
  },
  {
    check: "Records ordered by UTF-8 bytes",
    find: ".toSorted((left, right) => compareBytes(left.path, right.path))",
    replace:
      ".toSorted((left, right) => " +
      "(left.record.path < right.record.path ? -1 : 1))",
    test: "the content digest follows the version 1 encoding",
  },
  {
    check: "Module of another instance has no digest here",
    find: "if (!path.startsWith(root)) return undefined;",
    replace: "",
    test: "one package installed at two paths",
  },
  {
    check: "Module URL in another spelling has no digest",
    find: "return fileModuleUrl(path) === canonicalUrl ? digest : undefined;",
    replace: "return digest;",
    test: "one package installed at two paths",
  },
  {
    check: "Refusal text escapes what it quotes",
    find: "lone || isMisleading(codePoint) || codePoint === 0xfffd",
    replace: "false",
    test: "bidirectional control",
  },
];

const original = readFileSync(source, "utf8");

function restore(): void {
  writeFileSync(source, original);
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

/** The tests that fail in the current tree. */
function failures(): readonly Failure[] {
  const run = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", tests],
    { encoding: "utf8", maxBuffer: 1 << 28, timeout: 600_000 },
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
  if (/^(?:oseo-package-tree-v1|sha256):/u.test(expected))
    return "Another digest";
  return `\`${actual}\` instead of \`${expected}\``;
}

let exitStatus = 0;
const baseline = failures();
if (baseline.length > 0) {
  console.error("The unmodified tests fail:", baseline);
  process.exit(1);
}

console.log("| Check removed | Test that failed | The test saw | Failed |");
console.log("| --- | --- | --- | --- |");
try {
  for (const mutation of mutations) {
    if (original.split(mutation.find).length !== 2) {
      console.log(`| ${mutation.check} | **does not apply** | | |`);
      exitStatus = 1;
      continue;
    }
    // A function, so that no `$` in the replacement is read as a pattern.
    writeFileSync(
      source,
      original.replace(mutation.find, () => mutation.replace),
    );
    const failed = failures();
    restore();
    const named = failed.find(({ name }) => name.includes(mutation.test));
    if (named == null) exitStatus = 1;
    console.log(
      `| ${mutation.check} | ` +
        (named == null
          ? "**survived** | |"
          : `“${named.name}” | ${observed(named)} |`) +
        ` ${failed.length} |`,
    );
  }
} finally {
  restore();
}
process.exit(exitStatus);
