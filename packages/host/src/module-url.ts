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

import { fileURLToPath, pathToFileURL } from "node:url";

function isUnreservedPathByte(value: number): boolean {
  return (
    (value >= 0x41 && value <= 0x5a) ||
    (value >= 0x61 && value <= 0x7a) ||
    (value >= 0x30 && value <= 0x39) ||
    value === 0x2d ||
    value === 0x2e ||
    value === 0x5f ||
    value === 0x7e
  );
}

/** Normalize one file URL to the canonical module identity spelling. */
export function canonicalizeFileModuleUrl(url: URL): string {
  const canonical = new URL(url.href);
  canonical.pathname = canonical.pathname.replace(/%[0-9a-f]{2}/giu, (part) => {
    const value = Number.parseInt(part.slice(1), 16);
    return isUnreservedPathByte(value)
      ? String.fromCharCode(value)
      : part.toUpperCase();
  });
  return canonical.href;
}

/**
 * Spell an absolute path as module identities are spelled. The result names
 * that exact path, so two paths never share a URL. A path that no URL can name
 * has no result.
 */
export function fileModuleUrl(path: string): string | undefined {
  const url = canonicalizeFileModuleUrl(pathToFileURL(path));
  if (fileURLToPath(url) === path) return url;

  // A trailing sentinel keeps the URL parser from trimming a control byte
  // before it percent-encodes the path.
  const preserved = canonicalizeFileModuleUrl(pathToFileURL(path + "x")).slice(
    0,
    -1,
  );
  return fileURLToPath(preserved) === path ? preserved : undefined;
}
