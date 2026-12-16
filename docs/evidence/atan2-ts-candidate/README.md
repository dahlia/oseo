First `Math.atan2()` migration decision
=======================================

Keep the C implementation of `Math.atan2()`. On December 5, 2026, the
TypeScript candidate changed a successful public call into a resource-limit
error. Compatibility is required by the
[frozen comparison protocol](../atan2-c-baseline/PROTOCOL.md).

The review branch starts at `83fedc60fbae308a3d7f1ca3bfea71c22141194d`.
Its test-only runtime keeps the realm's Math function and constructor
checks. For `atan2`, dispatch enters a private TypeScript function that
applies unary `+` to the ordinate and then the abscissa. It passes both
Numbers to the generated adapter for the installed `atan2` in *math.h*.


Public call at the frame limit
------------------------------

The native driver obtains the current realm's `Math.atan2` property and
calls that function with `(+0, 1)`. It sets the active native frame slot
counter directly to isolate the boundary from recursion and starts each
call at call depth zero. Both counters regain their starting values after
each call.

| Linux x86-64 GNU compiler host and build | Active slots before call | C   | TypeScript |
| ---------------------------------------- | -----------------------: | --- | ---------- |
| Node.js 24.22.3, checked                 |                        0 | +0  | +0         |
| Node.js 24.22.3, checked                 |                   65,536 | +0  | OSEO2001   |
| Deno 2.9.8, optimized                    |                        0 | +0  | +0         |
| Deno 2.9.8, optimized                    |                   65,536 | +0  | OSEO2001   |

Both builds used Zig 0.17.1. The candidate returned a throw completion
with the diagnostic `OSEO2001: Maximum active native frame budget exceeded.`
The generated private entry calls `oseo_frame_enter()` before allocating
roots or converting the first operand. At the ceiling its frame costs
more slots than remain. The C Math body converts these two primitive
Numbers without charging an additional callable frame.

To replay, check out `efcadf90efbe1f2fe6f2b06e495eb5f622ed23df`
on `dahlia/atan2-ts-candidate` and run these commands on the Linux host. The
test passes when it reproduces the mismatch.

~~~~ sh
mise run build
mise exec -- node --test tests/atan2-candidate.test.ts
OSEO_NATIVE_BUILD_CONFIG=optimized \
  mise exec -- deno test -A tests/atan2-candidate.test.ts
~~~~


Other observations
------------------

With collection forced at every safepoint, compiled unary `+` preserved
negative zero, produced NaN for a missing operand, and propagated a thrown
object by identity. A reentrant coercion observed the
`"number"` hint. BigInt and Symbol each produced a `TypeError` with the
converting function's realm prototype, including in cross-realm calls.

Both public calls converted the outer ordinate, the nested ordinate, the
nested abscissa and finally the outer abscissa. They agreed on the nested
negative zero and outer finite result. They also agreed on conversion
exceptions, skipped operands, missing and excess arguments, signed zero,
NaN, infinities, `name`, `length`, function identity, the Math property
descriptor and constructor rejection. The checked Linux executable linked
the private entry, and the dynamic loader bound `atan2@GLIBC_2.2.5` to
`/lib64/libm.so.6`. The registration tests refused `atan` with *math.h*
and `atan2` with either *string.h* or an unrelated header.


Deferred qualification
----------------------

The resource mismatch closed this attempt. Adapter call-count tracing,
the public call-depth ceiling, the full Math evidence and specialization lanes,
sanitizer execution, the remaining compiler-host/build combinations, macOS
arm64 native execution and Linux arm64 musl static cross-link inspection remain
open. The matrix also requires candidate cold and warm archive checks, stale
snapshot and selection refusal, reuse-disabled execution, and separate linking
of one `--emit-c` user unit. The full repository test and extended property
gates were outside the stopped qualification.

No dedicated timing interval began. There are no paired call or build
samples, medians, dispersion figures, executable-size ratios, generated
byte totals or handwritten-operation counts for a cost decision. The
frozen thresholds still apply.

Resume once a separately reviewed implementation preserves the public
result at the frame boundary while accounting for every real native
frame and live root. Replay the boundary test first, then repeat the full
compatibility, target, archive, operation-count and timing comparison.


Statement candidate
-------------------

The statement candidate embeds a generated body in the Math dispatcher
and uses the registered `atan2()` adapter. Its review revision is
`b83a93d6e844184705060c76c2984340c8049cfa` on
`dahlia/atan2-statement-emitter`. Both compiler hosts passed the Linux
x86-64 GNU resource matrix in checked and optimized builds. The statement
body preserves the C result at the slot ceiling and charges zero wrapper
slots. The paired archive tests also passed under both compiler hosts.

In the checked build, the statement candidate increases physical stack use
at the shared Math dispatcher. In matched Linux x86-64 GNU executables built
with Node.js 24.22.3 and Zig 0.17.1, a call to `Math.abs()` coerces an object
through a compiled `valueOf()` method. From dispatcher entry to callback
entry, the C control uses 1,584 bytes of stack and the statement selection
uses 1,600 bytes. Both call chains go through `math_operand()` and
`oseo_internal_to_number()`. The selected dispatcher reserves 16 more
bytes in its prologue, including on this path outside `atan2()`.
`Math.abs(argument)` returns 1 in both executables.

The linked binaries also show larger live stack prefixes at the
`atan2()` provider entry. The C dispatcher calls the provider directly.
In the statement selection, the adapter is still on the stack when it
calls the provider. These figures span the dispatcher entry through the
provider's incoming return slot.

| Linux x86-64 GNU build |  C prefix | Statement prefix |
| ---------------------- | --------: | ---------------: |
| Checked                | 480 bytes |        592 bytes |
| Optimized              | 496 bytes |        576 bytes |

Replay the sibling case with the same source in both runtime selections:

~~~~ js
function valueOfForAbs() {
  return -1;
}
const argument = {valueOf: valueOfForAbs};
if (Math.abs(argument) !== 1) throw new Error("Math.abs result");
~~~~

Build in checked mode at the review revision with `--test262-host` and
`--target linux-x86_64-gnu`. Use the C control and `atan2Statement` from
`tests/atan2-candidate-runtime.ts`. Break at the
first instructions of `oseo_internal_math_builtin_dispatch()` and
`oseo_function_0()` in the linked executables. Subtract the callback's
stack pointer from the dispatcher's entry stack pointer. The linked
prologue and call instructions show the additional allocation.

The checked callback uses 16 additional bytes. The physical admission
rule preserves available stack at matched reentry edges, including those
in sibling Math functions. Keep the C implementation and replay the checked
`Math.abs()` case for any successor. The
[work plan](../../../PLAN-RUNTIME-MIGRATION.md#work-plan) also requires
a bound on terminal peaks with the actual adapter and provider. Native
macOS execution and the
full qualification and cost measurements remain open. No timing samples
were taken for this candidate.
