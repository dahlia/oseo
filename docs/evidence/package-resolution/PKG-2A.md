PKG-2A compiler graph
=====================

[Unit PKG-2A](./WORK-GRAPH.md#work-units) makes `ModuleResolver.resolve()`
asynchronous and returns a `ModuleResolutionTrace` from `buildModuleGraph()`
and `buildScriptRequests()`, on failure too. The types follow the
[agreed interface](./WORK-GRAPH.md#interface-agreement-for-pkg-2a-and-pkg-2b)
and the
[ADR 0033 trace](../../adr/0033-installed-package-resolution.md#provenance-and-trace).
The file host reported no observations when this unit landed.
[PKG-2C](./PKG-2C.md) connected the host index later.


Decisions
---------

 -  Trace requests are numbered separately from `ModuleGraph.requests`, which
    lists only resolved ones. Linking and FFI checks keep the records they
    used before.
 -  A module's first load creates its visit. Later requests point to that
    visit, so a module that fails once has one diagnostic, however many
    requests reach it. A request whose target it may not use has its own
    `refused` outcome.
 -  Package and scope references point to trace records. A nested *package.json*
    therefore stays separate from the manifest at the package root.
 -  The coordinator and PKG-2B agreed that a host may set
    `packageProvenance.classification` on a diagnostic. PKG-2B owns the
    host's reason strings. When the host provides no classification, discovery
    uses `unresolved` or `unloadable`. An ordinary failure outside any package
    gets no provenance.
 -  Two different facts about the same module, package, or manifest fail the
    build with `OSEO3001`, in either order. A later lookup can still assign a
    package to a file first reached by its path.
 -  A contradiction can also join two kinds of record. A package must match its
    root manifest, and one selected URL must lead to one module. The first
    observation wins each fact, and the trace keeps the rest.
 -  Paths that lead to one canonical manifest keep separate records and must
    agree on its contents. Provenance is completed when discovery ends, so a
    module that failed first can still name a package found later.
 -  A request's `specifier` is the decoded string, before any package or import
    map. ADR 0033 asks for the specifier as written. Its byte range locates the
    source spelling, and the Script interface carries no source text to copy
    an escape sequence from.
 -  `ModuleGraphOptions.root` and `ScriptRequestReferrer.root` are additions to
    the agreed interface. They take the written path and the observation from
    `resolveEntry()`, which no other parameter could carry into the trace.


Adapted callers
---------------

`fileModuleResolver` keeps its rules and returns a promise. Its body is now the
synchronous `resolveFileModule()`, because the frontend that drops type-only
FFI imports in *packages/cli/src/user-ffi.ts* cannot await a resolver. The
private URI scan resolver and the import walk in *tools/test262.ts* await the
new signature. Besides *modules.test.ts*, seven test files changed only in how
their resolvers or resolver calls are declared, and every existing assertion is
unchanged.

Two of those files are pinned as replacement evidence in the
[exclusion audit](../../m5c-closure/exclusion-audit.yaml):
*tests/module-goal-validation-source.test.ts* and
*tests/property/m5-import-attributes.property.test.ts*. They gained one and
two `async` keywords, so the audit's digests changed. The assessments that
cite them did not.


Evidence and replay
-------------------

The [graph tests](../../../packages/compiler/tests/modules.test.ts) resolve
with delays that would reorder concurrent requests. They cover a cycle,
aliases, repeated imports, a re-export, and a discovery edge, then inject
failures at attribute checking, resolution, loading, and parsing. Further
cases cover a module reached by three requests, a Script with a module's
identity, a link failure after discovery, and contradictory observations.

~~~~ sh
mise run build
file=packages/compiler/tests/modules.test.ts
mise exec -- node --test "$file"
mise exec -- deno test -A "$file"
probe=docs/evidence/ffi-rollout/version-1-identity.ts
mise exec -- node "$probe" . "$SCRATCH"
mise exec -- deno run -A --config deno.json "$probe" . "$SCRATCH"
mise run check
~~~~

The [version 1 probe](../ffi-rollout/version-1-identity.ts) creates `$SCRATCH`
and removes it, so name a path that does not exist. It printed the same 30 lines
before and after the change under each host. The adapter bytes and archive keys
it reports did not change.


Open work
---------

[PKG-2C](./PKG-2C.md) closed the first three items.

 -  *packages/compiler/src/module-compile.ts* adds no package provenance to
    compilation diagnostics. ADR 0033 asks for it, and PKG-2C has the file.
 -  PKG-2C has to pass the root observations, and forward `activeConditions`
    through the resolver wrapper in *packages/cli/src/user-ffi.ts*. That
    wrapper's `resolveRequest()` reads URLs only and needs review when virtual
    FFI identities use real paths.
 -  A package assigned to an already parsed module does not make the graph
    resolve that module's requests again. ADR 0033 requires that check before
    step 3 accepts such a graph.
 -  The full test, test262, and extended property gates are left to the
    coordinator. No macOS run was made.
