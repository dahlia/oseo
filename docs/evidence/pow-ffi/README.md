Math.pow() migration decision
=============================

Keep `Math.pow()` in C. The private entry reached its generated adapter,
but eight of 24 resource cases changed in each Linux configuration.
The [version 1 screen](./SCREEN.md) found no other public unit that
could qualify with the current interfaces. Both FFI previews remain
pending. Internal FFI work can continue.

The [protocol and C control](./PROTOCOL.md) were committed at
`5b91ef1cc477c7cf12ad6070ccdcf18a92948f8e` before building the candidate.
The [replay](./REPLAY.md) stages a test-only copy of the Math dispatcher.
After the shared vector check it sends the original arguments to a
private module. Unary `+` converts each operand in order. The generated
adapter calls the existing `oseo_internal_number_exponentiate()` in
*runtime\_primitive.c*. This keeps both the Number-specific cases and
the existing libm call. The default runtime and compiler are unchanged.


Logical limits
--------------

On `linux-x86_64-gnu`, Node.js 24.22.3 built both selections with Zig
0.17.1 in checked and optimized modes and with GCC 16.2.1 in checked
ASan/UBSan mode. All twelve runs completed. Ordinary and forced collection
gave identical rows for each selection, and the three builds agreed on
every row. Each call restored its caller's state.

| Incoming depth | Active slots     | Operand       | C           | Private entry |
| -------------- | ---------------- | ------------- | ----------- | ------------- |
| 0, 254 or 255  | 65,535 or 65,536 | Primitive     | 0.421875    | Frame limit   |
| 255            | 65,535 or 65,536 | Compiled hook | Depth limit | Frame limit   |

The table lists all differences. Both limits throw `undefined` with
`OSEO2001`. The messages are `Maximum call depth exceeded.` and
`Maximum active native frame budget exceeded.` At depth 256 both
selections hit the depth limit before dispatch. With all slots available
both returned 0.421875 for `Math.pow(0.75, 3)` below depth 256.

The [private emitter](../../../packages/backend-c/src/index.ts) adds two
slots to the function's root count and enters that frame before allocating
the environment or converting either operand. At the first
`oseo_frame_enter()` in the wrapper the charge was 36 slots with Zig and
64 with GCC. The latter charges eight slots per slot above 32. Even
the smallest positive charge fails with 65,536 slots in use. The
[frame check](../../../packages/runtime-c/native/runtime_core.c) runs
before the adapter can see an argument. A new scalar declaration cannot
fix this failure.


Physical stack
--------------

GDB 18.1 measured bytes below the stack pointer at entry to
`oseo_internal_math_builtin_dispatch()`. Each pair is C / private entry.
The callback rows cover all 44 hits in [*edges.js*](./edges.js) in
source order within each group. Both collection modes agreed.

| Compiled callback                    | Hits |     Checked |   Optimized | GCC sanitizers |
| ------------------------------------ | ---: | ----------: | ----------: | -------------: |
| Unary, including `abs()`             |   29 | 1696 / 1696 | 1248 / 1248 |    2928 / 2912 |
| `atan2()` and `imul()`, first        |    2 | 1696 / 1696 | 1248 / 1248 |    2928 / 2912 |
| `atan2()` and `imul()`, second       |    2 | 1696 / 1696 | 1344 / 1344 |    2928 / 2912 |
| `hypot()`, `max()` and `min()`, both |    6 | 1584 / 1584 | 1248 / 1248 |    2672 / 2656 |
| `sumPrecise()` iterator method       |    1 | 1328 / 1328 | 1104 / 1104 |    2592 / 2576 |
| Iterator `next()`                    |    1 | 1376 / 1376 | 1120 / 1120 |    2704 / 2688 |
| Iterator `return()`                  |    1 | 1440 / 1440 | 1120 / 1120 |    2896 / 2880 |
| `pow()` base                         |    1 | 1696 / 1360 | 1248 / 1424 |    2928 / 3040 |
| `pow()` exponent                     |    1 | 1696 / 1360 | 1344 / 1424 |    2928 / 3040 |

The 42 sibling hits used the same stack with Zig and 16 fewer bytes
with GCC. The two power callbacks used 176 and 80 additional bytes in
optimized Zig and 112 additional bytes each in GCC. The checked Zig
improvement cannot offset those failures.

The last primitive call reached `oseo_private_entry_power()`, then
`oseo_ffi_m5_161_m0_b0()`, then the bundled provider. The preceding
two-hook power call reached the same symbols once each. The table gives
entry prefixes and observed peaks on the primitive path. Single-stepping
from the adapter entry through its return includes its forced collection.
C starts at the provider. The provider peak includes libm in both cases.
These figures exclude any unadjusted red zone and earlier allocations in
the wrapper. In all six ordinary executables, the Linux loader bound
`pow@GLIBC_2.29` to */lib64/libm.so.6*.

| Point                         |   Checked | Optimized | GCC sanitizers |
| ----------------------------- | --------: | --------: | -------------: |
| Adapter entry, candidate only |       256 |       672 |            784 |
| Provider entry                | 480 / 352 | 496 / 768 |     416 / 1072 |
| Provider peak                 | 528 / 400 | 544 / 816 |     464 / 1120 |
| Terminal peak, ordinary       | 528 / 408 | 544 / 816 |     464 / 1160 |
| Terminal peak, forced         | 528 / 712 | 544 / 888 |     464 / 1464 |

The checked Zig terminal peak fell by 120 bytes in ordinary operation
but rose by 184 bytes under forced collection. With GCC the forced peak
rose by 1,000 bytes. Measuring only at the provider would miss the
additional stack used during collection in the adapter.


Boundary accounting
-------------------

Thirteen of the [fifteen operations](./PROTOCOL.md#boundary-and-limits)
leave handwritten C on the selected path. The private module specifies the
two conversions (4 and 9). Its generated entry supplies missing defaults,
roots and abrupt exits (2, 3, 5, 7, 8 and 10). The adapter extracts both
numbers, calls the provider, boxes the result and returns a normal
completion (6, 11 and 13–15). The provider itself stays unchanged.

C retains the vector check and operation selection (1 and 12) and adds a
call to the private entry. Counting the test composer's asset substitution
and its two registrations as well gives six handwritten operations.
No new native helper was needed. The generated entry and adapter measured
8,694 and 4,740 bytes respectively with the Node.js host. This counts
source work only. The entry still allocates roots, an environment, a
function and parameter cells at run time.


Reopening
---------

Require a reviewed path that accounts for actual frames and live roots
while preserving successful calls at the ceiling and the first diagnostic
when both limits apply. Recheck every matched callback and terminal peak.
Routing the hard cases back through the old body would retain the
handwritten work. A new lowering is a Type 3 prerequisite.

The resource failure stopped qualification. The full compatibility
matrix, Deno host, native macOS, static musl cross-link, archive identity,
separate user link, provider provenance across targets, linked
size and cost comparisons and full gates remain unverified.
No timing samples were taken on the shared workstation.
