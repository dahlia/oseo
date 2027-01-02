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

Run [*compare.py*] unchanged for all builds. Keep the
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

[*compare.py*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/compare.py


How to pair sites
-----------------

[*boundary.sh*] adds [*boundary.h*] and
[*peak-sites.h*] to a copy of the
[Mach observer](./MACOS-STACK.md#how-the-observer-counts) for Zig. Step
through system code too. For each transfer, keep the instruction that
branches into the import stub (or branches directly out), and the live
continuation. A tail branch can leave the continuation in another function.
Use symbol-relative offsets after ASLR. Require a named entry at offset zero.

The source map comes from
[*runtime\_math.c*](../../../../packages/runtime-c/native/runtime_math.c),
[*runtime\_primitive.c*](../../../../packages/runtime-c/native/runtime_primitive.c),
the [control] and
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

[*boundary.sh*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/boundary.sh
[*boundary.h*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/boundary.h
[*peak-sites.h*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/peak-sites.h
[control]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/tests/scalar-entry/math/control.ts


Allocation identity
-------------------

On the main thread, watch the executable's allocator stubs and
`realpath(path, NULL)` from observer startup through program teardown.
[*stubs.sh*] checks the imports, including possible aligned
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

[*stubs.sh*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/stubs.sh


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
[original assembly tests]. The Zig observer runs
[a new one] for a tail call, allocation identity,
operand sizes and unequal entry depths.

[original assembly tests]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/stack-test.S
[a new one]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/boundary-test.S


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
[*test-boundary.py*] using six fresh C processes for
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

[*test-boundary.py*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/test-boundary.py


Result
------

The second attempt passed. Commit `3a7357f06` froze the protocol, map,
observer, scorer and tests before the first candidate build. Both selections
came from that commit. The first complete comparison returned zero. All 72
processes completed without a retry. The first attempt's failure stands.

All 916 Zig executable peaks and all 3,768 library entry displacements
matched C exactly. The operations, paired sites, request sizes, allocation
ordinals and free order matched. The transfers included 1,068 calls to
`calloc`, 336 to `malloc` and 1,448 to `free`, including 58 null frees.
No dispatch called `realloc` or an aligned allocator. The observer also
paired the `realloc` calls outside dispatches.

All 458 Clang whole-dispatch peaks matched. Across the three builds all
384 callback displacements and the live counts at 1,374 body comparisons
and 864 provider entries matched. All limit lines and mixed digests
matched. The restoration checks passed.

In Zig the whole-dispatch peaks were **higher in 17 pairs and lower in 13**.
The candidate would have failed the first attempt's rule again. The table
gives maximum bytes across each case and counts *dispatches* with higher
and lower whole peaks. A single number means equal maxima. Otherwise C
comes first. Clang uses only the original observer.

| Build         | Input | Collection | Executable | Transfers |     Whole | Higher | Lower |
| ------------- | ----- | ---------- | ---------: | --------: | --------: | -----: | ----: |
| Zig optimized | math  | ordinary   |       1584 |       903 | 1840/1856 |      4 |     4 |
| Zig optimized | math  | forced     |       1664 |      1008 |      1840 |      3 |     2 |
| Zig optimized | mixed | ordinary   |       1584 |       160 |      1856 |      4 |     0 |
| Zig optimized | mixed | forced     |       1664 |       228 | 1920/1856 |      1 |     2 |
| Zig checked   | math  | ordinary   |       3328 |       546 |      3328 |      2 |     3 |
| Zig checked   | math  | forced     |       3696 |       651 |      3696 |      0 |     0 |
| Zig checked   | mixed | ordinary   |       2640 |       102 |      2912 |      3 |     2 |
| Zig checked   | mixed | forced     |       3104 |       170 |      3104 |      0 |     0 |
| Clang         | math  | ordinary   |            |           |      7856 |      0 |     0 |
| Clang         | math  | forced     |            |           |      7856 |      0 |     0 |
| Clang         | mixed | ordinary   |            |           |      6880 |      0 |     0 |
| Clang         | mixed | forced     |            |           |      7184 |      0 |     0 |

Apple's allocator set all 17 higher peaks. Thirteen were in
`nanov2_allocate_from_block` and four in
`_tiny_check_and_zero_inline_meta_from_freelist`. The largest difference
came at dispatch 8 in optimized `mixed` with ordinary collection.
The executable used 544 bytes on both sides. Both entered `calloc(2, 8)`
at 528 bytes and freed allocation 4,849 at 512 bytes. C peaked at 576 in
each run. The candidate peaked at 896, 576 and 576. Its first run went
through `nanov2_allocate_outlined` and `nanov2_find_block_and_allocate`
to `nanov2_allocate_from_block`. The traces do not show what made the
allocator take this path.

The checked Zig provider again entered 16 bytes deeper at 240 points
and 16 bytes shallower at 48. At `math` dispatch 20 with ordinary collection,
both product bodies entered at 496. C reached the provider at 544 and
the candidate at 560, each three calls deep. Both executable maxima were
2,752 bytes in `oseo_internal_allocate_heap_bytes`. No library transfer
carried the increase. The pass does not imply identical frames or bound
stack use inside system libraries.

The host on 2027-01-02 was the [first attempt's M1](./MACOS-STACK.md#result)
running macOS 15.8.4 (24H326). I verified Zig 0.17.1, Apple Clang 17.0.0
(`clang-1700.6.4.2`), SDK 26.2, mise 2026.12.22, pnpm 12.26.0, Node.js
24.22.3 and Python 3.9.6. The two packaged files matched the adoption
digests before and after measurement. Each pair had identical emitted
user C and distinct executables. All executable digests stayed unchanged.


Reading the figures
-------------------

[*macos-second.txt*](./macos-second.txt) gives every pair, C first.
Each section names the build, input and collection mode. Repeated entries
follow execution order. Byte counts and ordinals are decimal. Symbol and
image offsets are hexadecimal.

 -  `d` gives the dispatch number, two whole peaks and, for Zig, two
    executable peaks. Slashes show the three whole readings when they
    differed. Use the largest. A `high` line names the instruction that
    set the higher candidate peak in Apple's allocator.
 -  `c` gives callback bytes. `b` gives body live counts. `p` gives provider
    live counts followed by the two entry displacements.
 -  `x` gives the transfer number within the process, target number,
    two site numbers and two displacements. Look up the target and each
    site's branch and return in the opening lines. Allocator rows append
    the consumed and created ordinals (zero for none), then the request
    operands. The `ldexp` rows append the low 32 bits of the exponent.
