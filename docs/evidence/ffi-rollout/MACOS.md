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

The three *user-ffi* files also passed in the runtime sanitizer jobs, but they
built no binding there. The host C rows for macOS were `pending` at that commit,
so the tests expected the refusal.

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


Supported combinations
----------------------

Commit `eefe8336d` added the
[F6-04 test](../../../tests/ffi-combinations.test.ts) to the optimized and the
runtime sanitizer jobs. [CI run 52992039789] tested that commit on 2026-12-31
and 2027-01-01, on the `macos-15-arm64` image. The test builds one program with
every provider kind its lane has a row for, runs it, and compares the providers
and the shared libraries of the image with the rows. The
[digest probe](./F4-10.md) ran in the same jobs or, for `checked` Zig builds,
in another Node.js job.

| Rows                                             | Build                 | F6-04 test                                             | Digest probe                                       |
| ------------------------------------------------ | --------------------- | ------------------------------------------------------ | -------------------------------------------------- |
| `zig`: `system`, `bundled`, `sdk`, CommonCrypto  | `checked`             | [`test (macos-latest, node, 3/7)`][checked-rows]       | [`test (macos-latest, node, 2/7)`][checked-digest] |
| `zig`: `system`, `bundled`, `sdk`, CommonCrypto  | `optimized`           | [`native optimized (macos-aarch64, 1/3)`][optimized]   | The same job                                       |
| `host-cc`: `system`, `bundled`, and CommonCrypto | `checked`, sanitizers | [`host C sanitizers (macOS, runtime, 1/2)`][sanitizer] | The same job                                       |

The F6-04 test and the digest probe passed, and the change that adds this
section marks the rows `executed` in the
[supported combinations](./COMBINATIONS.md). In each job the digest probe
reported that its symbols came from */usr/lib/system/libcommonCrypto.dylib*.
The host C compiler was Apple Clang 17.0.0 from Xcode 16.4.

The run as a whole failed. Two of its failed jobs were macOS jobs with FFI
tests, and in both the test was wrong:

 -  `native optimized (macos-aarch64, 2/3)`: a test expected a linked symbol
    that an optimized Mach-O link drops, because nothing refers to it.
 -  `host C sanitizers (macOS, runtime, 2/2)`: two tests of
    [symbol provenance](./F6-02.md) built with a provider SDK, for which the
    host C compiler has no row on macOS. The build refused it, as it must.

A third macOS job, `test262 (macos-aarch64, 6/12)`, failed before any test ran,
because a package download returned `404 Not Found`. The remaining failures
were a Windows job and the job that collects the native results.

[CI run 52992039789]: https://github.com/dahlia/oseo/actions/runs/52992039789
[checked-rows]: https://github.com/dahlia/oseo/actions/runs/52992039789/job/164077692122
[checked-digest]: https://github.com/dahlia/oseo/actions/runs/52992039789/job/164077692420
[optimized]: https://github.com/dahlia/oseo/actions/runs/52992039789/job/164077692529
[sanitizer]: https://github.com/dahlia/oseo/actions/runs/52992039789/job/164259883397


Stack use of `math-scalar`
--------------------------

The first
[stack comparison on an Apple M1](../scalar-math/adoption/MACOS-STACK.md#result)
tested the packaged unit against the C control in both Zig builds and with
Apple Clang and sanitizers. Of 1,374 `peak-stack` comparisons, 19
failed, all in the two Zig builds. Callback displacements,
live-call counts, and the limit tests matched in all builds. Dispatch 22 of the
optimized mixed program with ordinary collection used 896 bytes against 576 in
C. The CI jobs above tested execution and did not measure these peaks.

The maintainer approved a
[second attempt](../scalar-math/adoption/MACOS-SECOND.md#result) on
2027-01-02. It passed on the same M1. In Zig, every executable peak and
every displacement at a library entry matched C. Requests and free order
matched too. This rule does not bound stack use inside libraries. Zig
whole-dispatch peaks rose in 17 pairs and fell in 13. All 458 Clang peaks
matched under the original rule.


What stays open
---------------

 -  No provider SDK was built with the host C compiler on macOS, and no row
    admits one.
 -  The *user-ffi-root* tests passed under the host C compiler in
    [a later run][root] at `0462861f8`: 23 passed, and the static musl
    cross-link was skipped. That lane emits the C of a system binding and
    refuses SDK bindings. It does not execute the system binding.
 -  The FFI property files have no `optimized` run on macOS.
 -  Only `math-scalar` has stack and slot figures on macOS.

[root]: https://github.com/dahlia/oseo/actions/runs/53112770105/job/164608759226
