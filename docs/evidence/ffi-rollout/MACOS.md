macOS execution of the FFI units
================================

[CI run 52731047071] is the first that executed the FFI units on
`macos-aarch64`. It tested commit `5130569c7` on 2026-12-30. Every FFI fixture
of that commit passed there in a `checked` build except one, whose cause has
since been fixed. The run says little about `optimized` builds. The
`exec-macos` lane of the [work graph](./WORK-GRAPH.md#evidence-lanes) needs
both configurations, so it stays open.

This record takes precedence over the unit records, which were written before
the run and still list macOS execution as open.

[CI run 52731047071]: https://github.com/dahlia/oseo/actions/runs/52731047071


What ran
--------

| Evidence                                                  | Jobs                                        | Result               |
| --------------------------------------------------------- | ------------------------------------------- | -------------------- |
| The 23 _tests/runtime-ffi-\*.test.ts_ files, `checked`    | `test (macos-latest, node, 1/7)` to `7/7`   | Passed               |
| The same files with the host C compiler and sanitizers    | `host C sanitizers (macOS, runtime)`, both  | Passed               |
| The nine FFI property files, ordinary case budget         | the Node.js jobs and the property sanitizer | Passed               |
| The same files at ten times the case budget               | `native support`, 12 jobs                   | Passed               |
| *user-ffi-root.test.ts*, *verified-native-inputs.test.ts* | the Node.js jobs                            | Passed               |
| The composed private entries                              | `test (macos-latest, node, 5/7)`, `deno`    | Failed, see below    |
| The reviewed test262 corpus, `checked`                    | `test262 (macos-aarch64)`, 12 jobs          | Matched the manifest |

Some of these files hold a cross-link test for `linux-aarch64-musl`. Those
tests skip in the sanitizer jobs, which have no Zig. The ThreadSanitizer test
of [F4-09](./F4-09.md) skips on macOS in every job, so its race evidence comes
from Linux only.


The failure
-----------

`composed private FFI entries use the pinned runtime archive` failed under
Node.js and Deno. A user module that imported a private binding was refused, as
it must be, but with a missing-file error instead of the private-input
diagnostic. The macOS temporary directory is reached through a link, and the
guard compared the registered path with the importer's real path. Commit
`1e2f76a17` compares the real path as well. A linked directory reproduces the
failure on Linux, where the test now passes. The macOS jobs have not run the
fix yet.

The test stops at that assertion, so the build steps after it have no result
from Zig on macOS. The whole test passed in the runtime sanitizer job, whose
temporary directory is not reached through a link.


What stays open
---------------

The Node.js jobs build most fixtures only as `checked`. The `native optimized`
jobs now also run `mise run test:runtime:optimized`, which covers the runtime
and FFI fixtures. Their first macOS result comes with the next run. Until then
the macOS rows in the [supported combinations](./COMBINATIONS.md) keep their
status, because a row covers both configurations.

No stack or slot figure was taken on macOS. F7-01 to F7-03 landed after the
tested commit, so they have no macOS result.
