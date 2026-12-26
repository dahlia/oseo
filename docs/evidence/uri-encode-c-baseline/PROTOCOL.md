URI Encode C baseline protocol
==============================

Use this protocol to compare a proposed migration of the Encode unit with
the C implementation at the revision recorded in the
[results](./README.md). The unit is Encode (ECMA-262 19.2.6.5) reached
through its two public entry points, `encodeURI()` and
`encodeURIComponent()`, together with the single `ToString` conversion each
performs first. Decode, `escape()` and `unescape()` share the dispatcher in
*runtime\_uri.c* but are separate units.

This is the smallest complete unit in the URI family. Both public functions
call Encode, and `encodeURI()` additionally leaves the eleven reserved units
unescaped. Encode throws one error, a `URIError` for an unpaired surrogate,
and needs no lookup tables beyond two short ASCII sets. Including Decode
would add hexadecimal parsing, the preserved-escape rule and seven UTF-8
failure paths without testing a different prerequisite.

The benchmark makes public calls in optimized Oseo executables. The
compatibility requirements also cover checked builds, the available
sanitizer lane and native execution on `linux-x86_64-gnu` and
`macos-aarch64`. `linux-aarch64-musl` is a cross-link target.


Comparison limits
-----------------

Freeze these limits before collecting timing samples. Compare the candidate
and C on the same host in one exclusive slot. Rerun the C revision with these
inputs for that comparison. Divide each candidate timing median by the C
median, and each candidate executable's bytes by the C executable's bytes
for the same input. Apply each limit independently.

| Metric                                             | Maximum candidate/C ratio |
| -------------------------------------------------- | ------------------------: |
| Median primitive elapsed nanoseconds per call      |                      1.10 |
| Median coercion elapsed nanoseconds per call       |                      1.10 |
| Median 3,584-unit elapsed nanoseconds per call     |                      1.10 |
| Median unpaired-surrogate elapsed nanoseconds/call |                      1.10 |
| Median cold archive build wall time                |                      1.15 |
| Median warm archive build wall time                |                      1.10 |
| Executable bytes for each input                    |                      1.01 |

These match the [`Math.atan2()` limits](../atan2-c-baseline/PROTOCOL.md)
and add two workloads. The long input catches per-unit cost that a short
string hides, including any growth that is not linear in the output length.
The error input measures the realm `URIError` path.

Check the raw timing samples before applying a limit. For each series, the
median absolute deviation must be at most 5% of the median for calls and
10% for builds. If a series exceeds that limit, repeat the full C and
candidate runs in an exclusive slot and retain the noisy samples. A repeated
noisy series leaves that criterion unresolved. Use the median of each
complete, eligible series, with no trimming.

For the migration to qualify, compatibility and build checks must pass.
At least ten of the twenty numbered operations below must move out of
handwritten C, including at least one operation taken over by the generator.
The candidate must have fewer than twenty handwritten operations at the
measured boundary after counting any new native helpers and dispatch work.
Count the same unit of work even when it is split across files or combined in
one expression. Record generated C bytes separately.


Handwritten C boundary
----------------------

The realm creates each function from the URI function table with its name
and length `1`, and the global object binds it as a writable,
non-enumerable, configurable property. The generic call code selects
`oseo_internal_uri_builtin_dispatch()`, which validates the code ID, rejects
construction with a realm `TypeError` and maps the code to an operation.
That routing and registration are shared with Decode and the Annex B pair
and stay outside the twenty body operations. Count new candidate-specific
routing or helper operations against the candidate.

The body inventory includes the work `uri_call()` does on behalf of Encode.
A migration can remove an explicit conversion or root operation from this
boundary while the shared runtime primitive continues to serve other
callers.

1.  Validate the argument vector when the count is positive.
2.  Read operand zero, substituting `undefined` when it is missing.
3.  Push and pop the root frame that keeps the operand and its string live.
4.  Convert the operand through the runtime's `ToString` implementation.
5.  Propagate an abrupt completion from that conversion.
6.  Select Encode and whether reserved units are escaped from the operation.
7.  Initialize and release the host-memory string builder.
8.  Read the converted string's length and each UTF-16 code unit directly.
9.  Test a unit against the ASCII letters, digits, `_` and the marks
    `-.!~*'()`.
10. Test a unit against the reserved units `;/?:@&=+$,#` for `encodeURI()`.
11. Append an unescaped unit to the builder.
12. Combine a high surrogate and the low surrogate after it into one code
    point.
13. Detect a surrogate that is not part of a pair.
14. Create and throw the realm's `URIError` for that surrogate.
15. Transform the code point into one to four UTF-8 octets.
16. Format each octet as `%` and two uppercase hexadecimal digits.
17. Append each escape to the builder.
18. Propagate a builder allocation or length failure.
19. Allocate the result String from the builder's units.
20. Return the String as a normal completion.

The implementation and ownership rules are documented in
[*runtime\_uri.c*](../../../packages/runtime-c/native/runtime_uri.c) and
[*Runtime components*](../../runtime-components.md). Run the lanes in the
[URI evidence record](../../language-profile-m5/families/uri-handling-functions.yaml)
and the [baseline test](../../../tests/uri-encode-baseline.test.ts) when
comparing implementations.


Compatibility requirements
--------------------------

The baseline test records behavior the family fixture leaves implicit. The
conversion uses the string hint, so an object's `toString()` wins over its
`valueOf()`. Replacing `String.prototype.charCodeAt`,
`String.prototype.codePointAt`, the global `String` or the global `URIError`
changes no result. An unpaired surrogate still throws an instance of the
called function's realm `%URIError%`. A function from another realm throws that
realm's errors. With the active native frame counter at its 65,536-slot
maximum, both C functions still return the encoded primitive operand,
because they convert it without charging a callable frame.


Measurement procedure
---------------------

Use one Linux x86-64 host for the full C and candidate pair, including the
archive builds. A workstation or a non-burstable cloud instance is suitable.
Record the CPU model, kernel, CPU affinity and sibling topology, and the
instance type for a cloud run. Compare measurements within that environment.
Use explicit target `linux-x86_64-gnu`, Node.js `v24.22.3` and Zig `0.17.1`
from the repository's mise environment. Use `--build-config optimized` and
the default specialization policy. Zig uses C11 and `-O2`, disables both
sanitizer insertion and floating-point contraction, and links against the
Oseo runtime archive for that target. Keep tracing and forced collection off.

Build the CLI before entering the measurement window. From the repository
root, run the following commands. When collecting a candidate, use the same
inputs, runner and recorded tool versions. Keep the JSON from both runs.

~~~~ sh
mise run build
mise exec -- python3 docs/evidence/uri-encode-c-baseline/measure.py \
  > results.json
~~~~

The runner follows the `Math.atan2()` procedure. It uses a temporary
directory for build outputs and both Zig caches and primes Zig's target
toolchain by linking a trivial C program. Each of three primitive build
pairs starts with a new Oseo archive cache. With the same cache, the warm
build links to a new output path. A Linux inotify watch on the private cache
archive must observe an open during the timed build. The runner installs the
watch before timing starts and reads its events after the child exits.
The archive name, inode, modification time and SHA-256 must survive the
warm build. The cold sample includes runtime
archive construction and publication. Zig caches and operating system caches
can be warm in either case.

The last pair supplies the primitive executable and the archive for the
coercion, long and error executables, which are built outside the timed
samples. The runner traces each of those builds with `strace` and requires
one `zig cc` invocation that takes the reused archive as a link input. Size
is the file length in bytes as linked, with no post-link processing.

Run each executable once before recording samples. Then collect seven
wall-clock samples for each workload, running the four workloads in
protocol order and in reverse order on alternate rounds. Pin every run to
the same available logical CPU and keep it and any exposed hardware thread
siblings free of other test or build activity. Set `OSEO_URI_BENCHMARK_CPU`
to select that CPU. The standalone driver defaults to the lowest available
CPU. Reserve the host for the full measurement window so the archive builds
also run without other repository gates.

The samples include startup, the loop and its checksum. Divide each median
by the workload's call count. The primitive and coercion workloads make
1,000,001 calls that alternate `encodeURI()` and `encodeURIComponent()` on a
17-unit string with unreserved, reserved and space units and code points
that encode to two, three and four UTF-8 octets. The coercion operand is one
object allocated before the loop. The long workload makes 10,001
`encodeURIComponent()` calls on a 3,584-unit string. The error workload makes
500,001 calls on a string ending in an unpaired high surrogate and catches each
`URIError`.
