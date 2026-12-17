Registered URI scan decision
============================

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
