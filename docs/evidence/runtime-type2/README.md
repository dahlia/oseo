Type 2 migration triage
=======================

No Type 2 unit qualifies for a built candidate with the interfaces on `main`.
Every private entry charges frame slots before its body runs, and every unit's
C path completes when none are left. All 19 units that remain in Type 2 are
therefore deferred on `slot-ceiling`. Two units moved to Type 3. The C
implementations stay, and this change touches no runtime source.

The [protocol](./PROTOCOL.md) was first committed at `ee14fab1`. `8ef62c7f`
defined the two forms a deferral must cover, and `958d27e5` added input shapes
for six missed functions. All three commits precede the first probe run.
The [unit record](./UNITS.md) numbers each unit's operations, and
[*inventory.json*](./inventory.json) holds the refreshed classification,
callers, and probe figures.


Refreshed inventory
-------------------

The source inventory lists 67 Type 2 definitions in 534 lines. Every symbol,
line range, and blob still matches the sources at
`f2e811ae8f2170604ee862032214421de6ac3895`. The refresh covers 73 definitions:
59 in Type 2 with 515 lines, and 14 in Type 3 with 87 lines.

Fourteen definitions move to Type 3:

 -  `data_view_element_is_bigint()`, `typed_array_bigint_kind()`, and
    `math_is_unary()` test private C enumerators. A private entry can neither
    import nor check those, so a TypeScript body would repeat ordinals by hand.
 -  `integer_bits()` and `clamped_uint8()` serve `typed_array_write_raw()`,
    which promises that nothing allocates while its caller holds a Data Block
    pointer. An entry allocates.
 -  Six RegExp classifiers, `base64_digit()`, `base64_hex_digit()`, and
    `uri_hex_digit()` are called only by functions that return plain C values,
    so nothing there can report a throw completion.

Six definitions move from Type 3 to Type 2 because they have the shape of a
listed function: `uri_reserved()`, `escape_hex_required()`,
`string_trim_code_unit()`, `atomics_number_bits()`,
`atomics_integer_or_infinity()`, and `timer_delay()`. The search covered 179
Type 3 and Type 4 functions whose signatures contain only scalars.
The `reviewedOutside` list in the JSON explains the closest ones that stay.

The new prerequisite `vm-scalar-entry` names what the reclassified functions
lack: a lowering of a checked pure function to a C function over native
scalars, with no context, completion, root frame, frame charge, allocation, or
safepoint. `vm-native-constants` names checked access to C enumerators and
target constants. Neither exists in the source inventory's feature legend.


What the probe measured
-----------------------

The probe ran on `linux-x86_64-gnu` with Node.js 24.22.3 and Zig 0.17.1 in
checked and optimized builds. Every count was the same in both. It takes no
timings.

A program of public calls covers the 19 units other than `number-predicates`
and `native-tag`. With 65,536 frame slots active for the whole program, its
output matched both the ordinary run and Deno 2.9.8, with and without forced
collection. A compiled call made at the end of the same program failed with
`OSEO2001`, so the ceiling was in force.

The probe then compiled a TypeScript body for each of the 67 functions outside
those two units and compared it with the C function cut from the current
source. The bodies agreed with C on all 1,725,797 operand combinations in
ordinary runs, and on a sample of 19,778 under forced collection.

| Per call                                  | C function | Private entry with a body | Empty private entry |
| ----------------------------------------- | ---------: | ------------------------: | ------------------: |
| Completion at 65,535 and 65,536 slots     |     Normal |                `OSEO2001` |          `OSEO2001` |
| Free slots needed                         |          0 |                 34 to 564 |                  34 |
| Allocation attempts, first operand        |          0 |                   8 to 18 |                   7 |
| Heap bytes kept until the next collection |          - |            1,296 to 2,464 |               1,248 |

The empty entry settles the question for bodies nobody has written yet. The
wrapper charges its frame before it allocates its roots, environment, and
function object, so no body can run with fewer than 34 free slots in this
target's builds. An empty `private-ffi-entry` measured the same.

An ordinary run collects only when its context is destroyed. At 1,248 bytes
per call, a million-call loop through an empty entry would keep about 1.2 GB.
That figure is arithmetic, not a measured workload.


Decisions
---------

| Unit                  | Decision | Failed criteria                             |
| --------------------- | -------- | ------------------------------------------- |
| `number-predicates`   | Deferred | `slot-ceiling`, by its own record           |
| `same-value`          | Deferred | `slot-ceiling`, `half-moves`, `total-falls` |
| `collection-key`      | Deferred | `slot-ceiling`, `total-falls`               |
| `date-arithmetic`     | Deferred | `slot-ceiling`, `half-moves`, `total-falls` |
| `integer-or-infinity` | Deferred | `slot-ceiling`                              |
| `relative-index`      | Deferred | `slot-ceiling`, `total-falls`               |
| `modular-integer`     | Deferred | `slot-ceiling`                              |
| `element-bytes`       | Deferred | `slot-ceiling`, `half-moves`, `total-falls` |
| `length-range`        | Deferred | `slot-ceiling`, `total-falls`               |
| `index-key`           | Deferred | `slot-ceiling`, `total-falls`               |
| `math-scalar`         | Deferred | `slot-ceiling`                              |
| `native-tag`          | Type 3   | -                                           |
| `json-text`           | Deferred | `slot-ceiling`, `total-falls`               |
| `numeric-text`        | Deferred | `slot-ceiling`, `total-falls`               |
| `regexp-pattern`      | Deferred | `slot-ceiling`, `half-moves`, `total-falls` |
| `regexp-escape`       | Deferred | `slot-ceiling`, `total-falls`               |
| `surrogate`           | Deferred | `slot-ceiling`, `half-moves`, `total-falls` |
| `replacement-digit`   | Deferred | `slot-ceiling`, `total-falls`               |
| `binary-text`         | Type 3   | -                                           |
| `uri-escape`          | Deferred | `slot-ceiling`, `total-falls`               |
| `timer-delay`         | Deferred | `slot-ceiling`, `total-falls`               |

`slot-ceiling` is the measured failure and applies to every form of private
entry. The other two come from the operation counts in
[*UNITS.md*](./UNITS.md), which assume one entry for the whole unit. The other
form, a C provider behind a generated adapter, fails `half-moves` in every
unit: it takes over at most two of seven operations.

The Number predicates were built and deferred at `c29d28fa` in
*docs/evidence/number-predicates/DECISION.md*. `Math.pow()` with a generated
FFI adapter, which is outside this inventory, was built and deferred at
`2e55b36a` in *docs/evidence/pow-ffi/README.md*. That record also shows that
all 37 Math functions complete in C with 65,536 slots active. Those results
come from the two records and were not rerun here.


Reopening
---------

Reopen a unit when a lowering on `main` can call its body without a frame
charge the C path does not make, as `vm-scalar-entry` would. Then measure
`slot-ceiling` first and apply the rest of the protocol. The date arithmetic
is the unit to try first. It has the most operations, 19, and its parsers and
field decomposition could call native scalar functions where they cannot call
an entry.

`modular-integer` does not need TypeScript. `oseo_internal_number_to_uint32()`
already performs the conversion that its five functions repeat, so ordinary C
cleanup could fold them together.


Replay
------

~~~~ sh
mise run build
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout 600 mise exec -- node docs/evidence/runtime-type2/probe.ts
~~~~

Set `OSEO_NATIVE_BUILD_CONFIG=optimized` for the optimized build. The probe
stops if a runtime source no longer matches the blob in *inventory.json*.


Limits of this evidence
-----------------------

Execution on `macos-aarch64`, the `linux-aarch64-musl` cross-link, the GCC
sanitizer build, physical stack use, and every cost ratio are open. No
candidate reached the point of needing them.

The public program checks one or a few calls per unit at the ceiling. The
call-depth statements in *UNITS.md* come from reading the source. The value
comparison does not cover registered Symbols from two contexts.
