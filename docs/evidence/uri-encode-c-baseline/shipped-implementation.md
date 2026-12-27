Shipped URI Encode
==================

`ae470c90a08976af0f95967c7f3f809d7ea827e1` moves the Encode scan into
[`uri-encode.ts.txt`](../../../packages/runtime-c/runtime-src/uri-encode.ts.txt)
and includes the 14,469-byte generated C header in the ordinary runtime
asset list. The [C control](./README.md) is
`f9aefbba7c9c9b776020c6a772fc00ef875a03f3`.

Ten of the [twenty boundary operations] move. The TypeScript body owns
the ASCII and surrogate decisions, code-point construction, UTF-8
encoding, and digit formatting. The compiler owns the direct UTF-16
loads, the kept-unit and escaped-triplet append calls, and the check
that returns the first failed append. The ordinary C dispatcher keeps
operand conversion, String allocation, and the called function's realm
errors. The static header enters the usual runtime asset, archive, and
ABI paths. The runtime version is `m5-161`.

`mise run runtime:uri-scan:update` regenerates the header from the
checked-in source. Both compiler hosts reproduced the bytes.
`check:uri-scan` checks them against the ordinary asset. The source SHA
and generator name are in the header with the MIT notice. Node.js and
Deno exercise native archive identity and collection behavior. The
Deno distribution test reads the staged runtime through its HTTP asset
URLs and checks that a missing header reaches the caller as a build
failure. The installed npm CLI and the offline Linux SEA both ran a
program through `encodeURI()` and `encodeURIComponent()`.

[twenty boundary operations]: ./PROTOCOL.md#handwritten-c-boundary


Native code comparison
----------------------

Compared with the qualified scan in
`228621d051550239e26d06647369465b5d78fc7a`, both preprocessed URI
translation units have the same 24,818 tokens after discarding token
locations. The Zig 0.17.1 optimized x86-64 object files matched after
removing debug information. GCC 16.2.1 emitted the same checked x86-64
instructions, code and unwind relocations, and stack object layouts.
Source positions in its sanitizer diagnostics and the order of sanitizer
global labels changed. The private String header and *runtime\_string.c*
were byte-identical. These comparisons tie the earlier paired stack-use
measurements to the shipped scan.

The failure tests exercise a private 256-unit cap and injected allocation
failure at an escaped triplet. The second triplet's failed reservation
ends the scan and the dispatcher releases the builder. These observations
use short programs and bounded inputs.


Native host verification
------------------------

On Linux x86-64, `mise run check` and `mise run test` passed.
Node.js reported 4,762 passes and zero failures across 4,776 tests.
The Deno lane passed. The checked and optimized configurations each
matched Node.js and Deno on 508 native fixtures. Each configuration
also compiled, linked, and inspected 509 Linux AArch64 musl fixtures.

The [macOS verification run] checked the exact product tree on macOS
ARM64. The two jobs passed with Node.js and Deno in checked and
optimized native builds.

The extended property gate passed both package seeds under Node.js and
Deno and all 361 native tests.

The exact product also regenerated all 43,007 reviewed test262
observations on Linux x86-64. It recorded 36,408 passes, 4,480 expected
negatives and 2,119 unsupported tests. It rewrote none of the 8,556
manifest partitions. The ordinary gate matched all 43,007 observations
against the manifest with zero retries.

The [initial main CI run] exposed a Windows argument-splitting bug in
the Deno task's test filter. Commit `320912ef4577b193c12d9ee15a48f54499431f4a`
uses a filter without spaces. The [Windows verification run] passed
the Deno task and selected the URI staging test. The test's native
host guard skipped execution on Windows. On Linux x86-64 the full
check and test gates passed again at the fix revision, including the
staged HTTP fixture and the full test262 observation comparison.
The [fixed main CI run] records the verification of that revision.

[macOS verification run]: https://github.com/dahlia/oseo/actions/runs/51974259398
[initial main CI run]: https://github.com/dahlia/oseo/actions/runs/52007093967
[Windows verification run]: https://github.com/dahlia/oseo/actions/runs/52009700433
[fixed main CI run]: https://github.com/dahlia/oseo/actions/runs/52041540268


Shipped runtime comparison
--------------------------

On December 27, 2026, the C control
`f9aefbba7c9c9b776020c6a772fc00ef875a03f3` and the shipped runtime
`ae470c90a08976af0f95967c7f3f809d7ea827e1` ran on one Linux EC2
`c7i.2xlarge` with an Intel Xeon Platinum 8488C. Both used the public
CLI with its default runtime, optimized builds, Node.js 24.22.3 and Zig
0.17.1. The native calls ran on CPU 2. No concurrent benchmark or gate
ran on its sibling, CPU 6. The 8 GiB cgroup had no swap and reported no OOM
kills.

| Metric                        | Shipped/C | Limit |
| ----------------------------- | --------: | ----: |
| Primitive call                |     0.992 |  1.10 |
| Coercion call                 |     0.991 |  1.10 |
| Long call                     |     0.899 |  1.10 |
| Error call                    |     0.992 |  1.10 |
| Cold build                    |     1.003 |  1.15 |
| Warm build                    |     0.978 |  1.10 |
| Largest executable size ratio |  1.001274 |  1.01 |

The largest median absolute deviation divided by the median was 0.33%
for calls and 2.59% for builds. All six timing and four executable size
limits passed in the first comparison. Each warm build opened the
archive produced by its cold build, and the three other workload builds
on each side linked the cached archive with one Zig invocation.
The [raw samples](./shipped-paired-ec2.json.txt) retain the input and runner
fingerprints, archive identities, timings and sizes.

The original memory incident occurred while running the flat
concatenation probe on the long-input proxy. Each append copied the
existing output into a new String. Without forced collection, the
intermediates survived until the context was destroyed. The shipped scan
appends to one growing native buffer.

Build the CLI at each revision with `mise run build`. Run each side of
the Linux replay on the same host and toolchain, inside its own bounded
scope. The scope limits memory across the entire process tree and the
deadline ends the measurement if a child stalls.

~~~~ sh
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 8m mise exec -- python3 \
  docs/evidence/uri-encode-c-baseline/measure.py > results.json
~~~~


Reverting to the C runtime
--------------------------

A test checkout reverted the adoption with
`ccd1530f15c04626a4691c8fa390e60974a5020c0`. Its file tree matches the
C control. It restored the `m5-160` ABI, the C runtime asset bytes,
and both checked and optimized archive keys under the same toolchain
environment. Starting with empty archive caches, Node.js and Deno each
passed the six focused Encode tests. The URI handling native fixture
matched both host observations on Linux x86-64 and passed the Linux
AArch64 static compile-link and inspection.

Reverting both the Windows task fix and the adoption in reverse order
also restored the exact C control tree at
`a8ec5324e71f9f27d6e412e3837b2e06f06e0464`.
