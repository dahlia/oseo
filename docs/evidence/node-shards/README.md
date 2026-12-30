Ordinary Node shard placement
=============================

The ordinary Node.js gate kept every file, case, seed, budget, and interrupt
limit. What changed is which shard runs each file: Linux moved from Node's
positional `--test-shard=INDEX/2` to four weighted shards, and macOS from
four positional shards to six weighted ones. *tools/node-shard.ts* now
assigns files on both hosts by the weights in *tools/node-shard-costs.ts*.
The dedicated macOS Array job and the unsharded Windows job are unchanged.
Later passes moved Linux to [five shards](#fifth-linux-shard) and macOS to
[seven shards](#seventh-macos-shard).


Problem
-------

Run [41228695658] at `9f21b607`, run [41233967056] at `636157ef`, and run
[41238903460] at `8770b2e4` took 41.2, 53.3, and 56.0 minutes for
`test (ubuntu-latest, node, 2/2)`, while shard 1/2 took 30.6 to 37.7. The
macOS shards took 9.3 to 42.7 minutes. Node's positional partition sends
every second file in sorted path order to a shard, so the heavy native
evidence files fall where their names put them. Node also sorts the files
it is given and starts each on the first free worker, so a heavy file late
in path order starts only after the files before it. The shard ends when
that file does.

[41228695658]: https://github.com/dahlia/oseo/actions/runs/41228695658
[41233967056]: https://github.com/dahlia/oseo/actions/runs/41233967056
[41238903460]: https://github.com/dahlia/oseo/actions/runs/41238903460


Measurement
-----------

*extract.py* reads the 18 ordinary Node job logs of those three runs, which
were fetched with `gh api repos/dahlia/oseo/actions/jobs/JOB/logs`. The
logs are not checked in. The spec reporter prints top-level results without
file names, so the script recomputes each job's file list from the run's
commit and partition. A result goes to the file whose literal `test` name,
with template substitutions as wildcards, matches it completely and most
specifically. Results that only a computed name can explain fall back to
the longest string-literal fragment among files that compute names.

Node prints each file's results as one block in sorted path order, which
checks the attribution. Where two files register the same name, the result
goes to the one candidate that sorts between its attributed neighbors. The
script stops on any unmatched or still ambiguous result, and on any job
whose attributed files leave sorted order, so a result credited to the
wrong file fails the extraction. All 18 jobs pass. *node-file-costs.tsv*
holds the resulting sums in seconds, one column per host and run. They are
concurrent test durations, not file walls or CPU time.

The same file's sum varies with the runner. The residual evidence file,
*tests/dynamic-source-residual-evidence.test.ts*, summed to 1,512.3,
2,054.9, and 2,045.5 seconds on Linux, a factor of 1.36, and to 1,098.5,
1,562.0, and 1,575.7 on macOS. A weight is therefore the largest of the
three sums, rounded up, so the margin below is a slow runner's. Files under 30
seconds have no entry and weigh the host fallback, 18 seconds on both hosts,
which is the median of every measured weight.

Forty files postdate those runs. Local runs from 2026-11-01 to
2026-11-04 of the residual evidence and those files, on one host, give the
calibration:

| File                                                         | Local, s | Linux weight | macOS weight |
| ------------------------------------------------------------ | -------: | -----------: | -----------: |
| *tests/dynamic-source-residual-evidence.test.ts*             |    798.3 |   2,055 (CI) |   1,576 (CI) |
| *tests/host-script-evidence.test.ts*                         |    290.8 |          749 |          574 |
| *tests/trainc-ordinary-evidence.test.ts*                     |    155.2 |          400 |          307 |
| *tests/unhandled-rejection-policy-native.test.ts*            |      9.5 |     fallback |     fallback |
| *tests/host-script-trainc-evidence-1.test.ts*                |    335.4 |          864 |          663 |
| *tests/host-script-trainc-evidence-2.test.ts*                |    291.9 |          752 |          577 |
| *tests/host-script-trainc-evidence-3.test.ts*                |    284.2 |          732 |          561 |
| *tests/host-script-trainc-evidence-4.test.ts*                |    261.2 |          673 |          516 |
| *tests/function-constructor-evidence.test.ts*                |     55.5 |          143 |          110 |
| *tests/legacy-caller.test.ts*                                |     26.9 |           70 |           54 |
| *tests/property/m5-annexb-escape.property.test.ts*           |     33.7 |           87 |           67 |
| *tests/property/m5-annexb-string-methods.property.test.ts*   |     14.2 |           37 |     fallback |
| *tests/property/m5-annexb-date-methods.property.test.ts*     |     12.2 |           32 |     fallback |
| *tests/es2026-builtins-native.test.ts*                       |     37.8 |           98 |           75 |
| *tests/property/es2026-error-is-error.property.test.ts*      |     11.5 |     fallback |     fallback |
| *tests/property/es2026-math-sum-precise.property.test.ts*    |      9.5 |     fallback |     fallback |
| *tests/property/es2026-upsert.property.test.ts*              |     26.1 |           68 |           52 |
| *tests/property/es2026-iterator-concat.property.test.ts*     |     14.5 |           38 |     fallback |
| *tests/property/es2026-iterator-zip.property.test.ts*        |     22.9 |           60 |           46 |
| *tests/annexb-object-accessors-native.test.ts*               |     30.8 |           80 |           61 |
| *tests/property/m5-annexb-object-accessors.property.test.ts* |     38.0 |           98 |           75 |
| *tests/annexb-proto-boundary.test.ts*                        |    135.5 |          349 |          268 |
| *tests/annexb-legacy-lookup-boundary.test.ts*                |     37.3 |           97 |           74 |
| *tests/array-from-async-native.test.ts*                      |     20.2 |           53 |           40 |
| *tests/property/es2026-array-from-async.property.test.ts*    |     34.1 |           88 |           68 |
| *tests/json-parse-source-native.test.ts*                     |     44.5 |          115 |           88 |
| *tests/property/es2026-json-parse-source.property.test.ts*   |     58.2 |          150 |          115 |
| *tests/uint8array-base64-native.test.ts*                     |     18.4 |           48 |           37 |
| *tests/property/es2026-uint8array-base64.property.test.ts*   |     18.0 |           47 |           36 |
| *tests/atomics-pause-native.test.ts*                         |      6.9 |     fallback |     fallback |
| *tests/disposal-intrinsics-native.test.ts*                   |     21.8 |           57 |           43 |
| *tests/property/es2027-disposal-intrinsics.property.test.ts* |     21.3 |           55 |           42 |
| *tests/using-declarations-native.test.ts*                    |     28.7 |           74 |           57 |
| *tests/property/es2027-using-declarations.property.test.ts*  |     40.2 |          104 |           80 |
| *tests/annexb-syntax-native.test.ts*                         |     33.7 |           87 |           67 |
| *tests/property/m5-annexb-regexp-syntax.property.test.ts*    |     32.6 |           84 |           65 |
| *tests/property/m5-annexb-regexp-compile.property.test.ts*   |     29.3 |           76 |           58 |
| *tests/import-operation-native.test.ts*                      |     51.3 |          133 |          102 |
| *tests/property/import-operation.property.test.ts*           |     17.8 |           46 |           36 |

The ratios are 2.574 for Linux and 1.974 for macOS, the residual file's
largest CI sum over its local sum. The fastest Linux observation gives
1.894, so the ratio spans the runner variation as well.

The three Annex B property files' local figures are their ordinary suites'
summed top-level test durations, taken with one file worker. The
*tests/es2026-builtins-native.test.ts* figure is a 2026-11-04 rerun with the
four Iterator.zip fixtures; its five earlier fixtures took 22.4 of the 37.8
seconds in that run against 13.0 before, so the host was slower that day and
the entry errs high. The escape
suite's first run, directly after a build, took 56.4 seconds; the table uses
its second run, like the other two files' runs on the same warm cache.

The four Annex B Object accessor files were measured on 2026-11-04 while other
lanes kept the host's load average between 31 and 62 on 16 cores, so they may
be high. The property file and the lookup test ran as two file workers side by
side; the other two ran alone. *tests/annexb-proto-boundary.test.ts* and
*tests/annexb-legacy-lookup-boundary.test.ts* replace their earlier CI weights
because the unit rewrote both files to compare the implemented behavior with
the references.


Model
-----

*model.py* replays Node's runner. A shard's files start in sorted path
order, each on the first free of three Linux or two macOS workers, which is
Node's default file concurrency on the hosted runners: available
parallelism minus one. One minute of setup is added. With each job's own
sums, it reproduces the positional jobs of the three runs:

| Job                    | Actual, minutes        | Model, minutes         |
| ---------------------- | ---------------------- | ---------------------- |
| Linux, run 41228695658 | 37.7, 41.2             | 37.8, 41.4             |
| Linux, run 41233967056 | 30.6, 53.3             | 30.7, 53.4             |
| Linux, run 41238903460 | 37.4, 56.0             | 37.5, 56.1             |
| macOS, run 41228695658 | 16.6, 9.3, 38.8, 30.7  | 16.6, 16.5, 38.1, 30.6 |
| macOS, run 41233967056 | 21.3, 26.2, 42.7, 39.5 | 21.1, 26.0, 41.8, 39.1 |
| macOS, run 41238903460 | 17.1, 20.6, 41.1, 40.1 | 17.1, 20.5, 40.4, 40.0 |

The one miss is shard 2/4 of run 41228695658. It summed 1,902.7 seconds of
tests in a 521-second test step, which two workers cannot do. That runner
evidently ran more files at once than the others, so the model is
conservative there.

The placement uses the same model. Files are taken heaviest first, ties in
path order, and each goes to the shard whose modeled run ends earliest with
it, ties to the lowest index. Passing files in a different order cannot
change Node's sorted start order, so the placement models it instead.


Modeled maxima
--------------

On the bundle 8 tree with the train C evidence pieces, in minutes including
setup. The weights column uses
the checked-in weights and fallback. The sums column uses each file's
largest observed sum, with the fallback only for files never observed:

| Host and total    | Weights                            | Largest sums                       |
| ----------------- | ---------------------------------- | ---------------------------------- |
| Linux, 3          | 44.5, 44.5, 44.4                   | 40.5, 40.2, 40.4                   |
| Linux, 4 (then)   | 35.2, 35.2, 35.1, 35.3             | 35.2, 33.0, 33.4, 33.0             |
| macOS, 5          | 35.5, 35.5, 35.6, 35.6, 35.4       | 32.1, 32.1, 32.1, 32.4, 33.0       |
| macOS, 6 (chosen) | 29.7, 29.6, 29.7, 29.7, 29.6, 29.7 | 28.0, 27.4, 27.3, 26.9, 27.7, 27.4 |

The Linux floor is the residual evidence file, which takes shard 1 alone at
35.2 minutes. The same files and sums under the old positional partition
model at 63.1 and 58.0 minutes for Linux and 52.6, 21.9, 47.7, and 39.3 for
macOS.

The macOS total follows from the hosted lanes. The lane generator keeps the
`test` family off Mac lanes, and two of the five hosted lanes each hold one
sanitizer job, so the ordinary Node shards share three lanes with the Deno
and Array jobs. With each shard's modeled wall from per-file medians and
eight configured Mac lanes, the generator models these maxima:

| Placement                            | Shard walls, s                           | Run maximum, minutes |
| ------------------------------------ | ---------------------------------------- | -------------------: |
| Positional 4, checked-in U40 entries | 884, 996, 1,311, 864                     |                40.87 |
| Positional 4, modeled on this tree   | 2,485, 1,052, 1,369, 2,641               |                44.35 |
| Weighted 4                           | 1,872, 1,915, 1,833, 1,879               |                61.75 |
| Weighted 5                           | 1,646, 1,522, 1,543, 1,475, 1,501        |                50.38 |
| Weighted 6 (chosen)                  | 1,622, 1,339, 1,273, 1,254, 1,387, 1,224 |                47.43 |

The checked-in positional entries summed to 4,055 seconds, against 5,717
to 7,788 for the same four jobs in the three runs, so the 40.87 figure was
optimistic. The positional shards fit three lanes only because they were
uneven. Equal weighted shards pack two per lane at most, which makes six
the smallest total that leaves no lane with a third shard. The floor of
about 47 minutes is the hosted Node, Deno, and Array work divided by three.
*tools/macos-job-costs.ts* records the six walls as derived entries until
CI measures them.

These maxima predate the merge of the `dynamic-source-regexp-exhaustive`
lane, which splits the macOS native sanitizer job in two and chains a
dedicated RegExp literal sanitizer job on the property sanitizer lane. With
both changes the property sanitizer lane, at 4,264 seconds, sets the run
maximum, and the three Node lanes model at 45.8 to 47.5 minutes.

The same runs observed the macOS `property` sanitizer job at a median of
2,823 seconds, against a checked-in entry of 2,452, and the unsplit
`native` job at 3,377. Those entries belong to the sanitizer split and are
not refreshed here.


Coming files
------------

The train C host Script evidence runs its 34 fixtures in four files of 13,
5, 6, and 10 fixtures, contiguous in fixture order, which
*tests/host-script-trainc-evidence.ts* registers. As one file it took
1,160.6 seconds locally, 49.8 minutes on a slow Linux runner by the ratio
above, so no placement could bring its job under 40 minutes. Each piece
carries its scaled weight from the table above.

*tests/property/m5-regexp-literal-exhaustive.property.test.ts* no longer
runs in these shards. It entered them without a weight, at a local estimate
of 248 seconds. Beside other file workers CI measured 543 to 1,071 seconds
for its four properties on Linux and 386 to 1,649 on macOS, and both attempts
of one macOS shard interrupted a property at its limit. `dedicatedNodeFiles`
now removes it on both hosts, and it runs in one dedicated job per host; see
[*ordinary exhaustive RegExp placement*](../regexp-exhaustive-node/README.md).

*tests/private-runtime-native.test.ts* has no CI observation yet. Its
summed top-level durations were 254.6 seconds in one local Node.js run on
2026-12-03, with one file worker. The table scales that by the ratios above,
to 656 seconds on Linux and 503 on macOS. Replace both with CI observations
once three are available.

*tests/number-predicates-resource.test.ts* has no CI observation either. It
builds one default and two private runtime archives. With an empty cache
directory, its summed top-level durations were 103.7 seconds in one local
Node.js run on 2026-12-29, with one file worker. Other work kept the host's
load average between 14 and 19 on 16 threads, so the figure may be high. The
table scales it to 267 seconds on Linux and 205 on macOS. With the archives
cached, the same file took under one second. Replace both weights with CI
observations once three are available.

Capacity remains a concern. The train C pieces add 2,317 weighted seconds
to the three hosted macOS lanes that carry Node shards, which would put the
run maximum near 60 minutes whatever the Node total is. That needs a
separate decision about hosted macOS capacity.


Fifth Linux shard
-----------------

The FFI units and the number predicate resource test filled the four Linux
shards by 2026-12-29. *tests/node-shard.test.ts* allows 2,340 modeled
seconds per shard, which is 40 minutes less one for setup. With the F4-02 and
F4-03 suites the longest shard modeled at 2,337. The F4-04 suites, at a
provisional 155 and 41 seconds, raised it to 2,347. The limit and the weights
stayed, and the Linux total went from four to five:

| Total | Modeled shard walls, s            | Longest, s |
| ----: | --------------------------------- | ---------: |
|     4 | 2,345, 2,347, 2,336, 2,335        |      2,347 |
|     5 | 2,055, 2,052, 2,054, 2,052, 2,054 |      2,055 |

The residual evidence file sets the floor of 2,055 seconds, so a sixth shard
would not shorten the longest one. With the F4-08 and F4-06 suites merged as
well, the walls are 2,055, 2,050, 2,048, 2,053, and 2,054 seconds, so each
Linux shard has 285 to 292 seconds of headroom and each macOS shard 266 to 284.
Adding files until the model exceeds the limit gives the capacity for later
units:

| Weight of each new file, s | Files that fit, Linux 5 | Files that fit, macOS 6 |
| -------------------------: | ----------------------: | ----------------------: |
|                         90 |                      67 |                      35 |
|                        155 |                      40 |                      21 |
|                        300 |                      23 |                      10 |

These counts are for one weight at a time and change with every file added.
Several weights here are provisional: they scale local runs on a shared host,
so CI observations can lower or raise them.

The fifth shard adds one hosted Ubuntu job to a run. U48 in *PLAN-GATE.md*
counts those jobs against the slots a run receives, so the job can wait where
four would not have. *CONTRIBUTING.md*, the workflow template, and the checks
in *tests/macos-lanes.test.ts* carried the new total. That change kept the
macOS total and lanes in use at the time.


Seventh macOS shard
-------------------

On the runtime migration integration tree at `162381b7b`, the longest
macOS shard modeled at 2,399 seconds including setup. That left one second
under the 2,400-second limit before the PKG-3B and PKG-3C files. The
current weights, file inventory, worker widths, and limit give these
predictions in shard order:

| Placement                 | Modeled seconds including setup                        |
| ------------------------- | ------------------------------------------------------ |
| Linux 5, before and after | 2,223, 2,221, 2,223, 2,222, 2,223                      |
| macOS 5                   | 2,864, 2,861, 2,873, 2,870, 2,873                      |
| macOS 6, before           | 2,397, 2,392, 2,395, 2,398, 2,395, 2,399               |
| macOS 7, chosen           | 2,079, 2,090, 2,095, 2,080, 2,088, 2,094, 2,093        |
| macOS 8                   | 1,834, 1,828, 1,833, 1,820, 1,834, 1,823, 1,826, 1,836 |

Six shards have a lower bound of 2,348 seconds, even if their 12 workers
could divide the sum of file weights evenly. Seven give 305 seconds of
headroom under the frozen limit. Eight give more room per job and raise
the configured hosted-lane maximum to 5,526 seconds in the lane model.

The split adds one job to the existing five hosted lanes. The six- and
eight-Mac configurations reserve two of those five for sanitizer suites.
Of the other three, two chain three ordinary Node shards each, and the
third chains shard 7 after the exhaustive RegExp job, followed by the
Array and Deno jobs. The `native` aggregate now requires the seven macOS
shards and the five Linux shards. Avrea's `four` mode selects Node shards
1/7 and 6/7 as the two independent Node lane heads. Its `eight` mode adds
four successors as before. Shard 7 uses the ordinary hosted route.

For lane placement, replay each new shard in sorted path order on two
workers. Use the median available macOS duration from *node-file-costs.tsv*
for a measured file and the current macOS weight or fallback for a file
without an observation. Add 60 seconds and round up. This gives 1,850,
1,812, 1,791, 1,751, 1,752, 1,848, and 1,867 seconds for the seven new
jobs in *tools/macos-job-costs.ts*. The six old lane entries predate many
files, so the change in lane totals reflects both the split and the cost
refresh.

| Hosted lanes                    | Previous costs and placement, s        | Seven shards, s                        |
| ------------------------------- | -------------------------------------- | -------------------------------------- |
| With eight configured Mac lanes | 3,714, 4,264, 3,607, 3,240, 3,950      | 4,672, 4,264, 3,607, 5,411, 5,393      |
| Without Mac lanes               | 15,270, 19,540, 17,424, 16,662, 14,894 | 16,344, 19,160, 18,133, 17,076, 17,649 |

The configured placement maximum rises from 4,264 to 5,411 seconds.
These are model outputs based on checked-in data. Hosted macOS execution
and wall times remain open.


Reproduction
------------

~~~~ sh
python3 docs/evidence/node-shards/extract.py LOG_DIR \
  > docs/evidence/node-shards/node-file-costs.tsv
python3 docs/evidence/node-shards/model.py
python3 docs/evidence/node-shards/model.py --emit
~~~~

`--emit` prints the original weight tables. *model.py* uses the tracked
inventory at `b8b2e3980` for the original calibration and placement
analysis. To replay the current guard and lane models, use the
checked-in TypeScript weights and lane generator:

~~~~ sh
mise exec -- node --input-type=module <<'JS'
import {
  modeledNodeShardSeconds, nodeShardInventory, selectNodeTestShard,
} from "./tools/node-shard.ts";
import { macosLaneEnds, macosLanes } from "./tools/generate-macos-lanes.ts";
for (const [platform, totals] of [["linux", [5]], ["darwin", [5, 6, 7, 8]]]) {
  const files = nodeShardInventory(process.cwd(), platform);
  for (const total of totals) {
    const walls = Array.from({ length: total }, (_, offset) => {
      const shard = { index: offset + 1, total };
      const selected = selectNodeTestShard(files, shard, platform);
      return modeledNodeShardSeconds(selected, platform) + 60;
    });
    console.log(platform, total, walls);
  }
}
for (const count of [0, 8]) {
  console.log(count, macosLaneEnds(macosLanes(count)).slice(0, 5));
}
JS
~~~~


First runtime migration run
---------------------------

Run [52624984845] at `4dad95db` supplied one observation for each
updated file. The [timing table](rtm-integration-52624984845.tsv) records
the CI job, summed test milliseconds, and old and new weights. Read each
ordinary Node result from the file's block in the spec reporter and sum its
top-level test durations. For native support, the `native-shard` log record
gives each job's file list. Sum the extended test durations for that list.
The rounded-up maximum for Node and rounded-up median for the Linux native
table are both the single observation. The macOS native table rounds up its
single case sum. These figures measure one run's concurrent case durations.

Use the original checkout and
`mise run test:node:shard --shard 1/6` to replay the macOS Node shard. It
ran the Node test step for 49.7 minutes and the enclosing job for 52.1.
The original file weights predicted 38.8 minutes for the step and 39.8
including a minute of setup. Feeding the logged durations to the same
two-worker schedule gives a 49.6-minute test step. Two fully skipped files
contributed effectively zero on this runner.

| File                                                       | Original weight (s) | Observed sum (s) |
| ---------------------------------------------------------- | ------------------: | ---------------: |
| *tests/dynamic-source-residual-evidence.test.ts*           |               1,576 |          2,858.2 |
| *tests/runtime-scalar-entry.test.ts*                       |                  18 |            139.2 |
| *tests/runtime-ffi-inventory.test.ts*                      |                  90 |            202.3 |
| *tests/runtime-ffi-scalars.test.ts*                        |                  90 |            137.7 |
| *tests/property/m5-optional-chaining.property.test.ts*     |                  74 |            110.6 |
| *tests/property/m5-annexb-proto-boundary.property.test.ts* |                  69 |             99.1 |
| *tests/property/m5-promise-intrinsic.property.test.ts*     |                  76 |            104.4 |

The residual evidence file took 47.6 minutes by itself, 21.4 minutes above
its weight. The other files' summed time was about 99 seconds below their
combined weights. The Linux run also spent 41.6 minutes in the residual
evidence file. Both observations exceed the 40-minute model criterion
before setup. The split below accounts for both observations.

The first macOS inventory test run stopped while parsing the linker command.
Its 202.3-second sum leaves the replay unmeasured. The macOS
ordinary and extended completion tests stopped during C compilation,
before running the property cases. The affected estimates stay provisional.
The ordinary scalar entry file gained a resource test after the first run.
The package resolution and first package trial files also came after it.
Those estimates still need a run of the current workloads.

The first run was still queued at the three-hour observation cutoff.
macOS Node shard 6 and native support shards 3 and 7 had no complete
logs by then. Their affected entries retain their old weights. The table
holds 37 ordinary and 10 extended observations for Linux, and 29
ordinary and seven extended observations for macOS.

The placement models below use the same inventory before and after the
refresh. Ordinary Node includes 60 seconds of setup. Extended native file
shards report their modeled test time only. Every value is in seconds.

| Host and suite        | Before                                                                 | After                                                                  |
| --------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Linux Node            | 2223, 2223, 2227, 2225, 2225                                           | 2188, 2204, 2201, 2202, 2204                                           |
| macOS Node            | 2092, 2091, 2092, 2087, 2100, 2087, 2094                               | 2060, 2061, 2060, 2060, 2060, 2060, 2062                               |
| Linux extended native | 3255, 3229, 3234, 3222, 3227, 3228, 3230                               | 3223, 3229, 3234, 3257, 3232, 3230, 3233                               |
| macOS extended native | 1467, 1408, 1387, 1410, 1429, 1451, 1452, 1455, 1408, 1399, 1379, 1421 | 1460, 1401, 1400, 1381, 1400, 1454, 1424, 1447, 1435, 1383, 1378, 1409 |

[52624984845]: https://github.com/dahlia/oseo/actions/runs/52624984845


Residual evidence file split
----------------------------

The [case durations](rtm-residual-cases.tsv) from run [52624984845]
come from Linux job `162849285498` and macOS job `162849286428`. Sum the
milliseconds from the 20 results named
`… observes its bounded witness with forced GC`. The unsplit observations give
2,497 seconds of Linux weight and 2,859 seconds of macOS weight after rounding
up. Each is the largest available observation on its host. The historical
three-run table keeps the measurements that supplied the older calibration.

The three derived-realm witnesses have their own file, following the train C
evidence split. The completion, class, and value witnesses keep their
existing entry file. The two files use the same registration function.
Each witness still runs the Node and Deno references and both native
specialization policies with forced collection. The source test compares
the pieces with the complete fixture list and checks the weights against
the logged case durations.

| File                                            | Cases | Linux weight (s) | macOS weight (s) |
| ----------------------------------------------- | ----: | ---------------: | ---------------: |
| *dynamic-source-derived-realm-evidence.test.ts* |     3 |              808 |              793 |
| *dynamic-source-residual-evidence.test.ts*      |    17 |            1,690 |            2,067 |

Round each piece's summed duration up to whole seconds. The combined
weights are 2,498 seconds on Linux and 2,860 on macOS. Each weight uses
the single observation at `4dad95db`. Across the original three runs
and main run [52007093967], the largest corresponding sums were 563.0
and 1,513.2 seconds on Linux, and 700.2 and 1,651.3 on macOS. A hosted
run of the split is open.

For comparison, main run [52007093967] at `ae470c90a` observed the same
20 cases at 1,221.5 seconds on Linux and 2,351.5 on macOS. The fixture,
compiler, and runtime sources used here are the same at `f2e811ae8`.
In both runs the macOS archive action restored its exact key and the
Linux archive action missed. The two runs had four and five Linux Node
shards respectively, so the file shared its runners with different work.
Both runs used the same runner image release on each host. The hosted
logs record elapsed case durations.

All shard times below include 60 seconds of setup. The unsplit replay
varies only the residual file weight against the previous model. In the
split, the residual and derived-realm files occupy shards 1 and 5 on
both hosts. The largest modeled jobs take 36 minutes 30 seconds on
Linux and 36 minutes 1 second on macOS. The existing Linux and macOS
matrices still cover every file. The `native` and `release_gate`
aggregates require all their existing shards. The macOS lane generator
uses a snapshot of the seven Node job costs in *tools/macos-job-costs.ts*.
Refresh that snapshot when changing the macOS Node placement. The two
longest Node shards in the snapshot head separate lanes in four-job Avrea
mode. The six longest are eligible in eight-job mode. Both use the same
five hosted capacity lanes. With eight configured Mac lanes the longest
hosted lane models at 6,468 seconds, up from 6,200.

| Placement              | Linux (s)                    | macOS (s)                                |
| ---------------------- | ---------------------------- | ---------------------------------------- |
| Older weights          | 2188, 2204, 2201, 2202, 2204 | 2060, 2061, 2060, 2060, 2060, 2060, 2062 |
| Updated unsplit weight | 2557, 2548, 2542, 2544, 2544 | 2919, 2260, 2255, 2255, 2253, 2259, 2259 |
| Two pieces             | 2188, 2190, 2184, 2184, 2185 | 2152, 2160, 2161, 2155, 2154, 2153, 2160 |

[52007093967]: https://github.com/dahlia/oseo/actions/runs/52007093967


Local CPU comparison
--------------------

The [shared Linux CPU observations](rtm-residual-cpu.tsv) compare
`f2e811ae8` and `9f7937181`. Run the 20 witnesses serially at each revision
with Zig 0.17.1 and the checked build configuration. Warm each revision's
runtime archive first. The probe sums user and system CPU from the Node.js
test process and its awaited subprocesses, using `process.cpuUsage()` and
GNU `time`. An `execve` trace counts processes and records the CPU time
of the native executables. These measurements diagnose workload on a
shared host. The hosted observations determine the shard weights.

Each revision ran 20 cases, with 20 Node.js references, 20 Deno references,
and 40 native builds and executions. In the warm runs, both requested
40 Zig compiler identities and 40 `zig cc` compile-links. Each trace
recorded 125 Clang processes and 40 LLD processes for those builds. The
staged C sources and all translation-unit wrappers matched across the
revisions. Allocation and collection counters matched in both policies
for all eight cases that recorded them.

The warm cases used 2,044.7 CPU seconds on main and 2,133.3 on the branch.
Native execution accounts for 87.0 of the 88.6 additional CPU seconds.
A cold build of the value oracle compiled 48 runtime sources on main
and 54 on the branch. Each published one archive and reused it in
later builds. The cold case used 64.1 and 66.0 CPU seconds respectively.

In the warm comparison, `residual-completion-1` used 252.5 CPU seconds
on main and 331.3 on the branch. A serial repeat pinned to the same
logical CPU later on the shared host used 83.6 seconds on main, 81.0 on
the branch, and 90.7 on main again. Each policy in every repeat recorded
280 allocations and 94,829 collections. The same main revision took
about three times as much CPU in the earlier measurement.

The stable build counts, warm archive reuse, and same-revision CPU
variation point to runner conditions and competing work as the main
explanation for the hosted gap. A matched hosted replay is needed to
separate those effects from native runtime costs on each host.
