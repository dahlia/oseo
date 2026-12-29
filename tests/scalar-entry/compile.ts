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

import {
  buildModuleGraph,
  compilePrivateFfiEntry,
  createFfiModuleLoader,
  ffiAdapterName,
  renderDiagnostic,
  type Diagnostic,
  type FfiBinding,
  type FfiInteger,
  type HirExpression,
  type HirFunction,
  type HirStatement,
  type RegisteredFfiModule,
  type SourceInput,
} from "../../packages/compiler/src/index.ts";
import { fileModuleResolver } from "../../packages/host/src/index.ts";
import {
  babelModuleFrontend,
  inspectPrivateFfiEntry,
} from "../../packages/parser-babel/src/index.ts";

type Kind = "number" | "boolean";

/** Supplied by the native inclusion site, independently of source hints. */
export interface Signature {
  readonly parameters: readonly Kind[];
  readonly result: Kind;
}

/** A source refusal is terminal. Never publish a partial header. */
export class ScalarError extends Error {
  readonly diagnostic: Diagnostic;

  constructor(diagnostic: Diagnostic) {
    super(renderDiagnostic(diagnostic));
    this.diagnostic = diagnostic;
  }
}

type Site = Pick<HirFunction, "range" | "byteRange">;

function requireScalar(
  sourceId: string,
  site: Site,
  condition: boolean | undefined,
  message: string,
): asserts condition {
  if (!condition) {
    throw new ScalarError({
      code: "OSEO1001",
      sourceId,
      range: site.range,
      byteRange: site.byteRange ?? { start: 0, end: 0 },
      message,
    });
  }
}

/** One private module whose export becomes the C function `symbol`. */
export interface MergedEntry {
  readonly input: SourceInput;
  readonly exportName: string;
  readonly symbol: string;
  readonly signature: Signature;
}

/** Check one private module and emit only the closed, resolved subset. */
export async function compileScalar(
  input: SourceInput,
  signature: Signature,
  module?: RegisteredFfiModule,
): Promise<string> {
  const fn = await resolve(input, "scalar", signature, module);
  const { header, body } = emit(input.sourceId, fn, signature, module);
  return [...header, ...body, ""].join("\n");
}

/**
 * Emit entries that each replace a static C helper of their includer.
 * They keep the helper's storage class, so the C compiler decides whether
 * to merge them exactly as it did for the helper. The adapters never form a
 * frame of their own. The including unit must disable floating-point
 * contraction, as every runtime source does.
 */
export async function compileMergedScalars(
  entries: readonly MergedEntry[],
  module?: RegisteredFfiModule,
): Promise<string> {
  const headers = new Set<string>();
  const bodies: string[] = [];
  // The signed-word helper already has a name in the same namespace.
  const symbols = new Set(["oseo_scalar_signed"]);
  for (const { input, exportName, symbol, signature } of entries) {
    if (!/^oseo_scalar_[a-z][a-z0-9_]*$/u.test(symbol) || symbols.has(symbol)) {
      throw new Error("Expected a unique scalar entry symbol.");
    }
    symbols.add(symbol);
    // eslint-disable-next-line no-await-in-loop -- Report the first refusal.
    const fn = await resolve(input, exportName, signature, module);
    const emitted = emit(input.sourceId, fn, signature, module, symbol);
    for (const part of emitted.header) headers.add(part);
    bodies.push(...emitted.body);
  }
  return [...headers, ...bodies, ""].join("\n");
}

/** Admit one entry function and resolve its calls to registered bindings. */
async function resolve(
  input: SourceInput,
  exportName: string,
  signature: Signature,
  module?: RegisteredFfiModule,
): Promise<HirFunction> {
  const { sourceId } = input;
  const inspected = inspectPrivateFfiEntry(input, exportName);
  if (inspected.diagnostics[0]) throw new ScalarError(inspected.diagnostics[0]);
  const modules = module ? [module] : [];
  const record = {
    diagnostics: [],
    source: { ...input, sourceHash: "private-scalar" },
  };
  const loaded = await buildModuleGraph(
    babelModuleFrontend,
    createFfiModuleLoader(new Map([[sourceId, record]]), modules),
    fileModuleResolver,
    sourceId,
  );
  if (!loaded.graph) throw new ScalarError(loaded.diagnostics[0]!);
  const node = loaded.graph.modules.find((m) => m.canonicalId === sourceId);
  if (!node || node.moduleKind === "builtin") throw new Error("Missing entry");
  const [entry] = node.syntax.body;
  requireScalar(
    sourceId,
    entry ?? node.syntax,
    entry?.kind === "function" &&
      entry.simpleParameterList &&
      entry.parameters.length === signature.parameters.length,
    "Expected simple scalar parameters matching the registered arity.",
  );
  const compiled = compilePrivateFfiEntry(
    loaded.graph,
    modules,
    inspected.calls,
  );
  if (!compiled.hir) throw new ScalarError(compiled.diagnostics[0]!);
  const [fn] = compiled.hir.functions;
  requireScalar(
    sourceId,
    entry,
    fn && compiled.hir.functions.length === 1,
    "Nested scalar functions are unsupported.",
  );
  return fn;
}

/** Inclusive bounds of a Number that is always an integer or a zero. */
interface Integers {
  readonly min: number;
  readonly max: number;
}

interface Value {
  readonly kind: Kind;
  readonly code: string;
  /** Known only in merged entries, from literals, results and operators. */
  readonly integers?: Integers | undefined;
}

const uint32: Integers = { min: 0, max: 4294967295 };
const int32: Integers = { min: -2147483648, max: 2147483647 };

/** Keep bounds only while every integer in them is exact. */
function exact(...bounds: readonly number[]): Integers | undefined {
  const min = Math.min(...bounds);
  const max = Math.max(...bounds);
  return Number.isSafeInteger(min) && Number.isSafeInteger(max)
    ? { min, max }
    : undefined;
}

/** Bound the result of one operator over known integers. */
function integersOf(op: string, a: Value, b: Value): Integers | undefined {
  const x = a.integers;
  const y = b.integers;
  const count = y && y.min === y.max && y.min >= 0 && y.min < 32 ? y.min : 0;
  switch (op) {
    case "&": {
      const masks = [x, y].filter((m) => m && m.min >= 0 && m.max <= int32.max);
      return masks.length > 0
        ? { min: 0, max: Math.min(...masks.map((m) => m!.max)) }
        : int32;
    }
    case "|":
    case "^":
    case "<<":
    case ">>":
      return int32;
    case ">>>":
      return { min: 0, max: Math.floor(uint32.max / 2 ** count) };
    default:
      if (!x || !y) return undefined;
      if (op === "+") return exact(x.min + y.min, x.max + y.max);
      if (op === "-") return exact(x.min - y.max, x.max - y.min);
      if (op !== "*") return undefined;
      return exact(x.min * y.min, x.min * y.max, x.max * y.min, x.max * y.max);
  }
}

const types = { number: "double", boolean: "bool" };
const bits = (value: string) => `oseo_internal_number_to_uint32(${value})`;

/**
 * Convert to a 32-bit word. C's conversion to an unsigned type is modular
 * for every int64_t, so known integers need no runtime call.
 */
function word({ code, integers }: Value): string {
  if (!integers) return bits(code);
  return integers.min >= 0 && integers.max <= uint32.max
    ? `(uint32_t)${code}`
    : `(uint32_t)(int64_t)${code}`;
}

/** Use unsigned shifts even for sign extension. Never shift by 32. */
function bitwise(operator: string, a: string, b: string): string {
  const shift = `(${b} & 31u)`;
  if (operator === ">>>") return `(double)(${a} >> ${shift})`;
  if (operator === ">>") {
    return (
      `oseo_scalar_signed((${a} >> 31u) ? ~(~${a} >> ${shift})` +
      ` : (${a} >> ${shift}))`
    );
  }
  const rhs = operator === "<<" ? shift : b;
  return `oseo_scalar_signed(${a} ${operator} ${rhs})`;
}

function arithmetic(op: string, left: Value, right: Value): string {
  const a = left.code;
  const b = right.code;
  switch (op) {
    case "**":
      return `oseo_internal_number_exponentiate(${a}, ${b})`;
    case "%":
      return (
        `!isfinite(${a}) || isnan(${b}) || ${b} == 0.0 ? NAN : ` +
        `isinf(${b}) ? ${a} : fmod(${a}, ${b})`
      );
    case "/":
      return (
        `${b} != 0.0 ? ${a} / ${b} : ` +
        `${a} == 0.0 || isnan(${a}) ? NAN : ` +
        `copysign((double)INFINITY, copysign(1.0, ${a}) * copysign(1.0, ${b}))`
      );
    case "+":
    case "-":
    case "*":
      return `${a} ${op} ${b}`;
    default:
      return bitwise(op, word(left), word(right));
  }
}

/** A C integer result that a Number represents and a word can hold. */
function numberInteger(result: FfiBinding["result"]): FfiInteger | undefined {
  switch (result) {
    case "int":
    case "double":
    case "void":
      return undefined;
    default:
      return result.kind === "integer" &&
        result.carrier === "number" &&
        result.bits <= 32
        ? result
        : undefined;
  }
}

/** One emitted entry, with the shared declarations that it needs. */
interface Emitted {
  readonly header: readonly string[];
  readonly body: readonly string[];
}

function emit(
  id: string,
  fn: HirFunction,
  signature: Signature,
  module?: RegisteredFfiModule,
  merged?: string,
): Emitted {
  const header = [
    '#include "runtime_internal.h"',
    "#include <math.h>",
    "#include <limits.h>",
    '_Static_assert(UINT_MAX == UINT32_MAX, "32-bit unsigned required");',
  ];
  const lines: string[] = [];
  const locals = new Map<number, Value>();
  const mutable = new Set<number>();
  const parameters = fn.parameters.map(({ bindingId }, index) => {
    const kind = signature.parameters[index]!;
    const code = `v${bindingId}`;
    locals.set(bindingId, { kind, code });
    lines.push(`(void)${code};`);
    return `${types[kind]} ${code}`;
  });
  const args = parameters.join(", ") || "void";
  // GCC would otherwise be free to give a helper its own frame.
  const linkage = merged
    ? "static inline __attribute__((always_inline)) "
    : "static ";
  const signed = `${linkage}double oseo_scalar_signed(uint32_t u) {
    return u >= 2147483648u ? (double)u - 4294967296.0 : (double)u;
}`;
  const used = new Set<string>();

  // Bind computed operands before starting the next one. A volatile product
  // keeps the following addition from fusing with the multiply. A merged
  // entry relies on -ffp-contract=off instead, because AddressSanitizer
  // gives each volatile object a redzone in the caller's frame.
  function temp(
    kind: Kind,
    rhs: string,
    product = false,
    integers?: Integers,
  ): Value {
    const code = `t${lines.length}`;
    const prefix = product && !merged ? "volatile " : "";
    lines.push(`${prefix}${types[kind]} ${code} = ${rhs};`);
    return { kind, code, integers: merged ? integers : undefined };
  }

  function expression(node: HirExpression): Value {
    switch (node.kind) {
      case "binding": {
        const local = locals.get(node.bindingId);
        requireScalar(
          id,
          node,
          local != null,
          "Expected an initialized scalar.",
        );
        return local;
      }
      case "number":
        requireScalar(
          id,
          node,
          Number.isFinite(node.value),
          "Expected a finite scalar literal.",
        );
        return temp(
          "number",
          node.value.toExponential(),
          false,
          exact(node.value),
        );
      case "boolean":
        return temp("boolean", String(node.value));
      case "unary": {
        const value = expression(node.argument);
        const op = node.operator;
        requireScalar(
          id,
          node,
          value.kind === "boolean"
            ? op === "!"
            : op === "+" || op === "-" || op === "~",
          "Invalid scalar unary operation.",
        );
        if (op === "~") {
          const code = `oseo_scalar_signed(~${word(value)})`;
          return temp("number", code, false, int32);
        }
        const known = value.integers;
        const sign = op === "-" ? -1 : 1;
        return temp(
          value.kind,
          op + value.code,
          false,
          known && exact(sign * known.min, sign * known.max),
        );
      }
      case "binary": {
        const a = expression(node.left);
        const op = node.operator;
        // ToUint32 truncates directly inside this half-open interval.
        // Both comparisons reject NaN. Converting back from uint32_t
        // makes either sign of zero positive.
        if (
          !a.integers &&
          op === ">>>" &&
          node.right.kind === "number" &&
          node.right.value === 0 &&
          a.kind === "number"
        ) {
          const x = a.code;
          return temp(
            "number",
            `(double)(${x} >= 0.0 && ${x} < 4294967296.0` +
              ` ? (uint32_t)${x} : ${bits(x)})`,
            false,
            uint32,
          );
        }
        const b = expression(node.right);
        const equality = op === "===" || op === "!==";
        requireScalar(
          id,
          node,
          a.kind === b.kind && (equality || a.kind === "number"),
          "Expected matching scalar operands.",
        );
        if (equality || ["<", "<=", ">", ">="].includes(op)) {
          const compare = equality ? op.slice(0, 2) : op;
          return temp("boolean", `${a.code} ${compare} ${b.code}`);
        }
        requireScalar(
          id,
          node,
          [
            "+",
            "-",
            "*",
            "/",
            "%",
            "**",
            "&",
            "|",
            "^",
            "<<",
            ">>",
            ">>>",
          ].includes(op),
          "Unsupported scalar operator.",
        );
        return temp(
          "number",
          arithmetic(op, a, b),
          op === "*",
          integersOf(op, a, b),
        );
      }
      case "call": {
        const target = node.target;
        requireScalar(
          id,
          node,
          module && target.kind === "internal-ffi",
          "Expected a registered direct scalar call.",
        );
        const { abiVersion, moduleIndex, declaration } = module;
        const binding = declaration.bindings.find(
          (_, index) =>
            ffiAdapterName(abiVersion, moduleIndex, index) === target.adapter,
        );
        // A Number holds every value of these types, and none is a NaN.
        const integer =
          merged && binding ? numberInteger(binding.result) : undefined;
        requireScalar(
          id,
          node,
          binding &&
            (binding.result === "double" || integer) &&
            !binding.call &&
            !binding.success &&
            binding.parameters.every((p) => p.kind === "double") &&
            node.arguments.length === binding.parameters.length,
          "Expected an exact double signature.",
        );
        const values = node.arguments.map((arg) => {
          requireScalar(id, arg, arg.kind !== "spread", "Unexpected spread.");
          return expect(arg, "number");
        });
        const name = target.adapter + "_scalar";
        if (!used.has(name)) {
          used.add(name);
          const symbol = binding.symbol;
          const prototype = values.map(() => "double").join(", ") || "void";
          const other = values.length ? "void" : "int";
          const params = values.map((_, i) => `double a${i}`).join(", ");
          const list = values
            .map((_, i) => `isnan(a${i}) ? NAN : a${i}`)
            .join(", ");
          const type = integer?.cType ?? "double";
          header.push(
            `#include "${declaration.header}"`,
            [
              `_Static_assert(!_Generic(&${symbol},`,
              `    ${type} (*)(${other}): 1, default: 0),` +
                ' "Missing prototype");',
              `${linkage}double ${name}(${params || "void"}) {`,
              `    ${type} result = _Generic(&${symbol},`,
              `        ${type} (*)(${prototype}): &${symbol})(${list});`,
              integer
                ? "    return (double)result;"
                : "    return isnan(result) ? NAN : result;",
              "}",
            ].join("\n"),
          );
        }
        const span = integer && 2 ** integer.bits;
        return temp(
          "number",
          `${name}(${values.join(", ")})`,
          false,
          span
            ? integer.signed
              ? exact(-span / 2, span / 2 - 1)
              : exact(0, span - 1)
            : undefined,
        );
      }
      default:
        return refusal(node);
    }
  }

  function refusal(site: Site): never {
    requireScalar(id, site, false, "Unsupported scalar operation.");
  }

  function expect(node: HirExpression, kind: Kind): string {
    const result = expression(node);
    requireScalar(id, node, kind === result.kind, `Expected ${kind}.`);
    return result.code;
  }

  function block(body: readonly HirStatement[], loop: boolean): boolean {
    let returns = false;
    lines.push("{");
    for (const node of body) returns = statement(node, loop) || returns;
    lines.push("}");
    return returns;
  }

  function statement(s: HirStatement, loop: boolean): boolean {
    switch (s.kind) {
      case "block":
        return block(s.body, loop);
      case "return":
        requireScalar(id, s, s.expression != null, "Missing scalar result.");
        lines.push(`return ${expect(s.expression, signature.result)};`);
        return true;
      case "if": {
        lines.push(`if (${expect(s.test, "boolean")})`);
        const yes = block([s.consequent], loop);
        if (!s.alternate) return false;
        lines.push("else");
        return block([s.alternate], loop) && yes;
      }
      case "const":
      case "let": {
        requireScalar(
          id,
          s,
          s.kind === "let" || !s.disposal,
          "No managed scalar locals.",
        );
        const value = expression(s.initializer);
        const code = `v${s.bindingId}`;
        // An assignment can leave the bounds of a mutable local.
        const integers = s.kind === "const" ? value.integers : undefined;
        locals.set(s.bindingId, { kind: value.kind, code, integers });
        if (s.kind === "let") mutable.add(s.bindingId);
        lines.push(
          `${types[value.kind]} ${code} = ${value.code};`,
          `(void)${code};`,
        );
        return false;
      }
      case "expression": {
        const assignment = s.expression;
        requireScalar(
          id,
          s,
          assignment.kind === "binding-set" &&
            mutable.has(assignment.bindingId),
          "Expected mutable scalar local.",
        );
        const local = locals.get(assignment.bindingId)!;
        lines.push(`${local.code} = ${expect(assignment.value, local.kind)};`);
        return false;
      }
      case "for": {
        const counter = s.declarations?.[0];
        const { test, update } = s;
        requireScalar(
          id,
          s,
          !loop &&
            !s.init &&
            s.declarations?.length === 1 &&
            counter?.kind === "binding" &&
            counter.declarationKind === "let" &&
            counter.initializer.kind === "number" &&
            counter.initializer.value === 0 &&
            test?.kind === "binary" &&
            test.operator === "<" &&
            test.left.kind === "binding" &&
            test.left.bindingId === counter.bindingId &&
            test.right.kind === "number" &&
            Number.isInteger(test.right.value) &&
            test.right.value >= 0 &&
            test.right.value <= 32 &&
            update?.kind === "binding-step" &&
            update.operator === "++" &&
            update.bindingId === counter.bindingId,
          "Expected a bounded scalar loop.",
        );
        const v = `v${counter.bindingId}`;
        locals.set(counter.bindingId, { kind: "number", code: v });
        lines.push(`for (double ${v}=0; ${v}<${test.right.value}; ++${v})`);
        block([s.body], true);
        return false;
      }
      default:
        return refusal(s);
    }
  }

  requireScalar(
    id,
    fn,
    block(fn.body, false),
    "Scalar entry may fall through.",
  );
  if (lines.some((line) => line.includes("oseo_scalar_signed("))) {
    header.push(signed);
  }
  return {
    header,
    body: [
      // Keep the scalar body and adapter out of the caller's frame.
      ...(merged ? [] : ["__attribute__((noinline))"]),
      `static ${types[signature.result]} ${merged ?? "oseo_scalar"}(${args}) {`,
      ...lines,
      "}",
    ],
  };
}
