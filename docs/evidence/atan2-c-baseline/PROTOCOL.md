Math.atan2() C baseline protocol
================================

Use this protocol to compare a proposed migration with the C implementation
at `49d925e451c453bc4e9c081c56324299b7a11b6e`. The benchmark makes public
`Math.atan2()` calls in an optimized Oseo executable. The compatibility
requirements also cover checked builds, the available sanitizer lane and
both supported native execution hosts. AArch64 Linux is a cross-link target.


Comparison limits
-----------------

Freeze these limits before collecting timing samples. Compare the candidate
and C on the same host in one exclusive slot. Rerun the C revision with these
inputs for that comparison. Use the C median as the denominator and apply
each limit independently.

| Metric                                              | Maximum candidate/C ratio |
| --------------------------------------------------- | ------------------------: |
| Median primitive elapsed nanoseconds per call       |                      1.10 |
| Median object coercion elapsed nanoseconds per call |                      1.10 |
| Median cold archive build wall time                 |                      1.15 |
| Median warm archive build wall time                 |                      1.10 |
| Executable bytes for each input                     |                      1.01 |

The pilot budgets up to 10% for the extra call boundary and for the ordinary
archive-hit build. It allows 15% on a cache miss, which occurs once per
archive key, and 1% growth in the shipped executables. Check the raw timing
samples before applying a limit. For each series, the median absolute
deviation must be at most 5% of the median for calls and 10% for builds. If a
series exceeds that limit, repeat the full C and candidate runs in an
exclusive slot and retain the noisy samples. A repeated noisy series leaves
that criterion unresolved. Use the median of each complete, eligible series,
with no trimming.

For the migration to qualify, compatibility and build checks must pass.
At least eight of the fifteen numbered operations below must move out of
handwritten C, including at least one operation taken over by the generator.
The candidate must have fewer than fifteen handwritten operations at the
measured boundary after counting any new native helpers and dispatch work.
Count the same unit of work even when it is split across files or combined in
one expression. Record generated C bytes separately.


Handwritten C boundary
----------------------

The realm creates `Math.atan2()` from the shared Math function table with
name `"atan2"` and length `2`. The generic call code selects
`oseo_internal_math_builtin_dispatch()`. The Math dispatcher validates the
function code, rejects construction with a realm `TypeError`, and maps the
code to a Math operation. The existing call machinery keeps the incoming
arguments live across reentry. That routing, argument ownership and function
registration are shared across the Math namespace and stay outside the
fifteen body operations. Count new candidate-specific routing or helper
operations against the candidate.

The body inventory includes work shared with other Math methods where
`math_call()` and `math_operand()` do it on behalf of `Math.atan2()`. For
example, a migration can remove an explicit conversion or root operation from
this boundary while the shared runtime primitive continues to serve other
callers.

1.  Validate the argument vector when the count is positive.
2.  Read operand zero, substituting `undefined` when it is missing.
3.  Push and pop a temporary root around conversion of operand zero.
4.  Convert operand zero through the runtime's `ToNumber` implementation.
5.  Propagate an abrupt completion from conversion of operand zero.
6.  Extract the first C `double` from the converted Number.
7.  Read operand one, substituting `undefined` when it is missing.
8.  Push and pop a temporary root around conversion of operand one.
9.  Convert operand one through the runtime's `ToNumber` implementation.
10. Propagate an abrupt completion from conversion of operand one.
11. Extract the second C `double` from the converted Number.
12. Select the `atan2()` case in the shared Math body.
13. Call the target's `atan2()` with the two C values in argument order.
14. Box the returned `double` as an Oseo Number.
15. Wrap the Number in a normal completion.

The implementation and ownership rules are documented in
[*runtime\_math.c*](../../../packages/runtime-c/native/runtime_math.c) and
[*Runtime components*](../../runtime-components.md). The existing Math
fixture covers name and length, a negative zero result, and a finite
approximation. The Math test262 selection covers descriptor and constructor
behavior and exact special cases. Run the lanes in the
[Math evidence record](../../language-profile-m5/families/math-namespace.yaml)
when comparing implementations.


Measurement procedure
---------------------

Use Linux on the AMD Ryzen 7 7700X baseline host with explicit target
`linux-x86_64-gnu`, Node.js `v24.22.3` and Zig `0.17.1` from the repository's
mise environment. Build with `--build-config optimized` and the default
specialization policy. Zig uses C11 and `-O2`, disables sanitizer insertion
and floating-point contraction, and links against the Oseo runtime archive
for that target. Keep adapter tracing and forced collection off.

Build the CLI before entering the measurement window. From the repository
root, run the following commands. When collecting a candidate, use the same
inputs, runner and recorded tool versions. Keep the JSON from both runs.

~~~~ sh
mise run build
mise exec -- python3 docs/evidence/atan2-c-baseline/measure.py > results.json
~~~~

The script uses a temporary directory for build outputs and both Zig caches.
It primes Zig's target toolchain by linking a trivial C program. Each of the
three primitive build pairs starts with a new Oseo archive cache. With the
same cache, the warm build links to a new output path. The archive name,
inode, modification time and SHA-256 must survive the warm build. The script
measures the wall time of each CLI build, including compiler startup, user
code generation and linking. The cold sample also includes runtime archive
construction and publication. Zig caches and operating system caches can be
warm in either case.

The runtime archive key includes the ordered C and header inputs, runtime
ABI version, target, build configuration, Zig identity, and admitted
environment snapshot. The isolated cache paths can change the key between
pairs. The last pair supplies the primitive executable and the archive for
building the coercion executable outside the timed samples. Trace that
build with `strace` and require one `zig cc` invocation that takes the reused
archive as a link input. Size is the file length in bytes as linked, with
no post-link processing.

Run each executable once before recording samples. Alternate their execution
order and collect seven wall-clock samples for each workload. Pin both to
logical CPU 2 and keep both that CPU and its sibling, CPU 10, free of other
test or build activity. Reserve the host for the full measurement window so
the archive builds also run without other repository gates. The samples
include startup, the loop and its checksum. Divide each median elapsed time
by 1,000,001 calls. The resulting costs represent public calls in their
respective loops, including property access, dispatch and, for the object
case, both `valueOf()` calls. Each loop alternates the ordinate between
`0.75` and `-0.75` with a positive abscissa of `0.75`. The odd count leaves
a checksum near π/4. The coercion workload allocates both operands before the
loop.
