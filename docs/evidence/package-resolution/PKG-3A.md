PKG-3A installed package rules
==============================

[PKG-3A](./WORK-GRAPH.md#step-3-installed-esm-and-first-corpus-checkpoint)
implements the file host and CLI part of
[ADR 0033](../../adr/0033-installed-package-resolution.md). The pinned
reference is the [Node.js 24.22.3 resolver][reference]. The integration
fixtures, generated differential tests and rung 1a scenarios belong to
PKG-3B and PKG-3C.

[reference]: https://github.com/nodejs/node/blob/v24.22.3/lib/internal/modules/esm/resolve.js


Behavior changes
----------------

 -  The indexed host accepts absolute local `file:` URLs and bare names,
    including scoped names and exact deep requests. Plain absolute paths and
    non-file URLs remain outside the file resolver. Bare names always search
    packages, even for names such as `fs`. The two explicit built-ins and the
    private intrinsic dispatch stay in place. Other `node:` requests still
    report `runtime-api` with reason `unsupported-builtin`.
 -  A matching scope name with non-null `exports` selects a self-reference.
    A failed self-reference retains the known owner in the trace.
    For other bare names the first directory in the real importer's ancestor
    walk wins. A failed copy never yields to a higher copy. An absent bare
    package now reports `missing-package`. The two corresponding assertions
    changed in *tests/package-resolution-trace.test.ts*. The test262 runner
    test now checks that a missing install gives no evidence for an expected
    `SyntaxError`. It uses an HTTPS URL for the unsupported specifier check.
 -  The nearest manifest supplies `imports`, self-reference and `type`.
    A local alias resolves from its declaring directory. An external alias
    starts a bare lookup there. A nested dependency can have a different
    peer from the one visible to the project.
 -  Exact keys precede patterns. The longest prefix wins, then the longest
    trailer. The trace keeps matched keys, condition names and array indices,
    including both steps of an external alias. A selected block reports
    `blocked-target`. An absent export reports `not-exported` and an absent
    alias reports `undefined-import`.
 -  Array fallback follows the pinned implementation. An unmatched branch
    preserves the pending block or invalid target. A later block or invalid
    target replaces it. The first concrete target wins even if the file is
    absent. An invalid export in the dependency of an external alias permits
    fallback. A missing package or unexported subpath ends the request.
    A boolean or number at the top of `exports` supplies no root key.
    An invalid external name, a bad wildcard request or an encoded path
    separator in a selected URL ends the request as `invalid-specifier`.
    A local target treats raw backslashes as file URL separators, including
    when checking for forbidden segments.
 -  Absent or null `exports` enables legacy root lookup. The host probes
    string `main`, its extension variants, indexes below it and then root
    indexes. Each variant group uses *.js*, *.json* and *.node* in order.
    Deep requests stay exact. Top-level `module`, `browser` and `source` do
    not participate.
 -  On the root shortcut, `run` and `build`, repeat `--conditions NAME` to
    add executable conditions. For example,
    `oseo build --conditions bun --conditions development app.mjs` adds two.
    The CLI and the resolver reject `types`. The trace sorts and deduplicates
    the set. Manifest key order still determines selection.
 -  Installed entries use module goal even when an in-process caller
    supplies text for an existing entry. Text with no file still works.
    A `--script` prelude must also pass the file checks. An installed
    module cannot serve as a Script, including when a later workspace
    lookup establishes its owner. Static JSON imports still need
    `with { type: "json" }`. The format findings distinguish CommonJS entries,
    internal CommonJS dependencies, declaration files and unknown extensions.
    Native addons give a native dependency finding. Only a matched key with
    no normal choice can give `require-only`. The hypothetical lookup swaps
    `import` for `require` without opening files or walking dependencies.
 -  A later bare lookup can identify the owner of a workspace file already
    reached by path. The host checks prior files under that root, including
    siblings without requests. The trace records `esm` for a *.js* file
    in a module scope in either discovery order. This format observation
    leaves the project entry goal alone. A scope or admission conflict
    fails the graph. Two linked packages cannot claim overlapping files
    through nested roots in either order. A Script also fails when its own
    `import()` establishes a boundary requiring the Module goal. Selecting
    `--module` up front admits that case. The compiler repeats successful
    outgoing lookups as in
    [PKG-2C](./PKG-2C.md). A lookup that already failed still fails the graph.
 -  The root FFI guard checks final package ownership. An installed link to
    a registered wrapper inside a manifestless project subdirectory confers
    no authority. Package manifests cannot register bindings. A package
    export that names a private runtime entry fails at the existing guard.


Differences from Node.js
------------------------

Oseo enables `oseo` and `import` with unconditional `default`. Host and native
target add no conditions. No host resolver, builtin table, package manager
or runtime loader participates in installed lookup. Closed snapshots keep
their existing URL-only resolver. Literal `import()` discovers its target
during compilation.

PKG-3B found two differences in the package map comparison.

 -  For an external `imports` target with a dot or *node\_modules*
    segment in its subpath, Oseo rejects the request before lookup.
    Node.js may first encounter an invalid target in the dependency.
    That failure can let Node.js continue in the enclosing array.
 -  A top-level boolean or number in `exports` has no root key. Oseo
    reports `not-exported` for this non-null field. Node.js tries the
    legacy entry.

The walk skips *node\_modules/node\_modules/* and bounds scope at installed
roots, including linked workspaces. Oseo validates names and subpaths before
lookup, including empty name components, escapes and separators.
A name with a trailing space selects a distinct directory. An unpaired
surrogate in a name fails before the directory walk. Local map
targets reject dot segments, *node\_modules* segments and encoded equivalents.
The host also checks the combined path after wildcard replacement.
Empty segments in local targets and wildcard captures remain valid. A map
or legacy target must stay inside the selected real directory and outside
nested *node\_modules/* both before and after following links. File identity
still drops queries and fragments. The trace retains the selected URL.

Oseo omits syntax detection for installed *.js*. Only `type: "module"` in the
nearest scope admits it. Files ending in *.mjs* use ESM and *.cjs* and *.cts*
use the CommonJS finding. Oseo admits executable *.ts* and *.mts* through its
existing profile even inside *node\_modules/*. It never substitutes *.ts* for
*.js*. CommonJS execution, native addons and package FFI remain closed.


Evidence and replay
-------------------

The [target tests](../../../packages/host/tests/package-target.test.ts)
exercise selection without file probes. The
[host tests](../../../packages/host/tests/package-resolution.test.ts)
use an injected index. The
[CLI tests](../../../packages/cli/tests/package-conditions.test.ts)
write temporary installs and use MIR emission. The two compiler hosts
matched their respective step 2 results on all 30 lines of the
[FFI identity probe](../ffi-rollout/version-1-identity.ts). This covers
adapter contents and archive keys for each target and configuration.

~~~~ sh
mise run build
set -- packages/host/tests/*.test.ts packages/compiler/tests/modules.test.ts \
  packages/cli/tests/*.test.ts tests/package-resolution-trace.test.ts \
  tests/user-ffi-root.test.ts tests/test262-runner.test.ts
mise exec -- node --test --test-concurrency=1 "$@"
mise exec -- deno test -A "$@"
probe=docs/evidence/ffi-rollout/version-1-identity.ts
mise exec -- node "$probe" . "$SCRATCH"
mise exec -- deno run -A --config deno.json "$probe" . "$SCRATCH"
mise run check
~~~~

Use the same absent scratch path for every probe. Compare with `0299540e5`.
No runtime asset, ABI, property seed or slow test weight changed. Package
tests already run under both hosts. This unit records no timing result.
Native macOS, the full gates and the reviewed test262 comparison remain
open for the coordinator.


Projects installed as dependencies
----------------------------------

The test262 checkout lives under *node\_modules/* without a module
`type`. Its harness sets the parse goal. The optional in-process
`projectRootUrl` selects the previous project format rules there.
The host requires a local absolute file URL for an existing directory.
It compares real directory boundaries. The exemption ends at nested
*node\_modules/*, outside the real tree and on a bare package lookup.
Direct loads check format too. Ownership, FFI and private runtime checks
still apply. The CLI commands expose no project root option.

A scratch scan read all 43,007 pinned sources. It checked literal module
requests in the Babel tree and inspected parse failures separately. It
found two nonempty bare requests and no `#` or absolute file URL.
The duplicate binding in *test/language/import/dup-bound-names.js* fails
at parse time before it can request `z`. An empty string still reports
an unsupported specifier.

A second check used the runner with a stub executor. It selected modules,
cases with the `dynamic-import` feature and `dynamic-source` cases with
an `import()` call. All 815 graphs passed to the executor matched. Of
466 results without execution, 465 matched in full. Only
*test/language/module-code/top-level-await/syntax/await-expr-dyn-import.js*
changed. It retains `unsupported-profile-feature`, with the capability
`static-specifier-import-build` and the detail ending in
`Package not found: foo.`. Neither this failure nor a missing bare
static import supplies negative phase evidence.

Using the broader PKG-2C text match also counted a comment and accessors
named `import`. Across those 1,283 cases all 816 graphs and 466 of 467
other results matched. The same `foo` request accounts for the difference.
