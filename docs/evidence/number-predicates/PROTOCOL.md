Number predicate migration protocol
===================================

Compare the C control in [*README.md*](./README.md) with a test-only runtime
selection that reaches a private TypeScript entry through
`RuntimeInput.generatedInputs`. Keep the public functions in the existing
realm and dispatch paths. Stage 1 permits the private compiler, intrinsics
and FFI contract on the baseline revision. A change to those facilities
belongs to a separate Type 3 attempt.


Handwritten C boundary
----------------------

Count the following operations in the three C helper bodies, once per
distinct source operation. The shared integer and safe-integer body counts
once. Public registration and existing dispatch, including passing the
existing safe flag, are common to the comparison. Count any new C
declaration, dispatch, argument packing, forwarding, and helper work
required by the candidate against its total. Keep generated C bytes
separate.

1.  Detect a missing finite operand.
2.  Read the first finite operand and check its Number tag.
3.  Extract its double.
4.  Classify the double as finite.
5.  Return a Boolean normal completion from the finite path.
6.  Detect a missing integer operand.
7.  Read the first integer operand and check its Number tag.
8.  Extract its double.
9.  Classify the double as finite.
10. Compare its truncated value with the original double.
11. Select the safe-integer bound when requested.
12. Compare the magnitude with the safe-integer bound.
13. Return a Boolean normal completion from the integer path.
14. Detect a missing NaN operand.
15. Read the first NaN operand and check its Number tag.
16. Extract its double.
17. Classify the double as NaN.
18. Return a Boolean normal completion from the NaN path.

At least nine operations must leave handwritten C, including at least one
taken over by the generator. Total handwritten work at the boundary must
decrease after including the new wiring.


Qualification order
-------------------

Stop at the first failed requirement. Preserve the C selection and record
the failure, its replay and the condition for reopening.

1.  Compare the C and candidate public calls in the resource matrix in
    [*README.md*](./README.md). Match successful values and depth-limit
    failures, including at 65,536 active slots and depth 255.
2.  Compare physical stack at matched compiled callbacks reached by a sibling
    in the Number dispatcher, for example `Number.parseFloat()` coercing
    an object, and bound terminal stack peaks on the predicate paths. Retain
    at least the C control's stack headroom in checked and optimized builds
    and the host C sanitizer lane.
3.  Count moved operations and newly handwritten wiring against the fixed
    inventory.
4.  Compare descriptors, stable per-realm identity, foreign-realm functions
    and constructor errors, missing and extra arguments, and Number edge
    cases. Include objects with throwing conversion hooks, boxed Numbers,
    Symbols, BigInts and replaced public methods.
5.  Repeat the applicable Number evidence lanes, including forced collection
    and specialization policies.
6.  Verify both compiler hosts, Node.js and Deno, on native
    `linux-x86_64-gnu` and `macos-aarch64`, in checked and optimized builds.
7.  Cross-link `linux-aarch64-musl` and inspect the static AArch64 executable.
8.  Compare archive identity, cold and warm reuse, stale preparation
    rejection and standalone linking of one `--emit-c` translation unit.
    Also exercise an unprepared build with reuse disabled and confirm the
    generated entry ran through public dispatch.
9.  Compare linked executable size and measure call and build costs.


Comparison limits
-----------------

Use one exclusive Linux x86-64 host, one pinned logical CPU with idle
hardware siblings, and the same mise toolchain versions for both
selections. Record CPU, kernel, tool versions, affinity and topology. Build
for `linux-x86_64-gnu` using Zig and the optimized configuration with
default specialization, tracing off, and ordinary collection. Timing from
a shared workstation running other jobs is indicative only.

For each predicate, build a separate executable that makes 1,000,001
direct public calls. Alternate the operands by iteration parity and add
one to a printed checksum for each true result. Use `0.5` and `1 / 0` for
`isFinite()`, `-0` and `0.5` for `isInteger()`, the safe bound and the
next larger integer for `isSafeInteger()`, and `0 / 0` and `0` for
`isNaN()`, with the first operand at even iterations. Add a second
workload for each predicate alternating its true Number operand with one
preallocated boxed Number. The checksum is 500,001 in each executable.
Prime each executable once. Collect seven samples per workload and
alternate forward and reverse workload order. Divide elapsed time,
including startup and the checksum loop, by the call count.

Use the primitive finite input for three cold and warm build pairs. Start
each pair with an empty Oseo archive cache and keep Zig and system caches
warm. Use a distinct executable path for each build and verify a warm
archive hit with the same path, inode, modification time and content
digest. Measure executable size as linked, in each workload.

Use the same limits as the [URI protocol](../uri-encode-c-baseline/PROTOCOL.md).
Apply each candidate/C ratio independently.

| Metric                       | Maximum ratio |
| ---------------------------- | ------------: |
| Median elapsed time per call |          1.10 |
| Median cold build wall time  |          1.15 |
| Median warm build wall time  |          1.10 |
| Linked bytes per executable  |          1.01 |

Require median absolute deviation of at most 5% of the median for call
samples and 10% for builds. If a series exceeds its limit, retain its
samples and repeat both selections on the exclusive host. Persistent
noise leaves that comparison open. Use each complete eligible series.
