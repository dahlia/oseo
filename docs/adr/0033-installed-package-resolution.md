ADR 0033: Installed package resolution and real-path module identity
====================================================================

Status
------

Accepted on 2026-12-29 for delivery step 1 of
[*PLAN-PKG.md*](../../PLAN-PKG.md). Implementation follows in steps 2 and 3.
This record amends the file identity rule in
[ADR 0009](./0009-module-identity-and-linking.md). The
resolver and loader remain replaceable host policies. Linking order,
live cells, export semantics, JSON modules, and import attributes retain
their current contracts. [ADR 0016](./0016-dynamic-source-boundary.md)
continues to govern source loading after startup.


Context
-------

The file resolver accepts exact relative requests beginning with `./`
or `../`. It also recognizes the existing source-free modules
`node:process` and `node:fs` and registered private intrinsic IDs. It
rejects absolute file specifiers and bare package names. Both compiler
hosts normalize URL spelling without resolving symlinks. Graph discovery
is asynchronous, but its resolver calls are synchronous. On failure the
graph builder returns diagnostics without the observations it collected.
`Diagnostic` exposes source locations and optional free-text notes.

The [package audit](../evidence/package-audit/README.md) found 13 of 48
pinned packages whose selected ESM graph needs only a resolver. Reading
condition keys in a fixed priority order selected the wrong files.
Reading `type` only at the package root misclassified the ESM build
of `yaml`. Both rules affect which source the compiler sees.


Decision
--------

### Specifiers and installed package lookup

Use the [Node.js 24.22.3 ESM resolution algorithm][node-esm] for the
admitted constructs. Its [resolver implementation][node-resolver]
governs legacy probes and details where the algorithm summary is
incomplete or differs. The explicit Oseo differences in this record
take precedence and form part of the test oracle.

 -  Relative requests and local, absolute `file:` URLs name exact files.
    Absolute `file:` requests are newly admitted. Plain absolute paths,
    `data:`, `http:`, `https:`, and other URL schemes are outside this
    file resolver. Reject encoded path separators and directory imports.
 -  Keep the existing explicit built-in and private intrinsic dispatch.
    Other `node:` requests produce a runtime API finding for M7. Bare
    names go through package lookup even when Node.js reserves that name
    for a built-in. The compiler host's module table plays no part.
 -  A bare name has one segment, or two for `@scope/name`, and may be
    followed by a subpath. Validate the name and subpath before probing.
    Search ancestor directories from the real importer's directory for
    the nearest *node\_modules/\<name\>*, skipping redundant
    *node\_modules/node\_modules/* probes that Node.js can make.
    Select the nearest existing
    package directory. A missing export, bad manifest, unreadable input,
    or missing target in that package fails there. A higher copy cannot
    satisfy the request. npm, pnpm, and Yarn's node-modules linker fit
    this walk. Yarn Plug'n'Play, package maps, and host resolver hooks
    are outside it.
 -  A package scope for `imports`, `type`, and self-reference is the
    nearest enclosing *package.json* from the real path. Stop at a
    *node\_modules/* boundary or the selected installed root, including
    when a symlink puts that root elsewhere. A nested manifest can
    define a narrower scope. The enclosing project's manifest cannot
    supply a dependency's missing scope. A malformed manifest is a
    package convention finding. An unreadable manifest is a resolution
    finding with the I/O failure.
 -  Self-reference follows the [Node.js package reader][node-package-reader].
    It takes precedence over the walk when the scope's
    `name` matches and `exports` is present and non-null. A blocked or
    missing self export fails there. A same-name scope without non-null
    `exports` uses ordinary bare lookup.
 -  A `#` request resolves through the importer's scope's `imports`.
    Support exact keys and patterns. A local target follows the same
    validation as `exports`. An external bare target uses the same
    condition set and starts package lookup at the declaring scope.
    Missing aliases and unsupported target schemes fail at the request.

Literal `import()` resolves through the same contract as a static
request, including for a Script referrer. It remains a discovery edge,
with evaluation deferred to the call as described by the
[static-specifier import design](../static-specifier-import-design.md).
Both forms use the same compiled module instance.

[node-esm]: https://github.com/nodejs/node/blob/v24.22.3/doc/api/esm.md#resolution-algorithm-specification
[node-resolver]: https://github.com/nodejs/node/blob/v24.22.3/lib/internal/modules/esm/resolve.js
[node-package-reader]: https://github.com/nodejs/node/blob/v24.22.3/lib/internal/modules/package_json_reader.js

### Package maps and conditions

`oseo` and `import` are active for executable source. `default` always
matches. Visit condition keys in manifest order. Descend into an active
branch, and continue to the next eligible key only when the branch
returns no match. A selected `null` or an invalid target terminates that
condition object. The compiler's host and requested native target add
no conditions. `node`, `node-addons`, `require`, `module-sync`,
`browser`, `deno`, `bun`, `development`, `production`, and `types`
are inactive by default. The future command-line surface may add
conditions under [*PLAN-CLI.md*](../../PLAN-CLI.md). Reject `types` as
an executable condition there and in the resolver's option validation.

 -  Accept the root export shorthand and subpath maps. Reject a mixed
    subpath and condition object and array-index condition keys. Match
    exact keys before single-wildcard patterns. Compare pattern prefixes
    before the wildcard by length, then the full key by length. A winning
    key controls the request even when it blocks it.
 -  In a target array, examine entries in order. Continue past unmatched
    entries, invalid package targets, and `null` as in the pinned
    [Node.js implementation][node-resolver]. An external `imports`
    target's bare lookup is part of target selection. Its invalid
    package-target error can trigger array fallback. Other errors,
    including a missing package or an unexported subpath, terminate
    the request. Return the first concrete target. If the array is
    exhausted, return the last invalid-target error or `null` that
    it recorded. A later `null` clears an earlier invalid-target error.
    Return no match if every entry was unmatched. An unmatched entry
    leaves any pending error or block in place. An empty array blocks
    the request. A selected file's absence, real-path containment
    failure, format, or compile error never causes a retry in a map
    or array.
 -  A local map target must start with `./`. Reject `.`, `..`,
    *node\_modules*, and encoded variants as path segments after that
    prefix, including in wildcard substitution. Reject encoded path
    separators. An encoded separator in the selected path ends the
    request without array fallback.
    Accept the empty segments that the pinned implementation
    admits in local targets and wildcard substitutions. A supported
    double slash preserves the selected target and array position.
    Follow the installed-directory symlink first. Check
    target containment by path segment against that real package root,
    both before and after following target symlinks. Reject real
    targets under a nested *node\_modules/* as well as targets outside
    the root, even where Node.js permits them. An external `imports`
    target starts its bare lookup at the declaring scope. A peer request
    from package source starts at the real importer's directory. Both
    check containment against the newly selected package root. A
    workspace root outside *node\_modules/* uses the same rules.
 -  With non-null `exports`, an unexported or blocked subpath fails.
    Absent or top-level null `exports` permits the legacy root fallback.
    Try string `main` exactly, then its *.js*, *.json*, and *.node*
    variants, then the three index variants under `main`, then those
    under the package root. Skip missing probe files. A deep request
    names an exact file. Keep these paths inside the selected package in
    both their lexical and real forms, outside nested *node\_modules/*.
    Ignore the top-level `module`,
    `browser`, and `source` fields. These probes select files even
    when their formats are outside the profile.

Record the manifest and matched map key, condition keys, and array indices
that selected a target. An external `imports` mapping can add a second
selection through another package's `exports` to the same path.
Condition and array order govern selection before opening the target file.

### Module format

Classify a file inside an installed package before it reaches the
frontend. Outside that package policy, keep existing project entry goal
selection and explicit local module and JSON behavior.

 -  *.mjs* is ESM. *.cjs* is CommonJS. *.js* is ESM when the closest
    package scope has `type: "module"`. Missing `type`, missing scope,
    `type: "commonjs"`, and unrecognized `type` values classify an
    installed *.js* file as CommonJS. Omit syntax detection.
 -  Distinguish a CommonJS entry reached across a package boundary, a
    CommonJS dependency reached from within its own package, and a
    `require`-only package map. Consider the last finding only when an
    exact or pattern key matched and its normal target selection returned
    no match. Reevaluate that key with `import` removed and `require`
    added, keeping all other conditions and map order. Report
    `require`-only if this selects a syntactically valid local target or
    external bare target through a `require` condition. The hypothetical
    selection does no further package lookup or file probes. A hypothetical
    block, error, or no match leaves the original finding. A block,
    invalid target, or missing file during normal resolution keeps its
    original finding. The hypothetical target's existence and format
    are unknown and it never reaches the frontend.
 -  *.json* keeps the `with { type: "json" }` attribute, default-only
    export, and module-kind checks of ADR 0009 for static requests.
    Literal `import()` retains its existing options and JSON limits.
 -  *.ts* and *.mts* use the existing executable TypeScript profile as
    ESM, with exact specifiers and no *.js* to *.ts* substitution. Node.js
    [refuses type stripping under *node\_modules/*][node-typescript]. The
    later TypeScript unit tests and measures installed source. Report
    a rejected executable construct with package provenance. *.cts* is
    a CommonJS format finding. Declaration files, native addons (*.node*),
    and unknown extensions receive distinct findings before parsing.
    Package FFI declarations require a later, explicit admission policy.

[node-typescript]: https://github.com/nodejs/node/blob/v24.22.3/doc/api/typescript.md#type-stripping-in-dependencies

### Identity and host boundary

Every file module, including the entry, has the canonical `file:` URL
of its resolved real path. Drop query and fragment from file identity.
Node.js keeps these suffixes as instance selectors. Oseo records them
on the written request and shares the instance and its canonical
`import.meta.url`. Symlink aliases collapse. Distinct real paths
stay distinct, including hard links and byte-identical copies. A package
instance is the real directory selected by package lookup. Within that
root, relative files carry its instance unless a nested dependency
boundary intervenes. A file reached by a direct path can be attributed
from its real installed directory. Keep ownership unassigned where it
cannot be determined. A later lookup can assign an instance to a
previously observed file, such as a workspace file first reached through
a direct path. Revalidate its format, scope, outgoing resolution and
applicable admission checks before accepting the graph. Reject conflicting
observations in either discovery order. Previously parsed source or a
cached edge cannot establish compatibility. Keep one module identity.
Name, version, and hash are observations about an instance. Preserve the
original specifier and the selected URL before real-path normalization
for diagnostics. Custom and in-memory loaders continue to supply
canonical URLs without a host filesystem lookup.

Make `ModuleResolver.resolve()` return a promise. Discovery awaits
resolution in source order without changing evaluation order, and applies
the existing trust checks on each relevant edge, including repeated
requests. Canonicalize file entry and Script referrer paths through the
same host boundary. Registered private entries still use their existing
file-identity guard.

The resolver result carries request observations on success and failure
along with the existing canonical ID and diagnostics where available.
The loader reports source and format observations for the selected ID.
The graph builder associates those facts with the request occurrence
and supplies its origin chain. The host does not need to know how the
compiler reached the importer.

Both compiler hosts share one deterministic resolution core over an
injected, read-only index. Only the per-build host index performs filesystem
operations. It looks up directories and manifests on demand. Keep missing
entries distinct from I/O errors. Memoize observations, including misses,
within one build. Record SHA-256 of the raw manifest and file source
bytes used by the build. For a synthetic module, record the identity and
digest supplied by its loader when available. A subsequent build starts
with a fresh index. Contradictory
observations in one build fail with a diagnostic. This is a record of
observed inputs. It provides no atomic snapshot across unrelated files.

### Provenance and trace

Add optional `packageProvenance` to `Diagnostic`. Populate it for
package resolution, loading, parsing, linking, and compilation findings
where the graph can associate the diagnostic with a package. Retain the
diagnostic's code, range, and first-line format. Render structured
provenance as notes. Preserve existing notes and unrelated diagnostics.

| Provenance field | Contents                                                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `classification` | Stable category for resolution, format, convention, language, runtime API, or native dependency. Include a stable reason within the category.                                                             |
| `package`        | Requested package name, observed manifest name and version, canonical instance directory, and root manifest reference where known. Distinguish the selected target's package from the importer's package. |
| `selection`      | Ordered map steps giving manifest reference, map field, exact or pattern key, and path of condition keys and array indices. Empty when a map was unnecessary.                                             |
| `importerChain`  | Ordered request sites from the module or Script root to the failure, with referrer kind and ID, specifier as written, request kind, and source and byte ranges.                                           |

Omit facts that lookup could not establish, such as a missing package's
version or real directory. When multiple paths reach a failed module,
use the first discovery path for its module diagnostic. Edge diagnostics
use their own request path. A local resolution failure can carry its
classification and chain with no package.

Return a versioned `ModuleResolutionTrace` beside the graph result
and Script request result, including when discovery fails and no graph
or closure is returned. Give it its own discriminant.

| Trace records       | Contents                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Roots and policy    | Written entry and Script paths when available, their canonical IDs, and the active condition set. Record `default` separately as an unconditional match.                                                                           |
| Module visits       | Canonical ID, file or synthetic kind, format, observed instance and scope if known, source digest when read, and load or parse outcome.                                                                                            |
| Request occurrences | Ordered referrer, request kind, source and byte ranges, written specifier and attributes, package and map selection, selected URL and canonical destination when known, format, and outcome. Retain aliases and repeated requests. |
| Manifest reads      | Observed URL, canonical URL, digest of bytes read, parse outcome, and name and version when available. Include nested scopes used solely to classify format.                                                                       |
| Failures            | Diagnostic and a reference to its request or module visit when known. Include failures before lookup and failures of the selected target.                                                                                          |

Use stable discovery and source order, independent of I/O completion.
Record consulted manifests and their outcomes even when a request has no
canonical target. Distinguish observed facts from absent facts. Scope and
instance references point to trace records, so a nested `type` manifest does
not replace the package root's identity. Preserve both module-wide failures and
their reachable request occurrences without duplicating diagnostics. The trace
carries observations only. Native compilation still requires a complete,
validated graph. Keep discovery evidence when later linking or compilation
rejects the graph.

Record compiler version and target alongside the trace for scenario replay.
The laboratory adds the install tool, version, and lockfile digest.
Oseo reads the installed tree and does not parse lockfiles. The graph's
existing source hash identifies content without attesting to installation
integrity. The trace and its digests grant no FFI approval.


Alternatives considered
-----------------------

| Alternative                                                     | Reason it was rejected or deferred                                                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Delegate to Node.js or Deno resolution                          | Host options and versions would determine selection and omit the manifest and condition path.                                    |
| Require an Oseo-specific package entry                          | Existing packages would need to republish before the first checkpoint.                                                           |
| Prioritize `oseo` over `import` or enable host conditions       | Reordering changes author-selected branches. Host conditions can select a runtime API surface Oseo lacks.                        |
| Detect ESM syntax in ambiguous installed *.js*                  | This makes format depend on a parse. The first corpus can show whether the omission is material.                                 |
| Keep lexical URL identity or merge on name and version          | Lexical identity splits symlink aliases and misplaces pnpm dependency lookup. Two copies of a version can see different peers.   |
| Build a synchronous index of the entire install                 | It reads unrelated packages on every build. A lazy injected index supports file and fixture hosts with the same rules.           |
| Put provenance only in rendered notes or return a partial graph | Notes force tools to parse prose. A partial graph could enter native compilation. A typed trace serves both success and failure. |


Consequences and revisit triggers
---------------------------------

Compare package selection with the pinned Node.js reference on admitted
inputs using equivalent conditions. The Node.js process supplies some
default conditions itself, so differential cases must isolate those
defaults or assert the documented divergence. Check both host adapters
against the same tree and keep failures in the comparison.

Revisit syntax detection when a first-checkpoint or subsequent corpus case
depends on it. Revisit format categories when M7 can load CommonJS or
native addons. A measured need for host-specific conditions, path-suffix
instances, or an install layout outside the walk triggers a change to
the contract and trace version where needed. Revisit the identity
representation if an admitted host cannot express it as a canonical URL.
