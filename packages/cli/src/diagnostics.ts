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
  renderDiagnostic,
  type Diagnostic,
  type ModulePackageObservation,
  type ModuleRequestSite,
  type PackageProvenance,
  type SourceRange,
} from "@oseo/compiler";

function position(sourceId: string, { start }: SourceRange): string {
  return `${sourceId}:${start.line}:${start.column}`;
}

/** Word one request as the notes that graph discovery adds do. */
function requestNote({ edgeKind, range, referrer }: ModuleRequestSite): string {
  const how =
    edgeKind === "discovery"
      ? "requested by import()"
      : "imported by a static request";
  const script = referrer.kind === "script" ? " (Script)" : "";
  return `${how} at ${position(referrer.id, range)}${script}`;
}

function describePackage(value: ModulePackageObservation): string {
  const name = value.name ?? value.requestedName ?? "unnamed package";
  const version = value.version == null ? "" : `@${value.version}`;
  const alias =
    value.requestedName == null || value.requestedName === name
      ? ""
      : `, requested as ${value.requestedName}`;
  const url = value.rootUrl ?? value.manifestUrl;
  const location = url == null ? "" : ` at ${url}`;
  return `${name}${version}${alias}${location}`;
}

/** Whether the diagnostic's own location is in this request. */
function locates(diagnostic: Diagnostic, site: ModuleRequestSite): boolean {
  return (
    site.referrer.id === diagnostic.sourceId &&
    site.byteRange.start <= diagnostic.byteRange.start &&
    diagnostic.byteRange.end <= site.byteRange.end
  );
}

function provenanceNotes(
  diagnostic: Diagnostic,
  provenance: PackageProvenance,
): readonly string[] {
  const { category, reason } = provenance.classification;
  const notes = [`${category} finding: ${reason}`];
  if (provenance.package != null) {
    notes.push(`package ${describePackage(provenance.package)}`);
  }
  if (provenance.importerPackage != null) {
    notes.push(
      `requested from package ${describePackage(provenance.importerPackage)}`,
    );
  }
  for (const { key, manifestUrl, map, path } of provenance.selection ?? []) {
    const branch = path.length === 0 ? "" : ` through ${path.join(" > ")}`;
    notes.push(`selected by ${map} "${key}"${branch} in ${manifestUrl}`);
  }
  // The nearest request comes first. The first line often names it already.
  for (const site of (provenance.importerChain ?? []).toReversed()) {
    if (!locates(diagnostic, site)) notes.push(requestNote(site));
  }
  return notes;
}

/**
 * Render one diagnostic with its notes below the first line, each ending in a
 * newline. The structured provenance follows the diagnostic's own notes, and
 * a request that those already report is not repeated.
 */
export function renderModuleDiagnostic(diagnostic: Diagnostic): string {
  const { notes = [], packageProvenance } = diagnostic;
  const provenance =
    packageProvenance == null
      ? []
      : provenanceNotes(diagnostic, packageProvenance);
  const lines = new Set([...notes, ...provenance]);
  return [
    renderDiagnostic(diagnostic),
    // A note can quote a host message that spans lines.
    ...Array.from(
      lines,
      (note) => `  note: ${note.replace(/\s*\n\s*/gu, " ")}`,
    ),
  ]
    .map((line) => `${line}\n`)
    .join("");
}
