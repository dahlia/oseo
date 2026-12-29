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

/** Width in bits of a native integer that a capability declares. */
export type FfiScalarBits = 8 | 16 | 32 | 64;

/** One native integer as the target stores it. */
export interface FfiScalarLayout {
  readonly bits: FfiScalarBits;
  readonly signed: boolean;
}

/** One member of a declared native record. */
export interface FfiRecordField extends FfiScalarLayout {
  /** C member name. */
  readonly name: string;
  /** Byte offset from the start of the record. */
  readonly offset: number;
}

/**
 * A native record whose layout the registration states. Fields are listed
 * in ascending offset order, each at a multiple of its own size, so the
 * record describes an ordinary C structure without packing or unions.
 */
export interface FfiRecordLayout {
  /** C type name the runtime declares for the record. */
  readonly name: string;
  /** Size in bytes, a multiple of `alignment`. */
  readonly size: number;
  readonly alignment: 1 | 2 | 4 | 8;
  readonly fields: readonly FfiRecordField[];
}

/** Element of a registered native table. */
export type FfiTableElement =
  | { readonly kind: "scalar"; readonly scalar: FfiScalarLayout }
  | { readonly kind: "record"; readonly record: FfiRecordLayout };

/** A read-only native table. Its native owner keeps the element count. */
export interface FfiTableLayout {
  /** C identifier the native owner publishes the table under. */
  readonly name: string;
  readonly element: FfiTableElement;
}

/**
 * One native call site that may enter a trusted entry. A site is closed over
 * the runtime's reviewed sources: `source` must name a registered source
 * asset, which then becomes a native input of the capability.
 */
export interface FfiHookSite {
  readonly source: string;
  /** Name of the site within that source. */
  readonly name: string;
}

/** A scratch lease that a hook site lends to the entry it calls. */
export interface FfiHookLease {
  readonly access: "in" | "out" | "inout";
  readonly width: FfiScalarBits;
}

/**
 * What the entry returns. A `status` is a count of elements in the writable
 * lease, or zero without one, or `-n` for the declared failure `n`.
 */
export type FfiHookResult =
  | { readonly kind: "value" }
  | { readonly kind: "number" }
  | { readonly kind: "status"; readonly failures: number };

/**
 * The call a hook site makes. The entry takes the managed values in order,
 * then the token of the lease if there is one.
 */
export interface FfiHookContract {
  /** Number of managed values, each rooted by the adapter. */
  readonly values: number;
  readonly lease?: FfiHookLease;
  readonly result: FfiHookResult;
}

/** Declared use of one slot in a rooted value record. */
export type FfiValueSlot = "key" | "value" | "callable";

/** One trusted runtime extension that a runtime grants to named entries. */
export type FfiCapability =
  | { readonly kind: "lease"; readonly width: FfiScalarBits }
  | { readonly kind: "bigint-limb" }
  | { readonly kind: "arena"; readonly records: readonly FfiRecordLayout[] }
  | { readonly kind: "table"; readonly table: FfiTableLayout }
  | {
      readonly kind: "hook";
      readonly site: FfiHookSite;
      /** A site without a contract is recorded and gets no adapter. */
      readonly contract?: FfiHookContract;
    }
  | { readonly kind: "record"; readonly slots: readonly FfiValueSlot[] };

/**
 * A capability granted to registered private module entries. The record is
 * plain data. A unit that implements a capability adds a registration and
 * reads it back through `ffiCapabilitiesFor()`; it changes nothing here.
 */
export interface RegisteredFfiCapability {
  /** Lowercase C identifier, unique in the registry. */
  readonly id: string;
  readonly capability: FfiCapability;
  /** Canonical URLs of the registered module entries that may use it. */
  readonly trustedEntries: readonly string[];
  /**
   * Names of registered runtime assets that define the capability's native
   * side. Each one is pinned with the preparation, as a bundled FFI
   * provider is. A hook site's source is a native input without being
   * listed.
   */
  readonly nativeInputs?: readonly string[];
}

/** The registrations a capability is checked against. */
export interface FfiCapabilityContext {
  /** Canonical URLs of the registered private module entries. */
  readonly entries: ReadonlySet<string>;
  /** The name and kind of each registered runtime asset. */
  readonly assets: readonly {
    readonly kind: "header" | "source";
    readonly name: string;
  }[];
}

/** Why a registry was refused, and which registration caused it. */
export interface FfiCapabilityRefusal {
  /** Present once the registration's identity is known to be valid. */
  readonly id?: string;
  readonly reason: string;
}

/** Limits that keep a registration and its generated checks bounded. */
export const ffiCapabilityLimits = {
  capabilities: 256,
  arenaRecords: 32,
  recordFields: 64,
  recordBytes: 4096,
  valueSlots: 64,
  hookValues: 8,
  hookFailures: 255,
} as const;

const scalarBits = new Set<number>([8, 16, 32, 64]);
const alignments = new Set<number>([1, 2, 4, 8]);
const valueSlots = new Set<string>(["key", "value", "callable"]);
const leaseAccesses = new Set<string>(["in", "out", "inout"]);
const capabilityIdentity = /^[a-z][a-z0-9_]{0,62}$/u;
const cIdentifier = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u;

/**
 * Match a name against a pattern. `RegExp.prototype.test()` converts its
 * argument, so an untyped provider's `true` would otherwise pass as `"true"`
 * and share an identity with it.
 */
function isNamed(pattern: RegExp, name: string): boolean {
  return String(name) === name && pattern.test(name);
}

/**
 * Whether every position of a list passes. `Array.prototype.every()` skips
 * the holes of a sparse list, which the type permits, so a list of holes
 * would otherwise pass any check.
 */
function everyItem<T>(
  list: readonly T[],
  passes: (item: T) => boolean,
): boolean {
  return Array.from(list).every((item) => item != null && passes(item));
}

/**
 * Copy a list. Anything else is kept as it is for the check to refuse:
 * spreading a string would turn it into a list of its characters, each of
 * which could name a registered asset.
 */
function copyList<T>(list: readonly T[]): readonly T[] {
  return Array.isArray(list) ? Object.freeze([...list]) : list;
}

function copyScalar({ bits, signed }: FfiScalarLayout): FfiScalarLayout {
  return Object.freeze({ bits, signed });
}

function copyRecord(record: FfiRecordLayout): FfiRecordLayout {
  const { name, size, alignment } = record;
  const fields = record.fields.map((field) =>
    Object.freeze({
      name: field.name,
      offset: field.offset,
      ...copyScalar(field),
    }),
  );
  return Object.freeze({
    name,
    size,
    alignment,
    fields: Object.freeze(fields),
  });
}

function copyElement(element: FfiTableElement): FfiTableElement {
  switch (element.kind) {
    case "scalar":
      return Object.freeze({
        kind: element.kind,
        scalar: copyScalar(element.scalar),
      });
    case "record":
      return Object.freeze({
        kind: element.kind,
        record: copyRecord(element.record),
      });
    default:
      // An element kind outside the union is refused by the check below.
      return element;
  }
}

function copyContract(contract: FfiHookContract): FfiHookContract {
  const { values, lease, result } = contract;
  const copy = {
    values,
    result: Object.freeze(
      result.kind === "status"
        ? { kind: result.kind, failures: result.failures }
        : { kind: result.kind },
    ),
  };
  if (lease == null) return Object.freeze(copy);
  const { access, width } = lease;
  return Object.freeze({ ...copy, lease: Object.freeze({ access, width }) });
}

function copyCapability(capability: FfiCapability): FfiCapability {
  switch (capability.kind) {
    case "bigint-limb":
      return Object.freeze({ kind: capability.kind });
    case "lease":
      return Object.freeze({ kind: capability.kind, width: capability.width });
    case "arena":
      return Object.freeze({
        kind: capability.kind,
        records: Object.freeze(capability.records.map(copyRecord)),
      });
    case "table":
      return Object.freeze({
        kind: capability.kind,
        table: Object.freeze({
          name: capability.table.name,
          element: copyElement(capability.table.element),
        }),
      });
    case "hook":
      return Object.freeze({
        kind: capability.kind,
        site: Object.freeze({
          source: capability.site.source,
          name: capability.site.name,
        }),
        ...(capability.contract == null
          ? undefined
          : { contract: copyContract(capability.contract) }),
      });
    case "record":
      return Object.freeze({
        kind: capability.kind,
        slots: copyList(capability.slots),
      });
    default:
      // A kind outside the union is refused by the check below.
      return capability;
  }
}

/**
 * Copy a registry as frozen data, so that a provider which mutates its own
 * objects later cannot change what a build validated, keyed, or compared.
 * The copy keeps only the fields the record defines. A field outside it
 * therefore reaches neither a digest nor a consumer.
 */
export function snapshotFfiCapabilities(
  registrations: readonly RegisteredFfiCapability[],
): readonly RegisteredFfiCapability[] {
  return Object.freeze(
    registrations.map((registration) => {
      const copy = {
        id: registration.id,
        capability: copyCapability(registration.capability),
        trustedEntries: copyList(registration.trustedEntries),
      };
      const { nativeInputs } = registration;
      if (nativeInputs == null) return Object.freeze(copy);
      return Object.freeze({
        ...copy,
        nativeInputs: copyList(nativeInputs),
      });
    }),
  );
}

function isScalarLayout(scalar: FfiScalarLayout): boolean {
  // An untyped provider could state signedness as a string or a number.
  return scalarBits.has(scalar.bits) && [true, false].includes(scalar.signed);
}

function isRecordLayout(record: FfiRecordLayout): boolean {
  const { size, alignment, fields } = record;
  if (
    !isNamed(cIdentifier, record.name) ||
    !alignments.has(alignment) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > ffiCapabilityLimits.recordBytes ||
    size % alignment !== 0 ||
    fields.length < 1 ||
    fields.length > ffiCapabilityLimits.recordFields
  ) {
    return false;
  }
  const names = new Set<string>();
  let end = 0;
  for (const field of fields) {
    // The width is judged before it is used, and a hole reads as nothing.
    if (field == null || !isScalarLayout(field)) return false;
    const bytes = field.bits / 8;
    if (
      !isNamed(cIdentifier, field.name) ||
      names.has(field.name) ||
      !Number.isSafeInteger(field.offset) ||
      bytes > alignment ||
      field.offset < end ||
      field.offset % bytes !== 0 ||
      field.offset + bytes > size
    ) {
      return false;
    }
    names.add(field.name);
    end = field.offset + bytes;
  }
  return true;
}

function isTableElement(element: FfiTableElement): boolean {
  switch (element.kind) {
    case "scalar":
      return isScalarLayout(element.scalar);
    case "record":
      return isRecordLayout(element.record);
    default:
      return false;
  }
}

/** Whether a value is an integer from zero to a limit. */
function isCount(value: number, limit: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

function isHookContract(contract: FfiHookContract): boolean {
  const { values, lease, result } = contract;
  if (!isCount(values, ffiCapabilityLimits.hookValues)) return false;
  if (
    lease != null &&
    (!leaseAccesses.has(lease.access) || !scalarBits.has(lease.width))
  ) {
    return false;
  }
  switch (result.kind) {
    case "value":
    case "number":
      // Only a status says how much of a writable lease was filled.
      return lease == null || lease.access === "in";
    case "status":
      return isCount(result.failures, ffiCapabilityLimits.hookFailures);
    default:
      return false;
  }
}

/** Judge one capability and return the fault, if it has one. */
function capabilityFault(
  capability: FfiCapability,
  context: FfiCapabilityContext,
): string | undefined {
  switch (capability.kind) {
    case "bigint-limb":
      return undefined;
    case "lease":
      return scalarBits.has(capability.width)
        ? undefined
        : "has an invalid lease width";
    case "arena": {
      const { records } = capability;
      return records.length <= ffiCapabilityLimits.arenaRecords &&
        everyItem(records, isRecordLayout) &&
        new Set(records.map((record) => record.name)).size === records.length
        ? undefined
        : "has an invalid arena record layout";
    }
    case "table":
      return isNamed(cIdentifier, capability.table.name) &&
        isTableElement(capability.table.element)
        ? undefined
        : "has an invalid table layout";
    case "hook": {
      const { site, contract } = capability;
      if (!isNamed(capabilityIdentity, site.name))
        return "has an invalid hook site";
      if (contract != null && !isHookContract(contract))
        return "has an invalid hook contract";
      return context.assets.some(
        (asset) => asset.kind === "source" && asset.name === site.source,
      )
        ? undefined
        : "names a hook site outside the registered runtime sources";
    }
    case "record": {
      const { slots } = capability;
      return Array.isArray(slots) &&
        slots.length >= 1 &&
        slots.length <= ffiCapabilityLimits.valueSlots &&
        everyItem(slots, (slot) => valueSlots.has(slot))
        ? undefined
        : "has an invalid value record";
    }
    default:
      return "has an unknown kind";
  }
}

/**
 * Validate a registry against the runtime that carries it. The check reads
 * only the registration, so it runs before any C tool. TypeScript fixes the
 * record's fields; this checks every value in them, including the closed
 * sets that an untyped caller could step outside.
 */
export function checkFfiCapabilities(
  registrations: readonly RegisteredFfiCapability[],
  context: FfiCapabilityContext,
): FfiCapabilityRefusal | undefined {
  if (registrations.length > ffiCapabilityLimits.capabilities) {
    return { reason: "The FFI capability registry is too long." };
  }
  const identities = new Set<string>();
  const tables = new Set<string>();
  const sites = new Set<string>();
  // Whether any site of that name has a contract.
  const siteNames = new Map<string, boolean>();
  for (const registration of registrations) {
    if (registration == null) {
      return { reason: "An FFI capability registration is missing." };
    }
    const { id, capability, trustedEntries, nativeInputs = [] } = registration;
    if (!isNamed(capabilityIdentity, id)) {
      return { reason: "An FFI capability has an invalid identity." };
    }
    const refuse = (fault: string): FfiCapabilityRefusal => ({
      id,
      reason: `FFI capability ${id} ${fault}.`,
    });
    if (identities.has(id)) return refuse("is registered twice");
    identities.add(id);
    if (
      !Array.isArray(trustedEntries) ||
      trustedEntries.length === 0 ||
      new Set(trustedEntries).size !== trustedEntries.length
    ) {
      return refuse("needs a list of distinct trusted entries");
    }
    if (!everyItem(trustedEntries, (entry) => context.entries.has(entry))) {
      return refuse("names an unregistered trusted entry");
    }
    if (!Array.isArray(nativeInputs)) {
      return refuse("needs a list of native inputs");
    }
    if (
      new Set(nativeInputs).size !== nativeInputs.length ||
      !everyItem(nativeInputs, (name) =>
        context.assets.some((asset) => asset.name === name),
      )
    ) {
      return refuse("names an unregistered native input");
    }
    const fault = capabilityFault(capability, context);
    if (fault != null) return refuse(fault);
    if (capability.kind === "table") {
      if (tables.has(capability.table.name)) {
        return refuse("registers a native table twice");
      }
      tables.add(capability.table.name);
    }
    if (capability.kind === "hook") {
      const site = JSON.stringify([
        capability.site.source,
        capability.site.name,
      ]);
      if (sites.has(site)) return refuse("registers a hook site twice");
      sites.add(site);
      const contracted = capability.contract != null;
      if (contracted && trustedEntries.length !== 1) {
        return refuse("needs exactly one entry for its hook");
      }
      // A contracted site's name is a C symbol that any source could link
      // to, so not even a bare site elsewhere may share it.
      const { name } = capability.site;
      const earlier = siteNames.get(name);
      if (earlier != null && (earlier || contracted)) {
        return refuse("shares a contracted hook site's name");
      }
      siteNames.set(name, contracted);
    }
  }
  return undefined;
}

/**
 * Runtime assets that define one validated capability's native side: the
 * source of a hook site, then the listed inputs, each named once.
 */
export function ffiCapabilityNativeInputs(
  registration: RegisteredFfiCapability,
): readonly string[] {
  const { capability, nativeInputs = [] } = registration;
  const site = capability.kind === "hook" ? [capability.site.source] : [];
  return [...new Set([...site, ...nativeInputs])];
}

/** A canonical record: nested lists of the values a registration states. */
export type FfiCapabilityRecord = readonly (
  | string
  | number
  | boolean
  | FfiCapabilityRecord
)[];

function scalarRecord(scalar: FfiScalarLayout): FfiCapabilityRecord {
  return [scalar.bits, scalar.signed];
}

function layoutRecord(record: FfiRecordLayout): FfiCapabilityRecord {
  return [
    record.name,
    record.size,
    record.alignment,
    record.fields.map((field) => [
      field.name,
      field.offset,
      ...scalarRecord(field),
    ]),
  ];
}

function elementRecord(element: FfiTableElement): FfiCapabilityRecord {
  switch (element.kind) {
    case "scalar":
      return [element.kind, scalarRecord(element.scalar)];
    case "record":
      return [element.kind, layoutRecord(element.record)];
    default:
      return [];
  }
}

/** Empty without a contract, so that a bare site keeps its own record. */
function contractRecord(
  contract: FfiHookContract | undefined,
): FfiCapabilityRecord {
  if (contract == null) return [];
  const { values, lease, result } = contract;
  return [
    values,
    lease == null ? [] : [lease.access, lease.width],
    result.kind,
    ...(result.kind === "status" ? [result.failures] : []),
  ];
}

function capabilityRecord(capability: FfiCapability): FfiCapabilityRecord {
  switch (capability.kind) {
    case "bigint-limb":
      return [capability.kind];
    case "lease":
      return [capability.kind, capability.width];
    case "arena":
      return [capability.kind, capability.records.map(layoutRecord)];
    case "table":
      return [
        capability.kind,
        capability.table.name,
        elementRecord(capability.table.element),
      ];
    case "hook":
      return [
        capability.kind,
        capability.site.source,
        capability.site.name,
        ...contractRecord(capability.contract),
      ];
    case "record":
      return [capability.kind, capability.slots];
    default:
      // No valid registration has this record, so a comparison with one
      // fails.
      return [];
  }
}

/**
 * The canonical record of one registration: every field in a fixed order,
 * independent of how the provider ordered its properties. Its JSON text is
 * what a digest covers.
 */
export function ffiCapabilityRecord(
  registration: RegisteredFfiCapability,
): FfiCapabilityRecord {
  return [
    registration.id,
    capabilityRecord(registration.capability),
    registration.trustedEntries,
    // As stated, not as pinned: a list that names an input twice is refused,
    // so it must not compare equal to the valid list that names it once.
    registration.nativeInputs ?? [],
  ];
}

/**
 * Compare two registries field by field, in registration order. Absent and
 * empty both mean that the runtime registers no capability.
 */
export function sameFfiCapabilities(
  left: readonly RegisteredFfiCapability[] | undefined,
  right: readonly RegisteredFfiCapability[] | undefined,
): boolean {
  const text = (registry: readonly RegisteredFfiCapability[] = []) =>
    JSON.stringify(registry.map(ffiCapabilityRecord));
  return text(left) === text(right);
}

/** The capabilities a registry grants to one entry, in registration order. */
export function ffiCapabilitiesFor(
  registrations: readonly RegisteredFfiCapability[] | undefined,
  entryId: string,
): readonly RegisteredFfiCapability[] {
  return (registrations ?? []).filter((registration) =>
    registration.trustedEntries.includes(entryId),
  );
}
