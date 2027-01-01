C foreign function interface plan
=================================

Status
------

The internal FFI pilot reads registered declarations and generates C adapters.
Its archive fixture exercises the target header, the selected provider, and
calls from a trusted module. A composing runtime can register a private
consumer and its declaration files before CLI archive preparation. The
private compiler resolves each named import to its registered binding.
It emits a direct call for an ordinary identifier callee and rejects other
uses of the binding. The [private runtime archive](./PLAN-RUNTIME-MIGRATION.md)
holds both the entry module and its adapters.

With Zig 0.17.1 targeting `macos-aarch64`, the adapter's archive member
references `_memcmp` in both Oseo build configurations. In a `checked`
executable, `_memcmp` resolves to Zig's compiler-rt implementation and
shares its address in `__TEXT,__text` with `_compiler_rt.memcmp`. An
`optimized` executable imports `_memcmp` from libSystem. The standalone
fixture checks the optimized build. The composed fixture verifies which
library supplies `_memcmp` in the selected configuration.

The goal is to move as much runtime behavior as
practical into Oseo's compiled TypeScript subset. Generated adapters let
built-ins use native libraries while keeping JavaScript-facing behavior such
as argument handling, state transitions, and error mapping in TypeScript.
The internal pilot starts with a small call contract. Use cryptography and
I/O probes to find which extensions reduce handwritten C in the runtime.
The same declarations and call semantics are intended for user-authored
bindings.

The pilot follows the runtime boundaries in [*DESIGN.md*](./DESIGN.md) and
runs independently of M6. Its first consumer must fit the initial calling
contract. [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md) and
[*PLAN-NIO.md*](./PLAN-NIO.md) govern provider selection, scheduling, and
resource lifetimes for TLS and native I/O. Package bindings depend on the
installed package track in [*PLAN-PKG.md*](./PLAN-PKG.md) and on approval tied
to resolved package instances.

The [runtime migration work plan](./PLAN-RUNTIME-MIGRATION.md#work-plan)
places the remaining FFI work after the migrations that use today's
interfaces. All completion criteria in [Pilot and rollout](#pilot-and-rollout)
apply before the runtime moves on to candidates that need new capabilities.
The
[runtime inventory](./docs/evidence/runtime-migration-inventory/inventory.json)
and
[native boundary reassessment](./docs/evidence/runtime-migration-inventory/TYPE4-REVIEW.md)
identify the consumers for the extensions below.


Declarations and closed builds
------------------------------

A registered *.ffi.d.ts* file describes a virtual module. TypeScript reads
the declarations for type checking and editor support. A separate frontend
entry point reads the FFI directives before TypeScript syntax is erased
and passes source-located binding records to the compiler. The module
graph resolves each binding to a canonical identity. The C backend emits
its adapter, and the selected toolchain compiles and links it ahead of time.
The executable includes the Oseo runtime and adapters.

The private parser accepts the following version 1 syntax:

~~~~ ts
// @oseo-ffi-version 1
// @oseo-ffi-include "string.h"

// @oseo-ffi memcmp
// @oseo-ffi-abi (bytes[size], bytes[size], size_t) -> int
export function memcmp(
  lhs: ArrayBuffer,
  rhs: ArrayBuffer,
  size: number,
): number;
~~~~

An authorized module imports this binding through `./bytes.ffi.js` if
the declaration is in *bytes.ffi.d.ts*. TypeScript finds the declaration
through [file extension substitution][typescript-extensions]. Oseo resolves
the same specifier to the registered virtual module. A real module at that
identity is a build error.

The `@oseo-ffi-include` directive names a logical header that the build
resolves for the selected target. The `@oseo-ffi` directive names the C
function. The next directive,
`@oseo-ffi-abi`, describes its signature and the conversions at the call
boundary. Both directives apply to the `export function` declaration
that follows. The exported TypeScript name may differ from the C name. Treat
directive names, header keys, and C identifiers as structured input. A
directive cannot supply raw C or compiler flags.

As in [Cython's approach to C headers][cython], the author writes the
binding declaration separately and the compiler includes the header in
generated C. Oseo's first version uses ordinary prototyped external C
functions. The generated translation unit includes the selected header.
A C11 `_Generic` selection on the function address has one association,
for the expected function pointer type, and no default. An incompatible
address type is a constraint violation. The selected expression is the
function address itself. The adapter calls through it without a cast or a
second declaration. The toolchain must also reject declarations without a
prototype. Link provenance and execution tests check the selected provider
separately.

The compiler supplies an internal registry for the pilot. Every import
edge to a raw internal binding requires a trusted importer, including
edges that use an alias or reach a module already in the graph. Ordinary
programs can continue to call public built-ins backed by these bindings.
A filename or a directive comment alone grants no access.

[typescript-extensions]: https://www.typescriptlang.org/docs/handbook/modules/reference.html#file-extension-substitution
[cython]: https://cython.readthedocs.io/en/latest/src/userguide/external_C_code.html#referencing-c-header-files


Pilot signature notation
------------------------

The proposed version 1 syntax places the parameter descriptors in
parentheses and the result descriptor after `->`. Each parameter descriptor
corresponds to one TypeScript parameter in declaration order and to one C
parameter in the same position. Use `()` for a function with no parameters.
The generated C function type uses `(void)` for that empty parameter list.

~~~~ text
signature = "(" [ parameter { "," parameter } ] ")" "->" result
parameter = "int" | "double" | "size_t" | "bytes" "[" name "]"
result    = "int" | "double" | "void"
name      = identifier
~~~~

| Descriptor    | Position            | C type         | TypeScript type |
| ------------- | ------------------- | -------------- | --------------- |
| `int`         | Parameter or result | `int`          | `number`        |
| `double`      | Parameter or result | `double`       | `number`        |
| `size_t`      | Parameter           | `size_t`       | `number`        |
| `bytes[name]` | Parameter           | `const void *` | `ArrayBuffer`   |
| `void`        | Result              | `void`         | `void`          |

In `bytes[name]`, `name` is the identifier of another parameter in the same
TypeScript declaration. That parameter can appear before or after the
buffer and must have a `size_t` descriptor. The adapter borrows a read-only
prefix of that length from a fixed-length `ArrayBuffer` for the duration
of the call. It passes the pointer and the length in their respective
parameter positions. In the example, both buffers use `size`, and the
adapter checks that length against each buffer separately. The corresponding
C prototype is shown below. The adapter takes the declaration from the header.

~~~~ c
int memcmp(const void *lhs, const void *rhs, size_t size);
~~~~

The frontend checks parameter count, types, and length references against
the TypeScript declaration. A binding must have exactly one signature and
use named, required parameters. The frontend rejects overloads, optional
parameters, rest parameters, and destructured parameters. It also rejects
a `bytes[...]` reference to a missing parameter or one with an `int`
descriptor, a `bytes[size]` descriptor on a parameter declared as `string`,
and `size_t` in the result position. The compiler reports these errors at
the binding declaration before compiling the adapter. Runtime checks come
from the ABI directive and apply to typed and untyped callers alike.


Pilot call contract
-------------------

Calls are synchronous. The adapter accepts primitive numbers for scalar
arguments. An `int` argument must be an integer in the target's
`INT_MIN`–`INT_MAX` range. The target's entire `int` range must fit within
JavaScript's safe integer range. A `size_t` argument must be a nonnegative
safe integer no greater than the target's `SIZE_MAX`. The adapter accepts
NaN as a `double` argument and preserves binary64 signed zero and
infinities. It passes floating-point results through the runtime's Number
conversion to canonicalize NaNs. A `void` result produces `undefined`.

The adapter roots its inputs, checks each argument in declaration order,
then checks each byte range. An invalid type or a shared, detached, or
resizable buffer raises `TypeError`. An out-of-range scalar or a length
greater than the buffer's byte length raises `RangeError`. The adapter
calls no user conversion hooks. It takes the
backing-store address after checks and any work that can allocate or collect,
and keeps it valid for the call. For an empty buffer it passes a valid
temporary address and a length of zero.

An admitted function may read only the declared span and must return
normally. It may neither retain the address nor reenter Oseo. The lifetime
depends on exclusive buffer ownership and stable storage for the call.
A C header can establish a pointer type, while the library contract must
establish how the function uses it. For `memcmp()`, callers can rely on
zero and the sign of the result.

Internal adapters belong in the runtime archive. Include the generated
sources and effective toolchain inputs in the archive reuse key. Version
internal adapter entry points with the runtime ABI and test incompatible
archive pairs. Before replacing any existing built-in, verify that
`--emit-c` still produces one translation unit that links with the prepared
runtime, and that optimized and sanitizer builds preserve their settings.


Types for the runtime probes
----------------------------

Extend the binding contract after the scalar pilot. The digest and
positioned-read probes use the following type and storage rules. The
table lists C types and parameter shapes. The directive syntax for these
extensions remains open.

| C types or parameter shapes                                                                     | TypeScript representation at the binding boundary                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fixed-width signed and unsigned integers from 8 through 32 bits                                 | A `number` checked against the declared width and signedness. This also covers an `unsigned int` or platform typedef when its verified range fits.                                                                    |
| `int64_t` and `uint64_t`                                                                        | A range-checked `bigint` for the full integer range. Use a checked `number` only when the binding explicitly limits arguments and results to safe integers.                                                           |
| Target-dependent counts and offsets such as `size_t`, `ssize_t`, and `off_t`                    | A checked `number` for a binding that requires a safe-integer range. Use `bigint` when the API needs values outside that range. Check the native type's range for arguments and results, and preserve signed results. |
| `const void *`, `void *`, `const unsigned char *`, and `unsigned char *` used with a byte bound | A checked byte range from an `ArrayBuffer` or `Uint8Array`. Record the C pointer type, access mode, and byte bound.                                                                                                   |
| A pointer or typedef denoting a native resource                                                 | A typed opaque handle with a verified provider and release rule.                                                                                                                                                      |
| A scalar or handle output slot                                                                  | Private native storage. On success, convert the slot's value into the result of the call.                                                                                                                             |

Keep ABI types distinct from the TypeScript types that carry their values.
Resolve aliases and scalar widths from the target headers. A C `unsigned int`
and `uint32_t` can share a `number` conversion without the generator
substituting one C spelling for the other. The Windows
[SDK type definitions][windows-data-types] give `ULONG` a fixed width
and `ULONG_PTR` a pointer-dependent width. Keep the completion key from
[`GetQueuedCompletionStatus()`][windows-iocp] inside the bridge. The
positioned-read sketch uses safe-integer offsets and checks that the
entire requested range fits the backend's offset type.

For a view, validate the bound against the view's byte length before
computing the pointer from its byte offset. Borrow a stable range only for
the call. The declared access mode determines whether the callee can read
or write the range. A writable range needs a known capacity before the
call. If the API takes no capacity argument, establish the required space
from its documented contract. Check the reported output length before
exposing the bytes. Work that can outlive the call uses a copy or other
native-owned storage, as in the asynchronous sketch below.

In the [OpenSSL EVP digest interface][openssl-evp],
`EVP_DigestFinal_ex()` pairs a writable `unsigned char *` with an
`unsigned int *` length output. Allocate sufficient output storage before
calling it. Treat the length as a result and check it against the allocation.
In [GnuTLS session initialization][gnutls-session], `gnutls_init()` takes
`unsigned int` flags and writes a `gnutls_session_t` through an output
slot. A successful call yields an owned handle released with
`gnutls_deinit()`. Failed calls follow the provider's cleanup rules.
Keep each output slot's address inside the generated adapter.

Consider `_Bool` and `float` when a probe needs them. They would map to
`boolean` and `number`, respectively, with target-specific ABI checks
and rounding for `float`. The
[trusted runtime extensions](#trusted-runtime-extensions) define the bounded C
strings, typed native storage, and reverse adapters required by the surveyed
runtime. Keep platform-specific layouts and foreign callback types in native
bridges. Define and test layout and calling convention before admitting
compound types by value.

The shipped URI Encode scan reads UTF-16 through a dedicated compiler
intrinsic. Provide a reusable read-only UTF-16 descriptor or intrinsic for
the extended probes. Keep code-unit access independent of replaceable
properties, as required by the
[URI baseline](./docs/evidence/uri-encode-c-baseline/README.md#code-unit-reads).
Specify its validity at safepoints before exposing it to consumers.

[windows-data-types]: https://learn.microsoft.com/en-us/windows/win32/winprog/windows-data-types
[windows-iocp]: https://learn.microsoft.com/en-us/windows/win32/api/ioapiset/nf-ioapiset-getqueuedcompletionstatus
[openssl-evp]: https://docs.openssl.org/3.5/man3/EVP_DigestInit/#synopsis
[gnutls-session]: https://www.gnutls.org/manual/html_node/Session-initialization.html


Opaque handles
--------------

Introduce owned opaque handles as a later extension. The generated adapter
uses the header's pointer type, such as `EVP_MD_CTX *`. The runtime stores
the address in a handle with a binding type, provider identity, and open or
closed state. Calls check those fields before handing the pointer to C. The
binding declares how an allocation failure is reported and which function
releases the resource on the same provider.

Start with APIs that transfer ownership on creation, accept the handle in
synchronous calls, and release it through a designated destructor.
`close()` changes the shared handle state and releases the resource once.
Every alias observes the closed state. Until the runtime handle takes
ownership, the adapter must release a successfully acquired resource if
handle creation fails. Callers use explicit cleanup when release timing
matters. Collection queues cleanup for an unreachable open handle. The
owning agent runs the destructor outside collection. Teardown drains
queued cleanup and closes any handles still open before releasing the
provider. Explicit close and deferred cleanup share the same state
transition. Verify exactly one destructor call after failed ownership
transfer, for abandoned handles at collection or teardown, and when
collection or teardown follows explicit close. Test wrong-type and
wrong-provider arguments, repeated close, and use after close.

A borrowed return needs its own lifetime rule. A parent handle may own the
storage, and an operation on that parent may invalidate the borrowed pointer
even while the parent is open. Specify those invalidation rules before
exposing borrowed returns. Reference-counted transfers, asynchronous
borrows, callbacks, and writable buffers each need their own contract.


TypeScript wrappers
-------------------

For built-ins that adopt generated FFI, write the public wrapper in
TypeScript and keep the generated module private to the runtime. The
digest and positioned-read sketches below illustrate this proposed division. The
wrapper implements argument and option handling, JavaScript-visible state,
error mapping, and promises. The generated adapter checks the ABI, converts
values, and calls the native bridge. The bridge handles platform resources,
native errors, and work that can outlive the call. This follows the layering of
CPython's [`ssl.SSLContext`][cpython-ssl], which builds on the `_ssl` extension.

For example, a runtime wrapper could import a virtual module named
`./_digest.ffi.js`. The compiler grants access through the bundled
wrapper's authenticated module identity and checks every resolved value
edge to the private module. The underscore is a naming convention.
A user file with that name follows ordinary module resolution. A user
import or re-export that resolves to the private module fails at the
offending edge. Using a public built-in requires no FFI opt-in. A
wrapper must also keep raw functions and tokens out of its exports and
public results. The same wrapper pattern is recommended for libraries
that later use approved package bindings.

[cpython-ssl]: https://github.com/python/cpython/blob/v3.14.0/Lib/ssl.py#L422


Asynchronous binding sketch
---------------------------

Keep the generated entry points synchronous. A start call checks and
publishes work that completes later. An Oseo task delivers completion to
the wrapper on the owning agent. The following TypeScript types sketch
that internal contract. The directive grammar for these extensions is
still open.

~~~~ ts
type Started =
  | { kind: "started"; token: OperationToken }
  | { kind: "failed"; error: NativeFailure };

type Completion =
  | { kind: "ok"; token: OperationToken; bytes: ArrayBuffer }
  | { kind: "failed"; token: OperationToken; error: NativeFailure }
  | { kind: "cancelled"; token: OperationToken };

declare function startDigest(
  algorithm: DigestId,
  snapshot: ArrayBuffer,
): Started;
declare function startRead(
  file: FileToken,
  offset: number,
  limit: number,
): Started;
declare function requestCancel(token: OperationToken): void;
~~~~

The asynchronous bridge uses the scalar and storage rules above. Native
resource pointers stay in the bridge. The operation token identifies a request
within its owner and cannot be reused during that owner's lifetime. The bridge
captures native failure details on the thread that made the failing call,
before any cleanup can overwrite them.

Reserve the token, roots, observer, and completion capacity before
publishing a request. Prepare the `started` result then as well so returning
it after publication needs no allocation. If preparation or publication
fails, release the preparation and report the start failure. Keep an
allocation-free failure result available for recoverable allocation
failures. Inject failure while preparing the start result. Keep allocation
failure active through the return and verify that no request was published
and all reservations were released. After publication, a failed OS
submission is a terminal completion. An early completion can enter the
queue while the start call is still running. The scheduler must wait until
the current owning task returns before delivering it. Use synchronized
publication and a wakeup path verified on the selected target. Workers pass
owned bytes and status records to that queue.

Check the reported byte count against the native allocation before
copying into a fresh JavaScript buffer. A successful SHA-256 result must
contain exactly 32 bytes. A successful read may contain up to the
requested length. Reject an invalid count on the delivery task before
copying. The digest uses `OperationError`, and the file helper uses a file
error. Release any native result storage exactly once on all terminal paths.
If result buffer allocation fails recoverably, reject the promise once with
an allocation error. Prepare a fallback rejection value before publication
and ensure that enqueuing reactions already attached to the promise needs
no allocation at delivery. One option is to reserve each reaction's job
when it attaches. Inject the failure after native success with two
reactions attached. Count allocation attempts from the failure through
settlement and reaction enqueueing and require zero. Then drain the queue
and verify that both reactions receive the rejection exactly once in
registration order. Verify that native storage is released.
Inject a 31-byte SHA-256 result and a read count above the requested
length. Test the native allocation bound separately with a digest that
reports 32 bytes backed by only 31 bytes of storage. Verify one rejection,
no copy, and exactly one storage release in each case. Verify that the
read also performs its terminal cleanup.
During normal realm teardown, keep the owners of observable work alive
through delivery. Once the host stops JavaScript execution, the bridge
and queue can discard terminal results. Keep the queue alive until all
producers have stopped.

### Web Crypto digest

The first cryptography probe targets the SHA-256 path through
`SubtleCrypto.digest()`. The example shows the intended public behavior.
The implementation starts in an internal probe. Public availability
follows the Web Crypto checkpoint in [*PLAN-M6.md*](./PLAN-M6.md).
After Web IDL conversion, the TypeScript wrapper
snapshots the input's exact byte range before algorithm normalization,
as required by the [Web Cryptography digest steps][webcrypto-digest].
A getter consulted during normalization can change the original buffer
without changing that snapshot.

~~~~ ts
const storage = new ArrayBuffer(24);
const input = new Uint8Array(storage, 8, 16);
input.fill(0x5a);
const pending = crypto.subtle.digest("SHA-256", input);
input.fill(0);
const digest = await pending;
~~~~

The digest covers the original 16 bytes. The start adapter copies the
snapshot into storage owned by the native job before returning. On the
OpenSSL path the job runs the EVP context lifecycle, writes the
32-byte result, and releases the context. Other providers use the same
job and result contract once qualified under
[*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md). If algorithm normalization throws,
the wrapper rejects the promise with the thrown value. It consumes native
success or failure on the crypto task source in the relevant realm. Verify a
crypto-task delivery path before attempting native preparation. The probe maps
recoverable native preparation, submission, and result allocation failures
to `OperationError` through that path. Test that failure to reserve the
native queue or prepare the start result rejects the caller's promise once.
If a public implementation exists when this path is adopted, preserve its
behavior for algorithms outside the probe. Measure the cost of the wrapper's
snapshot and the native job's copy before considering a transfer.

[webcrypto-digest]: https://www.w3.org/TR/2025/WD-webcrypto-2-20250422/#SubtleCrypto-method-digest

### Positioned file read

Use an internal TypeScript helper for a regular file and a fresh result.
The helper gives the probe a definite contract before any public file
API uses it.

~~~~ ts
const bytes = await readAt(file, 4096, 4096, { signal });
~~~~

Validate that the file is open, the offset is a nonnegative safe integer,
and the requested length is positive and within the chosen capacity.
Check that the target can represent the requested range. The bridge keeps
a native file lease and an owned destination buffer until kernel and worker
access have ended. A successful short read returns just the bytes read.
Zero bytes means end of file for this positive-length regular-file read.

Closing the file prevents new reads. An accepted read can still complete
against the original file. Release the descriptor after the last lease
ends, once all native access through it has ended. In a test, pause the
fallback worker before its read, close the file, and open a different
file. Verify that the pending read returns bytes from the original file.
Verify one descriptor release after completion and allow reuse of the
descriptor number only after release.

The wrapper rejects with the signal's reason if it is already aborted.
It registers a private [abort algorithm][abort-algorithms] and checks the
signal again just before publication. After acceptance the algorithm
records the first reason and requests cancellation. The promise stays
pending until terminal completion. If cancellation wins, reject with the
saved reason. An unsolicited backend cancellation is a file error. Once
the backend commits success or failure, a subsequent abort cannot replace
that outcome. If delivery cannot allocate the result buffer, reject with
the file helper's allocation error. The cancel path takes a
request lease under the same lock that guards terminal commitment and
releases the lock before calling the platform. Hold the lease through
the last native access. Remove the abort algorithm if publication fails or
during terminal cleanup. Release the file lease during terminal cleanup
even if result allocation fails. Test both forms of cleanup on allocation
failure. Test that stopping propagation of the `abort` event cannot
suppress cancellation and that a synthetic `abort` event leaves a pending
read unaffected. Apply the scheduler and fallback rules in
[*PLAN-NIO.md*](./PLAN-NIO.md).

[abort-algorithms]: https://dom.spec.whatwg.org/#abortsignal-abort-algorithms


Trusted runtime extensions
--------------------------

The
[extension inventory](./docs/evidence/runtime-migration-inventory/ffi-extensions.json)
records eight capabilities beyond the scalar, buffer, handle, and completion
work above. Give each capability a declaration or private compiler operation, a
generated boundary, and a focused native probe. Keep the extensions in the
trusted runtime registry. Apply the same authentication to reverse entries and
native table registrations as to imports of private bindings.

### Native working storage and tables

 -  Implement a bounded scratch lease for a single synchronous operation
    (`ffi-scratch-buffer`). The native owner checks element width, capacity,
    alignment, and initialized ranges. The compiled body receives typed indexed
    access and may pass an admitted range to a generated adapter. Check a
    reported output length against the written range before consuming it.
    Reject overlapping use of an exclusive lease and release the lease on
    every outcome.
 -  Provide a scoped work arena and an immutable artifact builder
    (`ffi-work-arena`). Support bounded growth and checked access to typed
    arrays and records used for instructions, captures, registers, and
    backtracking state. Charge the same deterministic native allocation-attempt
    budget as the C control. Publish a complete program through a typed handle,
    or release its storage on failure. The native bridge owns the layout,
    publication, and release. Verify each failure point and preserve the
    instruction, step, register, and backtracking limits.
 -  Lend read-only BigInt magnitude limbs through a rooted lease
    (`ffi-bigint-limb-view`). Give the consumer a separate writable native
    scratch lease and validate the result before native normalization and
    publication. Qualify at least one exact limb operation without using the
    BigInt operator it replaces. Use bounded scalar arithmetic or a compiler
    primitive for intermediate products, carries, and division.
 -  Register read-only static tables through checked typed views
    (`ffi-static-table-view`). Verify field widths, offsets, alignment, and
    layout at build time. Check the index before reading and return scalars
    with the correct target representation. Use a Unicode lookup probe to
    show that the native and TypeScript consumers can share a single table
    without copying it into the managed heap.

Test empty, maximum, and invalid ranges, uninitialized reads, stale leases,
overflow, failed publication, and cleanup. Native storage managed through
these capabilities carries scalars or declared native records. Managed values
use the separate rooted protocol below.

### C strings and fixed formats

 -  Provide a bounded C string span (`ffi-cstring-span`). Verify an in-range
    NUL terminator or write one into reserved capacity. Declare the input
    encoding and keep a returned end pointer inside the adapter, where it
    becomes a checked offset into the input. Test missing terminators, empty
    spans, out-of-range results, and the locale used by decimal conversion.
 -  Generate calls to approved formatters with a build-time format string
    (`ffi-constant-format`). Verify the declared argument types after C
    default promotions and the bounds on precision and destination capacity.
    Restrict the admitted conversions to those exercised by the probe.
    Treat negative results and truncation separately. Expose only the
    verified written prefix. Test that format and argument mismatches fail
    before probing the provider. Compare decimal round trips, signed zero,
    and rounding at the limits on each admitted provider.

### Reverse entries and managed values

 -  Generate a reverse adapter for a fixed, registered native call site
    (`ffi-entry-hook`). Extend the existing native-to-private entry path
    with declared native leases, result contracts, and the owning-agent
    execution check. A hook runs synchronously on that agent's mutator
    thread. Native code keeps collection phases and foreign thread callbacks
    outside this path. For calls with safepoints, keep managed inputs rooted
    and reacquire any interior address after the call. Direct interior
    spans belong to verified regions without collection or reentry.
 -  Exchange bounded records of rooted values (`ffi-rooted-value-records`).
    Expose declared keys, values, and callable handles through typed access.
    Bind them to their owner, realm, agent, and scope. Keep the native layout
    and root frames in the runtime and preserve value identity, including
    thrown values, across reentry. Reject use outside the scope or from a
    different owner before reading the record. A probe can exercise class
    initialization order through a helper with native field insertion.

Verify reverse entries at the active frame and call-depth limits, at matched
conversion callbacks, and under forced collection during reentry. Include
unwind, failed root preparation, and borrowed-value invalidation. Preserve the
available physical stack at shared dispatcher edges and bound terminal stack
peaks. Assess bootstrap ordering, primitive lowering, and realm operations as
compiler or runtime work with their own checks. The generated FFI boundary
depends on those checks wherever it uses those operations.

Include capability registrations, descriptor layouts, generated adapters,
and their native inputs in the runtime archive key and prepared-runtime
checks. Change a registered target or layout in a fixture and verify that
the earlier preparation is rejected before linking.


Runtime boundary probes
-----------------------

The scalar and read-only buffer pilot exercises declaration checking, value
conversion, and call-duration borrowing. To assess how much runtime code
can move to TypeScript, trace representative operations from the public API
to the native call and back. Use the proposed type rules above to record
what the adapter can generate and what each platform still needs in
handwritten C. Include range boundaries, view offsets, output capacity,
and failure paths that leave output slots uninitialized.

 -  For Linux `io_uring`, trace one read from submission through completion
    and cancellation. In the [`liburing` header][liburing-header], operations
    such as `io_uring_prep_read()` are inline helpers that populate a
    submission entry. A pilot binding to an external symbol cannot cover
    that work. A native bridge can own ring and entry layouts, retain
    request buffers through terminal completion, and deliver completion
    records to the scheduler. TypeScript can own JavaScript request state,
    backpressure, and the mapping from completion to a JavaScript result.
    Compare this boundary with the direct system-call and fallback paths in
    [*PLAN-NIO.md*](./PLAN-NIO.md).
 -  For GnuTLS and OpenSSL, trace session setup, a read or write, and teardown.
    A [GnuTLS session][gnutls-session] is returned through an output parameter.
    OpenSSL's [EVP digest interface][openssl-evp] exercises owned contexts,
    readable input, writable output, and an output length. Start by tracing
    who owns each handle, how native integer widths map to JavaScript, and
    whether the library reads or writes each buffer.
    For GNU/Linux, keep provider loading, ABI checks, and function-table
    dispatch in the native provider boundary specified by
    [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md). The generated binding can call
    an embedded adapter with a stable prototype. For musl, evaluate the
    same application-facing contract with the statically linked provider.
 -  For macOS, trace a [Network.framework connection][apple-network] through
    its state and receive handlers. A native bridge can manage blocks,
    dispatch queues, and object lifetimes and post records to the Oseo
    scheduler.
    [Security.framework trust evaluation][apple-trust] adds managed handles,
    native errors, and work that may block. Keep the platform trust decision
    in Security.framework. TypeScript can own connection and API state,
    cancellation policy, and error mapping under the existing scheduler
    contract.
 -  For Windows, trace a key operation through
    Cryptography API: Next Generation (CNG), using an operation such as
    [`BCryptGenerateSymmetricKey()`][windows-cng]. Trace a TLS operation through
    [Schannel][windows-schannel] and overlapped I/O through I/O completion ports
    (IOCP), using [`GetQueuedCompletionStatus()`][windows-iocp] to receive
    completions. The CNG probe covers handles, output parameters, and status
    codes. The IOCP probe covers the `OVERLAPPED` record and the native buffer
    lifetime from submission through terminal completion, including
    cancellation. Keep native wait and cancellation mechanics in the bridge and
    schedule JavaScript-visible results on the Oseo scheduler. These probes
    follow the target checkpoints in [*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md).

Use the probes to qualify the binding contract. A synchronous crypto
operation exercises owned handles, bounded writable buffers, and structured
results from output parameters. Completion-driven I/O exercises request
lifetime and scheduler handoff.
Keep platform layouts, inline helpers, and foreign callback glue in native
bridges until a concrete use case warrants moving them. Generalizing a
signature to accept a pointer does not establish any of these lifetimes.

Before stabilizing the binding contract, demonstrate one real cryptography
operation and one completion-driven I/O operation through a TypeScript
consumer, each with evidence from a supported execution host for its
selected target. Include success, failure, cleanup, and cancellation where
the API supports it. Compare handwritten C before
and after, including any new bridge. Show which JavaScript-facing behavior
moved to TypeScript. Record the missing capabilities for the other target
paths and keep link-only evidence distinct from native execution.

[liburing-header]: https://github.com/axboe/liburing/blob/master/src/include/liburing.h
[apple-network]: https://developer.apple.com/documentation/network/nw_connection_t?language=objc
[apple-trust]: https://developer.apple.com/documentation/security/sectrustevaluatewitherror%28_%3A_%3A%29
[windows-cng]: https://learn.microsoft.com/en-us/windows/win32/api/bcrypt/nf-bcrypt-bcryptgeneratesymmetrickey
[windows-schannel]: https://learn.microsoft.com/en-us/windows/win32/secauthn/performing-authentication-using-schannel


Pilot and rollout
-----------------

1.  Record the target toolchains, runtime archive inputs, required host
    test lanes, and a baseline for each Type 2 candidate. List the
    handwritten C operations at its existing call boundary and set
    comparison limits for call cost, build time, and binary size before
    measuring.
2.  The private pilot implemented the version 1 declaration parser, graph
    registration, and adapter generation. Keep the `memcmp()` and synthetic
    external function tests for buffer bounds, error precedence, zero-length
    calls, and signature mismatches. Rejected calls must leave the provider
    call count unchanged. Keep the test that rejects `int probe();` through
    the same header-loading path even when C11 considers it compatible with
    the expected pointer type. Exercise rooting under forced collection and
    the relevant sanitizer configurations.
3.  The pilot evaluated `Math.atan2()` and
    [retained its C implementation][atan2-decision]. The
    [`Math.pow()` comparison](./docs/evidence/pow-ffi/README.md) reached a
    bundled provider but failed the resource gate. Apply the pilot's
    adoption checks to every current-FFI candidate, as the
    [first runtime stage][migration-work-plan] did. Check ordered conversion,
    thrown values, missing arguments, special numeric values, and function
    identity and properties where they apply. Repeat the
    [Math evidence lanes][math-evidence] for Math candidates. Require at
    least half of the baseline boundary operations to move out of
    handwritten C, including one or more taken over by the generator.
    Count new helpers in the total handwritten work and require a decrease.
    Apply the conformance, build compatibility, and cost criteria from
    step 1. A qualifying built-in must exercise a generated adapter before
    either preview opens. The first runtime stage
    [closed without one](./PLAN-RUNTIME-MIGRATION.md#migrate-type-2-with-the-current-interfaces),
    so the internal rollout continues while both previews remain pending.
4.  Complete the synchronous binding and [asynchronous completion
    contracts](#asynchronous-binding-sketch). Implement the reusable UTF-16
    read, scalar and width checks, access-mode and range checks, structured
    outputs, resource ownership, and terminal completion rules. Run the
    [digest](#web-crypto-digest) and [positioned-read](#positioned-file-read)
    probes with a real provider on supported execution hosts. Record native
    platform probe results and any provider or target admission decisions
    under the owning platform plans. This step supplies the cryptography and
    completion-driven I/O evidence required for stabilization.
5.  Implement all eight [trusted runtime
    extensions](#trusted-runtime-extensions). Use a decimal conversion probe
    for the fixed format, C string span, scratch lease, and reverse entry.
    Exercise the work arena and program output in a bounded RegExp probe,
    BigInt limb reads and writes to separate scratch storage in an arithmetic
    probe, static tables in a Unicode lookup, and rooted values in a
    reentrant native-to-TypeScript call. Test the actual generated adapters
    through the composed runtime. These probes can use private fixtures
    before any Type 3 implementation becomes the default.
6.  Publish the supported build and runtime combinations and deployment
    requirements before opening the opt-in root-project preview. Admit
    target system providers and verified static archives on combinations
    with reproducible build inputs and verified symbol provenance.
    Record the SDK or sysroot, headers, link inputs, and deployment
    dependencies. Match the toolchain to the selected target and reject
    missing or unapproved inputs before running C tools. Compile and link
    from the same verified snapshot. Check archives for symbols that can
    collide with the runtime or the target's system libraries.
    [F6-05](./docs/evidence/ffi-rollout/F6-05.md) opened the preview in the
    published CLI as an experiment.
7.  Extend the preview to installed packages after the resolver and
    first installed ESM checkpoint in [*PLAN-PKG.md*](./PLAN-PKG.md)
    land. The [package FFI decisions][package-ffi-decisions] define
    `oseo.ffi` in the package's root manifest and approval of the
    selected instance. The approval records the package's real path
    relative to the real root project, manifest name and version, and
    content snapshot digest. Publish any additional combinations or
    deployment requirements before opening this preview.
    The root project approves the resolved instance, binding, target,
    provider, link kind, and native inputs. Changes to package content,
    provider, or link kind require renewed approval. An SDK update can
    reuse the approval within its allowed version range when the link
    symbol, symbol version, and provider stay the same. Explicit type-only
    imports grant no native access. Apply approval checks to transitive value
    imports and re-exports. Reject dynamic paths to user bindings during the
    preview, including paths through a wrapper.
    [F7-04](./docs/evidence/ffi-rollout/F7-04.md) has the change that opens
    this preview in the published CLI as an experiment, for bindings to a
    static archive that the root project registers.
8.  Stabilize the declaration and registration formats after both previews,
    the runtime probes, and the trusted extensions pass. Prove compatibility,
    packaging, and recovery. Test packaged bindings in a fresh consumer
    project and verify that approving one version of a package grants no
    approval to a different installed instance.

The first runtime stage has closed, so work on the remaining steps can start.
Stabilization closes the FFI stage when the probes, trusted extensions, and
both previews have evidence. Record that result in the
[runtime migration work plan][migration-work-plan] before starting Type 3
migrations. With no qualifying built-in, that condition cannot yet be met.
The [FFI stage][ffi-stage] of the work plan records the ordering problem and
the interpretation that the maintainer confirmed.

Record compile and link evidence separately from native execution.
The pilot requires native execution on `linux-x86_64-gnu` and
`macos-aarch64`, with compile, cross-link, and artifact inspection for
`linux-aarch64-musl`. The latter must retain the static profile. Verify
which provider supplied each symbol at link time and check shared system
providers in the supported native loader configuration. Later targets
follow the admission rules in
[ADR 0014](./docs/adr/0014-native-target-support.md).
[*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md) defines the Windows-specific checks.

[atan2-decision]: ./docs/evidence/atan2-ts-candidate/README.md
[migration-work-plan]: ./PLAN-RUNTIME-MIGRATION.md#work-plan
[math-evidence]: ./docs/language-profile-m5/families/math-namespace.yaml
[package-ffi-decisions]: ./docs/evidence/package-resolution/FFI-PROPOSAL.md
[ffi-stage]: ./PLAN-RUNTIME-MIGRATION.md#complete-the-expanded-ffi-plan
