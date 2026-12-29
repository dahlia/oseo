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
