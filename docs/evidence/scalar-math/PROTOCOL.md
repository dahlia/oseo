Stage 1 gate protocol
=====================

This protocol judges one candidate for gate `G-STAGE1`: the
[`math-scalar` unit](../runtime-type2/UNITS.md#math-scalar) with two scalar
entries and a binding to `oseo_internal_number_to_uint32()`. The
[screen](./SCREEN.md) explains the choice. This protocol was committed before
the candidate existed and before any figure of it had been measured.

The [stage protocol](../runtime-type2/PROTOCOL.md) and the
[Math resource matrix](../pow-ffi/PROTOCOL.md#resource-gate) apply without any
relaxed limit. This document fixes the unit's inputs, says how each criterion is
measured, and adds rows that the earlier Math probes did not have.


The candidate
-------------

These choices are fixed before the first measurement.

 -  Two TypeScript modules hold operations 5 to 12. `unary(op, x)` holds
    `Math.round()`, `Math.sign()`, and `Math.clz32()`. `product(x, y)` holds
    `Math.imul()`.

 -  Both import one binding:

    ~~~~ ts
    // @oseo-ffi-version 2
    // @oseo-ffi-include "runtime_internal.h"
    // @oseo-ffi oseo_internal_number_to_uint32
    // @oseo-ffi-abi (double) -> uint32_t
    export function toUint32(x: number): number;
    ~~~~

 -  The [scalar lowering](../scalar-entry/DESIGN.md) gains a second form for an
    entry that replaces a static C helper. Such an entry is a plain `static`
    function, as the helper was, so the compiler places both by the same rules.
    Its adapter is marked `always_inline`, so it adds no native frame. No
    temporary is `volatile`. The lowering tracks which values are integers and
    in what range, and a bitwise operator converts such an operand with a C
    cast. The existing form and its output do not change.

 -  In *runtime\_math.c*, `math_unary_value()` turns its three cases into a
    selector and ends with one call of the unary entry. `math_call()` calls the
    binary entry in place of `math_imul()`. Nothing else in that file changes
    except that the four helpers give way to the generated header.

 -  The selection lives in test fixtures. The default runtime, its ABI, and its
    assets do not change.


Criteria
--------

The C control sets each limit. One failed row fails the candidate.

`half-moves` and `total-falls`
:   Operations 5 to 12 move, eight of thirteen against a minimum of seven. The
    generator takes over the provider calls and the word conversions of 9 and
    12. The handwritten total is at most 11 and has to be below 13. A step that
    the finished selection needs and the screen did not foresee is added to the
    total.

`slot-ceiling` and `depth-ceiling`
:   [*limits.c*](../scalar-entry/limits.c) runs each function at depths 0, 254,
    255, and 256 with 0, 65,535, and 65,536 slots active, with a Number and
    with a compiled conversion in each operand position. Its 108 lines must be
    identical in both selections. They hold the value or the diagnostic, and
    the numbers of allocation attempts and collections.

`callback-stack`
:   At the first instruction of each compiled callback, the displacement from
    the dispatcher's first instruction is at most the control's. Each of the 54
    callbacks is paired in order, siblings included.

`peak-stack`
:   The largest displacement during each dispatch is at most the control's.
    There are 135: the 37 siblings of [*edges.js*](../pow-ffi/edges.js), the 17
    primitive calls of [*math.js*](./math.js), and the 81 limit cases that reach
    the dispatcher.

`frame-account`
:   *limits.c* stops if a call does not restore the depth, active slots, roots,
    activation, constructor scope, or realm. The candidate charges no slot, so
    it may not add a live native call either. In each dispatch, the function
    that holds the numeric body and the provider must each be entered with at
    most as many live calls as in the control. A body that the compiler merged
    counts as part of its caller. A tail call adds no live call.

    F5-07
    [read this criterion](../ffi-rollout/F5-07.md#can-an-unboxed-scalar-hook-avoid-the-charge)
    the same way: an uncharged frame that C does not have is a failure, however
    small it is.

`failure`
:   Each allocation attempt of each hooked call fails in turn. The call returns
    `OSEO2001`, the context stays usable, and a repeated call succeeds, with
    the same lines in both selections.

`behavior`
:   The candidate, the control, and the compiler host agree bit for bit on the
    four functions over the edge values and a generated domain. The fixed Math
    namespace fixture prints the same in both selections with ordinary and
    forced collection.

`memory`
:   The primitive, coercion, and error workloads of the unit finish in an 8 GiB
    cgroup without swap.

`build`
:   Archive identity, cold and warm reuse, refusal of a stale preparation,
    execution with reuse disabled, and separate linking of `--emit-c` output
    work with the candidate. The `linux-aarch64-musl` cross-link keeps its
    static profile.

`cost`
:   The limits of the stage protocol. Executable size is compared here. Call
    and build times need an exclusive host and stay open.


Procedure
---------

1.  Write the lowering and the two bodies. Correct them against the behavior
    tests, which report values and no stack figure.
2.  Run [*replay.sh*]. It builds both selections from the same user
    C in checked Zig, optimized Zig, and GCC with AddressSanitizer and
    UndefinedBehaviorSanitizer. [*observe.c*] steps through every
    dispatch three times for each collection mode. The largest of the three
    figures counts for each side, because the second trial once saw a peak vary
    between runs of one binary.
3.  [*compare.py*] applies the resource limits and prints each
    failure.
4.  From the first run of step 2, the bodies, the lowering, the selection, and
    the flags are fixed. If a criterion fails, the attempt ends. The record
    gives the figure, and the C implementation stays.
5.  If the resource criteria pass, check the remaining ones.

Before this document was committed, three runs of each control executable gave
identical figures in both collection modes. *compare.py* accepted those runs
against a copy of themselves, and it rejected copies with one callback, peak,
live-call count, or output line made worse.

[*replay.sh*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/replay.sh
[*observe.c*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/observe.c
[*compare.py*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/compare.py


What stays open
---------------

A pass here is a pass on `linux-x86_64-gnu`. The preview gate also needs native
execution and stack figures on `macos-aarch64`, the timing limits on an
exclusive host, and the full `mise run test` and `test:property:extended` gates.
C remains the default until those exist.
