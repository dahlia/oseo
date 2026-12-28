Second Math scalar trial
========================

Keep the four functions in C. The successor still fails
[`peak-stack`](../runtime-type2/PROTOCOL.md) in optimized Zig on Linux
x86-64. The [operation count](./SCREEN.md), inputs and limits stand.
Operations 5–12 of 13 move. The generated entry attribute, guarded cast
and TypeScript loop add no handwritten C steps to the boundary. The
handwritten count stays at eleven. Only the paired test selects the entry.


What changed
------------

In the [first trial](./README.md), GCC left no separate scalar body
or adapter in the linked executable. The shared dispatcher called
`scalar_floor()` directly. Both dispatchers saved six registers, but
GCC reserved 456 bytes instead of 360 in the candidate. That accounts
for the extra 96 bytes at every callback.

The generated static entry now carries `__attribute__((noinline))` on
the test compilers. The adapter can inline into that entry. The linked
GCC dispatcher now calls `oseo_scalar()` at all four sites and reserves
360 bytes on both sides.

In the original optimized `clz32(1)`, GDB counted 128 calls to
`oseo_internal_number_to_uint32()`. The initial unsigned shift used two
conversions. The 32 tests and 31 shifts each used two more. The very first
conversion already reached 608 bytes at `trunc()`. The loop now converts
once with `x >>> 0`. Each iteration returns if the word is at least 2³¹.
Otherwise doubling stays below 2³² and is exact. The [guard](./DESIGN.md)
for any unsigned shift by literal zero avoids even the initial helper call
for this input. A breakpoint confirmed zero calls in dispatch 40.

The optimized unary path tail-jumps to one shared scalar body. That body
pushes two registers and reserves another 72 bytes before testing the
operation. Even `sign()` pays for that frame. The stack displacement reaches
584 bytes before the call to `scalar_floor()`, 592 at provider entry and
600 at peak. Eliminating loop conversions alone cannot meet 552.


Results
-------

The [paired observations](./stack.txt) give byte counts at instruction
boundaries. Each row starts with a dispatch number and either a callback
index (`cb0` through `cb3`) or `peak`. Read the six C and candidate pairs
in order of checked Zig, optimized Zig and GCC with ASan and UBSan.
Within each build, ordinary collection comes first and forced collection
second. Repeated callbacks retain execution order.

GDB measured 54 callback prefixes per executable, including the original
44 and ten more in the limit matrix. The observer measured 122 peaks per
executable. Dispatches 1–37 cover siblings and coercions, 38–41 are the
four primitive calls and 42–122 come from the 108 limit cases. The other
27 cases hit the depth ceiling before entering the dispatcher.

| Build         | Prefix increases | Peak increases |     Round |      Sign | Leading zeros |   Product |
| ------------- | ---------------: | -------------: | --------: | --------: | ------------: | --------: |
| Zig checked   |                0 |              0 | 648 / 648 | 648 / 648 |     648 / 648 | 648 / 648 |
| Zig optimized |                0 |             30 | 552 / 600 | 552 / 584 |     552 / 584 | 648 / 648 |
| GCC checked   |                0 |              0 | 760 / 760 | 760 / 760 |     760 / 760 | 760 / 760 |

Counts in this first sweep apply separately to both collection modes. The final
four columns give control and candidate peaks for dispatches 38–41. Each
optimized unary operation failed once there and nine times on primitive calls
in the matrix. No sibling or conversion prefix increased.

After switching the observer from volatile counters to lock-free atomic
counters, the ordinary optimized trace showed 31 increases. The additional
peak was 1,744 against 1,576 bytes for `trunc()` at dispatch 36. Three further
paired runs with the same binaries each gave 1,576 on both sides there. Keep
the increase in the record. Its cause remains open. The other 30 failures
repeated.

All 108 rows per build and mode matched, including the value or diagnostic,
frame counters, root chain, activation, constructor scope and realm.
Each of ten successful hook calls made one allocation attempt. The other
98 calls made none. No matrix call collected. The version 1 floor shim
ran 13 times per candidate trace. Its downstream implementation remains
unqualified.

A third attempt would need to separate the unary paths from the product's
stack costs, for example by generating independent scalar functions with
their own native signatures. Recount any new registration or routing
steps before building. Require every prefix and peak to match or improve
in both modes and all three builds. The failure stops further candidate
qualification. Full Math behavior, allocation injection, artifact and
provider checks, sizes, costs, macOS and exclusive-host runs remain open.
This shared machine supplied no decision timings.


Replay
------

Use a private `TMPDIR` on Linux x86-64. The comparison used the tool
versions in the [first report](./README.md) after merging `b02f90c5`.
It requires a non-PIE executable, `nm`, GDB and user-space execution
breakpoints through `perf_event_open()`. The extra translation unit is
identical on both sides. It arms only when given the dispatch address
from the linked executable. A hardware breakpoint starts single-stepping
at entry. The trap handler observes the interrupted stack pointer on a
separate signal stack until the return pops the caller's address. This
includes collection, allocator and provider calls. Red-zone accesses
without stack-pointer movement do not count. GDB independently checks
peaks 38–41 with the observer disabled. Only GDB disables leak detection.

~~~~ sh
mise run build
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 45m bash docs/evidence/scalar-entry/replay.sh
~~~~

The script retains paired sources, logs, binaries, step counts and
observations under the printed directory. It shows differences from the
recorded rows, including any variation at dispatch 36. Compare the dispatcher
and scalar prologues in those binaries with `objdump -d --disassemble=NAME`.
For the conversion count, add `Edge("oseo_internal_number_to_uint32")` beside
the dispatcher breakpoint in a scratch copy of *stack.py*. Count the
corresponding `edge 40` lines. Use revision `69be42cb` for the original probe
and its debugger script.
