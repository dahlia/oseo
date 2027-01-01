Math-scalar stack use on macOS
==============================

Protocol
--------

Compare the packaged `m5-172` bodies at `0602ed663` with the
[adoption control](./PROTOCOL.md#the-control) on one `macos-aarch64` host.
Use Node.js and [*build.ts*](../build.ts), identical emitted user C, and
the repository's Zig `optimized`, Zig `checked`, and host C `checked`
builds. Apple Clang with AddressSanitizer and UndefinedBehaviorSanitizer
takes GCC's place. Keep the native flags, default specialization, and
[adoption inputs](./PROTOCOL.md#criteria). Run each executable in three
fresh processes with ordinary collection and three more with collection at
every safepoint.

| Program                              | Dispatches | Callback entries | Provider entries | Output lines |
| ------------------------------------ | ---------: | ---------------: | ---------------: | -----------: |
| `math` including siblings and limits |        135 |               54 |               52 |          108 |
| `mixed` with eight rounds            |         94 |               10 |               92 |            1 |

Use Mach debug exceptions on the program's main thread. Resolve Mach-O
symbols after removing the leading underscore and applying the executable's
load slide. Break at the first instruction of
`oseo_internal_math_builtin_dispatch()`. Single-step to its return, including
allocator, sanitizer, system library, and provider code. Request eager binding
with `DYLD_BIND_AT_LAUNCH=1` for both programs. Linux uses `LD_BIND_NOW` for
`mixed` alone. Include any lazy resolution that still runs.

Measure bytes from the dispatcher's entry stack pointer to the current one.
Count the dispatcher as one live call. AArch64 `BL`, `BLR`, and authenticated
links write the return address to the link register without pushing the
eight bytes that an x86-64 call pushes. Track each return by its continuation
address and restored stack pointer, starting with the dispatcher's incoming
link. Tail branches add nothing. Record displacement and live calls before
the first instruction of each watched function. Use the compiled callbacks
for `math` and the generated function dispatcher for `mixed`, as on Linux.
The ABI, alignment, inlining, tail calls, system libraries, and sanitizer
implementations can change the figures. Neither observer counts writes
below an unchanged stack pointer or stack on another thread. Instruction
counts are diagnostic. Compare only within one build and collection mode.

Apply [the original criteria](../PROTOCOL.md#criteria) with
[*compare.py*](../compare.py). Require complete, repeatable event sequences
and live counts, matching output, and the restoration checks in
[*limits.c*](../../scalar-entry/limits.c). Take the largest displacement
of the three runs on each side at each point. Pair in execution order.

 -  `callback-stack` compares every callback displacement, siblings included.
 -  `peak-stack` compares the greatest displacement of each dispatch.
 -  `frame-account` compares live calls at the deepest numeric body in each
    dispatch and at each provider entry separately. A merged body belongs
    to its caller.

The candidate must be at most the control in every pair. Reject an
incomplete trace. The first complete comparison stands even on failure.
Keep the implementations, flags, and limits fixed. Check the observer
separately with a program that adds a live call and stack space.


Result
------

The candidate failed `peak-stack` in 19 of 1,374 pairs. Twelve failed in
Zig optimized and seven in Zig checked. All peaks matched with Apple Clang
and sanitizers.

The largest increase came from dispatch 22 (`Math.min()`) in the optimized
mixed program with ordinary collection. The control used 576 bytes in each
run. The candidate used 896, 896, and 576. That is a 320-byte increase under
the rule in commit `a5c5472b5`. Both selections had the same overall maximum
of 1,920 bytes in that comparison.

All 384 callback displacements matched. So did the live counts for 1,374
body comparisons and 864 provider entries. The event order and live counts
on each side repeated across all three runs. All 108 limit lines and the
mixed digest matched in each pair of processes. The restoration checks
passed.

I collected the 72 traces on 2027-01-01 on an Amazon EC2 `mac2.metal`
with an Apple M1 running macOS 15.8.4 (24H326) natively. The
builds used Zig 0.17.1 and Apple Clang 17.0.0 (`clang-1700.6.4.2`, Command Line
Tools, macOS SDK 26.2). The other tools were mise 2026.12.22, pnpm 12.26.0,
Node.js 24.22.3, and Python 3.9.6. The two judged files match the
[adoption digests](./README.md#what-ships).

The table summarizes the maxima over each program. Callback and peak figures
are bytes. Body and provider figures count live calls. A single number
means both maxima were equal. Otherwise the control comes first. The last
column counts individual dispatches where the candidate exceeded C.

| Build         | Input | Collection | Callback | Body | Provider |      Peak | Higher peaks |
| ------------- | ----- | ---------- | -------: | ---: | -------: | --------: | -----------: |
| Zig optimized | math  | ordinary   |     1312 |    2 |        3 | 1920/1856 |            5 |
| Zig optimized | math  | forced     |     1312 |    2 |        3 |      1840 |            3 |
| Zig optimized | mixed | ordinary   |     1232 |    2 |        3 |      1920 |            2 |
| Zig optimized | mixed | forced     |     1232 |    2 |        3 |      1856 |            2 |
| Zig checked   | math  | ordinary   |     1840 |    2 |        3 |      3536 |            2 |
| Zig checked   | math  | forced     |     1840 |    2 |        3 |      3696 |            0 |
| Zig checked   | mixed | ordinary   |     1504 |    2 |        3 |      2912 |            4 |
| Zig checked   | mixed | forced     |     1504 |    2 |        3 |      3104 |            1 |
| Clang         | math  | ordinary   |     3360 |    2 |        3 |      7856 |            0 |
| Clang         | math  | forced     |     3360 |    2 |        3 |      7856 |            0 |
| Clang         | mixed | ordinary   |     2880 |    2 |        3 |      6880 |            0 |
| Clang         | mixed | forced     |     2880 |    2 |        3 |      7184 |            0 |

These are all the failed pairs, grouped by their two peaks in bytes.
Dispatch numbers start at one for each program.

| Build         | Input | Collection | Dispatches |    C | Candidate |
| ------------- | ----- | ---------- | ---------- | ---: | --------: |
| Zig optimized | math  | ordinary   | 3          | 1776 |      1840 |
| Zig optimized | math  | ordinary   | 12, 15     | 1760 |      1776 |
| Zig optimized | math  | ordinary   | 16         | 1760 |      1840 |
| Zig optimized | math  | ordinary   | 20         | 1840 |      1856 |
| Zig optimized | math  | forced     | 6, 74, 98  | 1760 |      1776 |
| Zig optimized | mixed | ordinary   | 22         |  576 |       896 |
| Zig optimized | mixed | ordinary   | 82         | 1776 |      1856 |
| Zig optimized | mixed | forced     | 40, 82     | 1840 |      1856 |
| Zig checked   | math  | ordinary   | 15, 20     | 2944 |      3024 |
| Zig checked   | mixed | ordinary   | 44, 77     |  640 |       944 |
| Zig checked   | mixed | ordinary   | 59, 82     | 2832 |      2912 |
| Zig checked   | mixed | forced     | 8          |  640 |       944 |

[*macos-stack.txt*](./macos-stack.txt) records all 8,244 dispatches.
Each section names the build, program, collection mode, and selection
(`c` for the control, `ts` for the packaged runtime). Each line gives
the dispatch number, symbol, displacement in bytes, and live calls.
Repeated symbols follow execution order. A single displacement means all
three runs agreed. Slashes separate different readings in run order.
The `peak` line ends each dispatch and has no call count.


What the failure means
----------------------

The figures vary even within a single executable. In the optimized mixed
program with ordinary collection, dispatch 89 used 576, 576, and 896 bytes
in C and 576 throughout in the candidate. The traces record the peak of the
whole dispatch, including system libraries. They cannot attribute an increase
to the numeric body.

Entry bytes can also change without an extra live call. For example, in
checked Zig `math`, the provider ran three calls deep on both sides. At
dispatch 11 (`Math.clz32()`), it entered at 512 bytes against 528 in C.
At dispatch 20 (`Math.imul()`), both entries used 560 against 544. The
provider's limit applies to live calls. The per-dispatch peak includes all
of those bytes.

Keep the C control. Reopen the comparison only for a new attempt with its
method fixed in advance. First check how much the same control varies
against itself. The candidate must still pass every pair, including the
siblings. A repeat cannot replace this result.


How the observer counts
-----------------------

[*observer.sh*](./observer.sh) builds [*observe-macos.c*](./observe-macos.c)
with the SDK's Mach exception server. Both executables link the same object.
The main thread takes the traps. A second thread reads its registers, records
events in static storage, and returns the register state unchanged. The main
thread prints the records at process exit.

The observer adds the main image's slide to the addresses from `nm`. A hardware
breakpoint marks dispatch entry. The server clears it before setting
`ARM_DEBUG_STATE64` for single-stepping. A repeated trap at the same PC counts
once and must have the same stack pointer and link register. A link must set
the return address to the next instruction. A return must reach the saved
continuation. Reaching that address with the saved stack pointer also
completes a call without a `RET`. The dispatcher must restore its entry stack
pointer.

An inner `RET` can return with a different stack pointer. During control trials,
Apple's sanitizer runtime called a helper that restored 2,064 bytes of its
caller's frame before returning. The return still consumes exactly one link.
[*stack-test.S*](./stack-test.S) exercises that case, an indirect call, and a
tail branch. A second version adds a 32-byte frame and an authenticated
indirect call. Each of 3,000 dispatches in each version produced these figures.

| Version | Callback bytes | Live calls | Peak bytes |
| ------- | -------------: | ---------: | ---------: |
| Control |             32 |          2 |         96 |
| Worse   |             64 |          3 |        128 |

The first launch stopped during the C control. A longer assembly test had
exposed missing steps when the observer switched directly from a hardware
breakpoint to single-stepping. Clearing the breakpoint first fixed the test.
No candidate stack had been observed. The comparison above uses that fix.

One of the 72 runs stopped with status `113`. The observer saw a step
outside a dispatch at an unexpected address. It wrote no rows and the
program printed nothing. I kept the other 71 traces and ran only the
missing observation again, using the same executable. From the same shell
as in [Replay](#replay), that command was

~~~~ sh
python3 "$root/measure.py" "$out/clang/ts-mixed" ordinary 2
~~~~

Review later found that a gap just after a branch could go undetected. Commits
`4225efbce` and `408562825` also check the exact next PC and require a branch
to leave the stack pointer unchanged. In separate test copies, skipping the
trap at an epilogue helper's entry or skipping a whole call after a
conditional branch now stops the observer with status `114`. The original
traces lack these extra checks. They cannot be applied retrospectively to
the saved rows.

As a cross-check, I rebuilt both selections at `408562825` and ran each
once per collection mode. In the Zig checked control with forced collection,
`math` stopped with status `114` before it produced any rows. I repeated
only that incomplete observation. The 24 complete traces matched the original
event sequences, live counts, and output. The comparison uses only the
original displacements.


Replay
------

Use a native Apple silicon Mac with the Command Line Tools. The measured
revision is `675550cba`. Use `408562825` for the additional branch checks.
From the repository root, choose a fresh directory and run the following.

~~~~ sh
mise install
mise run build
out=$(mktemp -d)
root=docs/evidence/scalar-math
mise exec -- bash "$root/replay.sh" "$out"
~~~~

The script checks the assembly programs before building the two selections.
It compares the emitted user C byte for byte. Each completed observation
writes a watch list, the program's output, and the trace. An incomplete run
stops the script before scoring. Once all 72 traces exist, apply the limits
without rebuilding or executing either selection with these commands.

~~~~ sh
for build in optimized checked clang; do
  for program in math mixed; do
    python3 "$root/compare.py" "$out/$build" "$program"
  done
done
~~~~

To check just the observer, run the following from the repository root.

~~~~ sh
bash docs/evidence/scalar-math/adoption/observer.sh "$(mktemp -d)"
~~~~


Diagnostic after the verdict
----------------------------

### Method

Can the C control meet `peak-stack` against itself? Use only the six
original C executables on the same M1, with the original observer, inputs
and environment. Keep the verdict above. No diagnostic result replaces it.

Run 30 new processes per build, program and collection mode. Use 12 for
each Clang combination and for Zig checked `math` with forced collection.
Those five cases showed no variation in the first three C runs. Number
each process before launch. Keep every complete trace. Log a rejection
and fill only its empty position with the same binary. Require the original
event counts, output, and live calls.

Group consecutive runs into disjoint triples. Pair triple 1 with 2, 3 with
4, and so on. Use the earlier triple as the reference and the later one
as the challenger. Apply [*compare.py*](../compare.py) unchanged, with
C in both roles. A comparison fails if any dispatch's largest displacement
in the second triple exceeds its largest in the first. Report failures per
build, program and mode, the number of varying dispatches, and the largest
increase. Also count failures over all ordered pairs of distinct triples.
Those comparisons reuse data and are not independent.

For each combination where peaks varied in either the original C runs or
the new ones, build a separate copy of the C control with diagnostic
logging. Run at least 12 processes. At the first occurrence of each
dispatch's maximum, save the instruction that set it and the live return
addresses and stack displacements back through the dispatcher. Resolve
images and symbols after observation. Compare the frames in the executable
and in libraries. Report any variation that this separate build cannot
reproduce or explain. It cannot identify the exact path of an earlier run.
