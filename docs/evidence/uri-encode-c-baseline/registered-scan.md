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
