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
  ModulePackageObservation,
  ModuleSelectionStep,
  PackageFindingClassification,
} from "@oseo/compiler";

/** The values that a decoded manifest can supply as a target. */
export type Target =
  | string
  | boolean
  | number
  | null
  | readonly Target[]
  | TargetMap;

interface TargetMap {
  readonly [key: string]: Target;
}

/** A validated package name and its exports key, before any directory walk. */
export interface BareRequest {
  readonly name: string;
  readonly subpath: string;
}

interface TargetFacts {
  readonly package?: ModulePackageObservation;
  readonly selection?: readonly ModuleSelectionStep[];
}

/** Only invalid package targets permit fallback in an outer imports array. */
export type Choice = TargetFacts &
  (
    | {
        readonly kind: "selected";
        readonly selectedUrl: string;
        readonly boundary: string;
      }
    | {
        readonly kind: "failed" | "invalid";
        readonly classification: PackageFindingClassification;
        readonly message: string;
        readonly selectedUrl?: string;
        readonly note?: string;
      }
  );

interface MapRequest {
  readonly map: "exports" | "imports";
  readonly value: Target;
  readonly key: string;
  readonly manifestUrl: string;
  readonly directory: string;
  readonly conditions: ReadonlySet<string>;
  readonly external?: (request: BareRequest) => Promise<Choice>;
}

function isMap(value: Target): value is TargetMap {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isString(value: Target): value is string {
  return typeof value === "string";
}

/** Check segments before the file URL parser removes dot segments. */
function forbiddenSegment(path: string): boolean {
  return path.split(/[\\/]/u).some((part) => {
    try {
      return /^(?:\.{1,2}|node_modules)$/iu.test(decodeURIComponent(part));
    } catch {
      // Bad escapes fail the selected request, outside array fallback.
      return false;
    }
  });
}

function invalidPath(path: string): boolean {
  if (/[\0\t\r\n]|%2f|%5c|%00/iu.test(path)) return true;
  try {
    decodeURIComponent(path);
    return false;
  } catch {
    return true;
  }
}

/** No URL, absolute path or alias can enter the package directory walk. */
export function parseBareRequest(value: string): BareRequest | undefined {
  const parts = value.split("/");
  const size = value.startsWith("@") ? 2 : 1;
  const name = parts.slice(0, size).join("/");
  const subpath = "." + value.slice(name.length);
  if (
    parts.length < size ||
    !name.isWellFormed() ||
    (size === 2 && parts[0] === "@") ||
    parts.slice(0, size).some((part) => part === "" || part.startsWith(".")) ||
    /[%\\?#:\0\t\r\n]/u.test(name) ||
    subpath.includes("\\") ||
    invalidPath(subpath) ||
    forbiddenSegment(subpath.slice(2))
  )
    return undefined;
  return { name, subpath };
}

interface Match {
  readonly key: string;
  readonly target: Target;
  readonly capture?: string;
}

function matchKey(map: TargetMap, request: string): Match | undefined {
  const exact = map[request];
  if (
    Object.hasOwn(map, request) &&
    exact !== undefined &&
    !request.includes("*") &&
    !request.endsWith("/")
  )
    return { key: request, target: exact };

  let best: Match | undefined;
  for (const [key, target] of Object.entries(map)) {
    const prefix = key.indexOf("*");
    const trailer = key.slice(prefix + 1);
    if (
      prefix < 0 ||
      trailer.includes("*") ||
      request.length < key.length ||
      !request.startsWith(key.slice(0, prefix)) ||
      !request.endsWith(trailer)
    )
      continue;
    if (best != null) {
      const prior = best.key.indexOf("*");
      if (prior > prefix || (prior === prefix && best.key.length >= key.length))
        continue;
    }
    best = {
      key,
      target,
      capture: request.slice(prefix, request.length - trailer.length),
    };
  }
  return best;
}

function invalidMap(): Choice {
  return {
    kind: "failed",
    classification: { category: "convention", reason: "invalid-package-map" },
    message: "The package map is invalid.",
  };
}

function invalidTarget(): Choice {
  return {
    kind: "invalid",
    classification: {
      category: "convention",
      reason: "invalid-package-target",
    },
    message: "The package map target is invalid.",
  };
}

/** An invalid request ends the array even inside an external lookup. */
function invalidSpecifier(selectedUrl?: string): Choice {
  return {
    kind: "failed",
    classification: { category: "resolution", reason: "invalid-specifier" },
    message: "Invalid package specifier.",
    ...(selectedUrl == null ? null : { selectedUrl }),
  };
}

function numeric(key: string): boolean {
  const n = Number(key);
  return String(n) === key && n >= 0 && n < 0xffff_ffff;
}

interface Branch {
  readonly path: readonly (string | number)[];
  readonly result: Choice | null;
}

/**
 * An unmatched branch returns undefined. A block returns a branch with a
 * null result. An array remembers a block, but a condition stops on one.
 */
async function evaluate(
  request: MapRequest,
  target: Target,
  capture: string | undefined,
  path: Branch["path"],
  hypothetical: boolean,
): Promise<Branch | undefined> {
  if (target === null) return { path, result: null };
  if (Array.isArray(target)) {
    if (target.length === 0) return { path, result: null };
    let pending: Branch | undefined;
    for (const [index, item] of target.entries()) {
      // eslint-disable-next-line no-await-in-loop -- Stop at the first choice.
      const branch = await evaluate(
        request,
        item,
        capture,
        [...path, index],
        hypothetical,
      );
      if (branch == null) continue;
      if (branch.result != null && branch.result.kind !== "invalid")
        return branch;
      pending = branch;
    }
    return pending;
  }
  if (isMap(target)) {
    if (Object.keys(target).some(numeric))
      return { path, result: invalidMap() };
    for (const [key, item] of Object.entries(target)) {
      if (key !== "default" && !request.conditions.has(key)) continue;
      // eslint-disable-next-line no-await-in-loop -- Manifest order matters.
      const branch = await evaluate(
        request,
        item,
        capture,
        [...path, key],
        hypothetical,
      );
      if (branch != null) return branch;
    }
    return undefined;
  }
  if (!isString(target)) return { path, result: invalidTarget() };
  const value =
    capture == null ? target : target.replaceAll("*", () => capture);
  const boundary = request.directory;
  if (target.startsWith("./")) {
    if (forbiddenSegment(target.slice(2)))
      return { path, result: invalidTarget() };
    if (
      (capture != null && forbiddenSegment(capture)) ||
      forbiddenSegment(value.slice(2)) ||
      /[\0\t\r\n]/u.test(value)
    )
      return { path, result: invalidSpecifier() };
    const url = new URL(value, boundary);
    const selectedUrl = url.href;
    if (invalidPath(url.pathname))
      return { path, result: invalidSpecifier(selectedUrl) };
    return { path, result: { kind: "selected", selectedUrl, boundary } };
  }
  if (
    request.map !== "imports" ||
    target.startsWith("/") ||
    target.startsWith("../") ||
    URL.canParse(target)
  )
    return { path, result: invalidTarget() };
  const bare = parseBareRequest(value);
  if (bare == null) return { path, result: invalidSpecifier() };
  if (hypothetical)
    return { path, result: { kind: "selected", selectedUrl: value, boundary } };
  return { path, result: (await request.external?.(bare)) ?? invalidTarget() };
}

function unavailable(map: MapRequest["map"], blocked: boolean): Choice {
  const reason = blocked
    ? "blocked-target"
    : map === "exports"
      ? "not-exported"
      : "undefined-import";
  return {
    kind: "failed",
    classification: { category: "resolution", reason },
    message: blocked
      ? "The package map blocks this request."
      : "The package map has no matching target.",
  };
}

/** Select a map target. A selected file is never opened during evaluation. */
export async function selectMap(request: MapRequest): Promise<Choice> {
  const { map, value, key, manifestUrl } = request;
  let match: Match | undefined;
  if (map === "exports") {
    const keys = isMap(value) ? Object.keys(value) : [];
    if (keys.some((k) => k.startsWith("."))) {
      if (!isMap(value) || !keys.every((k) => k.startsWith(".")))
        return invalidMap();
      match = matchKey(value, key);
    } else if (
      key === "." &&
      (isString(value) || Array.isArray(value) || keys.length > 0)
    )
      match = { key, target: value };
  } else if (isMap(value)) {
    match = matchKey(value, key);
  }
  if (match == null) return unavailable(map, false);
  const { target, capture } = match;
  let branch = await evaluate(request, target, capture, [], false);
  if (branch == null) {
    const conditions = new Set(request.conditions);
    conditions.delete("import");
    conditions.add("require");
    const trial = await evaluate(
      { ...request, conditions },
      target,
      capture,
      [],
      true,
    );
    if (trial?.result?.kind === "selected" && trial.path.includes("require")) {
      branch = {
        path: trial.path,
        result: {
          kind: "failed",
          classification: { category: "format", reason: "require-only" },
          message: "The package map only matches a require request.",
        },
      };
    }
  }
  const result = branch?.result ?? unavailable(map, branch != null);
  return {
    ...result,
    selection: [
      { manifestUrl, map, key: match.key, path: branch?.path ?? [] },
      ...(result.selection ?? []),
    ],
  };
}
