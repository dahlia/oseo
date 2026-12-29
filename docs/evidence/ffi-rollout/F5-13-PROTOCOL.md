F5-13 resource protocol
=======================

This protocol governs the `stack` lane of
[unit F5-13](./WORK-GRAPH.md#f5-13-reentrant-value-probe). It was committed
before the probe's cost was measured. It takes every criterion of the
[F5-07 resource protocol](./F5-07-PROTOCOL.md#criteria) with its limit
unchanged.


What is compared
----------------

The site is `oseo_initialize_instance_elements()`. The program, the
compiled initializers, the toolchain, and the build configuration are the
same in both selections.

| Selection | Field loop                                                                   |
| --------- | ---------------------------------------------------------------------------- |
| `c`       | The loop in *runtime\_function.c*, unchanged                                 |
| `hook`    | A value record, the reverse adapter, a TypeScript loop, and native insertion |


Input shapes
------------

Two classes with three fields each, so that one record holds them all. The
second field of each is private.

| Shape  | Fields                    | Counterpart in F5-07   |
| ------ | ------------------------- | ---------------------- |
| `bare` | No initializers           | Primitive Number       |
| `set`  | One initializer per field | Object with a callback |

Each row initializes a new ordinary object. Rows cover call depths 0, 254, 255,
and 256, with 0, 65,535, and 65,536 frame slots active, in ordinary runs and
with collection forced at every safepoint. The first compiled initializer of
`set` is the matched callback.


Criteria
--------

| ID               | Requirement                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `slot-ceiling`   | With 65,535 and 65,536 active slots, each call that completes in C completes with the same fields                                 |
| `depth-ceiling`  | At depths 254, 255, and 256, each call gives C's fields or diagnostic, alone and combined with the slot counts                    |
| `frame-account`  | State is restored after every outcome, and the charges of the adapter and the record, at 8 bytes a slot, cover the stack they add |
| `callback-stack` | At the first instruction of the first initializer, live native stack measured from site entry is at most C's                      |
| `peak-stack`     | The largest stack-pointer movement from site entry to return is at most C's                                                       |

The unit reports slots, allocation attempts, and heap bytes without a limit.
Stack figures come from checked and optimized Zig builds and from the checked
GCC sanitizer build on `linux-x86_64-gnu`. A pass in one build does not stand
for another. No timing is taken on this shared workstation.

A failed criterion defers the helper for the default runtime. It does not
decide whether the probe behaves as C does, which
*tests/runtime-ffi-reentrant-probe.test.ts* checks.
