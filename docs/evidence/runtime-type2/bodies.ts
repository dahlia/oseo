// TypeScript bodies for the structural probe, one per Type 2 C function.
//
// Each body is a private-entry Script function. It has no globals and no
// nested functions, so it writes trunc(x) as x - x % 1, tests finiteness with
// x - x === 0, and spells infinity as 1e999. `control` is the C expression
// the driver compares it with; a[i] is operand i. `pools` names the operand
// domains, which the driver combines exhaustively.

/** One function's TypeScript body and the C call it must agree with. */
export interface ProbeBody {
  readonly symbol: string;
  readonly unit: string;
  readonly parameters: string;
  readonly body: string;
  readonly control: string;
  readonly pools: readonly string[];
}

const space =
  "(u >= 9 && u <= 13) || u === 32 || u === 0xa0 || u === 0x1680 || " +
  "(u >= 0x2000 && u <= 0x200a) || u === 0x2028 || u === 0x2029 || " +
  "u === 0x202f || u === 0x205f || u === 0x3000 || u === 0xfeff";
const line = "u === 10 || u === 13 || u === 0x2028 || u === 0x2029";
const decimal = "u >= 48 && u <= 57";
const upper = "u >= 65 && u <= 90";
const lower = "u >= 97 && u <= 122";
const integerOrInfinity =
  "n = +n; if (n !== n) return 0; if (n - n !== 0) return n; " +
  "n = n - n % 1; return n === 0 ? 0 : n;";
const sameValueRest = "return l === r;";

function hex(missing: number): string {
  return (
    `if (${decimal}) return u - 48; ` +
    "if (u >= 97 && u <= 102) return u - 87; " +
    `if (u >= 65 && u <= 70) return u - 55; return ${missing};`
  );
}

function modulo(name: string, modulus: string): string {
  return (
    `if (${name} - ${name} !== 0) return 0; ` +
    `let w = (${name} - ${name} % 1) % (${modulus}); ` +
    `if (w < 0) w = w + (${modulus}); return w === 0 ? 0 : w;`
  );
}

function clamp(value: string, length: string): string {
  return (
    `if (${value} === -1e999) return 0; if (${value} < 0) { ` +
    `const s = ${length} + ${value}; return s > 0 ? s : 0; } ` +
    `return ${value} < ${length} ? ${value} : ${length};`
  );
}

/** A classifier over one code unit or code point. */
function unitTest(
  unit: string,
  symbol: string,
  test: string,
  cast = "UNIT",
  pool = "UNIT",
): ProbeBody {
  return {
    symbol,
    unit,
    parameters: "u",
    body: `return ${test};`,
    control: `BOOL(${symbol}(${cast}(0)))`,
    pools: [pool],
  };
}

/** A digit or letter table over one code unit or code point. */
function unitValue(
  unit: string,
  symbol: string,
  body: string,
  cast = "UNIT",
  pool = "UNIT",
): ProbeBody {
  return {
    symbol,
    unit,
    parameters: "u",
    body,
    control: `NUMBER(${symbol}(${cast}(0)))`,
    pools: [pool],
  };
}

/** A binary64 function of `parameters.length` Number operands. */
function scalar(
  unit: string,
  symbol: string,
  parameters: string,
  body: string,
  pools: readonly string[] = ["REAL"],
  casts: readonly string[] = [],
): ProbeBody {
  const operands = pools.map(
    (_, index) => `${casts[index] ?? "REAL"}(${index})`,
  );
  return {
    symbol,
    unit,
    parameters,
    body,
    control: `NUMBER(${symbol}(${operands.join(", ")}))`,
    pools,
  };
}

const dayBody =
  "let q = t / 86400000; if (q - q !== 0) return q; " +
  "const f = q % 1; if (f === 0) return q; " +
  "q = q - f; return f < 0 ? q - 1 : q;";
const moduloBody =
  "const m = v % d; return m !== 0 && (m < 0) !== (d < 0) ? m + d : m;";
const civilBody =
  "const s = m <= 2 ? y - 1 : y; let c = s % 400; if (c < 0) c = c + 400; " +
  "const e = (s - c) / 400; const q = 153 * (m > 2 ? m - 3 : m + 9) + 2; " +
  "const n = (q - q % 5) / 5 + d - 1; const a = c % 4; const b = c % 100; " +
  "return e * 146097 + (c * 365 + (c - a) / 4 - (c - b) / 100 + n) - 719468;";
const makeDayBody =
  "if (y - y !== 0 || m - m !== 0 || d - d !== 0) return 0 / 0; " +
  "y = y - y % 1; m = m - m % 1; d = d - d % 1; " +
  "let k = m % 12; if (k < 0) k = k + 12; y = y + (m - k) / 12; " +
  "if (y - y !== 0 || y > 1e9 || y < -1e9) return 0 / 0; " +
  "m = k + 1; const s = m <= 2 ? y - 1 : y; " +
  "let c = s % 400; if (c < 0) c = c + 400; const e = (s - c) / 400; " +
  "const q = 153 * (m > 2 ? m - 3 : m + 9) + 2; const n = (q - q % 5) / 5; " +
  "const a = c % 4; const b = c % 100; return e * 146097 + " +
  "(c * 365 + (c - a) / 4 - (c - b) / 100 + n) - 719468 + d - 1;";

/** Every Type 2 function except the Number predicates and native tags. */
export const bodies: readonly ProbeBody[] = [
  {
    symbol: "oseo_internal_same_value",
    unit: "same-value",
    parameters: "l, r",
    body:
      "if (l !== l && r !== r) return true; " +
      `if (l === 0 && r === 0) return 1 / l === 1 / r; ${sameValueRest}`,
    control: "BOOL(oseo_internal_same_value(a[0], a[1]))",
    pools: ["VALUE", "VALUE"],
  },
  {
    symbol: "oseo_internal_same_value_zero",
    unit: "same-value",
    parameters: "l, r",
    body: `if (l !== l && r !== r) return true; ${sameValueRest}`,
    control: "BOOL(oseo_internal_same_value_zero(a[0], a[1]))",
    pools: ["VALUE", "VALUE"],
  },
  {
    symbol: "object_is",
    unit: "same-value",
    parameters: "l, r",
    body:
      "if (l !== l && r !== r) return true; " +
      `if (l === 0 && r === 0) return 1 / l === 1 / r; ${sameValueRest}`,
    control: "object_is(2u, a)",
    pools: ["VALUE", "VALUE"],
  },
  {
    symbol: "map_normalize_key",
    unit: "collection-key",
    parameters: "k",
    body: "return k === 0 ? 0 : k;",
    control: "normal(map_normalize_key(a[0]))",
    pools: ["VALUE"],
  },
  {
    symbol: "normalize_set_value",
    unit: "collection-key",
    parameters: "k",
    body: "return k === 0 ? 0 : k;",
    control: "normal(normalize_set_value(a[0]))",
    pools: ["VALUE"],
  },
  scalar("date-arithmetic", "date_modulo", "v, d", moduloBody, [
    "REAL",
    "DIVISOR",
  ]),
  scalar("date-arithmetic", "date_day", "t", dayBody),
  scalar(
    "date-arithmetic",
    "date_time_within_day",
    "v",
    `const d = 86400000; ${moduloBody}`,
  ),
  scalar(
    "date-arithmetic",
    "date_days_from_civil",
    "y, m, d",
    civilBody,
    ["YEAR", "MONTH", "DAY"],
    ["(int64_t)REAL", "(int64_t)REAL", "(int64_t)REAL"],
  ),
  scalar("date-arithmetic", "date_to_integer", "n", integerOrInfinity),
  scalar(
    "date-arithmetic",
    "date_make_time",
    "h, m, s, i",
    "if (h - h !== 0 || m - m !== 0 || s - s !== 0 || i - i !== 0) " +
      "return 0 / 0; const t = (h - h % 1) * 3600000 + " +
      "(m - m % 1) * 60000 + (s - s % 1) * 1000 + (i - i % 1); " +
      "return t === 0 ? 0 : t;",
    ["FIELD", "FIELD", "FIELD", "FIELD"],
  ),
  scalar("date-arithmetic", "date_make_day", "y, m, d", makeDayBody, [
    "REAL",
    "REAL",
    "FIELD",
  ]),
  scalar(
    "date-arithmetic",
    "date_make_date",
    "d, t",
    "if (d - d !== 0 || t - t !== 0) return 0 / 0; " +
      "const v = d * 86400000 + t; return v - v !== 0 ? 0 / 0 : v;",
    ["REAL", "REAL"],
  ),
  scalar(
    "date-arithmetic",
    "date_time_clip",
    "t",
    "if (t - t !== 0 || t > 8.64e15 || t < -8.64e15) return 0 / 0; " +
      "t = t - t % 1; return t === 0 ? 0 : t;",
  ),
  scalar(
    "date-arithmetic",
    "date_make_full_year",
    "y",
    "if (y !== y) return y; if (y - y !== 0) return y; y = y - y % 1; " +
      "if (y >= 0 && y <= 99) return 1900 + y; return y;",
  ),
  {
    symbol: "array_integer_or_infinity",
    unit: "integer-or-infinity",
    parameters: "n",
    body: integerOrInfinity,
    control: "array_integer_or_infinity(context, a[0])",
    pools: ["REAL"],
  },
  {
    symbol: "typed_array_integer_or_infinity",
    unit: "integer-or-infinity",
    parameters: "n",
    body: integerOrInfinity,
    control: "typed_array_integer(context, a[0])",
    pools: ["REAL"],
  },
  scalar(
    "integer-or-infinity",
    "helper_integer_or_infinity",
    "n",
    "if (n === 0) return 0; if (n - n !== 0) return n; " +
      "const t = n - n % 1; return t === 0 && n < 0 ? -0 : t;",
  ),
  {
    symbol: "atomics_integer_or_infinity",
    unit: "integer-or-infinity",
    parameters: "n",
    body:
      "n = +n; if (n !== n || n === 0) return 0; if (n - n !== 0) return n; " +
      "const t = n - n % 1; return t === 0 && n < 0 ? -0 : t;",
    control: "atomics_integer(context, a[0])",
    pools: ["REAL"],
  },
  scalar("relative-index", "array_clamped_index", "v, l", clamp("v", "l"), [
    "INTEGER",
    "LENGTH",
  ]),
  scalar(
    "relative-index",
    "typed_array_clamped_index",
    "v, l",
    clamp("v", "l"),
    ["INTEGER", "LENGTH"],
  ),
  scalar(
    "relative-index",
    "string_clamped_position",
    "p, l",
    "if (!(p > 0)) return 0; if (!(p < l)) return l; return p - p % 1;",
    ["REAL", "LENGTH"],
    ["REAL", "(size_t)REAL"],
  ),
  scalar(
    "relative-index",
    "string_relative_position",
    "p, l",
    "if (p === -1e999) return 0; if (p < 0) { const s = l + p; " +
      "return s > 0 ? s - s % 1 : 0; } if (!(p > 0)) return 0; " +
      "if (!(p < l)) return l; return p - p % 1;",
    ["REAL", "LENGTH"],
    ["REAL", "(size_t)REAL"],
  ),
  scalar("modular-integer", "uint32_length", "n", "return n >>> 0;"),
  scalar("modular-integer", "string_to_uint16", "n", "return n & 65535;"),
  scalar("modular-integer", "string_to_uint32", "n", "return n >>> 0;"),
  scalar("modular-integer", "number_to_int32", "n", "return n | 0;"),
  scalar("modular-integer", "atomics_number_bits", "n", "return n >>> 0;", [
    "INTEGER",
  ]),
  scalar(
    "element-bytes",
    "number_to_wrapped",
    "n, b",
    modulo("n", "2 ** (b * 8)"),
    ["REAL", "BYTES"],
    ["REAL", "(size_t)REAL"],
  ),
  scalar(
    "element-bytes",
    "wrapped_to_signed",
    "n, b",
    "const m = 2 ** (b * 8); return n >= m / 2 ? n - m : n;",
    ["BITS", "BYTES"],
    ["(uint64_t)REAL", "(size_t)REAL"],
  ),
  scalar(
    "element-bytes",
    "integer_bits",
    "n, b",
    modulo("n", "2 ** b"),
    ["REAL", "WIDTH"],
    ["REAL", "(unsigned)REAL"],
  ),
  scalar(
    "element-bytes",
    "clamped_uint8",
    "n",
    "if (!(n > 0)) return 0; if (n >= 255) return 255; const f = n % 1; " +
      "const w = n - f; return f > 0.5 || (f === 0.5 && w % 2 !== 0) " +
      "? w + 1 : w;",
  ),
  {
    symbol: "array_buffer_size",
    unit: "length-range",
    parameters: "l",
    body: "return l >= 0 && l <= 8589934592 ? l - l % 1 : -1;",
    control: "buffer_size(a[0])",
    pools: ["REAL"],
  },
  {
    symbol: "typed_array_size",
    unit: "length-range",
    parameters: "l",
    body:
      "return l >= 0 && l <= 18446744073709551615 && l % 1 === 0 " +
      "? l + 0 : -1;",
    control: "view_size(a[0])",
    pools: ["REAL"],
  },
  {
    symbol: "array_index_key",
    unit: "index-key",
    parameters: "i",
    body: "return `${i}`;",
    control: "array_index_key(context, (uint32_t)REAL(0))",
    pools: ["INDEX"],
  },
  {
    symbol: "typed_array_index_string",
    unit: "index-key",
    parameters: "i",
    body: "return `${i}`;",
    control: "typed_array_index_string(context, (size_t)REAL(0))",
    pools: ["LENGTH"],
  },
  scalar(
    "math-scalar",
    "math_round",
    "v",
    "if (v - v !== 0 || v === 0) return v; " +
      "if (v > 0 && v < 0.5) return 0; if (v < 0 && v >= -0.5) return -0; " +
      "const f = v % 1; const w = f < 0 ? v - f - 1 : v - f; " +
      "return v - w < 0.5 ? w : w + 1;",
  ),
  scalar(
    "math-scalar",
    "math_sign",
    "v",
    "if (v !== v || v === 0) return v; return v < 0 ? -1 : 1;",
  ),
  scalar(
    "math-scalar",
    "math_clz32",
    "v",
    "let b = v >>> 0; if (b === 0) return 32; let c = 0; " +
      "while (b < 2147483648) { b = b * 2; c = c + 1; } return c;",
  ),
  scalar(
    "math-scalar",
    "math_imul",
    "l, r",
    "l = l >>> 0; r = r >>> 0; const h = ((l >>> 16) * r) % 65536; " +
      "return (l % 65536) * r + h * 65536 | 0;",
    ["REAL", "REAL"],
  ),
  unitValue("json-text", "json_hex_digit", hex(-1)),
  unitTest("json-text", "json_decimal_digit", decimal),
  unitTest(
    "json-text",
    "json_raw_edge",
    "u === 9 || u === 10 || u === 13 || u === 32",
  ),
  unitTest("numeric-text", "number_whitespace", space),
  unitTest("numeric-text", "bigint_whitespace", space),
  unitTest("numeric-text", "string_trim_code_unit", space),
  unitValue(
    "numeric-text",
    "number_digit",
    `if (${decimal}) return u - 48; if (${lower}) return u - 87; ` +
      `if (${upper}) return u - 55; return -1;`,
  ),
  unitTest("regexp-pattern", "regexp_ascii_alpha", `(${upper}) || (${lower})`),
  unitTest("regexp-pattern", "regexp_ascii_digit", decimal),
  unitTest(
    "regexp-pattern",
    "regexp_hex_digit",
    `(${decimal}) || (u >= 65 && u <= 70) || (u >= 97 && u <= 102)`,
  ),
  unitTest("regexp-pattern", "regexp_line_terminator", line),
  unitTest("regexp-pattern", "ascii_alpha", `(${upper}) || (${lower})`),
  unitTest("regexp-pattern", "ascii_digit", decimal),
  unitTest(
    "regexp-pattern",
    "is_line_terminator",
    line,
    "(int64_t)REAL",
    "POINT",
  ),
  unitTest(
    "regexp-escape",
    "escape_syntax_character",
    "u === 0x5e || u === 0x24 || u === 0x5c || u === 0x2e || " +
      "(u >= 0x28 && u <= 0x2b) || u === 0x3f || u === 0x5b || " +
      "u === 0x5d || (u >= 0x7b && u <= 0x7d) || u === 0x2f",
    "(uint32_t)REAL",
    "POINT",
  ),
  unitValue(
    "regexp-escape",
    "escape_control_letter",
    "if (u === 9) return 0x74; if (u === 10) return 0x6e; " +
      "if (u === 11) return 0x76; if (u === 12) return 0x66; " +
      "return u === 13 ? 0x72 : 0;",
    "(uint32_t)REAL",
    "POINT",
  ),
  unitValue(
    "regexp-escape",
    "escape_hex_digit",
    "return u < 10 ? 48 + u : 87 + u;",
    "(uint32_t)REAL",
    "NIBBLE",
  ),
  unitTest(
    "regexp-escape",
    "escape_hex_required",
    "u === 0x2c || u === 0x2d || (u >= 0x3a && u <= 0x3e) || " +
      "(u >= 0x21 && u <= 0x23) || (u >= 0x25 && u <= 0x27) || " +
      "u === 0x40 || u === 0x60 || u === 0x7e || " +
      `(u >= 0xd800 && u <= 0xdfff) || ${space}`,
    "(uint32_t)REAL",
    "POINT",
  ),
  unitTest(
    "surrogate",
    "string_is_leading_surrogate",
    "u >= 0xd800 && u <= 0xdbff",
  ),
  unitTest(
    "surrogate",
    "string_is_trailing_surrogate",
    "u >= 0xdc00 && u <= 0xdfff",
  ),
  unitValue(
    "replacement-digit",
    "substitution_digit",
    `return ${decimal} ? u - 48 : 65535;`,
  ),
  unitValue(
    "binary-text",
    "base64_digit",
    `if (${upper}) return u - 65; if (${lower}) return u - 71; ` +
      `if (${decimal}) return u + 4; if (u === 43) return 62; ` +
      "return u === 47 ? 63 : -1;",
  ),
  unitValue("binary-text", "base64_hex_digit", hex(-1)),
  unitValue("uri-escape", "uri_hex_digit", hex(16)),
  unitTest(
    "uri-escape",
    "escape_unescaped",
    `(${upper}) || (${lower}) || (${decimal}) || u === 95 || u === 64 || ` +
      "u === 42 || u === 43 || (u >= 45 && u <= 47)",
  ),
  unitTest(
    "uri-escape",
    "uri_reserved",
    "u === 0x3b || u === 0x2f || u === 0x3f || u === 0x3a || u === 0x40 || " +
      "u === 0x26 || u === 0x3d || u === 0x2b || u === 0x24 || " +
      "u === 0x2c || u === 0x23",
  ),
  {
    symbol: "timer_delay",
    unit: "timer-delay",
    parameters: "n",
    body:
      "if (!(n > 0) || n === 1e999) return 0; " +
      "return n >= 4294967295 ? 4294967295 : n - n % 1;",
    control: "NUMBER(timer_delay(a[0]))",
    pools: ["REAL"],
  },
];
