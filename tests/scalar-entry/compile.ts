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

/** Check one private module and emit only the closed, resolved subset. */
export async function compileScalar(
  input: SourceInput,
  signature: Signature,
  module?: RegisteredFfiModule,
): Promise<string> {
  const { sourceId } = input;
  const inspected = inspectPrivateFfiEntry(input, "scalar");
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
  return emit(sourceId, fn, signature, module);
}

interface Value {
  readonly kind: Kind;
  readonly code: string;
}

const types = { number: "double", boolean: "bool" };
const bits = (value: string) => `oseo_internal_number_to_uint32(${value})`;

/** Use unsigned shifts even for sign extension. Never shift by 32. */
function bitwise(operator: string, left: string, right: string): string {
  const a = bits(left);
  const b = bits(right);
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

function arithmetic(op: string, a: string, b: string): string {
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
      return bitwise(op, a, b);
  }
}

function emit(
  id: string,
  fn: HirFunction,
  signature: Signature,
  module?: RegisteredFfiModule,
): string {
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
  const signed = `static double oseo_scalar_signed(uint32_t u) {
    return u >= 2147483648u ? (double)u - 4294967296.0 : (double)u;
}`;
  const used = new Set<string>();

  // Bind computed operands before starting the next one. A volatile product
  // keeps the following addition from fusing with the multiply.
  function temp(kind: Kind, rhs: string, product = false): Value {
    const code = `t${lines.length}`;
    const prefix = product ? "volatile " : "";
    lines.push(`${prefix}${types[kind]} ${code} = ${rhs};`);
    return { kind, code };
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
        return temp("number", node.value.toExponential());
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
        return temp(
          value.kind,
          op === "~"
            ? `oseo_scalar_signed(~${bits(value.code)})`
            : op + value.code,
        );
      }
      case "binary": {
        const a = expression(node.left);
        const op = node.operator;
        // ToUint32 truncates directly inside this half-open interval.
        // Both comparisons reject NaN. Converting back from uint32_t
        // makes either sign of zero positive.
        if (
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
        return temp("number", arithmetic(op, a.code, b.code), op === "*");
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
        requireScalar(
          id,
          node,
          binding &&
            binding.result === "double" &&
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
          header.push(
            `#include "${declaration.header}"`,
            `_Static_assert(!_Generic(&${symbol},`,
            `    double (*)(${other}): 1, default: 0), "Missing prototype");`,
            `static double ${name}(${params || "void"}) {`,
            `    double result = _Generic(&${symbol},`,
            `        double (*)(${prototype}): &${symbol})(${list});`,
            "    return isnan(result) ? NAN : result;",
            "}",
          );
        }
        return temp("number", `${name}(${values.join(", ")})`);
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
        locals.set(s.bindingId, { kind: value.kind, code });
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
  return [
    ...header,
    // Keep the scalar body and adapter out of the caller's frame.
    "__attribute__((noinline))",
    `static ${types[signature.result]} oseo_scalar(${args}) {`,
    ...lines,
    "}",
    "",
  ].join("\n");
}
