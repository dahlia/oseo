Experimental root-project FFI
=============================

**Root-project FFI is experimental.** The preview is closed. The released
CLI hides `--ffi FILE` and refuses it with `OSEO3002`. Any embedder that
calls `runNativeCli()` or `executeCliInvocation()` can enable the experiment
by passing `experimentalUserFfi: true` in its composition. The embedder must
trust the project that supplies the manifest. The registration format
still awaits the maintainer's decision.
[F6-05](../evidence/ffi-rollout/WORK-GRAPH.md#f6-05-open-the-root-project-preview)
owns the release decision. Ordinary builds read no registration file.

The experiment lets a root project call synchronous C functions from
JavaScript and TypeScript. A declaration describes the ABI. The project
chooses the declaration files, the modules allowed to call them, and any
native code to link. Review the code and headers before approving them.
A native library runs with the program's privileges. The compiler can
check a prototype but cannot prove that C respects a buffer's bounds or
releases a borrowed address before returning.


A system function
-----------------

The [development test](../../tests/user-ffi-root.test.ts) passes
`experimentalUserFfi: true` in the trusted composition and supplies
`--ffi ffi.json` to `run` or `build`. For a system binding,
*ffi.json* can contain just these lists.

~~~~ json
{
  "declarations": ["math.ffi.d.ts"],
  "importers": ["main.ts", "other.js"]
}
~~~~

All three files must exist. Paths are relative to the directory containing
*ffi.json*. This directory defines the root. The files must be regular,
have a single hard link and use their real paths. Paths through
*node\_modules/*, nested packages, symbolic links and parent directories
are refused. Only the listed importers can import raw bindings.

In *math.ffi.d.ts*, declare the C function `ldexp()` under the name
`scale()`.

~~~~ ts
// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
~~~~

The declaration supplies a virtual module at *math.ffi.js*. A real file
there is an error. Both *main.ts* and *other.js* can use a named import
and call it directly.

~~~~ js
import { scale as multiply } from "./math.ffi.js";
console.log(multiply(2, 3)); // 16
~~~~

Passing a string instead of a number raises `TypeError`. A fractional
exponent raises `RangeError`. These checks apply equally in both files,
even if a type annotation promises an integer. The adapter calls no
JavaScript conversion hooks.

Use a local function to wrap a call. A raw binding cannot be saved as a
value, re-exported, called with spread or optional chaining, used as a
tag, or constructed. Neither `import type { scale }` nor
`import { type scale }` loads a registered binding. If the import also
names a value, the usual access checks apply. A dependency cannot import
the binding or reach it through a wrapper. The same restriction applies to
`import()`, even if the wrapper has already been imported statically.


Static archives
---------------

The [system inventory](../../packages/compiler/src/ffi-inventory.ts)
admits `memcmp()`, `ldexp()`, and `frexp()` with their reviewed
signatures. For a project archive, add an `sdk` object to *ffi.json*.
The following example shows the fields. Replace each placeholder with
the lowercase SHA-256 digest of that file's bytes.

~~~~ json
{
  "declarations": ["add.ffi.d.ts"],
  "importers": ["main.ts", "other.js"],
  "sdk": {
    "directory": "sdk",
    "id": "add-1",
    "target": "linux-x86_64-gnu",
    "headers": [{ "name": "add.h", "sha256": "<header digest>" }],
    "archives": [{ "name": "add.a", "sha256": "<archive digest>" }],
    "deploymentDependencies": []
  }
}
~~~~

The directory must contain exactly the listed headers and self-contained
archives. Choose an output path outside this directory. Each bound symbol
needs one strong, unversioned definition.
For example, *add.h* can declare `int add_one(int);` and *add.a* can
define it. In *add.ffi.d.ts* the function then looks like this.

~~~~ ts
// @oseo-ffi-version 2
// @oseo-ffi-include "add.h"
// @oseo-ffi add_one
// @oseo-ffi-abi (int) -> int
export function inc(n: number): number;
~~~~

The [declaration plan](../../PLAN-FFI.md#pilot-signature-notation) covers
version 1. Version 2 also admits checked integer carriers, bounded byte
ranges, scalar output slots and borrowed UTF-16. Never retain a borrowed
address or reenter Oseo from a provider. Handles, completion, leases,
C strings, formatting and private compiler operations stay internal.

The [combination matrix](../evidence/ffi-rollout/COMBINATIONS.md) lists
targets, build configurations, providers and deployment requirements.
Only `executed` rows have native execution evidence. A `link-only` row
can produce an image for inspection. A missing or `pending` row stops
the build before any C tool runs.

Both `build --emit-c` and `build --dump-mir` reject `--target`. The
experiment checks the registration against the execution host in those
modes. For example, a Linux x86-64 host cannot emit C for a manifest
that selects a `linux-aarch64-musl` SDK. Use native executable mode with
`build --target linux-aarch64-musl` to cross-link that project.

The compiler builds each adapter separately against the staged runtime
headers. It rebuilds these units even on a runtime archive cache hit.
For `build --emit-c`, standard output holds the program alone. The
compiler writes *user\_ffi\_0.c* beside *ffi.json* for the first
declaration, *user\_ffi\_1.c* for the second, and so on, skipping modules
with no value import. It refuses to overwrite a file. To link these
units separately, use the same runtime headers and archive, stage SDK
headers under *oseo-sdk/* and link the approved archives in order.


Approval file for package bindings
----------------------------------

No command reads this file yet. A binding declared by an installed
package still fails to resolve, with or without the experiment, and the
file changes nothing about that. This section fixes the format so that
the checks which will read it can be reviewed first. The
[approval record](../evidence/ffi-rollout/F7-02.md) lists what is decided
and what is still open, including the file's name and place. The proposal
is *oseo-ffi-approval.json* in the root project's directory.

The file belongs to the root project and is meant to be committed. It
holds no absolute path. A package is identified by its real path
relative to the project, a system library by its file name, and the
files of a package SDK by a directory relative to the package and their
file names.

~~~~ json
{
  "oseoFfiApproval": 1,
  "packages": [
    {
      "instancePath": "node_modules/counter",
      "name": "counter",
      "version": "1.0.0",
      "contentDigest": "oseo-package-tree-v1:CONTENT_DIGEST",
      "bindings": [
        {
          "declaration": "./native/counter.ffi.d.ts",
          "binding": "next",
          "target": "linux-x86_64-gnu",
          "provider": {
            "kind": "sdk",
            "archive": "counter.a",
            "member": "counter.o"
          },
          "linkKind": "static",
          "symbol": "counter_next",
          "symbolVersion": null,
          "nativeInputs": {
            "owner": "project",
            "sdk": "counter",
            "versions": {
              "atLeast": "1",
              "below": "2"
            },
            "deploymentDependencies": []
          },
          "wrappers": []
        }
      ]
    }
  ]
}
~~~~

`CONTENT_DIGEST` stands for 64 lowercase hexadecimal digits. The four
fields `instancePath`, `name`, `version` and `contentDigest` are the
package's [locked identity](../evidence/ffi-rollout/F7-01.md#locked-identity).
A record covers one installed instance. The same package at another path
is another instance and needs its own record.

Each entry of `bindings` approves one exported name of one declaration
for one target. `target` is `linux-x86_64-gnu`, `linux-aarch64-musl` or
`macos-aarch64`. No value stands for several targets, so a binding used
on two targets has two entries.

`provider` is either `{ "kind": "system", "library": "libm.so.6" }` or the
archive and archive member of an SDK that defines the symbol. `linkKind`
is `dynamic` or `static`. `symbolVersion` is the version that the
provider gives the symbol, or `null` when it has none.

`nativeInputs` is `null` for a system binding. For an SDK it takes one of
two forms. The form above is for an SDK that the project registers
outside the package. It names the SDK and a version range, and the
project's own registration pins the bytes. The other form is for an SDK
that the package ships:

~~~~ json
{
  "owner": "package",
  "directory": "./native/sdk",
  "headers": [
    {
      "name": "counter.h",
      "sha256": "HEADER_DIGEST"
    }
  ],
  "archives": [
    {
      "name": "counter.a",
      "sha256": "ARCHIVE_DIGEST"
    }
  ],
  "deploymentDependencies": []
}
~~~~

The directory is relative to the package and must hold exactly the listed
files. Archives are listed in link order.

`wrappers` lists the instance paths of other packages that may call the
binding through the owner. Each wrapper needs a record of its own, with
an empty `bindings` list if it owns no binding.

### SDK versions

A directory of headers and archives carries no version that a build can
read, so the version of a project SDK is the label at the end of its `id`.
An `id` of `counter-1.4` names the SDK `counter` at version `1.4`. The
version follows the last hyphen and has one to four decimal components,
each without a leading zero and of at most nine digits. The greatest
version that this allows, four components of `999999999`, is not accepted,
because no range could end above it. An SDK whose `id` has no such version
cannot be approved in this form.

The range holds every version from `atLeast` up to but not including
`below`. Components are compared as numbers, and a missing component
counts as zero, so `1.10` is above `1.9` and an SDK labeled `1.2.0` is
version `1.2`. In the file, a version has one spelling: one of more than
one component may not end in a zero component, so write `1` and not `1.0`.
The version `0` alone is valid. Both ends are required. To
approve exactly `1.4`, write `"atLeast": "1.4"` and `"below": "1.4.0.1"`.

An update inside the range keeps the approval only while the SDK name,
the symbol, its version, the archive, the archive member and the
deployment dependencies stay the same. A package SDK
has no range: any changed byte changes the package's content digest.

### One spelling

The file has exactly one valid spelling, and a reader refuses any other.
With one spelling, a diff shows the lines whose facts changed, and a
reviewer never has to ask whether two spellings mean the same thing.

 -  Two spaces of indentation, one field or value per line, and a line
    feed at the end of every line including the last.
 -  Printable ASCII only. Every other UTF-16 code unit is written as `\u`
    and four lowercase hexadecimal digits, so a character that could hide or
    reorder text shows as its number. A checkout that converts line
    endings to CRLF makes the file invalid. Set `eol=lf` for it in
    *.gitattributes*.
 -  Fields in the order shown. Package records are ordered by
    `instancePath`, bindings by `declaration`, `binding` and `target`, and
    headers, dependencies and wrappers by name, all by code point.
 -  No unknown field, no repeated key, at most one record for an instance
    and one entry for a binding and target, and no record that approves
    nothing.
 -  Two instance paths may not differ only in letter case or Unicode
    form.

A file of any other format version is refused whole. The version is
written `1`, and no other spelling of that number is version 1.

### What a mismatch reports

No command runs this check yet. It compares what a build observes with
the file, and it is made to stop the build before any C tool runs when
they differ. The refusal names each field that differs, such
as `contentDigest`, `provider.member`, `linkKind`, `symbolVersion` or
`nativeInputs.versions`. It quotes values in the file's own spelling and
never repeats an observed digest, so a message cannot be pasted into the
file in place of a review.

No command writes or changes the file. An entry whose package was
removed grants nothing, and the check can report it as unused.
