Contributing to Oseo
====================

Thank you for helping build Oseo. The project has completed M5, measured
ECMAScript compatibility, and the post-M5 plans named in
[*ROADMAP.md*](./ROADMAP.md) continue that work. Interfaces and implementation
details will continue to change as standards, generated, and native target
evidence replaces assumptions. Small, testable changes are especially valuable
at this stage.


Before you start
----------------

Read the documents that define the current project direction:

 -  [*WHITEPAPER.md*](./WHITEPAPER.md) explains the motivation and intended
    scope.
 -  [*DESIGN.md*](./DESIGN.md) records the current architectural constraints.
 -  [*ROADMAP.md*](./ROADMAP.md) defines capability milestones and their exit
    criteria.
 -  The applicable _PLAN-\*.md_ document, when one exists, defines the scope and
    acceptance criteria for the work in progress.
 -  Architecture decision records, once introduced, explain decisions that are
    costly to reverse.

The design, roadmap, plans, and decision records are living documents. They may
change throughout development. When implementation or test evidence invalidates
a documented assumption, update the relevant document in the same change rather
than preserving an obsolete plan.


Development environment
-----------------------

Oseo uses [mise] as the entry point for development tools and repository tasks.
Start with:

~~~~ sh
mise install
mise tasks
mise run check
mise run test
~~~~

`mise install` also installs two local Git hooks through
`mise run install-hooks`. The pre-commit hook runs `mise run check`. The
commit-msg hook runs `mise run check:commit-message` on the message file Git
passes it. Repeating the install refreshes both.

For documentation-only commits, put `[ci skip]` on its own line above any
commit trailers. Do not use it on release commits.

A commit message uses a subject of 50 columns or fewer, a blank second line,
and a body wrapped at 72. The commit-msg hook does not enforce that. It rejects
a message whose subject reaches 80 columns, whose second line is not blank, or
whose body has a line past 100 columns that wrapping could have shortened. It
also rejects an escaped paragraph break, a doubled `\n` or `\t` on a line
already past its limit. That pattern appears when shell quoting turns a
message's line breaks into literal characters. Writing about an escape sequence
is fine; only that combination is refused.

The looser thresholds are deliberate. The hook catches a message that went
wrong mechanically and leaves style to review, so a message written to the
convention never reaches them. A rejection names the line at fault and how to
fix it.

Assistant contributions are credited only with `Assisted-by: AGENT:MODEL`
trailers. The hook rejects any `Claude-Session` trailer, and any
`Co-authored-by` trailer whose value contains the word Claude or an email
address at anthropic.com (including subdomains). Keys, Claude, and domains are
matched without regard to case. Human co-authors remain allowed.

Trailer recognition uses `git interpret-trailers --parse --no-divider` with `:`
as the separator. Git selects a final block preceded by a blank line. Either
every line is a trailer, or at least 25% are trailers and one is a
Git-recognized or configured trailer, such as `Signed-off-by`. A key starts at
column one, has no internal whitespace, and may have spaces or tabs before its
colon. Indented continuation lines belong to the preceding value.

The `--no-divider` option treats `---` as message text, not a patch boundary. A
prose mention or an example in an earlier paragraph is not a trailer. These
rules also apply to merge messages. Rejection leaves the message file available
for correction and another commit attempt.

CI's `check` job runs the same attribution check through
`mise run check:commit-messages base..head`. Pull requests use the event's base
and head commits; pushes use `before..sha`. An all-zero `before` checks every
commit reachable from `sha`, including merged side branches. Locally,
`mise run check:commit-messages HEAD` checks all reachable history too.

Range checks enforce only the attribution rule: published history includes
messages that predate the hook's length rules. A missing revision fails the
check. Manual workflow runs have no introduced range and skip this step.

`mise tasks` is the source of truth for commands available in the current
checkout. A command described in a design or plan document may not exist until
its implementation lands. Do not add instructions that present planned commands
as already available.

The mise pnpm dependency provider checks the root and package manifests,
*pnpm-workspace.yaml*, and *pnpm-lock.yaml* before every `mise run`. It
performs a frozen install only when the inputs have changed or *node\_modules/*
is missing. In CI, *tools/install-dependencies.ts* repeats an install whose
download failed, for up to 6.5 minutes; elsewhere the first failure is final.
Run `mise deps` to synchronize dependencies without starting a repository task.
Do not add task-level install dependencies that duplicate this provider.

The workspace uses this toolchain:

 -  [jactionlint] for GitHub Actions workflow validation;
 -  [pnpm] for JavaScript package installation and
    workspace management;
 -  [Oxfmt] for JavaScript, TypeScript, and data-file formatting;
 -  [Oxlint] for JavaScript and TypeScript linting;
 -  [Sacho] for the changelog and next release version;
 -  [ShellCheck] for shell fragments embedded in GitHub Actions workflows;
 -  [TypeScript] for static checking of repository source;
 -  [tsdown] for npm package builds;
 -  Node.js and Deno as bootstrap compiler hosts;
 -  Zig's C toolchain, invoked through `zig cc`, as the default way to compile
    generated C11 and the initial runtime.

Standalone repository-wide tools must be pinned through mise and exposed
through mise tasks. Node.js-hosted tools that load workspace packages belong in
the pnpm workspace manifest and must run through `pnpm exec` from a mise task.
Oxlint follows the latter rule because its JavaScript plugin requires the
Node.js wrapper. Package build and test dependencies also belong in pnpm
workspace manifests.

pnpm installs the anti-slop plugin from a GitHub archive pinned to an upstream
commit in *package.json*. The plugin ships TypeScript source, so
*tools/oxlint/anti-slop.mjs* loads it for Oxlint.

Oxfmt owns JavaScript, TypeScript, and supported data files. Hongdown owns
Markdown, and `mise fmt` owns *mise.toml*. Generated lockfiles are never
formatter inputs.

Anti-slop rules with existing violations remain warnings during migration.
Rules with a clean baseline stay errors. Promote each warning after its
existing findings have been resolved.

Using Zig as a C toolchain does not make Zig the runtime implementation
language. The C runtime and the native backend remain replaceable architectural
components.

Use pnpm workspace files and *pnpm-lock.yaml* for dependency state. Do not
introduce npm, Yarn, or aube lockfiles or use another package manager to
modify dependencies. Do not hand-edit generated lockfiles.

[mise]: https://mise.jdx.dev/
[jactionlint]: https://github.com/jdx/jactionlint
[pnpm]: https://pnpm.io/
[Oxfmt]: https://oxc.rs/docs/guide/usage/formatter
[Oxlint]: https://oxc.rs/docs/guide/usage/linter
[Sacho]: https://github.com/dahlia/sacho
[ShellCheck]: https://www.shellcheck.net/
[TypeScript]: https://www.typescriptlang.org/
[tsdown]: https://tsdown.dev/

### Dependency Agent Skills

The CLI uses Optique 1.4.0, which ships its `optique` Agent Skill. During
installation, pnpm links that approved skill into *.agents/skills/* and
*.claude/skills/* during installation. These generated directories are ignored
by Git. The other pinned direct dependencies do not currently ship skills.

`mise deps` installs dependencies and their approved skills when dependency
inputs change. To refresh missing skill links when the dependency inputs have
not changed, run:

~~~~ sh
mise exec -- pnpm install --frozen-lockfile
~~~~

Review a dependency's skills before approving them with `pnpm approve`.
Approvals and destination directories are stored in *pnpm-workspace.yaml*.
The Optique approval names only `optique`, so a skill added in a later release
requires its own review. Keep generated links and pnpm's per-directory ignore
files out of commits.


Repository layout and package boundaries
----------------------------------------

Publishable TypeScript components live under *packages/*, not a root-level
*src/* directory. Each package owns its source, tests, manifest, build
configuration, and public API. Public packages use the reserved `@oseo/*`
scope. They should be designed so that they can be published independently to
npm and JSR, even though the repository releases them together.

The initial package boundaries are expected to cover these roles:

 -  a compiler core that owns intermediate representations and extension
    interfaces;
 -  a source frontend adapter;
 -  a C11 backend;
 -  a C11 runtime;
 -  a Zig-based C toolchain adapter;
 -  Node.js and Deno host adapters;
 -  a CLI that composes concrete implementations;
 -  shared conformance and fixture utilities.

Names and exact splits may change in milestone plans. The dependency direction
is more important than the initial names: the compiler core defines interfaces,
concrete adapters implement them, and composition happens at an outer entry
point. The compiler core must not import a concrete parser, backend, runtime, or
toolchain. The C backend should emit C without owning process execution. The
toolchain adapter should compile inputs without defining JavaScript semantics.

Avoid importing through another package's private files. Add a public entry
point or reconsider the package boundary instead.


TypeScript policy
-----------------

Oseo's compiler and development tools use ESM. Code intended to run under both
Node.js and Deno must use APIs supported by both hosts or depend on a narrow
host adapter. Keep runtime-specific process, filesystem, environment, and
module loading behavior out of the compiler core.

The cross-host compiler core should stay within an erasable TypeScript subset.
Avoid constructs that require TypeScript-specific runtime emission, including
enums, namespaces, parameter properties, and legacy decorators. Prefer explicit
data structures, tagged unions, and `import type` for type-only dependencies.

Prefer immutable data unless mutation is part of the implementation contract.
Mark object fields `readonly` by default, including fields on internal and test
types. Spell immutable array types as `readonly T[]`; use mutable `T[]` only
when the code deliberately changes that array, such as a local accumulator.

Use `interface` for named object shapes. Reserve `type` for unions,
intersections, primitive aliases, tuples, and other declarations that an
interface cannot express clearly.

Document exported APIs with JSDoc. Important internal declarations also need
JSDoc when they define a package boundary, ownership rule, invariant, or
non-obvious representation. Describe the contract and the reason it exists;
do not add comments that merely repeat the declaration's name or TypeScript
syntax.

Repository checks use `tsc --noEmit` to validate Oseo's own TypeScript source.
Source type annotations and JSDoc types in programs compiled by Oseo remain
optimization hints. The Oseo compiler must not depend on `tsc` or the
TypeScript type checker to extract them.

A bootstrap parser's AST must be converted at the frontend boundary rather than
leaking into intermediate representations or backend code.


Line length
-----------

Keep every manually maintained source, configuration, and documentation line
at or below 80 columns. Wrap prose and code instead of relying on an editor's
soft wrapping. Markdown table rows and link destinations are exempt. A URL may
also exceed the limit wherever it appears, including in a source-code comment.

Generated lockfiles are exempt and must not be hand-edited.
Path entry lines in the generated *docs/m5c-closure/ledger.yaml* are exempt
because `mise run check:m5c-closure-ledger` owns their canonical layout.
A line in the generated *docs/m5c-closure/observation-batches.yaml* is exempt
when it would fit without its upstream test path, as in the reviewed test262
subset and manifest.


C and native toolchain policy
-----------------------------

The initial backend emits C11. Generated C and the runtime must avoid undefined
behavior, including in integer overflow, shifts, pointer conversions, and
floating-point edge cases. Target-dependent assumptions belong in explicit
target or ABI descriptions, not scattered through backend lowering.

Use the repository's Zig toolchain task once it is available. Cross-compilation
must select a target explicitly. It must not silently inherit the developer
machine's ABI. Platform-specific work should stay behind the toolchain and host
interfaces so that another C compiler, native backend, or runtime language can
replace the initial implementation.

Linux on AMD64 and macOS on AArch64 are supported native execution
environments. AArch64 Linux is a compile-link and inspection target. A
successful cross-link is portability evidence, not a native semantic pass.
Target and host changes must preserve explicit selection and reject unsupported
pairs before execution. They must also retain the exact host and target in
failure and replay metadata.

Native target IDs use operating-system, architecture, and optional ABI order,
such as `macos-aarch64` and `linux-x86_64-gnu`. These are stable Oseo IDs, not
external compiler strings. A concrete toolchain adapter owns that mapping.
Keep `NativeOperatingSystem` limited to operating-system facts. Unknown values
belong to host detection rather than build targets.

### Shared runtime identifiers

Reserve disjoint runtime code ranges, property blocks, intrinsic indexes, and
heap kinds before composing independent changes. Coordinate additions to the
shared well-known symbol table as well. Follow the component ownership rules
in [*docs/runtime-components.md*](./docs/runtime-components.md).


Semantics and optimization
--------------------------

Every accepted language construct must have defined behavior for every value
that can reach it. Add support in complete semantic units. Reject unsupported
syntax or host capabilities with a source-located diagnostic.

Optimization hints must never become correctness requirements. Adding,
removing, or falsifying a TypeScript or JSDoc hint must not change observable
behavior. Every specialized path needs a deliberate guard-failure test that
proves execution reaches a compiled generic fallback. A change is not complete
if it works only when its hint is true.


Tests and checks
----------------

Write tests with or before the implementation they cover. Choose the smallest
test layer that proves the contract, then add broader coverage where the change
crosses a boundary. Depending on the work, this may include:

 -  unit tests for parsing, IR construction, lowering, runtime helpers, and
    diagnostics;
 -  differential tests against a reference Node.js or Deno execution;
 -  specialization-invariance tests with specialization enabled and disabled;
 -  deliberate guard misses and generic fallback tests;
 -  structural checks of generated IR or C when code shape is part of the
    contract;
 -  applicable ECMA-262, test262, or WinterTC conformance tests.
 -  `mise run check:m5b-node-scope` for directional reviewed-evidence
    improvements made by an explicitly named M5b node, including an observed
    negative whose unsupported prerequisite the node removed.

Tests shared by Node.js and Deno must import `test` from `node:test` and
`assert` from `node:assert/strict` directly. Register tests in files that both
hosts execute unchanged. Do not add host-specific registration wrappers or
repository-local assertion helpers for APIs provided by these modules.

Place tests owned by one package under `packages/<package>/tests/` and name
executable test files *.test.ts* so Node.js and Deno discover them. Reserve the
repository-level *tests/* directory for cross-package integration, native
fixtures, built-artifact validation, and workspace tooling. A package test may
import only its public source entry point or an explicitly tested internal
module from the same package.

Native integration tests must import `nativeToolchain` from
*tests/native-toolchain.ts*, using the relative path from the test file. For
example, a file under *tests/property/* uses:

~~~~ ts
import { nativeToolchain } from "../native-toolchain.ts";
~~~~

Pass `nativeToolchain` as the `toolchain` option. Tests calling `runNativeCli`
must import it from *tests/native-cli.ts*, which injects the selected
toolchain. Direct adapter imports bypass the host compiler sanitizer lane even
when the test runs through that lane’s mise task. Ordinary runs still select
Zig.

`mise run check:native-toolchains`, included in `mise run check`, checks all
of *tests/*, *tools/test262.ts*, and *tools/native-io/*. Only
*tests/native-toolchain.ts* may select concrete adapters: it owns composition.

Unit tests and their helpers under *packages/toolchain-zig/tests/* and
*packages/toolchain-host-cc/tests/* are exempt because they test those concrete
adapters' contracts independently of the selected integration lane. Type-only
imports select no compiler and are allowed. Do not obtain the compiler from
`defaultComponents.toolchain` or spread `defaultComponents` into native build
options; pass the selected `nativeToolchain` explicitly instead.

`mise run check:native-host-guards`, also included in `mise run check`, scans
all TypeScript sources under *tests/* recursively for `node:test` registrations.
A test that builds or executes native code must use this option, with a target
selected by `targetForExecutionHost`:

~~~~ ts
{ skip: nativeTarget == null ? "requires a supported native host" : false }
~~~~

The check follows calls and named callbacks through functions in the same file,
including enclosing registration functions and Promise/array callbacks. It
recognizes value imports, including aliases, of `runNativeCli`,
`withNativeFixture`, and `buildHostCcFixture`. It also recognizes the compound
Reference helpers `assertNativeMemberReference`, `assertMemberReferenceCase`,
and `assertReferenceCase`.

The check recognizes `runNativeUnits` and `prepareHarnessObject` with the
imported `nativeToolchain`, and execution through
`createTest262FragmentExecutor` with that toolchain. It also recognizes
consumption of a `nativeToolchain.createBuildPlan` result's `executablePath` or
iterated `requests` in process calls (including `runNativeFixture`), and literal
`zig`/`cc` invocations through local wrappers. The clock entry points
`buildClockProgram`, `runClockProbe`, and `runClockScheduler` are included too.
It accepts `hostClockTarget()` and shared skip constants, plus the existing
explicit Linux x64/macOS arm64 target selection and additional `||` skip
conditions. Reports include the file, line, test name, and required option.

This is a syntactic check, not general call-graph or control-flow analysis.
Type-only imports, unused functions, CLI emission modes, build-plan inspection
(including rejected-target assertions), and unused executors need no guard.
Harness and fragment tests with fake toolchains do not select a native compiler.
Fallback-only fragment tests should supply a toolchain that refuses builds so
an accidental split fails before invoking a compiler. The check does not infer
that a real-toolchain execution falls back from JavaScript source strings.

When adding a native entry point or changing how a test invokes one, update
`nativeHelpers` and the call patterns in *tools/check-native-host-guards.ts*.
Add guarded and unguarded examples and a non-building counterexample to
*tests/native-host-guards.test.ts*, then run the check over the whole tree.
Imported wrappers must be listed explicitly; calls through arbitrary object
aliases and dynamically computed API names are not resolved.

### Semantic-family evidence

Every admitted semantic family has one normative record indexed by
*docs/language-profile-m5/index/* or *docs/language-profile-es2026/index/*.
The [M5 profile](docs/language-profile-m5.md#normative-family-records) and
[ECMAScript 2026 profile](docs/language-profile-es2026.md#normative-family-records)
define the shared evidence vocabulary. A covered class names existing evidence.
An omitted class gives a reason and names existing replacement evidence for the
same contract. New families may not use `unassessed`, and
`mise run check:evidence-lanes` rejects an incomplete or stale record set.

Register fixed native fixtures through *tests/native.ts*, including both
forced-collection selections. Differential tests compare native output with
Node.js and Deno where both expose the feature. When only one host exposes it,
use that host and document the single reference in the family record; this
includes features available only in Deno. When neither host exposes it, use
an independent model. Every new heap kind or traced field must execute under
collection at every safepoint. Follow the
[property-based test rules](#property-based-tests) for useful generated domains
and the [specialization rules](#semantics-and-optimization) for deliberate
guard misses that reach the compiled generic fallback.

Review every changed observation record and explain changes outside the new
family, especially own-key and descriptor observations after built-in metadata
changes. Follow [Scoped manifest regeneration](#scoped-manifest-regeneration)
for whole-manifest observation requirements.

Add a new dependency tag to *packages/testkit/src/index.ts* together with the
vocabulary amendment required by
[ADR 0013](docs/adr/0013-m5-edition-and-manifest.md#decision) in the same
change.

### Property-based tests

Use property tests when a semantic unit has a useful generated domain or state
model. Keep example, differential, structural, sanitizer, and standards tests
when they prove contracts that generated observations cannot.

Property tests use `fast-check` and the *.property.test.ts* suffix. Package
properties live under `packages/<package>/tests/`; cross-package native
properties live under *tests/property/*. The same package test source runs
unchanged under Node.js and Deno.

Define the generated domain, construction preconditions, independent oracle,
seed, size limit, case count, and failure observation in each suite. Generate
admitted structured inputs directly instead of filtering arbitrary source. Keep
that structure until the predicate prints source so shrinking can preserve
scope, graph, and schedule invariants.

Each *.property.test.ts* file is one seed family. Before adding its first
property, reserve an unused aligned 256-seed block in
*tests/property-seeds.yaml*. Assign a distinct slot to each domain in that
family and keep the assignment stable. The compatibility-ratchet check rejects
unregistered families, malformed or overlapping blocks, out-of-block seeds,
reuse across distinct domains, and stale registry entries. A deliberate seed
change also needs the exact property-seed override and replay rationale that
the ratchet requires.

New syntax, operators, values, runtime states, and module behavior extend their
applicable valid and invalid generators. A specialization adds generated hits,
every distinct miss or invalidation, false hints, and disabled-policy cases.
Changing a generator must preserve or deliberately replace its shrinking and
replay quality.

Failures report `fast-check` version, seed, replay path, profile, and domain.
Replay an ordinary or extended suite by setting `OSEO_PROPERTY_SEED` and
`OSEO_PROPERTY_PATH`; use `OSEO_PROPERTY_RUN_SCALE` and `OSEO_PROPERTY_SIZE`
only to change the reviewed case budget and size.

`OSEO_PROPERTY_TIME_SCALE` multiplies only the interrupt time limit. It exists
for lanes that run every case slower than the runner a limit was budgeted on.
Those lanes are the host C compiler sanitizer lane and a generated Mac-lane
`native support` job whose readiness probe fell back to a hosted runner.

A job-level value is visible to every test in the job, including the
`packages/testkit` tests that assert the unscaled limit. The ordinary
`test` jobs therefore carry none. It never changes the case budget, so an
interrupted run still fails. Minimize a failure and retain it as an ordinary
regression fixture before fixing the implementation.

CI may set `OSEO_PROPERTY_CASE_SHARD=INDEX/TOTAL` for a dedicated property
file. Three files have one:
*tests/property/m5-object-own-keys.property.test.ts* and
*tests/property/m5-reflect-namespace.property.test.ts*, each in three
jobs per native host, and
*tests/property/m5-regexp-literal-exhaustive.property.test.ts*, in five
jobs per native host. `caseShardedNativeFiles` in *tools/native-shard.ts*
is the list, and the file shards exclude every entry. The index is
one-based.

Every shard uses the same seed, replay path, generator, `numRuns`, and size.
Generated run `i` executes its predicate only when `i % TOTAL == INDEX - 1`.
The union of all indices is the ordinary suite, and no index executes in two
shards.

Shrink candidates run normally after a failure. Case-sharded suites
must not use `fc.pre`. A precondition rejection fails the shard because it
would change generated run alignment. Set `OSEO_PROPERTY_SEED` and
`OSEO_PROPERTY_PATH` to replay a reported counterexample without the shard
filter. Failure text names the active shard. The first failing case may differ
from an unsharded run because other shards can fail earlier.

Each shard keeps the original hard interrupt limit. Set
`OSEO_PROPERTY_DURATION_FILE` to a writable JSON path to record its measured
property duration; this requires `OSEO_PROPERTY_CASE_SHARD` as well. The
own-key shards set it. The `native` aggregate requires all six of their
results and duration records, then fails if their duration sum on either
host exceeds the original limit.

The Reflect namespace shards do not. That
file has three property domains, and the recorder writes one record per job
with an exclusive create, so three domains cannot each record without a
record-format change. Its shards are still required by the aggregate. The
exhaustive RegExp literal shards record nothing for the same reason. That
file has four properties, and the aggregate requires them too.

An interrupted shard fails independently of any record. The case budget
and generators do not change. A replay path disables the shard filter and
keeps the original interrupt limit.

`mise run test` is the ordinary property gate. Run
`mise run test:property:extended` before submitting changes to generators,
compiler lowering, runtime state, or specialization. The extended task is the
one task the ordinary gate does not contain. It runs the same property files
at ten times the ordinary case budget under both hosts and treats an
interrupted run as a failure.

Before submitting a change, run:

~~~~ sh
mise run check
mise run test
~~~~

The `mise run test` gate already runs `test:node`, `test:deno`, `test:native`,
and `test:test262`. It covers the native fixtures, the cross-target links,
and the complete reviewed test262 corpus. `test:node` runs `node --test` at
the repository root, which also discovers every *.property.test.ts* file, so
the ordinary property suites run inside it as well. Naming `test:native`,
`test:test262`, or `test:property:native` again after it repeats work that
takes over an hour and proves nothing new.

Also run any focused test task shown by `mise tasks` for the packages you
changed. Do not commit generated binaries, temporary C output, or debug dumps
unless they are reviewed fixtures with a documented purpose.

Changes to targets, host adapters, C lowering, the runtime, collector,
specialization, or native generators also require
`mise run test:property:extended` before submission. The native and
standards tasks inside the ordinary gate execute the matching host target and
retain the AArch64 Linux cross-link; do not replace a required execution with a
blanket skip.

CI partitions the `test:native` fixture and test262 suites with
`--shard INDEX/TOTAL`, for
example `mise run test:native --shard 1/3` or
`mise run test:test262 --shard 1/3`. Each shard selects a deterministic
round-robin partition of the reviewed input order.

The focused `test:property:extended:native` and
`test:property:extended:package` tasks compose the local extended property
gate. CI partitions the native component by file through the wrapper:

~~~~ sh
mise run test:property:extended:native:shard \
  --shard 1/12 tests/property/*.property.test.ts
~~~~

Indices are one-based. Run every index for the same total and exact property
file set on each matching host. The unsharded tasks remain the local gates, and
`mise run test262:update` always regenerates the complete manifest without
sharding.

### Scoped manifest regeneration

`mise run test262:update:changed` observes only the reviewed subset entries
that are new or changed against a baseline revision. It rewrites only the
partitions those paths occupy. The index summary, per-dependency counts, and
*target-parity.yaml* digest are recomputed from the union of all partitions.
The baseline defaults to the compatibility ratchet's local rule: `HEAD` on
*main* and the merge base with *main* elsewhere. Pass `--baseline REV` to name
one explicitly, for example after a rebase.

The scoped mode is sound only when every untouched record still describes the
implementation being landed. The runner cannot verify that without observing
the whole corpus, so it refuses the scoped mode unless every path that differs
from the baseline is observation-neutral. The allowed differences are
*tests/test262/subset.yaml* with its `suiteRevision` and `supportedFeatures`
unchanged and no path removed, the manifest files under
*tests/test262/results/*, *results.yaml*, *target-parity.yaml*, *docs/*, and
Markdown.

Any change under *packages/*, *tools/*, *tests/test262/harness/*, the lockfile,
or the toolchain pins requires `mise run test262:update`. The refusal is
syntactic and deliberate: a comment-only change under *tools/* is refused like
any other. The runner also refuses a checked-in manifest that is not canonical,
meaning a partition whose text differs from what the serializer emits for its
parsed values.

A scoped update must be rerun after any rebase or merge that brings in a change
outside that allow-list, because its earlier observations were made under the
previous implementation. For that decision only, a changed file under *tools/*,
or under *tests/* outside *tests/test262/*, does not count when the runner
cannot reach it. The file lies outside the relative-import closure of the
runner entry points *tools/test262.ts*, *tools/test262-fragments.ts*, and
*tools/test262-incremental.ts* at both commits, and no module in that closure
names it as data, whether through `new URL(..., import.meta.url)` or a
repository-relative path. Absence from the import closure alone is not enough,
because the runner also reads files as data. CI scheduling tools are the usual
case. The scoped mode's own refusal stays syntactic.

The runner cannot detect an omitted rerun. The full `test:test262` gate, which
`mise run test` and every CI shard run, compares fresh observations against the
checked-in manifest and rejects a manifest whose records describe two
implementations. An unsharded run compares the checked-in manifest text with
the generated text after normalizing `CRLF` line endings to `LF`. A sharded run
compares the values of the records it selects, so it does not detect a
partition whose text is not canonical but parses to the same records. Never
land a scoped update with that gate skipped.

`mise run test262:reindex` executes nothing. It discovers every partition file
on disk, requires their path set to equal the reviewed subset exactly with no
path recorded twice, and rewrites the index, summary, and parity from that
union. Use it to repair the derived files after merging two branches whose
scoped updates touched disjoint paths. It never changes a record, cannot judge
freshness, and treats a path recorded twice as an error to resolve by hand.

### CI test sharding

The wrapper's `--shard INDEX/TOTAL` uses the checked-in measured weights in
*tools/native-shard-costs.ts*. It sorts files by descending weight, breaking
ties by path, and groups them in batches of three on macOS and four on Linux.
Each batch goes to the shard with the shortest modeled completion time, with
ties going to the lowest index. Each shard starts its expensive files first.

On Linux, totals greater than one reserve index one exclusively for
*tests/property/m5-object-own-keys.property.test.ts* when it is present; the
other indices partition the remaining files by the same cost rule. The
singleton executes with one file worker to preserve the property's deadline
margin. These model widths are fixed independently of local CPU availability,
so every index of a total selects disjoint files from the same complete input
set.

CI passes `--exclude-case-sharded` to those file shards and runs each file in
`caseShardedNativeFiles` in separate case-shard jobs on each native host: three
per host for own-key and Reflect, and five per host for exhaustive RegExp
literals. Every one is required by the `native` aggregate.

Linux file shards also pass `--exclude-dedicated-linux`, which removes
`dedicatedLinuxNativeFiles` before partitioning. That list contains
*tests/property/m5-array-constructor.property.test.ts*, run in one required
Linux job with all 120 extended cases and its unchanged 1,800-second limit. The
seven Linux file shards partition the remaining files. macOS extended file
shards omit that flag and still run the Array file once.

The native weights are derived sums of concurrent test-case durations, not
isolated file latencies or processor time. Refresh them from CI logs when the
file set or relative costs change; *docs/evidence/u6/README.md* records their
source and model limits. Linux file weights use the median of three runs'
per-file sums, converted from milliseconds to seconds and rounded up. The total
remains seven.

Raising totals adds approximately one derived macOS minute of fixed job cost
per extra job in the current measured baseline. Keep every shard of every total
and the complete input set when changing the partition.

The local unsharded extended task still runs every file with all cases. The
Linux singleton rule still applies to wrapper invocations that include
*m5-object-own-keys.property.test.ts* without the exclusion flag; it covers
that file alone, because its deadline margin, not its weight, is what the
singleton protects.

Unknown files use the measured table's upper median weight. Empty shards
execute nothing. Node.js's own `--test-shard` still assigns files by position;
CI uses the wrapper flag instead.

The ordinary macOS Node.js gate uses a separate dedicated hosted `macos-latest`
job for that same Array file. It runs all 12 cases with the original seed and
180-second interrupt, with one file worker and no time scaling.
`dedicatedMacosNodeFiles` lists this ordinary exclusion independently of the
Linux extended one. The lane generator puts the additional job on one of the
existing five hosted macOS lanes; `native` requires its result even if an
earlier lane job fails. See
[*macOS Array placement evidence*](docs/evidence/array-macos/README.md).

`dedicatedNodeFiles` lists the ordinary Node files with a dedicated job on
both Linux and macOS. It contains only
*tests/property/m5-regexp-literal-exhaustive.property.test.ts*, whose plain
properties reached their 600-second interrupt beside other file workers.
The Linux job on `ubuntu-latest` and the macOS job run all four properties
with one file worker, the original seeds and limits, and no time scaling.
The macOS job heads a lane that uses `macos-latest` by default and can use
the runner described in the [Avrea pilot](docs/self-hosted-mac.md#avrea-pilot).
`native` requires both jobs. See
[*ordinary exhaustive RegExp placement*](docs/evidence/regexp-exhaustive-node/README.md).

The ordinary Node.js gate runs in five Linux and seven macOS shards through
`mise run test:node:shard --shard INDEX/TOTAL`; Windows still runs it unsharded
through `mise run test:node`. *tools/node-shard.ts* reproduces Node 24's
default discovery, removes `dedicatedNodeFiles` on both hosts and
`dedicatedMacosNodeFiles` on macOS, and passes each shard's files to Node
without `--test-shard`. The shards on each host, with that host's dedicated
jobs, execute the inventory exactly once. The `native` aggregate requires
every ordinary Node.js shard on both hosts.

Files are assigned by the weights in *tools/node-shard-costs.ts*: heaviest
first, ties in path order, each to the shard whose modeled run ends earliest
with it, ties to the lowest index. The model follows Node's own scheduling.
Node sorts the files it is given and starts each on the first free worker,
three on Linux and two on macOS, so a heavy file sorted late ends its shard
late. A file without a weight weighs the host fallback, the median of the
measured weights. *tests/node-shard.test.ts* requires every modeled shard to
finish within 40 minutes including setup.

A new test file that runs for minutes on CI must add its weight on both hosts
in the same change, or the placement treats it as light. Add applicable native
weights to *tools/native-shard-costs.ts* as well as the ordinary Node.js weights
to *tools/node-shard-costs.ts*, using each table's measurement method. Node.js
weights use the largest observed sum of a file's top-level test durations,
rounded up to whole seconds. When only one comparable CI observation is
available, record that sample and its run.
Refresh weights when the file set or relative costs change, as
[*Node shard evidence*](docs/evidence/node-shards/README.md) describes.

The host C sanitizer property jobs exclude the files in
`dedicatedSanitizerPropertyFiles`, which lists only
*tests/property/m5-regexp-literal-exhaustive.property.test.ts*. Each host runs
them in one dedicated sanitizer job with every ordinary case, seed, and
interrupt limit, and `native` requires both.

The shared jobs use `test:sanitizer:property:shared`:
*tools/sanitizer-property-shard.ts* keeps the files Node's `--test-shard` would
select from the complete property list and only then drops the dedicated ones,
so no other file changes shard. The shared shards and the dedicated jobs
execute the inventory exactly once. On macOS the dedicated job chains on the
property sanitizer lane and takes no extra hosted slot, as the two native
sanitizer shards chain on theirs. See
[*exhaustive RegExp literal evidence*](docs/evidence/regexp-literal-exhaustive/README.md)
and
[*macOS native sanitizer split*](docs/evidence/macos-sanitizer-split/README.md).

The runtime sanitizer task runs separately from the native fixture task.
On Linux and macOS, two runtime shards partition _tests/runtime-\*.test.ts_,
the composed private FFI case, and the root-project FFI tests. The
partition uses summed sanitizer durations and keeps the runtime files
serial within each shard. Each job runs the instrumentation preflight.
Unsharded `mise run test:sanitizer:runtime` runs the whole suite locally. The
same files run in optimized builds through `mise run test:runtime:optimized`,
as a step of the `native optimized` jobs on both hosts.


Package manifests and versions
------------------------------

Oseo follows [Semantic Versioning 2.0.0].

All published `@oseo/*` packages use one lockstep version. npm and JSR
manifests for the same package must report the same version. Internal package
dependencies should use the workspace protocol rather than hard-coded local
versions.

On development branches, *changes.d/next* holds the next intended release as
an `x.y.z` version. `mise run check:versions` compares that value with every
npm and JSR package manifest. When a release commit has no *changes.d/next*,
the manifests must all agree with a released section in *CHANGES.md*. On
stable tag builds, the manifests must also match the tag. The version check
also checks the changelog against the fragments and validates package names,
manifest pairs, and npm `workspace:*` ranges.

Use `mise run bump-version <version>` to run `sacho next` and synchronize the
npm and JSR manifests in one operation. Leave version bumps to the maintainer,
and do not change one manifest independently. CI applies canary version
suffixes only to the copies it stages for publishing.

npm artifacts should be ESM packages built with tsdown and include declaration
files and source maps. JSR packages should publish TypeScript source. Package
manifests are public API: keep exports explicit, do not expose private build
paths, and do not bundle other `@oseo/*` packages into an npm artifact.

`mise run check:packages` stages npm artifacts without changing their source
manifests. The staging step rewrites internal `workspace:*` dependencies to the
exact lockstep release version, then inspects the packed manifest. Every package
root must contain a *LICENSE* file identical to the repository license so that
both npm and JSR artifacts distribute the GPL text.
Keep the npm and JSR license metadata in sync with the
[*runtime support surface inventory*](./docs/runtime-support-surface.md)
and preserve the MIT and upstream notices on the files covered by them.

[Semantic Versioning 2.0.0]: https://semver.org/spec/v2.0.0.html

### Planned release workflow

Send backward-compatible features to `main` and breaking changes to `next`
when that branch is active. Send bug fixes to the oldest supported
`x.y-maintenance` branch affected, or to the development branch that contains
the bug if it has not shipped. Fixes move forward to newer lines, then to
`main` and `next` where applicable. Report vulnerabilities privately as
described in [*SECURITY.md*](./SECURITY.md).

The maintainer procedure is in [*docs/releasing.md*](./docs/releasing.md).


Documentation and design changes
--------------------------------

Repository-facing documentation, code comments, API documentation, diagnostics,
and change descriptions are written in English unless a document explicitly
states otherwise. Use concrete terms and describe current behavior separately
from intended behavior.

Update documentation whenever a change alters a public contract, supported
language profile, command, package boundary, or milestone criterion. Record a
decision and its evidence when it changes a costly architectural choice.

For a [runtime experiment](./PLAN-PERF.md#runtime-experiments), record
the [survey ID](./docs/development/runtime-optimization-survey.md),
control, workload, budgets and rollback procedure before comparing builds.
Keep measurements separate from observation runs. Preserve negative results
and distinguish a rejected variant from a comparison that lacked evidence.
Update the affected plans with each decision. Changes to user-visible
behavior, including resource failures, need a fragment under *changes.d/*.


Markdown style
--------------

All Markdown documents in the repository follow these rules:

 -  Use American English spelling and punctuation. Write “behavior,” “color,”
    and “center,” not their British variants.
 -  Use sentence case for document titles and headings. Capitalize only the
    first word and proper nouns; do not use title case.
 -  Italicize filenames, directory names, file paths, glob patterns, and file
    extensions in prose. Examples include *CONTRIBUTING.md*,
    *packages/compiler/src/*, _PLAN-\*.md_, and *.ts*. Do not format these terms
    as inline code. When a path appears inside a command or code sample, leave
    it as part of that code rather than adding emphasis.
 -  Use inline code for commands, flags, language identifiers, API names, and
    exact machine-readable values.
 -  Add a language identifier to fenced code blocks when one applies.
 -  Use Mermaid for diagrams. Do not create diagrams with ASCII art.
 -  Avoid em dashes. Rewrite the sentence or use a comma, colon, or semicolon.
 -  Use italics sparingly for ordinary emphasis. Reserve bold text for warnings
    and user-interface labels.
 -  Let Hongdown manage line wrapping and list layout. Do not align Markdown
    manually with padding or repeated spaces.

When a link names a repository file, italicize the visible filename, as in
[*DESIGN.md*](./DESIGN.md). The link destination remains ordinary Markdown
syntax.


Preparing a change
------------------

Keep each change focused on one coherent problem. Avoid unrelated formatting,
dependency, or refactoring edits. In the change description, explain:

 -  the contract or behavior being changed;
 -  why the change belongs in the current milestone;
 -  how the implementation preserves generic behavior and package boundaries;
 -  which tests and repository checks were run;
 -  the compatibility counts before and after, when the change moves them,
    and the reason for any count that decreased;
 -  which living documents or decision records changed as a result.

If an experiment disproves the current plan, that is a useful result. Preserve
the evidence, update the plan, and state what should be tried next.
