URI Encode C baseline and candidate assessment
==============================================

The initial Encode admission probe led to a decision to keep the C
implementation. The [shipped scan](./shipped-implementation.md) records
the successor's adoption, measurements, and bounded replay command.

On December 6, 2026, the probe compiled a TypeScript Encode body
through the private runtime entry.
That body reads code units through a method user code can replace, so it
breaks the public contract recorded in the [protocol](./PROTOCOL.md). No
review-branch candidate was built. The protocol, runner and inputs were
first committed at `2d7effac17106aad023614e52f6d431212a7b15f`, before any
protocol timing sample.

The coordinator suspended URI benchmarking after the ad hoc probe
described under [*String building*](#string-building) exhausted host
memory. At that point the protocol runner had recorded no timings,
dispersion figures, or executable sizes.


Behavior checks
---------------

All checks below ran on Linux x86-64 with Node.js `v24.22.3`, Deno `2.9.8`
and Zig `0.17.1`, and none of them were timed.

The [baseline test](../../../tests/uri-encode-baseline.test.ts) passed
under the Node.js compiler host in a checked build, under the Deno compiler
host in an optimized build, and in the host C sanitizer lane. Node.js and
Deno printed the same lines for its behavior fixture, and each native run
matched them with specialization enabled and disabled, with and without
collection at every safepoint. That fixture covers the string
hint, `null`, Booleans, `-0`, `1e21`, BigInt, a thrown conversion
value, Symbols, and boundary code points from U+0000 to U+10FFFF. It also
covers U+D7FF, U+E000, U+FFFE, U+FFFF, eight unpaired-surrogate layouts, a
3,584-unit string, reentry from the conversion and replaced public
methods.

The realm fixture confirmed that another realm's functions throw that
realm's `URIError` and `TypeError`. Both public encoders returned the same
primitive result at zero and 65,536 active slots. The resource driver
crosses depths 254 through 256 with 65,535 and 65,536 active slots.
It measures a compiled coercion hook's frame charge and then varies
the available depth and slots around reentry. The driver checks
diagnostics and caller-state restoration after each call.

The
[URI family fixture](../../../tests/native/fixtures/uri-handling-functions.ts)
matched Node.js in checked and optimized builds under both specialization
policies with forced collection. The family's
[property test](../../../tests/property/m5-uri-handling-functions.property.test.ts)
passed under Node.js. The reviewed test262 manifest records all 62 selected
`encodeURI` and `encodeURIComponent` tests as passing. This change touches no
runtime source, so they were not rerun. An optimized `linux-aarch64-musl` link
of the primitive input was a static AArch64 ELF with no interpreter segment and
a defined `oseo_internal_uri_builtin_dispatch`. Native execution on
`macos-aarch64` has not been checked.


Candidate assessment
--------------------

[*encode-entry.js*](../../../tests/fixtures/uri-encode-baseline/encode-entry.js)
is the probed Encode body. To replay the probe, run
[*admission.ts*](./admission.ts) after `mise run build`. It compiled that
body to 116,594 bytes of C and rejected variants that used
`throw new URIError(...)` or `String(input)` with “A private
runtime entry may use only its own parameters and locals.”

Operations 2 through 5 and 20 could move to generated code. The operand
parameter is `undefined` when omitted, the template literal compiles to one
`oseo_to_string()` call that propagates abrupt completions, and the
generated frame roots the values. Operations 9, 10, 12, 13, 15 and 16 are
comparisons and integer arithmetic that the profile expresses, but 9, 12,
13 and 15 need the numeric code unit that operation 8 supplies. Operations
1 and 6 stay in the C dispatcher that would call the entry.

### Code-unit reads

Operation 8 has no unobservable compiled form. The generated C reads
`charCodeAt` from the string's prototype chain and calls the result through
`oseo_call_function()`, once at each of the body's two call sites. A program
that replaces `String.prototype.charCodeAt` would change the candidate's
output, while the C implementation reads the String's units directly, as the
baseline test's replaced-method line shows. Indexing a string with
`string[index]` reads an own property and is safe, but it yields a one-unit
String. The profile has no unobservable way to get its numeric value. The FFI
pilot's descriptors cover `int`, `double`, `size_t` and `bytes[...]` over an
`ArrayBuffer`. None of them reads a String.

### Realm errors

The private entry rejects a reference to `URIError`. The global binding
would be wrong anyway, because the error must come from the called
function's realm even after the global is replaced. The sentinel in
*encode-entry.js* leaves the throw, operation 14, in C and adds a
dispatcher check.

### Frame budget

The generated wrapper charges `OSEO_CALLABLE_FRAME_COST(1268)` before it
converts the operand. The C functions charge no callable frame for a
primitive operand and succeed at the 65,536-slot ceiling, where the
wrapper's charge would raise `OSEO2001`. The
[`Math.atan2()` candidate](../atan2-ts-candidate/README.md) hit the same
limit with a smaller frame. Each call also allocates a fresh environment and a
private function object.

### String building

Operations 7, 11 and 17 through 19 have no compiled equivalent of the
host-memory builder. `oseo_add()` allocates a new flat String for each
concatenation and copies both operands, so the copying in the entry's output
loop grows with the square of the output length.

The following figures come from single, non-exclusive runs outside the
protocol. A probe compiled the same body as ordinary user code, without the
private entry, and ran it on CPU 4. Its
100,001 `encodeURIComponent()`-equivalent calls on the 17-unit primitive
string took 3.98 s, about 40 µs per call. An earlier optimized build of the
C primitive input took 0.82 s for 1,000,001 calls. On the 3,584-unit
string, 11 calls under a 16 GB address-space limit took 1.90 s with a
maximum resident set of 3,349,632 kB. The C long input took 0.63 s for
10,001 calls with 347,812 kB.

An earlier unbounded run of 1,001 long calls reached 104,757,004 kB of
anonymous memory, and the kernel killed it in a global out-of-memory event.
The runtime explains that growth. Ordinary runs never collect: collection
runs only when forced at every safepoint or when the context is destroyed,
as [*PLAN-GC.md*](../../../PLAN-GC.md) records. Every intermediate String
therefore stays allocated until the program exits. The model below predicts
151,527,936 allocated units, or 303,055,872 bytes, for one long call of the
flat body. The bounded run's maximum resident set averaged 311,820,288 bytes
per call over its 11 calls.

### Output construction

[*builder-model.ts*](./builder-model.ts) checks both entry bodies in the
host engine against `encodeURI()` and `encodeURIComponent()` and models each
construction's copying and allocation. It builds no native code. The model
follows the current C runtime: `oseo_add()` copies both operands into a
temporary buffer, and `oseo_internal_allocate_string()` copies that buffer
again into the new String. Every join, including those that build each
escape, counts as a new allocation. The runtime can reuse an interned
result of 32 units or fewer. The model skips that reuse, so both totals
for the concatenation strategies include work and storage that interning
can save, including short joins within a long call. The C builder model
appends one unescaped unit or one three-unit escape per step and charges
a copy of all populated units at each growth. The C copy count assumes
that every reallocation moves the buffer. Both bodies matched the host on
4,026 operand and flag pairs, including the boundary and unpaired-surrogate
cases above and a deterministic set of generated strings.

| Construction (3,584-unit input, 17,408-unit output) | Units copied | Units allocated |
| --------------------------------------------------- | -----------: | --------------: |
| C growing builder                                   |       67,557 |          17,408 |
| Flat, one join per character (*encode-entry.js*)    |  303,055,872 |     151,527,936 |
| Flat, one join per finished piece                   |   53,561,344 |      26,780,672 |
| 32-unit chunks joined onto a flat result            |    9,118,720 |       4,559,360 |
| 32-unit chunks in balanced levels                   |      536,576 |         268,288 |

On the 17-unit primitive string, the C builder allocates the 42 or 48
output units. The TypeScript constructions allocate at most 318 to 1,176
units, and each join of 32 units or fewer also hashes its result for the
runtime's string table.

The balanced form is
[*encode-entry-balanced.js*](../../../tests/fixtures/uri-encode-baseline/encode-entry-balanced.js).
Finished chunks enter a 32-slot array literal that works as a binary counter,
so each unit is copied once per level it climbs. Every slot is present, so
reads and writes find own data properties and never reach `Array.prototype`.
The private entry admitted it as 171,043 bytes of C with a 1,930-slot frame. A
user-code build of the same body matched the C functions on 422 operand and
flag pairs. It ran in checked and optimized builds, the latter with
specialization enabled and disabled, with collection at every safepoint, a 4 GB
address-space limit and a ten-minute deadline. In the same run a replaced
`String.prototype.charCodeAt` made the body return `é /` where
`encodeURIComponent()` returned `%C3%A9%20%2F`.

Balanced assembly adds no handwritten C and turns operations 7, 11 and 17
through 19 into generated concatenation. In the long-input model,
balanced assembly copies 7.9 times the C count when each reallocation
moves the C buffer. Its String allocation reaches at most 15.4 times
the C count. Over the protocol's 10,001 calls, these totals correspond
to up to 5.4 GB of String units before interning savings for the balanced
body and 348 MB of C result units. These figures omit headers and
temporary storage. Each balanced call also allocates the level array.
Bounded chunks without levels stay quadratic.

A two-pass construction could count the output length first and then fill
a String of exactly that size, matching the C allocation. The private entry
has no primitive that allocates a String of a given length or fills one,
and the FFI pilot has no output buffer or String result. It is not
expressible yet.

One resource difference remains in every TypeScript construction. The C
builder throws the `RangeError` for an output longer than 536,870,888 units
as soon as the builder would exceed it. A balanced body throws only when a
merge crosses the limit, so a later unpaired surrogate could raise
`URIError` first. This was found by inspection; testing it needs strings
past 1 GiB.


Prerequisites
-------------

Before another Encode attempt, provide all of the following.

 -  A private-entry call that preserves the public result at the full
    active frame budget for a primitive operand, from the frame accounting
    the `Math.atan2()` decision already requires.
 -  An unobservable read of a String's length and UTF-16 code units from
    compiled private code, either as a compiler intrinsic or as a reviewed
    read-only FFI descriptor (operation 8).
 -  A way for private code to throw an error from the called function's
    realm intrinsics without a global binding (operation 14).
 -  A trusted string-construction primitive for private code, such as a
    host-memory builder released on return or an exact-size String fill
    (operations 7, 11 and 17 through 19). It must keep allocation at the
    output length on the long workload and raise the length `RangeError` at
    the same point as the C builder. Balanced concatenation is correct but
    does not meet that bar, even after
    [automatic collection](../../../PLAN-GC.md) bounds its retention.
 -  Removal of the per-call environment and function allocation, or a
    measurement showing that the protocol's per-call limits still hold.

With those in place, rerun the C protocol in an exclusive window, build
the candidate on a review branch, and apply the protocol's compatibility,
operation-count and cost limits.
