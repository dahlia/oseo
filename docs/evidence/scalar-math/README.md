Stage 1 gate result
===================

`Math.clz32()` and `Math.imul()` run in the TypeScript subset, enter through a
scalar lowering, call `oseo_internal_number_to_uint32()` through a generated
adapter, and meet every frozen limit that `linux-x86_64-gnu` can judge without
an exclusive host. `Math.round()` and `Math.sign()` moved with them, because the
[`math-scalar` unit](../runtime-type2/UNITS.md#math-scalar) is judged whole, but
their bodies call no provider.

This attempt did not open a preview. The [adoption record](./adoption/README.md)
covers the later passes on timing, native execution on `macos-aarch64`, and the
full gates. The bodies became the default on the integration branch. The
[first macOS stack comparison](./adoption/MACOS-STACK.md#result) failed
`peak-stack`. The maintainer approved a
[second attempt](./adoption/MACOS-SECOND.md#result) on 2027-01-02. It passed
with Zig stack limits inside the executable and at every library entry.
Those limits do not bound stack use inside the libraries. Clang kept the
whole-dispatch limit.

The [screen](./SCREEN.md) and the [protocol](./PROTOCOL.md) were committed at
`a511ab52`, before the candidate was written. The candidate is `b42b4029`. It
was judged on its first run, and nothing in its generated C changed afterwards.


Decision
--------

| Criterion        | Result on `linux-x86_64-gnu`                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `half-moves`     | Pass. Operations 5 to 12 move, eight against a minimum of seven. The generator makes 9 and 12.      |
| `total-falls`    | Pass. Eleven handwritten operations against 13. The selection needed no step that the screen lacks. |
| `slot-ceiling`   | Pass. All 108 lines are identical in each build and collection mode.                                |
| `depth-ceiling`  | Pass, in the same lines.                                                                            |
| `callback-stack` | Pass. All 54 callbacks have the control's displacement in each build and mode.                      |
| `peak-stack`     | Pass. No peak of the 135 dispatches rises.                                                          |
| `frame-account`  | Pass. The body and the provider run at the control's call depth in every dispatch.                  |
| `failure`        | Pass. Each hooked call makes one allocation attempt. Its failure and the repeated call match C.     |
| `behavior`       | Pass in Node.js for the three builds and in Deno for the checked one.                               |
| `memory`         | Pass. Every workload finished in the 8 GiB cgroup without swap.                                     |
| `build`          | Pass, with a static `linux-aarch64-musl` cross-link. That executable was not run.                   |
| `cost`           | Executable size passes. Every ratio is below 1.0011, against 1.01. Timing is open.                  |


Where the margin is thin
------------------------

These are peak displacements in bytes for four of the primitive calls, C first.

| Build          | `round(2.5)` | `sign(-3)` | `clz32(1)` | `imul(-1, 5)` |
| -------------- | -----------: | ---------: | ---------: | ------------: |
| Zig optimized  |    552 / 552 |  552 / 552 |  552 / 552 |     648 / 648 |
| Zig checked    |    648 / 648 |  648 / 648 |  648 / 648 |     648 / 648 |
| GCC sanitizers |    760 / 760 |  760 / 760 |  760 / 760 |     760 / 760 |

The equal peaks say little about the bodies, since the dispatcher and the
operand conversion set them in C too. The provider's entry shows more. In
optimized Zig it moved from 528 to 512 bytes under the unary body and from 528
to 544 under the product body. The product therefore uses 16 bytes more stack
than `math_imul()` did, and the 648-byte peak hides it. For
`Math.clz32(4294967297.5)`, where the numeric body sets the peak, the figure
falls from 568 to 552.

The Zig builds merge the unary entry into `math_unary_value()` and keep
the product entry as a separate function, as they did with `math_imul()`. GCC
merges both into the dispatcher. No attribute forces either choice. Another
compiler version can decide differently, and no ordinary test measures the
stack. When the pinned Zig or the sanitizer's GCC changes, run the last
revision of [*replay.sh*] with the new one.

[*replay.sh*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/replay.sh


Executable size
---------------

| Input            | Zig optimized, C and candidate |  Ratio |
| ---------------- | -----------------------------: | -----: |
| primitive        |          4,595,560 / 4,600,240 | 1.0010 |
| coercion         |          4,569,320 / 4,574,016 | 1.0010 |
| error            |          4,578,880 / 4,583,576 | 1.0010 |
| `math-namespace` |          6,079,352 / 6,084,064 | 1.0008 |

The largest ratio in the checked Zig and GCC builds is lower.


What the lowering gained
------------------------

*tests/scalar-entry/compile.ts* emits a merged form next
to the one that the [earlier trials](../scalar-entry/README.md) used. The
earlier form's output is unchanged. A merged entry is a plain `static` function
with `always_inline` adapters and no `volatile` temporary, so it needs
`-ffp-contract=off`, which both toolchains already pass. A version 2 binding may
return an integer of at most 32 bits that a Number carries. The compiler tracks
bounds on values that it knows to be integers, and a bitwise operator on such a
value becomes a C cast. A wrong bound would be undefined behavior in C, so the
bounds come from literals, provider types, and operators only. Source type
annotations never supply one.

At `40aaf9ff`, *tests/scalar-entry/math/select.ts* routes *runtime\_math.c* to
the bodies for tests and this record. The [adoption](./adoption/README.md)
replaces that selection and moves the compiler to
[*scalar-entry.ts*](../../../packages/cli/tools/scalar-entry.ts).


Replay
------

Replay from `40aaf9ff`, which has the tightened harness. Later revisions
of the scripts judge the [packaged form](./adoption/PROTOCOL.md) instead, and
`ecd4e40a9` is the last that has them. There, *gate.ts* prints the SHA-256
digests of the generated *scalar.h* and the routed *runtime\_math.c*. The first
leaves out the header's stamp line, which covers absolute paths, and the
runtime ABI number in the adapter's name. The C measured first, on `m5-170`,
and the C at `40aaf9ff` both have these digests:

~~~~ text
887f288716d1a0828f3e2255b53c25280392d50a78a48e3233fbb9e43cd83e8b
a0d82e02517b023f5c7db570c11beafa3e93221c9d9980aa3e7ff72ef7b0ee8f
~~~~

The header has 4,445 bytes without its stamp line.

~~~~ sh
(
  set -e
  mise run build
  systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
    mise exec -- bash docs/evidence/scalar-math/replay.sh "$TMPDIR/result"
  source docs/evidence/scalar-math/env.sh
  for build in optimized checked gcc; do
    configure "$build"
    systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
      mise exec -- node docs/evidence/scalar-math/gate.ts \
      "$TMPDIR/gate/$build"
  done
)
~~~~

[*replay.sh*] applies the resource limits.
[*gate.ts*], with [*failures.c*], checks `failure`,
`memory`, `build`, and executable size. It was added after the stack run.

Review tightened the harness after the run. *compare.py* now pairs the
provider's entries in order instead of taking their maximum, and *measure.py*
also watches `math_call()`. *compare.py* also counts the observations of every
body that the compiler kept as a separate function. The rows of both runs pass
the stricter comparison, and none of the six executables has a separate
`math_call()`, so the run was not repeated. The three runs of each executable
gave the same displacements and call depths.

After a merge that moved the runtime ABI to `m5-171`, both selections were
built and measured again at `a771c3c5`. Every compared figure is the same as in
the first run. This checks the merged runtime. It is not a second attempt,
because the candidate's C differs only in the ABI number. *gate.ts* was
tightened after that, and it passes in the three builds at `40aaf9ff`.

The first drafts of *failures.c* set the wrong attempt number, because
`oseo_context_fail_allocation_at()` restarts the count. Their output was
discarded. The driver was corrected without a change to the candidate.

[*gate.ts*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/gate.ts
[*failures.c*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/failures.c


What was open after this attempt
--------------------------------

 -  Behavior, callback stack, and peak stack on `macos-aarch64`. The observer is
    specific to Linux on x86-64, so that host needs another one.
 -  The call, cold-build, and warm-build timing limits, on an exclusive host. No
    timing was taken here.
 -  `mise run test` and `mise run test:property:extended`, which the coordinator
    schedules.
 -  Adoption. If those pass, the bodies still need a place in the runtime
    package and its build before they can replace the C helpers. That change
    needs its own protocol run, because it changes what the compiler sees.
