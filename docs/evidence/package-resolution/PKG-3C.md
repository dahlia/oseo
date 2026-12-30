PKG-3C installed ESM scenarios
==============================

Rung 1a exercises three published versions through their root exports. The
[offline fixture](../../../tests/package-rung-1a.test.ts) uses the original
package files and independent expected output for each consumer. This record
covers those inputs under the
[installed resolver contract](../../adr/0033-installed-package-resolution.md).
All three scenarios passed on `macos-aarch64` under Node.js, in
[CI run 52731047071]. Step 3 remains open while its checkpoint gates are
pending.
The [package rules record](./PKG-3A.md) covers the resolver behavior that the
corpus uses.

[CI run 52731047071]: https://github.com/dahlia/oseo/actions/runs/52731047071


Install provenance
------------------

The separate install used Node.js 26.15.1 and npm 11.21.3 with a newly created
scratch directory. Its
[input manifest](../../../tests/fixtures/package-rung-1a/package.json) pins
exact versions and all three packages have zero dependencies. The canonical npm
registry returned `200 OK` for each versioned metadata request. The names,
versions, tarball URLs, and SHA-512 integrity values matched the generated npm
lockfile. Each archive matched its recorded SHA-512 and legacy SHA-1 digests.
All 32 installed files matched the uncompressed archive files byte for byte.

| Version and registry metadata    | SHA-512 integrity                                                                                 |  Bytes | Terms        |
| -------------------------------- | ------------------------------------------------------------------------------------------------- | -----: | ------------ |
| [`cookie@2.0.1`][cookie]         | `sha512-yuToqVvRrj6pfDXREyQAAv8SkAEk/8GS3jQRTiUMm66TVtBYmqQeoEjL2Lmq8Rpo6271vH76InTChTitEAm65w==` | 13,277 | MIT          |
| [`regexparam@3.0.0`][regexparam] | `sha512-RSYAtP31mvYLkAHrOlh25pCNQ5hWnT106VukGaaFfuJrZFkGRX5GhUAdPqpSDXxOhA2c4akmRuplv1mRqnBn6Q==` |  5,575 | MIT          |
| [`smol-toml@1.9.1`][smol-toml]   | `sha512-j7WyPdf0CJoutMzMoPLF/bVXHtKZIT9Rb4eGeEbWw8X2t5oirjPgpL+OpaENZrILYaXqYwnVH+qgUwVbl+pUJQ==` | 31,492 | BSD-3-Clause |

The ordinary run extracts one verified tarball into a fresh *node\_modules/*
tree for each scenario. The three archives total 50,344 bytes. Keeping the
whole archives preserves the manifest, inactive entries, metadata, and source
bytes selected by npm. The test needs neither a registry request nor
a package-manager invocation. Deno's reference process uses its manual
*node\_modules/* mode with remote loading disabled. The archives retain their
upstream licenses and notices. Each license is also readable next to its
archive. The archives are test inputs and carry their upstream terms. The
repository's
[runtime support license inventory](../../runtime-support-surface.md) governs
Oseo-authored output. The test and consumer programs use the repository
default, GPL-3.0-or-later.

The npm lockfile has version 3 and SHA-256
`503a9f403ce5683c74a71562a671fbcecff9f964883101c5db2cd75c2c47178d`.
Generate it and install in scratch with the recorded tool versions. Run the
following from the Oseo root with the laboratory Node.js and npm on the path.

~~~~ sh
scratch=$(mktemp -d)
export TMPDIR="$scratch"
cp tests/fixtures/package-rung-1a/package.json "$scratch"
cd "$scratch"
npm install --package-lock-only --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org/ --cache="$scratch/npm-cache"
npm ci --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org/ --cache="$scratch/npm-cache"
sha256sum package-lock.json
~~~~

The scratch install is separate from Oseo's pnpm workspace. Registry metadata
and archive verification can be repeated with GET requests to the three
version URLs and their `dist.tarball` URLs. The test checks the SHA-512 of the
vendored bytes before extraction.

[cookie]: https://registry.npmjs.org/cookie/2.0.1
[regexparam]: https://registry.npmjs.org/regexparam/3.0.0
[smol-toml]: https://registry.npmjs.org/smol-toml/1.9.1


Scenario observations
---------------------

The final run used Oseo 0.2.0 at `3a8edf7e7` with runtime ABI `m5-172`
and Zig 0.17.1.
The execution references and compiler hosts are Node.js 24.22.3 and Deno 2.9.8.
The active conditions were `import` and `oseo`, with `default` unconditional.
Each scenario has one instance rooted at the real directory
`<app-url>/node_modules/<name>/`. The root request is a static ESM import of
the corresponding bare name. The traces use `<app-url>` for the real file URL
of the project directory and `<app-path>` for its filesystem path. The graph's
module visits, manifest digests, request ranges, and source digests appear in
the linked traces.

| Package                                      | Export key and path | Selected entry and graph                                 | Observed output                                                                                                               |
| -------------------------------------------- | ------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [`cookie`](./PKG-3C-cookie.json.txt)         | `.`, `[]`           | `dist/index.js` via string `exports`, one package module | First duplicate wins, percent decoding yields `hello world`, and serialization prints `greeting=hello%20world; theme=light`.  |
| [`regexparam`](./PKG-3C-regexparam.json.txt) | `.`, `["import"]`   | `dist/index.mjs`, one package module                     | `/books/42/intro` matches and captures `42` and `intro`, `/authors/42` fails, and injection with only `id` gives `/books/42`. |
| [`smol-toml`](./PKG-3C-smol-toml.json.txt)   | `.`, `["import"]`   | `dist/index.js` and eight relative modules               | Parsing returns title `Oseo` and ports `[80,443]`. A serialize-parse round trip preserves the nested values.                  |

For all three consumers, Node.js, Deno, and the `linux-x86_64-gnu` executables
exited zero with empty standard error and the expected standard output. Both
compiler hosts passed checked and optimized builds with specialization enabled
and disabled. Each host also reported no package diagnostics and produced
three checked and three optimized `linux-aarch64-musl` cross-links with
specialization enabled. All six images per host were little-endian ELF64
AArch64 executables without a dynamic or interpreter segment. The harness
removed the project directory before running the retained native images and
verified that each working directory contained only the executable.

The negative fixture imports a synthetic installed package whose entry
requests a test FFI declaration, then a registered private runtime entry in
a separate build. Each request must fail at the installed importer, with an
empty emission. The accepted resolver continues to deny these routes under
the package boundary.


Integration checks
------------------

The Node.js and Deno focused runs each passed 23 tests, including the
resolution-trace regressions. Both passed with networking disabled in a Linux
network namespace. The three placeholder-normalized traces matched across
compiler hosts and across the runtime integration merge.

The [FFI identity probe](../ffi-rollout/version-1-identity.ts) reported the
same 30 lines before and after the fixture commit on ABI `m5-171`. This
covers adapter bytes and archive keys across three targets and both build
configurations. The separate scalar runtime integration advanced the ABI and
changed those identities. After the merge, Node.js and Deno again produced
identical probe output, and the fixture branch's product sources match
`rtm-integration`.

The macOS Node.js shard model reached 2,414 seconds with the fixture and
scalar runtime entries before the headroom change. The modeled limit is
2,400 seconds including setup. After `3d1a23441` added a seventh macOS shard,
the maximum is 2,100 seconds on macOS and 2,227 on Linux. The fixture weights
and the modeled limit stayed fixed. Replay the scheduling check with
`mise exec -- node --test tests/node-shard.test.ts`.


Replay
------

Build the workspace once, then run the focused file under each compiler host.
The ordinary Node.js shards discover the test file. The `test_macos_deno`
job runs `mise run test:deno`, which invokes the same test explicitly. On
macOS AArch64, both compiler hosts select that native target. The separate
cross-link check runs from Linux x86-64.

~~~~ sh
mise run build
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 15m mise exec -- node --test \
  --test-concurrency=1 tests/package-rung-1a.test.ts
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 15m mise exec -- deno test -A \
  tests/package-rung-1a.test.ts
~~~~

On macOS, run the commands beginning at `mise exec` inside the native CI jobs.
Set `OSEO_PACKAGE_RUNG_TRACE=1` to print the placeholder-normalized traces.
The test compares raw traces across build policies and targets, and the Deno
test compares the two host adapters against the same tree.

Native `macos-aarch64` execution, exclusive-host measurements, and the full
checkpoint gates are open. The Linux workstation is shared and contributes
no decision timings. The Node.js shard model uses 232 seconds on Linux,
following its 2.574 scaling factor for a loaded 89.6-second case sum. The
60-second macOS estimate uses the share of that sum for twelve native builds
out of eighteen Linux builds. These estimates are scheduling inputs pending
matching CI observations.
