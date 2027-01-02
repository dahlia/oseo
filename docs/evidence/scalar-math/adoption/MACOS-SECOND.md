Second macOS stack comparison
=============================

The maintainer approved one new attempt on 2027-01-02. The
[first attempt](./MACOS-STACK.md#result) failed. The candidate had 19 higher
whole-dispatch peaks and 25 lower ones. A later
[C-only diagnostic](./MACOS-STACK.md) found that C failed against itself
in 34 of 45 independent comparisons. Apple's allocator took different paths
for the same requests.

In the [first record](./macos-stack.txt) the candidate entered the internal
provider 16 bytes deeper at 240 of 288 checked Zig entries and 16 bytes
shallower at 48. At `math` dispatch 20 both entries used 560 bytes against
544 in C. We knew these figures before this attempt. The provider keeps
the original live-call test. Its entry displacement affects the two new
tests only if it sets an executable peak or carries through to a transfer
out of the executable.


Protocol
--------

Freeze this document, observer and scorer together before running the
candidate. Build both selections from that revision on the same M1. Verify
the [packaged file digests](./README.md#what-ships), the
[control digest](./PROTOCOL.md#the-control) and identical emitted user C.
Keep the first attempt's [inputs, builds and counts](./MACOS-STACK.md#protocol).
For each of Zig `optimized`, Zig `checked` and Apple Clang `checked` with
AddressSanitizer and UndefinedBehaviorSanitizer, run `math` and eight rounds
of `mixed` with ordinary collection and collection at every safepoint. Use
three new processes per selection in each case. Request eager binding.
Keep the first complete comparison, pass or fail. Log each stopped process.
Retry only a step gap (observer exit 113 or 114) with zero observation
rows, using the same executable. Other stops leave the result unresolved.

Run [*compare.py*](../compare.py) unchanged for all builds. Keep the
callback, body and provider live-call rules, callback displacements,
slot and depth ceilings, restoration checks, output and event requirements.
Record the whole-dispatch peak pairs and count both directions. They decide
`peak-stack` for Clang. For Zig they are diagnostic. Instead, for each
dispatch in each Zig case, compare both of the following.

1.  Measure the greatest displacement at any PC in the main executable,
    including generated C, callbacks, runtime, providers and import stubs.
2.  Measure displacement at the first PC outside the executable on every
    transfer out. Pair all transfers in order, including repeats, by
    dispatch, destination image, image offset, entry symbol and the source
    sites below. Require identical allocation requests and frees.

For every displacement take the largest of the three observations on each
side at that point. The candidate must be at most C in every pair, without
a margin. A larger figure, a different mapped site, a missing, extra,
reordered or changed operation in complete mapped traces, or a different
allocation history fails. Require the same ordered signatures across all
six processes in a case. Missing files, incomplete traces, failed observer
checks, unmatched allocation origins, unknown operations or sites outside
the map leave the attempt unresolved. Neither failure nor unresolved
evidence permits closing G-STAGE1. Do not extend the map after observation.


How to pair sites
-----------------

[*boundary.sh*](./boundary.sh) adds [*boundary.h*](./boundary.h) and
[*peak-sites.h*](./peak-sites.h) to a copy of the
[Mach observer](./MACOS-STACK.md#how-the-observer-counts) for Zig. Step
through system code too. For each transfer, keep the instruction that
branches into the import stub (or branches directly out), and the live
continuation. A tail branch can leave the continuation in another function.
Use symbol-relative offsets after ASLR. Require a named entry at offset zero.

The source map comes from
[*runtime\_math.c*](../../../../packages/runtime-c/native/runtime_math.c),
[*runtime\_primitive.c*](../../../../packages/runtime-c/native/runtime_primitive.c),
the [control](../../../../tests/scalar-entry/math/control.ts) and
[packaged header](../../../../packages/runtime-c/native/runtime_math_scalar.generated.h).
The changed helpers can move instructions in the unary switch and dispatcher.
Both product forms call an internal provider. No external operation has an
exemption for either form.

| External operation                                                     | Branch and continuation to pair                                                                         | Source reason                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `malloc`, `calloc`, `realloc`, `free`                                  | Exact symbols and offsets for both                                                                      | The heap, roots, collection and other runtime callers have unchanged source.                                                                           |
| `__bzero`, `_platform_memcmp`, `_platform_memmove`, `_platform_strlen` | Exact symbols and offsets for both                                                                      | These are unchanged runtime memory and string operations.                                                                                              |
| Unary libm functions listed below                                      | `math_unary_value` and `oseo_internal_math_builtin_dispatch`                                            | Each switch case names its own function and tail-calls it. The dispatcher holds the return from the unary body.                                        |
| `atan2`                                                                | Dispatcher for both                                                                                     | The single call in `math_call` inlines into the dispatcher.                                                                                            |
| `pow`                                                                  | Exact `oseo_internal_number_exponentiate` offset and dispatcher symbol                                  | The unchanged exponentiation helper tail-calls `pow` for the sole power arm of `math_call`.                                                            |
| `fmod` in the provider                                                 | Exact `oseo_internal_number_to_uint32` offsets for both                                                 | The unchanged conversion takes a remainder modulo 2³².                                                                                                 |
| `frexp`, `ldexp`                                                       | Same enclosing symbol on both sides for both sites, either `math_unary_value` or `math_round_to_format` | `round_to_binary` extracts the exponent, scales, then restores. Pair by dispatch and sequence, including the 32-bit exponent argument of each `ldexp`. |

The unary list is `acos`, `acosh`, `asin`, `asinh`, `atan`, `atanh`, `cbrt`,
`cos`, `cosh`, `exp`, `expm1`, `log`, `log1p`, `log10`, `log2`, `sin`, `sinh`,
`tan` and `tanh`. Only libm sites in the table can pair by symbol without
an offset. Keep each raw site for attribution.

In both Zig controls, `otool -tvV` showed `frintz`, `fmul` and `fmsub` in
the provider in place of its source-level `fmod` call. The optimized binary
imports `fmod` elsewhere. The checked binary has a local copy. Neither
observation exempts a transfer from the map.


Allocation identity
-------------------

On the main thread, watch the executable's allocator stubs and
`realpath(path, NULL)` from observer startup through program teardown.
[*stubs.sh*](./stubs.sh) checks the imports, including possible aligned
allocators. The Zig checked compiler support also imports a variant of
`realpath` with a caller-supplied buffer. Oseo requests its own path with
the plain symbol in
[*runtime\_process.c*](../../../../packages/runtime-c/native/runtime_process.c).
Use equal-length executable names for Zig so decoding the path takes the same
space.

Between dispatches use hardware breakpoints at the dispatcher and five
stubs. At an import switch to the return address, check SP and read the
result. During dispatches use the single-step trace instead. Match every
allocator exit to its stub record and arguments. Reject a new allocator
import or unrecognized exit as unresolved.

Assign successive process-wide ordinals to successful allocations, including
the startup path. Match addresses within each process only. Require the
same order, operation and request sizes throughout, including both `calloc`
operands. Match each `free` to its ordinal, using zero for null. A successful
`realloc` consumes its input ordinal and gets a new one even if its address
stays fixed. Record the new size. Require no unaccounted live addresses at
exit. A null allocation result, duplicate live address or unknown free
prevents scoring.


Limits of the comparison
------------------------

At a paired transfer, adding the same library stack use to both entry
figures preserves their order. The library can use more stack on one side.
Identical requests and lifetimes do not fix heap addresses, allocator state,
scheduling or argument values such as the contents and alignment of memory
operands. A different library path could consistently raise a real peak
that the first rule would have caught. This method does not bound that
increase in Zig. It also cannot identify an increase below an unchanged
executable maximum between watched points, stack use on other threads or
writes below an unchanged SP.


Replay
------

From a fresh checkout of the frozen revision on the same host, run
`mise install` and `mise run build`. Then use an unused output path.

~~~~ sh
set -e
root=docs/evidence/scalar-math/adoption
out=$HOME/second
mise exec -- bash "$root/build-boundary.sh" "$out" both
python3 "$root/run-boundary.py" "$out" both > "$out/run.log" 2>&1
python3 "$root/boundary.py" "$out"
~~~~

To test the scorer separately, use a new path, replace `both` with
`control` in both commands and run `python3 "$root/test-boundary.py" "$out"`
in place of the last command. It compares runs 1 to 3 with 4 to 6, then
edits private copies to seed defects. The Clang observer runs the
[original assembly tests](./stack-test.S). The Zig observer runs
[a new one](./boundary-test.S) for a tail call, allocation identity,
operand sizes and unequal entry depths.


Checks before the freeze
------------------------

Claude Code (`claude-fable-5-2`) reviewed the staged protocol, map, observer
and scorer in two rounds before the freeze. The reviewer flagged the missing
provider `fmod` rule, incomplete disclosure of earlier provider figures,
missing scorer tests, retry conditions and the need to reject identical
executables. After those fixes, the reviewer found no evidence of fitting
the method to the earlier figures. The reviewer confirmed that deeper
library paths can still cause real increases in total stack use.

At the reviewer's request I checked both the branch and the continuation
of all 22,044 transfers outside libm in the 48 Zig control traces. None
was in the dispatcher or a Math or scalar helper. This checks the premise
for exact offsets in the first two rows of the map. The control also
confirmed the unary tail branches.

I ran the assembly tests on the M1. I then ran
[*test-boundary.py*](./test-boundary.py) using six fresh C processes for
each Zig case and the first six C processes per case from the
[earlier diagnostic](./MACOS-STACK.md) for unchanged Clang scoring. The
Zig controls used the original `c-` filenames on both sides. C passed
against itself in all 12 cases, including 916 executable peaks and 3,768
library entries. Its Zig whole-dispatch peaks were higher in 12 pairs
and lower in 21. All 458 Clang peaks matched.

Adding 16 bytes to an executable maximum or to just one library entry
failed. So did an extra allocation, changing either `calloc` operand,
reversing two frees, moving a `malloc` site, changing an `ldexp` exponent
and raising a Clang peak. Raising only a Zig whole-dispatch peak left the
verdict unchanged. Changing an enclosing symbol or introducing an unmapped
operation, a missing file or a truncated trace produced an unresolved
result. No candidate process had run under this method.
