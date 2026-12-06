/*
 * Oseo, an ahead-of-time compiler for JavaScript and TypeScript.
 * Copyright (C) 2026 Hong Minhee <https://hongminhee.org/>
 *
 * The fixed C templates incorporated into compiled programs are under
 * the MIT license. The GPL notice covers the surrounding code. See
 * docs/runtime-support-surface.md for the licensing boundary.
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

// Fixed C output templates are MIT (../MIT-LICENSE.txt).

import {
  isProvedPrivateUriScan,
  type HirExpression,
  type HirStatement,
  type PrivateUriScan,
} from "@oseo/compiler";
import { emittedCNotice } from "./emitted-c.ts";

/** Version of the mapping from the proved operations to the URI C site. */
export const privateUriScanMapping = "oseo-private-uri-scan-mapping/1";

/**
 * Emit the body of uri_encode(). The C caller owns the input root and
 * builder. Each read reacquires the String, and each append borrows only
 * the fixed-size span for the duration of one checked builder call.
 */
export function emitPrivateUriScan(scan: PrivateUriScan): string {
  if (!isProvedPrivateUriScan(scan)) {
    throw new Error("Expected a proved private URI scan.");
  }
  const [, flag] = scan.function.parameters;
  const booleans = new Set(scan.booleanLocals);
  const sites = new Map(
    scan.sites.map(({ call, operation }) => [call, operation]),
  );
  const name = (id: number): string =>
    id === flag!.bindingId ? "escape_reserved" : `scan_${id}`;
  const lines: string[] = [
    emittedCNotice,
    `/* ${privateUriScanMapping} */`,
    // The proof admits nonnegative int32 results and shifts of at most 31.
    // uint32_t preserves those results and the narrower UTF-16 reads fit
    // uint16_t. The String cap bounds both the last read and the index step.
    "_Static_assert(",
    `    OSEO_MAX_STRING_LENGTH <= UINT32_C(${scan.maximumStringLength}) &&`,
    `    SIZE_MAX >= UINT32_C(${scan.maximumStringLength}),`,
    '    "The URI scan needs the proved String index range."',
    ");",
    "(void)escape_reserved;",
  ];

  function expression(value: HirExpression): string {
    if (value === scan.length) {
      return "(uint32_t)string_object(string_value)->length";
    }
    switch (value.kind) {
      case "boolean":
        return String(value.value);
      case "number":
        return `UINT32_C(${value.value})`;
      case "binding":
        return name(value.bindingId);
      case "binding-set":
        return `${name(value.bindingId)} = ${expression(value.value)}`;
      case "binary": {
        const op = value.operator;
        const left = expression(value.left);
        const right = expression(value.right);
        const ordered = op === "<" || op === "<=" || op === ">" || op === ">=";
        if (
          (ordered || op === "===" || op === "!==") &&
          value.left.kind === "binding" &&
          value.right.kind === "binding" &&
          value.left.bindingId === value.right.bindingId
        ) {
          // All admitted scalar values compare equal to themselves.
          return String(op === "===" || op === "<=" || op === ">=");
        }
        if (ordered) {
          // Both operands fit int32_t. Keep admitted comparisons against
          // zero valid under the host compiler's unsigned-range warnings.
          return `((int32_t)${left} ${op} (int32_t)${right})`;
        }
        const operator =
          op === "===" ? "==" : op === "!==" ? "!=" : op === ">>>" ? ">>" : op;
        return `(${left} ${operator} ${right})`;
      }
      case "logical":
        return (
          `(${expression(value.left)} ${value.operator} ` +
          `${expression(value.right)})`
        );
      case "unary":
        return `(!${expression(value.argument)})`;
      case "conditional":
        return (
          `(${expression(value.test)} ? ${expression(value.consequent)} : ` +
          `${expression(value.alternate)})`
        );
      case "call":
        if (sites.get(value) === "codeUnitAt") {
          // The original source's guard dominates each indexed load.
          const offset = value.arguments[1]!;
          if (offset.kind === "spread") break;
          const index = expression(offset);
          return `(uint32_t)string_object(string_value)->units[${index}]`;
        }
        break;
    }
    throw new Error("Unexpected expression in the proved URI scan.");
  }

  function statement(value: HirStatement, indent: string): void {
    const line = (code: string): void => {
      lines.push(indent + code);
    };
    switch (value.kind) {
      case "const":
      case "let": {
        const type = booleans.has(value.bindingId) ? "bool" : "uint32_t";
        const local = name(value.bindingId);
        line(`${value.kind === "const" ? "const " : ""}${type} ${local} =`);
        line(`    ${expression(value.initializer)};`);
        // The grammar allows source variations that leave a local unused.
        line(`(void)${local};`);
        return;
      }
      case "block":
        line("{");
        for (const child of value.body) statement(child, indent + "    ");
        line("}");
        return;
      case "while":
      case "if": {
        const test = expression(value.test);
        // Composite Boolean expressions already have their controlling
        // parentheses. Clang warns about an extra pair around equality.
        line(`${value.kind} ${test.startsWith("(") ? test : `(${test})`}`);
        body(value.kind === "while" ? value.body : value.consequent, indent);
        if (value.kind === "if" && value.alternate != null) {
          line("else");
          body(value.alternate, indent);
        }
        return;
      }
      case "return":
        if (value.expression == null) {
          line("return normal(oseo_undefined());");
          return;
        }
        if (
          value.expression.kind === "call" &&
          sites.get(value.expression) === "unpairedSurrogate"
        ) {
          line("return uri_error(context,");
          line('    "URI encoding received an unpaired surrogate.");');
          return;
        }
        break;
      case "expression": {
        const expr = value.expression;
        if (expr.kind !== "call") {
          line(`${expression(expr)};`);
          return;
        }
        const operation = sites.get(expr);
        if (operation !== "appendKept" && operation !== "appendTriplet") break;
        const width = operation === "appendKept" ? 1 : 3;
        line("{");
        line(`    const uint16_t span[${width}] = {`);
        for (const unit of expr.arguments) {
          if (unit.kind === "spread") throw new Error("Unexpected spread.");
          line(`        (uint16_t)${expression(unit)},`);
        }
        line("    };");
        line("    OseoResult appended = oseo_internal_string_builder_append(");
        line(`        context, builder, span, ${width}u);`);
        line("    if (appended.status != OSEO_STATUS_NORMAL) return appended;");
        line("}");
        return;
      }
    }
    throw new Error("Unexpected statement in the proved URI scan.");
  }

  function body(value: HirStatement, indent: string): void {
    lines.push(indent + "{");
    for (const child of value.kind === "block" ? value.body : [value]) {
      statement(child, indent + "    ");
    }
    lines.push(indent + "}");
  }

  for (const node of scan.function.body) statement(node, "");
  return lines.join("\n") + "\n";
}
