Experimental C functions
========================

**This feature is experimental.** The declaration syntax, the registration
file, the approval file, and the options can change in any release. A project
or package that uses them may need edits when it updates Oseo.

With `--ffi FILE`, `oseo run` and `oseo build` let a root project call
synchronous C functions from JavaScript and TypeScript. A declaration
describes the ABI. The registration file selects the declaration files, the
modules allowed to call them, and any native code to link. Without the option,
Oseo reads no registration file and the output of a build is unchanged.

Review the code and headers before you register them. A native library runs
with the program's privileges. The compiler can check a prototype but cannot
prove that C respects a buffer's bounds or releases a borrowed address before
returning.

An installed package can also declare such functions. The root project must
[approve each one](#use-a-binding-from-a-package) before a build accepts it.


A system function
-----------------

This project calls the C function `ldexp()` from the system's math library. Its
registration file, *ffi.json*, needs two lists.

~~~~ json
{
  "declarations": ["math.ffi.d.ts"],
  "importers": ["main.ts", "other.js"]
}
~~~~

In *math.ffi.d.ts*, declare `ldexp()` under the name `scale()`.

~~~~ ts
// @oseo-ffi-version 1
// @oseo-ffi-include "math.h"
// @oseo-ffi ldexp
// @oseo-ffi-abi (double, int) -> double
export function scale(value: number, exponent: number): number;
~~~~

The declaration supplies a virtual module at *math.ffi.js*. A real file there
is an error. Both registered modules can use a named import and call it
directly. This is *main.ts*:

~~~~ ts
import { scale as multiply } from "./math.ffi.js";
import { double } from "./other.js";

console.log(multiply(2, 3), double(21)); // 16 42
~~~~

And this is *other.js*:

~~~~ js
import { scale } from "./math.ffi.js";

export function double(value) {
  return scale(value, 1);
}
~~~~

Pass the registration file to either command:

~~~~ sh
oseo run --ffi ffi.json main.ts
oseo build --ffi ffi.json -o program main.ts
~~~~

Passing a string instead of a number raises `TypeError`. A fractional exponent
raises `RangeError`. These checks apply equally in both files, even if a type
annotation promises an integer. The adapter calls no JavaScript conversion
hooks.

The [system inventory](../../packages/compiler/src/ffi-inventory.ts) lists the
system functions that Oseo accepts. A root project can bind `memcmp()`,
`ldexp()`, and `frexp()` with their reviewed signatures. Any other function
needs a static archive.


Static archives
---------------

To call your own C code, compile it into a static archive and add an `sdk`
object to the registration file. In this example, *sdk/add.h* holds the
declaration `int add_one(int);` and *add.c* defines the function:

~~~~ c
#include <limits.h>
#include "sdk/add.h"

int add_one(int n) {
  return n < INT_MAX ? n + 1 : n;
}
~~~~

Build the archive and print the digests that the registration needs:

~~~~ sh
cc -O2 -c add.c -o add.o
ar rcs sdk/add.a add.o
sha256sum sdk/add.h sdk/add.a
~~~~

On macOS, use `shasum -a 256` in place of `sha256sum`. Put the two digests in
*ffi.json*:

~~~~ json
{
  "declarations": ["add.ffi.d.ts"],
  "importers": ["main.ts"],
  "sdk": {
    "directory": "sdk",
    "id": "add-1",
    "target": "linux-x86_64-gnu",
    "headers": [{ "name": "add.h", "sha256": "HEADER_DIGEST" }],
    "archives": [{ "name": "add.a", "sha256": "ARCHIVE_DIGEST" }],
    "deploymentDependencies": []
  }
}
~~~~

The declaration in *add.ffi.d.ts* names the header in the SDK:

~~~~ ts
// @oseo-ffi-version 2
// @oseo-ffi-include "add.h"
// @oseo-ffi add_one
// @oseo-ffi-abi (int) -> int
export function inc(n: number): number;
~~~~

The SDK directory must contain exactly the listed headers and archives, and the
archives must be self-contained. Write the output outside this directory. Each
bound symbol needs one strong, unversioned definition. If a listed file's
bytes change, the build fails until you update its digest.


Registration file
-----------------

The file is one JSON object without comments. Its directory is the root of the
project, and every path in it is relative to that directory.

| Field          | Required | Value                                     |
| -------------- | -------- | ----------------------------------------- |
| `declarations` | Yes      | List of _\*.ffi.d.ts_ paths               |
| `importers`    | Yes      | List of modules that may import a binding |
| `sdk`          | No       | The headers and static archives to link   |

Both lists need an entry, unless both are empty. That registers nothing of the
project's own, for a project that only
[uses bindings from packages](#use-a-binding-from-a-package).

An `sdk` object needs all six of its fields:

| Field                    | Value                                               |
| ------------------------ | --------------------------------------------------- |
| `directory`              | Path of the directory with the headers and archives |
| `id`                     | A name for this SDK, such as `add-1`                |
| `target`                 | The one native target that the archives are for     |
| `headers`                | List of objects with `name` and `sha256`            |
| `archives`               | The same kind of list, in link order                |
| `deploymentDependencies` | List of what the program needs on its host, or `[]` |

`sha256` is the lowercase hexadecimal SHA-256 digest of the file's bytes.

An unknown field at any level fails the build with `OSEO3002`, so a misspelled
or newer field is never ignored. The format has no version field while it is
experimental.

Each declaration and importer must be a regular file with a single hard link,
registered by its real path. Paths through *node\_modules/*, nested packages,
symbolic links, and parent directories are refused.


Declarations
------------

The comments above each function give the C header, the symbol, and the ABI.
Version 1 accepts `int`, `double`, and `size_t` parameters, read-only
`bytes[name]` buffers, and `int`, `double`, or `void` results. The
[pilot notation](../../PLAN-FFI.md#pilot-signature-notation) describes it in
full.

Version 2 also accepts these descriptors:

 -  [Integers](../evidence/ffi-rollout/F4-03.md): the fixed-width C types,
    `unsigned int`, `size_t`, `ssize_t`, and `off_t`. `int64_t` and `uint64_t`
    use `bigint` unless the descriptor adds `as safe`. `size_t`, `ssize_t`, and
    `off_t` use `number` unless it adds `as bigint`. The others always use
    `number`.
 -  [Byte ranges](../evidence/ffi-rollout/F4-04.md): `in`, `out`, or `inout`
    before `bytes[name]` or `ubytes[name]`, for an `ArrayBuffer` or a
    `Uint8Array`.
 -  [Output slots](../evidence/ffi-rollout/F4-05.md): `out int` and other
    scalars. The call returns an array with the C result first, or with the
    slots alone when C returns `void`. A `status` result returns the slots only
    when C returns zero.
 -  [UTF-16 text](../evidence/ffi-rollout/F4-06.md): `utf16[name]` lends the
    string's code units to C.

The name in brackets is the `size_t` parameter that bounds the range. For
example, `(in ubytes[size], size_t) -> int` describes a C function that takes
a `const unsigned char *` and a `size_t`.

A provider must not retain a borrowed address or call back into Oseo. The
compiler refuses descriptors for handles, completion, leases, C strings, and
formatting, which only the runtime can use.


Calls and imports
-----------------

Use a local function to wrap a call. A raw binding cannot be saved as a value,
re-exported, called with spread or optional chaining, used as a tag, or
constructed. Neither `import type { scale }` nor `import { type scale }` loads
a registered binding. If the import also names a value, the usual access checks
apply.

Only the listed importers can import a binding of the root project. A
dependency cannot import it or reach it through a wrapper. No module, listed or
not, can use `import()` to load a binding or a module that leads to one, even
if that module has already been imported statically.


Targets and output
------------------

The [combination matrix](../evidence/ffi-rollout/COMBINATIONS.md) lists the
targets, build configurations, and providers that Oseo accepts, with what each
one adds to the program's deployment requirements. Programs for
`linux-x86_64-gnu` and `macos-aarch64` have native execution evidence. Those
for `linux-aarch64-musl` were only linked and inspected. A combination that is
missing from the matrix, or still awaits evidence, stops the build before any C
tool runs.

An SDK belongs to one target, so a build for another target refuses it. Use a
separate registration file for each target. A build with an SDK also refuses to
start while variables such as `SDKROOT`, `CPATH`, or `LIBRARY_PATH` are set,
because they could change what the C tools read.

Both `build --emit-c` and `build --dump-mir` reject `--target` and check the
registration against the execution host. For example, on a Linux x86-64 host,
`build --emit-c` refuses a registration that selects a `linux-aarch64-musl` SDK.
Use `build --target linux-aarch64-musl` to cross-link that project.

The compiler builds each adapter separately against the staged runtime headers.
It rebuilds these units even on a runtime archive cache hit. For
`build --emit-c`, standard output holds the program alone. The compiler writes
*user\_ffi\_0.c* beside the registration file for the first declaration,
*user\_ffi\_1.c* for the second, and so on, skipping modules with no value
import. It refuses to overwrite a file. To link these units separately, use the
same runtime headers and archive, stage SDK headers under *oseo-sdk/*, and link
the approved archives in order.


Publish a package with a binding
--------------------------------

A package names its declaration files in the `oseo.ffi` list of its
*package.json*. This one, `counter`, ships one declaration and its native code
under *native/sdk/*:

~~~~ json
{
  "name": "counter",
  "version": "1.0.0",
  "type": "module",
  "exports": "./index.js",
  "files": ["index.js", "native"],
  "oseo": { "ffi": ["./native/counter.ffi.d.ts"] }
}
~~~~

Each entry starts with `./` and is the path of a regular file in the package.
The declaration has the same syntax as one in a root project. This is
*native/counter.ffi.d.ts*:

~~~~ ts
// @oseo-ffi-version 2
// @oseo-ffi-include "counter.h"
// @oseo-ffi counter_next
// @oseo-ffi-abi (int) -> int
export function next(n: number): number;
~~~~

Only the package's own modules can import the binding. Give other packages an
ordinary function that calls it, as *index.js* does:

~~~~ js
import { next } from "./native/counter.ffi.js";

export function count(n) {
  return next(n);
}
~~~~

Ship the header and the static archive for every target that you support, in
one directory per target if there are several. Oseo neither builds a package
nor links an archive out of it. Document the directory, so that a user can copy
it and register the copy. An archive must meet the
[rules for static archives](#static-archives).

These limits apply to a package:

 -  A binding needs a static archive. A package cannot bind a system function
    such as `ldexp()`.
 -  A project can use the bindings of several packages only if one SDK holds
    all of their headers and archives, because a build has one SDK.
 -  A package that merely uses `counter` needs no `oseo` field, but the root
    project has to approve that package as well.
 -  A package's files, excluding its *node\_modules/*, may total at most 1 GiB
    and may not include symbolic links.
 -  A module that reaches the binding cannot be loaded with `import()`.


Use a binding from a package
----------------------------

Installing a package approves nothing. A project that wants to call
`counter`, as in this *main.js*, needs a registration file and an approval
file:

~~~~ js
import { count } from "counter";

console.log(count(41)); // 42
~~~~

Review the package first, including its native code. Oseo runs no part of it
during a build, but the finished program does, with your privileges.

Copy the headers and archives that the package ships into your project, and
register the copy as in [Static archives](#static-archives). End the `id` with
a hyphen and a version, as an approval covers a range of versions. Leave both
lists empty if the project has no bindings of its own:

~~~~ json
{
  "declarations": [],
  "importers": [],
  "sdk": {
    "directory": "sdk",
    "id": "counter-1.0",
    "target": "linux-x86_64-gnu",
    "headers": [{ "name": "counter.h", "sha256": "HEADER_DIGEST" }],
    "archives": [{ "name": "counter.a", "sha256": "ARCHIVE_DIGEST" }],
    "deploymentDependencies": []
  }
}
~~~~

Now list what the build would use:

~~~~ sh
oseo build --dump-ffi --ffi ffi.json main.js
~~~~

The output has a record for each package that reaches a binding, in the format
of the approval file:

~~~~ json
{
  "observed": [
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
            "version": "1.0",
            "deploymentDependencies": []
          },
          "wrappers": []
        }
      ]
    }
  ]
}
~~~~

The list is not an approval, and no command turns it into one. Create
*oseo-ffi-approval.json* beside the registration file with the records that you
accept, and make two changes:

 -  Replace the line `"observed": [` with these two:

    ~~~~ json
      "oseoFfiApproval": 1,
      "packages": [
    ~~~~

 -  Replace the line `"version": "1.0",` in `nativeInputs` with the range of
    SDK versions that you accept:

    ~~~~ json
                "versions": {
                  "atLeast": "1",
                  "below": "2"
                },
    ~~~~

The [approval file](#approval-file) has one valid spelling, so keep the
indentation of the listing. Commit the file, then build or run the project:

~~~~ sh
oseo run --ffi ffi.json main.js
~~~~

A package that calls `counter` on the way from your project to the binding is a
*wrapper*. The listing has a record for each wrapper and names it in the
`wrappers` of the binding. Both places are needed. A package that reaches the
binding without them is refused, even if it imports an approved wrapper.

### After an update

A build stops with `OSEO3003` when the project has no approval or when
something differs from it. The message names what differs. List the packages
again, review the change, and edit the file.

Any change to a package's files changes its `contentDigest`, and so needs
renewed approval. So does a move to another path. With npm the path usually
stays the same between versions. With pnpm it contains the version, as in
*node\_modules/.pnpm/counter@1.0.0/node\_modules/counter*. A changed SDK with
a version inside the approved range needs only new digests in the registration
file.

An approval that a build for its target did not use is named on standard error.
The build still succeeds. A build that reaches no package binding does not read
the file and reports nothing. Remove it once none of your project's entry
points needs it.

### What `--dump-ffi` does

`oseo build --dump-ffi` lists the package bindings that the module graph
reaches, and nothing else. It requires `--ffi`, and accepts `--target` because
an approval covers one target. It runs no package code and no C compiler, and
writes only to standard output. It does not read the approval file, so the list
is the same before and after an approval. A graph that no approval could admit,
such as one with an `import()` of a wrapper, is refused as in a build. Without
a package binding the list is empty.


Embedders
---------

A program that calls `runNativeCli()` or `executeCliInvocation()` refuses
`--ffi` with `OSEO3002` until its composition passes
`experimentalUserFfi: true`. Bindings of packages also need
`experimentalPackageFfi: true`. Its help lists the options either way. The
embedder must trust the project that supplies the registration and approval
files. To receive the notes about unused approvals, it passes a `reportNote()`
function.


Approval file
-------------

The approvals of package bindings are in *oseo-ffi-approval.json* in the
directory of the registration file. It must be a regular file with a single
hard link. A build reads it only when the program reaches a package binding.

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
project's own registration pins the bytes. The published command uses only
this form. The format has another one for an SDK that is linked from the
package itself, which no build does yet:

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
version `1.2`. In the file, a version has one spelling: a version with more
than one component may not end in a zero component, so write `1` and not `1.0`.
The version `0` alone is valid. Both ends are required. To approve exactly
`1.4`, write `"atLeast": "1.4"` and `"below": "1.4.0.1"`.

An update inside the range keeps the approval only while the SDK name, the
symbol, the symbol's version, the archive, the archive member and the
deployment dependencies stay the same. A package SDK has no range: any changed
byte changes the package's content digest.

### One spelling

The file has exactly one valid spelling, and a reader refuses any other.
With one spelling, a diff shows the lines whose facts changed, and a
reviewer never has to ask whether two spellings mean the same thing.

 -  Two spaces of indentation, one field or value per line, and a line
    feed at the end of every line including the last.
 -  Printable ASCII only. Every other UTF-16 code unit is written as `\u`
    and four lowercase hexadecimal digits, so a character that could hide or
    reorder text shows as its number. A checkout that converts line
    endings to CRLF makes the file invalid. Set `eol=lf` for the approval file
    in *.gitattributes*.
 -  Fields in the order shown. Package records are ordered by
    `instancePath`, bindings by `declaration`, `binding` and `target`, headers
    and dependencies by name, and wrappers by instance path, all by code point.
 -  No unknown field, no repeated key, at most one record for an instance
    and one entry for a binding and target, and no record with an empty
    `bindings` list unless a binding names it in `wrappers`.
 -  Two instance paths may not differ only in letter case or Unicode
    form.

A file of any other format version is refused whole. The version is
written `1`, and no other spelling of that number is version 1.

### What a mismatch reports

A build compares what it observes with the file, and stops before any C tool
runs when they differ. The refusal names each field that differs, such
as `contentDigest`, `provider.member`, `linkKind`, `symbolVersion` or
`nativeInputs.versions`. It quotes values in the file's own spelling and
never repeats an observed digest, so a message cannot be pasted into the
file in place of a review.

No command writes or changes the file. The digests of the current package are
in the output of `--dump-ffi`.
