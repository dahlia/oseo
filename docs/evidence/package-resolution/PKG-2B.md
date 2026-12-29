PKG-2B host index
=================

[Unit PKG-2B](./WORK-GRAPH.md#work-units) adds `createPackageIndex()` and
`createFileModuleResolution()` to `@oseo/host`. PKG-2C wrote this record after
the merge, from the sources and from the PKG-2B worker's report. The report is
not in the repository, so statements that rest on it alone are listed under
[Reported by the worker](#reported-by-the-worker).


Decisions
---------

 -  One index serves one build. It keeps the first observation of every path,
    including misses, real paths, and file bytes. A new build needs a new index
    to see an edit.
 -  Absent paths, directories, and I/O errors are distinct results. A file that
    changes between two observations of one build is an I/O error.
 -  Entry resolution, relative requests, and loading share one implementation
    for Node.js and Deno. It is built on the Node.js filesystem API that both
    provide.
 -  A module's identity is the `file:` URL of its real path, without a query or
    fragment. The observation keeps the selected URL from before links were
    followed. A path that no `file:` URL can name exactly is refused.
 -  The nearest *package.json* above the real path is the module's scope. The
    search stops below *node\_modules/*. An invalid or unreadable manifest fails
    resolution, and the manifests consulted so far stay in the observation.
 -  A missing file fails when its request resolves. The earlier loader failed
    when it read the file, after the referrer's other requests had resolved.
 -  Digests are SHA-256 over the bytes read. The module graph's `sourceHash`
    keeps its FNV value.
 -  Extra conditions are rejected until installed package maps exist.

PKG-2C changed the index's URL spelling and four first lines in the resolver.
Both changes are in the [PKG-2C record](./PKG-2C.md).


Evidence
--------

The [index tests](../../../packages/host/tests/package-index.test.ts) use
temporary trees. They cover symbolic links, loops, hard links, redundant
separators, changes during a build, and aliases that are first seen after paths
below them. The
[resolver tests](../../../packages/host/tests/package-resolution.test.ts) run
over a fixture index without a filesystem.


Reported by the worker
----------------------

 -  After the last merge, `mise run check` passed. The focused suites passed 139
    tests with one skip under Node.js, and 128 with one ignored under Deno.
 -  The [version 1 probe](../ffi-rollout/version-1-identity.ts) printed the same
    30 lines as before the unit under each host.
 -  Codex reviewed seven rounds and its 19 confirmed findings were fixed. The
    seventh round's fixes had no further round from Codex. Claude Code then
    reviewed the whole change, and its second round had no findings. The first,
    lightweight review pass never completed.
 -  No macOS or Windows run was made, and the full gates were left to the
    coordinator.
