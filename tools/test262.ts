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

import { createTest262FragmentExecutor } from "./test262-fragments.ts";
import { createTest262FragmentEmitter } from "./test262-emission.ts";
import {
  harnessTrapOutcome,
  harnessTrapSource,
  harnessTrapToken,
} from "./test262-harness-trap.ts";
import type { Test262FragmentInput } from "./test262-fragments.ts";
/* eslint-disable no-await-in-loop -- Each bounded worker sequences its case. */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse as parseBabel } from "@babel/parser";

import {
  defaultComponents,
  processResourceExhaustionDiagnosticSuffix,
} from "../packages/cli/src/index.ts";
import type { CliResult } from "../packages/cli/src/index.ts";
import {
  buildModuleGraph,
  buildScriptRequests,
  compileModuleGraph,
  linkModuleGraph,
  compileSource,
  renderDiagnostic,
  targetForExecutionHost,
} from "../packages/compiler/src/index.ts";
import type {
  Diagnostic,
  ModuleResolver,
  SpecializationMode,
  SyntaxProgram,
  UnhandledRejectionPolicy,
} from "../packages/compiler/src/index.ts";
import {
  parsedObject as record,
  type StructuredDataInput,
} from "./structured-data.ts";
import { isObject, isString } from "./value-kinds.ts";
import {
  canonicalizeFileModuleUrl,
  createFileModuleResolution,
  createNodeHost,
  createPackageIndex,
  hashModuleSource,
  type FileModuleResolution,
} from "../packages/host/src/index.ts";
import {
  classifyTest262,
  summarizeTest262,
} from "../packages/testkit/src/index.ts";
import type {
  Test262Case,
  Test262Evidence,
  Test262Execution,
  Test262ExecutionMode,
  Test262FailurePhase,
  Test262ModuleGraphNode,
  Test262Observation,
  Test262Result,
  Test262Strictness,
  Test262Variant,
} from "../packages/testkit/src/index.ts";
import { isScalar, parseDocument } from "yaml";

import {
  resolveCompatibilityBaseline,
  selectBaselineIntent,
} from "./compatibility-ratchet.ts";
import { parseTestShardArguments, selectTestShard } from "./shard.ts";
import type { TestShard, TestShardArguments } from "./shard.ts";
import {
  collectReviewedPartitionRecords,
  mergeReviewedResults,
  rejectScopedUpdateDifferences,
  requireCanonicalManifest,
  selectChangedReviewedPaths,
} from "./test262-incremental.ts";
import {
  canonicalTest262Target,
  normalizeReviewedManifestText,
  parseReviewedManifest,
  reviewedManifestPartitionPaths,
  serializeTargetParity,
  serializeTest262Manifest,
  validateReviewedManifestFileSet,
  validateTargetParity,
} from "./test262-manifest.ts";
import type {
  ReviewedTest262Manifest,
  SerializedTest262Manifest,
  SerializedTest262Partition,
} from "./test262-manifest.ts";
import type { NativeToolchain } from "../packages/compiler/src/index.ts";
import {
  agentSyntaxNode,
  collectBoundNames,
  hostMemberRead,
  includePropertiesWhen,
  parseHarnessDefinitions,
  parseHarnessObjectMembers,
  parseReviewedSubset,
  parseTest262Case,
  unresolvedReferenceNames,
} from "./test262-source.ts";
import type {
  ParsedTest262Case,
  ReviewedTest262Subset,
} from "./test262-source.ts";

export {
  parseHarnessDefinitions,
  parseHarnessObjectMembers,
  parseReviewedSubset,
  parseTest262Case,
  unresolvedReferenceNames,
} from "./test262-source.ts";
export type {
  ParsedTest262Case,
  ReviewedTest262Entry,
  ReviewedTest262Subset,
} from "./test262-source.ts";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const subsetPath = join(repositoryRoot, "tests/test262/subset.yaml");
const resultPath = join(repositoryRoot, "tests/test262/results.yaml");
const parityPath = join(repositoryRoot, "tests/test262/target-parity.yaml");
const baseHarnessPath = join(repositoryRoot, "tests/test262/harness/base.js");
const doneHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/doneprintHandle.js",
);
const propertyHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/propertyHelper.js",
);
const promiseHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/promiseHelper.js",
);
const iteratorZipUtilsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/iteratorZipUtils.js",
);
const proxyTrapsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/proxyTrapsHelper.js",
);
const atomicsHelperHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/atomicsHelper.js",
);
const asyncHelpersHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/asyncHelpers.js",
);
const assertRelativeDateHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/assertRelativeDateMs.js",
);
const compareArrayHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/compareArray.js",
);
const dateConstantsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/dateConstants.js",
);
const byteConversionHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/byteConversionValues.js",
);
const compareIteratorHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/compareIterator.js",
);
const decimalToHexStringHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/decimalToHexString.js",
);
const deepEqualHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/deepEqual.js",
);
const isConstructorHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/isConstructor.js",
);
const detachArrayBufferHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/detachArrayBuffer.js",
);
const fnGlobalObjectHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/fnGlobalObject.js",
);
const nansHarnessPath = join(repositoryRoot, "tests/test262/harness/nans.js");
const nativeFunctionMatcherHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/nativeFunctionMatcher.js",
);
const nativeErrorsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/nativeErrors.js",
);
const regexpUtilsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/regExpUtils.js",
);
const resizableArrayBufferUtilsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/resizableArrayBufferUtils.js",
);
const testTypedArrayHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/testTypedArray.js",
);
const testAtomicsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/testAtomics.js",
);
const temporalHelpersHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/temporalHelpers.js",
);
const wellKnownIntrinsicObjectsHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/wellKnownIntrinsicObjects.js",
);

const tcoHelperHarnessPath = join(
  repositoryRoot,
  "tests/test262/harness/tcoHelper.js",
);

const canonicalTarget = canonicalTest262Target;
const runnerHost = createNodeHost({
  delegateSpawns: process.env.OSEO_TEST262_SPAWN_DELEGATION !== "disabled",
});
const executionTarget = targetForExecutionHost(
  runnerHost.executionHost ?? {
    architecture: "unknown",
    operatingSystem: "unknown",
  },
)?.name;
const runtimeArchiveReuse =
  process.env.OSEO_RUNTIME_ARCHIVE_REUSE === "disabled"
    ? "disabled"
    : "enabled";
const measuredExecutionPoolLimit = 8;
const reviewedExecutionPoolLimit = Math.min(
  measuredExecutionPoolLimit,
  availableParallelism(),
);
const reviewedExecutionRetryLimit = 1;

/** Host-varying facts reported outside the canonical manifest. */
export interface ReviewedTest262RunMetadata {
  readonly buildConfiguration: "checked" | "optimized";
  readonly toolchainIdentity?: string;
  readonly durationMilliseconds: number;
  readonly poolLimit: number;
  readonly retries: number;
}

/** One reviewed run, its accepted promotions, and operational metadata. */
export interface ReviewedTest262Run {
  readonly manifest: ReviewedTest262Manifest;
  readonly metadata: ReviewedTest262RunMetadata;
  readonly promotedPaths: readonly string[];
}

/** Controls promotion acceptance and test-only pool and retry limits. */
export interface ReviewedTest262RunOptions {
  readonly acceptPromotions?: boolean;
  readonly poolLimit?: number;
  readonly retryLimit?: number;
}

/** Arguments owned by the reviewed test262 runner. */
export interface Test262Arguments extends TestShardArguments {
  readonly acceptPromotions: boolean;
  /** Baseline revision for a scoped update; undefined selects the default. */
  readonly baseline?: string;
  /** Observe only the subset entries changed against the baseline. */
  readonly changed: boolean;
  /** Rebuild the index and parity from partition files without executing. */
  readonly reindex: boolean;
}

/** A reviewed run failure carrying reproducible operational metadata. */
export class ReviewedTest262RunError extends Error {
  readonly metadata: ReviewedTest262RunMetadata;

  constructor(cause: unknown, metadata: ReviewedTest262RunMetadata) {
    super(errorMessage(cause), { cause });
    this.name = "ReviewedTest262RunError";
    this.metadata = metadata;
  }
}

/** Inputs passed to an injected native executor. */
export interface Test262ExecutionRequest {
  /** Executing main agent's [[CanBlock]]; omitted means true. */
  readonly mainAgentCanBlock?: boolean;
  readonly fragment?: Test262FragmentInput;
  readonly mode: Test262ExecutionMode;
  /**
   * The harness Script a module case evaluates in its realm before the
   * graph, whose `source` is then the unmodified case body.
   */
  readonly script?: string;
  readonly source: string;
  readonly sourceId: string;
  /** Absolute upstream path; module imports resolve against it. */
  readonly sourcePath?: string;
  readonly specialization: SpecializationMode;
  /**
   * The case needs host bindings, AOT agent programs, or the explicit
   * non-blocking main-agent policy, so it uses the native test262 host.
   */
  readonly test262Host?: boolean;
  /**
   * The rejection checkpoint policy. The reviewed runner selects
   * `"observe"` for every case, as the upstream test262 host contract
   * tolerates an unhandled rejection; omitted means `"fatal"` (ADR 0030).
   */
  readonly unhandledRejectionPolicy?: UnhandledRejectionPolicy;
}

/** Native execution boundary used by the repository runner and unit tests. */
export interface Test262Executor {
  readonly target?: string;
  execute(request: Test262ExecutionRequest): Promise<CliResult>;
}

/** Harness sources available to the reviewed test262 subset. */
export interface Test262Harnesses {
  readonly base: string;
  readonly done: string;
  readonly includes: ReadonlyMap<string, string>;
  /**
   * The upstream `defines` metadata of each reviewed include, keyed by
   * include name. A reviewed include may deliberately omit an upstream
   * definition, and comparing this list with the names the reviewed
   * harness declares is what identifies that omission structurally. An
   * absent map or entry records no upstream metadata, so no omission is
   * inferred for it.
   */
  readonly upstreamDefinitions?: ReadonlyMap<string, readonly string[]>;
  /**
   * The literal member keys of each global object an upstream include
   * initializes with an object literal, keyed by include name and then by
   * object name. A reviewed include may keep only some members of such an
   * object, so a defined name alone does not show that every upstream
   * member is present. An absent map or entry infers no member omission.
   */
  readonly upstreamMembers?: ReadonlyMap<
    string,
    ReadonlyMap<string, readonly string[]>
  >;
}

/** Marker the reviewed `$DONE` harness prints on asynchronous completion. */
export const asyncCompletionMarker = "Test262:AsyncTestComplete";

/** Prefix the reviewed `$DONE` harness prints on asynchronous failure. */
export const asyncFailureMarker = "Test262:AsyncTestFailure:";

/**
 * An asynchronous case completes only when the completion marker is the
 * final line, appears exactly once, and no failure marker was printed.
 */
export function asyncObservationCompleted(stdout: string): boolean {
  const lines = stdout.split("\n");
  return (
    stdout.endsWith(`${asyncCompletionMarker}\n`) &&
    lines.filter((line) => line === asyncCompletionMarker).length === 1 &&
    !lines.some((line) => line.startsWith(asyncFailureMarker))
  );
}

/**
 * Rewrite only accepted expected-classification scalars to `pass`.
 *
 * The source ranges come from the parsed YAML tree, so ordering, comments,
 * whitespace, and every unrelated scalar remain byte-for-byte unchanged.
 */
export function rewriteReviewedPromotions(
  text: string,
  promotedPaths: readonly string[],
): string {
  const subset = parseReviewedSubset(text);
  const promoted = new Set(promotedPaths);
  if (promoted.size !== promotedPaths.length) {
    throw new Error("Reviewed test262 promotions must be unique.");
  }
  const document = parseDocument(text);
  if (document.errors.length > 0) {
    throw new Error(document.errors.map((error) => error.message).join("\n"));
  }
  const replacements: { readonly end: number; readonly start: number }[] = [];
  for (let index = 0; index < subset.tests.length; index += 1) {
    const entry = subset.tests[index];
    if (entry == null || !promoted.has(entry.path)) continue;
    if (entry.expectedClassification === "pass") {
      throw new Error(`${entry.path} is already expected to pass.`);
    }
    const scalar = document.getIn(
      ["tests", index, "expectedClassification"],
      true,
    );
    if (!isScalar(scalar) || scalar.range == null) {
      throw new Error(`${entry.path} has no rewritable classification.`);
    }
    replacements.push({ end: scalar.range[1], start: scalar.range[0] });
    promoted.delete(entry.path);
  }
  if (promoted.size > 0) {
    throw new Error(
      `Unknown reviewed test262 promotion: ${[...promoted].join(", ")}.`,
    );
  }
  let rewritten = text;
  for (const replacement of replacements.toSorted(
    (left, right) => right.start - left.start,
  )) {
    rewritten =
      rewritten.slice(0, replacement.start) +
      "pass" +
      rewritten.slice(replacement.end);
  }
  return rewritten;
}

/**
 * Assemble one executable input without changing the upstream test body.
 * Module sources are inherently strict, so only Script inputs receive the
 * strict-mode directive; asynchronous cases receive the reviewed `$DONE`
 * harness immediately after the base assertions, mirroring upstream
 * doneprintHandle insertion. A case whose includes keep fewer members than
 * upstream also receives the omitted-member trap, which needs `trapToken`.
 */
export function assembleTest262Source(
  source: string,
  strictnessMode: Test262Strictness,
  testCase: Test262Case,
  harnesses: Test262Harnesses,
  raw: boolean,
  trapToken?: string,
): string {
  if (raw) return source;
  const parts: string[] = [];
  if (strictnessMode === "strict" && testCase.mode === "script") {
    parts.push('"use strict";');
  }
  for (const harness of test262HarnessSources(testCase, harnesses, trapToken)) {
    parts.push(harness.source);
  }
  parts.push(source);
  return `${parts.join("\n")}\n`;
}

/** Source identifier of the harness Script a module case runs first. */
export const test262ModuleHarnessSourceId = "oseo:test262-harness.js";

/**
 * The harness Script a module case evaluates before its graph, or
 * `undefined` for a raw case. INTERPRETING.md runs the harness as a
 * global Script, so every module the case imports, not only the entry,
 * reads its declarations through the global environment. A Module never
 * receives the omitted-member trap, which needs a Script body that runs
 * after the harness.
 */
export function test262ModuleHarnessScript(
  testCase: Test262Case,
  harnesses: Test262Harnesses,
  raw: boolean,
): string | undefined {
  if (raw) return undefined;
  const sources = test262HarnessSources(testCase, harnesses, undefined);
  return `${sources.map((harness) => harness.source).join("\n")}\n`;
}

/** One harness Script the runner places before a case body. */
interface Test262HarnessSource {
  readonly source: string;
  readonly sourceId: string;
}

/** Source identifier of the runner-generated omitted-member trap. */
const harnessTrapSourceId = "harness-trap.js";

/**
 * The harness sources a case runs before its body, in order: the base
 * assertions, the reviewed `$DONE` harness for an asynchronous case, each
 * include, and then the omitted-member trap when an include the case
 * loads keeps fewer members than upstream. The trap needs `trapToken`,
 * because its output is recognized only by that token.
 */
function test262HarnessSources(
  testCase: Test262Case,
  harnesses: Test262Harnesses,
  trapToken: string | undefined,
): readonly Test262HarnessSource[] {
  const sources: Test262HarnessSource[] = [
    { source: harnesses.base, sourceId: "base.js" },
  ];
  if (testCase.async) {
    sources.push({ source: harnesses.done, sourceId: "doneprintHandle.js" });
  }
  for (const include of testCase.includes) {
    const harness = harnesses.includes.get(include);
    if (harness == null) {
      throw new Error(`${testCase.path} requires unsupported ${include}.`);
    }
    sources.push({ source: harness, sourceId: include });
  }
  const trapped = harnessTrapObjects(testCase, harnesses);
  if (trapped.size > 0) {
    if (trapToken == null) {
      throw new Error(
        `${testCase.path} needs a token for the omitted-member trap.`,
      );
    }
    sources.push({
      source: harnessTrapSource(trapped, trapToken),
      sourceId: harnessTrapSourceId,
    });
  }
  return sources;
}

/**
 * Every global harness object a case loads with omitted upstream members,
 * mapped to those members. Each such object runs behind the trap.
 */
function harnessTrapObjects(
  testCase: Test262Case,
  harnesses: Test262Harnesses,
): ReadonlyMap<string, ReadonlySet<string>> {
  const trapped = new Map<string, ReadonlySet<string>>();
  for (const include of testCase.includes) {
    for (const [name, members] of omittedHarnessMembers(
      include,
      testCase,
      harnesses,
    )) {
      trapped.set(name, new Set([...(trapped.get(name) ?? []), ...members]));
    }
  }
  return trapped;
}

function parseInputSource(
  source: string,
  strictnessMode: Test262Strictness,
): string {
  if (strictnessMode === "strict") return `"use strict";\n${source}`;
  return source;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error
    ? `${cause.name}: ${cause.message}`
    : `${cause}`;
}

/**
 * The owned diagnostic code from the outer, source-located diagnostic
 * line, such as `OSEO2001`. Parsing the structured prefix avoids
 * matching an `error[OSEO...]` substring embedded in a thrown message.
 */
export function diagnosticCode(stderr: string): string | undefined {
  const match = /^.+?:\d+:\d+: error\[(OSEO\d{4})\]/mu.exec(stderr);
  return match?.[1];
}

function infrastructureFailure(result: CliResult): boolean {
  return diagnosticCode(result.stderr) === "OSEO3001";
}

function retryableInfrastructureFailure(result: CliResult): boolean {
  if (!infrastructureFailure(result)) return false;
  const match = /^.+?:\d+:\d+: error\[OSEO3001\]: (.+)$/mu.exec(result.stderr);
  return (
    match?.[1]?.endsWith(processResourceExhaustionDiagnosticSuffix) ?? false
  );
}

/** The exact untyped-throw diagnostic the native host renders. */
const untypedThrowMessage = "error[OSEO2001]: Unhandled JavaScript throw.";

/**
 * The identity of an unhandled thrown value, read from the stable
 * machine-readable marker the native host prints. An error instance
 * reports its intrinsic kind and any other object reports its
 * identifier-shaped constructor name, so a thrown value such as a
 * `Test262Error` is observable. Both are independent of the mutable name
 * and message the human diagnostic renders. A thrown primitive and an
 * object with no identifier-shaped constructor name have no marker.
 */
export function unhandledErrorType(stderr: string): string | undefined {
  // The runtime writes the marker as the very last line it ever writes,
  // so only a terminal marker is the runtime's. A marker-shaped line
  // anywhere earlier is program output or rendered message text, whether
  // it appears inside a diagnostic or on a line of its own, and must not
  // be read as an identity.
  const match = /(?:^|\n)OSEO_THROWN ([A-Za-z_$][A-Za-z0-9_$]*)\n$/u.exec(
    stderr,
  );
  return match?.[1];
}

function detail(
  testCase: Test262Case,
  strictnessMode: Test262Strictness,
  specialization: SpecializationMode,
  result: CliResult,
): string {
  return (
    `${testCase.path} ${strictnessMode} ${specialization} ` +
    `failed (${result.exitStatus}): stdout=${JSON.stringify(result.stdout)} ` +
    `stderr=${JSON.stringify(result.stderr)}`
  );
}

/**
 * Host bindings the reviewed execution environment never installs. The
 * upstream corpus reaches them by name, and this profile resolves an
 * unresolved global reference through the realm global object, so such a
 * case observes a real unresolvable-reference ReferenceError instead of a
 * compile-time rejection. That is a host capability boundary, exactly
 * like an unavailable harness include, not a semantic disagreement.
 */
const unavailableHostBindings = ["$262", "print"] as const;

/**
 * The unavailable host binding one uncaught ReferenceError names, or
 * `undefined` for every other uncaught error. The match is the exact
 * unresolvable-reference message for one reviewed name, so an ordinary
 * ReferenceError, including one naming any other binding, stays a
 * semantic observation.
 */
export function unavailableHostBinding(stderr: string): string | undefined {
  if (unhandledErrorType(stderr) !== "ReferenceError") return undefined;
  const message = runtimeDiagnostic(stderr);
  if (message == null) return undefined;
  return unavailableHostBindings.find(
    (name) => message === `ReferenceError: ${name} is not defined.`,
  );
}

/** The message of the outer, source-located runtime diagnostic line. */
function runtimeDiagnostic(stderr: string): string | undefined {
  return /^.+?:\d+:\d+: error\[OSEO2001\]: (.+)$/mu.exec(stderr)?.[1];
}

/** A runtime value can reach a reviewed, explicit profile boundary. */
function unsupportedRuntimeCapability(stderr: string): string | undefined {
  const diagnostic = runtimeDiagnostic(stderr);
  // The runtime ends a program at the first rejection checkpoint that
  // still holds an unhandled rejection. A case that needs the opposite
  // host policy names that boundary instead of reporting a semantic
  // failure, exactly as the unadmitted built-in diagnostics below do. The
  // boundary keeps its own diagnostic even when the rejection reason is
  // an intrinsic error instance, whose kind marker still follows it, so
  // it is recognized before the uncaught-throw bail.
  if (diagnostic === "Unhandled promise rejection.") {
    return "unhandled-rejection-policy";
  }
  if (unavailableHostBinding(stderr) != null) return "host-binding";
  if (
    unhandledErrorType(stderr) != null ||
    stderr.includes(untypedThrowMessage)
  ) {
    return undefined;
  }
  if (diagnostic === "Primitive wrapper objects are not admitted yet.") {
    return "primitive-wrapper";
  }
  if (
    diagnostic === "Primitive wrapper prototype methods are not admitted yet."
  ) {
    return "primitive-wrapper-prototype";
  }
  if (diagnostic === "Object static method is not admitted in this M5b node.") {
    return "object-static-method";
  }
  if (
    diagnostic === "Promise static method is not admitted in this M5b node."
  ) {
    return "promise-static-method";
  }
  if (
    diagnostic === "String prototype method is not admitted in this M5b node."
  ) {
    return "string-prototype-method";
  }
  if (diagnostic === "RegExp prototype execution is not admitted yet.") {
    return "regexp-prototype-execution";
  }
  if (
    diagnostic === "Regular expression pattern extension is not admitted yet."
  ) {
    return "regexp-pattern-extension";
  }
  if (
    diagnostic ===
      "Regular expression pattern exceeds the reviewed matcher limit." ||
    diagnostic ===
      "Regular expression matching exceeds the reviewed matcher limit."
  ) {
    return "regexp-matcher-limit";
  }
  if (diagnostic === "RegExp String dispatch is not admitted yet.") {
    return "regexp-string-dispatch";
  }
  if (
    diagnostic ===
    "Branded RegExp String protocol fallback is not admitted yet."
  ) {
    return "regexp-string-dispatch";
  }
  if (diagnostic === "TypedArray iterative methods are not admitted yet.") {
    return "typed-array-iterative";
  }
  if (diagnostic === "TypedArray mutation methods are not admitted yet.") {
    return "typed-array-mutation";
  }
  if (
    diagnostic === "TypedArray search and join methods are not admitted yet."
  ) {
    return "typed-array-search-and-join";
  }
  return diagnostic === "Number prototype methods are not admitted yet."
    ? "number-prototype"
    : undefined;
}

/**
 * Whether the case needs a member of the native test262 host object, so
 * the reviewed runner builds it with that host. The host provides the
 * `$262.agent` multi-agent capability of ADR 0026, whose agent programs
 * are compiled from the case's `$262.agent.start` templates, and the
 * `$262.createRealm` and `$262.global` realm members of ADR 0027, plus
 * `$262.evalScript` and unresolved `print` under ADR 0029. A case that
 * reads neither a host member nor unresolved `print` keeps an ordinary
 * build unless `executedResult` selects the host for `CanBlockIsFalse`.
 * In an ordinary build those host names stay unresolvable. A case reads the
 * agent capability through atomicsHelper.js, which builds on it at load
 * time, or references
 * one of those members itself, which reads `$262` even to write or delete
 * the member. The member is found in the parsed syntax rather than in the
 * text, so the name inside a comment or a string never withholds
 * execution, and a body that does not parse, such as a parse-negative
 * case, reads nothing and executes as usual.
 */
export function needsTest262Host(
  source: string,
  parsed: ParsedTest262Case,
): boolean {
  return (
    parsed.case.includes.includes("atomicsHelper.js") ||
    referencesHostMember(source, parsed.case.mode) ||
    unresolvedReferenceNames(source, parsed.case.mode).has("print")
  );
}

function referencesHostMember(
  source: string,
  mode: Test262Case["mode"],
): boolean {
  if (!source.includes("$262")) return false;
  let program: unknown;
  try {
    program = parseBabel(source, {
      sourceType: mode === "module" ? "module" : "script",
    });
  } catch {
    return false;
  }
  // Every member reference reads `$262` first, including the target of an
  // assignment and the operand of `delete`, so each one needs the host
  // that installs the binding.
  const pending: unknown[] = [program];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }
    const node = agentSyntaxNode(value);
    if (node == null) continue;
    if (hostMemberRead(node)) return true;
    pending.push(...Object.values(node));
  }
  return false;
}

/**
 * A host binding or harness definition the reviewed environment does not
 * provide, decided before execution from the parsed case and the harness
 * metadata rather than from the source text. Only an unresolved reference
 * in the parsed syntax counts: a name inside a comment or a string, a
 * property key, a `typeof` operand, a name inside a `with` body, whose
 * object may provide it, and a name the case declares itself never
 * withhold execution, and a body that does not parse reads nothing and
 * executes as usual.
 *
 * `$262` outside the members the native test262 host installs, which are
 * `agent`, `createRealm`, `global`, and `evalScript`, names a host binding
 * this profile
 * never provides. A harness definition is one an upstream include lists in its
 * `defines` metadata while no reviewed harness the case loads declares
 * it. Each stays an explicit unsupported result naming the missing
 * capability, never a pass and never a silently dropped path.
 */
function unsupportedStructuralCapability(
  source: string,
  parsed: ParsedTest262Case,
  harnesses: Test262Harnesses,
): { readonly capability: string; readonly detail: string } | undefined {
  const references = unresolvedReferenceNames(source, parsed.case.mode);
  if (references.has("$262")) {
    return {
      capability: "host-binding",
      detail: "the case references the $262 host binding.",
    };
  }
  if (parsed.flags.includes("raw")) return undefined;
  for (const include of parsed.case.includes) {
    // ADR 0013 keeps unavailable harness capabilities explicit without
    // treating an unadmitted include as a defect in an admitted harness.
    if (!harnesses.includes.has(include)) {
      return {
        capability: "harness-include",
        detail: `the case requires the unadmitted harness ${include}.`,
      };
    }
    const omitted = omittedHarnessDefinitions(include, parsed, harnesses)
      .filter((name) => references.has(name))
      .toSorted();
    if (omitted.length > 0) {
      return {
        capability: "harness-definition",
        detail: `the reviewed harness ${include} omits ${omitted.join(", ")}.`,
      };
    }
    const trapped = omittedHarnessMembers(include, parsed.case, harnesses);
    // The omitted-member trap relies on a Script whose own statements run
    // after the harness and on the static output intrinsic; a Module's
    // imports run first, and the test262 host makes console a global.
    if (
      trapped.size > 0 &&
      (parsed.case.mode === "module" || needsTest262Host(source, parsed))
    ) {
      const names = [...trapped.keys()].toSorted().join(", ");
      return {
        capability: "harness-definition",
        detail:
          `the reviewed harness ${include} omits members of ${names}, ` +
          "and its omitted-member trap needs a Script without the test262 " +
          "host.",
      };
    }
  }
  return undefined;
}

/**
 * The upstream members of each object one include defines that the
 * reviewed harness declaring that object leaves out. An object is compared
 * only when a reviewed harness the case loads initializes it with an object
 * literal whose keys the syntax names; otherwise no omission is inferred.
 */
function omittedHarnessMembers(
  include: string,
  testCase: Test262Case,
  harnesses: Test262Harnesses,
): ReadonlyMap<string, ReadonlySet<string>> {
  const omitted = new Map<string, ReadonlySet<string>>();
  const upstream = harnesses.upstreamMembers?.get(include);
  if (upstream == null) return omitted;
  const reviewed = new Map<string, readonly string[]>();
  for (const loaded of testCase.includes) {
    const text = harnesses.includes.get(loaded);
    if (text == null) continue;
    for (const [name, keys] of harnessObjectMembers(text)) {
      reviewed.set(name, keys);
    }
  }
  for (const [name, keys] of upstream) {
    const kept = new Set(reviewed.get(name) ?? keys);
    const missing = keys.filter((key) => !kept.has(key));
    if (missing.length > 0) omitted.set(name, new Set(missing));
  }
  return omitted;
}

const harnessObjectMemberCache = new Map<
  string,
  ReadonlyMap<string, readonly string[]>
>();

function harnessObjectMembers(
  source: string,
): ReadonlyMap<string, readonly string[]> {
  const cached = harnessObjectMemberCache.get(source);
  if (cached != null) return cached;
  const members = parseHarnessObjectMembers(source);
  harnessObjectMemberCache.set(source, members);
  return members;
}

/**
 * The upstream definitions of one include that no reviewed harness the
 * case loads declares at its top level. A definition moved to another
 * reviewed harness file the case also loads still counts as provided.
 */
function omittedHarnessDefinitions(
  include: string,
  parsed: ParsedTest262Case,
  harnesses: Test262Harnesses,
): readonly string[] {
  const definitions = harnesses.upstreamDefinitions?.get(include) ?? [];
  if (definitions.length === 0) return [];
  const provided = new Set<string>(harnessDeclaredNames(harnesses.base));
  if (parsed.case.async) {
    for (const name of harnessDeclaredNames(harnesses.done)) {
      provided.add(name);
    }
  }
  for (const loaded of parsed.case.includes) {
    const text = harnesses.includes.get(loaded);
    if (text == null) continue;
    for (const name of harnessDeclaredNames(text)) provided.add(name);
  }
  return definitions.filter((name) => !provided.has(name));
}

const harnessDeclaredNameCache = new Map<string, ReadonlySet<string>>();

/**
 * The names one reviewed harness Script declares at its top level:
 * function and class declarations and every binding of a `var`, `let`, or
 * `const` declaration. These are exactly the global names the assembled
 * harness makes available to the case.
 */
function harnessDeclaredNames(source: string): ReadonlySet<string> {
  const cached = harnessDeclaredNameCache.get(source);
  if (cached != null) return cached;
  const names = new Set<string>();
  const program = agentSyntaxNode(parseBabel(source, { sourceType: "script" }));
  const body = agentSyntaxNode(program?.program)?.body;
  for (const statement of Array.isArray(body) ? body : []) {
    const node = agentSyntaxNode(statement);
    if (
      node?.type === "FunctionDeclaration" ||
      node?.type === "ClassDeclaration"
    ) {
      const id = agentSyntaxNode(node.id);
      if (id?.type === "Identifier" && isString(id.name)) names.add(id.name);
    } else if (node?.type === "VariableDeclaration") {
      const declarations = node.declarations;
      for (const declarator of Array.isArray(declarations)
        ? declarations
        : []) {
        collectBoundNames(agentSyntaxNode(declarator)?.id, names);
      }
    }
  }
  harnessDeclaredNameCache.set(source, names);
  return names;
}

function unsupportedResult(
  testCase: Test262Case,
  supportedFeatures: ReadonlySet<string>,
  evidence: Test262Evidence,
): Test262Result {
  return classifyTest262(
    testCase,
    {
      detail: "Not executed: the frontmatter needs an unsupported feature.",
      passed: false,
    },
    supportedFeatures,
    evidence,
  );
}

function parseNegativeResult(
  source: string,
  testCase: Test262Case,
  supportedFeatures: ReadonlySet<string>,
  evidence: Test262Evidence,
): Test262Result {
  for (const strictnessMode of testCase.strictness) {
    const compiled = compileSource(defaultComponents.frontend, {
      source: parseInputSource(source, strictnessMode),
      sourceId: testCase.path,
    });
    const diagnostic = compiled.diagnostics[0];
    if (diagnostic?.code !== "OSEO0001") {
      return classifyTest262(
        testCase,
        {
          detail:
            diagnostic == null
              ? `${strictnessMode} parsing unexpectedly succeeded.`
              : `${strictnessMode} produced ${diagnostic.code}.`,
          passed: diagnostic == null,
        },
        supportedFeatures,
        evidence,
      );
    }
  }
  return classifyTest262(
    testCase,
    {
      errorType: "SyntaxError",
      failedPhase: "parse",
      passed: false,
    },
    supportedFeatures,
    evidence,
  );
}

function harnessIncludeNames(testCase: Test262Case): readonly string[] {
  return [
    "base.js",
    ...(testCase.async ? ["doneprintHandle.js"] : []),
    ...testCase.includes,
  ];
}

/** A case's file and the suite root under the names a build gives them. */
interface CaseModuleFiles extends FileModuleResolution {
  readonly entryId: string;
  readonly rootUrl: string;
}

/**
 * Open the files of one case. The native build identifies modules by real
 * path, so the case and the root are identified in the same way.
 */
async function openCaseFiles(
  sourcePath: string,
  rootPath: string,
): Promise<CaseModuleFiles> {
  // The suite is installed under node_modules. Its harness supplies
  // Script and Module goals independently of the package's type.
  const rootUrl = canonicalizeFileModuleUrl(
    pathToFileURL(await realpath(rootPath)),
  );
  const files = createFileModuleResolution(createPackageIndex(), {
    projectRootUrl: rootUrl,
  });
  const entry = await files.resolveEntry(pathToFileURL(sourcePath).href);
  if (entry.canonicalId == null) {
    const reason = entry.diagnostics.map(renderDiagnostic).join("\n");
    throw new Error(`The case file cannot be identified: ${reason}`);
  }
  return {
    ...files,
    entryId: entry.canonicalId,
    rootUrl,
  };
}

/** Owned module-graph evidence with host paths relativized for review. */
interface EntryGraphResult {
  readonly compileDiagnostics: readonly Diagnostic[];
  /** The entry's upstream test path, matching recorded diagnostics. */
  readonly entryDisplayId: string;
  readonly graphDiagnostics: readonly Diagnostic[];
  /**
   * A diagnostic that refuses a static-specifier `import()` request
   * during the build, as recorded. The build is then a subset boundary,
   * never a language result.
   */
  readonly importBoundary?: Diagnostic;
  readonly nodes?: readonly Test262ModuleGraphNode[];
  /** Canonical graph identities mapped to their portable recorded IDs. */
  readonly sourceIds?: ReadonlyMap<string, string>;
}

/**
 * The capability a case reports when the build refuses one of its
 * literal `import()` requests: a target that cannot be resolved, loaded,
 * parsed, linked, or compiled. The amended ADR 0016 makes that a build
 * failure of the admitted subset, so it never satisfies an expected
 * negative or counts as a runtime rejection.
 */
const importBuildCapability = "static-specifier-import-build";

/**
 * Whether any module the entry reaches through static imports or literal
 * `import()` calls makes such a call. The walk reads sources itself and
 * skips any it cannot load or parse, because a failed build reports no
 * graph to inspect.
 */
async function graphHasImportCall(
  entryId: string,
  entrySource: string,
  resolver: ModuleResolver,
): Promise<boolean> {
  const seen = new Set([entryId]);
  const work = [entryId];
  while (work.length > 0) {
    const moduleId = work.pop()!;
    let source = entrySource;
    if (moduleId !== entryId) {
      try {
        // eslint-disable-next-line no-await-in-loop -- One module at a time.
        source = await readFile(fileURLToPath(moduleId), "utf8");
      } catch {
        continue;
      }
    }
    const module = defaultComponents.moduleFrontend.parseModule({
      source,
      sourceId: moduleId,
    }).module;
    if (module == null) continue;
    if ((module.importCalls ?? []).length > 0) return true;
    const specifiers = [
      ...module.imports.map((entry) => entry.specifier),
      ...module.exports.flatMap((entry) =>
        "specifier" in entry && entry.specifier != null
          ? [entry.specifier]
          : [],
      ),
    ];
    for (const specifier of specifiers) {
      // eslint-disable-next-line no-await-in-loop -- One request at a time.
      const { canonicalId: target } = await resolver.resolve(
        moduleId,
        specifier,
      );
      if (target != null && !seen.has(target)) {
        seen.add(target);
        work.push(target);
      }
    }
  }
  return false;
}

/**
 * Whether a canonical build diagnostic refuses an `import()` request. It
 * was reached through an `import()` edge, which the importer chain in its
 * notes records, or it locates an `import()` call of its own source.
 */
async function isImportBuildRefusal(
  diagnostic: Diagnostic,
  sources: ReadonlyMap<string, string>,
  script?: string,
): Promise<boolean> {
  if (
    (diagnostic.notes ?? []).some((note) =>
      note.startsWith("requested by import() at "),
    )
  ) {
    return true;
  }
  let source = sources.get(diagnostic.sourceId);
  if (source == null) {
    try {
      source = await readFile(fileURLToPath(diagnostic.sourceId), "utf8");
    } catch {
      return false;
    }
  }
  const calls =
    diagnostic.sourceId === script
      ? defaultComponents.frontend.parse({
          source,
          sourceId: diagnostic.sourceId,
        }).program?.importCalls
      : defaultComponents.moduleFrontend.parseModule({
          source,
          sourceId: diagnostic.sourceId,
        }).module?.importCalls;
  const start = diagnostic.byteRange.start;
  return (calls ?? []).some(
    (call) =>
      call.byteRange != null &&
      call.byteRange.start <= start &&
      start < call.byteRange.end,
  );
}

function relativeModuleId(
  id: string,
  entryId: string,
  entryDisplayId: string,
  rootUrl: string,
): string {
  const prefix = rootUrl.endsWith("/") ? rootUrl : `${rootUrl}/`;
  if (!id.startsWith(prefix)) {
    throw new Error(
      `Module ${id} resolved outside the suite root; the manifest must ` +
        "not record host-specific identities.",
    );
  }
  return id === entryId ? entryDisplayId : id.slice(prefix.length);
}

/**
 * Discover, link, and lower one module case without native execution. The
 * entry source is supplied in memory and sibling fixtures load from disk;
 * the harness `script` is compiled as the Script the realm evaluates
 * first, as native execution does. Recorded identities are relative to the
 * suite root so the manifest stays host-independent.
 */
async function buildEntryGraph(
  source: string,
  script: string | undefined,
  sourcePath: string,
  entryDisplayId: string,
  rootPath: string,
): Promise<EntryGraphResult> {
  const {
    entryId,
    loader: fileLoader,
    resolver,
    rootUrl,
  } = await openCaseFiles(sourcePath, rootPath);
  // Recorded diagnostics use the same suite-root-relative identities as the
  // module-graph evidence so the manifest never leaks a host path.
  // The harness Script's identity is already virtual and host-independent.
  const displayDiagnostic = (diagnostic: Diagnostic): Diagnostic =>
    diagnostic.sourceId === test262ModuleHarnessSourceId
      ? diagnostic
      : {
          ...diagnostic,
          sourceId: relativeModuleId(
            diagnostic.sourceId,
            entryId,
            entryDisplayId,
            rootUrl,
          ),
        };
  const result = await buildModuleGraph(
    defaultComponents.moduleFrontend,
    {
      load(canonicalId, referrer) {
        return canonicalId === entryId
          ? Promise.resolve({
              diagnostics: [],
              source: {
                source,
                sourceHash: hashModuleSource(source),
                sourceId: entryId,
              },
            })
          : fileLoader.load(canonicalId, referrer);
      },
    },
    resolver,
    entryId,
  );
  const entrySources = new Map([[entryId, source]]);
  // A failed build of a graph with any literal import() request is a
  // subset boundary, even after an ordinary static failure or for a
  // target that a static import shares, so such a case never counts as
  // an expected negative. An OSEO1001 profile rejection, such as a
  // target that calls the Function constructor, keeps its ADR 0016
  // classification, and a harness failure stays a harness failure.
  const boundary = async (
    diagnostics: readonly Diagnostic[],
  ): Promise<{ readonly importBoundary?: Diagnostic }> => {
    const first = diagnostics[0];
    if (
      first == null ||
      first.code === "OSEO1001" ||
      first.sourceId === test262ModuleHarnessSourceId
    ) {
      return {};
    }
    for (const diagnostic of diagnostics) {
      // eslint-disable-next-line no-await-in-loop -- Stop at the first.
      if (await isImportBuildRefusal(diagnostic, entrySources)) {
        return { importBoundary: displayDiagnostic(diagnostic) };
      }
    }
    return (await graphHasImportCall(entryId, source, resolver))
      ? { importBoundary: displayDiagnostic(first) }
      : {};
  };
  if (result.graph == null) {
    return {
      compileDiagnostics: [],
      entryDisplayId,
      graphDiagnostics: result.diagnostics.map(displayDiagnostic),
      ...(await boundary(result.diagnostics)),
    };
  }
  const sourceIds = new Map(
    result.graph.modules.map((module) => [
      module.canonicalId,
      relativeModuleId(module.canonicalId, entryId, entryDisplayId, rootUrl),
    ]),
  );
  const nodes = result.graph.modules.map((module) => ({
    dependencies: module.dependencies.map((dependency) =>
      relativeModuleId(
        dependency.canonicalId,
        entryId,
        entryDisplayId,
        rootUrl,
      ),
    ),
    id: relativeModuleId(module.canonicalId, entryId, entryDisplayId, rootUrl),
    sourceHash: module.sourceHash,
  }));
  let prelude: SyntaxProgram | undefined;
  if (script != null) {
    const parsed = defaultComponents.frontend.parse({
      source: script,
      sourceId: test262ModuleHarnessSourceId,
    });
    if (parsed.program == null || parsed.diagnostics.length > 0) {
      return {
        compileDiagnostics: parsed.diagnostics,
        entryDisplayId,
        graphDiagnostics: [],
        nodes,
      };
    }
    prelude = parsed.program;
  }
  const compiled = compileModuleGraph(
    result.graph,
    { specialization: "disabled" },
    prelude,
  );
  return {
    compileDiagnostics: compiled.diagnostics.map(displayDiagnostic),
    entryDisplayId,
    graphDiagnostics: result.diagnostics.map(displayDiagnostic),
    ...(await boundary(compiled.diagnostics)),
    nodes,
    sourceIds,
  };
}

/** A Script referrer's `import()` closure, as the runner records it. */
interface ScriptReferrerGraph {
  /** Display diagnostics of the refused requests, if any. */
  readonly diagnostics: readonly Diagnostic[];
  /** Canonical identities mapped to their portable recorded IDs. */
  readonly sourceIds: ReadonlyMap<string, string>;
}

/**
 * Discover the modules a Script case's literal `import()` calls reach,
 * resolved against the case's own file as the native build resolves
 * them. Returns undefined when the case makes no such call. Every
 * discovery diagnostic refuses a request, because a Script has no static
 * module graph of its own.
 */
async function buildScriptReferrerGraph(
  source: string,
  sourcePath: string,
  displayId: string,
  rootPath: string,
): Promise<ScriptReferrerGraph | undefined> {
  // The source ID does not decide which calls a Script makes, and most Scripts
  // make none, so the case's files are opened only for one that does.
  const parsed = defaultComponents.frontend.parse({
    source,
    sourceId: displayId,
  });
  if (
    parsed.program == null ||
    (parsed.program.importCalls ?? []).length === 0
  ) {
    return undefined;
  }
  const {
    entryId: scriptId,
    loader,
    resolver,
    rootUrl,
  } = await openCaseFiles(sourcePath, rootPath);
  const result = await buildScriptRequests(
    defaultComponents.moduleFrontend,
    loader,
    resolver,
    [{ canonicalId: scriptId, program: parsed.program }],
  );
  // Linking is part of the build, so a link failure refuses the request
  // before any variant runs, as discovery failures do.
  const linked =
    result.closure == null
      ? []
      : linkModuleGraph({
          entryId: "",
          kind: "module-graph",
          modules: result.closure.modules,
          requests: result.closure.requests,
        }).diagnostics;
  const sourceIds = new Map([[scriptId, displayId]]);
  for (const module of result.closure?.modules ?? []) {
    sourceIds.set(
      module.canonicalId,
      relativeModuleId(module.canonicalId, scriptId, displayId, rootUrl),
    );
  }
  const display = (diagnostic: Diagnostic): Diagnostic => ({
    ...diagnostic,
    sourceId: relativeModuleId(
      diagnostic.sourceId,
      scriptId,
      displayId,
      rootUrl,
    ),
  });
  // Lowering the modules is the build's last step. A failure in a
  // module refuses the request too, except an OSEO1001 profile rejection,
  // which the native build reports with its ADR 0016 classification; the
  // Script's own diagnostics are left to the native build as well.
  const lowered =
    result.closure == null || result.diagnostics.length > 0 || linked.length > 0
      ? []
      : compileSource(
          defaultComponents.frontend,
          { source, sourceId: scriptId },
          { specialization: "disabled" },
          { canonicalId: scriptId, closure: result.closure },
        ).diagnostics.filter(
          (diagnostic) =>
            diagnostic.sourceId !== scriptId && diagnostic.code !== "OSEO1001",
        );
  return {
    diagnostics: [...result.diagnostics, ...linked, ...lowered].map(display),
    sourceIds,
  };
}

/**
 * Relativize only the outer diagnostic's source identity. Graph membership
 * supplies exact identities; messages, continuation lines, and unknown or
 * virtual sources keep their bytes, even when they contain a file URL.
 *
 * Build diagnostics also lose their note lines. Those locate the
 * package that owns each module, and in the installed test262 package they
 * name this checkout's directories, which are not conformance evidence.
 */
function portableModuleStderr(
  { executed, stderr }: CliResult,
  sourceIds: ReadonlyMap<string, string>,
): string {
  const diagnostic =
    executed === true ? stderr : stderr.replace(/^ {2}note: .*\n/gmu, "");
  return diagnostic.replace(
    /^(.+?)(:\d+:\d+: error\[OSEO\d{4}\])/mu,
    (prefix: string, id: string, location: string) =>
      sourceIds.has(id) ? `${sourceIds.get(id)}${location}` : prefix,
  );
}

function diagnosticDetail(diagnostic: Diagnostic): string {
  return renderDiagnostic(diagnostic);
}

/**
 * Map an owned pre-execution diagnostic to the test262 phase it evidences.
 * An entry parse rejection is a parse failure; a parse rejection in a
 * requested dependency surfaces while resolving the graph, so the importing
 * case observes a resolution failure. Link failures (OSEO2001 at this
 * stage) occur before any evaluation and correspond to the specification's
 * resolution-phase failures. Among OSEO3001 host diagnostics, only a
 * missing module source evidences resolution semantics; an unsupported
 * specifier form is a resolution-profile gap, and any other host failure
 * stays unmapped so it can never match an expected negative. OSEO1001
 * means the body uses syntax outside the admitted profile, which is a
 * profile gap rather than an observed negative.
 */
function moduleFailurePhase(
  diagnostic: Diagnostic,
  entryId: string,
): Test262FailurePhase | undefined {
  if (diagnostic.code === "OSEO0001") {
    return diagnostic.sourceId === entryId ? "parse" : "resolution";
  }
  if (diagnostic.code === "OSEO2001") return "resolution";
  if (
    diagnostic.code === "OSEO3001" &&
    diagnostic.message === "The module source could not be read."
  ) {
    return "resolution";
  }
  return undefined;
}

/** An owned diagnostic that names a profile gap rather than a negative. */
function unsupportedModuleCapability(
  diagnostic: Diagnostic,
): string | undefined {
  if (diagnostic.code === "OSEO1001") return "profile-syntax";
  if (
    diagnostic.code === "OSEO3001" &&
    diagnostic.message.startsWith("Unsupported module specifier")
  ) {
    return "module-resolution-profile";
  }
  return undefined;
}

/**
 * A build refusal of an `import()` request: an unsupported specifier form
 * keeps its resolution-profile capability, and every other refusal is
 * the subset boundary. No native variant ran, so no execution evidence.
 */
function importBoundaryResult(
  testCase: Test262Case,
  diagnostic: Diagnostic,
  supportedFeatures: ReadonlySet<string>,
  dependencies: readonly string[],
): Test262Result {
  return classifyTest262(
    testCase,
    {
      detail: diagnosticDetail(diagnostic),
      passed: false,
      unsupportedCapability:
        unsupportedModuleCapability(diagnostic) ?? importBuildCapability,
    },
    supportedFeatures,
    { dependencies },
  );
}

/**
 * A diagnostic in the harness Script is a harness failure, never evidence
 * of the case's own parse, resolution, or profile outcome, so it cannot
 * satisfy an expected negative or report an unsupported capability.
 */
function moduleHarnessFailure(
  diagnostic: Diagnostic,
): Test262Observation | undefined {
  if (diagnostic.sourceId !== test262ModuleHarnessSourceId) return undefined;
  return {
    detail: diagnosticDetail(diagnostic),
    failureKind: "harness",
    passed: false,
  };
}

async function moduleNegativeResult(
  source: string,
  parsed: ParsedTest262Case,
  supportedFeatures: ReadonlySet<string>,
  evidence: Test262Evidence,
  harnesses: Test262Harnesses,
  sourcePath: string,
  rootPath: string,
): Promise<Test262Result> {
  const testCase = parsed.case;
  let script: string | undefined;
  try {
    script = test262ModuleHarnessScript(
      testCase,
      harnesses,
      parsed.flags.includes("raw"),
    );
  } catch (error) {
    return classifyTest262(
      testCase,
      {
        detail: errorMessage(error),
        failureKind: "harness",
        passed: false,
      },
      supportedFeatures,
      evidence,
    );
  }
  const graph = await buildEntryGraph(
    source,
    script,
    sourcePath,
    testCase.path,
    rootPath,
  );
  const diagnostic = graph.graphDiagnostics[0] ?? graph.compileDiagnostics[0];
  const harnessFailure =
    diagnostic == null ? undefined : moduleHarnessFailure(diagnostic);
  if (harnessFailure != null) {
    return classifyTest262(
      testCase,
      harnessFailure,
      supportedFeatures,
      evidence,
    );
  }
  if (graph.importBoundary != null) {
    return importBoundaryResult(
      testCase,
      graph.importBoundary,
      supportedFeatures,
      evidence.dependencies,
    );
  }
  if (diagnostic == null) {
    return classifyTest262(
      testCase,
      {
        detail: "Module linking unexpectedly succeeded.",
        passed: false,
      },
      supportedFeatures,
      evidence,
    );
  }
  const unsupportedCapability = unsupportedModuleCapability(diagnostic);
  if (unsupportedCapability != null) {
    return classifyTest262(
      testCase,
      {
        detail: diagnosticDetail(diagnostic),
        passed: false,
        unsupportedCapability,
      },
      supportedFeatures,
      evidence,
    );
  }
  const failedPhase = moduleFailurePhase(diagnostic, graph.entryDisplayId);
  return classifyTest262(
    testCase,
    {
      detail: diagnosticDetail(diagnostic),
      errorType: "SyntaxError",
      ...includePropertiesWhen(() => {
        if (failedPhase == null) return undefined;
        return { failedPhase };
      }),
      passed: false,
    },
    supportedFeatures,
    evidence,
  );
}

/** One launched variant execution, settled without rejecting. */
type SettledTest262Execution =
  | { readonly observation: CliResult }
  | { readonly error: unknown };

/** One launched variant execution and the outcome it settled to. */
interface AwaitedTest262Variant {
  readonly settled: SettledTest262Execution;
  readonly variant: Test262Variant;
}

/**
 * One strictness mode's assembled source, or the assembly failure that
 * mode hit. A failure keeps its position so the scan reports it exactly
 * where a sequential scan reached it, and truncates the plan so no later
 * mode contributes a variant the scan would not reach.
 */
type PlannedTest262Strictness =
  | {
      readonly input: string;
      readonly kind: "assembled";
      readonly strictness: Test262Strictness;
    }
  | {
      readonly error: unknown;
      readonly kind: "unassembled";
      readonly strictness: Test262Strictness;
    };

/**
 * Start one variant execution and settle both a rejected promise and a
 * synchronous throw into a value, so the scan can await every outcome
 * without an unhandled rejection.
 */
async function startTest262Execution(
  executor: Test262Executor,
  request: Test262ExecutionRequest,
  sourceIds?: ReadonlyMap<string, string>,
): Promise<SettledTest262Execution> {
  try {
    const raw = await executor.execute(request);
    return {
      observation:
        sourceIds == null
          ? raw
          : { ...raw, stderr: portableModuleStderr(raw, sourceIds) },
    };
  } catch (error) {
    return { error };
  }
}

/**
 * Assemble each strictness mode's source without executing anything.
 * The plan stops after a mode that cannot assemble, because that mode
 * decides the result and no later mode is reached.
 */
function planTest262Variants(
  source: string,
  parsed: ParsedTest262Case,
  testCase: Test262Case,
  harnesses: Test262Harnesses,
  trapToken: string,
): readonly PlannedTest262Strictness[] {
  const planned: PlannedTest262Strictness[] = [];
  for (const strictnessMode of testCase.strictness) {
    try {
      planned.push({
        // A Module's harness is a separate Script, so its body is the
        // unmodified upstream source.
        input:
          testCase.mode === "module"
            ? source
            : assembleTest262Source(
                source,
                strictnessMode,
                testCase,
                harnesses,
                parsed.flags.includes("raw"),
                trapToken,
              ),
        kind: "assembled",
        strictness: strictnessMode,
      });
    } catch (error) {
      planned.push({
        error,
        kind: "unassembled",
        strictness: strictnessMode,
      });
      break;
    }
  }
  return planned;
}

/**
 * Every variant the plan admits, in specification order. The first entry
 * is the probe the scan runs alone; ADR 0013 requires every executed
 * combination to be listed and compared, so the rest start only once the
 * probe has shown that the case does not stop at its first variant.
 */
function plannedTest262Variants(
  planned: readonly PlannedTest262Strictness[],
): readonly { readonly input: string; readonly variant: Test262Variant }[] {
  return planned.flatMap((plan) =>
    plan.kind === "assembled"
      ? (["disabled", "enabled"] as const).map((specialization) => ({
          input: plan.input,
          variant: { specialization, strictness: plan.strictness },
        }))
      : [],
  );
}

/**
 * Whether one variant's outcome decides the reviewed result by itself.
 * The probe gate and the recorded scan share this predicate, so a
 * variant never starts unless the scan will reach, record, and compare
 * it, and the scan never records a variant the gate would have skipped.
 */
function test262VariantDecides(
  settled: SettledTest262Execution,
  expectRuntimeNegative: boolean,
): boolean {
  if ("error" in settled) return true;
  const observation = settled.observation;
  if (observation.exitStatus === 0) return expectRuntimeNegative;
  // An unhandled throw is the expected observation for a runtime
  // negative, so it leaves the result to the remaining variants.
  const isJavaScriptThrow =
    unhandledErrorType(observation.stderr) != null ||
    observation.stderr.includes(untypedThrowMessage);
  return !(
    expectRuntimeNegative &&
    !test262CompileStage(observation) &&
    isJavaScriptThrow
  );
}

/**
 * Whether one observation is an owned compile-stage rejection. Such a
 * variant ran no native program, so it contributes no execution
 * evidence. Its outcome is still compared against the other variants,
 * because one specialization compiling while another did not is itself
 * a divergence.
 *
 * The phase comes from the CLI's `executed` fact, which only the started
 * executable sets. A runtime OSEO1001, such as the ADR 0016 boundary a
 * source-compiling constructor reports from its `[[Construct]]`, ran the
 * program up to that point and so stays execution evidence, as does
 * program output that merely looks like an owned diagnostic. The code
 * then separates an owned rejection from a host or toolchain failure
 * among the observations that did not execute.
 */
function test262CompileStage(observation: CliResult): boolean {
  if (observation.exitStatus === 0 || observation.executed === true) {
    return false;
  }
  const code = diagnosticCode(observation.stderr);
  return code === "OSEO1001" || code === "OSEO0001";
}

async function executedResult(
  source: string,
  parsed: ParsedTest262Case,
  supportedFeatures: ReadonlySet<string>,
  harnesses: Test262Harnesses,
  executor: Test262Executor,
  dependencies: readonly string[],
  sourcePath?: string,
  rootPath?: string,
): Promise<Test262Result> {
  const testCase = parsed.case;
  const nonBlocking = parsed.flags.includes("CanBlockIsFalse");
  const test262Host = nonBlocking || needsTest262Host(source, parsed);
  /*
   * An ordinary module or asynchronous case runs under the deterministic
   * logical clock ADR 0013 records. A case built with the native test262
   * host instead runs its agents under the real-clock agent cluster of
   * ADR 0026, whose timers, waits, and sleeps take monotonic time, so its
   * execution records no scheduler value at all.
   */
  const scheduled =
    (testCase.mode === "module" || testCase.async) && !test262Host;
  const expectRuntimeNegative = testCase.expectedFailurePhase === "runtime";
  const variants: Test262Variant[] = [];
  let moduleGraph: readonly Test262ModuleGraphNode[] | undefined;
  let moduleSourceIds: ReadonlyMap<string, string> | undefined;
  let moduleScript: string | undefined;
  const execution = (): Test262Execution => ({
    harnessIncludes: parsed.flags.includes("raw")
      ? []
      : harnessIncludeNames(testCase),
    ...includePropertiesWhen(() => {
      if (moduleGraph == null) return undefined;
      return { moduleGraph };
    }),
    ...includePropertiesWhen(() => {
      if (!scheduled) return undefined;
      return {
        scheduler: "deterministic-logical-clock" as const,
      };
    }),
    target: executor.target ?? canonicalTarget,
    variants,
  });
  const evidence = (): Test262Evidence => ({
    dependencies,
    execution: execution(),
  });
  if (testCase.mode === "module") {
    if (sourcePath == null || rootPath == null) {
      return classifyTest262(
        testCase,
        {
          detail: "Module execution needs the upstream source path.",
          failureKind: "harness",
          passed: false,
        },
        supportedFeatures,
        { dependencies },
      );
    }
    try {
      moduleScript = test262ModuleHarnessScript(
        testCase,
        harnesses,
        parsed.flags.includes("raw"),
      );
    } catch (error) {
      return classifyTest262(
        testCase,
        {
          detail: errorMessage(error),
          failureKind: "harness",
          passed: false,
        },
        supportedFeatures,
        { dependencies },
      );
    }
    const graph = await buildEntryGraph(
      source,
      moduleScript,
      sourcePath,
      testCase.path,
      rootPath,
    );
    moduleGraph = graph.nodes;
    moduleSourceIds = graph.sourceIds;
    const diagnostic = graph.graphDiagnostics[0] ?? graph.compileDiagnostics[0];
    const harnessFailure =
      diagnostic == null ? undefined : moduleHarnessFailure(diagnostic);
    if (harnessFailure != null) {
      return classifyTest262(testCase, harnessFailure, supportedFeatures, {
        dependencies,
      });
    }
    if (graph.importBoundary != null) {
      return importBoundaryResult(
        testCase,
        graph.importBoundary,
        supportedFeatures,
        dependencies,
      );
    }
    if (diagnostic != null) {
      const unsupportedCapability = unsupportedModuleCapability(diagnostic);
      const failedPhase = moduleFailurePhase(diagnostic, graph.entryDisplayId);
      // No native variant executed, so the result carries no execution
      // evidence per the ADR 0013 schema.
      return classifyTest262(
        testCase,
        {
          detail: diagnosticDetail(diagnostic),
          ...includePropertiesWhen(() => {
            if (!(unsupportedCapability != null)) return undefined;
            return {
              unsupportedCapability,
            };
          }),
          ...includePropertiesWhen(() => {
            if (!(unsupportedCapability == null && failedPhase != null))
              return undefined;
            return { failedPhase };
          }),
          passed: false,
        },
        supportedFeatures,
        { dependencies },
      );
    }
  } else if (sourcePath != null && rootPath != null) {
    // A Script case resolves its literal import() calls against its own
    // file, and a refused request stops the build before any variant.
    const referrer = await buildScriptReferrerGraph(
      source,
      sourcePath,
      testCase.path,
      rootPath,
    );
    moduleSourceIds = referrer?.sourceIds;
    const diagnostic = referrer?.diagnostics[0];
    if (diagnostic != null) {
      return importBoundaryResult(
        testCase,
        diagnostic,
        supportedFeatures,
        dependencies,
      );
    }
  }
  interface VariantObservation {
    readonly observation: CliResult;
    readonly variant: Test262Variant;
  }
  const observations: VariantObservation[] = [];
  // One token serves every variant, so the trap prints identical output
  // wherever it fires and the variants stay comparable.
  const trapToken = harnessTrapToken();
  const planned = planTest262Variants(
    source,
    parsed,
    testCase,
    harnesses,
    trapToken,
  );
  const admitted = plannedTest262Variants(planned);
  const unassembled = planned.find((plan) => plan.kind === "unassembled");
  const trapped = harnessTrapObjects(testCase, harnesses).size > 0;
  const request = (input: string, variant: Test262Variant) => ({
    mode: testCase.mode,
    ...includePropertiesWhen(() => {
      if (moduleScript == null) return undefined;
      return { script: moduleScript };
    }),
    source: input,
    fragment: {
      body: source,
      // A raw case runs no harness and never uses the split build.
      sources: parsed.flags.includes("raw")
        ? []
        : test262HarnessSources(testCase, harnesses, trapToken),
      strict: variant.strictness === "strict",
      raw: parsed.flags.includes("raw"),
    },
    sourceId: testCase.path,
    ...includePropertiesWhen(() => {
      if (sourcePath == null) return undefined;
      return {
        sourcePath,
      };
    }),
    specialization: variant.specialization,
    ...includePropertiesWhen(() => {
      if (!nonBlocking) return undefined;
      return { mainAgentCanBlock: false };
    }),
    ...includePropertiesWhen(() => {
      if (!test262Host) return undefined;
      return { test262Host };
    }),
    unhandledRejectionPolicy: "observe" as const,
  });
  /*
   * ADR 0013 requires every executed combination to be listed and
   * compared, so nothing starts that the scan would not record. The
   * first variant runs alone because a case that stops at it records
   * only that variant. Once it has shown that the case does not stop
   * there, every remaining variant starts together and shares the
   * reviewed execution gate, which is what keeps one long path from
   * serializing its variants behind a single worker. Every one of those
   * outcomes is then awaited, recorded, and compared, so a late
   * rejection, a late divergence, and a late failure all still decide
   * the result instead of being discarded.
   */
  const awaited: AwaitedTest262Variant[] = [];
  const probe = admitted[0];
  if (probe != null) {
    const probed = await startTest262Execution(
      executor,
      request(probe.input, probe.variant),
      moduleSourceIds,
    );
    awaited.push({ settled: probed, variant: probe.variant });
    if (!test262VariantDecides(probed, expectRuntimeNegative)) {
      const started = admitted.slice(1).map((entry) => ({
        settled: startTest262Execution(
          executor,
          request(entry.input, entry.variant),
          moduleSourceIds,
        ),
        variant: entry.variant,
      }));
      for (const entry of started) {
        awaited.push({
          settled: await entry.settled,
          variant: entry.variant,
        });
      }
    }
  }
  /*
   * Every executed combination is collected before any outcome decides
   * the result, so the evidence names the complete set the run
   * compared. Evidence eligibility and comparison eligibility differ: a
   * compile-stage rejection ran no native program, so it is absent from
   * the execution evidence, but its outcome still takes part in the
   * comparison below, because one specialization compiling while
   * another did not is exactly the divergence this comparison exists to
   * catch.
   */
  for (const entry of awaited) {
    if ("error" in entry.settled) continue;
    const observation = entry.settled.observation;
    if (!test262CompileStage(observation)) variants.push(entry.variant);
    observations.push({ observation, variant: entry.variant });
  }
  // A case that observed an omitted harness member, or ran without its
  // trap armed, has no meaningful outcome under the reviewed harness. The
  // trap leaves its marker on every path, so this decides the result
  // before a pass, a negative match, or any other classification.
  if (trapped && !parsed.flags.includes("raw")) {
    for (const entry of observations) {
      const observation = entry.observation;
      const outcome = harnessTrapOutcome(
        observation.stdout,
        trapToken,
        !test262CompileStage(observation) &&
          !infrastructureFailure(observation) &&
          (observation.exitStatus === 0 || observation.executed === true),
      );
      if (outcome == null) continue;
      const variant =
        `${testCase.path} ${entry.variant.strictness} ` +
        `${entry.variant.specialization}`;
      return classifyTest262(
        testCase,
        {
          detail:
            outcome.kind === "trapped"
              ? `${variant} observed ${outcome.member}, which the reviewed ` +
                "harness omits."
              : `${variant} ran without the reviewed harness's ` +
                "omitted-member trap armed.",
          failureKind: "harness",
          passed: false,
        },
        supportedFeatures,
        evidence(),
      );
    }
  }
  // A rejected execution can never be masked by another variant's
  // outcome, so it settles the result before any classification that a
  // later or earlier variant would otherwise produce.
  const rejected = awaited.find((entry) => "error" in entry.settled);
  if (rejected != null && "error" in rejected.settled) {
    return classifyTest262(
      testCase,
      {
        detail: errorMessage(rejected.settled.error),
        failureKind: "infrastructure",
        passed: false,
      },
      supportedFeatures,
      evidence(),
    );
  }
  /*
   * Classify the case from one variant's outcome. Both the
   * infrastructure scan and the deciding scan below route through this,
   * so an outcome that is reported early carries exactly the fields it
   * would have carried when the scan reached it in order.
   */
  const classifyFrom = (
    variant: Test262Variant,
    observation: CliResult,
  ): Test262Result => {
    const strictnessMode = variant.strictness;
    const specialization = variant.specialization;
    if (observation.exitStatus === 0) {
      // Only a runtime negative reaches this branch, because a clean
      // exit decides nothing for any other case.
      return classifyTest262(
        testCase,
        {
          detail:
            `${testCase.path} ${strictnessMode} ${specialization} ` +
            "completed without the expected runtime error.",
          passed: false,
        },
        supportedFeatures,
        evidence(),
      );
    }
    // The owned diagnostic code is read from the outer source-located
    // line, not any substring of a thrown message.
    const code = diagnosticCode(observation.stderr);
    const unsupportedSyntax = code === "OSEO1001";
    const compileStage = test262CompileStage(observation);
    // A compile-stage OSEO0001 parse or early-error rejection means no
    // native program executed; an executed program cannot have one.
    const parseRejected = compileStage && code === "OSEO0001";
    const runtimeCapability = unsupportedRuntimeCapability(observation.stderr);
    // A compile-stage rejection keeps its owned diagnostic phase and
    // reports execution evidence only when some other variant did run a
    // native program.
    return classifyTest262(
      testCase,
      {
        detail: detail(testCase, strictnessMode, specialization, observation),
        ...(unsupportedSyntax
          ? { unsupportedCapability: "profile-syntax" }
          : parseRejected
            ? { failedPhase: "parse" as const }
            : runtimeCapability == null
              ? { failedPhase: "runtime" as const }
              : { unsupportedCapability: runtimeCapability }),
        ...includePropertiesWhen(() => {
          if (!(!compileStage && infrastructureFailure(observation)))
            return undefined;
          return { failureKind: "infrastructure" as const };
        }),
        passed: false,
      },
      supportedFeatures,
      compileStage && variants.length === 0 ? { dependencies } : evidence(),
    );
  };
  // A host infrastructure diagnostic is not a semantic observation, so
  // it settles the result before the comparison below could report the
  // exit-status difference it causes as a divergence.
  const infrastructural = observations.find(
    (entry) =>
      !test262CompileStage(entry.observation) &&
      infrastructureFailure(entry.observation),
  );
  if (infrastructural != null) {
    return classifyFrom(infrastructural.variant, infrastructural.observation);
  }
  const baseline = observations[0];
  // A strict variant shifts source lines by its added directive, so a
  // runtime negative compares its diagnostics without the location
  // prefix while every other case compares stderr verbatim.
  const comparableStderr = (stderr: string): string =>
    expectRuntimeNegative
      ? stderr.replace(/^(.*):\d+:\d+: error\[/gmu, "$1: error[")
      : stderr;
  const diverging =
    baseline == null
      ? undefined
      : observations.find(
          (entry) =>
            entry.observation.exitStatus !== baseline.observation.exitStatus ||
            entry.observation.stdout !== baseline.observation.stdout ||
            comparableStderr(entry.observation.stderr) !==
              comparableStderr(baseline.observation.stderr),
        );
  // Executed variants that disagree are a specialization or strictness
  // divergence, which outranks the classification any one of them would
  // carry on its own.
  if (baseline != null && diverging != null) {
    return classifyTest262(
      testCase,
      {
        detail:
          `${testCase.path} observations diverge between ` +
          `${baseline.variant.strictness} ${baseline.variant.specialization} ` +
          `and ${diverging.variant.strictness} ` +
          `${diverging.variant.specialization}.`,
        failedPhase: "runtime",
        passed: false,
      },
      supportedFeatures,
      evidence(),
    );
  }
  for (const entry of awaited) {
    const settled = entry.settled;
    if ("error" in settled) continue;
    if (!test262VariantDecides(settled, expectRuntimeNegative)) continue;
    return classifyFrom(entry.variant, settled.observation);
  }
  if (unassembled != null) {
    return classifyTest262(
      testCase,
      {
        detail: errorMessage(unassembled.error),
        failureKind: "harness",
        passed: false,
      },
      supportedFeatures,
      { dependencies },
    );
  }
  if (
    testCase.async &&
    !expectRuntimeNegative &&
    baseline != null &&
    !asyncObservationCompleted(baseline.observation.stdout)
  ) {
    return classifyTest262(
      testCase,
      {
        detail:
          `${testCase.path} finished without printing ` +
          `${asyncCompletionMarker}: ` +
          `stdout=${JSON.stringify(baseline.observation.stdout)}`,
        failedPhase: "runtime",
        passed: false,
      },
      supportedFeatures,
      evidence(),
    );
  }
  if (expectRuntimeNegative) {
    const errorType =
      baseline == null
        ? undefined
        : unhandledErrorType(baseline.observation.stderr);
    if (errorType == null) {
      return classifyTest262(
        testCase,
        {
          detail:
            "The thrown value carries no observable error identity: " +
            `stderr=${JSON.stringify(baseline?.observation.stderr ?? "")}`,
          passed: false,
          unsupportedCapability: "runtime-error-observation",
        },
        supportedFeatures,
        evidence(),
      );
    }
    return classifyTest262(
      testCase,
      {
        errorType,
        failedPhase: "runtime",
        passed: false,
      },
      supportedFeatures,
      evidence(),
    );
  }
  return classifyTest262(
    testCase,
    { passed: true },
    supportedFeatures,
    evidence(),
  );
}

/** Locations a module case needs beyond its in-memory source. */
export interface Test262CaseLocation {
  readonly rootPath: string;
  readonly sourcePath: string;
}

/** Execute and classify one parsed upstream case. */
export async function executeTest262Case(
  source: string,
  parsed: ParsedTest262Case,
  supportedFeatures: ReadonlySet<string>,
  harnesses: Test262Harnesses,
  executor: Test262Executor,
  dependencies: readonly string[] = [],
  location?: Test262CaseLocation,
): Promise<Test262Result> {
  const evidence: Test262Evidence = { dependencies };
  const unsupported = parsed.case.features.some(
    (feature) => !supportedFeatures.has(feature),
  );
  if (unsupported) {
    return unsupportedResult(parsed.case, supportedFeatures, evidence);
  }
  const structuralCapability = unsupportedStructuralCapability(
    source,
    parsed,
    harnesses,
  );
  if (structuralCapability != null) {
    return classifyTest262(
      parsed.case,
      {
        detail: `Not executed: ${structuralCapability.detail}`,
        passed: false,
        unsupportedCapability: structuralCapability.capability,
      },
      supportedFeatures,
      evidence,
    );
  }
  if (parsed.case.mode === "module") {
    if (location == null) {
      return classifyTest262(
        parsed.case,
        {
          detail: "Module execution needs the upstream source path.",
          failureKind: "harness",
          passed: false,
        },
        supportedFeatures,
        evidence,
      );
    }
    if (
      parsed.case.expectedFailurePhase != null &&
      parsed.case.expectedFailurePhase !== "runtime"
    ) {
      return await moduleNegativeResult(
        source,
        parsed,
        supportedFeatures,
        evidence,
        harnesses,
        location.sourcePath,
        location.rootPath,
      );
    }
    return await executedResult(
      source,
      parsed,
      supportedFeatures,
      harnesses,
      executor,
      dependencies,
      location.sourcePath,
      location.rootPath,
    );
  }
  if (parsed.case.expectedFailurePhase === "parse") {
    return parseNegativeResult(
      source,
      parsed.case,
      supportedFeatures,
      evidence,
    );
  }
  return await executedResult(
    source,
    parsed,
    supportedFeatures,
    harnesses,
    executor,
    dependencies,
    location?.sourcePath,
    location?.rootPath,
  );
}

/**
 * Validate reviewed observations and return promotions explicitly accepted by
 * the caller. Failure classifications always abort, independent of expected
 * classifications and promotion acceptance.
 */
export function validateReviewedResults(
  subset: ReviewedTest262Subset,
  results: readonly Test262Result[],
  acceptPromotions = false,
): readonly string[] {
  const failures: string[] = [];
  const promotedPaths: string[] = [];
  if (results.length !== subset.tests.length) {
    failures.push(
      `Expected ${subset.tests.length} reviewed results, received ` +
        `${results.length}.`,
    );
  }
  for (let index = 0; index < subset.tests.length; index += 1) {
    const expected = subset.tests[index];
    const actual = results[index];
    if (expected == null || actual == null) {
      failures.push(`Missing reviewed result at index ${index}.`);
    } else if (actual.case.path !== expected.path) {
      failures.push(
        `Reviewed result at index ${index} expected path ${expected.path}, ` +
          `received ${actual.case.path}.`,
      );
    } else if (
      acceptPromotions &&
      expected.expectedClassification !== "pass" &&
      actual.classification === "pass"
    ) {
      promotedPaths.push(expected.path);
    } else if (actual.classification !== expected.expectedClassification) {
      failures.push(
        `${expected.path}: expected ${expected.expectedClassification}, ` +
          `received ${actual.classification}.`,
      );
    }
  }
  const summary = summarizeTest262(results);
  if (
    summary.semanticFailures !== 0 ||
    summary.harnessFailures !== 0 ||
    summary.infrastructureFailures !== 0
  ) {
    failures.push(
      `Reviewed failures: semantic=${summary.semanticFailures} ` +
        `harness=${summary.harnessFailures} ` +
        `infrastructure=${summary.infrastructureFailures}.`,
    );
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
  return promotedPaths;
}

async function suiteRoot(revision: string): Promise<string> {
  const packagePath = fileURLToPath(
    import.meta.resolve("test262/package.json"),
  );
  const packageRoot = dirname(packagePath);
  // SAFETY: parsedObject validates the complete JSON tree at this boundary.
  const workspace = record(
    JSON.parse(
      await readFile(join(repositoryRoot, "package.json"), "utf8"),
    ) as StructuredDataInput,
    "workspace package.json",
  );
  const dependencies = record(
    workspace.devDependencies,
    "workspace devDependencies",
  );
  const expected = `github:tc39/test262#${revision}`;
  if (dependencies.test262 !== expected) {
    throw new Error(`test262 must be pinned as ${expected}.`);
  }
  return packageRoot;
}

async function readHarnesses(root: string): Promise<Test262Harnesses> {
  const harnesses = await readReviewedHarnesses();
  const upstreamDefinitions = new Map<string, readonly string[]>();
  const upstreamMembers = new Map<
    string,
    ReadonlyMap<string, readonly string[]>
  >();
  for (const include of harnesses.includes.keys()) {
    const upstreamPath = join(root, "harness", include);
    const upstream = await readFile(upstreamPath, "utf8");
    upstreamDefinitions.set(
      include,
      parseHarnessDefinitions(upstream, include),
    );
    upstreamMembers.set(include, parseHarnessObjectMembers(upstream));
  }
  return { ...harnesses, upstreamDefinitions, upstreamMembers };
}

const reviewedHarnessNoticeDigests = new Map([
  [
    "asyncHelpers.js",
    "b8ee69b622e15923a61eff8c83f89dedab1162367083c3d664b7e8be6f66be70",
  ],
  [
    "atomicsHelper.js",
    "ceffd8bc85138f7afd505c68d2cbb5f191c8b1b6758aac8b9aee015b3f032102",
  ],
  [
    "base.js",
    "e1853106ad74a99d1a1af627049bf7ecc6a1be7977db31389ffdbe9eb3adde18",
  ],
  [
    "compareArray.js",
    "29f820aac0628a9ca6c7d72eb71b0aae6661c6fb632f8c6b3246be61d58760a2",
  ],
  [
    "compareIterator.js",
    "5f0c65d7bb27969fa2e0c70bdccbe326dcc8b58f09f24926d5cb4f20e2fd0b1f",
  ],
  [
    "deepEqual.js",
    "29f820aac0628a9ca6c7d72eb71b0aae6661c6fb632f8c6b3246be61d58760a2",
  ],
  [
    "detachArrayBuffer.js",
    "4346283372e090cf5ea6b4f67a91170240e4f12ac4a69491bc75b0d8133425a2",
  ],
  [
    "doneprintHandle.js",
    "8b818aff3ff456388e536ddedd5c61dce410cc2f2cf3107f599891eac92645f2",
  ],
  [
    "fnGlobalObject.js",
    "ceffd8bc85138f7afd505c68d2cbb5f191c8b1b6758aac8b9aee015b3f032102",
  ],
  [
    "nativeErrors.js",
    "cd08a5a9235d795a1744aaa0d0c3c4e1a0ad59b785ea84308e24de1becf26368",
  ],
  [
    "promiseHelper.js",
    "8b818aff3ff456388e536ddedd5c61dce410cc2f2cf3107f599891eac92645f2",
  ],
  [
    "propertyHelper.js",
    "cdeed6cb33fa96b24c4721abc1ba4e483e4fb311376e28565a6e07461b000c39",
  ],
  [
    "regExpUtils.js",
    "ceffd8bc85138f7afd505c68d2cbb5f191c8b1b6758aac8b9aee015b3f032102",
  ],
  [
    "resizableArrayBufferUtils.js",
    "ceffd8bc85138f7afd505c68d2cbb5f191c8b1b6758aac8b9aee015b3f032102",
  ],
  [
    "temporalHelpers.js",
    "51d1ab4da19e857357d05708e73b5a743cea1e16c66313952509dcfee33ea055",
  ],
  [
    "testTypedArray.js",
    "8b818aff3ff456388e536ddedd5c61dce410cc2f2cf3107f599891eac92645f2",
  ],
  [
    "wellKnownIntrinsicObjects.js",
    "ceffd8bc85138f7afd505c68d2cbb5f191c8b1b6758aac8b9aee015b3f032102",
  ],
]);

/**
 * Remove the checked-in license comment before assembling a Test262 input.
 * The leading directive and closed notice must match the reviewed bytes so
 * unrelated comments and the harness program retain their source positions.
 */
export function stripReviewedHarnessNotice(
  name: string,
  source: string,
): string {
  const expected = reviewedHarnessNoticeDigests.get(name);
  if (expected == null) return source;
  const directive =
    source.match(/^\/\* eslint-disable [^\r\n]*\*\/\n\n/u)?.[0] ?? "";
  const marker = "/* Oseo source license\n";
  if (!source.startsWith(marker, directive.length)) return source;
  const close = source.indexOf("*/", directive.length + marker.length);
  const terminator = "*/\n\n";
  if (close < 0 || !source.startsWith(terminator, close)) return source;
  const body = close + terminator.length;
  const digest = createHash("sha256")
    .update(source.slice(0, body))
    .digest("hex");
  if (digest !== expected) return source;
  return directive + source.slice(body);
}

const readHarness = async (path: string): Promise<string> =>
  stripReviewedHarnessNotice(basename(path), await readFile(path, "utf8"));

async function readReviewedHarnesses(): Promise<Test262Harnesses> {
  return {
    base: await readHarness(baseHarnessPath),
    done: await readHarness(doneHarnessPath),
    includes: new Map([
      ["asyncHelpers.js", await readHarness(asyncHelpersHarnessPath)],
      ["atomicsHelper.js", await readHarness(atomicsHelperHarnessPath)],
      ["byteConversionValues.js", await readHarness(byteConversionHarnessPath)],
      [
        "assertRelativeDateMs.js",
        await readHarness(assertRelativeDateHarnessPath),
      ],
      ["compareArray.js", await readHarness(compareArrayHarnessPath)],
      ["dateConstants.js", await readHarness(dateConstantsHarnessPath)],
      ["compareIterator.js", await readHarness(compareIteratorHarnessPath)],
      [
        "decimalToHexString.js",
        await readHarness(decimalToHexStringHarnessPath),
      ],
      ["deepEqual.js", await readHarness(deepEqualHarnessPath)],
      ["detachArrayBuffer.js", await readHarness(detachArrayBufferHarnessPath)],
      ["fnGlobalObject.js", await readHarness(fnGlobalObjectHarnessPath)],
      ["isConstructor.js", await readHarness(isConstructorHarnessPath)],
      ["iteratorZipUtils.js", await readHarness(iteratorZipUtilsHarnessPath)],
      ["nans.js", await readHarness(nansHarnessPath)],
      [
        "nativeFunctionMatcher.js",
        await readHarness(nativeFunctionMatcherHarnessPath),
      ],
      ["nativeErrors.js", await readHarness(nativeErrorsHarnessPath)],
      ["propertyHelper.js", await readHarness(propertyHarnessPath)],
      ["promiseHelper.js", await readHarness(promiseHarnessPath)],
      ["proxyTrapsHelper.js", await readHarness(proxyTrapsHarnessPath)],
      ["regExpUtils.js", await readHarness(regexpUtilsHarnessPath)],
      [
        "resizableArrayBufferUtils.js",
        await readHarness(resizableArrayBufferUtilsHarnessPath),
      ],
      ["tcoHelper.js", await readHarness(tcoHelperHarnessPath)],
      ["testAtomics.js", await readHarness(testAtomicsHarnessPath)],
      ["temporalHelpers.js", await readHarness(temporalHelpersHarnessPath)],
      ["testTypedArray.js", await readHarness(testTypedArrayHarnessPath)],
      [
        "wellKnownIntrinsicObjects.js",
        await readHarness(wellKnownIntrinsicObjectsHarnessPath),
      ],
    ]),
  };
}

/** The selected toolchain and the executors built on it, once loaded. */
interface NativeExecution {
  readonly executor: Test262Executor;
  readonly fragmentExecutor: ReturnType<typeof createTest262FragmentExecutor>;
  readonly toolchain: NativeToolchain;
}

let nativeExecution: NativeExecution | undefined;

/**
 * Load the integration toolchain selected by tests/native-toolchain.ts and
 * build the executors on first use. Loading that module probes the host
 * compiler under the sanitizer lane, so modes that execute nothing, such
 * as `--reindex`, must never reach this function; the selection itself
 * stays in that one module, as `check:native-toolchains` requires.
 */
async function loadNativeExecution(): Promise<NativeExecution> {
  if (nativeExecution != null) return nativeExecution;
  const [{ nativeToolchain }, { runNativeCli }] = await Promise.all([
    import("../tests/native-toolchain.ts"),
    import("../tests/native-cli.ts"),
  ]);
  const fragmentExecutor = createTest262FragmentExecutor(
    runnerHost,
    nativeToolchain,
    process.env.OSEO_TEST262_EMISSION_WORKER === "disabled"
      ? undefined
      : createTest262FragmentEmitter(),
  );
  const projectRootUrl = new URL(
    ".",
    import.meta.resolve("test262/package.json"),
  ).href;
  const executor: Test262Executor = {
    ...includePropertiesWhen(() => {
      if (executionTarget == null) return undefined;
      return {
        target: executionTarget,
      };
    }),
    async execute(request: Test262ExecutionRequest): Promise<CliResult> {
      // A Script resolves its import() calls against its own file, so it
      // gets the upstream path as well; diagnostics keep `sourceId`.
      const entry = request.sourcePath ?? request.sourceId;
      const args = [
        ...(request.mode === "module" ? ["--module"] : []),
        ...(request.script == null
          ? []
          : ["--script", test262ModuleHarnessSourceId]),
        ...(request.test262Host === true ? ["--test262-host"] : []),
        ...(request.mainAgentCanBlock === false
          ? ["--test262-non-blocking"]
          : []),
        ...(request.unhandledRejectionPolicy === "observe"
          ? ["--test262-observe-rejections"]
          : []),
        ...(request.specialization === "disabled"
          ? ["--no-specialization"]
          : []),
        ...(runtimeArchiveReuse === "disabled"
          ? ["--no-runtime-archive-reuse"]
          : []),
        ...(executionTarget == null ? [] : ["--target", executionTarget]),
        entry,
      ];
      return await fragmentExecutor.execute(request, () =>
        runNativeCli(
          {
            args,
            ...includePropertiesWhen(() => {
              if (request.script == null) return undefined;
              return { scriptSource: request.script };
            }),
            source: request.source,
            sourceId: request.sourceId,
            version: "0.1.0",
          },
          runnerHost,
          undefined,
          undefined,
          { projectRootUrl },
        ),
      );
    },
  };
  nativeExecution = { executor, fragmentExecutor, toolchain: nativeToolchain };
  return nativeExecution;
}

function positiveInteger(value: number, description: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${description} must be a positive integer.`);
  }
  return value;
}

function runMetadata(
  startedAt: number,
  poolLimit: number,
  retries: number,
): ReviewedTest262RunMetadata {
  return {
    buildConfiguration:
      nativeExecution?.toolchain.buildConfiguration ?? "checked",
    ...includePropertiesWhen(() => {
      const identity = nativeExecution?.toolchain.identity;
      if (identity == null) return undefined;
      return { toolchainIdentity: identity };
    }),
    durationMilliseconds:
      Math.round((performance.now() - startedAt) * 100) / 100,
    poolLimit,
    retries,
  };
}

/**
 * A first-in, first-out gate that bounds how many reviewed executions
 * run at once. Variant-level scheduling lets one path have several
 * executions in flight, so the concurrent execution count is bounded
 * here rather than by the number of path workers. A released slot is
 * handed to the longest-waiting caller instead of being returned to the
 * counter, which keeps the bound exact when a waiter resumes.
 */
interface ReviewedExecutionGate {
  run<Value>(work: () => Promise<Value>): Promise<Value>;
}

function createReviewedExecutionGate(limit: number): ReviewedExecutionGate {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = async (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>((admit) => {
      waiting.push(admit);
    });
  };
  const release = (): void => {
    const next = waiting.shift();
    if (next != null) {
      next();
      return;
    }
    active -= 1;
  };
  return {
    async run<Value>(work: () => Promise<Value>): Promise<Value> {
      await acquire();
      try {
        return await work();
      } finally {
        release();
      }
    },
  };
}

/**
 * The most variant executions one reviewed path can contribute: one per
 * strictness mode the case admits, times the two specialization
 * policies every reviewed observation compares.
 */
const reviewedVariantsPerPath = 4;

/** Run every explicitly reviewed source path at the pinned revision. */
export async function createReviewedManifest(
  subset: ReviewedTest262Subset,
  root: string,
  harnesses: Test262Harnesses,
  explicitExecutor?: Test262Executor,
  options: ReviewedTest262RunOptions = {},
): Promise<ReviewedTest262Run> {
  const startedAt = performance.now();
  const executor = explicitExecutor ?? (await loadNativeExecution()).executor;
  const configuredPoolLimit = positiveInteger(
    options.poolLimit ?? reviewedExecutionPoolLimit,
    "Reviewed test262 pool limit",
  );
  const retryLimit = positiveInteger(
    options.retryLimit ?? reviewedExecutionRetryLimit,
    "Reviewed test262 retry limit",
  );
  /*
   * The pool schedules one work item per variant, and one reviewed path
   * contributes at most one item per strictness mode and specialization
   * policy. The limit therefore clamps against that work-item bound
   * rather than the path count, so a subset with fewer paths than cores
   * still runs one path's variants together. A shard large enough to
   * saturate the host keeps the configured limit unchanged.
   */
  const poolLimit = Math.min(
    configuredPoolLimit,
    subset.tests.length * reviewedVariantsPerPath,
  );
  const supportedFeatures = new Set(subset.supportedFeatures);
  const pendingResults: (Test262Result | undefined)[] = Array(
    subset.tests.length,
  );
  const failures: (unknown | undefined)[] = Array(subset.tests.length);
  let nextIndex = 0;
  let retries = 0;
  let aborted = false;
  const retryingExecutor: Test262Executor = {
    ...includePropertiesWhen(() => {
      if (executor.target == null) return undefined;
      return {
        target: executor.target,
      };
    }),
    async execute(request): Promise<CliResult> {
      let result = await executor.execute(request);
      for (
        let retry = 0;
        retry < retryLimit && retryableInfrastructureFailure(result);
        retry += 1
      ) {
        retries += 1;
        result = await executor.execute(request);
      }
      return result;
    },
  };
  const gate = createReviewedExecutionGate(Math.max(poolLimit, 1));
  const gatedExecutor: Test262Executor = {
    ...includePropertiesWhen(() => {
      if (retryingExecutor.target == null) return undefined;
      return {
        target: retryingExecutor.target,
      };
    }),
    async execute(request): Promise<CliResult> {
      return await gate.run(
        async () => await retryingExecutor.execute(request),
      );
    },
  };
  const worker = async (): Promise<void> => {
    while (true) {
      if (aborted) return;
      const index = nextIndex;
      nextIndex += 1;
      const entry = subset.tests[index];
      if (entry == null) return;
      try {
        const sourcePath = join(root, entry.path);
        const source = await readFile(sourcePath, "utf8");
        const parsed = parseTest262Case(
          source,
          entry.path,
          subset.suiteRevision,
        );
        pendingResults[index] = await executeTest262Case(
          source,
          parsed,
          supportedFeatures,
          harnesses,
          gatedExecutor,
          entry.dependencies,
          { rootPath: root, sourcePath },
        );
      } catch (error) {
        failures[index] = error;
        aborted = true;
      }
    }
  };
  try {
    await Promise.all(
      Array.from({ length: poolLimit }, async () => await worker()),
    );
    const failure = failures.find((entry) => entry != null);
    if (failure != null) throw failure;
    const results = pendingResults.map((result, index) => {
      if (result == null) {
        throw new Error(`Missing reviewed result at index ${index}.`);
      }
      return result;
    });
    const promotedPaths = validateReviewedResults(
      subset,
      results,
      options.acceptPromotions,
    );
    return {
      manifest: {
        results,
        suiteRevision: subset.suiteRevision,
        summary: summarizeTest262(results),
      },
      metadata: runMetadata(startedAt, poolLimit, retries),
      promotedPaths,
    };
  } catch (error) {
    throw new ReviewedTest262RunError(
      error,
      runMetadata(startedAt, poolLimit, retries),
    );
  }
}

function requireSupportedHost(): void {
  if (executionTarget == null) {
    throw new Error("test262 native execution requires a supported host.");
  }
}

function canonicalizeManifestTarget(
  manifest: ReviewedTest262Manifest,
): ReviewedTest262Manifest {
  return {
    ...manifest,
    results: manifest.results.map((result) => ({
      ...result,
      ...includePropertiesWhen(() => {
        if (result.execution == null) return undefined;
        return {
          execution: {
            ...result.execution,
            target: canonicalTarget,
          },
        };
      }),
    })),
  };
}

/** Select and re-summarize one deterministic result-manifest shard. */
export function selectManifestShard(
  manifest: ReviewedTest262Manifest,
  shard?: TestShard,
): ReviewedTest262Manifest {
  const results = selectTestShard(manifest.results, shard);
  if (shard == null) {
    return manifest;
  }
  return {
    results,
    suiteRevision: manifest.suiteRevision,
    summary: summarizeTest262(results),
  };
}

function serializedManifestsEqual(
  left: SerializedTest262Manifest,
  right: SerializedTest262Manifest,
): boolean {
  return (
    left.indexText === right.indexText &&
    left.partitions.length === right.partitions.length &&
    left.partitions.every((partition, index) => {
      const other = right.partitions[index];
      return (
        other != null &&
        partition.group === other.group &&
        partition.key === other.key &&
        partition.path === other.path &&
        partition.text === other.text
      );
    })
  );
}

/** Read indexed manifest partitions with at most one read in flight. */
export async function readSerializedManifestPartitions(
  indexText: string,
  readPartition: (path: string) => Promise<string>,
): Promise<readonly SerializedTest262Partition[]> {
  const partitionPaths = reviewedManifestPartitionPaths(indexText);
  const partitions: SerializedTest262Partition[] = [];
  for (const path of partitionPaths) {
    const segments = path.slice("results/".length).split("/");
    const key = segments.pop()?.replace(/\.yaml$/u, "") ?? "";
    partitions.push({
      group: segments.join("/"),
      key,
      path,
      text: normalizeReviewedManifestText(await readPartition(path)),
    });
  }
  return partitions;
}

async function readSerializedManifest(): Promise<SerializedTest262Manifest> {
  const indexText = normalizeReviewedManifestText(
    await readFile(resultPath, "utf8"),
  );
  validateReviewedManifestFileSet(indexText, await existingPartitionPaths());
  const partitions = await readSerializedManifestPartitions(
    indexText,
    async (path) => await readFile(join(dirname(resultPath), path), "utf8"),
  );
  return { indexText, partitions };
}

async function existingPartitionPaths(): Promise<readonly string[]> {
  try {
    return (
      await readdir(join(dirname(resultPath), "results"), {
        recursive: true,
      })
    )
      .filter((path) => path.endsWith(".yaml"))
      .map((path) => `results/${path.replaceAll("\\", "/")}`);
  } catch (error) {
    if (isObject(error) && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

/**
 * Parse the reviewed runner's own options before the shared shard flags.
 * `--accept-promotions`, `--changed`, and `--baseline REV` belong to
 * `--update`; `--reindex` stands alone because it executes nothing.
 */
export function parseTest262Arguments(
  args: readonly string[],
): Test262Arguments {
  const remaining: string[] = [];
  let acceptPromotions = false;
  let changed = false;
  let reindex = false;
  let baseline: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--accept-promotions") {
      if (acceptPromotions) {
        throw new Error("accept-promotions may be specified only once.");
      }
      acceptPromotions = true;
    } else if (argument === "--changed") {
      if (changed) throw new Error("changed may be specified only once.");
      changed = true;
    } else if (argument === "--reindex") {
      if (reindex) throw new Error("reindex may be specified only once.");
      reindex = true;
    } else if (
      argument === "--baseline" ||
      argument?.startsWith("--baseline=")
    ) {
      if (baseline != null) {
        throw new Error("baseline may be specified only once.");
      }
      const value =
        argument === "--baseline"
          ? args[++index]
          : argument.slice("--baseline=".length);
      if (value == null || value.length === 0 || value.startsWith("-")) {
        throw new Error("baseline requires a Git revision.");
      }
      baseline = value;
    } else if (argument != null) {
      remaining.push(argument);
    }
  }
  const shared = parseTestShardArguments(remaining, { allowUpdate: true });
  if (acceptPromotions && !shared.update) {
    throw new Error("accept-promotions requires update.");
  }
  if (changed && !shared.update) {
    throw new Error("changed requires update.");
  }
  if (baseline != null && !changed) {
    throw new Error("baseline requires changed.");
  }
  if (reindex && (shared.update || shared.shard != null || acceptPromotions)) {
    throw new Error("reindex cannot be combined with update or shard.");
  }
  return {
    ...shared,
    acceptPromotions,
    ...includePropertiesWhen(() => {
      if (baseline == null) return undefined;
      return { baseline };
    }),
    changed,
    reindex,
  };
}

function git(args: readonly string[], cwd = repositoryRoot): string {
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/**
 * Resolve the scoped update's baseline: the explicit revision, or the
 * compatibility ratchet's local rule (HEAD on main, otherwise the merge
 * base with main) so the guard, the ratchet, and the reviewer compare the
 * change against the same commit.
 */
function resolveScopedBaseline(explicit: string | undefined): string {
  if (explicit != null) {
    return git(["rev-parse", "--verify", `${explicit}^{commit}`]);
  }
  const branch = git(["branch", "--show-current"]);
  const intent = selectBaselineIntent(
    {},
    undefined,
    branch.length === 0 ? undefined : branch,
  );
  const resolved = resolveCompatibilityBaseline(intent);
  if (resolved == null) {
    throw new Error("scoped test262 update could not select a baseline.");
  }
  return resolved;
}

/**
 * Tracked and untracked paths differing between a revision and the tree.
 * Renames are reported as a deletion and an addition so a source path
 * moved into the allow-list still names its forbidden origin, and NUL
 * delimiters keep unusual file names intact.
 */
export function changedPathsSince(
  revision: string,
  cwd: string = repositoryRoot,
): readonly string[] {
  const tracked = git(
    ["diff", "--no-renames", "--name-only", "-z", revision, "--"],
    cwd,
  );
  const untracked = git(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    cwd,
  );
  return [...tracked.split("\0"), ...untracked.split("\0")]
    .filter((path) => path.length > 0)
    .toSorted();
}

/** Write only files whose text differs; remove partitions no longer indexed. */
async function writeChangedSerializedManifest(
  manifest: SerializedTest262Manifest,
): Promise<{
  readonly removed: number;
  readonly unchanged: number;
  readonly written: number;
}> {
  const resultDirectory = dirname(resultPath);
  const expected = new Set(manifest.partitions.map(({ path }) => path));
  let removed = 0;
  for (const existing of await existingPartitionPaths()) {
    if (!expected.has(existing)) {
      await rm(join(resultDirectory, existing));
      removed += 1;
    }
  }
  let written = 0;
  let unchanged = 0;
  const writeIfChanged = async (path: string, text: string): Promise<void> => {
    let current: string | undefined;
    try {
      current = normalizeReviewedManifestText(await readFile(path, "utf8"));
    } catch (error) {
      if (!(isObject(error) && "code" in error && error.code === "ENOENT")) {
        throw error;
      }
    }
    if (current === text) {
      unchanged += 1;
      return;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    written += 1;
  };
  for (const partition of manifest.partitions) {
    await writeIfChanged(join(resultDirectory, partition.path), partition.text);
  }
  await writeIfChanged(resultPath, manifest.indexText);
  return { removed, unchanged, written };
}

async function readPartitionFiles(): Promise<
  readonly { readonly path: string; readonly text: string }[]
> {
  const files: { readonly path: string; readonly text: string }[] = [];
  for (const path of await existingPartitionPaths()) {
    files.push({
      path,
      text: normalizeReviewedManifestText(
        await readFile(join(dirname(resultPath), path), "utf8"),
      ),
    });
  }
  return files;
}

/** Rebuild the index, summary, and parity from the partition files alone. */
async function reindexManifest(): Promise<void> {
  const subset = parseReviewedSubset(await readFile(subsetPath, "utf8"));
  const results = collectReviewedPartitionRecords(
    await readPartitionFiles(),
    subset,
  );
  const serialized = serializeTest262Manifest({
    results,
    suiteRevision: subset.suiteRevision,
    summary: summarizeTest262(results),
  });
  const counts = await writeChangedSerializedManifest(serialized);
  await writeFile(
    parityPath,
    serializeTargetParity(serialized, subset.suiteRevision),
  );
  console.log(
    `test262 reindex revision=${subset.suiteRevision} ` +
      `results=${results.length} partitions=${serialized.partitions.length} ` +
      `written=${counts.written} unchanged=${counts.unchanged} ` +
      `removed=${counts.removed}`,
  );
}

/** Combine kept records with the scoped observations into one manifest. */
export function mergeScopedManifest(
  existing: ReviewedTest262Manifest,
  observed: ReviewedTest262Manifest,
  selected: ReadonlySet<string>,
  subset: ReviewedTest262Subset,
): ReviewedTest262Manifest {
  const results = mergeReviewedResults(
    existing.results,
    observed.results,
    selected,
    subset,
  );
  return {
    results,
    suiteRevision: subset.suiteRevision,
    summary: summarizeTest262(results),
  };
}

async function main(): Promise<void> {
  const cliArguments = parseTest262Arguments(process.argv.slice(2));
  if (cliArguments.help) {
    console.log(
      "usage: node tools/test262.ts " +
        "[--shard INDEX/TOTAL | --update [--accept-promotions] " +
        "[--changed [--baseline REV]] | --reindex]",
    );
    return;
  }
  if (cliArguments.reindex) {
    await reindexManifest();
    return;
  }
  requireSupportedHost();
  const subsetText = await readFile(subsetPath, "utf8");
  const subset = parseReviewedSubset(subsetText);
  let scoped:
    | {
        readonly baseline: string;
        readonly existing: ReviewedTest262Manifest;
        readonly selected: ReadonlySet<string>;
      }
    | undefined;
  if (cliArguments.changed) {
    const baseline = resolveScopedBaseline(cliArguments.baseline);
    rejectScopedUpdateDifferences(changedPathsSince(baseline), baseline);
    const baselineSubset = parseReviewedSubset(
      git(["show", `${baseline}:tests/test262/subset.yaml`]),
    );
    const selected = new Set(
      selectChangedReviewedPaths(baselineSubset, subset),
    );
    const onDisk = await readSerializedManifest();
    const texts = new Map(
      onDisk.partitions.map(({ path, text }) => [path, text]),
    );
    const existing = parseReviewedManifest(onDisk.indexText, (path) => {
      const text = texts.get(path);
      if (text == null) throw new Error(`Missing test262 partition ${path}.`);
      return text;
    });
    if (existing.suiteRevision !== subset.suiteRevision) {
      throw new Error(
        "test262 results suite revision does not match the subset.",
      );
    }
    requireCanonicalManifest(onDisk, existing);
    scoped = { baseline, existing, selected };
    console.log(
      `test262 scoped update baseline=${baseline} selected=${selected.size}`,
    );
  }
  const selectedSubset = {
    ...subset,
    tests:
      scoped == null
        ? selectTestShard(subset.tests, cliArguments.shard)
        : subset.tests.filter((entry) => scoped.selected.has(entry.path)),
  };
  const root = await suiteRoot(subset.suiteRevision);
  const harnesses = await readHarnesses(root);
  const native = await loadNativeExecution();
  const run = await createReviewedManifest(
    selectedSubset,
    root,
    harnesses,
    native.executor,
    { acceptPromotions: cliArguments.acceptPromotions },
  );
  const { manifest, metadata } = run;
  console.log(
    `test262-builds ${JSON.stringify(native.fragmentExecutor.counts)}`,
  );
  const canonicalManifest = canonicalizeManifestTarget(manifest);
  const serialized = serializeTest262Manifest(
    scoped == null
      ? canonicalManifest
      : mergeScopedManifest(
          scoped.existing,
          canonicalManifest,
          scoped.selected,
          subset,
        ),
  );
  if (cliArguments.update) {
    const rewrittenSubset = rewriteReviewedPromotions(
      subsetText,
      run.promotedPaths,
    );
    const counts = await writeChangedSerializedManifest(serialized);
    await writeFile(
      parityPath,
      serializeTargetParity(serialized, manifest.suiteRevision),
    );
    await writeFile(subsetPath, rewrittenSubset);
    for (const path of run.promotedPaths) {
      console.log(`promoted ${path}`);
    }
    console.log(
      `test262 manifest partitions=${serialized.partitions.length} ` +
        `written=${counts.written} unchanged=${counts.unchanged} ` +
        `removed=${counts.removed}`,
    );
  } else {
    const expected = await readSerializedManifest();
    const partitionTexts = new Map(
      expected.partitions.map(({ path, text }) => [path, text]),
    );
    const expectedManifest = parseReviewedManifest(
      expected.indexText,
      (path) => {
        const text = partitionTexts.get(path);
        if (text == null) throw new Error(`Missing test262 partition ${path}.`);
        return text;
      },
    );
    const expectedResult =
      cliArguments.shard == null
        ? expected
        : serializeTest262Manifest(
            selectManifestShard(expectedManifest, cliArguments.shard),
          );
    if (!serializedManifestsEqual(expectedResult, serialized)) {
      throw new Error(
        "Reviewed test262 results changed; run mise run test262:update.",
      );
    }
    validateTargetParity(
      await readFile(parityPath, "utf8"),
      expected,
      manifest.suiteRevision,
      executionTarget,
    );
  }
  console.log(
    `test262 revision=${manifest.suiteRevision} target=${executionTarget} ` +
      `tests=${selectedSubset.tests.length}/${subset.tests.length} ` +
      `pass=${manifest.summary.passes} ` +
      `expected-negative=${manifest.summary.expectedNegatives} ` +
      `unsupported=${manifest.summary.unsupportedProfileFeatures} ` +
      `duration=${metadata.durationMilliseconds}ms ` +
      `pool=${metadata.poolLimit} retries=${metadata.retries}`,
  );
}

const entry = process.argv[1];
if (entry != null && resolve(entry) === fileURLToPath(import.meta.url)) {
  await main();
}
