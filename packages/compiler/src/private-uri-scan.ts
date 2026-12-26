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

import type {
  Binding,
  HirExpression,
  HirFunction,
  HirStatement,
} from "./hir.ts";
import { buildSeededHir, sourceDiagnostic } from "./hir-build.ts";
import { linkModuleGraph } from "./modules.ts";
import { privateStringModuleId, uriScanArities } from "./private-intrinsics.ts";
import {
  freezeUriScanTree,
  privateUriScanRegistration,
  type PrivateUriScanRegistration,
} from "./private-uri-scan-registry.ts";
import type { Diagnostic } from "./source.ts";
import type { LocatedSyntax, ModuleGraph, SyntaxModule } from "./syntax.ts";

/** The production C String limit, also an upper bound for smaller test caps. */
const stringLimit = 536_870_888;
// All arithmetic must agree with positive JS int32 and unsigned C evaluation.
const integerLimit = 0x7fff_ffff;

type Operation = keyof typeof uriScanArities;

interface Integer {
  readonly min: number;
  readonly max: number;
}

type Scalar = Integer | "boolean";
type Scalars = ReadonlyMap<number, Scalar>;
type Call = Extract<HirExpression, { readonly kind: "call" }>;
type Assignment = Extract<HirExpression, { readonly kind: "binding-set" }>;

/**
 * Source control flow and the exact sites the emitter may lower as native
 * operations. The length and reads are special cases of primitive String
 * access. The other sites consume and return only their private completions.
 */
export interface PrivateUriScan {
  readonly registration: PrivateUriScanRegistration;
  readonly function: HirFunction;
  readonly length: HirExpression;
  readonly maximumStringLength: number;
  /** The output arm whose pure scalar operations stage percent escapes. */
  readonly escapeBody: HirStatement;
  /** The proved maximum number of staged triplets on any escape path. */
  readonly maximumTriplets: number;
  readonly booleanLocals: readonly number[];
  readonly sites: readonly {
    readonly operation: Operation;
    readonly call: Call;
  }[];
}

const provedScans = new WeakSet<PrivateUriScan>();

/** Check that the scan came from the closed grammar and range proof. */
export function isProvedPrivateUriScan(scan: PrivateUriScan): boolean {
  return provedScans.has(scan);
}

/** Failed admission carries only source diagnostics. */
export interface PrivateUriScanResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly uriScan?: PrivateUriScan;
}

class Refusal extends Error {
  readonly site: LocatedSyntax;

  constructor(site: LocatedSyntax, message: string) {
    super(message);
    this.site = site;
  }
}

function requireProof(
  condition: boolean,
  site: LocatedSyntax,
  message: string,
): asserts condition {
  if (!condition) throw new Refusal(site, message);
}

function numberIs(
  expression: HirExpression | undefined,
  value: number,
): boolean {
  return expression?.kind === "number" && Object.is(expression.value, value);
}

function bindingIs(expression: HirExpression | undefined, id: number): boolean {
  return expression?.kind === "binding" && expression.bindingId === id;
}

function comparison(
  expression: HirExpression,
  operator: "<" | "<=" | ">" | ">=",
  id: number,
  right: (expression: HirExpression) => boolean,
): boolean {
  return (
    expression.kind === "binary" &&
    expression.operator === operator &&
    bindingIs(expression.left, id) &&
    right(expression.right)
  );
}

function unitRange(
  expression: HirExpression,
  id: number,
  min: number,
  max: number,
  inside: boolean,
): boolean {
  return (
    expression.kind === "logical" &&
    expression.operator === (inside ? "&&" : "||") &&
    comparison(expression.left, inside ? ">=" : "<", id, (right) =>
      numberIs(right, min),
    ) &&
    comparison(expression.right, inside ? "<=" : ">", id, (right) =>
      numberIs(right, max),
    )
  );
}

function block(statement: HirStatement | undefined): readonly HirStatement[] {
  if (statement == null) return [];
  // The frontend also represents debugger and empty statements as empty
  // blocks. A scan branch must have an actual admitted statement.
  requireProof(
    statement.kind !== "block" || statement.body.length > 0,
    statement,
    "An empty or erased statement is outside the private URI scan grammar.",
  );
  return statement.kind === "block" ? statement.body : [statement];
}

function assigned(
  statement: HirStatement | undefined,
  site: LocatedSyntax,
): Assignment {
  requireProof(
    statement?.kind === "expression" &&
      statement.expression.kind === "binding-set" &&
      statement.expression.mutable,
    statement ?? site,
    "Expected a private URI scan scalar assignment.",
  );
  return statement.expression;
}

function asInteger(value: Scalar, site: LocatedSyntax): Integer {
  requireProof(
    value !== "boolean",
    site,
    "Expected an exact unsigned integer.",
  );
  return value;
}

function asBoolean(value: Scalar, site: LocatedSyntax): void {
  requireProof(value === "boolean", site, "Expected a primitive Boolean.");
}

function bound(min: number, max: number, site: LocatedSyntax): Integer {
  requireProof(
    Number.isInteger(min) &&
      Number.isInteger(max) &&
      !Object.is(min, -0) &&
      min >= 0 &&
      max <= integerLimit,
    site,
    "Private URI scan arithmetic exceeds the nonnegative signed 32-bit domain.",
  );
  return { min, max };
}

function binary(
  expression: Extract<HirExpression, { readonly kind: "binary" }>,
  state: Scalars,
): Scalar {
  const left = scalar(expression.left, state);
  const right = scalar(expression.right, state);
  if (expression.operator === "===" || expression.operator === "!==") {
    requireProof(
      (left === "boolean") === (right === "boolean"),
      expression,
      "Strict comparison requires matching private URI scan scalar domains.",
    );
    return "boolean";
  }
  const a = asInteger(left, expression.left);
  const b = asInteger(right, expression.right);
  switch (expression.operator) {
    case "<":
    case "<=":
    case ">":
    case ">=":
      return "boolean";
    case "+":
      return bound(a.min + b.min, a.max + b.max, expression);
    case "-":
      return bound(a.min - b.max, a.max - b.min, expression);
    case "&":
      return { min: 0, max: Math.min(a.max, b.max) };
    case "|":
      return { min: 0, max: 2 ** (32 - Math.clz32(a.max | b.max)) - 1 };
    case "<<":
    case ">>":
    case ">>>": {
      requireProof(b.max < 32, expression.right, "Unproved shift count.");
      return expression.operator === "<<"
        ? bound(a.min * 2 ** b.min, a.max * 2 ** b.max, expression)
        : {
            min: Math.floor(a.min / 2 ** b.max),
            max: Math.floor(a.max / 2 ** b.min),
          };
    }
    default:
      throw new Refusal(expression, "Unsupported private URI scan operator.");
  }
}

function joined(a: Scalar, b: Scalar, site: LocatedSyntax): Scalar {
  if (a === "boolean" && b === "boolean") return "boolean";
  const left = asInteger(a, site);
  const right = asInteger(b, site);
  return {
    min: Math.min(left.min, right.min),
    max: Math.max(left.max, right.max),
  };
}

function scalar(expression: HirExpression, state: Scalars): Scalar {
  switch (expression.kind) {
    case "number":
      return bound(expression.value, expression.value, expression);
    case "boolean":
      return "boolean";
    case "binding": {
      const domain = state.get(expression.bindingId);
      requireProof(
        domain != null,
        expression,
        "Expected a defined scan scalar.",
      );
      return domain;
    }
    case "binary":
      return binary(expression, state);
    case "unary":
      if (expression.operator !== "!") break;
      asBoolean(scalar(expression.argument, state), expression.argument);
      return "boolean";
    case "logical":
      if (expression.operator === "??") break;
      asBoolean(scalar(expression.left, state), expression.left);
      asBoolean(scalar(expression.right, state), expression.right);
      return "boolean";
    case "conditional":
      asBoolean(scalar(expression.test, state), expression.test);
      return joined(
        scalar(expression.consequent, state),
        scalar(expression.alternate, state),
        expression,
      );
  }
  throw new Refusal(expression, "Expected a primitive scan scalar expression.");
}

interface Proof {
  readonly input: number;
  readonly imports: ReadonlyMap<number, Operation>;
  readonly sites: PrivateUriScan["sites"][number][];
}

function call(
  proof: Proof,
  expression: HirExpression | undefined,
  operation: Operation,
  site: LocatedSyntax,
): Call {
  requireProof(
    expression?.kind === "call" &&
      expression.target.kind === "dynamic" &&
      expression.target.callee.kind === "binding" &&
      proof.imports.get(expression.target.callee.bindingId) === operation &&
      expression.arguments.length === uriScanArities[operation] &&
      expression.arguments.every((argument) => argument.kind !== "spread"),
    expression ?? site,
    `Expected a direct call of the registered ${operation} binding.`,
  );
  proof.sites.push({ call: expression, operation });
  return expression;
}

function read(proof: Proof, expression: HirExpression, index: number): void {
  const site = call(proof, expression, "codeUnitAt", expression);
  const [input, offset] = site.arguments;
  requireProof(
    input?.kind !== "spread" &&
      bindingIs(input, proof.input) &&
      offset?.kind !== "spread" &&
      bindingIs(offset, index),
    site,
    "The read must use the rooted String and the proved scan index.",
  );
}

function advance(
  statement: HirStatement | undefined,
  index: number,
  site: LocatedSyntax,
): void {
  const assignment = assigned(statement, site);
  requireProof(
    assignment.bindingId === index &&
      assignment.value.kind === "binary" &&
      assignment.value.operator === "+" &&
      bindingIs(assignment.value.left, index) &&
      numberIs(assignment.value.right, 1),
    assignment,
    "The scan must advance its index by one unit here.",
  );
}

function malformed(
  proof: Proof,
  statement: HirStatement | undefined,
  site: LocatedSyntax,
): void {
  const [terminal] = block(statement);
  requireProof(
    block(statement).length === 1 && terminal?.kind === "return",
    statement ?? site,
    "Expected the unpaired surrogate terminal.",
  );
  call(proof, terminal.expression, "unpairedSurrogate", terminal);
}

/**
 * This is the only shape that can perform a second read or index step. At
 * entry the first read has consumed one unit, so the index is at most length.
 * The guard restores index < length before the second read and step.
 */
function provePair(
  proof: Proof,
  branch: HirStatement | undefined,
  site: LocatedSyntax,
  unit: number,
  index: number,
  length: number,
  point: number,
  locals: Scalars,
  writable: ReadonlySet<number>,
): number {
  requireProof(
    branch?.kind === "if" && unitRange(branch.test, unit, 0xd800, 0xdbff, true),
    branch ?? site,
    "Expected the high surrogate branch.",
  );
  const [limit, second, reject, combine, step] = block(branch.consequent);
  requireProof(
    block(branch.consequent).length === 5 &&
      limit?.kind === "if" &&
      limit.alternate == null &&
      comparison(limit.test, ">=", index, (right) => bindingIs(right, length)),
    limit ?? branch.consequent,
    "A successor read requires the preceding end-of-String guard.",
  );
  malformed(proof, limit.consequent, limit);
  const successor = assigned(second, branch);
  requireProof(
    writable.has(successor.bindingId) &&
      successor.bindingId !== unit &&
      successor.bindingId !== point &&
      locals.get(successor.bindingId) !== "boolean",
    successor,
    "Expected a distinct integer local for the successor.",
  );
  read(proof, successor.value, index);
  requireProof(
    reject?.kind === "if" &&
      reject.alternate == null &&
      unitRange(reject.test, successor.bindingId, 0xdc00, 0xdfff, false),
    reject ?? branch.consequent,
    "Expected the invalid low surrogate guard.",
  );
  malformed(proof, reject.consequent, reject);

  const calculation = assigned(combine, branch);
  requireProof(
    calculation.bindingId === point,
    calculation,
    "Expected the surrogate scalar assignment.",
  );
  const pair = new Map(locals);
  pair.set(unit, { min: 0xd800, max: 0xdbff });
  pair.set(successor.bindingId, { min: 0xdc00, max: 0xdfff });
  const domain = asInteger(scalar(calculation.value, pair), calculation.value);
  requireProof(
    domain.min >= 0x10000 && domain.max <= 0x10ffff,
    calculation.value,
    "The combined surrogate must be in the supplementary scalar range.",
  );
  advance(step, index, branch);

  const [lone] = block(branch.alternate);
  requireProof(
    block(branch.alternate).length === 1 &&
      lone?.kind === "if" &&
      lone.alternate == null &&
      unitRange(lone.test, unit, 0xdc00, 0xdfff, true),
    lone ?? branch,
    "Expected the lone low surrogate guard.",
  );
  malformed(proof, lone.consequent, lone);
  return successor.bindingId;
}

function scalarExpressionKey(expression: HirExpression): string {
  return JSON.stringify(expression, (key, value) =>
    key === "range" || key === "byteRange" ? undefined : value,
  );
}

/**
 * Prove one uppercase digit. For a mixed decimal/hex range, recognize
 * n + (n < 10 ? 48 : 55) with the same pure nibble at both uses. The two
 * halves are [48,57] and [65,70] even when their interval hull has gaps.
 */
function hexDigit(digit: HirExpression, state: Scalars): void {
  const range = asInteger(scalar(digit, state), digit);
  if (
    (range.min >= 48 && range.max <= 57) ||
    (range.min >= 65 && range.max <= 70)
  )
    return;
  requireProof(
    digit.kind === "binary" &&
      digit.operator === "+" &&
      digit.right.kind === "conditional" &&
      digit.right.test.kind === "binary" &&
      digit.right.test.operator === "<" &&
      numberIs(digit.right.test.right, 10) &&
      numberIs(digit.right.consequent, 48) &&
      numberIs(digit.right.alternate, 55) &&
      scalarExpressionKey(digit.left) ===
        scalarExpressionKey(digit.right.test.left) &&
      asInteger(scalar(digit.left, state), digit.left).max <= 15,
    digit,
    "The escape unit must be an uppercase hexadecimal digit.",
  );
}

/**
 * Admit finite byte branches. Each path issues at most four complete span
 * appends. Conditions and arguments read only established scalar domains.
 */
function triplets(
  proof: Proof,
  statements: readonly HirStatement[],
  state: Scalars,
): Integer {
  let min = 0;
  let max = 0;
  for (const statement of statements) {
    if (statement.kind === "if") {
      asBoolean(scalar(statement.test, state), statement.test);
      const yes = triplets(proof, block(statement.consequent), state);
      const no = triplets(proof, block(statement.alternate), state);
      min += Math.min(yes.min, no.min);
      max += Math.max(yes.max, no.max);
    } else {
      requireProof(
        statement.kind === "expression",
        statement,
        "Only finite branches and triplet appends are admitted here.",
      );
      const append = call(
        proof,
        statement.expression,
        "appendTriplet",
        statement,
      );
      const [percent, hi, lo] = append.arguments;
      requireProof(
        percent?.kind !== "spread" && numberIs(percent, 0x25),
        append,
        "The triplet must begin with a percent sign.",
      );
      for (const digit of [hi, lo]) {
        requireProof(
          digit != null && digit.kind !== "spread",
          append,
          "Expected two scalar escape units.",
        );
        hexDigit(digit, state);
      }
      min++;
      max++;
    }
    requireProof(max <= 4, statement, "A scan iteration exceeds four octets.");
  }
  return { min, max };
}

function proveBody(
  registration: PrivateUriScanRegistration,
  source: string,
  fn: HirFunction,
  imports: ReadonlyMap<number, Operation>,
): PrivateUriScan {
  const [input, flag] = fn.parameters;
  requireProof(
    input != null && flag != null,
    fn,
    "Expected String and Boolean parameters.",
  );
  const proof: Proof = { input: input.bindingId, imports, sites: [] };
  const [length, index, ...rest] = fn.body;
  requireProof(
    length?.kind === "const" &&
      length.disposal == null &&
      length.initializer.kind === "property-get" &&
      length.initializer.key.kind === "string" &&
      length.initializer.key.value === "length" &&
      bindingIs(length.initializer.object, input.bindingId),
    length ?? fn,
    "Expected one immutable length read of the rooted String.",
  );
  // The general frontend represents both .length and ["length"] with the
  // same HIR key. The closed grammar admits the identifier spelling only.
  const key = length.initializer.key.byteRange;
  const bytes = new TextEncoder().encode(source);
  requireProof(
    key != null &&
      length.initializer.byteRange?.end === key.end &&
      new TextDecoder().decode(bytes.subarray(key.start, key.end)) === "length",
    length.initializer,
    "Expected the static .length property.",
  );
  requireProof(
    index?.kind === "let" && numberIs(index.initializer, 0),
    index ?? fn,
    "The private URI scan index must start at zero.",
  );
  const state = new Map<number, Scalar>([[flag.bindingId, "boolean"]]);
  const writable = new Set<number>();
  const booleanLocals: number[] = [];
  for (const local of rest.slice(0, -2)) {
    requireProof(
      local.kind === "let" ||
        (local.kind === "const" && local.disposal == null),
      local,
      "Expected a scalar local before the scan loop.",
    );
    const domain = scalar(local.initializer, state);
    state.set(local.bindingId, domain);
    if (domain === "boolean") booleanLocals.push(local.bindingId);
    if (local.kind === "let") writable.add(local.bindingId);
  }
  const loop = rest.at(-2);
  const end = rest.at(-1);
  requireProof(
    loop?.kind === "while" &&
      comparison(loop.test, "<", index.bindingId, (right) =>
        bindingIs(right, length.bindingId),
      ),
    loop ?? fn,
    "Expected the single scan loop guarded by index < length.",
  );
  requireProof(
    end?.kind === "return" && end.expression == null,
    end ?? fn,
    "The scan must return undefined only after exhaustion.",
  );
  // The index starts at zero. At loop entry it is at most length and the
  // guard gives index < length. Each admitted step follows a read at that
  // index, so its result fits the String cap and preserves the invariant.
  const [first, step, copy, pair, output] = block(loop.body);
  requireProof(
    block(loop.body).length === 5,
    loop.body,
    "Expected the unit read, step, scalar, pair branch and output branch.",
  );
  const unit = assigned(first, loop);
  const point = assigned(copy, loop);
  requireProof(
    writable.has(unit.bindingId) &&
      writable.has(point.bindingId) &&
      state.get(unit.bindingId) !== "boolean" &&
      state.get(point.bindingId) !== "boolean" &&
      unit.bindingId !== point.bindingId &&
      bindingIs(point.value, unit.bindingId),
    point,
    "Expected distinct integer locals for the current unit and scalar.",
  );
  read(proof, unit.value, index.bindingId);
  advance(step, index.bindingId, loop);
  state.set(unit.bindingId, { min: 0, max: 0xffff });
  state.set(point.bindingId, { min: 0, max: 0xffff });
  const successor = provePair(
    proof,
    pair,
    loop,
    unit.bindingId,
    index.bindingId,
    length.bindingId,
    point.bindingId,
    state,
    writable,
  );
  // The successor can hold an earlier iteration's value on the single-unit
  // path. Only the guarded pair calculation may observe it.
  state.delete(successor);
  state.set(point.bindingId, { min: 0, max: 0x10ffff });

  requireProof(
    output?.kind === "if" &&
      output.test.kind === "logical" &&
      output.test.operator === "&&" &&
      comparison(output.test.left, "<=", unit.bindingId, (right) =>
        numberIs(right, 0x7f),
      ),
    output ?? loop,
    "The kept-unit branch must first establish that the unit is ASCII.",
  );
  asBoolean(scalar(output.test, state), output.test);
  const [kept] = block(output.consequent);
  requireProof(
    block(output.consequent).length === 1 && kept?.kind === "expression",
    output.consequent,
    "Expected one kept-unit append.",
  );
  const append = call(proof, kept.expression, "appendKept", kept);
  const arg = append.arguments[0];
  requireProof(
    arg?.kind !== "spread" && bindingIs(arg, unit.bindingId),
    append,
    "Only the current code unit may be appended at the kept site.",
  );
  const escapeBody = output.alternate;
  const escaped = triplets(proof, block(escapeBody), state);
  requireProof(
    escapeBody != null && escaped.min >= 1,
    output,
    "Every escape path must append an octet.",
  );
  return {
    registration,
    function: fn,
    length: length.initializer,
    maximumStringLength: stringLimit,
    escapeBody,
    maximumTriplets: escaped.max,
    booleanLocals,
    sites: proof.sites,
  };
}

function isUriScanOperation(name: string | undefined): name is Operation {
  return name != null && Object.hasOwn(uriScanArities, name);
}

function checkModule(
  node: SyntaxModule,
  registration: PrivateUriScanRegistration,
): void {
  const [fn] = node.body;
  const [entry] = node.exports;
  requireProof(
    node.body.length === 1 &&
      node.exports.length === 1 &&
      node.varNames.length === 0 &&
      !node.importCalls?.length &&
      fn?.kind === "function" &&
      fn.name === registration.exportName &&
      fn.functionKind === "ordinary" &&
      fn.strict === true &&
      fn.simpleParameterList === true &&
      fn.parameters.length === 2 &&
      entry?.kind === "local" &&
      entry.localName === fn.name &&
      entry.exportedName === registration.exportName,
    node,
    "Expected one strict scan function export with two simple parameters.",
  );
  const operations = new Set<string>();
  for (const imported of node.imports) {
    const name = imported.importedName;
    requireProof(
      imported.specifier.value === privateStringModuleId &&
        imported.specifier.attributes == null &&
        !imported.namespace &&
        imported.localName != null &&
        isUriScanOperation(name) &&
        !operations.has(name),
      imported,
      "Expected a unique named import from the private URI scan registry.",
    );
    operations.add(name);
  }
  requireProof(
    operations.size === Object.keys(uriScanArities).length,
    node,
    "The private URI scan import map is incomplete.",
  );
}

/** Resolve and admit the scan before any generic MIR or activation lowering. */
export function provePrivateUriScan(
  graph: ModuleGraph,
  module: SyntaxModule,
): PrivateUriScanResult {
  try {
    const registered = privateUriScanRegistration(graph);
    requireProof(
      registered != null &&
        graph.modules.find(
          (m) =>
            m.canonicalId === graph.entryId &&
            m.moduleKind !== "builtin" &&
            m.syntax === module,
        ) != null,
      module,
      "Unregistered private URI scan graph.",
    );
    const { registration, source } = registered;
    checkModule(module, registration);
    const linked = linkModuleGraph(graph);
    if (linked.graph == null) return { diagnostics: linked.diagnostics };
    const entry = linked.graph.modules.find(
      (m) => m.canonicalId === graph.entryId,
    )!;
    const bindings = new Map<string, Binding>();
    const imports = new Map<number, Operation>();
    for (const imported of entry.imports) {
      const cell = linked.graph.cells.find(
        (candidate) => candidate.id === imported.cellId,
      );
      requireProof(
        cell?.moduleId === privateStringModuleId &&
          isUriScanOperation(cell.localName),
        module,
        "Unregistered private URI scan import cell.",
      );
      imports.set(cell.id, cell.localName);
      bindings.set(imported.localName, {
        id: cell.id,
        name: imported.localName,
        importedBinding: true,
        mutable: false,
      });
    }
    const resolved = buildSeededHir(
      {
        kind: "program",
        body: module.body,
        range: module.range,
        sourceId: graph.entryId,
        strict: true,
      },
      { bindings, nextBindingId: linked.graph.cells.length, moduleBody: true },
    );
    if (!resolved.program) return { diagnostics: resolved.diagnostics };
    const [fn] = resolved.program.functions;
    requireProof(
      resolved.program.functions.length === 1 &&
        fn != null &&
        resolved.program.body.length === 1 &&
        resolved.program.body[0]?.kind === "function-init",
      module,
      "Unexpected private URI scan function or module effect.",
    );
    const uriScan = proveBody(registration, source, fn, imports);
    freezeUriScanTree(uriScan);
    provedScans.add(uriScan);
    return { diagnostics: [], uriScan };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return {
      diagnostics: [sourceDiagnostic(graph.entryId, error.site, error.message)],
    };
  }
}
