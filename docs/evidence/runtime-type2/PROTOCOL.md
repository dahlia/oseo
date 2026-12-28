Type 2 migration stage protocol
===============================

This protocol governs the comparisons for the stage
[“Migrate Type 2 with the current interfaces”][stage]. It was committed before
any stage measurement was taken. The [unit record](./UNITS.md) lists the units
and numbers their handwritten operations, and the [results](./README.md)
record what each unit's triage decided.

Runtime sources and interfaces are those of
`f2e811ae8f2170604ee862032214421de6ac3895`, whose native assets are identical
to the inventory's source commit `1f12d88327de2f283cd6941de1266598a03b8baa`. A
worker that runs a separate candidate, such as the Number predicates or a
built-in with a generated FFI adapter, follows the limits here unless its own
record froze stricter ones before measuring.

[stage]: ../../../PLAN-RUNTIME-MIGRATION.md


Admission boundary
------------------

A candidate may use only what `main` provides at the base revision:

 -  a `private-entry`: one strict Script function that uses its own parameters
    and locals;
 -  a `private-ffi-entry`: one exported function that may also call registered
    generated adapters and the three private String intrinsics, `codeUnitAt()`,
    `appendUnit()`, and `finishString()`;
 -  an `ffi-adapter` whose descriptors are `int`, `double`, `size_t`,
    `bytes[...]`, and `void`. A system provider can supply only `memcmp()` from
    *string.h*. Any other symbol needs a header and a C provider registered as
    runtime assets, and those count as handwritten C.

The registered URI scan admits one source identity, one closed grammar, and one
inclusion site, `runtime_uri.c#uri_encode`. Using it for another function is a
new lowering feature. A unit that needs a new ABI, intrinsic, or lowering
feature is Type 3. Record the prerequisite and leave the feature unbuilt.


Criteria
--------

Every criterion applies independently. Do not relax one after seeing a result.

| ID               | Requirement                                                                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `behavior`       | Public results, exception identity and realm, coercion order, reentry, and forced collection match C in the unit's evidence families.                                             |
| `slot-ceiling`   | With 65,535 and 65,536 active frame slots, each public call that completes in C completes with the same value in the candidate.                                                   |
| `depth-ceiling`  | At call depths 254, 255, and 256, each public call gives the same value or diagnostic as C, alone and combined with the slot ceiling.                                             |
| `frame-account`  | The candidate charges every native frame and live root it adds. It restores the call depth, active slots, root chain, activation, and realm after every outcome.                  |
| `callback-stack` | At the first instruction of a compiled conversion callback, live native stack is at most the C control's, including callbacks reached through siblings that share the dispatcher. |
| `peak-stack`     | The largest stack-pointer movement from dispatch entry to return is at most the C control's for each paired dispatch, through allocator and provider calls.                       |
| `failure`        | An injected failure at each allocation attempt returns `OSEO2001`, leaves the context usable, and lets a repeated call succeed.                                                   |
| `memory`         | Each frozen workload completes in an 8 GiB cgroup without swap.                                                                                                                   |
| `half-moves`     | At least half of the unit's numbered baseline operations leave handwritten C. For an FFI candidate, the generator takes over at least one of them.                                |
| `total-falls`    | The handwritten operation count at the boundary, with every new helper, conversion, root, routing, and registration step included, is below the baseline.                         |
| `build`          | Archive identity, stale-preparation refusal, cold and warm reuse, reuse-disabled execution, and separate linking of `--emit-c` output all work with the candidate.                |
| `cost`           | Each ratio in the next table holds.                                                                                                                                               |

`frame-account` rules out two shortcuts. A dispatcher may not lower or
save-and-reset `active_frame_slots` around the candidate, because that hides
frames the budget exists to bound. A dispatcher may fall back to the C body
when few slots remain, but the retained body then stays in the handwritten
count and `half-moves` is judged with it.

Record allocation attempts and collections per public call next to these
criteria. No earlier protocol limits them, so a higher count is reported and
does not by itself reject a candidate.

Measure stack use in checked and optimized Zig builds and in the checked GCC
sanitizer build. A pass in one build does not stand for another.

### Cost limits

These are the [URI Encode limits](../uri-encode-c-baseline/PROTOCOL.md). Divide
each candidate median by the C median, and each executable's bytes by the C
executable's bytes for the same input.

| Metric                                | Maximum candidate/C ratio |
| ------------------------------------- | ------------------------: |
| Median primitive elapsed ns per call  |                      1.10 |
| Median coercion elapsed ns per call   |                      1.10 |
| Median long-input elapsed ns per call |                      1.10 |
| Median error elapsed ns per call      |                      1.10 |
| Median cold archive build wall time   |                      1.15 |
| Median warm archive build wall time   |                      1.10 |
| Executable bytes for each input       |                      1.01 |

The median absolute deviation of a series must be at most 5% of its median for
calls and 10% for builds. Repeat the full C and candidate runs when a series
exceeds that, and keep the noisy samples. A repeated noisy series leaves the
criterion unresolved.


Input shapes
------------

Each unit has up to four workloads. Primitive, coercion, and long inputs use
1,000,001, 1,000,001, and 10,001 iterations. Error inputs use 500,001 and catch
each exception. Where a cell has several expressions, alternate them. A long
input has 3,584 elements or code units. A dash means that the unit has no such
path. In the coercion column, `n` is one object allocated before the loop whose
`valueOf()` returns the primitive input's value, and `s` is one whose
`toString()` returns the primitive string.

| Unit                  | Primitive                                                                                                                | Coercion                                     | Long                                                              | Error                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| `same-value`          | `Object.is(0, -0)`, `Object.is(NaN, NaN)`                                                                                | `[1, 2].includes(2, n)`                      | `numbers.includes(-1)`, `map.has(-1)`                             | redefine a frozen property with a new value |
| `collection-key`      | `map.set(-0, 1)`, `set.add(-0)`                                                                                          | -                                            | `new Set(numbers)`                                                | `Map.prototype.set.call({}, 0, 0)`          |
| `date-arithmetic`     | `Date.UTC(2024, 1, 29, 12, 34, 56, 789)`, `date.setMonth(13)`                                                            | `Date.UTC(n, 1)`                             | -                                                                 | `Date.prototype.setTime.call({}, 0)`        |
| `integer-or-infinity` | `[1, 2, 3].at(1.5)`, `bytes.at(-1.5)`, `Atomics.store(ints, 0, 1.5)`                                                     | `[1, 2, 3].at(n)`                            | -                                                                 | `[1].at(1n)`                                |
| `relative-index`      | `"abcdef".slice(-3, -1)`, `[1, 2, 3].slice(-2)`, `bytes.subarray(-2)`                                                    | `"abcdef".slice(n)`                          | -                                                                 | `"abc".slice(1n)`                           |
| `modular-integer`     | `String.fromCharCode(65601)`, `"a,b".split(",", 4294967297)`, `parseInt("11", 4294967298)`, `Atomics.store(ints, 0, -1)` | `String.fromCharCode(n)`                     | `String.fromCharCode(...numbers)`                                 | `array.length = -1`                         |
| `element-bytes`       | `view.setInt8(0, 300)`, `view.getInt8(0)`, `clamped[0] = 1.5`                                                            | `view.setInt8(0, n)`                         | `bytes.set(numbers)`                                              | `view.setInt8(0, 1n)`                       |
| `length-range`        | `new ArrayBuffer(8)`, `new Uint8Array(8)`                                                                                | `new ArrayBuffer(n)`                         | -                                                                 | `new ArrayBuffer(2 ** 53 - 1)`              |
| `index-key`           | `Object.keys(bytes)`, `[...pair]`                                                                                        | -                                            | `[...numbers]`                                                    | -                                           |
| `math-scalar`         | `Math.round(2.5)`, `Math.sign(-3)`, `Math.clz32(1)`, `Math.imul(-1, 5)`                                                  | `Math.round(n)`                              | -                                                                 | `Math.round(1n)`                            |
| `native-tag`          | the `element-bytes` and `math-scalar` inputs                                                                             | the same                                     | the same                                                          | the same                                    |
| `json-text`           | `JSON.parse('"\\u00e9"')`, `JSON.parse("-12.5e3")`, `JSON.rawJSON("1")`                                                  | `JSON.parse(s)`                              | `JSON.parse()` of a string of `\u00e9` escapes and of a digit run | `JSON.parse('"\\u00g0"')`                   |
| `numeric-text`        | `parseInt("  2a", 16)`, `parseFloat("  4.25e1")`, `BigInt("  42 ")`, `"  x ".trim()`                                     | `parseInt(s)`                                | `parseInt(digits)`                                                | `BigInt("4x")`                              |
| `regexp-pattern`      | `new RegExp("\\x41[0-9]{2,3}")`, its `source`, `/^a$/m.test("b\na\nb")`                                                  | `new RegExp(s)`                              | `/^a$/m.test(lines)`                                              | `new RegExp("\\u{zz}", "u")`                |
| `regexp-escape`       | `RegExp.escape("a-b c\n")`                                                                                               | -                                            | `RegExp.escape(text)`                                             | `RegExp.escape(1)`                          |
| `surrogate`           | `"a😀".isWellFormed()`, `"a\ud83d".toWellFormed()`                                                                       | `isWellFormed.call(s)`                       | `text.toWellFormed()`                                             | `isWellFormed.call(null)`                   |
| `replacement-digit`   | `"abc".replace("b", "[$1$01$&]")`, `"abc".replace(/(b)/, "[$1$01]")`                                                     | `"abc".replace("b", s)`                      | a template of `$1` references                                     | -                                           |
| `binary-text`         | `Uint8Array.fromBase64("AQID")`, `Uint8Array.fromHex("01ff")`                                                            | -                                            | both decoders on long text                                        | `Uint8Array.fromHex("0g")`                  |
| `uri-escape`          | `escape("a é")`, `unescape("%u00e9%20")`, `decodeURIComponent("%C3%A9%20")`, `decodeURI("%2F")`                          | `escape(s)`                                  | `escape(text)`, `unescape(text)`                                  | `decodeURIComponent("%C3%")`                |
| `timer-delay`         | `setTimeout(callback, 1.5)` with an empty callback, 10,001 iterations                                                    | `setTimeout(callback, n)`, 10,001 iterations | -                                                                 | -                                           |

The `number-predicates` unit has its own candidate and record.


Counting operations
-------------------

Count as the URI Encode protocol does. The boundary starts where a public
function's body reads the first operand the unit consumes. It ends where the
body returns or stores the result. Realm registration, property installation,
code-ID routing, and constructor refusal stay outside. A step that several
public functions repeat counts once, even when the C repeats it.

A `private-entry` has a fixed native calling convention. It takes the context, a
receiver, an argument count, and an `OseoValue` vector, and it returns an
`OseoResult`. Count at least these handwritten steps against a candidate for
each entry:

1.  register and declare the entry;
2.  store the operands in an argument vector as `OseoValue` words, when the C
    site holds native scalars;
3.  call the entry;
4.  propagate its abrupt completion;
5.  convert the returned `OseoValue` to the native type the site needs, when
    the site needs one;
6.  root each operand that the site does not already keep live, because the
    wrapper allocates before the body copies its arguments.

Steps 1, 3, and 4 are always present, so three is the least any entry adds.
Report generated C bytes separately.


Structural probe and deferral
-----------------------------

Triage may defer a unit without a built candidate when a named criterion
demonstrably fails for every form the admission boundary allows. There are two
forms. One moves the unit's body into a private entry. The other keeps the
body in C as a registered provider and calls it through a generated adapter.

For the private entry, use a structural probe that does all of the following:

 -  run the unit's public primitive inputs on the C runtime at the limit in
    question, to show that C completes there;
 -  compile the unit's TypeScript bodies with the private compiler on `main` and
    link them into the runtime archive;
 -  check that each body returns the value of the C function it would replace,
    so that the failure is not the result of an incorrect body;
 -  run each body at the same limit and record its completion.

For the adapter, count the numbered operations. An adapter unboxes its Number
arguments, calls the provider, and boxes a Number result. It performs no
conversion, so `ToNumber`, its abrupt completion, and the body stay in
handwritten C.

Read counts of slots, allocation attempts, collections, and allocated bytes
from the runtime. Take no timings. A deferral names the failed criterion, the
measured figure, the replay command, and the condition for reopening. A
judgment that a unit is probably slow does not support a deferral, and neither
does a criterion that was left unmeasured.

A C function moves to Type 3 when no caller can host an entry. A caller hosts
one when it has an `OseoContext`, can return a throw completion, holds the
function's inputs, and can use its result without a change to the contract of a
function in between. A documented contract that nothing allocates at the site
also rules hosting out. A function moves as well when its body tests C
enumerators, because the private compiler can neither import their names nor
check their values.


Measurement procedure
---------------------

Use the
[URI Encode procedure](../uri-encode-c-baseline/PROTOCOL.md#measurement-procedure)
and runner for a built candidate. Change only the input files, their call
counts, the expected checksums, and the CPU variable name. Run C and the
candidate on one Linux x86-64 host in one exclusive slot with Node.js 24.22.3
and Zig 0.17.1. Timings from a shared workstation are not decision evidence;
label them where they are recorded.

Native execution on `macos-aarch64`, cross-link inspection on
`linux-aarch64-musl`, and an exclusive-host cost comparison are required for
adoption. Report whatever is missing as open.
