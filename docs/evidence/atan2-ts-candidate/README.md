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
