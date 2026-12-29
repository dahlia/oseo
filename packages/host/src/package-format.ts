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
  ModuleFileFormat,
  PackageFindingClassification,
} from "@oseo/compiler";

/** A project file keeps the previous frontend policy for ambiguous names. */
export function fileFormat(
  url: URL,
  installed: boolean,
  moduleType: boolean,
): ModuleFileFormat | undefined {
  const name = url.pathname;
  if (/\.d\.[cm]?ts$/u.test(name)) return "declaration";
  if (name.endsWith(".json")) return "json";
  // A later bare lookup can attribute even a leaf with no requests.
  // Record unambiguous ESM before that lookup. Only installed entries
  // change the CLI goal on the strength of the package policy.
  if (name.endsWith(".mjs") || (moduleType && name.endsWith(".js")))
    return "esm";
  if (/\.(?:cjs|cts)$/u.test(name)) return "commonjs";
  if (/\.m?ts$/u.test(name)) return "typescript";
  if (name.endsWith(".node")) return "native-addon";
  if (!installed) return undefined;
  if (name.endsWith(".js")) return "commonjs";
  return "unknown";
}

interface Refusal {
  readonly classification: PackageFindingClassification;
  readonly message: string;
}

/** Installed code must have an executable format before parsing. */
export function formatRefusal(
  format: ModuleFileFormat | undefined,
  internal: boolean,
): Refusal | undefined {
  switch (format) {
    case "commonjs":
      return {
        classification: {
          category: "format",
          reason: internal ? "commonjs-dependency" : "commonjs-entry",
        },
        message: internal
          ? "This dependency within the package uses CommonJS."
          : "This package entry uses CommonJS.",
      };
    case "declaration":
      return {
        classification: { category: "format", reason: "declaration" },
        message: "TypeScript declarations are not executable modules.",
      };
    case "unknown":
      return {
        classification: { category: "format", reason: "unknown-extension" },
        message: "The package file has an unknown extension.",
      };
    case "native-addon":
      return {
        classification: {
          category: "native-dependency",
          reason: "native-addon",
        },
        message: "Native addons are not supported.",
      };
    default:
      return undefined;
  }
}
