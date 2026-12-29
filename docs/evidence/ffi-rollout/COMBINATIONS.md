Native input combinations and deployment requirements
=====================================================

A build has native inputs when its runtime registers a generated FFI adapter
or a [provider SDK](./F6-01.md). Such a build needs a row in one of the two
tables below for each provider kind and library it needs. The CLI looks the
rows up before the toolchain plans a build or any tool starts, and it refuses a
build with a missing row. A build without native inputs needs no row.

The default runtime registers no native input. Only a trusted test
composition selects the digest bridge. The root-project preview applies
its own admission checks before consulting the matrix.


Matrix
------

Every row here links the records that built it. A row is supported only when
its status is `executed`. A `link-only` row admits a build and claims nothing
about running it.

| Target               | Toolchain | Provider kind | Link kind | Library     | Build configurations   | Status      | Deployment dependency added           | Evidence                                                                                                     |
| -------------------- | --------- | ------------- | --------- | ----------- | ---------------------- | ----------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `linux-x86_64-gnu`   | `zig`     | `system`      | `dynamic` | `default`   | `checked`, `optimized` | `executed`  | The bound symbol at its glibc version | [F4-02](./F4-02.md#provider-evidence), [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)   |
| `linux-x86_64-gnu`   | `zig`     | `bundled`     | `static`  | `default`   | `checked`, `optimized` | `executed`  | None                                  | [F4-02](./F4-02.md#provider-evidence), [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)   |
| `linux-x86_64-gnu`   | `zig`     | `sdk`         | `static`  | `default`   | `checked`, `optimized` | `executed`  | Only what the SDK registration lists  | [F6-01](./F6-01.md#evidence-and-replay), [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran) |
| `linux-x86_64-gnu`   | `host-cc` | `system`      | `dynamic` | `default`   | `checked`              | `executed`  | Not a deployment lane                 | [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)                                          |
| `linux-x86_64-gnu`   | `host-cc` | `bundled`     | `static`  | `default`   | `checked`              | `executed`  | Not a deployment lane                 | [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)                                          |
| `linux-x86_64-gnu`   | `host-cc` | `sdk`         | `static`  | `default`   | `checked`              | `executed`  | Not a deployment lane                 | [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)                                          |
| `linux-aarch64-musl` | `zig`     | `system`      | `static`  | `default`   | `checked`, `optimized` | `link-only` | None                                  | [F4-02](./F4-02.md#provider-evidence), [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)   |
| `linux-aarch64-musl` | `zig`     | `bundled`     | `static`  | `default`   | `checked`, `optimized` | `link-only` | None                                  | [F4-02](./F4-02.md#provider-evidence), [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)   |
| `linux-aarch64-musl` | `zig`     | `sdk`         | `static`  | `default`   | `checked`, `optimized` | `link-only` | Only what the SDK registration lists  | [F6-01](./F6-01.md#evidence-and-replay), [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran) |
| `macos-aarch64`      | `zig`     | `system`      | `dynamic` | `default`   | `checked`, `optimized` | `link-only` | None beyond *libSystem.B.dylib*       | [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)                                          |
| `macos-aarch64`      | `zig`     | `bundled`     | `static`  | `default`   | `checked`, `optimized` | `link-only` | None                                  | [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)                                          |
| `macos-aarch64`      | `zig`     | `sdk`         | `static`  | `default`   | `checked`, `optimized` | `link-only` | Only what the SDK registration lists  | [F6-02](./F6-02.md#provider-evidence), [F6-04](./F6-04.md#what-ran)                                          |
| `linux-x86_64-gnu`   | `zig`     | `system`      | `dynamic` | `libcrypto` | `checked`, `optimized` | `executed`  | OpenSSL 3 or 4 matching the headers   | [F4-10](./F4-10.md)                                                                                          |
| `linux-x86_64-gnu`   | `host-cc` | `system`      | `dynamic` | `libcrypto` | `checked`              | `executed`  | Not a deployment lane                 | [F4-10](./F4-10.md)                                                                                          |

No row claims a run on `macos-aarch64` or on an AArch64 Linux host. The
[runtime migration plan](../../../PLAN-RUNTIME-MIGRATION.md#status) records
macOS CI jobs that ran the pilot's private runtime and composed FFI fixtures.
Those jobs predate the target inventory, the input snapshot, and the symbol
checks that a row here includes, so they promote nothing.

### Statuses

 -  `executed`: a linked record built the row with the product's checks and
    ran the executable on the row's target.
 -  `link-only`: a linked record built the row on `linux-x86_64-gnu` and
    inspected the image. Nothing ran it. The macOS rows were cross-linked by
    Zig on Linux, not by Apple's linker.

### Columns

The toolchain column holds the adapter's ID, `NativeToolchain.adapter`.
`zig` is the Zig adapter that the CLI composes. Every Zig row was built with
Zig 0.17.1, the release that the repository pins. `host-cc` is the host C
compiler adapter of the sanitizer lane. It builds `checked` code for its own
host with AddressSanitizer and UndefinedBehaviorSanitizer, tests select it
through `OSEO_NATIVE_TOOLCHAIN`, and the CLI has no option for it.

The library column distinguishes the `default` inputs described below
from a private bridge's additional dependency. Only the
[digest probe](./F4-10.md) selects OpenSSL or CommonCrypto. Its Linux build
preprocesses the target's OpenSSL headers and loads the matching
*libcrypto.so.3* or *libcrypto.so.4* at execution. Its macOS build requires
the target SDK's CommonCrypto headers. Both macOS rows await execution.
These requirements apply only to that fixture.

A provider supplies a bound symbol or a service behind the bridge.

 -  `system`: a library of the target that the
    [inventory](../../../packages/compiler/src/ffi-inventory.ts) names for
    the header, or a bridge dependency named in the matrix. The default is
    libc, libm, or libSystem.
 -  `bundled`: a runtime source that the adapter's registration names. The
    build compiles it into the runtime archive.
 -  `sdk`: a static archive of the provider SDK, copied into the build and
    linked after the runtime archive.

The link kind follows from the target and the provider kind. Bundled sources
and SDK archives are always linked into the executable. The default system
libraries load at startup except on `linux-aarch64-musl`, whose static profile
links libc into the image. The Linux digest probe opens libcrypto on first use.

A build may also take `memcmp()` from Zig's compiler-rt, or an intercepted
call from a sanitizer runtime, where the registration names a system
library. [F6-02](./F6-02.md#provider-evidence) reports those as `toolchain`
providers. They belong to the `system` row and add no dependency of their
own under Zig, because compiler-rt is linked into the executable.


Combinations awaiting evidence
------------------------------

Nothing has run the rows below, on any host, and no record has built
them. They are not part of the matrix and support nothing. Their status is
`pending`.

| Target          | Toolchain | Provider kind | Link kind | Library        | Build configurations   | Status    | Deployment dependency added | Open in                                            |
| --------------- | --------- | ------------- | --------- | -------------- | ---------------------- | --------- | --------------------------- | -------------------------------------------------- |
| `macos-aarch64` | `host-cc` | `system`      | `dynamic` | `default`      | `checked`              | `pending` | Not a deployment lane       | [F6-02](./F6-02.md#open), [F6-04](./F6-04.md#open) |
| `macos-aarch64` | `host-cc` | `bundled`     | `static`  | `default`      | `checked`              | `pending` | Not a deployment lane       | [F6-02](./F6-02.md#open), [F6-04](./F6-04.md#open) |
| `macos-aarch64` | `zig`     | `system`      | `dynamic` | `CommonCrypto` | `checked`, `optimized` | `pending` | CommonCrypto in libSystem   | [F4-10](./F4-10.md)                                |
| `macos-aarch64` | `host-cc` | `system`      | `dynamic` | `CommonCrypto` | `checked`              | `pending` | Not a deployment lane       | [F4-10](./F4-10.md)                                |

The lookup admits them so the required CI jobs can build them. The macOS
sanitizer job runs every _tests/runtime-\*.test.ts_ file with the host C
compiler, and those files register system and bundled providers. Refusing the
rows would fail that job before it could produce the missing evidence.
[F6-04](./F6-04.md#decisions) records who approved this departure from the
rule that an admitted row links the record that passed it.

Only a test composition can select the host C adapter or the digest bridge. The
root-project preview of F6-03 and F6-05 must refuse a `pending` row all the
same. `requireNativeCombinations()` returns each row it matched with its
status, and the preview can refuse on that.

A row moves from this table to the matrix in the change that adds the record
of a macOS lane building and running it.


Build inputs and deployment requirements
----------------------------------------

A binding adds no compiler or linker flag on a default row. A provider SDK adds
`-iquote oseo-sdk` for its headers and puts its archives after the runtime
archive on the link command, in registered order.

### Zig rows

Zig carries the C library definitions for all three targets, so no default row
uses a system include directory, a sysroot option, or an Apple SDK on Linux.
The adapter passes `-target` and no library flag. A build with a provider SDK
is refused when the environment sets `SDKROOT`, `CPATH`, `C_INCLUDE_PATH`,
`LIBRARY_PATH`, or one of the loader variables that [F6-01](./F6-01.md) lists.
Whether Zig consults an installed SDK on a macOS host was not observed.

| Target               | C library definitions in Zig 0.17.1               | Shared libraries the executable names                               |
| -------------------- | ------------------------------------------------- | ------------------------------------------------------------------- |
| `linux-x86_64-gnu`   | glibc 2.31 headers and symbol lists               | *libm.so.6*, *libc.so.6*, *ld-linux-x86-64.so.2*, *libpthread.so.0* |
| `linux-aarch64-musl` | musl, built from source and linked into the image | None; the image has no interpreter and no dynamic segment           |
| `macos-aarch64`      | Darwin headers and the *libSystem* export list    | */usr/lib/libSystem.B.dylib*                                        |

The third column is the same for a program without native inputs and for one
that links a system, a bundled, and an SDK provider. The
[F6-04 test](../../../tests/ffi-combinations.test.ts) compares the two on
every default Zig row, in both build configurations. That is the sense in which
a row adds no library.

On `linux-x86_64-gnu` the executable asks for
*/lib64/ld-linux-x86-64.so.2* as its interpreter. A `console.log()` program
without native inputs already refers to glibc symbols up to version
`GLIBC_2.29`, so the deployment host needs glibc 2.29 or later before any
binding is counted. A `system` binding adds one reference, to the bound
symbol at the version glibc assigns it. `ldexp()` is `ldexp@GLIBC_2.2.5`
([F4-02](./F4-02.md#provider-evidence)). Zig compiles against glibc 2.31, so
I expect a symbol that is newer than 2.31 to fail at link time. No test binds
one.

An SDK registration lists its own deployment dependencies. The build records
that list in the archive key and in the prepared runtime, and it checks
nothing else about it. Only an empty list has evidence. An SDK archive cannot
bring in a shared library on its own: the
[symbol checks](./F6-02.md#what-is-refused) refuse an object that asks the
linker to load one.

### Host C rows

The host C adapter uses the compiler's own headers and libraries, links
`-lm` and `-lpthread`, and adds the sanitizer runtimes. GCC loads
*libasan.so* and Clang on Linux links its runtime into the executable, so the
library list depends on the compiler. The test compares that list only with
the same lane's program without native inputs. These rows exist so the
sanitizer lane can build FFI fixtures. They describe no deployment.


Refusal
-------

The refusal names each missing row by its columns:

~~~~ text
The supported native input combinations have no row for target
'linux-aarch64-musl', toolchain 'host-cc', provider kind 'sdk', link kind
'static', build configuration 'checked'.
~~~~

The message is one line; it is wrapped here. `prepareNativeRuntime()` throws
it as a `NativeCombinationError`, and a build reports it as an `OSEO3001`
diagnostic. A toolchain adapter without an ID is reported as `(unnamed)` and
matches no row.

The lookup uses the adapter ID, not the compiler release. `--zig` can select
another Zig, and the rows would still admit the build. The archive key and
the prepared runtime record the release's identity.


Changing the matrix
-------------------

The rows live in
[*native-combinations.ts*](../../../packages/cli/src/native-combinations.ts),
and this document publishes them. `mise run check:native-combinations`, part
of `mise run check`, fails when

 -  the matrix differs from the rows in code whose status is not `pending`,
    in rows, order, status, or build configurations;
 -  the [awaiting table](#combinations-awaiting-evidence) differs from the
    `pending` rows in code in the same ways, so a `pending` row cannot be
    published in the matrix;
 -  either table lacks its nine column headings in order, or its section
    holds a second table, a row that does not start with `|`, or a comment;
 -  any other line of this document holds a `|` and a status in a code span,
    which is the form of a row;
 -  a row links no file;
 -  a linked file is missing, lies outside *docs/evidence/*, is this
    document, or never names the row's target.

Add a row, or promote one, in the change that adds the record it links. A
`link-only` row becomes `executed` when a record shows the
[F6-04 test](../../../tests/ffi-combinations.test.ts) passing on that row's
host.

A bridge that needs another system library adds its own row for each
toolchain and target. The lookup checks that row as well as the row for
the bundled bridge.
