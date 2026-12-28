Math.pow() admission protocol
=============================

Compare the public function at `f2e811ae8f2170604ee862032214421de6ac3895`
with a private module that converts base and exponent in order with unary
`+` and calls the generated adapter for
`oseo_internal_number_exponentiate()`. Register *runtime\_internal.h* and
*runtime\_primitive.c* as the bundled header and provider. The provider
preserves the two exceptions to C `pow()` for NaN and infinite exponents.
The `**` operator still needs that provider. Keep its implementation fixed.
Use the same Math function, code ID, constructor checks and argument owner
in each build. Keep the selection local to the experiment.


Boundary and limits
-------------------

Use the
[binary Math inventory](../atan2-c-baseline/PROTOCOL.md#handwritten-c-boundary)
with the following substitutions. Count the vector check (1), then the read
with missing default, temporary root, conversion, abrupt exit and extraction
for each of base (2–6) and exponent (7–11). Count the final selection of power
(12), the call to the shared exponentiation provider (13), boxing (14) and
normal completion (15). At least eight operations must move out of handwritten
C, at least one to the generator. Count new dispatch, registration work and
native helpers. The handwritten total must fall below 15. Report generated
bytes separately.

Apply the
[original cost protocol](../atan2-c-baseline/PROTOCOL.md#measurement-procedure)
on the same exclusive Linux x86-64 host to both selections, with the
[URI archive open check](../uri-encode-c-baseline/PROTOCOL.md#measurement-procedure).
Use Node.js 24.22.3 and Zig 0.17.1, optimized, specialization enabled, ordinary
collection and no trace. Use *primitive.js* and *coercion.js* here. Each sums
1,000,001 powers alternating the base between 0.75 and −0.75, with exponent 3.
Require the checksum to print `true`. Use seven samples per input and three
cold/warm build pairs. Maximum candidate/C ratios are 1.10 for each call
median, 1.15 for cold and 1.10 for warm build medians, and 1.01 for each linked
file size. Require median absolute deviation at most 5% of each call median and
10% of each build median. Keep every sample and repeat a noisy pair once.
Repeated noise leaves the criterion open. Shared-host timings cannot decide
admission.


Resource gate
-------------

Run *probe.ts* with ordinary and forced collection, in checked and optimized
Zig builds and checked GCC ASan/UBSan builds on `linux-x86_64-gnu`. Keep
user C and flags identical within a pair. Cross depths 0, 254, 255 and 256
with 0, 65,535 and 65,536 active slots. Test primitive operands and an
object with a compiled hook. Compare completions, diagnostic precedence
and caller restoration. Require no additional charged slots for primitive
calls. One changed result disqualifies the entry.

In *edges.js*, compare stack-pointer displacement from the first instruction
of the linked Math dispatcher to each compiled callback entry. Cover every
unary sibling, both operands of binary and variadic calls, and iterator
acquisition, stepping and closing in `Math.sumPrecise()`. Include the
no-hook `Math.random()` in dispatch order. Use the final primitive
`Math.pow(0.75, 3)` for the terminal comparison. Measure through the
provider and its library call, including the live adapter, and distinguish
entry prefixes from peaks. Require no increase on any matched path.
Preserve the physical observations even on a logical failure. Stop before
further qualification on a resource failure.


Remaining qualification
-----------------------

Require the [Math lanes](../../language-profile-m5/families/math-namespace.yaml)
and
[migration checks](../../../PLAN-RUNTIME-MIGRATION.md#qualify-and-land-each-unit)
under Node.js and Deno, including native macOS AArch64 and separate static
Linux AArch64 musl inspection. Verify ordered, reentrant and throwing
conversions, argument liveness, realm errors, function identity, descriptors,
constructor refusal, arity, signed zeros, infinities, NaNs, finite results and
both exponentiation exceptions. Trace the entry, adapter and provider. Check
provider provenance, shared-cache separation and reuse, stale refusal, reuse
disabled and a separately linked user translation unit. Require the ordinary
and extended gates before adoption. Keep C as the default.


C control
---------

The checked Linux control with Node.js 24.22.3 and Zig 0.17.1 produced
the same 24 rows with ordinary and forced collection. At depths 0, 254
and 255 every primitive call returned 0.421875. At depths 0 and 254
the hook returned −1 with all slots available and hit the frame limit
with one or zero available. At depth 255 the hook hit the depth limit
regardless of slots. At depth 256 both calls hit the depth limit.
Each failure threw `undefined` with `OSEO2001`. Each row restored the
caller's counters, roots, activation, constructor scope and realm record.

Run the control from the repository root after `mise run build`. Set
`OSEO_NATIVE_BUILD_CONFIG=optimized` for optimized Zig, or set
`OSEO_NATIVE_TOOLCHAIN=host-cc` and `OSEO_HOST_CC=gcc` for checked GCC.
The probe saves each executable with its collection mode as a suffix.

~~~~ sh
mkdir -p artifacts/ffi
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 12m mise exec -- node --input-type=module -e '
    import { probe } from "./docs/evidence/pow-ffi/probe.ts";
    await probe("artifacts/ffi/control");
  '
~~~~
