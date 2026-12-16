CI bootstrap with mise
======================

This wrapper delegates tool installation, environment export, Windows shims,
and archive signature verification to `jdx/mise-action` v5.6.2. The action
extracts Windows archives with PowerShell. The wrapper adds bounded
transport retries and checks restored mise binaries before upstream setup
can execute them. The cache covers mise's entire data directory.

The wrapper resolves `https://mise.jdx.dev/VERSION` once per job, then restores
a separate metadata cache for that exact release and target. This cache holds
the original *SHASUMS256.txt* and its minisign signature. Every restore must
verify the checksum signature and the trusted-comment signature against mise's
release key before selecting the checksum for the exact version, OS, and
architecture. A valid exact metadata hit needs no checksum or signature HTTP
request. Latest-version discovery still requires the official VERSION endpoint;
an unavailable endpoint never selects an older release.

On a metadata miss, the wrapper downloads both files from that exact official
GitHub release with bounded retries and saves them only after verification.
The metadata cache has its own schema namespace and a fixed job-temporary path.
Non-exact restores are discarded. An exact hit with a missing counterpart,
invalid signature, or absent selected asset fails without a download fallback.
The cache service and its key supply no checksum authority. These static
downloads make no GitHub REST API requests.

The data cache key includes the asset name and hash, runner image, configuration
hash, install arguments, and `MISE_ENV`. The `oseo-mise-v2-` prefix
starts with v5 caches, which store the signed checksum files v5 uses to
verify a restored binary. The job starts with an empty cache directory
under `runner.temp`. The wrapper discards prefix restores and fails an
exact restore with missing or incorrect binary bytes before mise runs.
The wrapper owns restores and saves and disables the upstream cache. It
saves on a miss after tool installation succeeds, before payload tests.
On misses, the upstream action verifies release archive signatures. The
upstream `sha256` input would disable that verification.

`MISE_DATA_DIR` points subsequent job steps at the restored tools.
`CURL_HOME` applies only to upstream setup and contains no credentials.
Upstream stages downloads and extraction under `RUNNER_TEMP`, falling
back to `os.tmpdir()`, and moves the executable and Windows shim into
place. The wrapper also sets `TMPDIR`, `TMP`, and `TEMP` to `runner.temp`
for child processes of the setup step. This keeps their temporary files
on the same drive as the install directory when the Windows system temp
directory uses a different drive. Later steps retain their inherited temp
environment.
The curl configuration adds two retries with a five-second delay and
a seventy-second window for starting retries. The action sets a
thirty-second connection timeout. Its download limit is two minutes for
text and twenty minutes for archives and binaries. It stops a transfer
that stays below 1 KiB/s for a minute. The action retries a failed
download up to five times, with randomized delays capped at two, four,
eight, sixteen, and thirty seconds. The wrapper downloads metadata in
four attempts with ten-second deadlines and delays of two, four, and
eight seconds. Exhausted retries and integrity failures fail the job.
The existing job timeouts still apply.

Checksum selection covers Linux glibc, macOS, and Windows, each on x64 or
arm64.
The workflow's existing hosted and self-hosted placement is unchanged.


Deno download routing
---------------------

Only the upstream setup step receives `MISE_URL_REPLACEMENTS`. Anchored
regex rules route the Deno 2.9.7 and 2.9.8 macOS arm64 ZIPs and their adjacent
*.sha256sum* from `dl.deno.land` to the same assets in the official
`denoland/deno` GitHub release. Both URLs must match in full, including the
version, architecture, OS, and suffix. Other requests keep their existing
routes. The setting is not exported to later steps or written to mise config.

Self-hosted Mac native-support jobs temporarily use a `MISE_DENO_VERSION`
override for reference execution. The setup cache key includes this override
so the job restores the right installation without displacing the default.

The rules use mise's `regex:` prefix, `^` start anchor, escaped literal dots,
and Rust's `\z` end anchor. mise replaces the first regex match and stops
at the first rule that produces a different valid URL; rules do not chain.
Plain substring rules would also rewrite longer URLs and are not used here.
This behavior is documented and implemented in mise v2026.11.6; discovery
still selects the current mise release rather than pinning that version.

The published checksum bodies from both official endpoints were byte-identical
at inspection. This is metadata evidence, not proof of a complete ZIP transfer
or a successful macOS installation. Deno's existing published-checksum and
installation path still runs. The rules supply no checksum, add no exception
for missing checksums, and do not suppress verification failures. Transport
recovery remains
unverified until an authorized CI run completes setup and its required gates.

The regression fixture models these literal routing rules with JavaScript
regexes. It translates Rust's `\z` to a strict JavaScript end assertion;
it does not validate arbitrary Rust regex syntax, URL parsing, credentials,
HTTP behavior, or mise's Deno checksum implementation. Existing bootstrap
fixtures separately cover metadata signatures, binary hashes, and cache
rejection. The authoritative matching implementation is
[`apply_url_replacements()`][url-source], and the setting is described in
[the mise URL replacement documentation][url-doc].

[url-source]: https://github.com/jdx/mise/blob/v2026.11.6/crates/mise-util/src/http.rs#L3460-L3510
[url-doc]: https://github.com/jdx/mise/blob/v2026.11.6/docs/url-replacements.md


Source contract
---------------

The [action metadata] and [implementation] describe the pinned v5.6.2
revision. With an explicit version, the action verifies a restored binary
against the signed checksums for that release before running it. On a
cache miss, archive verification also fetches Sigstore trust metadata
through the action's Node.js client. The curl configuration does not
control those requests.

[action metadata]: https://github.com/jdx/mise-action/blob/409a78585f16b1cb5a75497118d8054c35839b01/action.yml
[implementation]: https://github.com/jdx/mise-action/blob/409a78585f16b1cb5a75497118d8054c35839b01/src/index.ts
