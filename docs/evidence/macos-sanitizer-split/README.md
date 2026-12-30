macOS native sanitizer split
============================

The `host C sanitizers (macOS, native)` job ran the runtime fixtures and all
500 native fixtures with their three scenarios in one hosted `macos-15` job.
Candidate run 41191483370 attempt 1 cancelled it at 75.5 minutes; attempt 2
of the same commit passed in 58.9. The maintainer's 2026-11-01 decision
*~/.local/state/oseo-m5c/decisions/macos-native-sanitizer-timeout-20261101.md*,
item 2, splits the job into file shards. Every shard is required by the
`native` aggregate and the shards cover the whole input set. A separate change
raises the native suite's timeout to 90 minutes; the split keeps one matrix
row per job, so a per-row `timeout` composes with it.


Shards
------

`node tests/native.ts --shard INDEX/TOTAL` already partitions the Linux
sanitizer job. It runs the common prelude in every shard, assigns fixture
*i* to shard `i % TOTAL + 1`, and assigns scenario *s* the same way. Those
positions partition the fixture list and the three scenarios, so the shards
of one total cover the suite exactly once. The runtime fixtures do not shard
and run only in the first shard, as on Linux.

`mise run test:sanitizer:native --shard 7/100` ran on the macOS 27 AArch64
Mac mini with `OSEO_HOST_CC=clang` and reported 5 of 500 native fixtures
matching on `macos-aarch64`. That confirms the flag on the macOS sanitizer
toolchain. The hosted `macos-15` runner first executes the flag in the
candidate CI run that carries this change.


Costs
-----

The `native progress` lines of four hosted logs give each fixture's and
scenario's duration: main runs 41201259627 (`999f3416`) and 41212096408
(`4e4d8a4a`), and run 41191483370 attempts 1 and 2 (`216503f8`). Attempt 1
was cancelled and is excluded. These are derived from summed step durations,
not measured shard walls.

| Run                  | Prelude | Fixtures | Scenarios     | Two shards  | Three shards    |
| -------------------- | ------: | -------: | ------------- | ----------- | --------------- |
| 41201259627          |    23 s |  2,452 s | 52, 214, 51 s | 1,400 1,415 | 967 1,070 802   |
| 41212096408          |    36 s |  2,758 s | 60, 263, 65 s | 1,573 1,646 | 1,101 1,237 917 |
| 41191483370 (att. 2) |    31 s |  2,542 s | 70, 279, 74 s | 1,499 1,527 | 1,027 1,176 854 |

The runtime step took 6.43, 7.48 and 7.75 minutes in those three runs. With
the generator's 60-second setup, a 6-second preflight, the 449-second runtime
median and the per-shard medians, the two shards cost 2,014 and 1,593
seconds. The replaced 2,337-second entry was stale: the same three runs
measured the unsplit job at 54.05, 61.72 and 58.92 minutes. At the slowest
measured runner, 1.38 times attempt 2, the first shard would take about 46
minutes.

Two shards were chosen over three. Three shards lower the first job to about
1,540 seconds, but the extra job costs another setup and preflight on a lane
that already has an hour of margin under either limit.


Placement
---------

A hosted lane that holds a sanitizer job reserves itself for that job, because
a lane that follows one inherits its spread (U41, U42). At this change's
commit `5bfef8748`, with two Mac lanes, a reserved lane per native shard
would have raised the modeled makespan from 111.9 to 125.9 minutes: the third
reservation leaves only two hosted lanes for the hosted-only Node.js shards
and the Mac-eligible overflow. The generator therefore reserves one hosted
lane per sanitizer suite. Both native shards chain on that lane, the property
suite keeps its own, and no other job joins either. The modeled makespan
stayed at 111.9 minutes, and the account's five hosted slots carry the same
two sanitizer reservations as before.

The chained lane ends at 3,607 seconds, about one extra setup and preflight
above the unsplit job's measured median. At `5bfef8748`, with six Mac lanes
and with the rented pair, it was the hosted floor of the model. Without Mac
lanes the reservation does not apply and the LPT partition places each shard
like any other job.

At `a0cd901d` the native lane no longer sets the hosted floor. The dedicated
RegExp literal sanitizer job chains on the property lane, which ends at 4,264
seconds and sets the modeled maximum at 71.1 minutes with six or the eight
configured Mac lanes. The native lane still ends at 3,607 seconds.
[*Exhaustive RegExp literal evidence*](../regexp-literal-exhaustive/README.md)
gives the maxima for other lane counts and the command that computes them.

The `native` aggregate requires both native shards. The property suite keeps
its existing standing; this decision covers the native suite only.


Separate runtime shards
-----------------------

Run [52624984845] at `4dad95db` cancelled Linux native shard 1 at its
45-minute limit. The runtime step used 38.1 minutes, up from 12.6 minutes in
main run [52007093967]. It left about six minutes for the native fixtures.
The other two native shards took 22 to 25 minutes. The growth came from
the serial runtime tests, including the composed FFI fixtures.

The two runtime jobs on each host now cover all `tests/runtime-*.test.ts`
files, the composed private FFI case, and all of *tests/user-ffi-root.test.ts*.
Both hosts use the same partition. The runtime runner assigns the heaviest
file to the shard with the lowest total so far and keeps one Node.js worker
for the runtime files in each shard. It discovers new files and weights
each at 180 seconds until CI records its cost. Each job retains its
instrumentation preflight. The Linux GCC preflight stays on native shard 1.
The release and native aggregates require all runtime jobs.

The Linux runtime weights in *tools/sanitizer-runtime-shard.ts* come from the
first run's Linux sanitizer log. Each is the sum of the file's top-level
test durations rounded up to a second. The 42 files produce shard sums
of 1,142 seconds each, about 19 minutes before setup and preflight. The
Linux limit stays at 45 minutes. To replay either shard, run
`mise run test:sanitizer:runtime --shard INDEX/2` with the same host
compiler and runner image.

On macOS the runtime jobs chain on the hosted native sanitizer lane. The
property jobs retain their separate lane. The native shard entries lose the
449-second runtime allowance from shard 1, and the generator rounds the
resulting 1,565- and 1,593-second entries up to 1,600 seconds. It budgets
1,500 seconds per runtime shard for placement. This allowance has no
matching-host timing yet. The existing 90-minute limit applies to each job
on the native sanitizer lane. The five hosted lanes still carry every
hosted job.

The first run establishes the Linux timeout and gives one observation of
the pre-split runtime step. Hosted CI still needs to measure the new job
walls on both hosts and confirm that every job finishes within its existing
limit.

The [original macOS job] finished in 53.7 minutes in the same run.
Its runtime step took 23.1 minutes and its native step took 28.7 minutes.
Applying the Linux partition to that job's individual runtime test sums
gives 663 and 679 seconds. This is one observation from the old jobs.
It excludes each new job's setup and instrumentation preflight. The
generator keeps the planning allowances until the split jobs have hosted
measurements.

[original macOS job]: https://github.com/dahlia/oseo/actions/runs/52624984845/job/162849286989
[52007093967]: https://github.com/dahlia/oseo/actions/runs/52007093967
[52624984845]: https://github.com/dahlia/oseo/actions/runs/52624984845
