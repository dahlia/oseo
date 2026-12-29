Package resolution delivery steps 2 and 3
=========================================

This handoff follows the [delivery order in *PLAN-PKG.md*][delivery].
Start implementation after the maintainer accepts
[ADR 0033](../../adr/0033-installed-package-resolution.md). The
[FFI definitions](./FFI-PROPOSAL.md) need a separate decision. Neither
package delivery step implements approvals or opens the package preview.

Before dispatching parallel workers, agree on the resolver result and
trace fields in ADR 0033, the read-only index operations, and the host
factory signature. The graph worker owns the compiler types. The index
worker owns the host types. After these workers agree on the interfaces,
they can implement and test their sides independently.

[delivery]: ../../../PLAN-PKG.md#delivery-order


Step 2: Host boundary and observations
--------------------------------------

| Unit                              | File ownership                                                                                                                                                                                                                                                                                                                                                            | Dependencies                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| PKG-2A, compiler graph            | *packages/compiler/src/syntax.ts*, *source.ts*, *modules.ts*, *index.ts*, and new *module-resolution-trace.ts* in that directory, plus *packages/compiler/tests/modules.test.ts* and *source.test.ts*.                                                                                                                                                                    | Accepted ADR and coordination with the FFI owner of *modules.ts*.                                            |
| PKG-2B, host index                | New *packages/host/src/package-index.ts*, *package-resolution.ts*, and *packages/host/tests/package-index.test.ts* and *package-resolution.test.ts*. The worker owns the new host factory's export in *packages/host/src/index.ts*.                                                                                                                                       | Accepted ADR and the shared boundary agreed with PKG-2A.                                                     |
| PKG-2C, composition and migration | `fileModuleResolver` in *packages/host/src/index.ts*, *packages/cli/src/index.ts*, *packages/cli/src/private-runtime.ts*, *packages/compiler/src/compile.ts* and *private-uri-scan-registry.ts* as needed, *packages/host/tests/index.test.ts*, affected resolver callers and test doubles under *tests/* and *tools/*, and new *tests/package-resolution-trace.test.ts*. | Coordinate the boundary with PKG-2A and PKG-2B. Clear any existing FFI ownership before editing their files. |

PKG-2A changes the resolver to return a promise, awaits requests in order
in both graph entry points, and adds the optional diagnostic field and
separate trace result. Keep the original occurrence and referrer kinds
that linking and FFI checks use. Use delayed mock resolutions to verify
ordering and a graph containing a cycle, aliases, repeated imports,
re-exports, and a discovery edge. Inject failure at attribute checking,
resolution, source loading, and parsing. Assert that each failure keeps
its earlier observations and source location and omits the executable
graph. Test a failed module reached through more than one request, a
Script referrer with the same ID as a module, and a later link failure
that still has discovery evidence. Keep the existing rendered first
lines and note ordering for non-package failures.

PKG-2B adds an on-demand index for file status, real paths, package scopes
and manifests, and source bytes. Check that an absent file, an unreadable
file, and malformed JSON yield distinct observations. Memoize raw byte
reads and digests per build, then construct a fresh index to observe
manifest, source, and symlink edits between builds. Use fixture index
inputs to test the shared resolver core without a filesystem and
temporary trees to test both host adapters. Step 2 still uses exact
relative resolution and existing synthetic modules. Test symlink aliases
of the entry and of a dependency, a symlink loop, percent encodings,
queries and fragments, and hard links with distinct real paths. Keep
filesystem operations out of compiler core.

PKG-2C wires the same index to the host resolver and loader at public
composition points. Keep CLI entry text, goal selection, canonical ID
and observed digest tied to the same read, including with a Script
referrer. Give the host's entry policy a way to classify an installed
entry before the CLI chooses a frontend goal in step 3. Preserve the
closed snapshot callers, which may use synthetic
file URLs with no matching disk file. Migrate their resolver callbacks
to the async contract without introducing installed-package lookup.
Audit direct calls to `fileModuleResolver.resolve()`, including the
snapshot traversal in *tools/test262.ts*, and typed or inferred graph
resolver test doubles. Leave existing alias, cycle, live-binding and
JSON assertions intact while adapting their setup to await the API.
Keep private runtime and FFI guards in the call path. Compare generated
adapters and archive keys using the existing
[FFI identity probe](../ffi-rollout/F6-01.md#evidence-and-replay).

PKG-2C owns the CLI diagnostic changes in
[*PLAN-CLI.md*](../../../PLAN-CLI.md#delivery-order). Render
every graph diagnostic and its provenance notes in the change that
lands the observation model. Keep diagnostic order stable and test
multiple failures through the CLI.


Step 3: Installed ESM and first corpus checkpoint
-------------------------------------------------

| Unit                                          | File ownership                                                                                                                                                                                                                                                                        | Dependencies                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| PKG-3A, package rules                         | *packages/host/src/package-resolution.ts*, new *packages/host/src/package-target.ts*, *package-format.ts* and their package tests, plus additive index operations in *package-index.ts* if needed.                                                                                    | Step 2 complete.                                                                                |
| PKG-3B, integration and differential fixtures | New *tests/package-resolution.test.ts*, *tests/fixtures/package-resolution/* and *packages/host/tests/package-resolution.property.test.ts*. The earlier trace test remains available as a regression check.                                                                           | Step 2 complete and the PKG-3A API agreed. Fixture work can proceed while PKG-3A implements it. |
| PKG-3C, rung 1a and checkpoint                | New *tests/package-rung-1a.test.ts*, *tests/fixtures/package-rung-1a/*, and scenario records in this directory. Owns the checkpoint changes in *PLAN-PKG.md*, *ROADMAP.md*, *DESIGN.md*, *docs/using/cli.md*, *packages/host/README.md*, and *docs/evidence/package-audit/README.md*. | PKG-3A and PKG-3B for recorded results. Can prepare the pinned scenario inputs in parallel.     |

PKG-3A implements bare and scoped lookup, package scope, both maps,
self-reference, local absolute file URLs, selection validation, the
legacy fallback, and the format findings. Split package target evaluation
from the file probes. Exercise nested conditions with no match, numeric
keys, subpath map shape errors, and pattern trailers and tie-breaking.
Exercise arrays where an invalid entry is followed by null or no match,
null is followed by invalid or valid, and the selected file is missing.
Exercise the `require`-only finding with a hypothetical missing file,
an invalid hypothetical target, and an explicit `import` block.
Distinguish absence
from a blocked package and prove that a failing nearest copy cannot fall
through to a higher copy. Cover external `imports` targets originating
at the manifest, lookups crossing a *node\_modules/* boundary, and
escape attempts through substitution and real-path resolution.
For an array that starts with an external `imports` target, verify
fallback on an invalid target in the selected dependency's `exports`.
Verify no fallback for a missing package, an unexported subpath, or
a selected file that does not exist.
Exercise a double slash in a local target and in a wildcard
substitution. The first selected target wins, including when its
file is missing and a later array entry would resolve.
Probe formats with nested `type`, scope without `type`, an ambiguous
*.js* file, *.cjs*, *.node*, *.cts*, JSON with and without attributes,
executable TypeScript and declaration-only files. Preserve the
current explicit built-ins and classify other `node:` requests.

PKG-3A coordinates the extra-condition CLI option with the CLI owner
for PKG-2C. Land it with the package target selection rules under
[*PLAN-CLI.md*](../../../PLAN-CLI.md#delivery-order). Keep the command
parsing and integration coverage with the CLI owner. Verify explicit
conditions, manifest order, and rejection of `types`.

PKG-3B builds npm-style hoisted and nested installs and a pnpm-style
symlink tree in private temporary directories. Include two versions of
one name, equal-version copies with different peer placements, aliases
to one real root, and a dependency visible only from pnpm's real
location. Exercise a linked workspace outside *node\_modules/* as
both a direct file and a bare package in both discovery orders.
Require consistent scope, format, and outgoing lookups, or a failed
graph. Cover a manifestless workspace, a matching self-reference
shadowed by a nested installed copy, a blocked self-reference, and
fallback when `exports` is absent or null. Keep the pnpm peer lookup
passing while local symlinks out of the selected root or into its
nested *node\_modules/* fail. Run the same source tests on Node.js and Deno
using an identical tree and compare success and failure traces. Exercise bare
literal `import()` from both a module and a Script, keeping its discovery-only
behavior. Include an early representative failure from the audited cases, with
the full negative corpus left to step 4.

For the host property suite, generate admission-valid maps and request
sites as structure, then print manifests and files. Compare selected
paths or failure classes with a subprocess using the pinned Node.js
24.22.3 resolver and written test conditions. Keep Node.js intrinsic
conditions out of the equivalent generator domain. Test the intentional
differences separately, including a package found only by probing
*node\_modules/node\_modules/*. Use one reserved seed block, stable seed slots
for the generated domains, bounded fixture sizes, and the repository's
replay metadata. The same generator and Node.js oracle run from both
compiler hosts. This subprocess is test infrastructure only.

PKG-3C pins `cookie` 2.0.1, `regexparam` 3.0.0, and `smol-toml`
1.9.1 from the rung 1a ladder. Record installs from a pinned dependency
tree, its install command and tool version, and integrity and lockfile
evidence outside Oseo. Keep the ordinary fixture run offline. Pin
independent expected observations, compare Node.js and Deno, then run
the native programs in a directory with neither sources nor
*node\_modules/*, using both specialization policies. Use checked and
optimized builds on `linux-x86_64-gnu` and `macos-aarch64`, with a
separate `linux-aarch64-musl` cross-link and inspection. Select target and
toolchain through the repository's native test helpers and host skip guards.

For each scenario publish the version, install input, entry subpath,
compiler version, target, conditions and selected map path, modules and
real-path instances reached, trace and diagnostics, and replay commands.
Only a run on the matching target counts as native execution. macOS
and any exclusive-host measurement must stay open until the matching
evidence exists. Report a failure with the exact criterion, observation,
replay, and reopening condition. Step 3 closes when rung 1a has the
required evidence under the accepted contract.


Shared files and serialization
------------------------------

| Shared surface                                                             | Merge rule                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| *packages/compiler/src/modules.ts* and public compiler exports             | PKG-2A owns the resolver and trace change. Obtain coordinator clearance under the F4-01 reservation before dispatch. Preserve existing FFI edge identities and private guard calls. Append public exports without replacing another unit's entries.                                                                                                         |
| *packages/host/src/index.ts* and CLI composition                           | PKG-2B owns the new host factory export, and PKG-2C owns the existing `fileModuleResolver`. Land the strict async signature from PKG-2A with the existing resolver and caller migration in one checked integration change. Coordinate the CLI merge with F6-03 and preserve its adapter bytes and archive keys. PKG-3A extends the new host resolver files. |
| *mise.toml*, *tests/property-seeds.yaml*, and shard costs                  | Reserve PKG-3B's seed block through the coordinator before the first property file. Add any necessary composed Deno line and both host weights for slow tests in the same change as those tests. Add native shard weights when the files enter that inventory. Keep weights and seed ranges from both units on merge.                                       |
| *tools/check-native-host-guards.ts* and *tests/native-host-guards.test.ts* | Reuse recognized helpers. If PKG-3C needs a new native test entry, add the helper and guard examples in the same change with coordinator clearance.                                                                                                                                                                                                         |
| Evidence and public behavior documents                                     | PKG-3C publishes the checkpoint after merging the evidence producers. Update the applicable user guide, roadmap, and evidence README with the behavior they describe. Coordinate shared sections with any other owner.                                                                                                                                      |
| Runtime components and ABI                                                 | Steps 2 and 3 need no runtime asset, adapter, C template, or ABI reservation. A new requirement goes back to the coordinator. The FFI work graph reserves ownership bullets and ABI numbers for the units that actually add those inputs. Compare the ABI values by hand at each merge.                                                                     |

Serialize traces as versioned UTF-8 JSON with stable field order. Emit
records in discovery order, every referrer's requests in source order,
and manifest records in first-read order. Sort the active condition
set by code unit. Preserve manifest key order for selection and preserve
each selection path in the trace. Use canonical file URLs and retain the
written request and pre-real-path URL. Omit unknown facts and volatile
metadata such as timestamps and process identifiers. Compare raw traces
from the same tree root. Publish a copy with a documented root
placeholder when records need to be replayable elsewhere. Keep any
case-specific probe or manifest error classification stable across hosts.

Run focused package and graph tests under both compiler hosts and
`mise run check` for each landing. The coordinator schedules
`mise run test` and any required extended property and test262 runs.
Changes in the test262 runner's dependency closure need its complete
comparison. The scoped updater cannot establish observation parity.
Report what ran after merging the current integration branch and keep
unrun gates open.
