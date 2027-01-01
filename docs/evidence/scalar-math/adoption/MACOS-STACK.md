Math-scalar stack use on macOS
==============================

Protocol
--------

Compare the packaged `m5-172` bodies at `0602ed663` with the
[adoption control](./PROTOCOL.md#the-control) on one `macos-aarch64` host.
Use Node.js and [*build.ts*](../build.ts), identical emitted user C, and
the repository's Zig `optimized`, Zig `checked`, and host C `checked`
builds. Apple Clang with AddressSanitizer and UndefinedBehaviorSanitizer
takes GCC's place. Keep the native flags, default specialization, and
[adoption inputs](./PROTOCOL.md#criteria). Run each executable in three
fresh processes with ordinary collection and three more with collection at
every safepoint.

| Program                              | Dispatches | Callback entries | Provider entries | Output lines |
| ------------------------------------ | ---------: | ---------------: | ---------------: | -----------: |
| `math` including siblings and limits |        135 |               54 |               52 |          108 |
| `mixed` with eight rounds            |         94 |               10 |               92 |            1 |

Use Mach debug exceptions on the program's main thread. Resolve Mach-O
symbols after removing the leading underscore and applying the executable's
load slide. Break at the first instruction of
`oseo_internal_math_builtin_dispatch()`. Single-step to its return, including
allocator, sanitizer, system library, and provider code. Request eager binding
with `DYLD_BIND_AT_LAUNCH=1` for both programs. Linux uses `LD_BIND_NOW` for
`mixed` alone. Include any lazy resolution that still runs.

Measure bytes from the dispatcher's entry stack pointer to the current one.
Count the dispatcher as one live call. AArch64 `BL`, `BLR`, and authenticated
links write the return address to the link register without pushing the
eight bytes that an x86-64 call pushes. Track each return by its continuation
address and restored stack pointer, starting with the dispatcher's incoming
link. Tail branches add nothing. Record displacement and live calls before
the first instruction of each watched function. Use the compiled callbacks
for `math` and the generated function dispatcher for `mixed`, as on Linux.
The ABI, alignment, inlining, tail calls, system libraries, and sanitizer
implementations can change the figures. Neither observer counts writes
below an unchanged stack pointer or stack on another thread. Instruction
counts are diagnostic. Compare only within one build and collection mode.

Apply [the original criteria](../PROTOCOL.md#criteria) with
[*compare.py*](../compare.py). Require complete, repeatable event sequences
and live counts, matching output, and the restoration checks in
[*limits.c*](../../scalar-entry/limits.c). Take the largest displacement
of the three runs on each side at each point. Pair in execution order.

 -  `callback-stack` compares every callback displacement, siblings included.
 -  `peak-stack` compares the greatest displacement of each dispatch.
 -  `frame-account` compares live calls at the deepest numeric body in each
    dispatch and at each provider entry separately. A merged body belongs
    to its caller.

The candidate must be at most the control in every pair. Reject an
incomplete trace. The first complete comparison stands even on failure.
Keep the implementations, flags, and limits fixed. Check the observer
separately with a program that adds a live call and stack space.
