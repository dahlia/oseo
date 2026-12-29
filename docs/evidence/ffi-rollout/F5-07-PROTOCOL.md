F5-07 resource protocol
=======================

This protocol governs the `stack` lane of
[unit F5-07](./WORK-GRAPH.md#f5-07-entry-hook-ffi-entry-hook). It was
committed before any hook was built or measured. The
[Type 2 stage protocol](../runtime-type2/PROTOCOL.md#criteria) defines the
criteria it reuses, and none of them is relaxed here.


What is compared
----------------

One native call site is built three ways in private fixtures. The calling
program, the compiled `valueOf()` callback, the toolchain, and the build
configuration are the same in each.

| Selection | Body of the site                                                           |
| --------- | -------------------------------------------------------------------------- |
| `c`       | C converts the operand with `ToNumber` and computes the result             |
| `hook`    | The site calls a generated reverse adapter. TypeScript does both steps     |
| `scalar`  | C converts the operand. An unboxed scalar function computes over `double`s |

The scalar function comes from the
[private scalar prototype](../scalar-entry/DESIGN.md). It is a fixture here
too: this unit does not add a scalar lowering to the compiler.

A second site writes the decimal digits of the converted operand to an 8-bit
lease that the site owns. It has only the `c` and `hook` selections, because
the scalar grammar cannot reach a lease.


Input shapes
------------

Each site gets a primitive Number and an object whose compiled `valueOf()`
returns the same Number. Each is called at call depths 0, 254, 255, and 256,
with 0, 65,535, and 65,536 frame slots active, in ordinary runs and with
collection forced at every safepoint.


Criteria
--------

The `c` selection sets every limit. A hook or a scalar function fails a
criterion when any row differs in the direction the table names.

| ID               | Requirement                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `slot-ceiling`   | With 65,535 and 65,536 active slots, each call that completes in C completes with the same value                                                                               |
| `depth-ceiling`  | At depths 254, 255, and 256, each call gives the same value or diagnostic as C, alone and combined with the slot counts                                                        |
| `frame-account`  | Depth, active slots, roots, activation, realm, and lease are restored after every outcome. The adapter's own charge, at 8 bytes a slot, covers the native stack its frame adds |
| `callback-stack` | At the first instruction of the compiled callback, live native stack measured from site entry is at most C's                                                                   |
| `peak-stack`     | The largest stack-pointer movement from site entry to return is at most C's                                                                                                    |

The unit reports the slots, allocation attempts, heap bytes, and stack that a
call costs. It sets no limit on allocations, since the stage protocol sets
none.

Stack figures come from checked and optimized Zig builds and from the checked
GCC sanitizer build on `linux-x86_64-gnu`. A pass in one build does not stand
for another. The adapter's charge is fixed at 32 slots for its native frame
plus one for each root in it, passed through `OSEO_CALLABLE_FRAME_COST()`.


What a failure means
--------------------

These criteria decide whether a hook may replace the C body of a public
built-in. They do not decide whether the capability works; the functional and
negative tests in *tests/runtime-ffi-hook.test.ts* do that. A selection that
fails a criterion is recorded as deferred for every site whose C path
completes at that limit, with the measured figure, the replay command, and
the condition for another attempt.

No timing is taken. The workstation is shared, so a timing from it would not
be decision evidence.
