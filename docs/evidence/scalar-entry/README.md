Scalar entry results
====================

Keep the C implementation. The [third proposal](./THIRD.md) leaves
16 handwritten operations against a limit below 13. The
[second trial](./SUCCESSOR.md) still
exceeds the optimized stack limit. The results below describe the first
trial at `69be42cb`. Use that revision for its replay.

The [first four-function trial](./SCREEN.md) failed
both physical stack criteria on Linux x86-64. Do not open either preview.
The [prototype](./DESIGN.md) closes the logical frame gap in private
fixtures. It changes no production compiler, ABI, registry or runtime asset.

The control is `02d6880e`. The candidate replaces exactly four static
helpers and their call sites in a private runtime snapshot. Its generated
header occupies 3,536 bytes including the version and input digest. The
operation count is unchanged from the screen. A breakpoint at the bundled
`scalar_floor()` fired on dispatches 29 and 38 in each candidate executable.
The generated adapter is its only caller. The shared library or compiler
implementation of the underlying floor operation remains unqualified.


Resource decision
-----------------

The [power protocol](../pow-ffi/PROTOCOL.md) supplies the depth and slot
matrix and sibling order. The [stage protocol](../runtime-type2/PROTOCOL.md)
requires no increase at any matched callback or peak. These are differences
in stack-pointer position at instruction boundaries, in bytes. They exclude
red-zone accesses that leave the pointer unchanged. Each cell gives C and
candidate values in that order. Ordinary and forced collection agreed.

| Build                           | First callback, `abs()` | `round(2.5)` peak | `sign(-3)` peak | `clz32(1)` peak | `imul(-1, 5)` peak |
| ------------------------------- | ----------------------: | ----------------: | --------------: | --------------: | -----------------: |
| Zig checked                     |             1696 / 1696 |         648 / 648 |       648 / 648 |       648 / 648 |          648 / 648 |
| Zig optimized                   |             1248 / 1248 |         552 / 552 |       552 / 552 |       552 / 608 |          648 / 648 |
| GCC checked with ASan and UBSan |             2928 / 3024 |         760 / 856 |       760 / 856 |       760 / 856 |          760 / 856 |

All 44 callback prefixes matched in each Zig build. GCC added 96 bytes at
every callback, including siblings and iterator operations. The debugger
stepped each of the four final primitive calls from the first instruction
of the Math dispatcher through its return, including provider calls.
The 56-byte increase for optimized `clz32()` fails even though the maximum
across all four optimized dispatches stayed at 648. The earlier sibling
dispatches have callback observations only.

For each build and collection mode, all 108 public rows matched, including
results, diagnostics and restoration of depth, slots, roots, activation,
constructor scope and realm. Each function had primitive and compiled
conversion cases. The binary function had an additional second-operand
hook. Primitive calls through depth 255 succeeded even at 65,536 active
slots. Hooks with one or zero slots free hit the frame budget through
depth 254. At 255 they hit call depth first. At 256 all calls hit call
depth. Each successful hook row made one allocation attempt, the other
rows made none and no row collected inside the measured call.

Reopen after a successor matches or lowers every callback prefix and
per-dispatch peak in all three builds. Check the generated conversions
inside the leading-zero loop and the layout of the shared GCC dispatcher.
Keep both limits. The failure stops further qualification. Full public
behavior, other dispatch peaks, allocation failures, candidate build
qualification, macOS execution and exclusive-host costs remain open.
This shared host supplied no timing evidence.


Replay
------

Run from the repository root with a private `TMPDIR`. The Linux comparison
used Node.js 24.22.3, Zig 0.17.1, GCC 16.2.1 and GDB 18.1. The replay
keeps the executables, exact user C, rows and debugger logs in the printed
directory. Only debugger runs disable leak detection. The expected stack
diffs are observations, so the script proceeds through all three builds.

~~~~ sh
mise run build
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 12m bash docs/evidence/scalar-entry/replay.sh
~~~~

The independent prototype tests exercise the generated entry directly
up to depth 256 with no charged slots, allocations or collections. A
Boolean reaches generic C exponentiation and leaves the scalar call count
at zero. The fixture passes a native double even when the source calls it
a Boolean. It checks changed inputs and the virtual import identity. The
musl test links the same native caller and inspects a static AArch64 ELF
containing `scalar_probe()`. It does not execute that target.

The first property compared arithmetic and bitwise operations with their
generic C originals. The second trial adds comparisons and Boolean cases.
Each host supplies a second oracle, restricted for exponentiation to cases
with a specified exact result. Use the same test sources for Node.js and
Deno 2.9.8. Set `OSEO_NATIVE_BUILD_CONFIG=optimized` to repeat the native
tests in optimized builds. For checked GCC set `OSEO_NATIVE_TOOLCHAIN=host-cc`
and `OSEO_HOST_CC=gcc` with the build configuration unset.

~~~~ sh
set -- tests/scalar-entry.test.ts tests/runtime-scalar-entry.test.ts \
  tests/property/scalar-entry.property.test.ts
mise exec -- node --test --test-concurrency=1 "$@"
mise exec -- deno test -A "$@"
~~~~
