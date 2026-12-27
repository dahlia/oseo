Registered URI scan decision
============================

This record follows the candidates through stack and cost qualification.
The [shipped scan](./shipped-implementation.md) records the final
asset, validation, comparison, and revert.

The registered scan candidate in
`fa9c6b299d3f3eb2f7f6870fbebd0b88784b331a` stays on its review branch.
In the checked Linux x86-64 GNU build with GCC 16.2.1 and ASan/UBSan,
the selected scan increases live stack by 240 bytes at a compiled
`encodeURIComponent()` conversion callback.

The control and selected executables use identical user C and matching
toolchain flags. With collection forced at every safepoint, the
dispatcher-to-ToString prefix is 640 bytes for C and 880 bytes for the
selected scan. At the first instruction of the compiled
`Symbol.toPrimitive` method, the prefixes are 2,448 and 2,688 bytes.
The GCC dispatcher prologues account for the difference. Both
executables produce the expected string and exit successfully.

Build the following source under both runtime selections at the review
revision with the checked host C toolchain.

~~~~ js
const argument = {
  [Symbol.toPrimitive](hint) {
    if (hint !== "string") throw new Error("coercion hint");
    return "a b";
  },
};
if (encodeURIComponent(argument) !== "a%20b") {
  throw new Error("encodeURIComponent result");
}
~~~~

Set `OSEO_GC_EVERY_SAFEPOINT=1` and break at the first instructions of
`oseo_internal_uri_builtin_dispatch()`, `oseo_internal_value_string()`
and `oseo_function_0()`. Subtract each callee's stack pointer from
the value at dispatcher entry. Under GDB, set
`LSAN_OPTIONS=detect_leaks=0` to allow normal exit under ptrace. The
paired tests outside the debugger ran with the normal sanitizer settings.

The five Linux fixture groups matched with Zig in checked and optimized
builds and with GCC ASan/UBSan. Both runtime selections cross-linked as
static AArch64 Linux musl executables. Their linked dispatchers retain
192 bytes in C and 176 when selected at direct calls in both build
configurations. Full bounds for descendant paths, native macOS
execution and the frozen cost comparison remain unverified.

Keep the C implementation. A successor must preserve the stack available
at the GCC callback entry and meet the stack bounds throughout the full
target matrix before taking cost samples.


Shared-span successor
---------------------

The successor at `878d9928d5694520941e0adc2df2d98e465008c9` reuses
one three-unit array for the generated append operations. In the
GCC 16.2.1 checked build, the scan reaches the original fixture's
compiled conversion callback with 2,368 bytes of live stack, compared
with 2,448 for C. The full call's stack peak was also 80 bytes lower
under ordinary and forced collection. The checked Zig builds matched,
and the optimized scan build used 16 bytes less at the stack peak.

A wider public fixture exposes a different failure. Both executables
completed 78 top-level URI dispatches. With ordinary collection, the
scan build used 3,240 bytes in each of seven dispatches. The C build
used 3,160 bytes in each corresponding dispatch. The first 16
dispatches showed no increase. The largest peak across the entire
fixture fell from 10,960 to 10,880 bytes. The dispatch figures measure
stack-pointer movement from dispatch entry to return and include
nested calls, but exclude accesses to an unadjusted red zone.

Both GCC 16.2.1 executables used the same user C source and the flags
`-O2`, `-fno-omit-frame-pointer`, `-fsanitize=address,undefined`, and
`-fno-sanitize-recover=all`. A replay at dispatch index 21 reproduced
both stack figures with the same `libasan` build. Both builds entered
`realloc()` from the builder's reserve path after a three-unit append.
The C build reused a stack record. The scan build reached
`StackStore::Alloc()` to store a new record. In each of the seven
comparisons, the scan build's allocation stack differed from an earlier
recorded trace only in the return address of the append call. The C loop
has one triplet append site. The selected scan emits separate sites in
its branches.

The C implementation remains the default. A successor must match or
reduce the C build's stack prefixes at conversion callbacks and its
per-dispatch peaks through the allocator. Compare repeated calls with
the same sanitizer settings and call history. Native macOS execution
and cost measurements for this successor remain open.


Staged-triplet successor
------------------------

The successor at `228621d051550239e26d06647369465b5d78fc7a` stages
two uppercase digits per triplet and appends each row through one
generated call site. The compiler admits only pure calculations in
the staging arm and bounds it to four rows. The loop submits the
three-unit spans in source order and returns the first failed append.
It uses the existing builder with no new native helper.

The paired Linux x86-64 Encode tests matched 120 seeded cases under
both specialization policies and collection modes. The failure
comparison matched 52 observations, including 28 injected allocation
failures and 16 failed reservations. In a separate comparison with a
256-unit cap, a supplementary scalar reached the cap on its second
triplet. Both public encoders returned the same realm's `RangeError`
and stopped at the first failed reservation, then released the builder
once. The tests ran with checked Node.js and optimized Deno builds,
under ordinary and forced collection.

For each collection mode, all 78 complete paired dispatches used less
stack-pointer movement with the selected scan in the checked GCC
sanitizer build and the optimized Zig build. The checked and optimized
AArch64 Linux musl and arm64 Mach-O cross-links provide static target
evidence. The Linux full suite passed for the candidate implementation.
The final commit also passes the focused Node.js and Deno regression
for the second-triplet failure.

The macOS AArch64 jobs verified the same candidate tree with qualification
harness `8e1e0a6966a173d83d203bd4c6452fa616399827`. Node.js and Deno both
passed the paired public behavior and resource-limit tests and the
first failed append test in checked and optimized Zig builds. The
runner verified native AArch64 execution before running either host.
[GitHub Actions run 50312379232]
records all four results.

The untimed Linux builds reused the original archives and opened each
warm archive without changing its identity. The candidate executables
were 1,272 to 1,288 bytes smaller than C across the four frozen inputs.
One execution per input and implementation produced the expected
checksum under a 4 GiB cgroup ceiling. The largest observed cgroup
peak was 459,661,312 bytes. The preflight collected no timing samples.

Ten of the twenty boundary operations move, four to generated code.
Ten stay in handwritten C, and the scan adds four handwritten
operations for registration, routing, and cache identity. This counts
14 handwritten operations after the change.

On December 26, 2026, the complete pair ran on one Linux EC2 `c7i.2xlarge`
with an Intel Xeon Platinum 8488C. Native executions used CPU 2 and kept
its sibling, CPU 6, free of competing tests and builds. Both sides used
optimized builds, Node.js 24.22.3 and Zig 0.17.1. All 84 phases completed.
The warm build opened its unchanged archive in each of the six pairs.
The [raw samples](./paired-ec2.json.txt) record the archive and executable
identities, the measured medians, and the candidate/C ratios.

| Metric                        | Candidate/C | Limit |
| ----------------------------- | ----------: | ----: |
| Primitive call                |       0.998 |  1.10 |
| Coercion call                 |       0.998 |  1.10 |
| Long call                     |       0.969 |  1.10 |
| Error call                    |       0.998 |  1.10 |
| Cold build                    |       0.976 |  1.15 |
| Warm build                    |       0.970 |  1.10 |
| Largest executable size ratio |    0.999714 |  1.01 |

The largest median absolute deviation divided by the median was 0.39% for
calls and 3.04% for builds. Both are below the protocol limits. Keep these
cost observations tied to this environment. The candidate qualifies for
integration. Verify the shipped selection, distribution, and revert before
switching the default.

[GitHub Actions run 50312379232]: https://github.com/dahlia/oseo/actions/runs/50312379232
