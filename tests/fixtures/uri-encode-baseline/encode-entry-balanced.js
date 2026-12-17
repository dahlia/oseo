"use strict";

// Encode in the private entry's admitted form with balanced output assembly.
// Each iteration produces one piece: an unescaped unit or the escapes of one
// code point. Pieces collect in a chunk; a full chunk enters a binary counter
// of levels, where an occupied level merges with the incoming carry, so each
// output unit is copied once per level it climbs. The levels array is a
// literal with every slot present, so reads and writes find own data
// properties and never reach Array.prototype. Code units still come from
// String.prototype.charCodeAt, and an unpaired surrogate returns null
// because the entry cannot reach %URIError%.
function oseoPrivateUriEncode(input, escapeReserved) {
  const string = `${input}`;
  const hex = "0123456789ABCDEF";
  const reserved = ";/?:@&=+$,#";
  const levels = [
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
  ];
  let chunk = "";
  let index = 0;
  while (index < string.length) {
    const unit = string.charCodeAt(index);
    const character = string[index];
    let keep =
      (unit >= 65 && unit <= 90) ||
      (unit >= 97 && unit <= 122) ||
      (unit >= 48 && unit <= 57) ||
      unit === 95 ||
      unit === 45 ||
      unit === 46 ||
      unit === 33 ||
      unit === 126 ||
      unit === 42 ||
      unit === 39 ||
      unit === 40 ||
      unit === 41;
    if (!keep && !escapeReserved) {
      let probe = 0;
      while (probe < reserved.length) {
        if (reserved[probe] === character) keep = true;
        probe = probe + 1;
      }
    }
    let piece = character;
    if (keep) {
      index = index + 1;
    } else {
      let codePoint = unit;
      let consumed = 1;
      if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < string.length) {
        const next = string.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          codePoint = 0x10000 + ((unit - 0xd800) << 10) + (next - 0xdc00);
          consumed = 2;
        }
      }
      if (consumed === 1 && unit >= 0xd800 && unit <= 0xdfff) return null;
      index = index + consumed;
      let lead;
      let trail = 0;
      let count;
      if (codePoint <= 0x7f) {
        lead = codePoint;
        count = 0;
      } else if (codePoint <= 0x7ff) {
        lead = 0xc0 | (codePoint >> 6);
        count = 1;
      } else if (codePoint <= 0xffff) {
        lead = 0xe0 | (codePoint >> 12);
        count = 2;
      } else {
        lead = 0xf0 | (codePoint >> 18);
        count = 3;
      }
      piece = "%" + hex[lead >> 4] + hex[lead & 15];
      while (trail < count) {
        const shift = 6 * (count - trail - 1);
        const octet = 0x80 | ((codePoint >> shift) & 0x3f);
        piece = piece + ("%" + hex[octet >> 4] + hex[octet & 15]);
        trail = trail + 1;
      }
    }
    chunk = chunk + piece;
    if (chunk.length >= 32) {
      let carry = chunk;
      let level = 0;
      chunk = "";
      while (levels[level] !== "") {
        carry = levels[level] + carry;
        levels[level] = "";
        level = level + 1;
      }
      levels[level] = carry;
    }
  }
  let result = chunk;
  let level = 0;
  while (level < 32) {
    if (levels[level] !== "") result = levels[level] + result;
    level = level + 1;
  }
  return result;
}
