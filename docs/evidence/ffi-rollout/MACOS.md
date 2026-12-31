macOS execution of the FFI units
================================

[CI run 52880360982] ran the FFI fixtures on `macos-aarch64` in `checked` and
`optimized` builds. It tested commit `e4047621d` on 2026-12-31. Every macOS job
passed. The run as a whole failed, because two Windows jobs did.

This record takes precedence over the unit records, which were written before
the run and still list macOS execution as open. It closes the `exec-macos` lane
of the [work graph](./WORK-GRAPH.md#evidence-lanes) for the units whose
fixtures the table names, except for the items under
[what stays open](#what-stays-open).

[CI run 52880360982]: https://github.com/dahlia/oseo/actions/runs/52880360982


What ran
--------

| Evidence                                                     | Build                | Jobs                                        | Result               |
| ------------------------------------------------------------ | -------------------- | ------------------------------------------- | -------------------- |
| The 23 _tests/runtime-ffi-\*.test.ts_ files                  | `checked`            | `test (macos-latest, node)`, `deno`         | Passed               |
| The same files                                               | `optimized`          | `native optimized (macos-aarch64)`, 3 jobs  | Passed               |
| The same files                                               | host C, sanitizers   | `host C sanitizers (macOS, runtime)`, both  | Passed               |
| The nine FFI property files, ordinary case budget            | `checked` and host C | the Node.js jobs and the property sanitizer | Passed               |
| The same files at ten times the case budget                  | `checked`            | `native support (macos-aarch64)`, 12 jobs   | Passed               |
| The composed private entries                                 | all three            | the Node.js, `deno`, and jobs above         | Passed               |
| *user-ffi-root*, *user-ffi-approval*, *user-ffi-graph* tests | both Zig builds      | the Node.js, `deno`, and optimized jobs     | Passed               |
| *ffi-combinations*, *ffi-symbol-provenance* tests            | `checked`            | the Node.js and `deno` jobs                 | Passed               |
| *user-ffi-package*, *verified-native-inputs* tests           | `checked`            | the Node.js and `deno` jobs                 | Passed               |
| The reviewed test262 corpus                                  | `checked`            | `test262 (macos-aarch64)`, 12 jobs          | Matched the manifest |

The three *user-ffi* files also pass in the runtime sanitizer jobs, but they
build no binding there. The host C rows for macOS are still `pending` in the
[supported combinations](./COMBINATIONS.md), so the tests expect the refusal.

Tests that cross-link for `linux-aarch64-musl` skip in the sanitizer jobs, which
have no Zig. The ThreadSanitizer test of [F4-09](./F4-09.md) skips on macOS in
every job, so its race evidence comes from Linux only.


The first run
-------------

[CI run 52731047071] was the first with these fixtures. It tested commit
`5130569c7` on 2026-12-30, had no `optimized` FFI build, and failed one test,
`composed private FFI entries use the pinned runtime archive`. A user module
that imported a private binding was refused, as it must be, but with a
missing-file error instead of the private-input diagnostic. The macOS temporary
directory is reached through a link, and the guard compared the registered path
with the importer's real path. Commit `1e2f76a17` compares the real path as
well, and the test passed in every macOS job of the second run.

[CI run 52731047071]: https://github.com/dahlia/oseo/actions/runs/52731047071


What stays open
---------------

 -  The [F6-04 test](../../../tests/ffi-combinations.test.ts) has run on macOS
    only in `checked` Zig builds. A row of the supported combinations covers
    each of its configurations, so the macOS rows keep their status. Commit
    `eefe8336d` adds that test to the optimized and the runtime sanitizer jobs.
 -  The FFI property files have no `optimized` run on macOS.
 -  No stack or slot figure was taken on macOS.
