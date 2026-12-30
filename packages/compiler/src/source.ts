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

/** Stable diagnostic codes owned by the Oseo compiler. */
export type DiagnosticCode =
  | "OSEO0001"
  | "OSEO1001"
  | "OSEO2001"
  | "OSEO3001"
  | "OSEO3002"
  | "OSEO3003";

/** A half-open UTF-8 byte range. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** A one-based Unicode scalar-value source position. */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** A half-open source range with optional retained module identity. */
export interface SourceRange {
  readonly start: Position;
  readonly end: Position;
  readonly sourceId?: string;
}

/** Facts about one installed package that a host observed. */
export interface ModulePackageObservation {
  /** Absolute canonical URL of the root manifest. */
  readonly manifestUrl?: string;
  /** Name in the root manifest, which an install alias can differ from. */
  readonly name?: string;
  /** Package name as the request wrote it. */
  readonly requestedName?: string;
  /** Absolute canonical URL of the instance directory. */
  readonly rootUrl?: string;
  readonly version?: string;
}

/** One package map step that led to a target, in lookup order. */
export interface ModuleSelectionStep {
  /** The matched exact or pattern key. */
  readonly key: string;
  readonly manifestUrl: string;
  readonly map: "exports" | "imports";
  /** Condition keys as strings and zero-based array indices as numbers. */
  readonly path: readonly (string | number)[];
}

/** The part of the contract that a package finding concerns. */
export type PackageFindingCategory =
  | "convention"
  | "format"
  | "language"
  | "native-dependency"
  | "resolution"
  | "runtime-api";

/** A finding's category and its stable, kebab-case reason within it. */
export interface PackageFindingClassification {
  readonly category: PackageFindingCategory;
  readonly reason: string;
}

/** One request on the way from a root to a finding. */
export interface ModuleRequestSite {
  readonly byteRange: ByteRange;
  readonly edgeKind: "discovery" | "evaluation";
  readonly range: SourceRange;
  readonly referrer: {
    readonly id: string;
    readonly kind: "module" | "script";
  };
  /**
   * The decoded specifier of the request, before any package or import map.
   * The byte range locates its spelling in the source.
   */
  readonly specifier: string;
}

/**
 * Where a finding about a package came from. A host may set only
 * `classification` on a diagnostic it returns. Graph discovery fills in the
 * other fields, and always sets `importerChain` and `selection`.
 */
export interface PackageProvenance {
  readonly classification: PackageFindingClassification;
  /** Request sites from the module or Script root to the finding. */
  readonly importerChain?: readonly ModuleRequestSite[];
  /** The package that contains the referrer. */
  readonly importerPackage?: ModulePackageObservation;
  /** The package that the request selected or the finding is located in. */
  readonly package?: ModulePackageObservation;
  /** Empty when no package map took part. */
  readonly selection?: readonly ModuleSelectionStep[];
}

/** A source-located error independent of a bootstrap parser or host. */
export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly sourceId: string;
  readonly byteRange: ByteRange;
  readonly range: SourceRange;
  readonly message: string;
  readonly notes?: readonly string[];
  /** Present when the finding concerns a package or a classified lookup. */
  readonly packageProvenance?: PackageProvenance;
}

/** Input accepted by a source frontend implementation. */
export interface SourceInput {
  readonly source: string;
  readonly sourceId: string;
}

/** Render the stable first line of an Oseo diagnostic. */
export function renderDiagnostic(diagnostic: Diagnostic): string {
  const position = diagnostic.range.start;
  return (
    `${diagnostic.sourceId}:${position.line}:${position.column}: ` +
    `error[${diagnostic.code}]: ${diagnostic.message}`
  );
}
