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

import { intrinsicGlobalObjectName } from "./hir.ts";
import type {
  HirBindingPattern,
  HirCallArgument,
  HirClassField,
  HirExpression,
  HirGlobalRead,
  HirPrivateName,
  HirProgram,
  HirStatement,
  HirWithBindingReference,
  HirWithGlobalObjectFallback,
} from "./hir.ts";
import type { SourceRange } from "./source.ts";
import type { Hint } from "./syntax.ts";
export function rangeText(range: SourceRange): string {
  return (
    `${range.start.line}:${range.start.column}-` +
    `${range.end.line}:${range.end.column}`
  );
}

function hintText(hints: readonly Hint[]): string {
  if (hints.length === 0) return "";
  return ` hints=[${hints
    .map((hint) => `${hint.provenance}:${hint.name}`)
    .join(",")}]`;
}

export function numberText(value: number): string {
  if (Object.is(value, -0)) return "-0";
  return String(value);
}

function printHirPrivateName(privateName: HirPrivateName): string {
  return `%b${privateName.bindingId} ${privateName.name}`;
}

function printHirClassElementKey(key: HirClassField["key"]): string {
  return key.kind === "private-name"
    ? printHirPrivateName(key.privateName)
    : printHirExpression(key);
}

function printHirCallArgument(argument: HirCallArgument): string {
  return argument.kind === "spread"
    ? `...${printHirExpression(argument.argument)}`
    : printHirExpression(argument);
}

function withObjectText(objectBindingIds: readonly number[]): string {
  return objectBindingIds.map((bindingId) => `%b${bindingId}`).join(" -> ");
}

/**
 * The realm global-object fallback of an all-miss `with` write, or the
 * empty string for a hidden-cell fallback, which prints nothing.
 */
function withGlobalFallbackText(
  fallback: HirWithBindingReference | HirWithGlobalObjectFallback,
): string {
  if (!("objectBindingId" in fallback)) return "";
  const target = `%b${fallback.objectBindingId}(${intrinsicGlobalObjectName})`;
  return (
    ` fallback ${target}[${JSON.stringify(fallback.name)}]` +
    (fallback.read == null ? "" : ` read ${printHirExpression(fallback.read)}`)
  );
}

/**
 * Spell a global identifier read as the record operations it performs, in
 * order: ResolveBinding's HasProperty, then GetBindingValue's HasProperty
 * and Get. Lowering evaluates the object and key once for all three, which
 * the printed conditional leaves out because no step can observe it.
 */
function globalReadSteps(expression: HirGlobalRead): HirExpression {
  const { object, range } = expression;
  const key: HirExpression = { kind: "string", range, value: expression.name };
  const exists: HirExpression = {
    kind: "binary",
    left: key,
    operator: "in",
    range,
    right: object,
  };
  const fallback = expression.globalReference.strictFallback;
  return {
    alternate: expression.unresolvable,
    consequent: {
      alternate:
        fallback == null
          ? { kind: "undefined", range }
          : { ...fallback, kind: "binding", range },
      consequent: { key, kind: "property-get", object, range },
      kind: "conditional",
      range,
      test: exists,
    },
    kind: "conditional",
    range,
    test: exists,
  };
}

function printHirExpression(expression: HirExpression): string {
  if (expression.kind === "global-environment") {
    return `global-environment ${JSON.stringify(expression.name)}`;
  }
  if (expression.kind === "binding-set") {
    return (
      `%b${expression.bindingId} ${expression.name} = ` +
      printHirExpression(expression.value)
    );
  }
  if (expression.kind === "binding-update") {
    return (
      `%b${expression.bindingId} ${expression.name} ` +
      `${expression.operator}= ${printHirExpression(expression.value)}`
    );
  }
  if (expression.kind === "binding-step") {
    const target = `%b${expression.bindingId} ${expression.name}`;
    return expression.prefix
      ? `${expression.operator}${target}`
      : `${target}${expression.operator}`;
  }
  if (expression.kind === "with-set" || expression.kind === "with-update") {
    const operator =
      expression.kind === "with-set" ? "=" : `${expression.operator}=`;
    return (
      `with[${withObjectText(expression.objectBindingIds)}] ` +
      `${expression.name} ${operator} ` +
      printHirExpression(expression.value) +
      withGlobalFallbackText(expression.fallback)
    );
  }
  if (expression.kind === "with-step") {
    const target =
      `with[${withObjectText(expression.objectBindingIds)}] ` + expression.name;
    return (
      (expression.prefix
        ? `${expression.operator}${target}`
        : `${target}${expression.operator}`) +
      withGlobalFallbackText(expression.fallback)
    );
  }
  if (expression.kind === "destructuring-set") {
    return (
      `write ${printHirBindingPattern(expression.pattern)} = ` +
      printHirExpression(expression.value)
    );
  }
  if (expression.kind === "array") {
    return (
      "[" +
      expression.elements
        .map((element) =>
          element == null
            ? "<hole>"
            : element.kind === "spread"
              ? `...${printHirExpression(element.argument)}`
              : printHirExpression(element),
        )
        .join(", ") +
      "]"
    );
  }
  if (expression.kind === "template-object") {
    const cooked = expression.cooked
      .map((piece) => (piece == null ? "undefined" : JSON.stringify(piece)))
      .join(", ");
    const raw = expression.raw.map((piece) => JSON.stringify(piece)).join(", ");
    return `template [${cooked}] raw [${raw}]`;
  }
  if (expression.kind === "binding") {
    return `%b${expression.bindingId}(${expression.name})`;
  }
  if (expression.kind === "with-get") {
    return (
      `with[${withObjectText(expression.objectBindingIds)}] ` +
      `${expression.name} fallback ${printHirExpression(expression.fallback)}`
    );
  }
  if (expression.kind === "with-delete") {
    return (
      `delete with[${withObjectText(expression.objectBindingIds)}] ` +
      `${expression.name} fallback ${printHirExpression(expression.fallback)}`
    );
  }
  if (expression.kind === "error-intrinsic") {
    return `intrinsic ${expression.errorName}`;
  }
  if (expression.kind === "symbol-intrinsic") {
    return "intrinsic Symbol";
  }
  if (expression.kind === "function-intrinsic") {
    return "intrinsic Function";
  }
  if (expression.kind === "iterator-intrinsic") {
    return "intrinsic Iterator";
  }
  if (expression.kind === "agent-hole") {
    return `agent hole ${expression.index}`;
  }
  if (expression.kind === "function") {
    return `function @f${expression.functionId} ${expression.name}`;
  }
  if (expression.kind === "this") return `this ${expression.thisMode}`;
  if (expression.kind === "new-target") return "new.target";
  if (expression.kind === "undefined" || expression.kind === "null") {
    return expression.kind;
  }
  if (expression.kind === "string") return JSON.stringify(expression.value);
  if (expression.kind === "bigint") {
    const prefix =
      expression.radix === 2
        ? "0b"
        : expression.radix === 8
          ? "0o"
          : expression.radix === 16
            ? "0x"
            : "";
    return `${prefix}${expression.digits}n`;
  }
  if (expression.kind === "regexp") {
    return (
      `regexp /${expression.matcher.source}/${expression.matcher.flags.text}` +
      ` (${expression.matcher.instructions.length} instructions)`
    );
  }
  if (expression.kind === "number") return numberText(expression.value);
  if (expression.kind === "boolean") return String(expression.value);
  if (expression.kind === "unary") {
    const spacing = expression.operator.length > 1 ? " " : "";
    return (
      `(${expression.operator}${spacing}` +
      `${printHirExpression(expression.argument)})`
    );
  }
  if (expression.kind === "binary" || expression.kind === "logical") {
    const left = printHirExpression(expression.left);
    const operator = String(expression.operator);
    const right = printHirExpression(expression.right);
    return `(${left} ${operator} ${right})`;
  }
  if (expression.kind === "conditional") {
    const test = printHirExpression(expression.test);
    const consequent = printHirExpression(expression.consequent);
    const alternate = printHirExpression(expression.alternate);
    return `(${test} ? ${consequent} : ${alternate})`;
  }
  if (expression.kind === "global-read") {
    return printHirExpression(globalReadSteps(expression));
  }
  if (expression.kind === "sequence") {
    return `(${expression.expressions.map(printHirExpression).join(", ")})`;
  }
  if (expression.kind === "object") {
    return (
      "object{" +
      expression.properties
        .map((property) =>
          property.kind === "spread"
            ? `...${printHirExpression(property.argument)}`
            : (property.prototypeSetter === true
                ? "proto-set "
                : property.accessorKind == null
                  ? ""
                  : `${property.accessorKind} `) +
              `${printHirExpression(property.key)}: ` +
              printHirExpression(property.value),
        )
        .join(", ") +
      "}"
    );
  }
  if (expression.kind === "optional-chain") {
    const base =
      expression.base.kind === "optional-chain"
        ? `(${printHirExpression(expression.base)})`
        : printHirExpression(expression.base);
    const chain = expression.links.reduce(
      (printed, link) =>
        link.kind === "member"
          ? `${printed}${link.optional ? "?." : ""}[` +
            `${printHirExpression(link.key)}]`
          : link.kind === "private-member"
            ? `${printed}${link.optional ? "?." : "."}[` +
              `${printHirPrivateName(link.privateName)}]`
            : link.chainBoundary === true
              ? `(${printed})(` +
                `${link.arguments.map(printHirCallArgument).join(", ")})`
              : `${printed}${link.optional ? "?." : ""}(` +
                `${link.arguments.map(printHirCallArgument).join(", ")})`,
      base,
    );
    return expression.delete === true ? `delete ${chain}` : chain;
  }
  if (expression.kind === "delete-value") {
    return `delete value ${printHirExpression(expression.argument)}`;
  }
  if (expression.kind === "class") {
    return (
      "class" +
      (expression.nameBinding == null
        ? ""
        : ` ${expression.nameBinding.name}`) +
      (expression.heritage == null
        ? ""
        : ` extends ${printHirExpression(expression.heritage)}`) +
      `{constructor: ${printHirExpression(expression.constructorFunction)}` +
      expression.elements
        .map((element) =>
          element.kind === "static-block"
            ? `, static block ${printHirExpression(element.body)}`
            : element.kind === "field"
              ? ", " +
                (element.staticPlacement === true ? "static " : "") +
                `field ${printHirClassElementKey(element.key)}` +
                (element.initializer == null
                  ? ""
                  : ` = ${printHirExpression(element.initializer)}`)
              : ", " +
                (element.staticPlacement === true ? "static " : "") +
                (element.accessorKind == null
                  ? ""
                  : `${element.accessorKind} `) +
                `${printHirClassElementKey(element.key)}: ` +
                printHirExpression(element.value),
        )
        .join("") +
      "}"
    );
  }
  if (
    expression.kind === "property-get" ||
    expression.kind === "property-delete"
  ) {
    const operation = expression.kind === "property-get" ? "get" : "delete";
    return (
      `${operation} ${printHirExpression(expression.object)}[` +
      `${printHirExpression(expression.key)}]`
    );
  }
  if (expression.kind === "property-set") {
    return (
      `set ${printHirExpression(expression.object)}[` +
      `${printHirExpression(expression.key)}] = ` +
      printHirExpression(expression.value)
    );
  }
  if (expression.kind === "property-update") {
    return (
      `update ${printHirExpression(expression.object)}[` +
      `${printHirExpression(expression.key)}] ${expression.operator}= ` +
      printHirExpression(expression.value)
    );
  }
  if (expression.kind === "property-step") {
    const target =
      `update ${printHirExpression(expression.object)}[` +
      `${printHirExpression(expression.key)}]`;
    return expression.prefix
      ? `${expression.operator}${target}`
      : `${target}${expression.operator}`;
  }
  if (expression.kind === "private-get") {
    return (
      `private get ${printHirExpression(expression.object)}.` +
      printHirPrivateName(expression.privateName)
    );
  }
  if (expression.kind === "private-in") {
    return (
      `${printHirPrivateName(expression.privateName)} in ` +
      printHirExpression(expression.object)
    );
  }
  if (expression.kind === "private-set") {
    return (
      `private set ${printHirExpression(expression.object)}.` +
      `${printHirPrivateName(expression.privateName)} = ` +
      printHirExpression(expression.value)
    );
  }
  if (expression.kind === "private-update") {
    return (
      `private update ${printHirExpression(expression.object)}.` +
      `${printHirPrivateName(expression.privateName)} ` +
      `${expression.operator}= ${printHirExpression(expression.value)}`
    );
  }
  if (expression.kind === "private-step") {
    const target =
      `private update ${printHirExpression(expression.object)}.` +
      printHirPrivateName(expression.privateName);
    return expression.prefix
      ? `${expression.operator}${target}`
      : `${target}${expression.operator}`;
  }
  if (expression.kind === "super-base") {
    return `super -> ${printHirExpression(expression.receiver)}`;
  }
  if (expression.kind === "module-namespace") {
    return `module-namespace {${expression.entries
      .map((entry) => `${JSON.stringify(entry.name)}: %b${entry.bindingId}`)
      .join(", ")}}`;
  }
  if (expression.kind === "await") {
    return `await ${printHirExpression(expression.argument)}`;
  }
  if (expression.kind === "yield") {
    if (expression.argument == null) return "yield";
    const star = expression.delegate === true ? "*" : "";
    return `yield${star} ${printHirExpression(expression.argument)}`;
  }
  if (expression.kind === "invalid-assignment-target") {
    return (
      `invalid-assignment-target ${printHirExpression(expression.call)} ` +
      `throw ${printHirExpression(expression.error)}`
    );
  }
  if (expression.kind === "new") {
    return (
      `new ${printHirExpression(expression.callee)}(` +
      expression.arguments.map(printHirCallArgument).join(", ") +
      ")"
    );
  }
  if (expression.target.kind === "internal-ffi") {
    const args = expression.arguments.map(printHirCallArgument).join(", ");
    return `call ${expression.target.adapter}(${args})`;
  }
  if (expression.target.kind === "private-intrinsic") {
    const args = expression.arguments.map(printHirCallArgument).join(", ");
    return `call private-intrinsic ${expression.target.name}(${args})`;
  }
  const target =
    expression.target.kind === "host-runtime-intrinsic"
      ? `host ${expression.target.name} (intrinsic fallback)`
      : expression.target.kind === "console-log"
        ? "intrinsic console.log"
        : expression.target.kind === "promise-intrinsic"
          ? `intrinsic Promise.${expression.target.method}`
          : expression.target.kind === "timer-intrinsic"
            ? `intrinsic ${expression.target.method}`
            : expression.target.kind === "builtin-export" ||
                expression.target.kind === "module-evaluate" ||
                expression.target.kind === "module-import"
              ? `intrinsic ${expression.target.kind}`
              : expression.target.kind === "dynamic"
                ? printHirExpression(expression.target.callee)
                : expression.target.kind === "super"
                  ? `super -> %b${expression.target.thisBinding.bindingId} this`
                  : expression.target.kind === "private-method"
                    ? `${printHirExpression(expression.target.object)}.` +
                      printHirPrivateName(expression.target.privateName)
                    : `${printHirExpression(expression.target.object)}[` +
                      `${printHirExpression(expression.target.key)}]`;
  return (
    `call ${target}(` +
    expression.arguments.map(printHirCallArgument).join(", ") +
    ")"
  );
}

function printHirBindingPattern(pattern: HirBindingPattern): string {
  if (pattern.kind === "assignment-member") {
    return (
      `target ${printHirExpression(pattern.object)}[` +
      `${printHirExpression(pattern.key)}]`
    );
  }
  if (pattern.kind === "assignment-private") {
    return (
      `target ${printHirExpression(pattern.object)}.` +
      printHirPrivateName(pattern.privateName)
    );
  }
  if (pattern.kind === "binding-identifier") {
    return (
      `%b${pattern.bindingId} ${pattern.name}${hintText(pattern.hints)}` +
      (pattern.withGlobalFallback == null
        ? ""
        : withGlobalFallbackText(pattern.withGlobalFallback))
    );
  }
  if (pattern.kind === "object-binding-pattern") {
    const properties = pattern.properties.map(
      (property) =>
        `${printHirExpression(property.key)}: ` +
        printHirBindingPattern(property.pattern) +
        (property.initializer == null
          ? ""
          : ` = ${printHirExpression(property.initializer)}`),
    );
    if (pattern.rest != null) {
      properties.push(`...${printHirBindingPattern(pattern.rest)}`);
    }
    return `{${properties.join(", ")}}`;
  }
  const elements = pattern.elements.map((element) =>
    element == null
      ? ""
      : printHirBindingPattern(element.pattern) +
        (element.initializer == null
          ? ""
          : ` = ${printHirExpression(element.initializer)}`),
  );
  if (pattern.rest != null) {
    elements.push(`...${printHirBindingPattern(pattern.rest)}`);
  }
  return `[${elements.join(", ")}]`;
}

/** The source keyword of one disposal hint. */
function disposalText(disposal: "async" | "sync"): string {
  return disposal === "async" ? "await using" : "using";
}

function appendHirStatement(
  lines: string[],
  statement: HirStatement,
  indent: string,
): void {
  const location = ` @${rangeText(statement.range)}`;
  if (
    statement.kind === "binding-init" ||
    statement.kind === "const" ||
    statement.kind === "let"
  ) {
    const kind =
      statement.kind === "const" && statement.disposal != null
        ? disposalText(statement.disposal)
        : statement.kind;
    lines.push(
      `${indent}${kind} %b${statement.bindingId} ${statement.name}` +
        `${hintText(statement.hint == null ? [] : [statement.hint])} = ` +
        `${printHirExpression(statement.initializer)}${location}`,
    );
  } else if (statement.kind === "binding-pattern") {
    lines.push(
      `${indent}${statement.declarationKind} ${statement.mode} ` +
        `${printHirBindingPattern(statement.pattern)} = ` +
        `${printHirExpression(statement.initializer)}${location}`,
    );
  } else if (statement.kind === "expression") {
    lines.push(
      `${indent}${printHirExpression(statement.expression)}${location}`,
    );
  } else if (statement.kind === "function-init") {
    lines.push(
      `${indent}function-init %b${statement.bindingId} ${statement.name} ` +
        `= @f${statement.functionId}${location}`,
    );
  } else if (statement.kind === "return") {
    const value =
      statement.expression == null
        ? "undefined"
        : printHirExpression(statement.expression);
    lines.push(`${indent}return ${value}${location}`);
  } else if (statement.kind === "throw") {
    lines.push(
      `${indent}throw ${printHirExpression(statement.expression)}${location}`,
    );
  } else if (statement.kind === "try") {
    lines.push(`${indent}try${location}`);
    appendHirStatement(lines, statement.block, `${indent}  `);
    if (statement.handler != null) {
      lines.push(
        statement.handler.pattern == null
          ? `${indent}catch`
          : `${indent}catch ` +
              printHirBindingPattern(statement.handler.pattern),
      );
      appendHirStatement(lines, statement.handler.body, `${indent}  `);
    }
    if (statement.finalizer != null) {
      lines.push(`${indent}finally`);
      appendHirStatement(lines, statement.finalizer, `${indent}  `);
    }
  } else if (statement.kind === "block") {
    lines.push(`${indent}block${location}`);
    for (const child of statement.body) {
      appendHirStatement(lines, child, `${indent}  `);
    }
  } else if (statement.kind === "break" || statement.kind === "continue") {
    const label = statement.label == null ? "" : ` ${statement.label}`;
    lines.push(`${indent}${statement.kind}${label}${location}`);
  } else if (statement.kind === "labeled") {
    lines.push(`${indent}${statement.label}:${location}`);
    appendHirStatement(lines, statement.body, `${indent}  `);
  } else if (statement.kind === "while") {
    lines.push(
      `${indent}while ${printHirExpression(statement.test)}${location}`,
    );
    appendHirStatement(lines, statement.body, `${indent}  `);
  } else if (statement.kind === "with") {
    lines.push(
      `${indent}with (${printHirExpression(statement.object)}) ` +
        `%b${statement.objectBindingId}${location}`,
    );
    appendHirStatement(lines, statement.body, `${indent}  `);
  } else if (statement.kind === "do-while") {
    lines.push(`${indent}do${location}`);
    appendHirStatement(lines, statement.body, `${indent}  `);
    lines.push(`${indent}while ${printHirExpression(statement.test)}`);
  } else if (statement.kind === "for") {
    const head = [
      statement.declarations == null
        ? statement.init == null
          ? ""
          : printHirExpression(statement.init)
        : statement.declarations
            .map((declaration) => {
              const target =
                declaration.kind === "binding"
                  ? `%b${declaration.bindingId} ${declaration.name}`
                  : printHirBindingPattern(declaration.pattern);
              const kind =
                declaration.kind === "binding" && declaration.disposal != null
                  ? disposalText(declaration.disposal)
                  : declaration.declarationKind;
              return (
                `${kind} ${target} = ` +
                printHirExpression(declaration.initializer)
              );
            })
            .join(", "),
      statement.test == null ? "" : printHirExpression(statement.test),
      statement.update == null ? "" : printHirExpression(statement.update),
    ].join("; ");
    lines.push(`${indent}for (${head})${location}`);
    appendHirStatement(lines, statement.body, `${indent}  `);
  } else if (statement.kind === "for-of") {
    const target =
      statement.target.kind === "declaration"
        ? `${
            statement.target.disposal == null
              ? statement.target.declarationKind
              : disposalText(statement.target.disposal)
          } %b${statement.target.bindingId} ${statement.target.name}`
        : statement.target.kind === "pattern-declaration"
          ? `${statement.target.declarationKind} ` +
            printHirBindingPattern(statement.target.pattern)
          : statement.target.kind === "assignment-pattern"
            ? printHirBindingPattern(statement.target.pattern)
            : statement.target.kind === "binding"
              ? `%b${statement.target.bindingId} ${statement.target.name}` +
                (statement.target.withGlobalFallback == null
                  ? ""
                  : withGlobalFallbackText(statement.target.withGlobalFallback))
              : statement.target.kind === "private"
                ? `${printHirExpression(statement.target.object)}.` +
                  printHirPrivateName(statement.target.privateName)
                : `${printHirExpression(statement.target.object)}[` +
                  `${printHirExpression(statement.target.key)}]`;
    lines.push(
      `${indent}for ${statement.awaited === true ? "await " : ""}` +
        `(${target} of ${printHirExpression(statement.iterable)})${location}`,
    );
    appendHirStatement(lines, statement.body, `${indent}  `);
  } else if (statement.kind === "for-in") {
    const target =
      statement.target.kind === "declaration"
        ? `${statement.target.declarationKind} ` +
          `%b${statement.target.bindingId} ${statement.target.name}`
        : statement.target.kind === "pattern-declaration"
          ? `${statement.target.declarationKind} ` +
            printHirBindingPattern(statement.target.pattern)
          : statement.target.kind === "assignment-pattern"
            ? printHirBindingPattern(statement.target.pattern)
            : statement.target.kind === "binding"
              ? `%b${statement.target.bindingId} ${statement.target.name}` +
                (statement.target.withGlobalFallback == null
                  ? ""
                  : withGlobalFallbackText(statement.target.withGlobalFallback))
              : statement.target.kind === "private"
                ? `${printHirExpression(statement.target.object)}.` +
                  printHirPrivateName(statement.target.privateName)
                : `${printHirExpression(statement.target.object)}[` +
                  `${printHirExpression(statement.target.key)}]`;
    lines.push(
      `${indent}for (${target} in ` +
        `${printHirExpression(statement.subject)})${location}`,
    );
    appendHirStatement(lines, statement.body, `${indent}  `);
  } else if (statement.kind === "switch") {
    lines.push(
      `${indent}switch ${printHirExpression(statement.discriminant)}` +
        location,
    );
    for (const functionInit of statement.functionInits ?? []) {
      appendHirStatement(lines, functionInit, `${indent}  `);
    }
    for (const switchCase of statement.cases) {
      lines.push(
        switchCase.test == null
          ? `${indent}  default:`
          : `${indent}  case ${printHirExpression(switchCase.test)}:`,
      );
      for (const child of switchCase.body) {
        appendHirStatement(lines, child, `${indent}    `);
      }
    }
  } else {
    lines.push(`${indent}if ${printHirExpression(statement.test)}${location}`);
    appendHirStatement(lines, statement.consequent, `${indent}  `);
    if (statement.alternate != null) {
      lines.push(`${indent}else`);
      appendHirStatement(lines, statement.alternate, `${indent}  `);
    }
  }
}

/** Print deterministic, source-located HIR for review and snapshots. */
export function printHir(program: HirProgram): string {
  const lines = [`hir ${JSON.stringify(program.sourceId)}`];
  for (const entry of program.globalLexicalNames ?? []) {
    lines.push(`global-lexical ${entry.name} @${rangeText(entry.range)}`);
  }
  for (const binding of program.globalObjectBindings ?? []) {
    lines.push(
      `global-object %b${binding.id} ${binding.name} ` +
        `@${rangeText(binding.range)}`,
    );
  }
  for (const functionValue of program.functions) {
    const parameters = functionValue.parameters
      .map(
        (parameter) =>
          `${parameter.rest === true ? "..." : ""}%b` +
          `${parameter.bindingId} ${parameter.name}` +
          hintText(parameter.hints),
      )
      .join(", ");
    lines.push(
      `function @f${functionValue.id} ${functionValue.name}(${parameters})` +
        `${hintText(functionValue.returnHints)} ` +
        `@${rangeText(functionValue.range)}`,
    );
    for (const statement of functionValue.body) {
      appendHirStatement(lines, statement, "  ");
    }
  }
  lines.push(`script @${rangeText(program.range)}`);
  for (const statement of program.body) {
    appendHirStatement(lines, statement, "  ");
  }
  return `${lines.join("\n")}\n`;
}
