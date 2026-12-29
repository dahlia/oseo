FFI rollout work graph for steps 4 to 8
=======================================

This document turns
[rollout steps 4 to 8 of *PLAN-FFI.md*](../../../PLAN-FFI.md#pilot-and-rollout)
into work units for the second stage of the
[runtime migration work plan](../../../PLAN-RUNTIME-MIGRATION.md#work-plan).
It is a design record. It adds no production code, and implementation starts
only after the first stage closes.

The base is `main` at `f2e811ae`. Every statement about what exists comes
from reading that tree. Nothing here was measured for cost, and nothing ran on
`macos-aarch64`. Where a unit needs evidence from that host or from an
exclusive timing host, the unit lists it as open.


How to read a unit
------------------

Each unit has the same fields. *Scope* says what the unit builds and what it
leaves out. *Exists today* names the code on `main` the unit starts from.
*Owns* lists the files only this unit edits; a file that several units must
edit appears under [shared files](#shared-files-and-serialization-rules)
instead. *Needs* lists prerequisite units and outside decisions. *Probe* is
the executable check that shows the unit works. A *negative test* that is
refused before the provider call must leave the provider's call count
unchanged; a test that needs the provider to return a bad result says so.
*Lanes* uses the keys below. *Done when* quotes the sentence in *PLAN-FFI.md*
that the unit satisfies and names its section.

Every unit writes its evidence to *docs/evidence/ffi-rollout/* in a file
named after its ID, such as *F4-03.md*. A failed criterion is recorded there
with the measured figure, the replay command, and the condition for another
attempt.

### Evidence lanes

| Key          | Meaning                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `host-node`  | Package and repository tests under the Node.js compiler host                                                                 |
| `host-deno`  | The same tests under the Deno compiler host; a composed native test also needs a line in the `test:deno` task                |
| `exec-linux` | Native execution on `linux-x86_64-gnu` with Zig in `checked` and `optimized` builds                                          |
| `exec-macos` | Native execution on `macos-aarch64` in both build configurations; CI only, open in this document                             |
| `cross-musl` | Compile, cross-link, and artifact inspection for `linux-aarch64-musl`, keeping the static profile                            |
| `gc-forced`  | `OSEO_GC_EVERY_SAFEPOINT=1` on the native fixture                                                                            |
| `sanitizer`  | The host C lane (`OSEO_NATIVE_TOOLCHAIN=host-cc`); `test:sanitizer:runtime` already selects every _tests/runtime-\*.test.ts_ |
| `alloc-fail` | A sweep of `fail_allocation_at` over every allocation attempt of the operation                                               |
| `archive`    | Archive identity: cold and warm reuse, rejection of a stale preparation before linking, and standalone linking of `--emit-c` |
| `provenance` | Which provider supplied each symbol at link time, and for a shared provider at load time                                     |
| `property`   | A `fast-check` suite with its own block in *tests/property-seeds.yaml*                                                       |
| `stack`      | Active frame slots, call depth, and physical stack at matched callback edges, against the C control                          |
| `cost`       | Paired timing on an exclusive host under a protocol frozen before sampling; open in this document                            |

Execution and cross-link evidence stay separate, as *PLAN-FFI.md* requires.
A cross-link never stands in for a native pass.

### Stage boundary

The first runtime stage admits only the private compiler, intrinsics, and FFI
contract on `main` today. Every unit in this document adds an ABI, an
intrinsic, a lowering feature, or a user-facing surface, so every unit is
outside that boundary. A first-stage candidate that needs one of these units
is Type 3 and waits for this stage. Each unit's *Scope* names the new
boundary it introduces, so that a reviewer can tell when first-stage work
has started to depend on it.


What exists on main
-------------------

| Piece                        | Where                                                                                                                                                                      | Behavior today                                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Declaration parser           | *packages/parser-babel/src/internal-ffi.ts*                                                                                                                                | Version 1 only. Admits `int`, `double`, `size_t`, and `bytes[name]` parameters, `int`, `double`, and `void` results, and one logical header whose name matches `[A-Za-z0-9_]+\.h`. |
| Binding records and loader   | *packages/compiler/src/internal-ffi.ts*                                                                                                                                    | `FfiBinding`, `RegisteredFfiModule`, `ffiAdapterName()`, a virtual module per declaration, and a trusted importer set checked on every edge.                                       |
| Adapter generator            | *packages/backend-c/src/internal-ffi.ts*                                                                                                                                   | One function builds the whole adapter: prototype checks through `_Generic`, rooting, ordered argument checks, byte-range checks, the call, and two error labels.                   |
| Private call lowering        | *packages/compiler/src/module-compile.ts*, *packages/backend-c/src/index.ts*                                                                                               | `compilePrivateFfiEntry()` resolves a named import to an `internal-ffi` or `private-intrinsic` call target. Only a plain identifier call is admitted.                              |
| Private string intrinsics    | *packages/compiler/src/private-intrinsics.ts*, *packages/runtime-c/native/runtime\_private\_string.h*                                                                      | One module, `oseo:private/string`, with `codeUnitAt`, `appendUnit`, and `finishString`. The URI scan has its own export set and a proof path that no other entry can select.       |
| Runtime registration         | *packages/compiler/src/native.ts*, *packages/cli/src/private-runtime.ts*                                                                                                   | `RuntimeInput.generatedInputs` carries private entries, private module entries, and adapters. A system provider is admitted only for `string.h` and `memcmp`.                      |
| Archive identity             | *packages/cli/src/index.ts*, *packages/cli/src/private-runtime.ts*                                                                                                         | Generated units, declarations, bundled headers, provider sources, and the registration mapping reach the archive key and the prepared-runtime comparison.                          |
| Native to private entry call | *packages/backend-c/src/index.ts* (`emitPrivateRuntimeEntry()`)                                                                                                            | A handwritten component declares `oseo_private_entry_*` at its call site. The wrapper charges its frame and allocates an environment and a function object per call.               |
| Tests                        | *tests/runtime-internal-ffi.test.ts*, *tests/private-runtime-native.test.ts*, *tests/property/internal-ffi.property.test.ts*, *packages/cli/tests/private-runtime.test.ts* | Registration refusals, prototype mismatch including `int result();`, provider provenance for `memcmp` on three targets, composed entries, stale preparations, and call limits.     |
| Scheduler                    | *packages/runtime-c/native/runtime\_event\_loop.c*, *runtime\_clock.c*, *runtime\_clock\_posix.c*                                                                          | FIFO promise jobs, timer tasks, and a clock adapter with a cross-thread wakeup. There is no operation table and no completion queue.                                               |
| Work-area allocator          | *packages/runtime-c/native/runtime\_memory.c*                                                                                                                              | `oseo_internal_allocate_work_bytes()` and its reallocating sibling share the deterministic allocation-attempt counter and never collect.                                           |

The default runtime registers no FFI declaration. The shipped URI Encode scan
is generated C included by *runtime\_uri.c*; `compilePrivateFfiEntry()`
refuses a scan registration that also names FFI modules, so the scan calls
no generated adapter.

No `AbortSignal`, `EventTarget`, `DOMException`, `SubtleCrypto`, or `crypto`
global exists in the runtime. [*PLAN-M6.md*](../../../PLAN-M6.md) has not
started. `fileModuleResolver` in *packages/host/src/index.ts* still accepts
only relative specifiers, and
[ADR 0033](../../adr/0033-installed-package-resolution.md) is proposed, not
accepted.


Blocked steps
-------------

These gates are outside the FFI stage. The graph shows them as `G-*` nodes.

| Gate             | What is missing                                                                                                                                                                                                                                                              | Blocks                                         | Smallest unblocking step                                                                                                                                                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `G-STAGE1`       | No built-in has qualified through a generated adapter. `Math.atan2()` is deferred, and URI Encode shipped through the scan, which calls no adapter.                                                                                                                          | F6-05, F7-04, and through them F8-01 to F8-03  | One first-stage candidate qualifies through its adapter. If every candidate is deferred, the maintainer must say whether a built-in that uses a step 4 descriptor may satisfy the gate; see [plan defects](#plan-defects-found).                                                                                |
| `G-CRYPTO`       | [*PLAN-CRYPTO.md*](../../../PLAN-CRYPTO.md) records “standards freeze and provider probes not started”. No provider, version floor, or header source is admitted for any target.                                                                                             | F4-10                                          | A maintainer decision that admits one probe-only SHA-256 provider for each execution target, recorded as a delivery step 3 probe in *PLAN-CRYPTO.md* and not as the M6 provider decision. The planned profiles suggest a loaded system library on `linux-x86_64-gnu` and a system framework on `macos-aarch64`. |
| `G-NIO`          | [*PLAN-NIO.md*](../../../PLAN-NIO.md) leaves the operation, completion, cancellation, buffer, and referenced-operation liveness model open, and it starts file probes “only after an admitted M7 consumer names the required operations”.                                    | Default-runtime landing of F4-09; all of F4-11 | An architecture decision that freezes that model for a completion queue, and a maintainer decision that names the FFI positioned read as the consumer of one bounded file read. Until then F4-09 can develop in a fixture-composed runtime.                                                                     |
| `G-M6-ABORT`     | `AbortSignal` and its abort algorithms belong to M6 group 2, which has not started.                                                                                                                                                                                          | The cancellation half of F4-11                 | M6 group 2 lands `AbortSignal` with an internal operation that adds an abort algorithm. A probe-private signal can cover the algorithm tests earlier, but the two `abort` event tests stay open until the real object exists.                                                                                   |
| `G-M6-ERROR`     | `OperationError` is a `DOMException` name. The runtime has no `DOMException`.                                                                                                                                                                                                | The public error identity in F4-10             | A maintainer decision on the probe's stand-in. I recommend a realm `Error` whose `name` is `OperationError`, replaced when M6 supplies `DOMException`.                                                                                                                                                          |
| `G-PKG`          | [*PLAN-PKG.md*](../../../PLAN-PKG.md) is “planned, not started”. It defines package instances by real path and records manifest digests, but it defines no locked package identity and no entry point for a declaration, and it states that “Oseo does not parse lockfiles”. | F7-01 to F7-04                                 | *PLAN-PKG.md* delivery steps 1 to 3 land, and a maintainer decision adds two definitions to that plan: the identity an approval binds to, and how a package names its declaration files.                                                                                                                        |
| `G-USER-ADAPTER` | *PLAN-FFI.md* places internal adapters in the runtime archive and says nothing about where a user binding's adapter is compiled. Today's adapter includes the private header *runtime\_internal.h*.                                                                          | F6-03                                          | A maintainer decision between a second generated unit compiled against the staged runtime headers and a public accessor ABI. F6-03 states the recommendation.                                                                                                                                                   |

[*PLAN-GC.md*](../../../PLAN-GC.md) blocks nothing. Two of its facts shape
the tests. Ordinary runs collect only when forced or when the context is
destroyed, so a handle abandoned in an ordinary run is released at teardown.
Every new heap kind must define its size, edges, and cleanup, and must run
under collection at every safepoint.

[*ROADMAP.md*](../../../ROADMAP.md) names no prerequisite for this stage. It
does not mention the FFI plan or the runtime migration plan at all.


Dependency graph
----------------

Solid arrows are build prerequisites. A dashed arrow from a `G-*` node marks
an outside gate. The graph leaves out an edge that a longer path already
implies, so a unit's *Needs* field can name more units than its node has
incoming arrows.

~~~~ mermaid
flowchart TD
  subgraph step4 [Step 4: binding and completion contracts]
    F400[F4-00 descriptor tables]
    F401[F4-01 intrinsic module table]
    F402[F4-02 target inventory]
    F403[F4-03 scalar widths]
    F404[F4-04 byte ranges]
    F405[F4-05 structured outputs]
    F406[F4-06 UTF-16 read]
    F407[F4-07 owned handles]
    F408[F4-08 realm services]
    F409[F4-09 completion contract]
    F410[F4-10 digest probe]
    F411[F4-11 positioned-read probe]
  end
  subgraph step5 [Step 5: trusted runtime extensions]
    F500[F5-00 capability registry]
    F501[F5-01 scratch lease]
    F502[F5-02 work arena]
    F503[F5-03 limb view]
    F504[F5-04 static table view]
    F505[F5-05 C string span]
    F506[F5-06 constant format]
    F507[F5-07 entry hook]
    F508[F5-08 rooted value records]
    F509[F5-09 decimal probe]
    F510[F5-10 RegExp probe]
    F511[F5-11 BigInt probe]
    F512[F5-12 Unicode probe]
    F513[F5-13 reentrant probe]
  end
  subgraph step6 [Step 6: root-project preview]
    F601[F6-01 native input snapshot]
    F602[F6-02 symbol provenance]
    F603[F6-03 root registration]
    F604[F6-04 supported combinations]
    F605[F6-05 open root preview]
  end
  subgraph step7 [Step 7: installed-package preview]
    F701[F7-01 package entry point]
    F702[F7-02 approval record]
    F703[F7-03 graph enforcement]
    F704[F7-04 open package preview]
  end
  subgraph step8 [Step 8: stabilization]
    F801[F8-01 format freeze]
    F802[F8-02 compatibility and recovery]
    F803[F8-03 stage closure]
  end
  GS1([G-STAGE1])
  GCR([G-CRYPTO])
  GNIO([G-NIO])
  GAB([G-M6-ABORT])
  GERR([G-M6-ERROR])
  GPKG([G-PKG])
  GUA([G-USER-ADAPTER])

  F400 --> F402
  F400 --> F403
  F400 --> F404
  F401 --> F406
  F401 --> F408
  F400 --> F406
  F402 --> F405
  F403 --> F405
  F404 --> F405
  F405 --> F407
  F405 --> F409
  F408 --> F409
  F407 --> F410
  F409 --> F410
  F407 --> F411
  F409 --> F411
  GCR -.-> F410
  GERR -.-> F410
  GNIO -.-> F409
  GNIO -.-> F411
  GAB -.-> F411

  F401 --> F500
  F402 --> F500
  F500 --> F501
  F404 --> F501
  F500 --> F504
  F501 --> F503
  F501 --> F505
  F405 --> F505
  F501 --> F506
  F501 --> F507
  F407 --> F502
  F500 --> F502
  F507 --> F508
  F408 --> F508
  F505 --> F509
  F506 --> F509
  F507 --> F509
  F502 --> F510
  F503 --> F511
  F504 --> F512
  F508 --> F513

  F402 --> F601
  F601 --> F602
  F405 --> F603
  F601 --> F603
  GUA -.-> F603
  F602 --> F604
  F603 --> F605
  F604 --> F605
  GS1 -.-> F605

  GPKG -.-> F701
  F603 --> F701
  F701 --> F702
  F702 --> F703
  F703 --> F704
  F605 --> F704

  F605 --> F801
  F704 --> F801
  F410 --> F801
  F411 --> F801
  F509 --> F801
  F510 --> F801
  F511 --> F801
  F512 --> F801
  F513 --> F801
  F801 --> F802
  F802 --> F803
~~~~


Step 4 units
------------

Step 4 reads: “Complete the synchronous binding and asynchronous completion
contracts. Implement the reusable UTF-16 read, scalar and width checks,
access-mode and range checks, structured outputs, resource ownership, and
terminal completion rules.” Two preparation units come first. They change no
behavior and exist so that the later units own separate files.
[*Runtime components*](../../runtime-components.md) records the same move for
the object family, which was split “so the standard built-in objects can be
authored in parallel lanes”.

### F4-00: reservations and descriptor tables

 -  Scope: record the [reserved identifiers](#reserved-identifiers) in
    *docs/runtime-components.md*. Split the parser and the adapter generator
    into one table entry per descriptor family, and add a declaration version
    2 that admits exactly the version 1 descriptors. New boundary: the
    version 2 marker.
 -  Exists today: both sides hard-code the four pilot descriptors in one
    function each. The parser accepts only `@oseo-ffi-version 1`.
 -  Owns: *packages/parser-babel/src/ffi/table.ts* and *pilot.ts*,
    *packages/backend-c/src/ffi/adapter.ts* and *pilot.ts*, and the
    reservation paragraph in *docs/runtime-components.md*.
 -  Needs: nothing.
 -  Probe: the adapter text generated for *bytes.ffi.d.ts* and
    *probe.ffi.d.ts* is byte-identical before and after, and the archive key
    of the composed fixture does not change.
 -  Negative tests: an unknown version, a version 1 file that uses a version
    2 descriptor, and a descriptor name registered twice in the table.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `archive`.
 -  Done when: the split preserves the order in *Pilot call contract*, “The
    adapter roots its inputs, checks each argument in declaration order, then
    checks each byte range”, and later units can honor *Declarations and
    closed builds*, “A directive cannot supply raw C or compiler flags.”

~~~~ ts
/** One descriptor family on the generator side. */
export interface FfiDescriptorEmitter<P extends FfiParameter> {
  readonly kind: P["kind"];
  /** Spelling used in the single-association function pointer type. */
  cType(parameter: P): string;
  /** First pass, in declaration order: type and scalar range. */
  check(parameter: P, slot: number): readonly string[];
  /** Second pass: bounds that depend on another parameter. */
  bound(parameter: P, slot: number): readonly string[];
  /** Argument expression; evaluated after every check and allocation. */
  argument(parameter: P, slot: number): string;
  /** Checks on outputs, run before any value leaves the adapter. */
  after?(parameter: P, slot: number): readonly string[];
}
~~~~

### F4-01: private intrinsic module table

 -  Scope: replace the single hard-coded `oseo:private/string` module with a
    table of module definitions, so a later unit adds a module by adding one
    file and one table line. New boundary: none; the string module and the
    scan keep their exports.
 -  Exists today: the module ID, its arities, its C helper names, its header
    name, and its activation state (`&string_builder`) are spread over
    *private-intrinsics.ts*, *modules.ts*, *module-compile.ts*,
    *hir-build.ts*, the backend's `emitCall()`, and two CLI files.
    `RuntimeInput.privateIntrinsicModule` holds one registration.
 -  Owns: *packages/compiler/src/private-intrinsics.ts* and a new
    *packages/compiler/src/private-modules/string.ts*. It edits the listed
    shared files once, to read from the table.
 -  Needs: nothing.
 -  Probe: `mise run check:uri-scan` reproduces the checked-in header bytes,
    and *tests/private-string-read.test.ts* and
    *tests/runtime-private-string-builder.test.ts* pass unchanged.
 -  Negative tests: two definitions with one ID, an export registered for a
    module the runtime did not authorize, and a user module that imports any
    table entry. The last must still report `OSEO1001`.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `archive`.
 -  Done when: the table can carry the intrinsic that *Types for the runtime
    probes* asks for, “Provide a reusable read-only UTF-16 descriptor or
    intrinsic for the extended probes”, and every existing string and scan
    test passes with unchanged archive keys.

~~~~ ts
export interface PrivateIntrinsicModuleDefinition {
  readonly id: `oseo:private/${string}`;
  /** Staged runtime header that declares every helper. */
  readonly header: string;
  readonly exports: Readonly<Record<string, PrivateIntrinsicExport>>;
}

export interface PrivateIntrinsicExport {
  readonly arity: number;
  readonly helper: string;
  /** Activation-owned native state passed as the second argument. */
  readonly activation?: PrivateIntrinsicActivation;
}

/** C names only, so a new kind of state needs no backend case. */
export interface PrivateIntrinsicActivation {
  readonly type: string;
  readonly variable: string;
  readonly release: string;
}
~~~~

### F4-02: target header and provider inventory

 -  Scope: a closed inventory, per target, that maps a logical header to an
    include spelling, a set of feature-test macros from a closed list, a
    provider kind, and the symbols admitted from it. It also carries typedef
    aliases with their expected width and signedness. New boundary: system
    providers other than `memcmp`.
 -  Exists today: `generateRuntimeAssets()` admits a system provider only
    when the header is `string.h` and every symbol is `memcmp`. A bundled
    provider needs a registered header asset and source asset. The adapter
    prelude includes the header and defines no macro.
 -  Owns: *packages/compiler/src/ffi-inventory.ts*,
    *packages/cli/tests/ffi-inventory.test.ts*,
    *tests/runtime-ffi-inventory.test.ts*, and
    *tests/fixtures/ffi-inventory/*. It owns the admission block of
    `generateRuntimeAssets()` and the prelude function in *ffi/adapter.ts*.
 -  Needs: F4-00.
 -  Probe: `ldexp()` from `math.h` on the system math provider, with link
    provenance on all three targets, and a bundled fixture header that
    declares its function only when `_POSIX_C_SOURCE` is defined.
 -  Negative tests: a header outside the inventory, a symbol the inventory
    does not list for that header, a macro outside the closed list, an
    include spelling with `..` or an absolute path, and a real file placed
    at an inventory header's name among the runtime assets. Each fails before
    a C tool runs.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `provenance`, `archive`.
 -  Done when: *Declarations and closed builds*, “The `@oseo-ffi-include`
    directive names a logical header that the build resolves for the
    selected target”, holds for more than one header, and “Link provenance
    and execution tests check the selected provider separately” holds for
    the math provider.

The [experiment](#throwaway-experiments) shows why macros belong here. With
`-std=c11`, glibc does not declare `pread()` unless a feature-test macro is
defined, and a directive may not supply one.

~~~~ ts
export interface FfiHeaderEntry {
  /** Validated path segments, such as ["sys", "types.h"]. */
  readonly include: readonly string[];
  readonly featureMacros: readonly FfiFeatureMacro[];
  readonly provider:
    | { readonly kind: "system"; readonly library: "c" | "m" }
    | { readonly kind: "bundled"; readonly source: string };
  readonly symbols: readonly string[];
}

export interface FfiTypedefEntry {
  readonly bits: 8 | 16 | 32 | 64;
  readonly signed: boolean;
}
~~~~

### F4-03: scalar widths and checks

 -  Scope: fixed-width integers from 8 to 32 bits, `unsigned int` and
    inventory typedefs with a verified range, `int64_t` and `uint64_t`
    carried as `bigint` or as a checked safe `number`, and `size_t`,
    `ssize_t`, and `off_t` in parameter and result positions. `_Bool` and
    `float` are not built; the plan says to consider them “when a probe
    needs them”, and none of the probes below does. New boundary: version 2
    scalar descriptors.
 -  Exists today: `int` and `size_t` parameters with range and integrality
    checks, `double` with NaN canonicalized on return, and a static
    assertion that `int` fits the safe integer range. The runtime has
    `oseo_internal_bigint_from_uint64()` and
    `oseo_internal_bigint_to_raw_uint64()`.
 -  Owns: *packages/parser-babel/src/ffi/scalars.ts*,
    *packages/backend-c/src/ffi/scalars.ts*,
    *tests/runtime-ffi-scalars.test.ts*,
    *tests/property/ffi-scalars.property.test.ts*, and
    *tests/fixtures/ffi-scalars/*.
 -  Needs: F4-00. If *runtime\_bigint.c* has no allocation-free test that a
    BigInt fits 64 bits, the unit adds one and takes an ABI number.
 -  Probe: a bundled provider records each received value and returns each
    limit. The property suite compares every width against `BigInt.asIntN()`
    and `BigInt.asUintN()` in the host.
 -  Negative tests: NaN, a fraction, each limit plus and minus one, a
    `bigint` for a `number` descriptor and the reverse, a BigInt outside 64
    bits, a result outside the safe range under the `safe` carrier, a
    TypeScript type that disagrees with the descriptor, and a typedef whose
    width disagrees with the inventory. The last fails when the adapter
    compiles.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl` (the width assertions for `off_t` and `ssize_t` are
    evaluated for that target), `gc-forced`, `sanitizer`, `property`,
    `archive`.
 -  Done when: *Types for the runtime probes*, “Keep ABI types distinct from
    the TypeScript types that carry their values”, and “Check the native
    type's range for arguments and results, and preserve signed results”
    hold for every descriptor in the table of that section.

~~~~ text
scalar   = fixed | "unsigned int" | typedef-name | wide | count
fixed    = "int8_t" | "uint8_t" | "int16_t" | "uint16_t"
         | "int32_t" | "uint32_t"
wide     = ( "int64_t" | "uint64_t" ) [ "as" ( "bigint" | "safe" ) ]
count    = ( "size_t" | "ssize_t" | "off_t" ) [ "as" ( "safe" | "bigint" ) ]
~~~~

The adapter spells the C type exactly as declared, so `unsigned int` and
`uint32_t` share a conversion and keep different function pointer types.

### F4-04: byte ranges and access modes

 -  Scope: borrow a range from an `ArrayBuffer` or a `Uint8Array`, with an
    access mode of `in`, `out`, or `inout` and one of the four pointer
    spellings in the plan's table. The capacity of a writable range is known
    before the call. New boundary: writable borrows and views.
 -  Exists today: a read-only prefix of a fixed-length, unshared, attached
    `ArrayBuffer`, passed as `const void *`, with a valid temporary address
    for an empty buffer.
 -  Owns: *packages/parser-babel/src/ffi/bytes.ts*,
    *packages/backend-c/src/ffi/bytes.ts*,
    *tests/runtime-ffi-bytes.test.ts*, and *tests/fixtures/ffi-bytes/*.
 -  Needs: F4-00.
 -  Probe: a bundled provider sums an `in` range at a nonzero view offset,
    fills an `out` range and reports its count, and transforms an `inout`
    range in place.
 -  Negative tests: a detached, shared, or resizable buffer; a view that
    tracks its buffer's length; a bound above the view's byte length; a
    `DataView` or `Uint16Array`; a writable range that overlaps another
    borrowed range of the same call; and a zero-length writable range, which
    must receive a writable temporary address.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `property`, `archive`.
 -  Done when: *Types for the runtime probes*, “For a view, validate the
    bound against the view's byte length before computing the pointer from
    its byte offset”, and “The declared access mode determines whether the
    callee can read or write the range.”

With a direct writable borrow, a callee that reports more bytes than the
capacity may already have written past the range. F4-05 treats that report as a
fatal adapter diagnostic and not as a catchable error.

~~~~ text
range    = mode pointer "[" name "]"
mode     = "in" | "out" | "inout"
pointer  = "bytes"     ; const void * for in, void * otherwise
         | "ubytes"    ; const unsigned char * for in, unsigned char * otherwise
~~~~

### F4-05: structured outputs

 -  Scope: scalar output slots held in the adapter's own storage, a status
    rule that decides whether outputs are read, and a reported length that
    is checked against a writable range's capacity. A binding with outputs
    returns a fresh dense array of its declared values. New boundary:
    parameters with no TypeScript counterpart, and an array result.
 -  Exists today: none. A result is one `int`, `double`, or `undefined`.
 -  Owns: *packages/parser-babel/src/ffi/outputs.ts*,
    *packages/backend-c/src/ffi/outputs.ts*,
    *tests/runtime-ffi-outputs.test.ts*, and *tests/fixtures/ffi-outputs/*.
 -  Needs: F4-02, F4-03, F4-04.
 -  Probe: `frexp()` from the system math provider returns its fraction and
    exponent. The inventory lists two rounding helpers, 34 lines, that need
    only this capability. A bundled provider covers the status rule and the
    reported length.
 -  Negative tests: a failed status whose slot the provider filled with a
    sentinel, which must never reach the result; a reported length above
    the capacity; a negative length; a result array read after the program
    replaced `Array.prototype[Symbol.iterator]` and defined a setter for
    index `0` on `Array.prototype`; and an allocation failure while the
    result array is built.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `provenance`,
    `archive`.
 -  Done when: *Types for the runtime probes*, “Keep each output slot's
    address inside the generated adapter”, and for the length, “Treat the
    length as a result and check it against the allocation.”

~~~~ ts
// @oseo-ffi-version 2
// @oseo-ffi-include "math.h"

// @oseo-ffi frexp
// @oseo-ffi-abi (double, out int) -> double
export function frexp(value: number): [fraction: number, exponent: number];
~~~~

A trusted consumer reads the array by index. Index reads find own data
properties, as the
[URI baseline](../uri-encode-c-baseline/README.md#output-construction)
established for a fully populated array literal. Array destructuring uses the
iterator protocol and is not safe in a consumer.

### F4-06: reusable UTF-16 read

 -  Scope: a `length` intrinsic that reads the String's own unit count, a
    read-only `utf16[name]` adapter parameter that passes the units and a
    count for the duration of one call, and a written statement of when the
    address is valid. New boundary: a String as an adapter argument.
 -  Exists today: `codeUnitAt` returns one unit through
    `oseo_private_string_code_unit()` and reports an out-of-range index as a
    host diagnostic. The URI scan loads units directly, through an export
    set that only the scan registry can select. Strings are flat and the
    collector does not move objects.
 -  Owns: *packages/compiler/src/private-modules/string.ts* after F4-01,
    *packages/runtime-c/native/runtime\_private\_string.h*, the private
    string section of *runtime\_string.c*,
    *packages/parser-babel/src/ffi/utf16.ts*,
    *packages/backend-c/src/ffi/utf16.ts*, and
    *tests/runtime-ffi-utf16.test.ts*.
 -  Needs: F4-00, F4-01.
 -  Probe: a bundled provider checksums the units of an empty String, a
    String with NUL units and lone surrogates, and the 3,584-unit input of
    the URI baseline, with `String.prototype.charCodeAt()`,
    `String.prototype.at()`, and `String.prototype[Symbol.iterator]()`
    replaced.
 -  Negative tests: a String wrapper object, a count above the String's
    length, a non-String, and a user module that imports the intrinsic.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `archive`.
 -  Done when: *Types for the runtime probes*, “Keep code-unit access
    independent of replaceable properties”, and “Specify its validity at
    safepoints before exposing it to consumers.” The validity statement
    belongs in the string paragraph of *docs/runtime-components.md*: the
    adapter takes the address after every check and allocation, the callee
    may not reenter, and no address survives a safepoint.

### F4-07: owned handles

 -  Scope: a heap kind for an opaque native resource with a binding type, a
    provider identity, and an open or closed state; a cleanup queue that the
    owning agent drains outside collection; and descriptors for a handle
    parameter, an owning result, and an owning output slot. Borrowed
    returns, reference-counted transfers, and asynchronous borrows are out
    of scope; the plan requires that each “need their own contract”. New
    boundary: heap kind 46 and a context-owned cleanup queue.
 -  Exists today: none for FFI. The sweep already calls a release function
    for array buffers, realms, and RegExp matchers, which shows where an
    owned native block is freed, but it runs inside collection.
 -  Owns: *packages/runtime-c/native/runtime\_ffi\_handle.c*,
    *packages/parser-babel/src/ffi/handles.ts*,
    *packages/backend-c/src/ffi/handles.ts*,
    *tests/runtime-ffi-handles.test.ts*, and *tests/fixtures/ffi-handles/*.
 -  Needs: F4-05.
 -  Probe: a bundled provider counts creations and releases. The driver
    closes one handle, abandons one under forced collection, and leaves one
    open at teardown.
 -  Negative tests: the plan's list in full. If handle creation can fail
    after the provider succeeded, the test injects that failure and counts
    one release; a handle is abandoned at collection and at teardown;
    collection and teardown follow an explicit close; and the consumer
    passes a handle of another type, a handle of another provider, a closed
    handle, and closes twice.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `archive`.
 -  Done when: *Opaque handles*, “Verify exactly one destructor call after
    failed ownership transfer, for abandoned handles at collection or
    teardown, and when collection or teardown follows explicit close”, and
    “Test wrong-type and wrong-provider arguments, repeated close, and use
    after close.”

~~~~ c
/* The collector unlinks the record; it never calls release. */
typedef struct OseoNativeResource {
    struct OseoNativeResource *next_cleanup;
    void *address;
    void (*release)(void *address);
    uint32_t type_id;      /* binding type within its provider */
    uint32_t provider_id;  /* registered module index */
    uint8_t state;         /* open, closed */
} OseoNativeResource;

OseoResult oseo_internal_ffi_handle_adopt(
    OseoContext *context, OseoNativeResource *prepared, void *address
);
bool oseo_internal_ffi_handle_close(OseoContext *context, OseoValue handle);
void oseo_internal_ffi_handles_drain(OseoContext *context);
~~~~

The native record is allocated before the provider call, so adoption cannot
fail after the resource exists. That is one way to satisfy “the adapter must
release a successfully acquired resource if handle creation fails”; the
unit may choose the other and test the release instead.

### F4-08: private realm services

 -  Scope: a private module, `oseo:private/realm`, through which a trusted
    entry throws an intrinsic error of the calling built-in's realm and
    creates, resolves, and rejects a promise without reading `Promise` or
    `then`. This is compiler and runtime work. The plan asks for it only
    indirectly, so the unit is recorded as a prerequisite of the probes and
    not as an FFI feature. New boundary: a second private intrinsic module.
 -  Exists today: a private entry may not be asynchronous, create a
    function, or read a global, so it cannot build the wrapper in the plan's
    asynchronous sketch. The runtime ABI has `oseo_promise_resolve_into()`
    and `oseo_promise_reject_into()`, and
    `oseo_internal_throw_error()` throws by error kind.
 -  Owns: *packages/compiler/src/private-modules/realm.ts*,
    *packages/runtime-c/native/runtime\_private\_realm.h*, and
    *tests/runtime-private-realm.test.ts*.
 -  Needs: F4-01.
 -  Probe: a native driver calls one entry from two realms. Each call throws
    that realm's `TypeError` and rejects a promise of that realm, with the
    globals `TypeError` and `Promise` and the method
    `Promise.prototype.then` replaced.
 -  Negative tests: an error kind that is not a literal, a kind outside the
    closed list, the intrinsic used as a value, and a user import.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `archive`.
 -  Done when: a trusted entry can carry out *TypeScript wrappers*, “The
    wrapper implements argument and option handling, JavaScript-visible
    state, error mapping, and promises”, for the two probes.

### F4-09: completion contract

 -  Scope: an operation table per context, a token that is never reused
    during its owner's lifetime, a completion queue that any thread may post
    to, delivery as one Oseo task on the owning agent, a cancellation
    request, and teardown. The start binding returns the plan's `Started`
    shape through F4-05. New boundary: a task source in the event loop and a
    promise that reserves its reaction jobs.
 -  Exists today: promise jobs, timer tasks, and a coalescing cross-thread
    wakeup in the clock adapter. Agents already use POSIX threads. Nothing
    posts a completion.
 -  Owns: *packages/runtime-c/native/runtime\_ffi\_completion.c*,
    *tests/native-io/deterministic-completion.c*, and
    *tests/runtime-ffi-completion.test.ts*. It is the only unit that edits
    *runtime\_event\_loop.c* and *runtime\_promise.c*.
 -  Needs: F4-05, F4-08, and `G-NIO` before the default runtime includes it.
 -  Probe: a deterministic completion source under *tests/native-io/*
    injects each terminal state. A start that publishes and completes on
    another thread before it returns is delivered only after the owning
    task returns.
 -  Negative tests: the plan's injections. Allocation fails while the start
    result is prepared and stays failed through the return, so no request is
    published and every reservation is released. Submission fails after
    publication and becomes a terminal completion. Result allocation fails
    after native success with two reactions attached: the count of
    allocation attempts from the failure through settlement and reaction
    enqueueing is zero, and both reactions receive the rejection once, in
    registration order. A second post for one token is refused. Teardown
    with work in flight keeps the queue alive until every producer stops.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `property`,
    `archive`.
 -  Done when: *Asynchronous binding sketch*, “Reserve the token, roots,
    observer, and completion capacity before publishing a request”, “The
    scheduler must wait until the current owning task returns before
    delivering it”, and “Release any native result storage exactly once on
    all terminal paths.”

~~~~ c
typedef struct OseoOperation OseoOperation; /* runtime-owned */

/* Reserves the token, roots, completion slot, and fallback rejection. */
OseoResult oseo_internal_ffi_operation_prepare(
    OseoContext *context, const OseoOperationClass *operation_class,
    const OseoValue *roots, size_t root_count, OseoOperation **operation
);
/* Before publication only; releases every reservation. */
void oseo_internal_ffi_operation_abandon(
    OseoContext *context, OseoOperation *operation
);
/* Allocation-free and infallible. Returns the token. */
uint64_t oseo_internal_ffi_operation_publish(
    OseoContext *context, OseoOperation *operation
);
/* Any thread, exactly once. The queue takes ownership of storage. */
void oseo_ffi_completion_post(
    OseoOperation *operation, OseoCompletionStatus status,
    void *storage, size_t count, size_t capacity
);
~~~~

Reserving a job for every promise reaction would change the allocation
profile of all promise code. The unit should reserve only for a promise
created through F4-08 and marked as natively settled, and must show that an
ordinary promise allocates as before.

### F4-10: digest probe

 -  Scope: a synchronous digest through an owned context, a readable input,
    a writable output, and an output length; then the asynchronous SHA-256
    path of the plan's sketch through a native job. Both go through a
    TypeScript wrapper, a generated adapter, and a native bridge with a
    stable prototype. The probe is internal and installs no `crypto` global.
 -  Exists today: none. Zig's `linux-x86_64-gnu` sysroot has no provider
    header, and *PLAN-CRYPTO.md* forbids borrowing the compiler host's.
 -  Owns: *tests/ffi-probes/digest/* (wrapper, declaration, bridge, driver)
    and *tests/runtime-ffi-digest-probe.test.ts*. The admission result goes
    under *PLAN-CRYPTO.md* in the same change.
 -  Needs: F4-07, F4-09, `G-CRYPTO`, `G-M6-ERROR`.
 -  Probe: the plan's example. The wrapper snapshots 16 bytes at view offset
    8 before algorithm normalization, the caller overwrites the buffer, and
    the digest still covers the original bytes. A known-answer vector
    confirms the provider ran.
 -  Negative tests: normalization throws and the promise rejects with the
    thrown value; the provider reports 31 bytes; the provider reports 32 bytes
    backed by 31; reserving the native queue fails; preparing the start
    result fails; and result allocation fails. Each rejects once, copies
    nothing, and releases storage once. One more case does not reject: a
    getter consulted during normalization rewrites the buffer, and the digest
    still covers the snapshot.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `gc-forced`, `sanitizer`, `alloc-fail`, `provenance`, `archive`, `cost`
    for “Measure the cost of the wrapper's snapshot and the native job's
    copy”. `cross-musl` is link-only and needs the static provider archive
    that *PLAN-CRYPTO.md* plans, so it stays open until that pack exists.
 -  Done when: *Web Crypto digest*, “Verify a crypto-task delivery path
    before attempting native preparation”, and *Runtime boundary probes*,
    “demonstrate one real cryptography operation and one completion-driven
    I/O operation through a TypeScript consumer, each with evidence from a
    supported execution host for its selected target.”

### F4-11: positioned-read probe

 -  Scope: an internal `readAt(file, offset, length, { signal })` helper for
    a regular file, backed by a bounded worker that calls `pread()`, with a
    file lease, an owned destination buffer, and cancellation. The
    `io_uring`, Network.framework, and IOCP traces in *Runtime boundary
    probes* are written records of what a bridge would own, not
    implementations.
 -  Exists today: none. *runtime\_process.c* reads a file synchronously for
    the preview's `readFileSync`.
 -  Owns: *tests/native-io/probes/read-at/* and
    *tests/runtime-ffi-read-at-probe.test.ts*. The result goes under
    *PLAN-NIO.md* in the same change.
 -  Needs: F4-03 for `off_t`, F4-07, F4-09, `G-NIO`, and `G-M6-ABORT` for
    the cancellation half.
 -  Probe: the plan's sequence. The test pauses the worker before its read,
    closes the file, and opens a different file. The pending read returns
    the original file's bytes, the descriptor is released once after
    completion, and the second file cannot take its number before that release.
 -  Negative tests: a closed file; a negative, fractional, or unsafe offset;
    a zero or oversized length; a range the target's `off_t` cannot
    represent; a short read; end of file; result allocation failure with
    both forms of cleanup; an already aborted signal; an abort after
    acceptance that wins and one that loses; an unsolicited backend
    cancellation; `stopPropagation()` on the `abort` event; and a synthetic
    `abort` event.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl` (link and inspection only), `gc-forced`, `sanitizer`,
    `alloc-fail`, `property`, `archive`.
 -  Done when: *Positioned file read*, “Release the descriptor after the
    last lease ends, once all native access through it has ended”, and “Test
    that stopping propagation of the `abort` event cannot suppress
    cancellation and that a synthetic `abort` event leaves a pending read
    unaffected.”

The validation, lease, short-read, and close-while-pending cases need no
`AbortSignal` and can close first. The unit records that half separately so
the open half is visible.


Step 5 units
------------

Step 5 reads: “Implement all eight trusted runtime extensions.” Each
extension gets “a declaration or private compiler operation, a generated
boundary, and a focused native probe”, and the step ends with “Test the
actual generated adapters through the composed runtime.”

### F5-00: capability registry

 -  Scope: a `RuntimeInput` field that registers leases, arenas, tables,
    hooks, and record shapes for named trusted entries, validated like FFI
    declarations, hashed into the archive key, and compared in every
    prepared-runtime check. New boundary: the registry record.
 -  Exists today: adapters and the string module are authorized per entry
    URL, and their mapping reaches the key through a digest written into the
    generated unit.
 -  Owns: *packages/compiler/src/ffi-capabilities.ts* and
    *packages/cli/tests/ffi-capabilities.test.ts*. It edits the shared
    registration files once.
 -  Needs: F4-01, F4-02.
 -  Probe: a fixture runtime registers one capability of each kind. For each
    of a changed table layout, a changed hook site, and a changed lease
    width, a second preparation is rejected before any link request.
 -  Negative tests: a capability whose trusted entry is not registered, two
    capabilities with one identity, a hook site outside the closed site
    list, and a registration mutated between preparation and build.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `archive`.
 -  Done when: *Trusted runtime extensions*, “Apply the same authentication
    to reverse entries and native table registrations as to imports of
    private bindings”, and “Change a registered target or layout in a
    fixture and verify that the earlier preparation is rejected before
    linking.”

~~~~ ts
export type FfiCapability =
  | { readonly kind: "lease"; readonly width: 8 | 16 | 32 | 64 }
  | { readonly kind: "arena"; readonly records: readonly FfiRecordLayout[] }
  | { readonly kind: "table"; readonly table: FfiTableLayout }
  | { readonly kind: "hook"; readonly site: FfiHookSite }
  | { readonly kind: "record"; readonly shape: FfiValueRecordShape };

export interface RegisteredFfiCapability {
  readonly id: string;
  readonly capability: FfiCapability;
  readonly trustedEntries: readonly string[];
}
~~~~

### F5-01: scratch lease (`ffi-scratch-buffer`)

 -  Scope: one exclusive, per-agent lease of native storage with a declared
    element width, a capacity checked for overflow, and a written prefix.
    The compiled body reads and writes by checked index and may pass a range
    to an adapter. New boundary: `oseo:private/lease` and a context field.
 -  Exists today: the string builder shows the pattern. It is
    activation-owned native storage that the generated body releases on
    every exit. The work-area allocator supplies counted allocation.
 -  Owns: *packages/runtime-c/native/runtime\_ffi\_lease.c*,
    *runtime\_private\_lease.h*,
    *packages/compiler/src/private-modules/lease.ts*,
    *packages/backend-c/src/ffi/lease.ts*, and
    *tests/runtime-ffi-lease.test.ts*.
 -  Needs: F5-00, F4-04.
 -  Probe: an entry fills a lease, passes it to a bundled provider as an
    `inout` range, and reads back only the prefix the provider reported.
 -  Negative tests: an empty lease; the maximum capacity; a capacity whose
    byte size overflows; a read beyond the written prefix; a use after
    release; a second lease while one is held; one lease passed as two
    writable ranges; a write of a value that is not a Number; and release
    after a throw, after allocation failure, and after a tail call.
    Allocation failure must report the same `OSEO2001` failure as any other
    work-area allocation.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `property`,
    `archive`.
 -  Done when: *Native working storage and tables*, “Reject overlapping use
    of an exclusive lease and release the lease on every outcome.”

### F5-02: work arena (`ffi-work-arena`)

 -  Scope: a scoped arena of typed growable arrays and declared records,
    with bounded growth, checked access, and publication of a finished
    artifact through an F4-07 handle. The bridge owns layout, publication,
    and release. New boundary: `oseo:private/arena`.
 -  Exists today: the RegExp compiler grows its instruction, register, and
    set arrays through the work-area allocator and builds an
    `OseoRegExpProgram` in `oseo_internal_regexp_program_build()`.
 -  Owns: *packages/runtime-c/native/runtime\_ffi\_arena.c*,
    *runtime\_private\_arena.h*,
    *packages/compiler/src/private-modules/arena.ts*, and
    *tests/runtime-ffi-arena.test.ts*.
 -  Needs: F5-00, F4-07.
 -  Probe: an entry builds a two-array artifact and publishes it; a native
    reader walks the published artifact.
 -  Negative tests: a failure at each allocation attempt, with the attempt
    count equal to a C control that performs the same growth; growth past
    the bound; access after publication; a second publication; and a failed
    publication, which must release every array.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `archive`.
 -  Done when: *Native working storage and tables*, “Charge the same
    deterministic native allocation-attempt budget as the C control”, and
    “Publish a complete program through a typed handle, or release its
    storage on failure.”

### F5-03: BigInt limb view (`ffi-bigint-limb-view`)

 -  Scope: a rooted, read-only view of a BigInt's magnitude limbs, a result
    written to an F5-01 lease of 32-bit elements, and native validation,
    normalization, and publication of that result. New boundary:
    `oseo:private/bigint`.
 -  Exists today: a BigInt stores `uint32_t limbs[]`. The magnitude helpers
    are file-local in *runtime\_bigint.c*.
 -  Owns: *packages/compiler/src/private-modules/bigint.ts*,
    *runtime\_private\_bigint.h*, a marked section of *runtime\_bigint.c*,
    and *tests/runtime-ffi-limbs.test.ts*.
 -  Needs: F5-00, F5-01.
 -  Probe: covered by F5-11. This unit's own test reads every limb of a
    multi-limb value under forced collection and publishes a copy.
 -  Negative tests: a non-BigInt; an index at and past the limb count; a
    view used after publication; a result with leading zero limbs, which
    the bridge normalizes; a zero magnitude with a negative sign; and a
    result past the BigInt size limit, which must throw the same
    `RangeError` as the C path.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `archive`.
 -  Done when: *Native working storage and tables*, “Give the consumer a
    separate writable native scratch lease and validate the result before
    native normalization and publication.”

A product of two 32-bit limbs can exceed the safe integer range. The first
attempt should split limbs into 16-bit halves in ordinary Number arithmetic,
which needs no new lowering. A compiler primitive for a wide multiply is
separate work and is measured only if the halves fail a cost limit.

### F5-04: static table view (`ffi-static-table-view`)

 -  Scope: register a native read-only table as a scalar array or a record
    array, generate static assertions for its field widths, offsets, and
    alignment, and read it by checked index. New boundary:
    `oseo:private/table`.
 -  Exists today: *runtime\_unicode\_tables.h* defines `static const` tables
    that only *runtime\_string.c* includes. *tools/unicode-tables.ts*
    generates them, and `check:unicode-tables` verifies the bytes.
 -  Owns: *packages/compiler/src/private-modules/table.ts*, the accessor
    section of *runtime\_string.c*, the assertion output of
    *tools/unicode-tables.ts*, and *tests/runtime-ffi-table.test.ts*.
 -  Needs: F5-00.
 -  Probe: covered by F5-12. This unit's own test reads the first, last,
    and one middle record of one table and compares them with the native
    reader.
 -  Negative tests: an index at the table length; a field outside the
    record; a registered layout that disagrees with the header, which fails
    when the runtime compiles; and any write, which has no intrinsic.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `sanitizer`, `archive`.
 -  Done when: *Native working storage and tables*, “Verify field widths,
    offsets, alignment, and layout at build time”, and “Check the index
    before reading and return scalars with the correct target
    representation.”

The tables are `static` in a header, so a second translation unit that
included it would get a second copy. The accessors therefore live beside the
native consumers. The extension inventory also notes that constant data
emitted by the compiler would make this capability unnecessary; the plan
still requires it, so the unit builds it and records that alternative.

### F5-05: C string span (`ffi-cstring-span`)

 -  Scope: pass a lease or `Uint8Array` range as `const char *` after
    verifying a NUL inside the bound or writing one into reserved capacity,
    with a declared encoding, and convert a `char **` end pointer into an
    offset. The adapter is the only native code added.
 -  Exists today: `string_number()` in *runtime\_primitive.c* copies the
    text, rejects an embedded NUL, calls `strtod()` with an end pointer, and
    ignores `errno`.
 -  Owns: *packages/parser-babel/src/ffi/cstring.ts*,
    *packages/backend-c/src/ffi/cstring.ts*,
    *tests/runtime-ffi-cstring.test.ts*, and *tests/fixtures/ffi-cstring/*.
 -  Needs: F5-01, F4-05.
 -  Probe: `strtod()` from the system C provider parses a decimal from a
    lease and reports where it stopped.
 -  Negative tests: no terminator in the bound; an empty span; a byte
    outside the declared encoding; a bundled provider that returns an end
    pointer before the start or beyond the bound, each a fatal adapter
    diagnostic; and a run with `LC_ALL` set to a locale whose decimal point
    is a comma, which must still parse `.` because the runtime never calls
    `setlocale()`.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `provenance`, `archive`.
 -  Done when: *C strings and fixed formats*, “Verify an in-range NUL
    terminator or write one into reserved capacity”, and “Test missing
    terminators, empty spans, out-of-range results, and the locale used by
    decimal conversion.”

### F5-06: constant format (`ffi-constant-format`)

 -  Scope: call an approved formatter with a format literal fixed in the
    declaration. The generator checks the conversions against the declared
    arguments after default promotions, bounds the precision, and exposes
    only the written prefix. The admitted conversions are those the decimal
    probe uses.
 -  Exists today: *runtime\_primitive.c* calls `snprintf()` with `"%.*g"`,
    `"%.17g"`, `"%.*e"`, and `"e%+ld"` into 64-byte buffers.
 -  Owns: *packages/parser-babel/src/ffi/format.ts*,
    *packages/backend-c/src/ffi/format.ts*,
    *tests/runtime-ffi-format.test.ts*, and *tests/fixtures/ffi-format/*.
 -  Needs: F5-01, F4-04.
 -  Probe: `snprintf()` from the system C provider formats a `double` with a
    precision argument into a lease.
 -  Negative tests: a conversion outside the admitted list, including `%n`
    and `%s`; an argument count or type that disagrees with the format; a
    precision outside its bounds; a capacity too small, reported as
    truncation; and a bundled provider that returns a negative value,
    reported separately. The first three fail when the declaration is read.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `sanitizer`, `provenance`, `archive`.
 -  Done when: *C strings and fixed formats*, “Test that format and argument
    mismatches fail before probing the provider”, and “Treat negative
    results and truncation separately.”

~~~~ ts
// @oseo-ffi-version 2
// @oseo-ffi-include "stdio.h"

// @oseo-ffi snprintf
// @oseo-ffi-format "%.*g" (int in 0..17, double)
// @oseo-ffi-abi (out lease u8[capacity], size_t, format) -> written int
export function formatShortest(
  output: Lease,
  capacity: number,
  precision: number,
  value: number,
): number;
~~~~

### F5-07: entry hook (`ffi-entry-hook`)

 -  Scope: a generated reverse adapter for one registered native call site.
    It checks that the call runs on the owning agent's mutator thread and
    outside collection, passes declared leases, roots managed inputs, and
    validates a closed status and length on return. New boundary: a
    registered hook site and its adapter.
 -  Exists today: a handwritten component can call an
    `oseo_private_entry_*` wrapper, which charges its actual frame. Both
    recorded attempts to use that edge at a public built-in hit a resource
    limit: the wrapper frame for
    [`Math.atan2()`](../atan2-ts-candidate/README.md), and 1,268 slots for
    the URI Encode entry. The shipped scan avoided the call by inlining
    generated statements.
 -  Owns: *packages/backend-c/src/ffi/hook.ts*,
    *packages/runtime-c/native/runtime\_ffi\_hook.c*, and
    *tests/runtime-ffi-hook.test.ts*.
 -  Needs: F5-00, F5-01.
 -  Probe: a native driver registers one site and calls it with a lease when
    no frame slots are active and when the active frame slots are at their
    limit, at call depths 254 to 256,
    and with collection forced during a reentrant call from the entry.
 -  Negative tests: a call from another thread; a call during collection; a
    status outside the closed set; a reported length above the lease; a
    throw from the entry, which must unwind the lease and roots; failed
    root preparation; and a native interior pointer used after the call
    without being reacquired, which the adapter's shape must make
    impossible.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `stack`,
    `archive`.
 -  Done when: *Reverse entries and managed values*, “A hook runs
    synchronously on that agent's mutator thread”, and “Verify reverse
    entries at the active frame and call-depth limits, at matched conversion
    callbacks, and under forced collection during reentry.”

The `stack` lane is the risk. The unit freezes its limits from the C control
before it measures, and a hook that fails them is recorded as a deferral
with the measured prefix, as the URI record did.

### F5-08: rooted value records (`ffi-rooted-value-records`)

 -  Scope: a bounded record of rooted values with declared keys, values, and
    callable handles, bound to its owner, realm, agent, and scope. Typed
    reads return values without exposing a slot address. New boundary:
    `oseo:private/record`.
 -  Exists today: root frames are linked arrays of slots that generated code
    registers. `oseo_initialize_instance_elements()` in
    *runtime\_function.c* walks raw class element arrays.
 -  Owns: *packages/runtime-c/native/runtime\_ffi\_record.c*,
    *runtime\_private\_record.h*,
    *packages/compiler/src/private-modules/record.ts*, and
    *tests/runtime-ffi-record.test.ts*.
 -  Needs: F5-07, F4-08.
 -  Probe: covered by F5-13. This unit's own test passes a three-slot
    record through a hook and reads each slot under forced collection.
 -  Negative tests: a read after the scope exits; a read from another
    owner, realm, or agent; an index outside the record; a slot of the
    wrong declared kind; and a thrown value, whose identity must survive
    the reentrant call.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `stack`,
    `archive`.
 -  Done when: *Reverse entries and managed values*, “Reject use outside
    the scope or from a different owner before reading the record.”

### F5-09: decimal conversion probe

 -  Scope: a private fixture that parses and formats a Number through a
    hook, a lease, the C string span, and the constant format, and compares
    with the C functions in *runtime\_primitive.c*. It replaces nothing in
    the default runtime.
 -  Exists today: `string_number()` and `oseo_internal_number_text()` with
    their round-trip search.
 -  Owns: *tests/ffi-probes/decimal/* and
    *tests/runtime-ffi-decimal-probe.test.ts*.
 -  Needs: F5-05, F5-06, F5-07.
 -  Probe: round trips over the boundary set: signed zero, the subnormal
    limits, the largest finite value, 17-digit cases, and halfway cases at
    each precision from 1 to 17.
 -  Negative tests: an embedded NUL, text with trailing garbage, a hook
    reached recursively from its own conversion, and a format truncation.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl` (link only, so the musl formatter has no execution
    evidence here), `gc-forced`, `sanitizer`, `stack`, `property`,
    `provenance`, `archive`.
 -  Done when: *Pilot and rollout* step 5, “Use a decimal conversion probe
    for the fixed format, C string span, scratch lease, and reverse entry”,
    and *C strings and fixed formats*, “Compare decimal round trips, signed
    zero, and rounding at the limits on each admitted provider.”

### F5-10: bounded RegExp probe

 -  Scope: a private fixture that compiles a small pattern subset into an
    arena and publishes a program that the native matcher runs.
 -  Exists today: the compiler in *runtime\_regexp\_matcher.c* and the probe
    tooling under *tools/regexp-probes/*.
 -  Owns: *tests/ffi-probes/regexp/* and
    *tests/runtime-ffi-regexp-probe.test.ts*.
 -  Needs: F5-02.
 -  Probe: programs for literals, classes, alternation, and one bounded
    repeat match the same inputs as the C compiler's programs.
 -  Negative tests: an allocation failure at each attempt, with equal
    attempt counts; and a pattern at each of the instruction, step,
    register, and backtracking limits and one past it.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `property`,
    `archive`.
 -  Done when: *Pilot and rollout* step 5, “Exercise the work arena and
    program output in a bounded RegExp probe”, and *Native working storage
    and tables*, “Verify each failure point and preserve the instruction,
    step, register, and backtracking limits.”

### F5-11: BigInt arithmetic probe

 -  Scope: a private fixture that adds and multiplies magnitudes through
    the limb view and a lease.
 -  Exists today: `add_magnitude()` and `multiply_magnitude()` in
    *runtime\_bigint.c*.
 -  Owns: *tests/ffi-probes/bigint/* and
    *tests/runtime-ffi-bigint-probe.test.ts*.
 -  Needs: F5-03.
 -  Probe: generated operand pairs up to a bounded limb count match the
    host's BigInt results, and the generated unit references no runtime
    BigInt arithmetic symbol.
 -  Negative tests: a result at and past the size limit, a zero operand,
    and operands of unequal length.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `property`,
    `archive`.
 -  Done when: *Native working storage and tables*, “Qualify at least one
    exact limb operation without using the BigInt operator it replaces.”

### F5-12: Unicode lookup probe

 -  Scope: a private fixture that maps code points through one case table
    from TypeScript while the native case conversion reads the same table.
 -  Exists today: `unicode_mapping_find()` and three sibling lookups in
    *runtime\_string.c*.
 -  Owns: *tests/ffi-probes/unicode/* and
    *tests/runtime-ffi-unicode-probe.test.ts*.
 -  Needs: F5-04.
 -  Probe: every mapped code point of the table, and its neighbors, agree
    with the native lookup. The linked executable defines the table once.
 -  Negative tests: a code point above U+10FFFF and a lookup in a table the
    entry did not register.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `sanitizer`, `archive`.
 -  Done when: *Native working storage and tables*, “Use a Unicode lookup
    probe to show that the native and TypeScript consumers can share a
    single table without copying it into the managed heap.”

### F5-13: reentrant value probe

 -  Scope: a private fixture in which native code passes a record of field
    keys and initializer functions to a TypeScript helper, which calls each
    initializer in order and hands the results back for native field
    insertion.
 -  Exists today: `oseo_initialize_instance_elements()`.
 -  Owns: *tests/ffi-probes/reentrant/* and
    *tests/runtime-ffi-reentrant-probe.test.ts*.
 -  Needs: F5-08.
 -  Probe: initialization order, receiver, and realm match the C function
    for a class with fields, private fields, and methods, with collection
    forced inside an initializer that itself constructs the class.
 -  Negative tests: an initializer that throws, whose value must arrive
    with its identity; a failed root preparation; and a record handle kept
    past the call.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `alloc-fail`, `stack`,
    `archive`.
 -  Done when: *Pilot and rollout* step 5, “rooted values in a reentrant
    native-to-TypeScript call”, and *Reverse entries and managed values*,
    “A probe can exercise class initialization order through a helper with
    native field insertion.”


Units for steps 6 to 8
----------------------

### F6-01: native input snapshot and link inputs

 -  Scope: one verified snapshot of the SDK or sysroot, headers, link
    inputs, and deployment dependencies for a build, taken before any C
    tool runs and used for both compile and link. The toolchain adapters
    accept link inputs from it. New boundary: `NativeBuildInput` link
    inputs.
 -  Exists today: the Zig adapter passes no library or sysroot option. The
    host C adapter links `-lm` and `-lpthread`. Archive reuse relies on the
    toolchain's identity and watched paths, and *PLAN-RUNTIME-MIGRATION.md*
    notes that an edit inside an unchanged SDK tree can escape those checks.
 -  Owns: *packages/toolchain-zig/src/index.ts*,
    *packages/toolchain-host-cc/src/index.ts*, their tests, and a new
    *packages/cli/src/native-inputs.ts*.
 -  Needs: F4-02.
 -  Probe: a build that links one bundled static archive records every
    input digest, and a second build from the same snapshot reproduces the
    link line.
 -  Negative tests: a missing archive; an archive whose digest changed
    between compile and link; an input outside the approved list; a
    toolchain whose reported target differs from the selected one; and a
    host library path supplied through the environment.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `provenance`, `archive`.
 -  Done when: *Pilot and rollout* step 6, “Match the toolchain to the
    selected target and reject missing or unapproved inputs before running C
    tools”, and “Compile and link from the same verified snapshot.”

### F6-02: symbol provenance and collision checks

 -  Scope: move the provenance checks that the tests perform with `nm`,
    loader tracing, and an ELF symbol reader into product code, and reject
    an archive that defines a symbol the runtime or the target's system
    libraries also define.
 -  Exists today: *tests/runtime-internal-ffi.test.ts* and
    *tests/helpers/elf-symbols.ts* check `memcmp` on three targets.
    *packages/runtime-c/tests/symbols.test.ts* holds the runtime's reviewed
    symbol list.
 -  Owns: *packages/cli/src/native-symbols.ts* and
    *tests/ffi-symbol-provenance.test.ts*.
 -  Needs: F6-01.
 -  Probe: for each admitted provider kind, the build reports the library
    or archive that supplied each bound symbol.
 -  Negative tests: an archive that defines `oseo_collect`, one that
    defines `malloc`, one that defines the bound symbol twice, and a symbol
    the system resolves to a provider other than the recorded one.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `provenance`.
 -  Done when: *Pilot and rollout* step 6, “Check archives for symbols that
    can collide with the runtime or the target's system libraries.”

### F6-03: root-project registration and user adapters

 -  Scope: an opt-in by which a root project registers its own
    *.ffi.d.ts* files, a trust list limited to the root project's modules,
    and adapters for user bindings. The preview admits the pilot descriptors
    and the step 4 synchronous descriptors; handles, completion, and the
    trusted extensions stay internal. New boundary: the first user-facing
    FFI surface and its diagnostics.
 -  Exists today: `runNativeCli()` accepts a runtime “from a trusted
    composer, and no command-line option selects one”. A user import of a
    registered entry is refused with `OSEO3001`.
 -  Owns: a new *packages/cli/src/user-ffi.ts*, the option in
    *packages/cli/src/options.ts*, *docs/using/ffi.md*, and
    *tests/user-ffi-root.test.ts*.
 -  Needs: F4-05, F6-01, `G-USER-ADAPTER`. [*PLAN-CLI.md*](../../../PLAN-CLI.md)
    records the experimental opt-in `--ffi FILE`.
 -  Probe: a root project binds a function from a bundled static archive
    and calls it from two of its own modules.
 -  Negative tests: a declaration outside the root project; a real module
    at the virtual identity; a dependency that imports the binding; a
    dynamic `import()` of the virtual module; the binding used as a value;
    and a build without the opt-in.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `gc-forced`, `sanitizer`, `provenance`, `archive`.
 -  Done when: the *Status* sentence, “The same declarations and call
    semantics are intended for user-authored bindings”, holds for the root
    project, and *Pilot call contract*, “Runtime checks come from the ABI
    directive and apply to typed and untyped callers alike”, is tested from
    user code.

I recommend compiling user adapters as a second generated unit against the
staged runtime headers of the exact ABI. `--emit-c` then keeps one user
translation unit and prints the adapter unit as a separate named file. A
public accessor ABI would freeze buffer and handle layouts before step 8.

### F6-04: supported combinations and deployment requirements

 -  Scope: the published matrix of target, toolchain, provider kind, and
    link kind, with the deployment dependency each combination adds, taken
    from the evidence of F4-02, F6-01, and F6-02. A provider that one of
    the two step 4 probes admitted joins the matrix when that probe closes.
 -  Exists today: [ADR 0014](../../adr/0014-native-target-support.md) and
    *docs/runtime-support-surface.md*.
 -  Owns: the matrix section of *docs/using/ffi.md* and
    *docs/evidence/ffi-rollout/COMBINATIONS.md*.
 -  Needs: F6-02.
 -  Probe: each published row links to the evidence file that passed it.
 -  Negative tests: a combination outside the matrix is refused before a C
    tool runs, with a diagnostic that names the missing row.
 -  Lanes: `exec-linux`, `exec-macos`, `cross-musl`, `provenance`.
 -  Done when: *Pilot and rollout* step 6, “Publish the supported build and
    runtime combinations and deployment requirements before opening the
    opt-in root-project preview”, and “Record the SDK or sysroot, headers,
    link inputs, and deployment dependencies.”

### F6-05: open the root-project preview

 -  Scope: enable the opt-in in released builds, add the changelog fragment
    and user documentation, and run the contribution gates.
 -  Exists today: nothing user-facing.
 -  Owns: a fragment under *changes.d/* and the preview notice in
    *docs/using/ffi.md*.
 -  Needs: F6-03, F6-04, `G-STAGE1`.
 -  Probe: the installed npm CLI and the offline Linux SEA each build and
    run the F6-03 project, as the URI Encode adoption did for its scan.
 -  Negative tests: the same project on a combination outside the matrix.
 -  Lanes: every lane of F6-03, plus the repository check, test, and
    extended property gates.
 -  Done when: *Pilot and rollout* step 3, “A qualifying built-in must
    exercise a generated adapter before either preview opens”, is satisfied
    by a recorded first-stage qualification.

### F7-01: package declaration entry point and locked identity

 -  Scope: how an installed package names its declaration files, and the
    identity of a resolved package instance that an approval binds to.
 -  Exists today: nothing. The resolver is relative-only.
 -  Owns: *packages/host/src/package-ffi.ts* and
    *tests/user-ffi-package.test.ts*, after *PLAN-PKG.md* settles both
    definitions.
 -  Needs: F6-03, `G-PKG`.
 -  Probe: a fixture tree with one package installed at two paths resolves
    each instance's declaration to a distinct identity.
 -  Negative tests: a declaration reached only through a `types` condition;
    a package whose manifest names a file outside the package; and two
    instances with equal name, version, and content, which must not merge.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`.
 -  Done when: *Pilot and rollout* step 7, “Extend the preview to installed
    packages once *PLAN-PKG.md* provides entry points and locked package
    identities”, and “A package can declare a binding.”

A candidate identity is the instance's real path together with its manifest
digest and the digests of the declaration and native inputs it contributes.
*PLAN-PKG.md* already records the first two in its resolution trace.

### F7-02: approval record

 -  Scope: a file in the root project that approves a resolved instance,
    binding, target, provider, link kind, and native inputs, with the rules
    for renewal.
 -  Exists today: nothing.
 -  Owns: *packages/cli/src/ffi-approval.ts*, the format section of
    *docs/using/ffi.md*, and *packages/cli/tests/ffi-approval.test.ts*.
 -  Needs: F7-01, F6-01.
 -  Probe: an approved package builds; each single-field change to the
    approved tuple stops the build with a diagnostic that names the field.
 -  Negative tests: changed package content, a changed provider, a changed
    link kind, an SDK update outside the allowed version range, an SDK
    update inside the range whose symbol version changed, and an approval
    copied from another instance of the same package.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `provenance`.
 -  Done when: *Pilot and rollout* step 7, “The root project approves the
    resolved instance, binding, target, provider, link kind, and native
    inputs”, and “An SDK update can reuse the approval within its allowed
    version range when the link symbol, symbol version, and provider stay
    the same.”

### F7-03: graph enforcement

 -  Scope: apply the approval check to every value edge that reaches a
    package binding, including re-exports and transitive imports, and refuse
    any path that passes through `import()`.
 -  Exists today: `createFfiModuleLoader()` checks the trusted importer on
    every edge, including an alias and a module already in the graph. The
    [static-specifier import design](../../static-specifier-import-design.md)
    turns a literal `import()` into a graph edge that this unit must still
    refuse.
 -  Owns: *packages/compiler/src/ffi-approval-graph.ts* and
    *packages/compiler/tests/ffi-approval-graph.test.ts*.
 -  Needs: F7-02.
 -  Probe: a graph with a wrapper package between the root and the binding
    builds only when the wrapper's instance is approved.
 -  Negative tests: `import type` of a binding with no approval, which must
    build and grant nothing; a re-export through an unapproved package; a
    literal `import()` of a wrapper; and a namespace import used
    dynamically.
 -  Lanes: `host-node`, `host-deno`, `property`.
 -  Done when: *Pilot and rollout* step 7, “Apply approval checks to
    transitive value imports and re-exports”, and “Reject dynamic paths to
    user bindings during the preview, including paths through a wrapper.”

### F7-04: open the installed-package preview

 -  Scope: publish any added combinations, the package author's guide, and
    the changelog fragment.
 -  Exists today: nothing.
 -  Owns: a fragment under *changes.d/* and the package section of
    *docs/using/ffi.md*.
 -  Needs: F7-03, F6-05.
 -  Probe: a fresh consumer project installs a packaged binding with pnpm
    and with npm, approves it, and runs it.
 -  Negative tests: the same project without an approval.
 -  Lanes: every lane of F7-01 to F7-03, plus the repository gates.
 -  Done when: *Pilot and rollout* step 7, “Publish any additional
    combinations or deployment requirements before opening this preview.”

### F8-01: format freeze

 -  Scope: a specification of the declaration grammar, the registration
    record, and the approval record, with a version policy, written from
    what the previews and probes used. Descriptors that no probe exercised
    are removed before the freeze.
 -  Exists today: the version 1 grammar in *PLAN-FFI.md*.
 -  Owns: *docs/ffi-format.md* and an architecture decision record.
 -  Needs: F6-05, F7-04, F4-10, F4-11, F5-09 to F5-13.
 -  Probe: every fixture declaration in the tree parses under the frozen
    grammar, and a corpus of version 1 files parses unchanged.
 -  Negative tests: each construct the specification excludes has a fixture
    that fails with the documented diagnostic.
 -  Lanes: `host-node`, `host-deno`, `property`.
 -  Done when: *Pilot and rollout* step 8, “Stabilize the declaration and
    registration formats after both previews, the runtime probes, and the
    trusted extensions pass.”

### F8-02: compatibility, packaging, and recovery

 -  Scope: tests that a build survives a compiler upgrade with the same
    declarations, that a packaged binding works outside the repository, and
    that each failure state has a documented way back.
 -  Exists today: stale preparation rejection and the revert test of the
    URI Encode adoption.
 -  Owns: *tests/ffi-stability.test.ts* and the recovery section of
    *docs/using/ffi.md*.
 -  Needs: F8-01.
 -  Probe: the fresh consumer project of F7-04, built with the packed
    release artifacts.
 -  Negative tests: an approval for one version presented for another
    installed instance; a stale approval after a provider change; a
    corrupted native input snapshot; a relocated cache; and a declaration
    of a later format version, which must fail with a version diagnostic.
 -  Lanes: `host-node`, `host-deno`, `exec-linux`, `exec-macos`,
    `cross-musl`, `archive`, `provenance`.
 -  Done when: *Pilot and rollout* step 8, “Prove compatibility, packaging,
    and recovery”, and “Test packaged bindings in a fresh consumer project
    and verify that approving one version of a package grants no approval
    to a different installed instance.”

### F8-03: stage closure record

 -  Scope: audit each unit's evidence file against its lanes, list what
    stayed open, refresh the runtime inventory's feature legend, and record
    the result in *PLAN-RUNTIME-MIGRATION.md*.
 -  Exists today: the inventory under
    *docs/evidence/runtime-migration-inventory/*.
 -  Owns: *docs/evidence/ffi-rollout/CLOSURE.md*.
 -  Needs: F8-02.
 -  Probe: `mise run check`, `mise run test`, and
    `mise run test:property:extended` on the closing tree, scheduled by the
    coordinator.
 -  Negative tests: none of its own.
 -  Lanes: every lane, by reference.
 -  Done when: *Pilot and rollout*, “Record that result in the runtime
    migration work plan before starting Type 3 migrations.”


Reserved identifiers
--------------------

[*Runtime components*](../../runtime-components.md) currently ends its
reservations at builtin code range index 31, intrinsic slots 281 to 312,
and heap kinds 42 to 45, all held by the process unit of ADR 0038. The
runtime ABI version is `m5-161`. F4-00 records the following block before
any other unit branches. Other worktrees of the migration, and M6 work,
must not take these values.

| Identifier                | Reserved for this stage                                                                                                              | First user            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| Heap kinds                | 46 for the native resource handle; 47 to 49 held for the rooted record and operation objects if they need a kind                     | F4-07                 |
| Builtin code range        | Index 32 (256 IDs) for handle close and completion delivery functions                                                                | F4-07, F4-09          |
| Intrinsic slots           | 313 to 328, used only if a probe needs a realm-owned prototype                                                                       | F4-10                 |
| Well-known symbols        | None                                                                                                                                 |                       |
| Property blocks           | None; the units use ordinary objects with their own property vectors                                                                 |                       |
| Private intrinsic modules | `oseo:private/realm`, `oseo:private/lease`, `oseo:private/arena`, `oseo:private/bigint`, `oseo:private/table`, `oseo:private/record` | F4-08, F5-01 to F5-08 |
| Runtime symbol prefixes   | `oseo_internal_ffi_` for runtime helpers and `oseo_ffi_completion_` for the one function another thread may call                     | F4-07, F4-09          |
| Generated adapter names   | `oseo_ffi_<abi>_m<module>_b<binding>` stays; reverse adapters take `oseo_ffi_<abi>_h<hook>`                                          | F5-07                 |
| Private entry symbols     | `oseo_private_entry_ffi_<unit>_*`, one prefix per unit                                                                               | every probe           |
| Diagnostic codes          | A block after `OSEO3001` for user-facing FFI refusals                                                                                | F6-03                 |
| Property seed blocks      | One 256-seed block per new property file, from `0x6000b200`                                                                          | F4-03                 |
| Architecture decisions    | The next free ADR numbers for the completion model and the format freeze                                                             | F4-09, F8-01          |

The runtime ABI version is not reserved ahead. A unit that changes a
runtime asset takes the next `m5-N` when it merges, as described below.


Shared files and serialization rules
------------------------------------

| File                                                                                                                           | Units that edit it                                   | Rule                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| *packages/runtime-c/src/index.ts* (`abiVersion`, asset list)                                                                   | F4-06 to F4-09, F5-01 to F5-04, F5-07, F5-08         | The coordinator fixes the merge order before a wave starts. A unit rebases and takes the next ABI number as its last change before merging. Assets are appended in merge order.               |
| *packages/runtime-c/native/runtime\_internal.h*, *oseo\_runtime.h*                                                             | The same units                                       | Each unit adds one contiguous block under its own comment header and touches no other line. Heap kind values come from the reservation table, never from the next free number at branch time. |
| *packages/runtime-c/native/runtime\_memory.c*                                                                                  | F4-07, and F5-08 only if it takes a heap kind        | F4-07 lands first and adds the sweep and trace cases; a later unit adds its case below.                                                                                                       |
| *packages/runtime-c/native/runtime\_event\_loop.c*, *runtime\_promise.c*                                                       | F4-09 only                                           | Single owner. No other unit in this stage edits them.                                                                                                                                         |
| *packages/runtime-c/native/runtime\_string.c*                                                                                  | F4-06 (private string section), F5-04 (accessors)    | Different sections; F4-06 merges first.                                                                                                                                                       |
| *packages/runtime-c/tests/symbols.test.ts*                                                                                     | Every unit that adds a runtime asset or symbol       | One list entry per unit, in asset order; resolve a conflict by keeping both entries.                                                                                                          |
| *packages/compiler/src/internal-ffi.ts* (`FfiParameter`, `FfiBinding`)                                                         | F4-03 to F4-07, F5-01, F5-05, F5-06                  | One union member per unit, in unit order. The emitter and parser logic live in the unit's own files after F4-00.                                                                              |
| *packages/parser-babel/src/ffi/table.ts*, *packages/backend-c/src/ffi/adapter.ts*                                              | The same units                                       | One import and one table line per unit, in unit order. Only F4-00 and F4-02 edit the adapter frame.                                                                                           |
| *packages/compiler/src/private-intrinsics.ts* (module table)                                                                   | F4-06, F4-08, F5-01 to F5-04, F5-08                  | One table line per unit after F4-01. The definition is in the unit's own file under *private-modules/*.                                                                                       |
| *packages/compiler/src/module-compile.ts*, *modules.ts*, *hir.ts*, *mir.ts*, *hir-build.ts*, *packages/backend-c/src/index.ts* | F4-01 only                                           | F4-01 makes these read the module table. A later unit that finds it must edit one of them reports that to the coordinator first, because it means the table is incomplete.                    |
| *packages/compiler/src/native.ts*                                                                                              | F4-02, F5-00, F6-01                                  | Serial in that order; each edits a different interface.                                                                                                                                       |
| *packages/cli/src/private-runtime.ts*                                                                                          | F4-01, F4-02, F5-00                                  | Serial in that order. F6-03 adds a new file and does not edit this one.                                                                                                                       |
| *packages/cli/src/index.ts* (prepared-runtime checks)                                                                          | F4-01, F5-00, F6-01, F6-03                           | Serial in that order.                                                                                                                                                                         |
| *packages/compiler/src/index.ts*, *packages/backend-c/src/index.ts* (exports)                                                  | Any unit that adds a public export                   | One export line per unit; keep both on conflict.                                                                                                                                              |
| *mise.toml* (`test:deno`)                                                                                                      | Every unit with a composed native test               | One command line per unit, appended. `test:sanitizer:runtime` needs no edit when the test file is named _tests/runtime-\*.test.ts_.                                                           |
| *tests/property-seeds.yaml*, *tools/native-shard-costs.ts*, *tools/node-shard-costs.ts*                                        | Every unit with a property file or a slow test       | The seed block comes from the reservation; weights are added with the test, as the contribution rules require.                                                                                |
| *tools/check-native-host-guards.ts*                                                                                            | A unit that adds a native test helper                | One helper name per unit, with the guarded and unguarded examples in *tests/native-host-guards.test.ts*.                                                                                      |
| *docs/runtime-components.md*, *docs/runtime-support-surface.md*                                                                | Every unit that adds a runtime asset or a C template | F4-00 writes the reservation. Each later unit adds one ownership bullet for its component and no other text.                                                                                  |
| *PLAN-FFI.md*, *PLAN-RUNTIME-MIGRATION.md*, *PLAN-CRYPTO.md*, *PLAN-NIO.md*                                                    | F4-09 to F4-11, F6-05, F7-04, F8-03                  | A unit edits only the paragraph that records its own result. Status paragraphs are rewritten by F8-03 alone.                                                                                  |
| *docs/using/ffi.md*, *changes.d/*                                                                                              | F6-03 to F8-02                                       | Serial by step; these units do not run in parallel with each other.                                                                                                                           |

A wave holds at most three units that change runtime assets, and the
coordinator fixes their merge order before the wave starts. Three is
workable only because each such unit adds its own translation unit or edits
one marked section of an existing one.


Recommended order
-----------------

Each wave has at most four worktrees. A unit enters a wave only when its
prerequisites have merged. F4-10 and F4-11 are not placed: they start when
their gates open, in whichever wave has a free worktree.

| Wave | Worktrees                  | Runtime assets changed by | Notes                                                                                                 |
| ---- | -------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| 0    | F4-00, F4-01               | None                      | Preparation. Both must leave archive keys and generated bytes unchanged.                              |
| 1    | F4-02, F4-03, F4-04, F4-08 | F4-08                     | F4-08 is first on the path to the completion contract. F4-03 joins the column if it adds a helper.    |
| 2    | F4-05, F4-06, F5-00, F6-01 | F4-06                     | F6-01 is early because it depends only on the inventory and its toolchain files have no other editor. |
| 3    | F4-07, F4-09, F5-01, F6-02 | F4-07, F5-01, F4-09       | Merge in the order listed. F4-09 merges into the default runtime only after `G-NIO`.                  |
| 4    | F5-04, F5-05, F5-06, F5-07 | F5-04, F5-07              | The parts of the decimal probe land together.                                                         |
| 5    | F5-02, F5-03, F5-08, F5-09 | F5-02, F5-03, F5-08       | Merge in the order listed.                                                                            |
| 6    | F5-10, F5-11, F5-12, F5-13 | None                      | The remaining probes are fixtures and change no default runtime asset.                                |
| 7    | F6-03, F6-04               | None                      | F6-03 waits for `G-USER-ADAPTER`.                                                                     |
| 8    | F6-05                      | None                      | Waits for `G-STAGE1`.                                                                                 |
| 9    | F7-01, then F7-02, F7-03   | None                      | Waits for `G-PKG`. Serial, because each consumes the previous unit's record format.                   |
| 10   | F7-04, F8-01, F8-02, F8-03 | None                      | Serial.                                                                                               |

Waves 0 to 6 depend on no outside gate except the default-runtime landing
of F4-09. If the gates stay closed, work on steps 4 and 5 can proceed, but
F4-09 cannot land in the default runtime, the two real-provider probes stay
open, and the stage stops before F6-05.


Throwaway experiments
---------------------

One experiment ran outside the repository tree, in a session scratch
directory, with the repository's Zig 0.17.1. It compiled one C file that
selects `snprintf`, `strtod`, `pread`, and `frexp` through the pilot's
single-association `_Generic` form and asserts that `off_t` and `size_t` are
64 bits wide.

~~~~ sh
for target in x86_64-linux-gnu aarch64-linux-musl aarch64-macos; do
  mise exec -- zig cc -std=c11 -Wall -Wextra -Werror -pedantic \
    -target "$target" -c generic.c -o "generic-$target.o"
done
mise exec -- zig cc -std=c11 -target x86_64-linux-gnu generic.c -o generic -lm
./generic
~~~~

 -  With no feature-test macro, the `x86_64-linux-gnu` compile failed with
    “use of undeclared identifier ‘pread’”. The other two targets compiled.
 -  With `_POSIX_C_SOURCE` defined as `200809L` before the includes, all
    three targets compiled, and the Linux executable exited with status 0
    after formatting `0.1` with `"%.*g"` at precision 17, parsing it back
    with an end pointer at the terminator, and splitting it with `frexp()`.
 -  The single-association selection accepts the variadic `snprintf` and
    the `restrict`-qualified prototypes of all three C libraries when the
    expected type omits `restrict`.
 -  A file that includes `openssl/evp.h` does not compile for
    `x86_64-linux-gnu` under Zig, although the host has that header in
    */usr/include/*. Zig's sysroot does not see it. The host has shared
    GnuTLS and Nettle libraries and no development headers for either.

These are compile and behavior observations on a shared workstation. They
are not timings and not decision evidence for a provider.

No repository test suite was run for this document, because it changes no
code. `mise run check` passed for the committed file.


Plan defects found
------------------

 -  The stage can deadlock. Step 8 stabilizes “after both previews”. Step
    3 says a built-in must qualify through a generated adapter “before
    either preview opens”, and *PLAN-RUNTIME-MIGRATION.md* allows the first
    stage to close with every candidate deferred. In that outcome no rule
    lets the FFI stage close, and Type 3 migration cannot begin. The plans
    should say what happens then.
 -  Step 7 depends on “entry points and locked package identities” from
    *PLAN-PKG.md*. That plan defines neither and says it does not parse
    lockfiles.
 -  Step 4 requires the positioned-read probe now. *PLAN-NIO.md* defers
    every file probe until an M7 consumer names its operations, and its
    operation and completion model is not frozen.
 -  The step 4 probes use `AbortSignal`, abort algorithms, `abort` events,
    `OperationError`, and a crypto task source. All belong to M6, which
    *PLAN-FFI.md* names only for public availability.
 -  *Web Crypto digest* describes “the OpenSSL path”. *PLAN-CRYPTO.md*
    plans GnuTLS with Nettle first on `linux-x86_64-gnu`, with OpenSSL as
    the fallback, and system frameworks on `macos-aarch64`. No provider is
    admitted, so “a real provider on supported execution hosts” has no
    referent yet.
 -  The asynchronous sketch assumes a TypeScript wrapper that returns a
    promise and keeps state. The private entry form refuses asynchronous
    functions, nested functions, and globals. Step 4 lists no compiler
    prerequisite for this; the plan mentions compiler and runtime work only
    for reverse entries in step 5.
 -  The plan does not say where a user binding's adapter is compiled or how
    `--emit-c` presents it. Today's adapter needs a private runtime header.
 -  The version 1 grammar is described as “proposed” in *Pilot signature
    notation* although the parser implements it.
 -  *ROADMAP.md* does not mention the FFI plan or the runtime migration
    plan.
