Package track plan
==================

Status
------

Installed ESM resolution is implemented. The maintainer approved this track
on 2026-11-02 and accepted its resolver contract on 2026-12-29.
The [rung 1a record](./docs/evidence/package-resolution/PKG-3C.md) reports the
Linux x86-64 scenarios and the remaining macOS and checkpoint gates.
The track separates the use of installed ecosystem packages from
Node.js compatibility: a program should be able to `import` a package that
npm, pnpm, or Yarn installed into *node\_modules*, and the build should
compile it into the closed module graph before M7 supplies broader
`node:*` coverage, `Buffer`, `process`, or CommonJS. Neither track is a
prerequisite of the other as a whole; a scenario records the capabilities it
needs from each.

The track has no milestone number and runs alongside M6. It extends the
resolver used by the
[*static-specifier import design*](./docs/static-specifier-import-design.md).
The [CLI guide](./docs/using/cli.md#module-entries) describes the resolver.
Continue to install packages with the project's package manager.

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-M6.md*](./PLAN-M6.md), [*PLAN-DYN.md*](./PLAN-DYN.md),
[*PLAN-CLI.md*](./PLAN-CLI.md), [*PLAN-RELEASE.md*](./PLAN-RELEASE.md),
[ADR 0009](./docs/adr/0009-module-identity-and-linking.md),
[ADR 0016](./docs/adr/0016-dynamic-source-boundary.md), and the records under
*docs/adr/*. Evidence that changes one of those contracts updates the
affected document in the same change.


Goal
----

A server program written for Oseo should use the pure-JavaScript part of the
npm ecosystem without a bundler and without a Node.js compatibility layer.
The build resolves bare specifiers through the installed tree, selects each
package's ESM entry through *package.json* `exports`, follows the static
import graph into dependencies, and compiles the result as one closed graph.
Nothing is loaded after the executable starts.

The first target class is packages that ship ECMAScript modules and rely on
nothing outside the M5 language profile: parsers, routers that operate on
strings, validators, template engines, and data structures. The headline
target is Hono. The surveys recorded in
[*docs/evidence/package-audit/README.md*](./docs/evidence/package-audit/README.md)
show that Hono's routers, URL utilities, cookie helpers, and HTML helper need
only the resolver, and that an in-memory `app.fetch(new Request(…))` scenario
needs `Request`, `Response`, and `Headers` but neither network `fetch()` nor
streams. The ladder below reaches Hono through packages that need strictly less.

Every result is reported per package, per exact version, and per scenario.
A failure names the package, the selected condition path, the importer chain,
and the class of the problem: language, runtime API, module resolution,
package format or convention, native dependency, or external system
behavior. The track never labels a package name as supported.


Out of scope
------------

 -  An Oseo package manager, lockfile resolver, or registry client.
    `oseo add` and `oseo remove` stay a long-term idea in
    [*ROADMAP.md*](./ROADMAP.md).
 -  Yarn Plug'n'Play layouts. The `node-modules` linker is the supported Yarn
    configuration.
 -  CommonJS loading and ESM interoperation, new `node:*` modules,
    `Buffer`, `process`, and Node-API addons. M7 owns them. This track
    detects and classifies CommonJS at build time.
 -  Loading source or artifacts after the executable starts.
    [*PLAN-DYN.md*](./PLAN-DYN.md) owns dynamic import and runtime
    compilation; a build-time-resolvable `import()` admitted there becomes
    another static edge of the graph this track builds.
 -  TypeScript type checking. Type annotations remain optimization hints
    under [*DESIGN.md*](./DESIGN.md).
 -  Fetching JSR packages from jsr.io. A JSR package that pnpm or Yarn
    installed through JSR's npm compatibility layer is an ordinary installed
    package; direct source acquisition is an open question below.


Starting point
--------------

Step 2 moved exact relative requests and the explicit built-in and private
intrinsic IDs to a shared host index. It identifies files by real path for one
build. Discovery awaits the resolver and returns a trace on success and
failure. The CLI prints every graph diagnostic with its provenance. The
[step 2 record](./docs/evidence/package-resolution/PKG-2C.md) lists those
changes. The
[installed resolution record](./docs/evidence/package-resolution/PKG-3A.md)
describes bare specifiers, package maps, and local `file:` requests added in
step 3.

Literal `import()` already enters the
[closed discovery graph](./docs/static-specifier-import-design.md).
Computed specifiers, dynamic options, and dynamic source through `eval`
and the `Function` constructor are outside that contract. The frontend
also accepts the [erasable TypeScript source
profile](./docs/language-profile-es2026.md#erasable-typescript-source).
Installed source uses that profile. The later TypeScript unit supplies
package evidence and measures the effect of annotations.

An unresolved name compiles to a global property read. `typeof` returns
`"undefined"` for an absent global, and an ordinary read throws
`ReferenceError` when it executes. A probe on 2026-11-03 confirmed this
for dependency references to `Buffer`, `Intl`, and `TextEncoder` inside
functions. An ordinary use such as `instanceof Function` is admitted.


Resolution contract
-------------------

[ADR 0033](./docs/adr/0033-installed-package-resolution.md)
defines the Node.js 24 reference and the deliberate differences in
specifier lookup, condition matching, format, and identity. It defines
the async host boundary, diagnostic provenance, and success and failure
trace. The compiler observes the installed tree. The laboratory records
the install tool, version, and lockfile digest for replay.

[*PLAN-CLI.md*](./PLAN-CLI.md) owns the CLI option for extra conditions and
printing more than the first graph diagnostic.


Package FFI decisions
---------------------

On 2026-12-29 the maintainer accepted an approval identity made up of the
selected package's real path relative to the real consuming project
root, its manifest name and version, and a content snapshot digest.
Absolute canonical URLs still identify modules and package instances
in the resolved graph. A project and its install can move together if
the relative path and the other approval fields still match. The
package's root manifest names declarations in `oseo.ffi`.

The [installed-package FFI decision record][package-ffi-decisions]
defines path normalization, the snapshot, and how declarations register
virtual modules. Oseo's package resolver does not parse lockfiles.
The design conditions for `G-PKG` are settled. F7-01 to F7-04 in the
[FFI work graph][ffi-gate] still need package delivery steps 2 and 3
to land.

[package-ffi-decisions]: ./docs/evidence/package-resolution/FFI-PROPOSAL.md
[ffi-gate]: ./docs/evidence/ffi-rollout/WORK-GRAPH.md#blocked-steps


TypeScript source and the `oseo` condition
------------------------------------------

Oseo reads parameter, return, and variable annotations as specialization
hints, and npm packages usually publish `tsc` output, which has none. A
package may offer Oseo its TypeScript source through an `oseo` condition:

~~~~ json
{
  "name": "example",
  "type": "module",
  "files": ["dist", "src"],
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "oseo": "./src/index.ts",
      "import": "./dist/index.js",
      "default": "./dist/index.js"
    }
  }
}
~~~~

The condition means that the author verified the entry against the admitted
Oseo profile. It is not a promise about every Oseo version, and it is never
required: a package without it resolves through `import` and `default` like
any other. Bun's `bun` condition is the closest precedent and resolves
TypeScript directly; Parcel's `source` is a top-level field, not a condition;
no widely honored `source` export condition was found on 2026-11-02. A
project may activate additional executable conditions such as `bun`.
The resolver rejects `types` as an executable condition.

Shipping the condition is not enough. The tarball must contain the source and
every file it imports, and the source must resolve under the rules above. A
TypeScript file that imports `./util.js` while only *util.ts* is published
does not resolve; the resolver does not rewrite `.js` to `.ts`. A separate
source-resolution profile may admit that rewrite later for packages that
opt in, after its effect on packages that ship both files is measured.

Reading source does not by itself buy optimization. Oseo does not type
check, so it sees only written annotations, and most local variables carry
none. The TypeScript source unit therefore measures, on the same package:
the published JavaScript, the source with its annotations, and the source
with annotations erased, comparing results, exceptions, guard success rates,
generated code, and allocation. Boundary hints from `.d.ts` files are a later
candidate with the same measurement and are not implemented by this plan.

The technical preview implemented the erasable TypeScript syntax this
unit needs. The candidate list requires none of the runtime forms
`enum`, value-bearing `namespace` declarations, decorators, or parameter
properties. Those forms stay rejected until a corpus result needs them.
Type erasure must preserve program behavior, as checked by the
hint-invariance gates in [*DESIGN.md*](./DESIGN.md).


JSR
---

JSR's npm compatibility layer transpiles TypeScript to JavaScript and
generates declaration files, and pnpm 10.9 and Yarn 4.9 install JSR packages
through that layer. An inspection of a compatibility tarball on 2026-11-02
found the original `.ts` file beside the generated `.js` and `.d.ts`, with
`exports` pointing at the `.js` file. Three claims therefore stay separate in
this plan: such a package resolves as an ordinary installed package; its
tarball may contain source; and that source compiles under the Oseo profile.
The first follows from the resolver. The second varies by package and
revision, so a fixture pins the tarball URL, not only the version. The third
is the TypeScript source unit's question.

JSR requires explicit types on exported APIs, which makes JSR-first
packages good candidates for the source unit; `@std/bytes`, `@std/encoding`,
`@std/collections`, and `@std/semver` are dependency-free examples. Reading
source from jsr.io directly, as Deno does, would need a fetch step, a cache,
version selection, and integrity rules. That is the beginning of an
installer and is not part of this track. The decision is revisited after the
first corpus checkpoint with real install artifacts in hand.

[*PLAN-RELEASE.md*](./PLAN-RELEASE.md) uses JSR as a publication channel for
the `@oseo/*` packages. That is unrelated to consuming JSR packages as input.


Corpus and laboratory
---------------------

The compatibility laboratory in [*ROADMAP.md*](./ROADMAP.md) is this track's
evidence engine. *tools/package-audit.ts* audits published artifacts without
running Oseo and selects candidates; a scenario then runs a pinned package
version through Oseo and records the outcome. The audit's verdicts are
inspection results and never stand in for a scenario result.

Each scenario record carries the package and version, the install tool and
lockfile digest, the entry and subpath, the active conditions, the selected
condition path, the package instances reached with their real paths, the
importer chain to the first failure, the failure class, the execution target,
and the result after each relevant checkpoint. Regions beyond the first
failure are not counted as passing or as further confirmed blockers.

The ladder below orders the first corpus. Versions are the ones the audit
inspected; a scenario pins them.

| Rung | Needs                            | Packages                                                                                         | What it verifies                                                                     |
| ---- | -------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| 1a   | resolver                         | `cookie` 2.0.1, `regexparam` 3.0.0, `smol-toml` 1.9.1                                            | string `exports`; `import` over a CommonJS `main`; a nine-file relative graph        |
| 1b   | resolver                         | `trouter` 4.0.0, `nanoid/non-secure` 6.0.2, `date-fns/addDays` 4.4.0                             | a dependency package; subpath exports whose root entry would fail                    |
| 1b   | resolver                         | `hono/utils/url`, `hono/utils/cookie`, the five Hono routers, `hono/html` at 4.13.16             | `./utils/*` patterns, a 77-key `exports` map, a CommonJS `main` that must be ignored |
| 1c   | resolver                         | `rou3`, `path-to-regexp`, `ts-pattern`, `marked`, `mustache`, `html-entities`, `dequal`, `klona` | breadth of pure computation                                                          |
| 1c   | resolver                         | `@sinclair/typebox` 0.34.52                                                                      | a 200-file graph                                                                     |
| 2    | `Request`, `Response`, `Headers` | `hono` GET through `app.fetch()`, `hono/tiny`, middleware, `hono/validator`                      | the smallest meaningful Hono scenario                                                |
| 3    | M6 encoding and URL group        | `itty-router`, `urlpattern-polyfill`, `micromark`, `js-base64`, `hono/jsx`, `hono/jwt`           | `URL` and `TextEncoder`, including top-level `new TextEncoder()`                     |

Rung 2 depends on the HTTP objects checkpoint that
[*PLAN-M6.md*](./PLAN-M6.md) separates from network `fetch()`. The audit
showed that Hono's single-`c.text()` path constructs a `Response` from a
string and reads `Request.url` and `Request.method`, and nothing else from
that group.

The audit also fixed the negative fixtures that the resolver tests carry:

 -  `neverthrow` 8.2.0 and `@msgpack/msgpack` 3.1.3 have no `exports`, a
    CommonJS `main`, and an ESM `module` field, and must resolve to
    CommonJS;
 -  `superstruct` 2.0.2 ships `.mjs` files but no `exports`, and must
    resolve to its CommonJS `main`;
 -  `yaml` 2.9.1 has `type: commonjs` at the root and `type: module` in
    *browser/package.json*, and its `default` target must be classified as
    a module;
 -  `markdown-it` 15.0.3 is a module whose dependency `punycode.js` is
    CommonJS, and must fail with a package format finding that names the
    dependency;
 -  `hono/utils/color` in [Hono 4.13.16][hono-artifact] calls
    `import(cfWorkers)`. The identifier argument falls outside the
    literal-only form and must fail at parse time with package provenance;
 -  `zod` 4.6.7 aliases `Function` and must report the constructor form,
    not pass as free of dynamic source;
 -  `valibot` 1.5.0 references `Intl.Segmenter` and `TextEncoder` only
    inside functions and must compile, with the scenario that avoids them
    passing and the scenario that reaches them failing at run time with
    `ReferenceError`.

[hono-artifact]: https://registry.npmjs.org/hono/-/hono-4.13.16.tgz


Relationship to other plans
---------------------------

 -  M6 supplies the web globals that rungs 2 and 3 need. This track asks
    [*PLAN-M6.md*](./PLAN-M6.md) for one sub-checkpoint: `Headers`,
    `Request`, and `Response` as in-memory objects before the socket, name
    resolution, and TLS decisions that `fetch()` requires.
 -  M7 owns CommonJS loading, `node:*`, `Buffer`, `process`, and the
    package corpus that depends on them. The resolver, trace, and
    classification built here are what M7's corpus runs through.
 -  [*PLAN-DYN.md*](./PLAN-DYN.md) owns dynamic import. Its
    implemented build-time-resolvable subset in the
    [static-specifier import design](./docs/static-specifier-import-design.md)
    turns a literal `import()` into a static edge that this resolver serves.
    Nothing here admits source loading after start.
 -  [*PLAN-CLI.md*](./PLAN-CLI.md) owns the command-line surface for extra
    conditions and the printing of every graph diagnostic.
 -  [*PLAN-RELEASE.md*](./PLAN-RELEASE.md) is unaffected. This track is not
    a release gate unless the maintainer names it one.
 -  [ADR 0009](./docs/adr/0009-module-identity-and-linking.md) already keeps
    the resolver and loader outside the compiler core as replaceable host
    policy.
    [ADR 0033](./docs/adr/0033-installed-package-resolution.md) amends its
    identity rule to real paths.


Verification
------------

 -  Fixture trees under *tests/fixtures/* reproduce npm and pnpm layouts,
    including symbolic links, scoped packages, `imports` maps,
    self-references, subpath patterns, `null` targets, missing targets,
    nested `type` fields, and each negative fixture above. The pure
    resolution core is tested against them without a file system, and the
    host index is tested against them on disk.
 -  The Node.js and Deno compiler hosts produce the same resolution trace
    from the same tree.
 -  Property tests under [*PLAN-PT.md*](./PLAN-PT.md) generate `exports`
    maps and specifiers and compare the core with Node.js 24.22.3 where
    conditions and resolution rules are equivalent. Test the documented
    divergences separately.
 -  Each supported scenario executes natively on Linux AMD64 and macOS
    AArch64 with identical observations under specialization enabled and
    disabled, and keeps compile-link evidence on AArch64 Linux.
 -  A compiled pure-computation scenario runs in a directory that contains
    neither sources nor *node\_modules*.
 -  Changing an observed manifest, active condition, read source file,
    or selected symlink target between builds changes the trace or fails
    the build.
 -  `mise run check` and `mise run test` pass at every checkpoint.


Delivery order
--------------

1.  Record the resolution contract, condition set, format policy, identity
    rule, provenance field, and trace shape in an architecture decision, with
    the alternatives considered and the triggers for revisiting it.
    [ADR 0033](./docs/adr/0033-installed-package-resolution.md) was
    accepted on 2026-12-29.
2.  Land the host boundary and observation model: the asynchronous
    `ModuleResolver`, the package index and pure core, real-path identity
    for every module, the `Diagnostic` provenance field, and the trace
    returned on failure. Existing alias, cycle, live-binding, and JSON tests
    pass unchanged.
3.  Land installed ESM graphs: bare and scoped specifiers, `exports`,
    `imports`, self-references, patterns, the legacy fallback, and format
    classification, with the npm and pnpm fixtures. Run rung 1a natively on
    both execution targets and publish the first scenario records. This is
    the track's first checkpoint. It remains open. The
    [rung 1a record](./docs/evidence/package-resolution/PKG-3C.md) tracks the
    Linux results and the outstanding evidence.
4.  Expand the corpus through rungs 1b and 1c, land the negative fixtures,
    and publish the laboratory records with the reproducible install step.
5.  When the HTTP objects checkpoint in [*PLAN-M6.md*](./PLAN-M6.md) lands,
    run rung 2 and record the Hono scenario.
6.  Land the TypeScript source unit with a fixture whose tarball ships
    source selected by the existing `oseo` condition, and the three-way
    measurement. JavaScript package usability precedes this unit.
7.  Decide, from the corpus records, whether direct JSR source acquisition
    is worth a plan of its own.

The [work breakdown for steps 2 and 3][package-work] assigns files,
merge order, and verification to implementation workers.

At every checkpoint the affected documents, the evidence README, and the
roadmap are updated in the same change.

[package-work]: ./docs/evidence/package-resolution/WORK-GRAPH.md


Exit criteria
-------------

The track is complete when:

 -  the accepted architecture decision describes the implemented resolver
    and no listed difference from Node.js is undocumented;
 -  every fixture class above passes on both hosts and the trace is
    identical between them;
 -  every rung 1 and rung 2 scenario runs natively on both execution targets
    with published records, and every negative fixture fails with the
    recorded classification and provenance;
 -  the `oseo` condition is implemented, documented for package authors, and
    measured against published JavaScript on at least three packages;
 -  the laboratory record format is documented and generated by a
    repository task; and
 -  [*ROADMAP.md*](./ROADMAP.md), [*DESIGN.md*](./DESIGN.md), and
    [*docs/using/cli.md*](./docs/using/cli.md) describe the implemented
    behavior.


Open questions
--------------

 -  Whether to adopt the module syntax detection that Node.js applies to a
    `.js` file in a scope without `type`, or to keep the explicit CommonJS
    classification. The audit found no early candidate that needs
    detection; the first corpus checkpoint revisits this.
 -  Whether a project manifest may declare extra conditions alongside the
    CLI's `--conditions` option.
 -  Whether a source-resolution profile that rewrites `.js` to `.ts` for
    opted-in packages is worth its ambiguity.
 -  Whether `.d.ts` boundary hints at call sites into published JavaScript
    recover enough of the source unit's benefit to make a separate unit.
 -  How later rungs should provide their installed trees in continuous
    integration. Rung 1a uses the original registry tarballs as offline
    fixtures.
