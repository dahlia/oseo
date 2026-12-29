Installed-package FFI decisions
===============================

Accepted on 2026-12-29 under [*PLAN-PKG.md*](../../../PLAN-PKG.md).
The [`G-PKG` gate](../ffi-rollout/STATUS.md#maintainer-decisions-of-2026-12-29)
still requires package delivery steps 2 and 3 to land. Its F7 units own
implementation and preview evidence under
[*PLAN-FFI.md*](../../../PLAN-FFI.md#pilot-and-rollout).


Locked package identity
-----------------------

### Approval identity

Bind a root-project approval to the package instance selected by
[ADR 0033](../../adr/0033-installed-package-resolution.md) and to an
observed content snapshot. Use the tuple below as the package portion
of the approval.

| Field            | Comparison                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Instance path    | Normalized relative path from the consuming root project's real directory to the selected package's real directory.                                                                        |
| Name and version | Exact observed strings from the instance's root manifest. Both must be present for package bindings.                                                                                       |
| Content snapshot | Versioned digest of the files and directories owned by that installed instance. Include the root manifest, JavaScript wrappers, nested manifests, declarations, and bundled native inputs. |

The resolved graph, diagnostics, and trace continue to use the absolute
canonical `file:` URLs defined by ADR 0033. Derive the approval path
from the instance already selected by the graph and the real root of
the project that owns the approval file. Use the project root even if
the file is in a subdirectory or the build starts in a different
working directory. Follow symlinks on both sides before comparing
paths. A symlinked checkout and its real directory yield the same key.
An approval path is a comparison field. Package lookup never follows
paths supplied by the approval file.

Compute the relative path by removing the common ancestor from both
real paths, emitting one leading `..` per remaining project component,
then appending the package components. Use identical path components
from the host's real path results to find the common ancestor.
The persisted form is UTF-8 with `/` separators and exact spelling of
the resulting components. Emit no leading `./`, trailing slash, empty
components, or internal dot segments. Allow `..` only as leading
components followed by a named component. A package elsewhere under
the same native path root can yield `../shared/bindings`. An absolute path,
drive prefix, UNC prefix, or backslash is invalid in the stored field. Reject
noncanonical spellings instead of normalizing them on read. Reject native
components that cannot be represented losslessly in this format, including a
literal backslash in a POSIX filename.

Convert Windows-style separators when deriving the key from native
paths. Require the same native path root before removing the prefix.
On Windows, different drives or UNC shares fail approval with a
location diagnostic, even if a path helper returns leading `..`.
A POSIX mount reached from the same filesystem root can still have a
relative path. The graph retains the resolved URLs. Preserve the real path's
case and Unicode spelling in the serialized key. Do not case-fold, normalize
Unicode, or apply URL escaping or decoding to the stored text. When starting
with the graph's `file:` URLs, decode them through the host's file URL
conversion before deriving the native path. For example, a real directory
written as `C:\team\app\node_modules\café` under the real project `C:\team\app`
produces `node_modules/café`.

For version 1, enumerate the instance's real root by relative path.
Prune each entry named *node\_modules* that is a directory or symlink,
including the package-manager metadata below it. Dependencies selected
from those locations have their own identities. Reject every remaining
symlink inside the included tree,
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
determine this snapshot. Inodes, modification times, the install tool,
and finder order are outside the comparison. A lockfile in the included
tree contributes its bytes like any regular file. The compiler does not
interpret it.

For approval of a binding, record its owner's locked identity, the
package-relative declaration path and binding name, target, provider,
link kind, link symbol and symbol version, and verified native inputs.
For an installed wrapper, record its own locked identity paired with
the exact approved downstream binding tuple. Each intervening installed
wrapper needs that grant even if its manifest declares no binding.

The external SDK rule in *PLAN-FFI.md* permits approval reuse within
the approved version range when the provider, link symbol and symbol
version still match and the new SDK passes native input verification.
Package-owned inputs still require exact content. F7-02 owns the
approval file encoding and renewal diagnostics.

Use the selected instance from the resolved graph. Hash the same raw
manifest, declaration, and executable source bytes that the build
consumes. Keep the verified snapshots as the input to parsing and
adapter preparation. Check the selected roots, package digests, and
native inputs again before a C tool can run. Stage native inputs from
the verified bytes using F6-01. Refuse a build when selected paths and
observed bytes cannot be reconciled with the approval, including when an
install changes during preparation. Apply the existing native input
rechecks before later build steps and publication.

The approval can be committed and shared with teammates and CI.
A checkout at a new absolute location can use it when the resolved
package has the same relative path, name, version, and content digest.
The same rule applies when the package is outside the project. Moving
just the project can put that package at a different relative path
and require a new approval. A manifest digest and the graph's source
hashes alone cover only files discovery happened to read. The package snapshot
also covers an edited wrapper, declaration, or bundled file that the reviewed
build did not previously visit. A content digest records the observed install
and does not attest to its registry origin.

Apply the same rule to a linked workspace whose real path is outside
*node\_modules/*. Any edit to an included source, test, documentation
file, or generated output requires fresh approval, even at the same
version and path. Reverting to the approved tree restores the match.
Keep the persisted approval inside the consuming root project and
outside every approved package root, using real paths for both checks.
Keep build outputs outside the approved trees. If a linked package root
encloses the consuming project, reject package binding approval with a
diagnostic explaining that the approval file would be inside the
approved package. For bindings owned by the consuming root project,
use the root-project preview.

### Cases the approval must distinguish

| Case                                                                       | Result                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two installed versions with the same name                                  | The relative paths and versions differ. Approving one grants no access to the other.                                                                                                                                     |
| Two copies with equal name, version, and bytes                             | Their relative real paths from the same project differ, including separate pnpm peer instances with hard-linked files.                                                                                                   |
| Two pnpm symlinks to the same package root                                 | Both produce the same approval path. The trace retains both requests. A link retargeted to a different relative path needs approval there.                                                                               |
| Hoisting or deduplication                                                  | A newly selected relative real path requires approval. An alias change that preserves the relative real path and other fields preserves the match.                                                                       |
| Moved checkout or different CI checkout                                    | Different absolute roots preserve the match when the relative install layout, name, version, and bytes match.                                                                                                            |
| Package outside the checkout                                               | A path such as `../shared/bindings` must match exactly on each machine. Moving the checkout and its external dependency together can preserve the match.                                                                 |
| Symlinked project root                                                     | Opening the same checkout through another symlink leaves the approval path unchanged.                                                                                                                                    |
| Windows-style paths and non-ASCII names                                    | Equivalent same-volume native paths yield the same slash spelling. Different canonical Unicode or case spelling changes the key. No portable key exists across unrelated native roots.                                   |
| Reinstall at the same relative path                                        | Identical observed bytes and tree preserve identity. A source patch, altered declaration, repacked bundled header, or byte-order mark changes the digest even at the same version.                                       |
| Changed nested dependency                                                  | The containing instance's snapshot stays the same. Recheck approvals for selected binding owners and wrappers on the value path under F7-03.                                                                             |
| Edited linked workspace                                                    | The relative real path still matches. An edited included file changes its snapshot and fails the old approval before native tools run. A change confined to excluded dependencies is checked on the resolved value path. |
| Package entry now chooses a different declaration, or native inputs change | Require an exact approved declaration and binding, target, provider, link kind, and verified inputs for the new selection. A stale approval cannot authorize it.                                                         |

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
 -  An absolute real path would tie the approval to a particular
    checkout location, even when another checkout retained the same
    relative install layout and package bytes.


Package declaration entry points
--------------------------------

### Declaration list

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
      "oseo": "./native/counter.ffi.js",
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

Each listed *.ffi.d.ts* file reserves the corresponding *.ffi.js*
virtual path under the same owner, following
[*PLAN-FFI.md*](../../../PLAN-FFI.md#declarations-and-closed-builds).
Within the package, a wrapper can import
`./native/counter.ffi.js`. For a cross-package request, the package
map must select that virtual path through `exports`. TypeScript
continues to read the physical declaration for types.

Apply ordinary specifier and map selection first. Before checking that
the selected target is a regular file, check for an exact registered
virtual path under its resolved owner. Resolve its parent and the
physical declaration within the same real package root, outside
pruned dependency subtrees. Reject any existing filesystem entry at
the reserved virtual path. Pass the physical declaration's verified
bytes to the FFI frontend. Form the virtual module's canonical file URL
from the contained real parent and the reserved *.ffi.js* filename.
Scope the registration to that package instance. The registered mapping is an
FFI admission rule. Ordinary source resolution still uses exact files.

Direct file requests across the package boundary fail declaration
admission. A type-only import, a guessed suffix, or a declaration listed
by another instance cannot register a binding. Missing or ambiguous
ownership fails admission. A value request that selects a physical
*.ffi.d.ts* remains a format error. If only `types` names a declaration,
ordinary value selection still fails or reaches the executable fallback.
Listing a file grants no native access by itself.

F7-01 discovers and validates declarations from the resolved instance.
F7-02 compares the approval tuple before invoking native tools. F7-03
checks declaration visibility and approvals on every value path,
including aliases and re-exports after an earlier approved visit.
Require each installed wrapper's grant for the downstream binding and
reject a path through a literal `import()`, including
when the call only reaches the wrapper. Explicit type-only imports
remain erased and require no approval. F7-04 verifies the published
package in fresh npm and pnpm consumers with and without approval.

Exercise an exact private virtual import, an exported virtual target,
a real file at the reserved path, and a value request for the physical
declaration. Cover both a pnpm peer link and a workspace link outside
*node\_modules/*. Verify that a local declaration path into a pruned
dependency or another root fails even when the requester reaches the
file through an alias. For the linked workspace, approve the instance,
edit an included file, and require renewed approval before invoking
native tools. Verify that an approved wrapper of one binding grants no
approval to another downstream binding.
Try a consumer nested inside the workspace package it imports by name.
Reject package approval before native tools run because the consumer
cannot place its approval file outside that package.

Replay one approval from two real project roots with the same relative
layout and from a symlink to either project. Move both a project and its
external package while retaining their relative placement, then move
only the package and check for renewed approval. Use path fixtures for
Windows drive and UNC boundaries, non-ASCII names, literal percent
characters, and rejection of stored internal `..` segments. Compare
persisted approval fields separately from the absolute URLs in the
resolution trace.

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
