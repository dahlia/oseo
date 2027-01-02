Math-scalar stack use on macOS
==============================

Protocol
--------

Compare the packaged `m5-172` bodies at `0602ed663` with the
[adoption control](./PROTOCOL.md#the-control) on one `macos-aarch64` host.
Use Node.js and [*build.ts*], identical emitted user C, and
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
[*compare.py*]. Require complete, repeatable event sequences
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

[*build.ts*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/build.ts
[*compare.py*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/compare.py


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

[*observer.sh*] builds [*observe-macos.c*]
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
[*stack-test.S*] exercises that case, an indirect call, and a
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

[*observer.sh*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/observer.sh
[*observe-macos.c*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/observe-macos.c
[*stack-test.S*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/stack-test.S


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
as the challenger. Apply [*compare.py*] unchanged, with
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

### C against C

**The C control failed against itself in 34 of 45 independent
comparisons.** In the seven combinations that varied in the original C
runs, 34 of 35 comparisons failed. In optimized `mixed`, C sometimes
exceeded itself by 320 bytes, the largest difference in the original
verdict.

This diagnostic followed the verdict. In the original 1,374 pairs, the
candidate had 19 higher peaks and 25 lower peaks. Across three runs of
each binary, the peak varied at 74 points in C and 63 in the candidate.
The following runs used C alone. They cannot establish the cause of any
particular difference between the original two selections. The 19 failed
pairs stand.

Commit `01b9fd036` fixed the method. I collected 270 complete traces on
the same M1 on January 1 and 2, 2027 (KST). All had the original C event
sequence, live counts and output. Thirteen launches produced no rows.
Five stopped with status `113` and eight with `114`. I filled only those
positions. The six executable digests matched before and after collection.

`Varying` counts dispatches with more than one peak value in the new runs.
`Failed` counts independent comparisons with at least one increase.
`Excess` gives the largest increase in bytes in those comparisons.
`Ordered` counts failures when every triple takes both roles against every
other triple in that row.

| Build         | Program | Collection | Runs | Varying | Failed | Excess | Ordered |
| ------------- | ------- | ---------- | ---: | ------: | -----: | -----: | ------: |
| Zig optimized | math    | ordinary   |   30 |      35 |    5/5 |     80 |   90/90 |
| Zig optimized | math    | forced     |   30 |      38 |    5/5 |     80 |   90/90 |
| Zig optimized | mixed   | ordinary   |   30 |      18 |    5/5 |    320 |   89/90 |
| Zig optimized | mixed   | forced     |   30 |      15 |    5/5 |    320 |   88/90 |
| Zig checked   | math    | ordinary   |   30 |      39 |    5/5 |     80 |   90/90 |
| Zig checked   | math    | forced     |   12 |       1 |    0/2 |      0 |    0/12 |
| Zig checked   | mixed   | ordinary   |   30 |      19 |    5/5 |    304 |   90/90 |
| Zig checked   | mixed   | forced     |   30 |       5 |    4/5 |    304 |   61/90 |
| Clang         | math    | ordinary   |   12 |       0 |    0/2 |      0 |    0/12 |
| Clang         | math    | forced     |   12 |       0 |    0/2 |      0 |    0/12 |
| Clang         | mixed   | ordinary   |   12 |       0 |    0/2 |      0 |    0/12 |
| Clang         | mixed   | forced     |   12 |       0 |    0/2 |      0 |    0/12 |

Across all 690 ordered comparisons, 598 failed. The 12 forced runs of
checked `math` illustrate why variation need not cause a failure. Dispatch
56 reached 3,264 bytes in 11 runs and 3,232 in run 7. Each of the four
triples therefore had the same maximum there.

[*macos-control.txt*](./macos-control.txt) records all the peaks. Each
section names the build, program, collection mode and process count.
A dispatch number followed by a single value means every run agreed.
Otherwise its indented lines give all displacements in bytes in run order.

### What the diagnostic observer saw

In every one of the 145 points that varied with logging, the highest peak
was in Apple's allocator or in a system call from it. At 15 of those
points the executable itself set the peak in at least one shallower run.
None of the highest peaks at the 145 points came from a dynamic linker,
memory fill routine, or lock wait.

The separate observer ran 12 times in each of the eight Zig combinations.
The first diagnostic build logged the instruction where execution left
the main image. That can be an import stub. After 48 ordinary traces and
one forced trace, I added a field for the live return address and started
a separate series with the new build. The 96 complete traces reported
here come from that series. Fourteen launches stopped without rows,
eight with status `113` and six with `114`. I repeated only those
incomplete observations. The observer in the original six binaries never
changed.

Both builds used the same C helpers. Apart from the source directory
name, the emitted user C matched the input to each original executable.
Up to six processes ran at once, at most four from either build.
The assignment to triples followed launch numbers, not completion order.

Of 177 dispatches that varied in the original or new C runs, 126 varied
again under the diagnostic observer. Another 19 varied only in that
build. Each point is a dispatch in one build, program
and collection mode. Reproducing variation at a point does not
mean every observed byte count recurred.

| Build         | Program | Collection | Varied in C | Reproduced | Unreproduced | Only with logging |
| ------------- | ------- | ---------- | ----------: | ---------: | -----------: | ----------------: |
| Zig optimized | math    | ordinary   |          39 |         30 |            9 |                 4 |
| Zig optimized | math    | forced     |          39 |         23 |           16 |                 7 |
| Zig optimized | mixed   | ordinary   |          19 |         17 |            2 |                 1 |
| Zig optimized | mixed   | forced     |          15 |         13 |            2 |                 3 |
| Zig checked   | math    | ordinary   |          40 |         25 |           15 |                 2 |
| Zig checked   | math    | forced     |           1 |          0 |            1 |                 0 |
| Zig checked   | mixed   | ordinary   |          19 |         17 |            2 |                 1 |
| Zig checked   | mixed   | forced     |           5 |          1 |            4 |                 1 |

For example, all 12 diagnostic traces of checked `math` with forced collection
put dispatch 56 at 3,264 bytes in `tiny_free_list_remove_ptr()`, called
from `tiny_free_no_lock()` at 3,232 bytes while `collect()` freed memory.
That was also the peak in one run of the original binary. The trace from that
run has no addresses, so we cannot say whether it skipped this call.

At all 916 points the largest displacement while the program counter was
in the main image stayed constant across runs. The same was true of the
sequence of transfers out of that image, including return addresses,
destinations, stack displacements, and the sizes passed to `malloc()`
and `calloc()`. There were 3,768 such transfers per set of eight runs.
At a peak, each matching prefix of return addresses in the executable
had the same saved displacements. Different calls could set the peak
on different runs. These observations cannot rule out a difference in
an intermediate frame away from a peak or a recorded transfer.

[*macos-sites.txt*](./macos-sites.txt) lists every point that varied in
either build of the control. The first column is the dispatch number.
The second is the maximum in the main image. The next 12 entries name the
chains in run order. Each chain starts at the instruction that first set
the maximum and gives each saved return address out to the dispatcher's
caller. Each line gives a displacement in bytes, an image and a symbol.
Offsets after `+` are hexadecimal and relative to the image base or symbol.
`malloc` and `kernel` abbreviate *libsystem\_malloc.dylib* and
*libsystem\_kernel.dylib*. Symbols come from `dladdr()`, so a name can
refer to the nearest symbol rather than a distinct function.

### Where the peak moves

Both Zig builds of `mixed` request 16 bytes for `Math.min()`. In dispatch 22 of
optimized `mixed` with ordinary collection, all 12 diagnostic runs reached
`calloc(2, 8)` at 528 bytes. They all reached `free()` at 512 bytes. The
greatest displacement in the executable was always 544 bytes.

Nine runs peaked at 576 bytes in `nanov2_calloc_type()`. Three peaked at
896 in `nanov2_allocate_from_block()`. The deeper chain in
*libsystem\_malloc.dylib* accounts for the full 320 bytes. The following
table walks out from the deepest instruction. Each row after the first
gives the return address and displacement saved at the call. Offsets are
hexadecimal.

| Bytes | Instruction or return address             |
| ----: | ----------------------------------------- |
|   896 | `nanov2_allocate_from_block+4`            |
|   880 | `nanov2_find_block_and_allocate+45c`      |
|   688 | `nanov2_allocate_outlined+100`            |
|   576 | `nanov2_calloc_type+238`                  |
|   528 | `oseo_roots_allocate+54`                  |
|   480 | `oseo_internal_math_builtin_dispatch+18c` |
|     0 | `call_in_running_realm+26c`               |

In checked `mixed`, the executable itself reached 640 bytes in
`oseo_roots_push()`. That was the overall peak in nine runs of the same
dispatch. The other three reached 944 bytes in the allocator. The
executable still reached 640 bytes in those runs.

The peak can even switch between two allocation sites. Dispatch 3 of
optimized `math` with ordinary collection went through the same conversion
callback in all 12 processes. It called `calloc(33, 8)` from
`oseo_roots_allocate()` at 1,360 bytes, then `malloc(200)` from
`oseo_environment_create()` at 1,424. The executable reached 1,504.

| Runs | Peak bytes | Request that set it | Deepest function                                   |
| ---: | ---------: | ------------------- | -------------------------------------------------- |
|    1 |       1760 | 264 bytes           | `_tiny_check_and_zero_inline_meta_from_freelist()` |
|    5 |       1776 | 200 bytes           | `nanov2_allocate_from_block()`                     |
|    6 |       1840 | 264 bytes           | `mach_vm_map()`                                    |

The loaded allocator's Mach-O version was 715.140.5. In Apple's
[nano allocator][nano], a size class and a CPU-dependent index select a
current block. If the allocator cannot serve the request from that block,
it can [search for another][search]. The [tiny allocator][tiny] can take a
free slot, clear its metadata, or ask for a new region. The last path leads
through `mvm_allocate_pages_plat()` to `mach_vm_map()` in
*libsystem\_kernel.dylib*.

Both the allocation history and CPU schedule can differ between processes.
The chains show which paths ran. They cannot distinguish an empty block
from a change of CPU or establish which earlier allocation or scheduling
decision led to each choice. The Mach observer itself adds a thread and
interrupts the main thread at every instruction.

[nano]: https://github.com/apple-oss-distributions/libmalloc/blob/libmalloc-715.140.5/src/nanov2_malloc.c#L1084-L1120
[search]: https://github.com/apple-oss-distributions/libmalloc/blob/libmalloc-715.140.5/src/nanov2_malloc.c#L2980-L3036
[tiny]: https://github.com/apple-oss-distributions/libmalloc/blob/libmalloc-715.140.5/src/magazine_tiny.c#L2409-L2492

### Replay the diagnostic

The original executables came from `675550cba`. Their SHA-256 digests
are below. Keep those binaries in place for the self-comparison. A rebuild
gives another sample of compiler and linker decisions.

| Executable          | SHA-256                                                            |
| ------------------- | ------------------------------------------------------------------ |
| `checked/c-math`    | `f4ec78f3d505c7744c4a2e0cb31d64af4d03e95ae3d086a0d8783259a5d20ecb` |
| `clang/c-math`      | `fa5e0d455a117ce035dd38a5931d7fc6c52189f7c57ea9d82b290986bbfc057d` |
| `optimized/c-math`  | `9a6ebfc69fc8ddbac7137ca49191ec0ea2a980ab21b7bd6ab1a7aadbe892596d` |
| `checked/c-mixed`   | `2881a21a7ae1ca760e14fb5b788133a083cc608b96f06c2cafeb9867227e646f` |
| `clang/c-mixed`     | `29d2b47f388b2167be2f38476de4c635d4a920c8127186c9ca689cb22a6b18c1` |
| `optimized/c-mixed` | `ddf45bd048668f63cb41539021ceaed3ca29381b3d796817f72b8f3970a6a341` |

From the repository root let `out` name the absolute directory with those
builds. With `root=docs/evidence/scalar-math`, run the following for each
combination in the table. Set `n` to the process count and use new run
labels so the three original observations stay intact.

~~~~ sh
for i in $(seq 1 "$n"); do
  python3 "$root/measure.py" "$out/$build/c-$program" "$gc" "replay-a$i"
done
~~~~

In a fresh directory for each pair of triples, link the three sets of
*.rows*, *.out*, and *.watch* files from the first triple as
`c-PROGRAM-GC-1` through `c-PROGRAM-GC-3` with those extensions. Link
the second triple with the prefix `ts-`. Both sets come from the same C
executable. For the other collection mode give both labels the same first
triple from that mode. Run `python3 "$root/compare.py" "$pair" "$program"`
and count the `peak-stack` failures in the selected mode.

For the separate build, use Bash under `mise exec` with a fresh output
path. Run from the repository root at `42adbb24c` and set `build`,
`program`, and `gc` as before. Build once per program and build type.

~~~~ sh
source "$root/env.sh"
sites=$(mktemp -d)/sites
bash "$root/adoption/peak-sites.sh" "$sites"
configure "$build"
node "$root/build.ts" "$sites" c "$program"
for i in $(seq 1 12); do
  python3 "$root/measure.py" "$sites/c-$program" "$gc" "s$i"
done
~~~~

[*peak-sites.sh*] adds [*peak-sites.h*]
to a private copy of the observer. Each *.watch.paths* file gives the
first instruction to set the peak, its live chain and the transfers from
the main image to other images. Each transfer records the last local
instruction, often an import stub, the live continuation, the destination,
the displacement and, for recognized allocations, the requested sizes.

[*peak-sites.sh*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/peak-sites.sh
[*peak-sites.h*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/peak-sites.h


Second attempt
--------------

The maintainer approved a [second attempt](./MACOS-SECOND.md) on 2027-01-02.
It [passed](./MACOS-SECOND.md#result) under a separate protocol. The first
verdict above stands.
