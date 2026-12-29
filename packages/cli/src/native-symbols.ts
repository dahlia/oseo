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

import { readFile } from "node:fs/promises";
import {
  ffiAdapterName,
  resolveFfiHeader,
  type CompilerHost,
  type FfiBinding,
  type RuntimeInput,
  type TargetDescription,
  type TargetName,
} from "@oseo/compiler";
import { parseFfiDeclaration } from "@oseo/parser-babel";
import {
  readGeneratedInput,
  type GeneratedRuntimeProvenance,
} from "./private-runtime.ts";
import {
  compilerRuntimeSymbols,
  systemSymbolGroups,
} from "./system-symbols.generated.ts";

/*
 * Symbol checks for native provider archives.
 *
 * The readers below parse archives, relocatable objects, and executables
 * directly. A supported host may have no nm or readelf, and the tools that
 * do exist cannot all read the other host's object format.
 */

/** A refused archive, or a link that chose an unapproved provider. */
export class NativeSymbolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativeSymbolError";
  }
}

/** How one relocatable object defines or needs an external symbol. */
export type NativeSymbolBinding = "strong" | "weak" | "common" | "undefined";

/** One external symbol, spelled as in C and without its ELF version. */
export interface NativeObjectSymbol {
  readonly name: string;
  readonly binding: NativeSymbolBinding;
  /** The ELF version after `@` or `@@`. */
  readonly version: string | undefined;
  /** Hidden symbols still take part in a static link. */
  readonly hidden: boolean;
  /** A `name@version` definition cannot satisfy a plain reference. */
  readonly versionedOnly: boolean;
}

/** One archive member's external symbols and implicit link behavior. */
export interface NativeObject {
  readonly symbols: readonly NativeObjectSymbol[];
  /** Code that runs at startup or exit although nothing names it. */
  readonly initializers: readonly string[];
  /** Records that ask the linker to load another library. */
  readonly linkerDirectives: readonly string[];
}

/** An object and its position among the archive's object members. */
export interface NativeArchiveMember extends NativeObject {
  readonly name: string;
}

interface ArchiveEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** External and local symbols that a linked image resolves. */
export interface NativeImage {
  /** Final addresses of every named definition, including local ones. */
  readonly defined: ReadonlyMap<string, readonly bigint[]>;
  readonly globals: ReadonlySet<string>;
  /** Undefined names with the library recorded by the static linker. */
  readonly imports: ReadonlyMap<string, string | undefined>;
  /** Definitions that shared libraries can bind to at load time. */
  readonly exported: ReadonlySet<string>;
  /** Shared libraries named by the image, in load order. */
  readonly libraries: readonly string[];
}

const latin1 = new TextDecoder("latin1");
const utf8 = new TextDecoder();

/** Bounds-checked little-endian access to one untrusted file. */
class Reader {
  readonly bytes: Uint8Array;
  readonly #view: DataView;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }
  u8(offset: number): number {
    return this.#view.getUint8(offset);
  }
  u16(offset: number): number {
    return this.#view.getUint16(offset, true);
  }
  u32(offset: number): number {
    return this.#view.getUint32(offset, true);
  }
  u64(offset: number): bigint {
    return this.#view.getBigUint64(offset, true);
  }
  size(offset: number): number {
    const value = this.u64(offset);
    if (value > BigInt(this.bytes.length)) throw new RangeError();
    return Number(value);
  }
  slice(offset: number, length: number): Uint8Array {
    if (offset + length > this.bytes.length) throw new RangeError();
    return this.bytes.subarray(offset, offset + length);
  }
  text(offset: number, length: number): string {
    const field = this.slice(offset, length);
    const end = field.indexOf(0);
    return utf8.decode(end < 0 ? field : field.subarray(0, end));
  }
  string(offset: number, end: number): string {
    const stop = this.bytes.indexOf(0, offset);
    if (offset >= end || stop < 0 || stop >= end) throw new RangeError();
    return utf8.decode(this.bytes.subarray(offset, stop));
  }
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values == null) map.set(key, [value]);
  else values.push(value);
}

/** Report every truncated or inconsistent file the same way. */
function parse<T>(label: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new NativeSymbolError(`${label} is truncated or malformed.`);
  }
}

const isElf = (bytes: Uint8Array) =>
  latin1.decode(bytes.subarray(0, 4)) === "\x7fELF";
const isMach = (bytes: Uint8Array) =>
  latin1.decode(bytes.subarray(0, 4)) === "\xcf\xfa\xed\xfe";

/** ELF, Mach-O, universal Mach-O, bitcode, and wrapped bitcode. */
const codeMagic = new Set([
  0x464c457f, 0xfeedfacf, 0xbebafeca, 0xbfbafeca, 0xdec04342, 0x0b17c0de,
]);

/** Split GNU and BSD static archives, leaving out their symbol indexes. */
function archiveEntries(
  bytes: Uint8Array,
  label: string,
): readonly ArchiveEntry[] {
  const reader = new Reader(bytes);
  if (latin1.decode(bytes.subarray(0, 8)) !== "!<arch>\n")
    throw new NativeSymbolError(`${label} is not a static archive.`);
  const entries: ArchiveEntry[] = [];
  const indexes = new Set<string>();
  let longNames: Uint8Array | undefined;
  for (let offset = 8; offset < bytes.length;) {
    const header = latin1.decode(reader.slice(offset, 60));
    const field = header.slice(48, 58).trim();
    if (!header.endsWith("`\n") || !/^\d+$/u.test(field))
      throw new RangeError();
    const size = Number(field);
    let contents = reader.slice(offset + 60, size);
    offset += 60 + size + (size % 2);
    let name = header.slice(0, 16).trimEnd();
    // An index or a name table comes once, before every object. Elsewhere, or
    // with code in it, a member of that name could escape inspection although
    // the archive's own index leads the linker to it.
    const metadata = () => {
      const unique = entries.length === 0 && !indexes.has(name);
      indexes.add(name);
      const code =
        contents.length >= 4 && codeMagic.has(new Reader(contents).u32(0));
      return unique && !code;
    };
    if ((name === "/" || name === "/SYM64/") && metadata()) continue;
    if (name === "//" && metadata()) {
      longNames = contents;
      continue;
    }
    const bsd = /^#1\/(\d+)$/u.exec(name)?.[1];
    const long = /^\/(\d+)$/u.exec(name)?.[1];
    if (bsd != null) {
      const length = Number(bsd);
      if (length > contents.length) throw new RangeError();
      name = utf8.decode(contents.subarray(0, length)).replace(/\0+$/u, "");
      contents = contents.subarray(length);
    } else if (long != null) {
      const start = Number(long);
      const end = longNames?.indexOf(10, start) ?? -1;
      if (longNames == null || end < 0) throw new RangeError();
      name = utf8.decode(longNames.subarray(start, end)).replace(/\/$/u, "");
    } else {
      name = name.replace(/\/$/u, "");
    }
    if (/^__\.SYMDEF(?:_64)?(?: SORTED)?$/u.test(name) && metadata()) continue;
    entries.push({ name, bytes: contents });
  }
  return entries;
}

interface ElfSection {
  readonly name: string;
  readonly type: number;
  readonly offset: number;
  readonly size: number;
  readonly link: number;
  readonly info: number;
  readonly entrySize: number;
}

interface ElfSymbol {
  readonly raw: string;
  readonly type: number;
  readonly bind: number;
  readonly hidden: boolean;
  readonly section: number;
  readonly value: bigint;
}

const elfMachines = { aarch64: 183, x86_64: 62 } as const;

function elfSections(reader: Reader, target: TargetDescription, kind: number) {
  if (
    reader.u8(4) !== 2 ||
    reader.u8(5) !== 1 ||
    reader.u16(16) !== kind ||
    reader.u16(18) !== elfMachines[target.architecture]
  )
    return undefined;
  const table = reader.size(40);
  const stride = reader.u16(58);
  if (table === 0 || stride < 64) throw new RangeError();
  // Large files keep the real counts in the first section header.
  const count = reader.u16(60) || reader.size(table + 32);
  const names = reader.u16(62) === 0xffff ? reader.u32(table + 40) : 0;
  const nameHeader = table + stride * (names || reader.u16(62));
  const nameStart = reader.size(nameHeader + 24);
  const nameEnd = nameStart + reader.size(nameHeader + 32);
  return Array.from({ length: count }, (_, index): ElfSection => {
    const header = table + stride * index;
    const type = reader.u32(header + 4);
    // SHT_NULL and SHT_NOBITS occupy no file bytes.
    const stored = type !== 0 && type !== 8;
    return {
      name: reader.string(nameStart + reader.u32(header), nameEnd),
      type,
      offset: stored ? reader.size(header + 24) : 0,
      size: stored ? reader.size(header + 32) : 0,
      link: reader.u32(header + 40),
      info: reader.u32(header + 44),
      entrySize: stored ? reader.size(header + 56) : 0,
    };
  });
}

function elfSymbols(
  reader: Reader,
  sections: readonly ElfSection[],
  table: ElfSection,
): readonly ElfSymbol[] {
  const strings = sections[table.link];
  if (strings == null || table.entrySize < 24) throw new RangeError();
  return Array.from(
    { length: Math.floor(table.size / table.entrySize) },
    (_, index) => {
      const entry = table.offset + index * table.entrySize;
      const info = reader.u8(entry + 4);
      return {
        raw: reader.string(
          strings.offset + reader.u32(entry),
          strings.offset + strings.size,
        ),
        type: info & 15,
        bind: info >> 4,
        hidden: [1, 2].includes(reader.u8(entry + 5) & 3),
        section: reader.u16(entry + 6),
        value: reader.u64(entry + 8),
      };
    },
  );
}

/** Split the version that assemblers append to an ELF symbol name. */
function elfName(raw: string) {
  const [, name = raw, separator, version] =
    /^(.+?)(@@?)(.*)$/u.exec(raw) ?? [];
  return { name, version, versionedOnly: separator === "@" };
}

/**
 * Drop what AddressSanitizer adds to each instrumented object: a constructor
 * that registers it, and Clang's hidden common flag, which all objects share.
 * Only objects that cannot link without its runtime can use this exemption,
 * so a weak reference does not count.
 */
function dropSanitizerParts(
  target: TargetDescription,
  object: NativeObject,
  needsRuntime: boolean,
): NativeObject {
  if (!needsRuntime || !target.sanitizers.includes("address")) return object;
  return {
    ...object,
    symbols: object.symbols.filter(
      (symbol) =>
        symbol.name !== "___asan_globals_registered" ||
        symbol.binding !== "common" ||
        !symbol.hidden,
    ),
    initializers: object.initializers.filter(
      (name) =>
        !/^(?:_sub_[DI]_00099_\d+|asan\.module_[cd]tor)$/u.test(name) &&
        name !== "l_register_call_dtors.1",
    ),
  };
}

function readElfObject(
  reader: Reader,
  target: TargetDescription,
): NativeObject | undefined {
  const sections = elfSections(reader, target, 1);
  if (sections == null) return undefined;
  const table = sections.find((section) => section.type === 2);
  const all = table == null ? [] : elfSymbols(reader, sections, table);
  const initializers: string[] = [];
  const linkerDirectives: string[] = [];
  for (const [index, section] of sections.entries()) {
    // The linker would replace this object with its intermediate code.
    if (/^\.(?:gnu\.lto_|llvm\.lto)/u.test(section.name)) return undefined;
    if (section.type === 0x6fff4c04 || section.type === 0x6fff4c01)
      linkerDirectives.push(section.name);
    if (
      section.size === 0 ||
      !(
        [14, 15, 16].includes(section.type) ||
        /^\.(?:(?:pre)?init_array|fini_array|[cd]tors)(?:\.|$)/u.test(
          section.name,
        ) ||
        /^\.(?:init|fini)$/u.test(section.name)
      )
    )
      continue;
    const names = sections
      .filter((s) => s.type === 4 && s.info === index)
      .flatMap((relocations) => {
        if (relocations.entrySize < 24) throw new RangeError();
        return Array.from(
          { length: Math.floor(relocations.size / relocations.entrySize) },
          (_, position) => {
            const entry = relocations.offset + position * relocations.entrySize;
            const symbol = all[Number(reader.u64(entry + 8) >> 32n)];
            if (symbol == null) throw new RangeError();
            // STT_SECTION relocations locate a static function by address.
            if (symbol.type !== 3) return symbol.raw;
            const address = BigInt.asUintN(
              64,
              symbol.value + reader.u64(entry + 16),
            );
            const found = all.find(
              (s) =>
                s.section === symbol.section &&
                s.type === 2 &&
                s.value === address,
            );
            return found?.raw ?? section.name;
          },
        );
      });
    initializers.push(...(names.length ? names : [section.name]));
  }
  // The resolver of a GNU indirect function runs before main, even when the
  // function is static.
  const resolvers = all
    .filter((s) => s.type === 10 && s.section !== 0)
    .map((s) => s.raw);
  const symbols = all
    .filter((symbol) => symbol.bind !== 0 && symbol.raw !== "")
    .map((symbol): NativeObjectSymbol => {
      const { name, version, versionedOnly } = elfName(symbol.raw);
      const undefinedSymbol = symbol.section === 0;
      const common =
        symbol.type === 5 || [0xfff2, 0xff02].includes(symbol.section);
      return {
        name,
        binding: undefinedSymbol
          ? "undefined"
          : common
            ? "common"
            : symbol.bind === 2
              ? "weak"
              : "strong",
        version,
        hidden: symbol.hidden,
        versionedOnly,
      };
    });
  const object = dropSanitizerParts(
    target,
    { symbols, initializers, linkerDirectives },
    all.some((s) => s.raw === "__asan_init" && s.section === 0 && s.bind === 1),
  );
  // The exemption for sanitizer constructors does not cover resolvers.
  return { ...object, initializers: [...object.initializers, ...resolvers] };
}

interface MachSection {
  readonly segment: string;
  readonly name: string;
  readonly type: number;
  readonly size: bigint;
  readonly relocations: number;
  readonly relocationCount: number;
}

interface MachSymbol {
  readonly raw: string;
  readonly type: number;
  readonly description: number;
  readonly value: bigint;
}

/** Mach-O prefixes C names with one underscore. Keep other names visible. */
function machName(raw: string): string {
  return raw.startsWith("_") ? raw.slice(1) : `asm:${raw}`;
}

function machFile(reader: Reader, target: TargetDescription, kind: number) {
  if (
    target.architecture !== "aarch64" ||
    reader.u32(4) !== 0x0100000c ||
    reader.u32(12) !== kind
  )
    return undefined;
  const sections: MachSection[] = [];
  const symbols: MachSymbol[] = [];
  const libraries: string[] = [];
  const linkerDirectives: string[] = [];
  let offset = 32;
  for (let index = 0; index < reader.u32(16); index++) {
    const command = reader.u32(offset);
    const length = reader.u32(offset + 4);
    if (length < 8) throw new RangeError();
    if (command === 0x19) {
      for (let i = 0; i < reader.u32(offset + 64); i++) {
        const section = offset + 72 + 80 * i;
        sections.push({
          segment: reader.text(section + 16, 16),
          name: reader.text(section, 16),
          type: reader.u32(section + 64) & 0xff,
          size: reader.u64(section + 40),
          relocations: reader.u32(section + 56),
          relocationCount: reader.u32(section + 60),
        });
      }
    } else if (command === 2) {
      const table = reader.u32(offset + 8);
      const strings = reader.u32(offset + 16);
      const end = strings + reader.u32(offset + 20);
      for (let i = 0; i < reader.u32(offset + 12); i++) {
        const entry = table + 16 * i;
        symbols.push({
          raw: reader.string(strings + reader.u32(entry), end),
          type: reader.u8(entry + 4),
          description: reader.u16(entry + 6),
          value: reader.u64(entry + 8),
        });
      }
    } else if (command === 0x2d) {
      linkerDirectives.push("LC_LINKER_OPTION");
    } else if (
      // Every dylib command takes the next two-level namespace ordinal.
      [0xc, 0x20, 0x80000018, 0x8000001f, 0x80000023].includes(command)
    ) {
      const name = offset + reader.u32(offset + 8);
      libraries.push(reader.string(name, offset + length));
    }
    offset += length;
  }
  return { sections, symbols, libraries, linkerDirectives };
}

function readMachObject(
  reader: Reader,
  target: TargetDescription,
): NativeObject | undefined {
  const file = machFile(reader, target, 1);
  if (file == null) return undefined;
  const initializers: string[] = [];
  for (const section of file.sections) {
    // As in ELF, intermediate code could replace the visible symbols.
    if (
      section.segment === "__GNU_LTO" ||
      (section.segment === "__LLVM" && /^__(?:bitcode|lto)/u.test(section.name))
    )
      return undefined;
    // Module initializers and terminators, interposing pairs, thread-local
    // initializers, and compact initializer offsets. Apple's macro puts its
    // interposing pairs in a regular section that dyld knows by name.
    if (
      section.size === 0n ||
      !(
        [0x9, 0xa, 0xd, 0x15, 0x16].includes(section.type) ||
        section.name === "__interpose"
      )
    )
      continue;
    const names = Array.from(
      { length: section.relocationCount },
      (_, index) => {
        const info = reader.u32(section.relocations + index * 8 + 4);
        const symbol = file.symbols[info & 0xffffff];
        // r_extern distinguishes a symbol index from a section number.
        if (!((info >>> 27) & 1) || symbol == null) return section.name;
        return symbol.raw.replace(/^_/u, "");
      },
    );
    initializers.push(...(names.length ? names : [section.name]));
  }
  // N_SYMBOL_RESOLVER also marks static functions.
  const resolvers = file.symbols
    .filter(
      (s) =>
        (s.type & 0xe0) === 0 &&
        (s.type & 0xe) !== 0 &&
        (s.description & 0x100) !== 0,
    )
    .map((s) => machName(s.raw));
  const symbols = file.symbols
    // Skip debugger records and symbols without N_EXT.
    .filter((s) => (s.type & 0xe0) === 0 && (s.type & 1) !== 0)
    .map((symbol): NativeObjectSymbol => {
      const name = machName(symbol.raw);
      const undefinedSymbol = (symbol.type & 0xe) === 0;
      return {
        name,
        binding: undefinedSymbol
          ? symbol.value === 0n
            ? "undefined"
            : "common"
          : symbol.description & 0x80
            ? "weak"
            : "strong",
        version: undefined,
        hidden: (symbol.type & 0x10) !== 0,
        versionedOnly: false,
      };
    });
  const object = dropSanitizerParts(
    target,
    { symbols, initializers, linkerDirectives: file.linkerDirectives },
    file.symbols.some(
      (s) =>
        s.raw === "___asan_init" &&
        (s.type & 0xef) === 1 &&
        // N_WEAK_REF
        (s.description & 0x40) === 0,
    ),
  );
  // The exemption for sanitizer constructors does not cover resolvers.
  return { ...object, initializers: [...object.initializers, ...resolvers] };
}

/** Read every member of an archive built for the selected target. */
export function readNativeArchive(
  target: TargetDescription,
  bytes: Uint8Array,
  label: string,
): readonly NativeArchiveMember[] {
  return parse(label, () =>
    archiveEntries(bytes, label).map((entry) => {
      const member = `${label}(${entry.name})`;
      return parse(member, () => {
        const reader = new Reader(entry.bytes);
        const elf = target.executableFormat === "elf";
        const object = (elf ? isElf : isMach)(entry.bytes)
          ? (elf ? readElfObject : readMachObject)(reader, target)
          : undefined;
        if (object == null)
          throw new NativeSymbolError(
            `${member} is not a native object for ${target.name}.`,
          );
        return { name: entry.name, ...object };
      });
    }),
  );
}

/** Library names for the version indexes in an ELF image's `.dynsym`. */
function elfVersionLibraries(
  reader: Reader,
  sections: readonly ElfSection[],
): ReadonlyMap<number, string> {
  const versions = new Map<number, string>();
  // SHT_GNU_verneed holds one record per library and one entry per version.
  const needed = sections.find((s) => s.type === 0x6ffffffe);
  if (needed == null) return versions;
  const strings = sections[needed.link];
  if (strings == null) throw new RangeError();
  let record = needed.offset;
  for (let i = 0; i < needed.info; i++) {
    const library = reader.string(
      strings.offset + reader.u32(record + 4),
      strings.offset + strings.size,
    );
    let entry = record + reader.u32(record + 8);
    for (let j = 0; j < reader.u16(record + 2); j++) {
      versions.set(reader.u16(entry + 6) & 0x7fff, library);
      const next = reader.u32(entry + 12);
      if (next === 0) break;
      entry += next;
    }
    const following = reader.u32(record + 12);
    if (following === 0) break;
    record += following;
  }
  return versions;
}

function readElfImage(
  reader: Reader,
  target: TargetDescription,
): NativeImage | undefined {
  const sections =
    elfSections(reader, target, 2) ?? elfSections(reader, target, 3);
  const table = sections?.find((section) => section.type === 2);
  if (sections == null || table == null) return undefined;
  const defined = new Map<string, bigint[]>();
  const globals = new Set<string>();
  for (const symbol of elfSymbols(reader, sections, table)) {
    // Skip undefined, section, and file symbols.
    if (symbol.section === 0 || [3, 4].includes(symbol.type)) continue;
    const { name } = elfName(symbol.raw);
    append(defined, name, symbol.value);
    if (symbol.bind !== 0) globals.add(name);
  }
  const imports = new Map<string, string | undefined>();
  const exported = new Set<string>();
  const dynamic = sections.find((section) => section.type === 11);
  if (dynamic != null) {
    const versions = elfVersionLibraries(reader, sections);
    const indexes = sections.find((s) => s.type === 0x6fffffff);
    const symbols = elfSymbols(reader, sections, dynamic);
    for (const [index, symbol] of symbols.entries()) {
      const { name } = elfName(symbol.raw);
      if (symbol.bind === 0) continue;
      if (symbol.section !== 0) {
        exported.add(name);
        continue;
      }
      const version =
        indexes == null ? 0 : reader.u16(indexes.offset + index * 2) & 0x7fff;
      imports.set(name, versions.get(version));
    }
  }
  const libraries: string[] = [];
  const entries = sections.find((section) => section.type === 6);
  const strings = entries == null ? undefined : sections[entries.link];
  if (entries != null && strings != null) {
    for (let at = 0; at < entries.size; at += 16) {
      // DT_NEEDED
      if (reader.u64(entries.offset + at) !== 1n) continue;
      const name = strings.offset + reader.size(entries.offset + at + 8);
      libraries.push(reader.string(name, strings.offset + strings.size));
    }
  }
  return { defined, globals, imports, exported, libraries };
}

function readMachImage(
  reader: Reader,
  target: TargetDescription,
): NativeImage | undefined {
  const file = machFile(reader, target, 2);
  if (file == null || file.symbols.length === 0) return undefined;
  const defined = new Map<string, bigint[]>();
  const globals = new Set<string>();
  const imports = new Map<string, string | undefined>();
  for (const symbol of file.symbols) {
    if (symbol.type & 0xe0) continue;
    const name = machName(symbol.raw);
    if ((symbol.type & 0xe) === 0) {
      const ordinal = symbol.description >> 8;
      imports.set(name, file.libraries[ordinal - 1]);
      continue;
    }
    append(defined, name, symbol.value);
    if (symbol.type & 1) globals.add(name);
  }
  // The two-level namespace keeps libraries from binding to the executable.
  return {
    defined,
    globals,
    imports,
    exported: new Set(),
    libraries: file.libraries,
  };
}

/** Read the symbols that a linked executable defines and imports. */
export function readNativeImage(
  target: TargetDescription,
  bytes: Uint8Array,
): NativeImage {
  return parse("The executable", () => {
    const reader = new Reader(bytes);
    const elf = target.executableFormat === "elf";
    const image = (elf ? isElf : isMach)(bytes)
      ? (elf ? readElfImage : readMachImage)(reader, target)
      : undefined;
    if (image == null)
      throw new NativeSymbolError(
        `The executable has no readable symbol table for ${target.name}.`,
      );
    return image;
  });
}

const systemSets = new Map<TargetName, ReadonlySet<string>>();

/** Names defined by the target's C and system libraries. */
function systemNames(target: TargetName): ReadonlySet<string> {
  let names = systemSets.get(target);
  if (names == null) {
    names = new Set(
      Object.entries(systemSymbolGroups)
        .filter(([targets]) => targets.split(",").includes(target))
        .flatMap(([, list]) => list.trim().split(/\s+/u)),
    );
    systemSets.set(target, names);
  }
  return names;
}

const compilerRuntimeNames = new Set(
  compilerRuntimeSymbols.trim().split(/\s+/u),
);

/** Supplied by the linker or by the C startup objects on some target. */
const linkerNames = new Set(
  (
    "_start _start_c _init _fini _DYNAMIC _GLOBAL_OFFSET_TABLE_ " +
    "_PROCEDURE_LINKAGE_TABLE_ __bss_start __data_start __dso_handle " +
    "__ehdr_start __executable_start __eh_frame_hdr_start " +
    "__preinit_array_start __preinit_array_end __init_array_start " +
    "__init_array_end __fini_array_start __fini_array_end " +
    "__rela_iplt_start __rela_iplt_end _mh_execute_header data_start " +
    "_IO_stdin_used end _end etext _etext edata _edata"
  ).split(" "),
);

const sanitizerName =
  /^___?(?:a|hwa|l|m|t|ub)san_|^__(?:sanitizer|interceptor|interception)_/u;

/**
 * Say who else defines a name. The binding of the archive's definition does
 * not matter: a weak or common definition is still extracted to satisfy an
 * undefined reference before the linker reaches a system library.
 */
function otherOwner(target: TargetName, name: string): string | undefined {
  if (name === "main" || name.startsWith("oseo_"))
    return "the Oseo runtime or generated code";
  if (linkerNames.has(name)) return "the linker or C startup files";
  if (sanitizerName.test(name)) return "a sanitizer runtime";
  // Darwin exports variants of a function under suffixed names, such as
  // open$NOCANCEL. The table holds the name before the suffix, except for
  // Objective-C classes.
  const base = target === "macos-aarch64" ? name.replace(/\$.*$/u, "") : name;
  if ([name, base].some((n) => systemNames(target).has(n)))
    return `the ${target} system libraries`;
  if (compilerRuntimeNames.has(name)) return "the compiler runtime";
  return undefined;
}

/** One definition in the provider SDK. */
export interface SdkSymbol extends NativeObjectSymbol {
  readonly archive: string;
  readonly member: string;
}

/** Every definition in the SDK, by its name without a version. */
export type SdkSymbols = ReadonlyMap<string, readonly SdkSymbol[]>;

const where = ({ archive, member }: SdkSymbol) => `${archive}(${member})`;

function refuse(problems: readonly string[]): void {
  if (problems.length === 0) return;
  const rest = problems.length - 8;
  throw new NativeSymbolError(
    "The native provider symbols were refused: " +
      problems.slice(0, 8).join(" ") +
      (rest > 0 ? ` There are ${rest} more problems.` : ""),
  );
}

/**
 * Check the approved archives before any tool runs. Every member counts,
 * including one that only another member's reference would extract.
 */
export function checkSdkArchives(
  target: TargetDescription,
  archives: readonly ArchiveEntry[],
): SdkSymbols {
  const symbols = new Map<string, SdkSymbol[]>();
  const definitionsOf = new Map<string, SdkSymbol[]>();
  const problems: string[] = [];
  for (const { name: archive, bytes } of archives) {
    for (const object of readNativeArchive(target, bytes, archive)) {
      const member = `${archive}(${object.name})`;
      for (const name of object.initializers)
        problems.push(`${member} runs ${name} outside any binding.`);
      for (const name of object.linkerDirectives)
        problems.push(`${member} requests other libraries through ${name}.`);
      for (const symbol of object.symbols) {
        if (symbol.binding === "undefined") continue;
        const owner = otherOwner(target.name, symbol.name);
        if (owner != null) {
          const kind =
            symbol.version == null
              ? symbol.binding
              : `${symbol.binding} versioned`;
          problems.push(
            `${member} has a ${kind} definition of ${symbol.name}, ` +
              `which belongs to ${owner}.`,
          );
        }
        const definition = { ...symbol, archive, member: object.name };
        append(symbols, symbol.name, definition);
        // A default version defines both the plain name and that version.
        if (!symbol.versionedOnly)
          append(definitionsOf, symbol.name, definition);
        if (symbol.version != null)
          append(definitionsOf, `${symbol.name}@${symbol.version}`, definition);
      }
    }
  }
  for (const [name, definitions] of definitionsOf) {
    const strong = definitions.filter((d) => d.binding === "strong");
    if (strong.length > 1)
      problems.push(
        `${name} is defined more than once: ${strong.map(where).join(", ")}.`,
      );
  }
  refuse(problems);
  return symbols;
}

/** One declared C symbol, its adapter, and the provider on record. */
export interface NativeFfiBinding {
  readonly symbol: string;
  /** External name of the generated adapter that calls the symbol. */
  readonly adapter: string;
  /** Position of the adapter among the runtime's source files. */
  readonly adapterIndex: number;
  /**
   * Whether no call can pass the adapter's checks. Only one scratch lease
   * exists at a time, so an adapter that borrows two always fails first, and
   * the compiler may remove its call.
   */
  readonly unreachable: boolean;
  /**
   * Set for the release function of an owned resource. Several headers can
   * declare one resource, and any of their sources can define its release.
   */
  readonly release: boolean;
  readonly provider:
    | { readonly kind: "system"; readonly library: string }
    | {
        readonly kind: "bundled";
        readonly source: string;
        readonly index: number;
      };
}

const systemLibraries = {
  "linux-x86_64-gnu": { c: "libc.so.6", m: "libm.so.6" },
  "linux-aarch64-musl": { c: "libc.a" },
  "macos-aarch64": { System: "/usr/lib/libSystem.B.dylib" },
} satisfies Record<TargetName, Readonly<Record<string, string>>>;

/** Map the inventory's library to the name a linked image records. */
export function systemLibrary(target: TargetName, library: string): string {
  const name = Object.entries(systemLibraries[target]).find(
    ([key]) => key === library,
  )?.[1];
  if (name == null)
    throw new NativeSymbolError(`${target} has no system library ${library}.`);
  return name;
}

/** Release functions that an adapter refers to through its resource types. */
function releasesOf(binding: FfiBinding): ReadonlySet<string> {
  const releases = new Set<string>();
  const types = [
    binding.result,
    ...binding.parameters.map((p) => (p.kind === "output" ? p.scalar : p)),
  ];
  for (const type of types) {
    if (type === "int" || type === "double" || type === "void") continue;
    if (type.kind === "handle") releases.add(type.release);
  }
  return releases;
}

/** One generated translation unit, by the inputs that it came from. */
export interface GeneratedAdapterSource {
  readonly name: string;
  readonly provenance: GeneratedRuntimeProvenance;
}

/**
 * Read back the declarations behind the generated adapters. The recorded
 * digest proves that this is the text the adapters were generated from.
 */
export async function collectFfiBindings(
  host: CompilerHost,
  runtime: RuntimeInput,
  target: TargetName,
  generated: readonly GeneratedAdapterSource[],
): Promise<readonly NativeFfiBinding[]> {
  const inputs = runtime.generatedInputs ?? [];
  // The toolchain archives one object per source in this order.
  const sources = [
    ...runtime.assets.filter((a) => a.kind === "source"),
    ...inputs,
  ].map((source) => source.name);
  const bindings = await Promise.all(
    inputs.map(async (input) => {
      if (input.kind !== "ffi-adapter") return [];
      const { href } = input.url;
      const { inputDigest, source } = await readGeneratedInput(
        host,
        href,
        true,
      );
      const header = resolveFfiHeader(target, input, runtime.assets);
      const unit = generated.find((asset) => asset.name === input.name);
      const parsed =
        header &&
        parseFfiDeclaration({ sourceId: href, source }, header.typedefs);
      if (
        header == null ||
        parsed?.declaration == null ||
        unit?.provenance.inputDigest !== inputDigest
      )
        throw new NativeSymbolError(`The FFI declaration changed: ${href}.`);
      const { provider } = header;
      const recorded: NativeFfiBinding["provider"] =
        provider.kind === "system"
          ? { kind: "system", library: systemLibrary(target, provider.library) }
          : {
              kind: "bundled",
              source: provider.source,
              index: sources.indexOf(provider.source),
            };
      return parsed.declaration.bindings.flatMap((binding, index) => {
        const record = (symbol: string, release: boolean) => ({
          symbol,
          adapter: ffiAdapterName(runtime.abiVersion, input.moduleIndex, index),
          adapterIndex: sources.indexOf(input.name),
          unreachable:
            binding.parameters.filter((p) => p.kind === "lease").length > 1,
          release,
          provider: recorded,
        });
        const releases = [...releasesOf(binding)];
        return [record(binding.symbol, false)].concat(
          releases.map((symbol) => record(symbol, true)),
        );
      });
    }),
  );
  return bindings.flat();
}

const recordedProvider = (provider: NativeFfiBinding["provider"]) =>
  provider.kind === "bundled" ? provider.source : provider.library;

/** References in a runtime archive that passed the checks. */
export interface RuntimeReferences {
  /** Undefined names of every member. */
  readonly names: ReadonlySet<string>;
  /** Adapters whose call the compiler removed as unreachable. */
  readonly uncalled: ReadonlySet<string>;
  /** The bundled source that defines each bound symbol. */
  readonly bundledSources: ReadonlyMap<string, string>;
}

/**
 * Check the built or cached runtime archive before linking it. Only this
 * archive shows the names that bundled C sources and adapters define.
 */
export async function checkRuntimeArchive(
  target: TargetDescription,
  path: string,
  sdk: SdkSymbols,
  bindings: readonly NativeFfiBinding[],
): Promise<RuntimeReferences> {
  const members = readNativeArchive(
    target,
    await readFile(path),
    "The runtime archive",
  );
  const problems: string[] = [];
  const references = new Set<string>();
  const uncalled = new Set<string>();
  const bundledSources = new Map<string, string>();
  const definitions = new Map<string, number[]>();
  for (const [index, member] of members.entries()) {
    // An SDK header can add either one to a bundled source or an adapter.
    for (const name of [...member.initializers, ...member.linkerDirectives])
      problems.push(`The runtime member ${member.name} contains ${name}.`);
    for (const { binding, name } of member.symbols) {
      if (binding === "undefined") {
        references.add(name);
        continue;
      }
      append(definitions, name, index);
      const owner = name.startsWith("oseo_")
        ? undefined
        : otherOwner(target.name, name);
      if (owner != null)
        problems.push(
          `The runtime member ${member.name} defines ${name}, ` +
            `which belongs to ${owner}.`,
        );
      for (const definition of sdk.get(name) ?? [])
        problems.push(
          `${where(definition)} defines ${name}, which the runtime member ` +
            `${member.name} also defines.`,
        );
    }
  }
  for (const name of references) {
    const found = (sdk.get(name) ?? []).filter((d) => !d.versionedOnly);
    if (found.length > 1)
      problems.push(
        `The runtime needs ${name}, which is defined more than once: ` +
          `${found.map(where).join(", ")}.`,
      );
  }
  for (const binding of bindings) {
    const { adapter, adapterIndex, provider, symbol } = binding;
    const member = members[adapterIndex];
    if (
      !member?.symbols.some(
        (s) => s.name === symbol && s.binding === "undefined",
      )
    ) {
      // Otherwise a header macro or an assembler label redirected the call.
      if (member != null && binding.unreachable) uncalled.add(adapter);
      else problems.push(`The adapter for ${symbol} does not refer to it.`);
    }
    const found = definitions.get(symbol) ?? [];
    const allowed = bindings
      .filter(
        (b) =>
          b === binding ||
          (binding.release && b.release && b.symbol === symbol),
      )
      .flatMap((b) => (b.provider.kind === "bundled" ? [b.provider] : []));
    const source = allowed.find((b) => b.index === found[0]);
    if (source != null && found.length === 1)
      bundledSources.set(symbol, source.source);
    else if (provider.kind === "bundled" || found.length > 0)
      problems.push(
        `${symbol} is not supplied only by its recorded provider, ` +
          `${recordedProvider(provider)}.`,
      );
  }
  refuse(problems);
  return { names: references, uncalled, bundledSources };
}

/** The provider that supplied one admitted symbol to an executable. */
export type NativeSymbolProvider = { readonly symbol: string } & (
  | { readonly kind: "system"; readonly library: string }
  /** Compiler support code that replaces the system definition. */
  | { readonly kind: "toolchain"; readonly library: string }
  | { readonly kind: "bundled"; readonly source: string }
  | {
      readonly kind: "sdk";
      readonly archive: string;
      readonly member: string;
      readonly version: string | undefined;
    }
);

/**
 * Zig's compiler-rt can satisfy these references before libc does. It always
 * does on musl, and in checked builds it also does on the other targets.
 */
const compilerRuntimeReplacements: ReadonlySet<string> = new Set(["memcmp"]);

/** Identify the target library or a reviewed toolchain replacement. */
export function systemProvider(
  target: TargetDescription,
  image: NativeImage,
  symbol: string,
  library: string,
): NativeSymbolProvider | undefined {
  // An import settles the provider, even if some member has a static function
  // of the same name.
  if (image.imports.has(symbol)) {
    const actual = image.imports.get(symbol);
    if (actual === library) return { symbol, kind: "system", library };
    // ASan's shared runtime intercepts libc calls without a symbol version.
    const sanitizer = image.libraries.find((name) =>
      name.startsWith("libasan.so."),
    );
    return actual == null && sanitizer != null
      ? { symbol, kind: "toolchain", library: sanitizer }
      : undefined;
  }
  const addresses = image.defined.get(symbol);
  if (addresses == null) return undefined;
  const sharesAddress = (alias: string) =>
    image.defined.get(alias)?.some((address) => addresses.includes(address));
  // Clang links ASan statically on Linux, and the runtime then defines the
  // libc calls that it intercepts. No checked archive can define these names.
  if (
    image.defined.has("__asan_init") &&
    [`__interceptor_trampoline_${symbol}`, `__interceptor_${symbol}`].some(
      sharesAddress,
    )
  )
    return { symbol, kind: "toolchain", library: "libclang_rt.asan" };
  // Zig keeps a local alias for each definition from compiler-rt.
  if (sharesAddress(`compiler_rt.${symbol}`))
    return compilerRuntimeReplacements.has(symbol)
      ? { symbol, kind: "toolchain", library: "compiler_rt" }
      : undefined;
  // A static profile leaves no import. The archive checks already ruled
  // out the runtime and the SDK, so libc is the only other definition.
  return target.abi === "musl" && systemNames(target.name).has(symbol)
    ? { symbol, kind: "system", library }
    : undefined;
}

/**
 * Report which provider the linker chose for every declared symbol and for
 * every SDK symbol in the executable. A symbol that nothing linked is left
 * out. Loader overrides after the build are outside this check.
 */
export async function checkLinkedSymbols(
  target: TargetDescription,
  path: string,
  sdk: SdkSymbols,
  bindings: readonly NativeFfiBinding[],
  references: RuntimeReferences,
): Promise<readonly NativeSymbolProvider[]> {
  const image = readNativeImage(target, await readFile(path));
  const providers = new Map<string, NativeSymbolProvider>();
  const problems: string[] = [];
  for (const { adapter, provider, symbol } of bindings) {
    // The linker extracts an adapter only when the program needs it.
    if (references.uncalled.has(adapter) || !image.defined.has(adapter))
      continue;
    const source = references.bundledSources.get(symbol);
    const found =
      provider.kind === "system"
        ? systemProvider(target, image, symbol, provider.library)
        : source != null && image.defined.has(symbol)
          ? { symbol, kind: "bundled" as const, source }
          : undefined;
    if (found != null) providers.set(symbol, found);
    else
      problems.push(
        `${symbol} did not come from its recorded provider, ` +
          `${recordedProvider(provider)}.`,
      );
  }
  for (const [symbol, definitions] of sdk) {
    const [definition, ...others] = definitions;
    if (image.exported.has(symbol))
      problems.push(
        `${symbol} from ${definitions.map(where).join(", ")} replaces a ` +
          "symbol that a shared system library uses.",
      );
    // Merged weak or common definitions have no single provider. Zig's linker
    // drops ELF versions, so several versions cannot be told apart either.
    if (definition == null || others.length > 0) continue;
    // Linking turns hidden symbols into local ones, which a static function
    // elsewhere may share. Only a reference proves where they came from.
    const linked = definition.hidden
      ? references.names.has(symbol) && image.defined.has(symbol)
      : image.globals.has(symbol);
    if (!linked) continue;
    const { archive, member, version } = definition;
    providers.set(symbol, {
      symbol,
      kind: "sdk",
      archive,
      member,
      version,
    });
  }
  refuse(problems);
  return [...providers.values()].toSorted((left, right) =>
    left.symbol < right.symbol ? -1 : 1,
  );
}
