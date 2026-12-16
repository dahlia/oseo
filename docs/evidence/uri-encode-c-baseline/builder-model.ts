// Checks the probed Encode entry bodies in the host JavaScript engine and
// models the copying and heap retention of each output construction. Run
// from the repository root:
//
//   mise exec -- node docs/evidence/uri-encode-c-baseline/builder-model.ts
//
// It builds and runs no native code. The model follows the C runtime as of
// this record: oseo_add() copies both operands into a temporary buffer and
// oseo_internal_allocate_string() copies that buffer into the new String,
// and an ordinary run collects nothing before the context is destroyed.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** An operand Encode converts with ToString: a string or a hinted object. */
type Operand = string | { readonly toString: () => string };
type Encoder = (input: Operand, escapeReserved: boolean) => string | null;

function loadEntry(name: string): Encoder {
  const url = new URL(
    `../../../tests/fixtures/uri-encode-baseline/${name}`,
    import.meta.url,
  );
  const source = readFileSync(url, "utf8");
  // SAFETY: the fixture declares exactly oseoPrivateUriEncode, which takes
  // an operand and a flag and returns a string or null.
  return new Function(`${source}\nreturn oseoPrivateUriEncode;`)() as Encoder;
}

function reference(input: string, escapeReserved: boolean): string | null {
  try {
    return escapeReserved ? encodeURIComponent(input) : encodeURI(input);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

// A deterministic generator over units that reach every Encode branch.
function* cases(): Generator<string> {
  yield* [
    "",
    "\u0000\u007f\u0080߿ࠀ퟿￾￿",
    "𐀀􏿿😀#😀",
    ";/?:@&=+$,#-_.!~*'() %[]\\^`{|}<>\"",
    "\ud800",
    "\udc00",
    "a\ud800",
    "\udfffa",
    "𐀀\udc00",
    "\udc00\ud800",
    "\ud800𐀀",
    "ok\ud83d",
    "a /é中😀".repeat(512),
  ];
  const alphabet = [
    0x41, 0x7a, 0x30, 0x5f, 0x2d, 0x2f, 0x23, 0x20, 0x25, 0xe9, 0x7ff, 0x800,
    0x4e2d, 0xd83d, 0xde00, 0xdbff, 0xdfff, 0xffff,
  ];
  let state = 0x2545f491;
  for (let count = 0; count < 2000; count++) {
    let text = "";
    const length = count % 97;
    for (let index = 0; index < length; index++) {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      text += String.fromCharCode(alphabet[state % alphabet.length] ?? 0x41);
    }
    yield text;
  }
}

const entries = {
  flat: loadEntry("encode-entry.js"),
  balanced: loadEntry("encode-entry-balanced.js"),
};
let checked = 0;
for (const input of cases()) {
  for (const escapeReserved of [false, true]) {
    const expected = reference(input, escapeReserved);
    for (const [name, encode] of Object.entries(entries)) {
      assert.equal(encode(input, escapeReserved), expected, name);
    }
    checked++;
  }
}
// The template literal applies ToString with the string hint.
const hinted = { toString: () => "a b", valueOf: () => "c d" };
for (const encode of Object.values(entries)) {
  assert.equal(encode(hinted, true), "a%20b");
}
console.log(`correctness: ${checked} operand and flag pairs matched`);

/** Copied and newly allocated String units for one construction. */
interface Cost {
  copied: number;
  allocated: number;
}

// The output pieces of Encode: one unescaped unit or one code point's
// escapes, in order.
function pieces(input: string, escapeReserved: boolean): readonly string[] {
  const result: string[] = [];
  for (const character of input) {
    const encoded = escapeReserved
      ? encodeURIComponent(character)
      : encodeURI(character);
    result.push(encoded);
  }
  return result;
}

function concatenation(cost: Cost) {
  return (left: string, right: string): string => {
    const length = left.length + right.length;
    cost.copied += 2 * length;
    cost.allocated += length;
    return left + right;
  };
}

// The probed flat body: each unescaped unit and each escape character
// joins the accumulated result separately.
function flat(parts: readonly string[]): Cost {
  const cost = { copied: 0, allocated: 0 };
  const join = concatenation(cost);
  let result = "";
  for (const part of parts) {
    if (part.length === 1) result = join(result, part);
    else {
      for (let octet = 0; octet < part.length; octet += 3) {
        result = join(result, "%");
        result = join(result, part[octet + 1] ?? "");
        result = join(result, part[octet + 2] ?? "");
      }
    }
  }
  return cost;
}

// Builds one piece the way encode-entry-balanced.js does: an unescaped
// unit needs no join, the first escape takes two joins, and each further
// escape takes two joins of its own and one onto the piece.
function piece(join: (left: string, right: string) => string, part: string) {
  if (part.length === 1) return part;
  let built = "";
  for (let octet = 0; octet < part.length; octet += 3) {
    const escape = join(
      join("%", part[octet + 1] ?? ""),
      part[octet + 2] ?? "",
    );
    built = octet === 0 ? escape : join(built, escape);
  }
  return built;
}

// One join of each finished piece onto a flat result.
function pieceFirst(parts: readonly string[]): Cost {
  const cost = { copied: 0, allocated: 0 };
  const join = concatenation(cost);
  let result = "";
  for (const part of parts) result = join(result, piece(join, part));
  return cost;
}

// Pieces collect in a chunk that joins a flat result once full.
function chunked(parts: readonly string[], size: number): Cost {
  const cost = { copied: 0, allocated: 0 };
  const join = concatenation(cost);
  let result = "";
  let chunk = "";
  for (const part of parts) {
    chunk = join(chunk, piece(join, part));
    if (chunk.length >= size) {
      result = join(result, chunk);
      chunk = "";
    }
  }
  if (chunk !== "") join(result, chunk);
  return cost;
}

// The balanced body: full chunks climb a binary counter of levels.
function balanced(parts: readonly string[], size: number): Cost {
  const cost = { copied: 0, allocated: 0 };
  const join = concatenation(cost);
  const levels: string[] = [];
  let chunk = "";
  for (const part of parts) {
    chunk = join(chunk, piece(join, part));
    if (chunk.length >= size) {
      let carry = chunk;
      let level = 0;
      chunk = "";
      while (levels[level]) {
        carry = join(levels[level] ?? "", carry);
        levels[level] = "";
        level++;
      }
      levels[level] = carry;
    }
  }
  let result = chunk;
  for (const held of levels) if (held) result = join(held, result);
  return cost;
}

// The C builder appends one unescaped unit or one three-unit escape at
// a time. Charge the populated units if realloc moves the buffer. The
// final String copies the builder, which is freed before return.
function builder(parts: readonly string[]): Cost {
  let length = 0;
  let capacity = 0;
  let copied = 0;
  for (const part of parts) {
    const width = part.length === 1 ? 1 : 3;
    for (let index = 0; index < part.length; index += width) {
      const required = length + width;
      if (required > capacity) {
        copied += length;
        capacity = capacity === 0 ? 16 : capacity;
        while (capacity < required) capacity *= 2;
      }
      copied += width;
      length = required;
    }
  }
  return { copied: copied + length, allocated: length };
}

const workloads = [
  ["17-unit encodeURI", "path to/café?中=😀", false],
  ["17-unit encodeURIComponent", "path to/café?中=😀", true],
  ["3,584-unit encodeURIComponent", "a /é中😀".repeat(512), true],
] as const;
const strategies = {
  "C builder": builder,
  "flat, per character": flat,
  "flat, per piece": pieceFirst,
  "32-unit chunks, flat": (parts: readonly string[]) => chunked(parts, 32),
  "32-unit chunks, balanced": (parts: readonly string[]) => balanced(parts, 32),
};
for (const [label, input, escapeReserved] of workloads) {
  const parts = pieces(input, escapeReserved);
  const output = parts.join("").length;
  console.log(`\n${label}: ${input.length} input units, ${output} output`);
  for (const [name, model] of Object.entries(strategies)) {
    const { copied, allocated } = model(parts);
    console.log(`  ${name}: copied=${copied} allocated=${allocated}`);
  }
}
