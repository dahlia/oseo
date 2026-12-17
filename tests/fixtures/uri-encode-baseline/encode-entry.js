"use strict";

// The Encode body in the private entry's admitted form. It reads code units
// with charCodeAt, converts with a template literal, and returns null for an
// unpaired surrogate because the entry cannot reach %URIError%.
function oseoPrivateUriEncode(input, escapeReserved) {
  const string = `${input}`;
  const hex = "0123456789ABCDEF";
  const reserved = ";/?:@&=+$,#";
  let result = "";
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
    if (keep) {
      result = result + character;
      index = index + 1;
      continue;
    }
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
    let octets;
    if (codePoint <= 0x7f) octets = [codePoint];
    else if (codePoint <= 0x7ff) {
      octets = [0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f)];
    } else if (codePoint <= 0xffff) {
      octets = [
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      ];
    } else {
      octets = [
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      ];
    }
    let octet = 0;
    while (octet < octets.length) {
      result = result + "%" + hex[octets[octet] >> 4] + hex[octets[octet] & 15];
      octet = octet + 1;
    }
  }
  return result;
}
