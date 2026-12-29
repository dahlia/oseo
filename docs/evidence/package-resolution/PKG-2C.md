PKG-2C composition and migration
================================

[Unit PKG-2C](./WORK-GRAPH.md#work-units) connects the
[host index](./PKG-2B.md) and the [compiler trace](./PKG-2A.md) in the CLI and
moves the callers that read files from disk to the index. Installed packages
are still refused. With this unit, every part of step 2 has landed. The gates
under [Open work](#open-work) have not run.


Behavior that changed
---------------------

 -  The CLI identifies the entry, a Script with `import()`, and every module by
    real path. Two links to one file are one module, and `import "./a.js?x"` no
    longer makes a second instance.
 -  The entry's text, goal, identity, and digest come from one read. When the
    entry is a link, the extension of its real path can also select the module
    goal.
 -  `run` and `build` print every diagnostic of a module build. Notes follow
    each first line: the classification, the packages, the map selection, and
    the import chain. A plain Script still prints its first diagnostic only.
 -  A missing file is now found while its referrer's requests resolve. When a
    build has several failures, the missing-file failure can therefore precede
    a parse error that used to come first.
 -  An invalid or unreadable *package.json* above a file fails the build, even
    for an entry that imports nothing. Node.js also refuses such a file.
 -  An entry whose real path contains a backslash on Linux or macOS is refused.
    Imports of such files were already refused, because an encoded separator is
    not admitted in a `file:` URL.


First lines
-----------

Existing diagnostics keep their first lines. PKG-2A changed none. The PKG-2B
resolver, which no command used yet, had changed four, and each has its earlier
wording again:

| Case                                    | Wording in PKG-2B                | Restored wording                             |
| --------------------------------------- | -------------------------------- | -------------------------------------------- |
| Import of a directory                   | `A module URL must name a file.` | `The module source could not be read.`       |
| Request for an inadmissible `file:` URL | `Invalid module URL.`            | `The module source could not be read.`       |
| Load of an inadmissible `file:` URL     | `Invalid module URL.`            | `The module source could not be read.`       |
| Load of a URL with another scheme       | `Invalid module URL.`            | `Only file module URLs are supported in M4.` |

An inadmissible `file:` URL has a remote host, an encoded separator, or a
malformed escape. The reason for the first three is now a note, and their
classifications are unchanged.


Decisions
---------

 -  `canonicalizeFileModuleUrl()` spells every file identity. The index used
    Node.js's spelling, which writes `~` as `%7E`, while FFI registration and
    the earlier resolver wrote `~`. Unreserved characters are now always
    decoded. A literal percent sign stays `%25`, so *a~b.js* and *a%7Eb.js*
    remain two modules. `fileModuleUrl()` turns a real path into that spelling
    for the index, the entry, and FFI registration, and gives no URL when none
    names the exact path.
 -  Only hosts whose `readTextFile()` reads the local filesystem use the index.
    `readsLocalFiles()` recognizes a copy of a host too, until the copy replaces
    that function. Other hosts supply their own text, so they keep
    `createFileModuleLoader()` and `fileModuleResolver`, which compare URLs.
 -  FFI bindings, private bindings, and supplied text without a file have
    nothing on disk to resolve. The CLI recognizes these by URL before it asks
    the index. Loaders still check which modules import them.
 -  A written path such as *link/../main.js* opens the file that the operating
    system opens. Its identity is that file's real path. A path that opens
    nothing, such as *absent/../main.js* or *main.js/*, is refused as before.
 -  A late package assignment repeats the affected lookups. When a module or
    Script turns out to be in a package that was unknown when its requests
    resolved, discovery resolves them again. A different target, selected URL,
    or map selection fails the build, and so does a fact that contradicts the
    trace. The request keeps the manifests of every attempt. No package is
    known in step 2, so nothing is repeated yet.
 -  Compilation diagnostics in a module get package provenance with the reason
    `compile`. A module that no lookup assigned belongs to the innermost known
    package whose directory contains it, up to a nested *node\_modules/*. A
    Script's own diagnostics get none.


FFI confinement
---------------

A real path hides the link that led to it. A pnpm-style link under
*node\_modules/* that ends at a registered importer has the importer's identity.
`checkUserGraph()` therefore checks two things on each path to a binding: every
importing module must be an unaliased file in the root, as before, and so must
the URL that selected it. The entry's selected URL is checked in the same way.
The [trace test](../../../tests/package-resolution-trace.test.ts) covers a
module outside the root, links inside and outside *node\_modules/*, a linked
directory, and an aliased entry.


Digests and identities that contain URLs
----------------------------------------

 -  The index's canonical URLs, and so the trace, change for a path with `~`.
 -  Module IDs, and the names in MIR and generated C that contain them, change
    for a file reached through a link or with a query or fragment.
 -  FFI adapter bytes and runtime archive keys do not change. The
    [version 1 probe](../ffi-rollout/version-1-identity.ts) printed the same 30
    lines before and after under each host.
 -  `sourceHash`, manifest digests, and source digests cover contents and no
    URL.


Callers
-------

The [test262 runner](../../../tools/test262.ts), the
[demonstration benchmark](../../../tools/perf/demo-build.ts), three test
helpers, and one native test now use the index. The tests share
[`openEntryFile()`](../../../tests/entry-module-files.ts). The runner now needs
the case file on disk, so seven of its unit tests write the source they pass.

Closed snapshots and in-memory loaders keep `fileModuleResolver`, because their
URLs name no file. Two more tests read files and could move:
*tests/ds12-module-observables-native.test.ts* and
*tests/property/m5-import-attributes.property.test.ts*. They keep the URL
resolver because the
[exclusion audit](../../m5c-closure/exclusion-audit.yaml) pins their digests and
their results do not depend on the choice.


Evidence and replay
-------------------

~~~~ sh
mise run build
mise exec -- node --test packages/host/tests/*.test.ts \
  packages/compiler/tests/modules.test.ts packages/cli/tests/*.test.ts \
  tests/package-resolution-trace.test.ts tests/user-ffi-root.test.ts \
  tests/test262-runner.test.ts
mise exec -- deno test -A packages/host/tests \
  packages/compiler/tests/modules.test.ts \
  tests/package-resolution-trace.test.ts tests/user-ffi-root.test.ts
probe=docs/evidence/ffi-rollout/version-1-identity.ts
mise exec -- node "$probe" . "$SCRATCH"
mise exec -- deno run -A --config deno.json "$probe" . "$SCRATCH"
mise run check
~~~~

`$SCRATCH` must name a path that does not exist.

A scratch script ran the 1,283 reviewed test262 cases that are modules or call
`import()` through the runner's classification, with an executor that starts no
native build. In 816 cases the module graph equaled the recorded one. The other
467 were classified without execution, and their classification, observation,
and evidence equaled the record.

A second script ran the 256 reviewed module cases whose record quotes a compiler
diagnostic, with the CLI as the executor. Classification, observation, and
evidence equaled the record in every case. Five of them reached native
execution. Both are partial checks and say nothing about other native results.

Codex reviewed seven rounds. Its 18 findings were confirmed and fixed, and
12 of them concerned entry paths and supplied text. Claude Code then read the
whole change, including the last two fixes, and had no findings.


Open work
---------

 -  *tools/test262.ts* and compiler sources changed, so a full
    `mise run test:test262` comparison is required before this unit counts as
    verified. No manifest record was regenerated.
 -  The full `mise run test` and `mise run test:property:extended` gates are
    left to the coordinator.
 -  Nothing ran on macOS. Its temporary directory is behind a link, so the
    migrated tests were also run on Linux with `TMPDIR` set to a link. That does
    not replace a macOS run.
 -  A lookup that fails before its referrer's package is known is not tried
    again. Step 3 has to decide whether a workspace file reached by path first
    can use its package's `imports`. Until then the build fails, which the ADR
    allows.
 -  Step 3 has to check the late assignment with real packages, in both
    discovery orders. The tests here use a scripted resolver.
