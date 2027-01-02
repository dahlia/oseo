Math-scalar adoption record
===========================

The packaged [`math-scalar` unit](../../runtime-type2/UNITS.md#math-scalar)
passed the [adoption limits](./PROTOCOL.md) on `linux-x86_64-gnu`, including
the [timing limits](#timing) on an exclusive host. The default runtime on the
integration branch has used the TypeScript bodies since ABI `m5-172`.

The [first macOS stack comparison](./MACOS-STACK.md#result) failed
`peak-stack`. The maintainer approved a
[second attempt](./MACOS-SECOND.md#result) on 2027-01-02. It passed.
All Zig executable peaks and library entry displacements matched C.
Whole peaks in Zig still rose in 17 pairs and fell in 13. The second rule
does not bound library stack use in Zig. Clang kept the whole-dispatch
limit. That closed the [preview gate](../PROTOCOL.md#what-stays-open), and the
C control [left the tree](#what-adoption-removed).

The unit's tests passed on `macos-aarch64` in `checked` and `optimized` builds
and with the host C sanitizers, in
[CI run 52880360982](../../ffi-rollout/MACOS.md). The full local gate passed at
commits `5130569c7`, `e4047621d`, and `b2810e030`.


What ships
----------

`mise run runtime:math-scalar:update` generates
*runtime\_math\_scalar.generated.h* from the two bodies and the declaration in
*packages/runtime-c/runtime-src/*, and `check:math-scalar` compares the
checked-in bytes. The header's tokens equal those of the attempt's *scalar.h*,
apart from the stamp and the adapter's name. *runtime\_math.c* equals the
attempt's routed file, apart from the included name.

| Judged file                         |  Bytes | SHA-256                                                            |
| ----------------------------------- | -----: | ------------------------------------------------------------------ |
| *runtime\_math\_scalar.generated.h* |  5,786 | `fee4f56df28672f8910a7e99163813162a6feb8919c61c7444ebad58171cd9ee` |
| *runtime\_math.c*                   | 30,777 | `548b7ec53f8df164ba4038ab47d141ddfcefa8c09c148fa305a5711a7c015452` |

*runtime\_math.c* had 32,304 bytes before. No other native asset changed.


Result
------

| Criterion                       | Result on `linux-x86_64-gnu`                                  |
| ------------------------------- | ------------------------------------------------------------- |
| `half-moves`, `total-falls`     | 8 of 13 move; 12 handwritten operations remain                |
| `slot-ceiling`, `depth-ceiling` | The 108 limit lines are identical in three builds             |
| `callback-stack`                | 54 and 10 callbacks, none deeper than in C                    |
| `peak-stack`                    | 135 and 94 dispatches, none higher than in C                  |
| `frame-account`                 | No live-call count above C                                    |
| `failure`, `memory`             | Same failures at the same points; no added allocation or root |
| `behavior`                      | Passed in three builds; the unit's tests also pass in Deno    |
| `build`                         | Passed in three builds, with the `linux-aarch64-musl` link    |
| `cost`, executable size         | At most 1.0010 of the control's size                          |
| `cost`, calls and builds        | Passed on the first attempt, on an exclusive host             |

The three builds are Zig optimized, Zig checked, and GCC checked. The resource
figures come from the first run of *replay.sh* against the packaged form, and
none was repeated. The size limit also holds for the four inputs built by the
staged public CLI.

`behavior` covers the Math namespace property with specialization enabled and
disabled, and the unit's own comparison of the host, the default runtime under
both policies, and the C control. At ten times the case budget, the property
files *scalar-entry.property.test.ts* and *m5-math-namespace.property.test.ts*
passed as well. All 31 reviewed test262 entries gave the observations in the
manifest.

Some scripts changed after the freeze. No limit changed, and the resource
scripts, whose first run counts, are as frozen.

 -  *test262.sh* had counted the entries by line and missed the 754 paths that
    the subset wraps, so it asked for the wrong shards and stopped before it
    gave a result.
 -  Review found two checks in *gate.ts* that could not fail: its unprepared
    build used the preparation, and its snapshot check linked a cached archive.
    Both now build from an empty cache. The three builds passed again.
 -  The unit's comparison now also runs the control without specialization.
 -  *time.py* checks which implementation, inputs, and archives a result comes
    from, computes every figure from the raw samples, and judges each limit
    alone. An eligible failure stands even if a repetition passes. No comparison
    had been judged.


Timing
------

[*timing.json.txt*](./timing.json.txt) has every sample. *time.py* compared the
two sides at commit `b276fe185` on 2027-01-01, on an Amazon EC2 `m5zn.metal`
instance with no other workload. It is a bare-metal server with a Xeon Platinum
8252C, and it ran Ubuntu 24.04 with the `performance` clock governor.

| Criterion      | Candidate/C | Limit |
| -------------- | ----------: | ----: |
| Primitive call |      0.9681 |  1.10 |
| Coercion call  |      0.9984 |  1.10 |
| Error call     |      1.0217 |  1.10 |
| Mixed call     |      0.9771 |  1.10 |
| Cold build     |      1.0018 |  1.15 |
| Warm build     |      0.9903 |  1.10 |

The first attempt was eligible, so there was no second one. Every median
absolute deviation was below 0.2% of the median for calls and 0.5% for builds,
and other processes used less than 0.001 CPUs. The four executables were at
most 1.0010 times the control's size, as before.


Replay
------

Replay from `ecd4e40a9`.

~~~~ sh
(
  set -e
  mise run build
  limit="systemd-run --user --scope --quiet -p MemoryMax=8G"
  limit="$limit -p MemorySwapMax=0"
  $limit mise exec -- bash docs/evidence/scalar-math/replay.sh "$TMPDIR/result"
  source docs/evidence/scalar-math/env.sh
  for build in optimized checked gcc; do
    configure "$build"
    $limit mise exec -- node docs/evidence/scalar-math/gate.ts \
      "$TMPDIR/gate/$build"
  done
  configure checked
  mise exec -- docs/evidence/scalar-math/adoption/test262.sh
)
~~~~


Run the timing comparison
-------------------------

The comparison needs a Linux x86-64 host that does nothing else. Stop other
builds, agents, and virtual machines, and keep the power profile and clock
policy fixed during the run. `strace` and `taskset` must be installed.

1.  Check out `ecd4e40a9` with no local changes, and run
    `mise install`.

2.  Check the setup. This command runs every step once, prints only executable
    sizes, and discards the timings:

    ~~~~ sh
    mise exec -- python3 docs/evidence/scalar-math/adoption/time.py --rehearse
    ~~~~

3.  Run the comparison with a new result file outside the checkout:

    ~~~~ sh
    mise exec -- python3 docs/evidence/scalar-math/adoption/time.py \
      "$HOME/math-scalar-timing.json"
    ~~~~

It needs no further input. It waits up to ten minutes for the host to become
idle, repeats a noisy comparison once, and prints one line for each limit and a
verdict. `OSEO_MATH_BENCHMARK_CPU` selects the CPU that runs the calls.

| Exit status | Meaning                                                              |
| ----------: | -------------------------------------------------------------------- |
|           0 | Every limit passed                                                   |
|           1 | A limit failed, so the C helpers return                              |
|           2 | A series stayed noisy; the criterion is unresolved                   |
|           3 | Nothing was measured: the host was busy or a requirement was missing |
|           4 | An error stopped the run                                             |

`time.py --judge docs/evidence/scalar-math/adoption/timing.json.txt` prints the
recorded verdict again. No timing from the shared development host is recorded
here or was used.


What adoption removed
---------------------

`G-STAGE1` closed on 2027-01-02, after the second macOS stack comparison. The
files that existed only for the control then left the tree. Revision
`ecd4e40a9` is the last one that has them:

 -  *control.ts* and *control.c.txt* in *tests/scalar-entry/math/*;
 -  the control's side of *compare.ts*, and the limits test in
    *tests/runtime-scalar-entry.test.ts* that compared with it;
 -  *build.ts*, *replay.sh*, *env.sh*, *measure.py*, *compare.py*, *observe.c*,
    *gate.ts*, and *failures.c* next to the [attempt's record](../README.md),
    and *stage.ts*, *time.py*, *observe-macos.c*, *observer.sh*,
    *stack-test.S*, *peak-sites.h*, *peak-sites.sh*, *boundary.h*,
    *boundary.sh*, *boundary-test.S*, *stubs.sh*, *build-boundary.sh*,
    *run-boundary.py*, *boundary.py*, and *test-boundary.py* here.

Every replay in these records needs that revision or an earlier one that the
record names. No test in the tree now measures the stack or the resource limits
of these four functions against C. To judge another compiler version, build the
last revision with it.

The generator, its check, the comparison with the host under both
specialization policies, and the records stay.
