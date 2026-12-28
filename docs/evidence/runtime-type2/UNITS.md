Type 2 semantic units
=====================

This record groups the 73 functions of the
[refreshed inventory](./inventory.json) into 21 units and numbers the
handwritten operations each unit performs. The JSON lists every direct caller
with its line numbers and says whether it has a context and returns a
completion. The [protocol](./PROTOCOL.md) fixes the counting rules and the
criteria named below.

Each unit's public functions complete in C with 65,536 frame slots active.
The [probe](./README.md#replay) checks this for every unit but
`number-predicates`, whose own record checks it, and `native-tag`, which moved
to Type 3. In the source, a public call runs
its built-in at call depths up to 255, and the call itself is refused at depth
256. Property reads and writes, spread, and tagged templates are not calls. A
private entry charges frame slots and no call depth, so the slot ceiling is
where it differs. The probe did not vary the depth.

In the numbered lists, “moves” means that a private entry takes the operation
out of handwritten C, and “stays” means that C still performs it. The count
after each list is what remains handwritten in the best case, one entry for the
whole unit. “Adapter” counts the operations a generated FFI adapter could take
if the C body stayed as its provider.

### `number-predicates`

Functions: `number_is_finite()`, `number_is_integer()`, `number_is_nan()`.

Public entry points: `Number.isFinite()`; `Number.isInteger()`;
`Number.isSafeInteger()`; `Number.isNaN()`.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Read the operand, or treat it as absent (moves).
2.  Return false for a non-Number (moves).
3.  Unbox the Number (moves).
4.  Test finiteness (moves).
5.  Test for NaN (moves).
6.  Test integrality (moves).
7.  Test the safe range (moves).
8.  Box the Boolean (moves).

The trial built the private entry and stopped at `slot-ceiling`, before it
counted operations. Adapter: 1 of 8. An adapter throws a `TypeError` for a
non-Number operand, where the predicates return `false`, and it has no Boolean
result.

Decision: deferred. Failed: `slot-ceiling`. The decision record is
*docs/evidence/number-predicates/DECISION.md* at commit `c29d28fa`.

Evidence:
[number-intrinsic](../../../docs/language-profile-m5/families/number-intrinsic.yaml).

### `same-value`

Functions: `oseo_internal_same_value()`, `oseo_internal_same_value_zero()`,
`object_is()`.

Public entry points: `Object.is()`; `Object.defineProperty()`;
`Object.setPrototypeOf()`; `Reflect.set()` on a Proxy;
`Array.prototype.includes()`; `%TypedArray%.prototype.includes()`; Map and Set
lookups; `RegExp.prototype[Symbol.search]()`; `JSON.parse()` with a reviver.

`array_index_search()` and `typed_array_index_search()` call `SameValueZero`
once per element. `map_entry_find()` and `set_find()` call it once per record
they scan.

1.  Read both operands of `Object.is()`, with undefined for a missing one
    (moves).
2.  Test that both are Numbers and unbox them (stays).
3.  Treat two NaNs as equal (stays).
4.  Tell the signs of two zeros apart (stays).
5.  Compare two Numbers (stays).
6.  Compare two Strings by content (stays).
7.  Compare two BigInts by value (stays).
8.  Compare identity (stays).
9.  Compare registered Symbols (stays).
10. Box the Boolean result of `Object.is()` (moves).

A private entry moves 2 of 10 operations and adds 3: register and declare the
entry, call the entry, propagate its completion. That leaves 11. An adapter
accepts only Numbers, and these operands can be any value.

`map_entry_find()`, `set_find()`, and `compatible_descriptor()` have no
context, so the two C comparisons stay. Only the operand selection and boxing
of `Object.is()` could leave C.

Decision: deferred. Failed: `slot-ceiling`, `half-moves`, `total-falls`. The
entries need 46 to 93 free slots.

Evidence:
[object-constructor](../../../docs/language-profile-m5/families/object-constructor.yaml),
[object-define-property](../../../docs/language-profile-m5/families/object-define-property.yaml),
[array-prototype-index-search](../../../docs/language-profile-m5/families/array-prototype-index-search.yaml),
[typed-array-search-and-join](../../../docs/language-profile-m5/families/typed-array-search-and-join.yaml),
[map-intrinsic](../../../docs/language-profile-m5/families/map-intrinsic.yaml),
[set-intrinsic](../../../docs/language-profile-m5/families/set-intrinsic.yaml),
[proxy-exotic-object](../../../docs/language-profile-m5/families/proxy-exotic-object.yaml),
[regexp-symbol-methods](../../../docs/language-profile-m5/families/regexp-symbol-methods.yaml).

### `collection-key`

Functions: `map_normalize_key()`, `normalize_set_value()`.

Public entry points: `Map.prototype.set()`; `Map.prototype.getOrInsert()`;
`Map.prototype.getOrInsertComputed()`; `Map.groupBy()`; `Set.prototype.add()`;
`Set.prototype.union()`; `Set.prototype.intersection()`;
`Set.prototype.symmetricDifference()`.

`Map.groupBy()` normalizes each group key, and the three Set methods normalize
each element.

1.  Test for a Number and unbox it (moves).
2.  Test for zero (moves).
3.  Substitute +0 (moves).

A private entry moves 3 of 3 operations and adds 3: register and declare the
entry, call the entry, propagate its completion. That leaves 3. An adapter
accepts only Numbers, and a key can be any value.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 34
free slots.

Evidence:
[map-intrinsic](../../../docs/language-profile-m5/families/map-intrinsic.yaml),
[set-intrinsic](../../../docs/language-profile-m5/families/set-intrinsic.yaml),
[set-composition-methods](../../../docs/language-profile-m5/families/set-composition-methods.yaml),
[upsert](../../../docs/language-profile-es2026/families/upsert.yaml).

### `date-arithmetic`

Functions: `date_modulo()`, `date_day()`, `date_time_within_day()`,
`date_days_from_civil()`, `date_to_integer()`, `date_make_time()`,
`date_make_day()`, `date_make_date()`, `date_time_clip()`,
`date_make_full_year()`.

Public entry points: new Date; `Date.UTC()`; `Date.parse()`; `Date.now()`; the
`Date.prototype` getters and setters.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Reject a non-finite hour, minute, second, or millisecond (stays).
2.  Apply `ToIntegerOrInfinity` to each field (stays).
3.  Compose `MakeTime` (stays).
4.  Reject a non-finite year, month, or day (stays).
5.  Carry months into the year (stays).
6.  Bound the resolved year (stays).
7.  Reduce the month modulo twelve (stays).
8.  Shift to a March-based year (stays).
9.  Divide by the 400-year era (stays).
10. Compute the day of the year (stays).
11. Compute the day of the era (stays).
12. Rebase to the 1970 epoch (stays).
13. Add the day offset (stays).
14. Compose `MakeDate` and reject overflow (stays).
15. Reject a time value outside the `TimeClip` range (stays).
16. Truncate the clipped time value (stays).
17. Map a year from 0 to 99 into the twentieth century (moves).
18. Compute the day of a time value (stays).
19. Compute the time within the day (stays).

A private entry moves 1 of 19 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 23. Adapter: 0
of 19.

`date_parse_iso()`, `date_parse_own_format()`, and `date_fields()` have no
context and call these helpers, so all but `MakeFullYear` stay in C.

Decision: deferred. Failed: `slot-ceiling`, `half-moves`, `total-falls`. The
entries need 75 to 564 free slots.

Evidence:
[date-family](../../../docs/language-profile-m5/families/date-family.yaml),
[annexb-date-methods](../../../docs/language-profile-es2026/families/annexb-date-methods.yaml).

### `integer-or-infinity`

Functions: `array_integer_or_infinity()`, `typed_array_integer_or_infinity()`,
`helper_integer_or_infinity()`, `atomics_integer_or_infinity()`.

Public entry points: `Array.prototype.at()`, copyWithin, fill, flat, includes,
indexOf, lastIndexOf, slice, splice, toSpliced, and with;
`%TypedArray%.prototype.at()`, copyWithin, fill, includes, indexOf,
lastIndexOf, set, slice, subarray, and with; `Iterator.prototype.take()` and
drop; Atomics operations and `Atomics.notify()`.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Convert the operand with `ToNumber` (moves).
2.  Propagate an abrupt conversion (stays).
3.  Unbox the Number (moves).
4.  Map NaN and both zeros to +0 (moves).
5.  Keep the infinities (moves).
6.  Truncate (moves).
7.  Box or store the result (stays).

A private entry moves 5 of 7 operations and adds 2: register and declare the
entry, call the entry. That leaves 4. Adapter: 2 of 7.

The entry returns an `OseoValue` completion, as `array_integer_or_infinity()`
does, so it reuses operations 2 and 7.

Decision: deferred. Failed: `slot-ceiling`. The entries need 95 to 124 free
slots.

Evidence:
[array-prototype-index-search](../../../docs/language-profile-m5/families/array-prototype-index-search.yaml),
[array-prototype-copying](../../../docs/language-profile-m5/families/array-prototype-copying.yaml),
[typed-array-core](../../../docs/language-profile-m5/families/typed-array-core.yaml),
[typed-array-mutation](../../../docs/language-profile-m5/families/typed-array-mutation.yaml),
[iterator-helpers-lazy](../../../docs/language-profile-m5/families/iterator-helpers-lazy.yaml),
[atomics-single-agent](../../../docs/language-profile-m5/families/atomics-single-agent.yaml).

### `relative-index`

Functions: `array_clamped_index()`, `typed_array_clamped_index()`,
`string_clamped_position()`, `string_relative_position()`.

Public entry points: `Array.prototype.copyWithin()`, fill, slice, splice, and
toSpliced; `%TypedArray%.prototype.copyWithin()`, fill, slice, and subarray;
`String.prototype.endsWith()`, includes, indexOf, lastIndexOf, slice,
startsWith, substr, and substring.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Map negative infinity to zero (moves).
2.  Add the length to a negative offset (moves).
3.  Clamp at zero (moves).
4.  Clamp at the length (moves).
5.  Convert to the native index type (stays).

A private entry moves 4 of 5 operations and adds 4: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion. That leaves 5. Adapter: 0 of 5.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 59
to 140 free slots.

Evidence:
[array-prototype-copying](../../../docs/language-profile-m5/families/array-prototype-copying.yaml),
[array-prototype-mutation](../../../docs/language-profile-m5/families/array-prototype-mutation.yaml),
[typed-array-mutation](../../../docs/language-profile-m5/families/typed-array-mutation.yaml),
[typed-array-core](../../../docs/language-profile-m5/families/typed-array-core.yaml),
[string-prototype-search-and-slice](../../../docs/language-profile-m5/families/string-prototype-search-and-slice.yaml),
[annexb-string-methods](../../../docs/language-profile-es2026/families/annexb-string-methods.yaml).

### `modular-integer`

Functions: `uint32_length()`, `string_to_uint16()`, `string_to_uint32()`,
`number_to_int32()`, `atomics_number_bits()`.

Public entry points: the length property of an Array; `String.fromCharCode()`;
`String.prototype.split()`; `parseInt()`; Atomics read-modify-write operations.

`string_from_char_code()` calls `string_to_uint16()` once per argument.

1.  Return zero for a non-finite or zero Number (moves).
2.  Truncate (moves).
3.  Reduce modulo a power of two (moves).
4.  Correct a negative remainder (moves).
5.  Convert to the native integer type (stays).
6.  Reinterpret 32 bits as signed (moves).

A private entry moves 5 of 6 operations and adds 4: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion. That leaves 5. Adapter: 0 of 6.

Decision: deferred. Failed: `slot-ceiling`. The entries need 34 free slots.

Evidence:
[array-constructor](../../../docs/language-profile-m5/families/array-constructor.yaml),
[string-intrinsic](../../../docs/language-profile-m5/families/string-intrinsic.yaml),
[string-prototype-match-and-split](../../../docs/language-profile-m5/families/string-prototype-match-and-split.yaml),
[global-numeric-functions](../../../docs/language-profile-m5/families/global-numeric-functions.yaml),
[atomics-single-agent](../../../docs/language-profile-m5/families/atomics-single-agent.yaml).

### `element-bytes`

Functions: `number_to_wrapped()`, `wrapped_to_signed()`, `integer_bits()`,
`clamped_uint8()`.

Public entry points: `DataView.prototype` getters and setters; every TypedArray
element write.

`typed_array_write_raw()` runs once per element in fill, set, copies, and
construction.

1.  Return zero for a non-finite Number (stays).
2.  Compute the modulus from the width (stays).
3.  Truncate and reduce (stays).
4.  Correct a negative remainder (stays).
5.  Convert to raw bits (stays).
6.  Reinterpret the raw bits as signed (moves).
7.  Clamp to 0 through 255 (stays).
8.  Round half to even (stays).

A private entry moves 1 of 8 operations and adds 4: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion. That leaves 11. Adapter: 0 of 8.

`integer_bits()` and `clamped_uint8()` are Type 3 because
`typed_array_write_raw()` promises that nothing allocates while a caller holds
a Data Block pointer. Their C repeats operations 1 through 5, so those stay.

Decision: deferred. Failed: `slot-ceiling`, `half-moves`, `total-falls`. The
entries need 61 to 125 free slots.

Evidence:
[data-view](../../../docs/language-profile-m5/families/data-view.yaml),
[typed-array-core](../../../docs/language-profile-m5/families/typed-array-core.yaml),
[typed-array-mutation](../../../docs/language-profile-m5/families/typed-array-mutation.yaml),
[typed-array-constructors](../../../docs/language-profile-m5/families/typed-array-constructors.yaml).

### `length-range`

Functions: `array_buffer_size()`, `typed_array_size()`.

Public entry points: new ArrayBuffer; `ArrayBuffer.prototype.resize()`;
`SharedArrayBuffer.prototype.grow()`; the TypedArray constructors.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Reject a negative or NaN length (moves).
2.  Reject a length above the limit (moves).
3.  Reject a length above `SIZE_MAX` (stays).
4.  Reject a fraction (moves).
5.  Store the native size and report success (stays).

A private entry moves 3 of 5 operations and adds 4: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion. That leaves 6. Adapter: 0 of 5.

`SIZE_MAX` depends on the target, and a private entry has no target constant.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 56
to 67 free slots.

Evidence:
[array-buffer](../../../docs/language-profile-m5/families/array-buffer.yaml),
[typed-array-constructors](../../../docs/language-profile-m5/families/typed-array-constructors.yaml).

### `index-key`

Functions: `array_index_key()`, `typed_array_index_string()`.

Public entry points: array literals and spread; tagged templates;
`Object.keys()` and `Reflect.ownKeys()` on a TypedArray; the TypedArray
constructors and set with an array-like source.

`oseo_array_append()` makes one key per appended element.
`typed_array_copy_values()` and the TypedArray key enumeration make one per
element.

1.  Produce the decimal digits (moves).
2.  Bound the text buffer (moves).
3.  Create the String (moves).
4.  Propagate a String failure (stays).

A private entry moves 3 of 4 operations and adds 3: register and declare the
entry, store the index as an `OseoValue` word, call the entry. That leaves 4.
An adapter has no String result.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 34
free slots.

Evidence:
[array-spread](../../../docs/language-profile-m5/families/array-spread.yaml),
[tagged-templates](../../../docs/language-profile-m5/families/tagged-templates.yaml),
[object-own-keys](../../../docs/language-profile-m5/families/object-own-keys.yaml),
[typed-array-constructors](../../../docs/language-profile-m5/families/typed-array-constructors.yaml),
[typed-array-mutation](../../../docs/language-profile-m5/families/typed-array-mutation.yaml).

### `math-scalar`

Functions: `math_round()`, `math_sign()`, `math_clz32()`, `math_imul()`.

Public entry points: `Math.round()`; `Math.sign()`; `Math.clz32()`;
`Math.imul()`.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Read each operand, with undefined for a missing one (stays).
2.  Convert it with `ToNumber` (stays).
3.  Propagate an abrupt conversion (stays).
4.  Unbox each Number (moves).
5.  Return NaN, infinities, and zeros unchanged (moves).
6.  Handle the half-way cases of round (moves).
7.  Take the floor and pick the nearer integer (moves).
8.  Select the sign (moves).
9.  Convert to 32 bits (moves).
10. Count leading zeros (moves).
11. Multiply modulo `2 ** 32` (moves).
12. Reinterpret the product as signed (moves).
13. Box the result (moves).

A private entry moves 10 of 13 operations and adds 4: register and declare the
entry, call the entry, propagate its completion, route the four operations to
the entry. That leaves 7. Adapter: 2 of 13.

A single entry that takes the operation as a Number covers the four functions.

Decision: deferred. Failed: `slot-ceiling`. The entries need 56 to 198 free
slots.

Evidence:
[math-namespace](../../../docs/language-profile-m5/families/math-namespace.yaml).

### `native-tag`

Functions: `data_view_element_is_bigint()`, `typed_array_bigint_kind()`,
`math_is_unary()`.

Public entry points: `DataView.prototype` setters; TypedArray element reads and
writes; the Math functions.

`typed_array_load()` and `typed_array_store()` test the kind once per element.

1.  Test for a BigInt element kind (stays).
2.  Test for a two-operand or special Math operation (stays).

Decision: Type 3. The body tests private C enumerators, which a private entry
can neither import nor check.

Evidence:
[data-view](../../../docs/language-profile-m5/families/data-view.yaml),
[typed-array-core](../../../docs/language-profile-m5/families/typed-array-core.yaml),
[math-namespace](../../../docs/language-profile-m5/families/math-namespace.yaml).

### `json-text`

Functions: `json_hex_digit()`, `json_decimal_digit()`, `json_raw_edge()`.

Public entry points: `JSON.parse()`; `JSON.rawJSON()`.

`json_parse_string()` classifies each digit of a `\u` escape, and
`json_parse_number()` classifies each digit of a number.

1.  Classify a decimal digit (moves).
2.  Classify a lowercase hexadecimal digit (moves).
3.  Classify an uppercase hexadecimal digit (moves).
4.  Report a miss (moves).
5.  Classify raw JSON edge whitespace (moves).

A private entry moves 5 of 5 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 5. Adapter: 0 of
5.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 34
to 118 free slots.

Evidence:
[json-parse](../../../docs/language-profile-m5/families/json-parse.yaml),
[json-parse-source](../../../docs/language-profile-es2026/families/json-parse-source.yaml).

### `numeric-text`

Functions: `number_whitespace()`, `number_digit()`, `bigint_whitespace()`,
`string_trim_code_unit()`.

Public entry points: `parseInt()`; `parseFloat()`; BigInt;
`String.prototype.trim()`, trimStart, and trimEnd.

Each function runs once per code unit it scans.

1.  Classify WhiteSpace and LineTerminator units (moves).
2.  Classify a decimal digit (moves).
3.  Classify a lowercase letter digit (moves).
4.  Classify an uppercase letter digit (moves).
5.  Report a miss (moves).

A private entry moves 5 of 5 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 5. Adapter: 0 of
5.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 118
to 173 free slots.

Evidence:
[global-numeric-functions](../../../docs/language-profile-m5/families/global-numeric-functions.yaml),
[bigint-intrinsic](../../../docs/language-profile-m5/families/bigint-intrinsic.yaml),
[string-prototype-case](../../../docs/language-profile-m5/families/string-prototype-case.yaml).

### `regexp-pattern`

Functions: `regexp_ascii_alpha()`, `regexp_ascii_digit()`,
`regexp_hex_digit()`, `regexp_line_terminator()`, `ascii_alpha()`,
`ascii_digit()`, `is_line_terminator()`.

Public entry points: the RegExp constructor; `RegExp.prototype.source`;
`RegExp.prototype.exec()` with the m flag.

The validator and matcher compiler run once per pattern unit. `matches_edge()`
runs once per tried position of a multiline anchor.

1.  Classify an ASCII letter (stays).
2.  Classify a decimal digit (stays).
3.  Classify a hexadecimal digit (stays).
4.  Classify a line terminator in the source text (moves).
5.  Classify a line terminator in the subject (stays).

A private entry moves 1 of 5 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 9. Adapter: 0 of
5.

Six functions are Type 3 because the validator, the matcher compiler, and the
matcher return plain C values. Only `regexp_line_terminator()` has a caller
with a context.

Decision: deferred. Failed: `slot-ceiling`, `half-moves`, `total-falls`. The
entries need 34 to 84 free slots.

Evidence:
[regexp-intrinsic](../../../docs/language-profile-m5/families/regexp-intrinsic.yaml),
[regexp-pattern-extensions](../../../docs/language-profile-m5/families/regexp-pattern-extensions.yaml),
[regexp-prototype-and-exec](../../../docs/language-profile-m5/families/regexp-prototype-and-exec.yaml).

### `regexp-escape`

Functions: `escape_syntax_character()`, `escape_control_letter()`,
`escape_hex_digit()`, `escape_hex_required()`.

Public entry points: `RegExp.escape()`.

`regexp_escape()` classifies each code point of its operand.

1.  Classify a syntax character (moves).
2.  Map a control character to its letter (moves).
3.  Classify a code point that needs a hexadecimal escape (moves).
4.  Convert a value to a hexadecimal digit (moves).

A private entry moves 4 of 4 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 5. Adapter: 0 of
4.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 38
to 350 free slots.

Evidence:
[regexp-symbol-methods](../../../docs/language-profile-m5/families/regexp-symbol-methods.yaml).

### `surrogate`

Functions: `string_is_leading_surrogate()`, `string_is_trailing_surrogate()`.

Public entry points: `String.prototype.isWellFormed()`;
`String.prototype.toWellFormed()`.

The checking and repairing loops call them for each code unit.

1.  Classify a leading surrogate (stays).
2.  Classify a trailing surrogate (stays).

A private entry moves 0 of 2 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 7. Adapter: 0 of
2.

`string_is_well_formed_value()` has no context and uses both functions, so both
stay in C.

Decision: deferred. Failed: `slot-ceiling`, `half-moves`, `total-falls`. The
entries need 34 free slots.

Evidence:
[string-prototype-pad](../../../docs/language-profile-m5/families/string-prototype-pad.yaml).

### `replacement-digit`

Functions: `substitution_digit()`.

Public entry points: `String.prototype.replace()`;
`String.prototype.replaceAll()`; `RegExp.prototype[Symbol.replace]()`.

It runs at most twice per $ reference in a replacement template.

1.  Classify a decimal digit and subtract its base (moves).
2.  Report a miss (moves).

A private entry moves 2 of 2 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 5. Adapter: 0 of
2.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 44
free slots.

Evidence:
[string-prototype-replace](../../../docs/language-profile-m5/families/string-prototype-replace.yaml),
[regexp-symbol-methods](../../../docs/language-profile-m5/families/regexp-symbol-methods.yaml).

### `binary-text`

Functions: `base64_digit()`, `base64_hex_digit()`.

Public entry points: `Uint8Array.fromBase64()`; `Uint8Array.fromHex()`;
`Uint8Array.prototype.setFromBase64()`; `Uint8Array.prototype.setFromHex()`.

Each function runs once per input code unit.

1.  Map a code unit to its base64 value (stays).
2.  Map a code unit to its hexadecimal value (stays).

Decision: Type 3. No caller can host an entry: the decoder takes no context and
returns void.

Evidence:
[uint8array-base64](../../../docs/language-profile-es2026/families/uint8array-base64.yaml).

### `uri-escape`

Functions: `uri_hex_digit()`, `escape_unescaped()`, `uri_reserved()`.

Public entry points: `decodeURI()`; `decodeURIComponent()`; `escape()`;
`unescape()`.

Each function runs once per scanned or decoded code unit.

1.  Map a code unit to its hexadecimal value (stays).
2.  Classify a unit that `escape()` leaves alone (moves).
3.  Classify a reserved unit that `decodeURI()` keeps (moves).

A private entry moves 2 of 3 operations and adds 5: register and declare the
entry, store the operands as `OseoValue` words, call the entry, propagate its
completion, convert the result to the native type. That leaves 6. Adapter: 0 of
3.

`uri_hex_digit()` is Type 3 because `uri_hex_octet()` and
`unescape_hex_value()` return plain C values.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 114
to 164 free slots.

Evidence:
[uri-handling-functions](../../../docs/language-profile-m5/families/uri-handling-functions.yaml),
[annexb-escape](../../../docs/language-profile-es2026/families/annexb-escape.yaml).

### `timer-delay`

Functions: `timer_delay()`.

Public entry points: `setTimeout()`.

No runtime loop calls these functions; a user loop over the public functions
does.

1.  Unbox the delay (moves).
2.  Return zero for a non-finite or non-positive delay (moves).
3.  Cap the delay at `2 ** 32 - 1` (moves).
4.  Truncate to a native integer (stays).

A private entry moves 3 of 4 operations and adds 3: register and declare the
entry, call the entry, propagate its completion. That leaves 4. Adapter: 1 of 4.

Decision: deferred. Failed: `slot-ceiling`, `total-falls`. The entries need 67
free slots.

Evidence: no family record covers the delay clamp;
*tests/native/fixtures/process.ts*,
*tests/native/fixtures/promise-intrinsic.ts*,
*tests/property/m4-async.property.test.ts* run it.
