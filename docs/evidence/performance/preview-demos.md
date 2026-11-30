Technical preview demo comparison
=================================

For every demo on each host, both Oseo builds had shorter median startup
than every measured form of Node.js, Deno, and Bun. Both Oseo builds also
had smaller files than those engines' standalone forms and ran the
four-line matcher faster than every measured form of those engines.
Oseo's ray tracer workload took seconds, with median peak resident memory
of about 13 GiB. On each host, Oseo's numeric workload medians were slower
than those of every Node.js, Deno, and Bun form measured.

Both hosts built and ran the matrix from clean commit
`01b2eb4646e94a1ee3da045a27aef27c06133e3d` under run ID
`preview-demos-20261130-01` on 2026-11-30 UTC. The Linux AMD64 run used an
AMD Ryzen 7 7700X workstation on AC with the `powersave` governor. The macOS
AArch64 run used an Apple M4 laptop on AC. Both ran with ordinary desktop
services and no concurrent Oseo gate or measurement. Both used Node.js
24.22.3, Deno 2.9.8, Bun 1.4.4, Zig 0.17.1, and `postject` 1.0.0-alpha.6.
The [retained samples and host metadata] record the kernel and engine builds
and the conditions for each slot.

[retained samples and host metadata]: ./preview-demos-results.json


Method
------

The matrix covers five source files. The ray tracer writes a 160 × 120 PPM
image. The line matcher scans a checked-in four-line input with a Unicode
regular expression and writes JSON. Each numeric variant runs 100,000
batches with the same three operand pairs. The two Oseo forms use optimized
native builds without sanitizers, with specialization enabled or disabled.
Node.js, Deno, and Bun run the TypeScript source directly in the runtime
forms. Their standalone forms use Node.js single executable applications
(SEA), `deno compile`, and `bun build --compile`. The SEA build strips types
and embeds a CommonJS entry. See the [demo sources], [workload definitions],
and [fixed cases and expected outputs].

Before timing, the correctness runner checked stdout and stderr byte for
byte and verified exit status in 728 fixed-case launches per host. Separate
instrumented Oseo builds recorded six counter observations per host on the
numeric edge input. On both hosts the enabled number-hinted form recorded
two more guard hits, 14 more tag misses, four more overflow misses, and two
fewer generic addition calls than the enabled unhinted form. Property-cache
guards also contribute to the totals. The timed binaries carry no counters.

Startup and workload times both cover process launch through output capture
and exit. Startup runs the same launcher and program on the small input for
that demo. Each timing series uses three warmups and 15 retained launches
per form, with fresh processes and rotating engine order. The workload
times include startup, I/O, and any JIT compilation in that process. They
measure warm-cache invocations and provide no cold-start or steady-state
throughput estimate.

Peak resident set size (RSS) comes from 15 separate workload launches per
form. The driver converts GNU `time` output on Linux and BSD `time -l`
output on macOS to bytes. Timing and RSS comparisons apply within each host.
The two hosts differ in hardware, operating system, and recorded background
load. Each host contributed one reserved slot. Standalone file sizes depend
on the platform and packaging choices.

[demo sources]: ../../../examples/
[workload definitions]: ../../../examples/README.md
[fixed cases and expected outputs]: ../../../tests/preview-demos-cases.ts


Results
-------

Each time and RSS value is the median of its 15 retained samples. The file
column gives standalone executable size in MiB. Blank cells indicate source
runs with an installed engine. “Oseo” denotes the default build, with
specialization enabled.

On Linux, the default Oseo line matcher was 4.33 MiB and had a median
workload time of 5.3 ms and median peak RSS of 3.8 MiB. Bun standalone was
104.07 MiB, with medians of 13.2 ms and 18.9 MiB. On macOS the file sizes
were 1.06 MiB for Oseo and 85.03 MiB for Bun standalone, with medians of
2.3 ms and 3.4 MiB for Oseo and 10.0 ms and 14.6 MiB for Bun standalone.
The wall time includes launch and JSON output and cannot isolate regular
expression throughput.

The default Oseo ray tracer had a median workload time of 5.53 s and
median peak RSS of 13,339.8 MiB on Linux. On macOS the medians were 1.49 s
and 13,065.9 MiB. Bun standalone recorded 17.7 ms and 30.1 MiB on Linux
and 14.1 ms and 24.3 MiB on macOS. With specialization disabled, Oseo's
median workload time still exceeded 5 s on Linux and 1 s on macOS, and
its median peak RSS exceeded 13,000 MiB on both hosts.

Across the three numeric sources and both specialization settings, Oseo's
workload medians ranged from 424.3 to 428.7 ms on Linux and 281.5 to 309.0 ms
on macOS. The competing forms ranged from 16.6 to 53.1 ms on Linux and 13.8
to 65.7 ms on macOS. On the number-hinted workload, enabling specialization
changed the median from 427.6 to 427.3 ms on Linux and from 299.0 to 299.8 ms
on macOS. On the macOS unhinted workload it changed the median from 281.5
to 309.0 ms. These launches show no consistent wall-time advantage from
enabling specialization on the number-hinted workload.

### `linux-x86_64-gnu`

| Workload               | Engine form               | File (MiB) | Startup (ms) | Workload (ms) | Peak RSS (MiB) |
| ---------------------- | ------------------------- | ---------: | -----------: | ------------: | -------------: |
| Ray tracer             | Oseo                      |       4.35 |          3.8 |        5529.4 |        13339.8 |
| Ray tracer             | Oseo (specialization off) |       4.32 |          3.5 |        5409.9 |        13252.3 |
| Ray tracer             | Node.js                   |            |         44.2 |          56.4 |           79.2 |
| Ray tracer             | Deno                      |            |         22.8 |          30.0 |           50.5 |
| Ray tracer             | Bun                       |            |         12.1 |          18.5 |           32.1 |
| Ray tracer             | Node.js SEA               |     121.13 |         19.9 |          28.6 |           59.9 |
| Ray tracer             | Deno standalone           |     100.14 |         22.7 |          30.8 |           58.4 |
| Ray tracer             | Bun standalone            |     104.07 |         11.6 |          17.7 |           30.1 |
| Line matcher           | Oseo                      |       4.33 |          5.0 |           5.3 |            3.8 |
| Line matcher           | Oseo (specialization off) |       4.30 |          5.0 |           4.8 |            3.8 |
| Line matcher           | Node.js                   |            |         49.0 |          48.2 |           69.3 |
| Line matcher           | Deno                      |            |         27.4 |          27.0 |           42.1 |
| Line matcher           | Bun                       |            |         13.4 |          13.8 |           20.5 |
| Line matcher           | Node.js SEA               |     121.13 |         21.9 |          21.3 |           45.9 |
| Line matcher           | Deno standalone           |     100.13 |         28.1 |          28.0 |           45.5 |
| Line matcher           | Bun standalone            |     104.07 |         13.1 |          13.2 |           18.9 |
| Numeric (number hints) | Oseo                      |       4.39 |          5.1 |         427.3 |          200.7 |
| Numeric (number hints) | Oseo (specialization off) |       4.36 |          4.9 |         427.6 |          200.6 |
| Numeric (number hints) | Node.js                   |            |         49.0 |          53.1 |           74.7 |
| Numeric (number hints) | Deno                      |            |         27.6 |          29.7 |           45.8 |
| Numeric (number hints) | Bun                       |            |         13.4 |          18.1 |           26.8 |
| Numeric (number hints) | Node.js SEA               |     121.13 |         20.9 |          23.9 |           53.3 |
| Numeric (number hints) | Deno standalone           |     100.14 |         28.1 |          30.7 |           52.0 |
| Numeric (number hints) | Bun standalone            |     104.07 |         13.3 |          17.5 |           25.0 |
| Numeric (unhinted)     | Oseo                      |       4.39 |          5.2 |         426.7 |          200.5 |
| Numeric (unhinted)     | Oseo (specialization off) |       4.36 |          5.0 |         428.7 |          200.6 |
| Numeric (unhinted)     | Node.js                   |            |         47.1 |          51.0 |           74.8 |
| Numeric (unhinted)     | Deno                      |            |         27.5 |          29.3 |           45.8 |
| Numeric (unhinted)     | Bun                       |            |         13.7 |          18.2 |           26.6 |
| Numeric (unhinted)     | Node.js SEA               |     121.13 |         20.9 |          23.8 |           53.3 |
| Numeric (unhinted)     | Deno standalone           |     100.14 |         28.2 |          30.6 |           52.1 |
| Numeric (unhinted)     | Bun standalone            |     104.07 |         13.4 |          17.4 |           25.0 |
| Numeric (string hints) | Oseo                      |       4.39 |          5.1 |         425.4 |          200.6 |
| Numeric (string hints) | Oseo (specialization off) |       4.36 |          4.9 |         424.3 |          200.6 |
| Numeric (string hints) | Node.js                   |            |         48.2 |          52.3 |           74.8 |
| Numeric (string hints) | Deno                      |            |         27.0 |          29.6 |           45.8 |
| Numeric (string hints) | Bun                       |            |         13.7 |          18.0 |           26.6 |
| Numeric (string hints) | Node.js SEA               |     121.13 |         20.8 |          22.5 |           59.2 |
| Numeric (string hints) | Deno standalone           |     100.14 |         27.3 |          29.4 |           57.3 |
| Numeric (string hints) | Bun standalone            |     104.07 |         12.7 |          16.6 |           29.4 |

### `macos-aarch64`

| Workload               | Engine form               | File (MiB) | Startup (ms) | Workload (ms) | Peak RSS (MiB) |
| ---------------------- | ------------------------- | ---------: | -----------: | ------------: | -------------: |
| Ray tracer             | Oseo                      |       1.08 |          2.0 |        1488.8 |        13065.9 |
| Ray tracer             | Oseo (specialization off) |       1.07 |          1.9 |        1488.9 |        13065.9 |
| Ray tracer             | Node.js                   |            |         52.6 |          71.0 |           83.5 |
| Ray tracer             | Deno                      |            |         14.5 |          23.7 |           40.1 |
| Ray tracer             | Bun                       |            |          9.7 |          16.1 |           26.5 |
| Ray tracer             | Node.js SEA               |     116.00 |         23.7 |          35.2 |           56.2 |
| Ray tracer             | Deno standalone           |      65.07 |         14.2 |          22.2 |           43.2 |
| Ray tracer             | Bun standalone            |      85.03 |          8.9 |          14.1 |           24.3 |
| Line matcher           | Oseo                      |       1.06 |          2.3 |           2.3 |            3.4 |
| Line matcher           | Oseo (specialization off) |       1.04 |          2.1 |           2.2 |            3.3 |
| Line matcher           | Node.js                   |            |         60.8 |          59.8 |           74.0 |
| Line matcher           | Deno                      |            |         19.6 |          20.0 |           31.8 |
| Line matcher           | Bun                       |            |         11.1 |          11.0 |           15.8 |
| Line matcher           | Node.js SEA               |     116.00 |         27.6 |          27.6 |           43.7 |
| Line matcher           | Deno standalone           |      65.07 |         19.0 |          18.7 |           33.8 |
| Line matcher           | Bun standalone            |      85.03 |         10.0 |          10.0 |           14.6 |
| Numeric (number hints) | Oseo                      |       1.10 |          2.3 |         299.8 |          211.0 |
| Numeric (number hints) | Oseo (specialization off) |       1.10 |          2.1 |         299.0 |          211.0 |
| Numeric (number hints) | Node.js                   |            |         61.9 |          65.5 |           77.9 |
| Numeric (number hints) | Deno                      |            |         19.8 |          22.0 |           35.0 |
| Numeric (number hints) | Bun                       |            |         10.9 |          14.7 |           21.5 |
| Numeric (number hints) | Node.js SEA               |     116.00 |         27.6 |          30.3 |           50.0 |
| Numeric (number hints) | Deno standalone           |      65.07 |         19.1 |          21.4 |           38.9 |
| Numeric (number hints) | Bun standalone            |      85.03 |         10.1 |          13.8 |           20.2 |
| Numeric (unhinted)     | Oseo                      |       1.10 |          2.3 |         309.0 |          211.0 |
| Numeric (unhinted)     | Oseo (specialization off) |       1.10 |          2.1 |         281.5 |          211.0 |
| Numeric (unhinted)     | Node.js                   |            |         60.8 |          65.7 |           77.9 |
| Numeric (unhinted)     | Deno                      |            |         19.6 |          22.0 |           35.0 |
| Numeric (unhinted)     | Bun                       |            |         10.9 |          14.8 |           21.5 |
| Numeric (unhinted)     | Node.js SEA               |     116.00 |         27.3 |          30.7 |           49.8 |
| Numeric (unhinted)     | Deno standalone           |      65.07 |         19.0 |          21.5 |           38.9 |
| Numeric (unhinted)     | Bun standalone            |      85.03 |         10.1 |          13.8 |           20.4 |
| Numeric (string hints) | Oseo                      |       1.10 |          2.3 |         296.5 |          211.0 |
| Numeric (string hints) | Oseo (specialization off) |       1.10 |          2.2 |         282.2 |          211.0 |
| Numeric (string hints) | Node.js                   |            |         62.0 |          65.7 |           77.9 |
| Numeric (string hints) | Deno                      |            |         19.9 |          22.1 |           35.0 |
| Numeric (string hints) | Bun                       |            |         11.2 |          14.7 |           21.5 |
| Numeric (string hints) | Node.js SEA               |     116.00 |         27.8 |          31.3 |           49.9 |
| Numeric (string hints) | Deno standalone           |      65.07 |         19.1 |          21.3 |           38.6 |
| Numeric (string hints) | Bun standalone            |      85.03 |         10.2 |          13.8 |           20.2 |


Evidence retained
-----------------

The [results JSON][retained samples and host metadata] contains 3,600
retained measurement samples across 80 rows, with exact byte counts,
distributions, tool versions, and SHA-256 digests for the two run archives
and their measurement and counter journals. It records the Deno version
output as lines and wraps longer conditions and scalar digests in arrays.
The off-repository archives also preserve the build artifacts, launch
journals, raw streams, and correctness and counter records. The temporary
macOS workspace was removed after transfer. Archive digests identify the
original bundles. The JSON supplies the samples used for the tables.

This comparison supplies the measured demo evidence for the [preview plan].
Live profiling of the separate [performance plan]'s four kernels remains
pending. That profiling must use the same artifacts as the four-kernel
measurements. The demo results add no ECMAScript compatibility claim.

[preview plan]: ../../../PLAN-PREVIEW.md
[performance plan]: ../../../PLAN-PERF.md#measurement
