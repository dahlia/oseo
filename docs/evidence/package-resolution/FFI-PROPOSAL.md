Proposed installed-package FFI definitions
==========================================

These two proposals need maintainer confirmation before they become
part of [*PLAN-PKG.md*](../../../PLAN-PKG.md). The
[`G-PKG` gate](../ffi-rollout/WORK-GRAPH.md#blocked-steps) also requires
package delivery steps 1 to 3 to land. Its F7 units own implementation
and preview evidence under
[*PLAN-FFI.md*](../../../PLAN-FFI.md#pilot-and-rollout).


Locked package identity
-----------------------

### Recommendation

Bind a root-project approval to the package instance selected by
[ADR 0033](../../adr/0033-installed-package-resolution.md) and to an
observed content snapshot. Use the tuple below as the package portion
of the approval.

| Field            | Comparison                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Instance root    | Canonical absolute `file:` URL of the selected package directory's real path.                                                                                                              |
| Name and version | Exact observed strings from the instance's root manifest. Both must be present for package bindings.                                                                                       |
| Content snapshot | Versioned digest of the files and directories owned by that installed instance. Include the root manifest, JavaScript wrappers, nested manifests, declarations, and bundled native inputs. |

For version 1, enumerate the instance root by relative path and prune
every nested *node\_modules/* directory or dependency symlink, including
package-manager metadata under it. Those dependencies have their own
identities when reached. Reject a symlink inside the included tree,
unreadable files, special files, and paths that cannot be represented
losslessly. Follow the symlink that selected the package directory
before enumeration. Regular hard-linked files contribute the bytes at
each owned path. The contract permits pnpm's linked package roots and
hard-linked contents while requiring native inputs to meet the existing
[F6-01 snapshot rules](../ffi-rollout/F6-01.md).

Hash a versioned sequence of records sorted by the UTF-8 bytes of
slash-separated relative path, with exact spelling and no case or
Unicode folding. Prefix the stream with the ASCII bytes of
`oseo-package-tree-v1\0`, with a terminal zero byte. Each record starts
with a one-byte kind (`0` for directory, `1` for file), then the path's
byte length and UTF-8 bytes. A file record adds the file's byte length
and its raw 32-byte SHA-256 digest. Encode lengths as unsigned 64-bit
big-endian integers. Hash the stream with SHA-256. Record the manifest
and declaration digests
individually as well for diagnostics. Directory entries and file contents
determine this snapshot. Inodes, modification times, install tool,
lockfile, and finder order are outside the comparison.

Record the package-relative declaration path and binding name, target,
provider, link kind, link symbol and symbol version, and verified native
inputs in the approval. The SDK rule in *PLAN-FFI.md* remains separate.
An SDK update within the approved range can reuse approval if provider,
link symbol, and symbol version still match and the native input
verification passes. A changed bundled input still changes package
content. F7-02 owns the approval file encoding and renewal diagnostics.

Use the observed identity from the resolved graph. Hash the same raw
manifest, declaration, and executable source bytes that the build
consumes. Keep the verified snapshots as the input to parsing and
adapter preparation. Check the selected roots, package digests, and
native inputs again before a C tool can run. Stage native inputs from
the verified bytes using F6-01. Refuse a build when selected paths and
observed bytes cannot be reconciled with the approval, including when an
install changes during preparation. Apply the existing native input
rechecks before later build steps and publication.

The approval is local to an installation, including its absolute
location. A manifest digest and the graph's source hashes alone cover
only files discovery happened to read. The package snapshot also covers
an edited wrapper, declaration, or bundled file that the reviewed build
did not previously visit. A content digest records the observed install
and does not attest to its registry origin.

### Cases the approval must distinguish

| Case                                                                       | Result                                                                                                                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two installed versions with the same name                                  | The roots and versions differ. Approving one grants no access to the other.                                                                                                                      |
| Two copies with equal name, version, and bytes                             | The real roots differ, including for separate pnpm peer instances with hard-linked files. Approval is per root.                                                                                  |
| Two pnpm symlinks to the same package root                                 | They select one instance and can use the same approval. The trace retains both requests. Retargeting one link to a different root requires approval there.                                       |
| Hoisting, deduplication, or relocation                                     | If lookup selects a different real root, obtain approval for that root. An alias change that still selects the same root and bytes preserves identity.                                           |
| Reinstall at the same path                                                 | Identical observed bytes and tree preserve identity. A patch to JavaScript, an altered declaration, a repacked bundled header, or a byte-order mark changes the digest even at the same version. |
| Changed nested dependency                                                  | It does not change the containing instance's snapshot. Recheck the selected dependency and any wrapper on the value path under F7-03.                                                            |
| Package entry now chooses a different declaration, or native inputs change | Require an exact approved declaration and binding, target, provider, link kind, and verified inputs for the new selection. A stale approval cannot authorize it.                                 |

### Alternatives

 -  Name and version, or a content digest alone, would both conflate
    distinct installations that can resolve different peer dependencies.
 -  A logical import name or symlink path would duplicate approvals for
    aliases and could reuse an approval after a link is retargeted.
 -  The real root with only the root manifest and declaration digests
    would miss changed wrappers and bundled files. Hashing only the
    files reached by the current graph would make an approval depend
    on which part of the package a build happened to visit.
 -  Registry or lockfile integrity as the approval key requires
    package-manager-specific data and says nothing about edits to the
    installed bytes. The laboratory can retain that data for replay.
 -  Reusable approvals across install locations would require an
    independently verified mapping to the same reviewed instance and
    peers. Revisit this policy if the preview demonstrates that
    installation-local approvals prevent reproducible use.


Package declaration entry points
--------------------------------

### Recommendation

Give the root *package.json* an explicit `oseo.ffi` array of exact,
package-relative declaration paths. A package can keep a declaration
private behind its JavaScript wrapper, or publish a subpath with the
ordinary `exports` rules.

~~~~ json
{
  "name": "@example/native-counter",
  "version": "1.0.0",
  "type": "module",
  "oseo": {
    "ffi": ["./native/counter.ffi.d.ts"]
  },
  "exports": {
    ".": "./index.js",
    "./counter": {
      "oseo": "./native/counter.ffi.d.ts",
      "types": "./native/counter.ffi.d.ts",
      "default": "./portable-counter.js"
    }
  }
}
~~~~

The root manifest gives the entire list for that instance. Treat paths
as case-sensitive, slash-separated relative filenames beginning with
`./` and ending in *.ffi.d.ts*. Reject duplicates, patterns, empty
segments, dot segments, *node\_modules/* segments, backslashes, URL
escapes, queries, and fragments. Check exact path spelling, a regular
file, and real-path containment. A nested manifest cannot add an entry
to that list. A wrong suffix or missing file yields a diagnostic
identifying the manifest and listed path.

An ordinary value request must first select a file through the admitted
resolver, subject to package export visibility. Match the selected
file to the list of its resolved owner before passing it to the FFI
frontend as a registered virtual module. Use a virtual identity scoped
to that instance and the declared relative path. A type-only import, a
synthetic identity, a guessed suffix, or a declaration listed by
another instance cannot register a binding. Missing or ambiguous
ownership fails admission. An unlisted *.ffi.d.ts* selected by a value
request remains a format error. If only `types` names a declaration,
ordinary value selection still fails or reaches the executable fallback.
Listing a file grants no native access by itself.

F7-01 discovers and validates declarations from the resolved instance.
F7-02 compares the approval tuple before invoking native tools. F7-03
checks every value path, including aliases and re-exports after an
earlier approved visit. Require approval for an installed wrapper on
the path and reject a path through a literal `import()`, including
when the call only reaches the wrapper. Explicit type-only imports
remain erased and require no approval. F7-04 verifies the published
package in fresh npm and pnpm consumers with and without approval.

### Alternatives

 -  A dedicated executable `ffi` condition would alter ordinary
    package selection and leave relative wrapper imports without a
    declaration registry. `oseo` can already select an exported file.
 -  The `types` condition and top-level `types` describe editor and
    type-checker inputs. Treating them as binding registrations would
    let ordinary type metadata name native inputs.
 -  Automatically scanning for *.ffi.d.ts* would let an unrelated
    file addition expand the package's declared surface. It would
    also make admission depend on directory layout.
 -  A conventional sidecar manifest could express the same list but
    adds a second discovery path and content binding. Revisit if a
    package manager demonstrably strips the chosen manifest field.
