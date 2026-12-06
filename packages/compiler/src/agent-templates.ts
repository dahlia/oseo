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

import type { SourceRange } from "./source.ts";
import type {
  SyntaxCallArgument,
  SyntaxCallTarget,
  SyntaxExpression,
} from "./syntax.ts";

/**
 * The global name of the test262 host object a Script compiled for the
 * test262 host reads.
 */
export const test262HostGlobalName = "$262";

/**
 * One `$262.agent.start` source template found in a Script: the cooked
 * literal text around each substitution of a template literal, or the
 * whole text of a string literal, which has no substitution.
 */
export interface AgentSourceTemplate {
  readonly range: SourceRange;
  readonly segments: readonly string[];
}

function stringKey(expression: SyntaxExpression, name: string): boolean {
  return expression.kind === "string" && expression.value === name;
}

/** Whether a call target is exactly `$262.agent.start`. */
export function isAgentStartTarget(target: SyntaxCallTarget): boolean {
  if (target.kind !== "property" || !stringKey(target.key, "start")) {
    return false;
  }
  const agent = target.object;
  if (agent.kind !== "property-get" || !stringKey(agent.key, "agent")) {
    return false;
  }
  return (
    agent.object.kind === "identifier" &&
    agent.object.name === test262HostGlobalName
  );
}

/**
 * The literal runs of a start argument. An untagged template lowers to a
 * left-nested `+` chain of cooked strings and `to-string` conversions.
 * A single substitution surrounded by empty cooked text lowers to just
 * its conversion. Each conversion yields one hole, while consecutive
 * string literals form one run. Other arguments reach the runtime's
 * owned boundary.
 */
export function agentTemplateSegments(
  argument: SyntaxCallArgument | undefined,
): readonly string[] | undefined {
  if (argument == null || argument.kind === "spread") return undefined;
  const pieces: SyntaxExpression[] = [];
  let current: SyntaxExpression = argument;
  while (current.kind === "binary" && current.operator === "+") {
    pieces.push(current.right);
    current = current.left;
  }
  const segments: string[] = [];
  if (current.kind === "string") {
    segments.push(current.value);
  } else if (current.kind === "unary" && current.wholeTemplate === true) {
    segments.push("", "");
  } else {
    return undefined;
  }
  for (const piece of pieces.toReversed()) {
    // A separate template on the right of `+` is outside this chain.
    if (
      piece.kind === "unary" &&
      piece.operator === "to-string" &&
      piece.wholeTemplate !== true
    ) {
      segments.push("");
    } else if (piece.kind === "string") {
      segments[segments.length - 1] += piece.value;
    } else {
      return undefined;
    }
  }
  return segments;
}
