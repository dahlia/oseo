C runtime componentization evidence
===================================

Sanitizer evidence (2026-09-17): historical Zig 0.16.0 runs did not
provide ASan coverage. The separate Linux host C sanitizer lane now verifies
instrumentation; its measured scope is recorded in the
[activity audit](sanitizer-activity.md). This does not retroactively validate
earlier gates or establish macOS ASan coverage. Zig address self-checks remain
TODOs.


Status
------

This document is the durable record of the completed C runtime
componentization delivered by the retired *PLAN-RCR.md* plan. The
baseline section below is the comparison point taken before the first
extraction; the ownership section records the completed component layout
and is the reference for where new runtime work lands. The baseline is
not a promise of byte-identical object files; it exists so that behavior,
symbol, and size differences introduced by the migration remain
explainable.


Preview process ownership
-------------------------

The program input and exit unit of ADR 0038 reserves builtin code range
index 31 (256 IDs), intrinsic slots 281–312, and heap kinds 42–45.
*runtime\_process.c* owns argument and environment snapshots, the initial
realm's `process` object, the `node:process` and `node:fs` export values,
standard input and output, and exit status. It uses existing ordinary
objects and their traced property vectors. Slots 281–292 are used; no new
heap kind is used. Slots 293–312 and heap kinds 42–45 remain reserved.

The `process`, environment, `stdout`, `stderr`, and `fs` objects each own
their initial property vector. There is no global property-number allocation.
This unit adds no well-known symbol. The compiler owns builtin graph
nodes and live export cells, and the CLI owns arguments after `--`.


FFI rollout reservations
------------------------

The private FFI rollout reserves the identifiers below for steps 4–8.
The unit IDs refer to the
[*FFI rollout work graph*](./evidence/ffi-rollout/WORK-GRAPH.md#reserved-identifiers).
These reservations leave the ABI at `m5-161`. A unit that changes runtime
assets takes the next ABI version when it merges.

| Identifier                | Reserved for this stage                                                                                                                                        | First user                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Heap kinds                | 46 for the native resource handle; 47 to 49 held for the rooted record and operation objects if they need a kind                                               | F4-07                        |
| Builtin code range        | Index 32 (256 IDs) for handle close and completion delivery functions                                                                                          | F4-07, F4-09                 |
| Intrinsic slots           | 313 to 328, used only if a probe needs a realm-owned prototype                                                                                                 | F4-10                        |
| Well-known symbols        | None                                                                                                                                                           |                              |
| Property blocks           | None; the units use ordinary objects with their own property vectors                                                                                           |                              |
| Private intrinsic modules | `oseo:private/realm`, `oseo:private/lease`, `oseo:private/arena`, `oseo:private/bigint`, `oseo:private/table`, `oseo:private/record`, `oseo:private/operation` | F4-08, F5-01 to F5-08, F4-09 |
| Runtime symbol prefixes   | `oseo_internal_ffi_` for runtime helpers and `oseo_ffi_completion_` for the functions another thread may call                                                  | F4-07, F4-09                 |
| Generated adapter names   | `oseo_ffi_<abi>_m<module>_b<binding>` stays; reverse adapters take `oseo_ffi_<abi>_h<hook>`                                                                    | F5-07                        |
| Private entry symbols     | `oseo_private_entry_ffi_<unit>_*`, one prefix per unit                                                                                                         | every probe                  |
| Diagnostic codes          | A block after `OSEO3001` for user-facing FFI refusals                                                                                                          | F6-03                        |
| Property seed blocks      | One 256-seed block per new property file, from `0x6000b200`                                                                                                    | F4-03                        |
| Architecture decisions    | The next free ADR numbers for the completion model and the format freeze                                                                                       | F4-09, F8-01                 |

The private runtime units own these parts:

 -  *packages/compiler/src/ffi-inventory.ts* selects private FFI headers,
    prototypes, typedefs, and providers for each target.
    *packages/backend-c/src/ffi/adapter.ts* emits the selected feature-test
    macros before the first include.
 -  *packages/cli/src/user-ffi.ts* checks root registrations, importer
    authority, and provider symbols. User adapters compile against the staged
    runtime headers in a separate archive. They add no public accessor ABI.
 -  *packages/backend-c/src/ffi/scalars.ts* owns generated integer carrier
    checks and target width assertions. It uses the existing BigInt runtime
    helpers and adds no runtime assets or identifiers.
 -  The table accessor section of *runtime\_string.c* publishes the native
    Unicode arrays through *runtime\_unicode\_table\_views.h*.
    *packages/backend-c/src/ffi/static-table.ts* emits checked readers and
    layout assertions for each entry's grants. The String runtime owns the
    storage.
 -  The private realm section of *runtime\_realm.c* owns the helpers that
    *runtime\_private\_realm.h* declares for trusted generated entries. They
    throw an intrinsic error of the running realm and create, resolve, or
    reject a promise of that realm. Promise steps stay with
    *runtime\_promise.c*. No heap kind, code ID, or intrinsic slot is used.
 -  *packages/backend-c/src/ffi/bytes.ts* owns borrowed byte ranges of an
    `ArrayBuffer` or a `Uint8Array` with an `in`, `out`, or `inout` access
    mode. The template owns the storage checks, the view bound, and the
    overlap check between ranges of one call. It compares buffer objects and
    offsets, and it takes the data address in the provider call's argument
    list, after the adapter's last check and safepoint.
 -  *packages/backend-c/src/ffi/outputs.ts* owns scalar output storage,
    status and reported length checks, and construction of the result array.
    The borrow ends when the provider returns. The adapter roots the array
    and each converted element across subsequent allocations.
 -  *packages/compiler/src/ffi-capabilities.ts* owns the record, validation,
    and canonical form of `RuntimeInput.ffiCapabilities`. It adds no runtime
    assets or identifiers; a unit that implements a capability registers data
    and owns its own native side.
 -  The private limb view section of *runtime\_bigint.c* roots immutable
    BigInt operands and publishes normalized results from a separate scratch
    lease. *runtime\_private\_bigint.h* declares the scoped entry boundary.
 -  *runtime\_ffi\_lease.c* owns the exclusive scratch lease, the root for
    its token, and the initialized prefix. *runtime\_private\_lease.h*
    declares the activation that a generated entry releases on exit.
    *packages/backend-c/src/ffi/lease.ts* checks each borrow and the
    provider's reported count. The scratch region holds no managed values.
 -  *packages/backend-c/src/ffi/cstring.ts* checks ASCII input, terminators,
    and the end pointer before releasing the borrow and returning an offset.
 -  *packages/backend-c/src/ffi/format.ts* checks precision and capacity,
    supplies the promoted arguments and publishes the verified byte count.
 -  *runtime\_ffi\_arena.c* checks growth and field access for the record
    arrays in *runtime\_private\_arena.h*. A registered owner validates the
    finished artifact and takes its arrays. The arena releases the rest.
 -  *runtime\_ffi\_handle.c* owns heap kind 46, the handle's `close()` in
    builtin code range 32, and the context's cleanup queue. The collector
    appends the resource of an unreachable handle to that queue and never
    calls a release function. *packages/backend-c/src/ffi/handles.ts* owns
    the resource type records, handle arguments, and the transfer of an
    owning result or output slot.
 -  *runtime\_ffi\_hook.c* owns reverse entries: the thread and collection
    checks, the adapter's frame charge and roots, and the closed statuses.
    *packages/backend-c/src/ffi/hook.ts* emits one adapter and one named
    site constant for each registered contract. *runtime\_ffi\_lease.c*
    keeps the lender's half of an adopted lease.
 -  *runtime\_ffi\_record.c* owns rooted value records: the root frame that
    holds the slots, the scope token, and the typed reads. A record uses no
    heap kind, code ID, or intrinsic slot.
    *packages/backend-c/src/ffi/record.ts* emits the layout that binds a record
    to its one trusted entry, and *runtime\_private\_record.h* declares the
    view that the entry releases on exit.
 -  *runtime\_ffi\_completion.c* owns native operations: the table of a
    context, the tokens, the completion queue that any thread posts to, the
    delivery task, the cancel request, and teardown. The event loop, the
    collector, and context teardown reach it only through the hooks in
    *runtime\_internal.h*. The mark of an owned promise and its reserved
    reaction jobs stay with *runtime\_promise.c*.
    *runtime\_ffi\_completion.h* is what a bridge includes, and
    *runtime\_private\_operation.h* declares the offer behind the private
    module `oseo:private/operation`, which this unit added to the
    reservation. An operation uses no heap kind, code ID, or intrinsic slot.
 -  *tests/ffi-probes/digest/* owns the private SHA-256 bridge, its provider
    context, and the worker's input and result. It uses the existing handle
    and completion contracts and adds no default asset or identifier.
 -  *packages/cli/src/native-symbols.ts* checks the names that a provider
    archive defines against the runtime archive, generated names, and the
    target's system libraries. It then reports which providers the linker chose
    for linked symbols. It reserves the `oseo_` prefix and `main` in provider
    archives, and it adds no runtime assets or identifiers.
 -  *packages/cli/src/native-combinations.ts* lists the target, toolchain
    adapter, provider kind, and link kind of every build that may have
    native inputs, and refuses any other before a tool runs. It adds no
    runtime assets or identifiers.


Component ownership after extraction
------------------------------------

The runtime input lists fifty-nine reviewed assets in this order:
*oseo\_runtime.h*, *runtime\_internal.h*,
*runtime\_private\_string.h*, *runtime\_uri\_scan.generated.h*,
*runtime\_unicode\_tables.h*, *runtime\_private\_realm.h*,
*runtime\_private\_lease.h*,
*runtime\_core.c*,
*runtime\_memory.c*, *runtime\_process.c*, *runtime\_binding.c*,
*runtime\_string.c*, *runtime\_string\_match.c*, *runtime\_object.c*,
*runtime\_property.c*, *runtime\_descriptor.c*, *runtime\_array.c*,
*runtime\_object\_builtin.c*, *runtime\_number.c*, *runtime\_boolean.c*,
*runtime\_array\_buffer.c*, *runtime\_set.c*, *runtime\_typed\_array.c*,
*runtime\_weak\_collection.c*, *runtime\_disposal.c*, *runtime\_arguments.c*,
*runtime\_enumeration.c*, *runtime\_function.c*, *runtime\_error.c*,
*runtime\_symbol.c*, *runtime\_iterator.c*, *runtime\_generator.c*,
*runtime\_async\_generator.c*, *runtime\_bigint.c*, *runtime\_primitive.c*,
*runtime\_promise.c*, *runtime\_module.c*, *runtime\_event\_loop.c*,
*runtime\_clock.c*, *runtime\_clock\_posix.c*, *runtime\_map.c*,
*runtime\_bigint\_object.c*, *runtime\_data\_view.c*, *runtime\_date.c*,
*runtime\_regexp.c*, *runtime\_regexp\_matcher.c*, *runtime\_regexp\_symbol.c*,
and *runtime\_math.c*, *runtime\_uri.c*, *runtime\_reflect.c*,
*runtime\_proxy.c*, *runtime\_json.c*, *runtime\_atomics.c*,
*runtime\_agent.c*, *runtime\_realm.c*, *runtime\_ffi\_lease.c*,
*runtime\_private\_table.h*, *runtime\_unicode\_table\_views.h*, and
*runtime\_ffi\_handle.c*. The M5 named-error-intrinsics unit added
*runtime\_error.c* as the first post-componentization component, and the
symbol, iterator-protocol, generator, asynchronous-generator, BigInt,
string-prototype-match-and-split, map-intrinsic, BigInt-intrinsic, DataView,
RegExp-intrinsic, RegExp-prototype-and-exec, Math-namespace,
RegExp-symbol-methods, URI-handling-functions, Boolean-intrinsic,
Reflect-namespace, Proxy-exotic-object, Date-family, JSON-parse, Set-intrinsic,
TypedArray-constructor, single-agent Atomics, weak-collections, agent-cluster,
and cross-realm units each added one component the same way. The M5b
preparation unit then split the original *runtime\_object.c* into the eight
object-family components listed above, so the standard built-in objects can be
authored in parallel lanes instead of competing for one translation unit; that
split moved code and promoted eleven file-local helpers to the internal header
without changing behavior. Every addition follows the same ownership, include,
and one-definition rules. No catch-all *runtime.c* remains, and no temporary
forwarding helper was needed at any point in the migration. Each source
compiles as its own translation unit and is archived in exactly this order. The
symbols test in *packages/runtime-c/tests/symbols.test.ts* enforces the
reviewed list, the include boundaries, and the one-definition rule on every
change.

A runtime provider may also register private TypeScript entries. The CLI
compiles each one into a generated unit before it assembles the archive, then
archives that unit after the reviewed assets in registration order. The default
runtime registers none, so the reviewed list above is still the whole default
archive. A generated unit owns one external `oseo_private_entry_*` symbol and
file-static code. It includes *oseo\_runtime.h* and, when it calls a private
string intrinsic, *runtime\_private\_string.h*.
The handwritten component that calls it declares that symbol at the call site
and owns the call boundary. See
[step 2 of the runtime migration plan](../PLAN-RUNTIME-MIGRATION.md#work-plan)
for the admitted entry shape.

The runtime currently collects at forced safepoints and context teardown.
The [production checkpoint](../PLAN-GC.md#production-mark-and-sweep-checkpoint)
will charge work buffers as well as managed storage. Charging a buffer
does not make its allocation a safepoint.

In *runtime\_string.c*, `allocate_string()` looks up strings of up to 32
UTF-16 code units even when the caller forbids insertion. The weak table
drops dead strings during collection. The
[interning study](../PLAN-PERF.md#string-interning-s1) must account separately
for its entries, hashes and index. In *runtime\_bigint.c*,
`arithmetic_result()` frees temporary limbs after `publish_bigint()` copies
them. The [reuse study](../PLAN-GC.md#ownership-and-storage-reuse) compares
direct construction first.

Ownership follows the plan's target layout:

 -  *runtime\_core.c*: results, context lifecycle, diagnostics, call limits,
    frames, root-stack operations, and immediate value constructors;
 -  *runtime\_memory.c*: GC-managed heap allocation, the unmanaged work-area
    allocator that shares its deterministic allocation-attempt counter without
    collecting, publication, strong and ephemeron tracing, weak-edge clearing,
    finalization-record scheduling, collection, and destruction;
    [*PLAN-GC.md*](../PLAN-GC.md) owns the planned policy, accounting, slot,
    descriptor, and collector evolution boundaries;
 -  *runtime\_binding.c*: environments, binding cells including the hidden
    cells that report an unresolvable global reference, module namespaces, and
    the realm's global this value with its own `globalThis` property;
 -  *runtime\_string.c*: string values and the string half of a property key:
    allocation, content equality, ASCII name matching, canonical array-index
    recognition, and the own properties a String exotic object exposes. It also
    provides the `String` constructor, %String.prototype%, the `fromCharCode`,
    `fromCodePoint`, and `raw` statics, the prototype case conversions, locale
    case forms, trimming methods, Unicode normalization, and deterministic
    locale comparison, together with the Annex B `substr`, the thirteen HTML
    methods and their shared CreateHTML, and the `trimLeft` and `trimRight`
    aliases. *runtime\_unicode\_tables.h* is its generated,
    package-private view of the pinned Unicode data.
    *runtime\_private\_string.h* declares its UTF-16 length and code-unit
    readers and builder for trusted generated entries. The handwritten string
    operations share the builder layout and work-area growth path. Each
    generated entry owns its scratch buffer, which needs no runtime
    identifiers or traced fields. For a private `utf16[count]` binding,
    *packages/backend-c/src/ffi/utf16.ts* borrows a read-only prefix of the
    rooted String. The adapter takes the address after every check and
    allocation. The callee may read only the supplied number of units, may
    not reenter the runtime, and must discard the address before returning.
    The borrow is valid only for the synchronous call, with no safepoint
    between acquiring the address and releasing it;
 -  *runtime\_string\_match.c*: the `String.prototype` `match`, `matchAll`,
    `search`, `split`, `replace`, and `replaceAll` well-known-symbol dispatch,
    the RegExpCreate and Invoke tail that `match`, `matchAll`, and `search`
    take when the operand carries no method, the code-unit fallbacks the
    specification gives `split`, `replace`, and `replaceAll`, the RegExp String
    iterator record and its prototype, and the GetSubstitution replacement
    template every replacement path shares;
 -  *runtime\_object.c*: ordinary object creation and layout, the property
    vector and its growth, own-property lookup and removal, cell-backed
    property recognition, shape identifiers and the generated-code property
    caches, object coercibility checks, and `[[SetPrototypeOf]]`;
 -  *runtime\_property.c*: the generic property access paths, meaning `[[Get]]`
    and `[[Set]]` with their `super` forms and `HasOwnProperty`;
 -  *runtime\_descriptor.c*: `[[GetOwnProperty]]`, `[[DefineOwnProperty]]` for
    data and accessor descriptors, `[[Delete]]`, the `SameValue` comparison
    `ValidateAndApplyPropertyDescriptor` performs, and the scan-free append an
    exotic object filling a freshly created, empty receiver with pairwise
    distinct keys uses in its place;
 -  *runtime\_array.c*: array exotic behavior, meaning array creation, the
    `length` own property and its truncation rules, canonical index keys,
    monotonic literal and spread accumulation, frozen template objects, and the
    realm-owned `%Array.prototype%` methods;
 -  *runtime\_object\_builtin.c*: the `Object` built-ins and the own-key
    operations they share with object rest and spread, meaning
    `ToPropertyDescriptor` field reads, `CopyDataProperties`, own-key ordering,
    and the `Object.create`, `Object.defineProperty`,
    `Object.defineProperties`, `Object.getOwnPropertyDescriptor`,
    `Object.keys`, and `Object.setPrototypeOf` entry points, and the Annex B
    `__proto__` accessor and four legacy accessor methods of
    `%Object.prototype%`;
 -  *runtime\_number.c*: the `Number` constructor, branded wrapper state,
    numeric constants, predicate statics, parser statics, the standard global
    constructor property, the global `isFinite`, `isNaN`, `parseFloat`, and
    `parseInt` function properties of 19.2, and the `%Number.prototype%`
    formatting methods `toString`, `toFixed`, `toExponential`, `toPrecision`,
    `toLocaleString`, and `valueOf`, including the exact bignum arithmetic
    their rounding and radix conversion share. The `parseFloat` and `parseInt`
    function properties are the same function objects as the Number statics,
    and the `isFinite` and `isNaN` function properties convert their operand
    with `ToNumber` first;
 -  *runtime\_boolean.c*: the `Boolean` constructor, branded wrapper
    construction, the false-valued `%Boolean.prototype%`, its `constructor`
    link, its branded `toString` and `valueOf` methods, and the standard global
    constructor property;
 -  *runtime\_array\_buffer.c*: the `ArrayBuffer` and `SharedArrayBuffer`
    constructors, the Data Block or Shared Data Block one buffer owns,
    `isView`, both `Symbol.species` accessors, the `byteLength`, `detached`,
    `maxByteLength`, `resizable`, and `growable` accessors, the shared brand
    every prototype member checks, and `resize`, `grow`, `slice`, `transfer`,
    and `transferToFixedLength`;
 -  *runtime\_atomics.c*: the `Atomics` namespace object, integer-view
    validation and revalidation, the read-modify-write functions over raw
    element bits, `compareExchange`, `isLockFree`, the suspending `wait`, and
    the realm-owned WaiterList store that `waitAsync` fills and `notify` and
    waiter timeout jobs drain, or the cluster's store when the realm is one
    agent of a multi-agent cluster;
 -  *runtime\_agent.c*: agent clusters, the POSIX threads their agents run on,
    the turn that lets exactly one agent evaluate at a time, the cluster
    WaiterList, broadcasts, reports, cluster liveness and stall detection, the
    ahead-of-time agent program table and its source matching, and the test262
    host object `$262` with its `agent` functions;
 -  *runtime\_realm.c*: realm records beyond the initial realm, the
    running-realm scope a call enters and leaves, GetFunctionRealm, the
    realm-dependent defaults of GetPrototypeFromConstructor and of an ordinary
    [[Construct]] receiver, the `%eval%` intrinsic that reports the ADR 0016
    boundary, and the test262 host's `createRealm` and `global`;
 -  *runtime\_regexp.c*: the `RegExp` constructor, `IsRegExp`,
    `OrdinaryCreateFromConstructor` allocation, `lastIndex`, dynamic pattern
    and flag validation, immutable matcher artifact, `Symbol.species`, built-in
    execution and its match result object, `exec`, `test`, `toString`, the
    `source` and `flags` accessors, the eight individual flag accessors, the
    ahead-of-time literal entry point with the realm-local artifact cache its
    descriptors key, and the program reuse that lets a copy of a branded RegExp
    borrow its ahead-of-time program when the parse flags agree;
 -  *runtime\_regexp\_matcher.c*: the generic matcher, meaning the pattern
    compiler that lowers one validated pattern into an owned instruction
    program over a register file and the executor that runs that program with
    an explicit backtrack stack and undo trail; it owns the runtime's choice
    order, capture visibility, assertion and lookaround behavior, backreference
    resolution, quantifier priority, empty-progress failure, UTF-16 and
    code-point traversal, ignore-case closure, the RegExpIdentifierName decoder
    the validator shares, and the reviewed instruction, register, step,
    backtrack, and trail boundaries;
 -  *runtime\_regexp\_symbol.c*: the five `RegExp.prototype` well-known symbol
    methods of 22.2.6 and the `RegExp.escape` static of 22.2.5, meaning their
    receiver requirement, their `flags`, `lastIndex`, `constructor`, and
    `Symbol.species` reads, the `SpeciesConstructor` and `Construct` steps
    `@@matchAll` and `@@split` take, `AdvanceStringIndex`, the replacement list
    `@@replace` collects before it builds, and `EncodeForRegExpEscape`. It
    executes only through `RegExpExec`, so an overridden `exec` is observed,
    and it owns no pattern grammar, matcher, or String entry point of its own;
 -  *runtime\_math.c*: the `Math` namespace object, its eight value properties,
    its `Symbol.toStringTag`, the thirty-six function properties of 21.3.2, and
    the realm's `Math.random` draw, whose xorshift128+ state *runtime\_core.c*
    seeds from the realm's initialization ordinal. It owns no numeric
    conversion of its own: `ToNumber`, `ToUint32`, and Number::exponentiate
    stay with *runtime\_primitive.c*. The results of `Math.round()`,
    `Math.sign()`, `Math.clz32()`, and `Math.imul()` come from
    `runtime_math_scalar.generated.h`, produced from the runtime's TypeScript
    bodies;
 -  *runtime\_uri.c*: the four URI handling functions of 19.2.6, the Encode and
    Decode operations they share, the unescaped and preserved ASCII sets that
    separate the two pairs, the UTF-8 transformation both directions run, and
    the `URIError` every malformed operand raises. It also owns the Annex B
    `escape` and `unescape` of B.2.1, which escape one code unit at a time
    and never throw after their conversion. It owns no string
    representation of its own: `ToString`, the growable UTF-16 builder, and
    string allocation stay with *runtime\_primitive.c* and *runtime\_string.c*;
    Encode includes `runtime_uri_scan.generated.h`, produced from the
    runtime's TypeScript scan. The caller keeps the input root and builder.
    The generated scan uses the existing span append and `URIError` factory;
 -  *runtime\_reflect.c*: the `Reflect` namespace object of 28.1 and its
    thirteen function properties, each of which requires an object target and
    reports the internal method's own result rather than the language error the
    matching `Object` static raises. It owns no property semantics of its own:
    OrdinaryOwnPropertyKeys and ToPropertyDescriptor stay with
    *runtime\_object\_builtin.c*, ValidateAndApplyPropertyDescriptor and
    `[[Delete]]` with *runtime\_descriptor.c*, `[[Get]]` and `[[Set]]` with
    *runtime\_property.c*, `[[SetPrototypeOf]]` with *runtime\_object.c*, and
    CreateListFromArrayLike with *runtime\_function.c*;
 -  *runtime\_proxy.c*: the `Proxy` constructor, `Proxy.revocable`, the
    revocation closure, and the thirteen Proxy exotic internal methods. It
    calls the handler's trap when present, delegates to the target otherwise,
    and enforces the target invariants for prototypes, extensibility,
    descriptors, property results, own keys, calls, and construction;
 -  *runtime\_json.c*: the `JSON` namespace object and `JSON.parse`, including
    the JSON lexical grammar over UTF-16 input, number conversion, ordinary
    Array and object construction, malformed-text `SyntaxError`, and the
    post-order reviver walk over Array indices and snapshot enumerable own
    string keys. It owns no dynamic-source entry point: ToString remains in
    *runtime\_primitive.c*, ordinary property operations remain in the object
    components, and the parsed text is data rather than JavaScript source;
 -  *runtime\_set.c*: the `Set` constructor, insertion-ordered element storage,
    SameValueZero lookup, the core prototype methods, the seven composition
    methods over GetSetRecord, and the live `%SetIteratorPrototype%` cursor;
 -  *runtime\_typed\_array.c*: `%TypedArray%`, the twelve concrete constructor
    and prototype pairs, construction from lengths, buffers, iterables,
    array-like objects, and typed arrays, element conversion, the
    backing-buffer view record, the integer-indexed element operations the
    generic property components delegate to, and the core prototype accessors
    and methods. It also provides the every, some, forEach, map, filter,
    reduce, and reduceRight iteration methods; the find, findIndex, findLast,
    findLastIndex, includes, indexOf, lastIndexOf, join, and toLocaleString
    search and join methods; and the copyWithin, fill, reverse, slice,
    toReversed, and with mutation and copying methods;
 -  *runtime\_weak\_collection.c*: the `WeakMap`, `WeakSet`, `WeakRef`, and
    `FinalizationRegistry` constructors and prototypes, CanBeHeldWeakly, the
    job-scoped KeptAlive set, and the cleanup job step that calls a registry's
    callback for each of its queued records;
 -  *runtime\_disposal.c*: `DisposableStack`, `AsyncDisposableStack`, the
    DisposeCapability record they share with `using` scopes, both forms of
    DisposeResources, and the dispose methods of `%Iterator.prototype%` and
    `%AsyncIteratorPrototype%`;
 -  *runtime\_arguments.c*: the unmapped arguments object 10.2.4 creates, the
    mapped object 10.4.4 creates from a simple parameter list, the `@@iterator`
    both shapes define, and the realm's single `%ThrowTypeError%` intrinsic
    their `callee` accessor reports;
 -  *runtime\_enumeration.c*: `EnumerateObjectProperties`, meaning the for-in
    key collection over one prototype chain and the reachability rule each step
    applies;
 -  *runtime\_function.c*: function creation, callable metadata, construction,
    and generic dispatch;
 -  *runtime\_error.c*: the named error intrinsics, their lazily created
    constructor and prototype pairs, typed runtime error creation, the shared
    `Error.prototype.toString`, and unhandled-throw rendering;
 -  *runtime\_symbol.c*: symbol values, the lazily created `Symbol` intrinsic
    and `%Symbol.prototype%` methods, the well-known symbols, the process-wide
    GlobalSymbolRegistry, and descriptive symbol text;
 -  *runtime\_iterator.c*: the synchronous iterator protocol (GetIterator,
    IteratorStep, IteratorValue, IteratorClose), the first-class array
    iterator, its realm-owned prototype methods, and the lazy iterator helpers
    with `%IteratorHelperPrototype%`;
 -  *runtime\_generator.c*: the suspended body frame both generator kinds
    share, its collector-traced root slots and saved completion records, and
    the `%GeneratorPrototype%` resumptions that drive a synchronous generator;
 -  *runtime\_async\_generator.c*: the `AsyncGeneratorRequest` queue, the
    driver that runs one request at a time, and the two reactions that resume a
    body parked on an awaited operand;
 -  *runtime\_bigint.c*: exact BigInt primitives, their limb representation,
    arithmetic and bitwise operators, comparison, and string conversion in both
    directions;
 -  *runtime\_primitive.c*: coercions including the generic `ToPrimitive`,
    arithmetic, comparison, string conversion, and console output;
 -  *runtime\_promise.c*: the `%Promise%` intrinsic and its statics, promises,
    capabilities, reactions, thenable jobs, combinators, rejection tracking,
    and job draining;
 -  *runtime\_event\_loop.c*: timer queues, task checkpoints, top-level await
    progress, and shutdown; timer delay coercion goes through the shared
    primitive conversions, and every timer wait goes through the clock
    component;
 -  *runtime\_clock.c*: the platform-neutral clock and wakeup boundary of
    [ADR 0025](./adr/0025-native-clock-and-wakeup.md), meaning adapter
    installation and selection, the realm's monotonic origin and cached
    scheduler time, millisecond deadline waits, epoch real-time reads, and
    cross-thread wakeup. It names no operating-system facility;
 -  *runtime\_clock\_posix.c*: the Linux and macOS clock adapter and its
    fallbacks, the one runtime translation unit that includes operating-system
    headers. It selects its facilities when a realm first needs a clock, links
    only the C library, and starts no thread;
 -  *runtime\_map.c*: the `%Map%` intrinsic and its statics, keyed collection
    storage with SameValueZero identity, insertion order, and in-place
    tombstone deletion, its realm-owned prototype methods, and
    `%MapIteratorPrototype%`;
 -  *runtime\_bigint\_object.c*: the callable `%BigInt%` intrinsic,
    `BigInt.asIntN` and `BigInt.asUintN`, `%BigInt.prototype%` and its
    `toString`, `toLocaleString`, and `valueOf` methods, the `thisBigIntValue`
    brand check, and the `ToBigInt` and `NumberToBigInt` conversions. It reads
    no limb: the representation stays behind the private operations
    *runtime\_bigint.c* exports;
 -  *runtime\_data\_view.c*: the `%DataView%` intrinsic, `%DataView.prototype%`
    with its `buffer`, `byteLength`, and `byteOffset` accessors, and the eleven
    `get` and eleven `set` element accessors with their `NumericToRawBytes` and
    `RawBytesToNumeric` conversions and byte-order handling. It owns no Data
    Block: it holds only its buffer's value, rereads that buffer's pointer,
    byte length, and detached state on every access, and never allocates,
    resizes, or releases a block;
 -  *runtime\_date.c*: the `%Date%` intrinsic with its call and construct
    behavior, the `now`, `parse`, and `UTC` statics, `%Date.prototype%` with
    its forty-four own methods, the Annex B `getYear` and `setYear`, and the
    `toGMTString` alias of `toUTCString`, and the time-value arithmetic of
    21.4.1, including the Date Time String Format parser and the
    `ToDateString`, `toUTCString`, and `toISOString` writers. It reads no
    host clock: the current time comes from the clock component's epoch
    real-time capability, which never takes the monotonic origin. Its
    `LocalTZA` is the constant +0 because the clock adapter has no time-zone
    capability.

The iterator protocol operations `oseo_iterator_get`, `oseo_iterator_next`, and
`oseo_iterator_close` are generated-code ABI entry points declared in
*oseo\_runtime.h*. Promise combinators share those public operations.

The `m5-131` runtime identity changes the semantics of synchronous acquisition.
`oseo_iterator_get` reads and returns the arbitrary `next` value without
requiring it to be callable, and getter errors still propagate from
acquisition. `oseo_iterator_next` calls that captured value, so its existing
generic call path owns the first-step `TypeError`. Compiler-owned iterator
records keep the iterator and captured value rooted across target suspension,
replacement of `next`, and collection. Closing before the first step does not
call `next`. The identity adds no entry point, public layout, heap kind, code
ID, or package version. Direct asynchronous iterator acquisition retains its
existing separate validation; Async-from-Sync acquisition shares the repaired
synchronous helper.

The `m5-135` runtime identity links the pinned `ID_Start` and `ID_Continue`
tables, which *runtime\_string.c* exposes to the RegExp components, so a
dynamically constructed pattern decides its group names as a literal does. No
entry point, public layout, heap kind, intrinsic slot, or code ID is added.

The `m5-136` runtime identity introduces proper tail calls.
`OSEO_STATUS_TAIL_CALL`, `oseo_tail_call`, `oseo_tail_call_derived`,
`oseo_tail_host_call`, `oseo_tail_host_call_derived`, and `oseo_call_complete`
are generated-code ABI entry points. The context gains one private pointer to
its pending tail call record, which the collector traces while a call is
pending. The trampoline in `oseo_call_function` moves each record into a root
frame of its own before the call runs, so nested calls never overwrite it, and
releases that step's frame, realm scope, call depth, and frame budget before
the next. `Function.prototype.call`, `Function.prototype.apply`,
`Reflect.apply`, and the [[Call]] of bound functions and Proxies record their
final call instead of nesting it. No heap kind, intrinsic slot, or built-in
code ID is added.

The composed `m5-137` runtime identity adds four owner-local counts of
published ephemeron tables, weak-reference records, finalization registries,
and finalization cells. Publication rejects overflow before linking a record;
consumed, queued, and unreachable records remain counted until their owner's
sweep removes them. Empty local counts skip only the corresponding weak
clearing, cleanup scheduling, and registry compaction scans. Ephemeron
fixed-point tracing remains unconditional for foreign-heap activation, and root
tracing, forced safepoints, and sweep retain their existing behavior.

The same unpublished identity completes the host-tail enum with
`OSEO_TAIL_HOST_CLEAR_TIMEOUT = 3`, preserving values 1 and 2 and every layout,
status value, and signature. Tail calls to `clearTimeout` evaluate all
arguments before releasing the caller's frame, then run the direct intrinsic as
one rooted trampoline step in the recorded realm. Missing handles become
undefined; extras are ignored after evaluation. Numeric-only cancellation and
the undefined result remain the existing host contract.

Array literal spread shares iterator get and next, then calls the
`oseo_array_append` and `oseo_array_append_hole` generated-code ABI operations
owned by *runtime\_array.c*. The append operations preserve monotonic own
indexed-property accumulation and keep allocation policy outside the backend.

Call and constructor argument spread share iterator get and next without
iterator close, then use the `oseo_argument_list_create`,
`oseo_argument_list_append`, and `oseo_argument_list_view` ABI operations owned
by *runtime\_function.c*. The GC-traced private list keeps dynamic invocation
arguments rooted without exposing a JavaScript object or moving process
execution into the backend.

Array binding declarations reuse iterator get, next, and close without adding a
runtime ABI entry point. Generated control flow owns the per-pattern done state
and conditional cleanup, and rest targets reuse array append.

Function rest parameters reuse array creation and append without changing the
generic function call ABI. Generated code copies the unbound suffix while the
caller retains the argument vector and the function environment roots the fresh
array.

Object binding declarations use the `oseo_require_object_coercible`
generated-code ABI operation owned by *runtime\_object.c*, followed by the
existing property-key conversion and property-read operations. The compiler
owns recursive target initialization and default selection.

Property deletion uses the separate `oseo_require_delete_object_coercible`
operation after key-expression evaluation and before property-key conversion.
The separate entry point keeps the delete-specific nullish error while
preserving object-binding diagnostics.

Catch binding patterns reuse the same iterator, coercibility, property-read,
array-append, and object-rest operations after generated code captures the
pending thrown value. They add no runtime ABI entry point; compiler-owned
cleanup regions route a pattern failure around the catch body and through an
enclosing `finally`.

Synchronous `for-of` declaration patterns add no runtime ABI entry point. They
initialize or write the same compiler-owned binding leaves, while nested array
patterns close before the existing outer `for-of` cleanup resumes.

Assignment-pattern heads reuse the existing-target path without a new runtime
operation. Checked identifier and member writes retain the same
inner-before-outer iterator cleanup.

Standalone destructuring assignment adds no runtime ABI entry point. It writes
existing identifier cells through the declaration paths and preserves the
original right-hand result. Array patterns retain conditional iterator close,
while object patterns retain coercibility, property-read, and rest-copy
operations.

Compound assignment adds no runtime ABI entry point. Generated code retains one
checked binding read or one object and converted property key, then reuses the
existing binary, property-read, and checked write operations.

Logical forms branch before the right operand and write, so their short path
introduces no hidden runtime call.

Update expressions add no runtime ABI entry point. Generated code reuses Number
coercion, arithmetic, property-key conversion, property reads, and checked
binding or property writes. A member step retains one raw key value and invokes
the existing coercibility check before converting separately for its read and
write.

Regular expression literals add one generated-code ABI entry point,
`oseo_regexp_literal`, owned by *runtime\_regexp.c*. Its argument is an
`OseoRegExpLiteral` descriptor of generated data: the written pattern and flag
text, the normalized flag mask, and the compiled matcher program the build
produced. The matcher program's instruction, set, repetition, capture, name,
and canonicalization layout is declared in *oseo\_runtime.h* because the build
writes it. The entry point parses and compiles nothing; it takes the realm's
one immutable artifact for that descriptor, from a realm-local table addressed
by the descriptor's own address, and returns a fresh RegExp object over it
whose own `lastIndex` starts at zero. The table reserves the slot through the
work-area allocator before the artifact exists, so the allocation-attempt sweep
covers its growth and the insertion afterwards cannot fail.

Whether an artifact owns its program keeps the collector from freeing generated
data. An artifact built from a dynamic pattern owns its program and releases
it; an artifact over a literal descriptor borrows one.

### Internal helpers

Two hundred and twelve helpers cross a
translation-unit boundary. Each uses
the `oseo_internal_` prefix, has exactly one declaration in
*runtime\_internal.h*, and is defined in its owning unit:

| Internal helper                                     | Defined in                    |
| --------------------------------------------------- | ----------------------------- |
| `oseo_internal_promise_builtin_dispatch`            | *runtime\_promise.c*          |
| `oseo_internal_error_builtin_dispatch`              | *runtime\_error.c*            |
| `oseo_internal_symbol_builtin_dispatch`             | *runtime\_symbol.c*           |
| `oseo_internal_iterator_builtin_dispatch`           | *runtime\_iterator.c*         |
| `oseo_internal_generator_builtin_dispatch`          | *runtime\_generator.c*        |
| `oseo_internal_async_generator_builtin_dispatch`    | *runtime\_async\_generator.c* |
| `oseo_internal_array_builtin_dispatch`              | *runtime\_array.c*            |
| `oseo_internal_arguments_builtin_dispatch`          | *runtime\_arguments.c*        |
| `oseo_internal_object_builtin_dispatch`             | *runtime\_object\_builtin.c*  |
| `oseo_internal_function_builtin_dispatch`           | *runtime\_function.c*         |
| `oseo_internal_number_builtin_dispatch`             | *runtime\_number.c*           |
| `oseo_internal_number_intrinsic`                    | *runtime\_number.c*           |
| `oseo_internal_install_number_global`               | *runtime\_number.c*           |
| `oseo_internal_global_numeric_intrinsic`            | *runtime\_number.c*           |
| `oseo_internal_install_global_numeric_functions`    | *runtime\_number.c*           |
| `oseo_internal_boolean_builtin_dispatch`            | *runtime\_boolean.c*          |
| `oseo_internal_boolean_intrinsic`                   | *runtime\_boolean.c*          |
| `oseo_internal_install_boolean_global`              | *runtime\_boolean.c*          |
| `oseo_internal_math_builtin_dispatch`               | *runtime\_math.c*             |
| `oseo_internal_math_intrinsic`                      | *runtime\_math.c*             |
| `oseo_internal_install_math_global`                 | *runtime\_math.c*             |
| `oseo_internal_uri_builtin_dispatch`                | *runtime\_uri.c*              |
| `oseo_internal_uri_intrinsic`                       | *runtime\_uri.c*              |
| `oseo_internal_install_uri_global`                  | *runtime\_uri.c*              |
| `oseo_internal_reflect_builtin_dispatch`            | *runtime\_reflect.c*          |
| `oseo_internal_reflect_intrinsic`                   | *runtime\_reflect.c*          |
| `oseo_internal_install_reflect_global`              | *runtime\_reflect.c*          |
| `oseo_internal_json_builtin_dispatch`               | *runtime\_json.c*             |
| `oseo_internal_json_intrinsic`                      | *runtime\_json.c*             |
| `oseo_internal_install_json_global`                 | *runtime\_json.c*             |
| `oseo_internal_install_object_global`               | *runtime\_object\_builtin.c*  |
| `oseo_internal_allocate_heap_bytes`                 | *runtime\_memory.c*           |
| `oseo_internal_clear_heap_marks`                    | *runtime\_memory.c*           |
| `oseo_internal_ephemeron_table_create`              | *runtime\_memory.c*           |
| `oseo_internal_ephemeron_set`                       | *runtime\_memory.c*           |
| `oseo_internal_ephemeron_get`                       | *runtime\_memory.c*           |
| `oseo_internal_ephemeron_live_count`                | *runtime\_memory.c*           |
| `oseo_internal_weak_reference_create`               | *runtime\_memory.c*           |
| `oseo_internal_weak_reference_target`               | *runtime\_memory.c*           |
| `oseo_internal_finalization_registry_create`        | *runtime\_memory.c*           |
| `oseo_internal_finalization_register`               | *runtime\_memory.c*           |
| `oseo_internal_finalization_take_cleanup`           | *runtime\_memory.c*           |
| `oseo_internal_finalization_take_registry_cleanup`  | *runtime\_memory.c*           |
| `oseo_internal_ephemeron_delete`                    | *runtime\_memory.c*           |
| `oseo_internal_finalization_register_token`         | *runtime\_memory.c*           |
| `oseo_internal_finalization_unregister`             | *runtime\_memory.c*           |
| `oseo_internal_weak_collection_builtin_dispatch`    | *runtime\_weak\_collection.c* |
| `oseo_internal_weak_collection_intrinsic`           | *runtime\_weak\_collection.c* |
| `oseo_internal_install_weak_collection_globals`     | *runtime\_weak\_collection.c* |
| `oseo_internal_keep_during_job`                     | *runtime\_weak\_collection.c* |
| `oseo_internal_clear_kept_objects`                  | *runtime\_weak\_collection.c* |
| `oseo_internal_finalization_cleanup_job`            | *runtime\_weak\_collection.c* |
| `oseo_internal_error_construct`                     | *runtime\_error.c*            |
| `oseo_internal_error_prototype`                     | *runtime\_error.c*            |
| `oseo_internal_error_to_string`                     | *runtime\_error.c*            |
| `oseo_internal_throw_error`                         | *runtime\_error.c*            |
| `oseo_internal_publish_heap`                        | *runtime\_memory.c*           |
| `oseo_internal_allocate_string`                     | *runtime\_string.c*           |
| `oseo_internal_ascii_string`                        | *runtime\_string.c*           |
| `oseo_internal_string_equal`                        | *runtime\_string.c*           |
| `oseo_internal_property_key_equal`                  | *runtime\_string.c*           |
| `oseo_internal_array_index`                         | *runtime\_string.c*           |
| `oseo_internal_string_own_property`                 | *runtime\_string.c*           |
| `oseo_internal_string_data`                         | *runtime\_string.c*           |
| `oseo_internal_string_wrapper_properties`           | *runtime\_string.c*           |
| `oseo_internal_string_builtin_dispatch`             | *runtime\_string.c*           |
| `oseo_internal_string_intrinsic`                    | *runtime\_string.c*           |
| `oseo_internal_install_string_global`               | *runtime\_string.c*           |
| `oseo_internal_bigint_binary`                       | *runtime\_bigint.c*           |
| `oseo_internal_bigint_negate`                       | *runtime\_bigint.c*           |
| `oseo_internal_bigint_not`                          | *runtime\_bigint.c*           |
| `oseo_internal_bigint_string`                       | *runtime\_bigint.c*           |
| `oseo_internal_string_to_bigint`                    | *runtime\_bigint.c*           |
| `oseo_internal_bigint_compare`                      | *runtime\_bigint.c*           |
| `oseo_internal_bigint_compare_number`               | *runtime\_bigint.c*           |
| `oseo_internal_bigint_equal`                        | *runtime\_bigint.c*           |
| `oseo_internal_bigint_is_zero`                      | *runtime\_bigint.c*           |
| `oseo_internal_bigint_to_number`                    | *runtime\_bigint.c*           |
| `oseo_internal_integer_digits_to_number`            | *runtime\_bigint.c*           |
| `oseo_internal_bigint_from_integral_number`         | *runtime\_bigint.c*           |
| `oseo_internal_bigint_radix_string`                 | *runtime\_bigint.c*           |
| `oseo_internal_bigint_as_width`                     | *runtime\_bigint.c*           |
| `oseo_internal_bigint_builtin_dispatch`             | *runtime\_bigint\_object.c*   |
| `oseo_internal_to_bigint`                           | *runtime\_bigint\_object.c*   |
| `oseo_internal_bigint_intrinsic`                    | *runtime\_bigint\_object.c*   |
| `oseo_internal_install_bigint_global`               | *runtime\_bigint\_object.c*   |
| `oseo_internal_bigint_to_raw_uint64`                | *runtime\_bigint.c*           |
| `oseo_internal_bigint_from_uint64`                  | *runtime\_bigint.c*           |
| `oseo_internal_to_index`                            | *runtime\_primitive.c*        |
| `oseo_internal_data_view_builtin_dispatch`          | *runtime\_data\_view.c*       |
| `oseo_internal_data_view_intrinsic`                 | *runtime\_data\_view.c*       |
| `oseo_internal_install_data_view_global`            | *runtime\_data\_view.c*       |
| `oseo_internal_float16_bits`                        | *runtime\_data\_view.c*       |
| `oseo_internal_float16_number`                      | *runtime\_data\_view.c*       |
| `oseo_internal_date_builtin_dispatch`               | *runtime\_date.c*             |
| `oseo_internal_date_intrinsic`                      | *runtime\_date.c*             |
| `oseo_internal_install_date_global`                 | *runtime\_date.c*             |
| `oseo_internal_ordinary_to_primitive`               | *runtime\_primitive.c*        |
| `oseo_internal_is_regexp`                           | *runtime\_regexp.c*           |
| `oseo_internal_regexp_builtin_dispatch`             | *runtime\_regexp.c*           |
| `oseo_internal_regexp_intrinsic`                    | *runtime\_regexp.c*           |
| `oseo_internal_install_regexp_global`               | *runtime\_regexp.c*           |
| `oseo_internal_allocate_work_bytes`                 | *runtime\_memory.c*           |
| `oseo_internal_reallocate_work_bytes`               | *runtime\_memory.c*           |
| `oseo_internal_regexp_program_build`                | *runtime\_regexp\_matcher.c*  |
| `oseo_internal_regexp_program_release`              | *runtime\_regexp\_matcher.c*  |
| `oseo_internal_regexp_program_search`               | *runtime\_regexp\_matcher.c*  |
| `oseo_internal_own_descriptor`                      | *runtime\_descriptor.c*       |
| `oseo_internal_append_own_property`                 | *runtime\_descriptor.c*       |
| `oseo_internal_own_property_index`                  | *runtime\_object.c*           |
| `oseo_internal_remove_property`                     | *runtime\_object.c*           |
| `oseo_internal_grow_properties`                     | *runtime\_object.c*           |
| `oseo_internal_cell_backed_property`                | *runtime\_object.c*           |
| `oseo_internal_require_property_key`                | *runtime\_property.c*         |
| `oseo_internal_set_with_receiver`                   | *runtime\_property.c*         |
| `oseo_internal_set_array_length`                    | *runtime\_array.c*            |
| `oseo_internal_promise_aggregate_settle`            | *runtime\_promise.c*          |
| `oseo_internal_promise_finally_continuation_create` | *runtime\_promise.c*          |
| `oseo_internal_promise_finally_invoke`              | *runtime\_promise.c*          |
| `oseo_internal_promise_invoke_then`                 | *runtime\_promise.c*          |
| `oseo_internal_promise_create`                      | *runtime\_promise.c*          |
| `oseo_internal_async_generator_method`              | *runtime\_async\_generator.c* |
| `oseo_internal_generator_complete`                  | *runtime\_generator.c*        |
| `oseo_internal_promise_method_function`             | *runtime\_promise.c*          |
| `oseo_internal_string_is_ascii`                     | *runtime\_string.c*           |
| `oseo_internal_to_number`                           | *runtime\_primitive.c*        |
| `oseo_internal_number_exponentiate`                 | *runtime\_primitive.c*        |
| `oseo_internal_number_to_uint32`                    | *runtime\_primitive.c*        |
| `oseo_internal_to_primitive`                        | *runtime\_primitive.c*        |
| `oseo_internal_to_object`                           | *runtime\_object\_builtin.c*  |
| `oseo_internal_own_key_array`                       | *runtime\_object\_builtin.c*  |
| `oseo_internal_define_from_descriptor`              | *runtime\_object\_builtin.c*  |
| `oseo_internal_to_object_for_property`              | *runtime\_object\_builtin.c*  |
| `oseo_internal_install_primitive_wrapper_methods`   | *runtime\_object\_builtin.c*  |
| `oseo_internal_local_symbol`                        | *runtime\_symbol.c*           |
| `oseo_internal_retire_registered_symbols`           | *runtime\_symbol.c*           |
| `oseo_internal_symbol_create`                       | *runtime\_symbol.c*           |
| `oseo_internal_symbol_text`                         | *runtime\_symbol.c*           |
| `oseo_internal_symbol_name`                         | *runtime\_symbol.c*           |
| `oseo_internal_well_known_symbol`                   | *runtime\_symbol.c*           |
| `oseo_internal_generator_prototype`                 | *runtime\_generator.c*        |
| `oseo_internal_generator_function_intrinsic`        | *runtime\_generator.c*        |
| `oseo_internal_async_function_intrinsic`            | *runtime\_generator.c*        |
| `oseo_internal_generator_created`                   | *runtime\_generator.c*        |
| `oseo_internal_async_generator_prototype`           | *runtime\_generator.c*        |
| `oseo_internal_async_generator_intrinsic`           | *runtime\_generator.c*        |
| `oseo_internal_async_generator_awaited`             | *runtime\_async\_generator.c* |
| `oseo_internal_iterator_result`                     | *runtime\_iterator.c*         |
| `oseo_internal_array_values`                        | *runtime\_iterator.c*         |
| `oseo_internal_array_iterator_next`                 | *runtime\_iterator.c*         |
| `oseo_internal_iterator_key_matches`                | *runtime\_iterator.c*         |
| `oseo_internal_iterator_method`                     | *runtime\_iterator.c*         |
| `oseo_internal_iterator_helper_prototype`           | *runtime\_iterator.c*         |
| `oseo_internal_async_from_sync_fulfilled`           | *runtime\_iterator.c*         |
| `oseo_internal_async_from_sync_rejected`            | *runtime\_iterator.c*         |
| `oseo_internal_throw_type_error_function`           | *runtime\_arguments.c*        |
| `oseo_internal_object_prototype`                    | *runtime\_object\_builtin.c*  |
| `oseo_internal_intrinsic`                           | *runtime\_function.c*         |
| `oseo_internal_promise_prototype`                   | *runtime\_promise.c*          |
| `oseo_internal_promise_intrinsic`                   | *runtime\_promise.c*          |
| `oseo_internal_install_promise_global`              | *runtime\_promise.c*          |
| `oseo_internal_array_prototype`                     | *runtime\_array.c*            |
| `oseo_internal_array_iterator_prototype`            | *runtime\_iterator.c*         |
| `oseo_internal_string_iterator_prototype`           | *runtime\_iterator.c*         |
| `oseo_internal_string_iterator_create`              | *runtime\_iterator.c*         |
| `oseo_internal_string_iterator_next`                | *runtime\_iterator.c*         |
| `oseo_internal_same_value`                          | *runtime\_descriptor.c*       |
| `oseo_internal_ordinary_has_instance`               | *runtime\_function.c*         |
| `oseo_internal_array_like_list`                     | *runtime\_function.c*         |
| `oseo_internal_construct_receiver`                  | *runtime\_function.c*         |
| `oseo_internal_constructor_prototype`               | *runtime\_function.c*         |
| `oseo_internal_builtin_code_id`                     | *runtime\_function.c*         |
| `oseo_internal_array_push_function`                 | *runtime\_array.c*            |
| `oseo_internal_array_push`                          | *runtime\_array.c*            |
| `oseo_internal_value_string`                        | *runtime\_primitive.c*        |
| `oseo_internal_number_text`                         | *runtime\_primitive.c*        |
| `oseo_internal_number_shortest_digits`              | *runtime\_primitive.c*        |
| `oseo_internal_jobs_drain_until`                    | *runtime\_promise.c*          |
| `oseo_internal_jobs_reached_promise`                | *runtime\_promise.c*          |
| `oseo_internal_await_step`                          | *runtime\_event\_loop.c*      |
| `oseo_internal_clock_start`                         | *runtime\_clock.c*            |
| `oseo_internal_clock_destroy`                       | *runtime\_clock.c*            |
| `oseo_internal_clock_now`                           | *runtime\_clock.c*            |
| `oseo_internal_clock_wait_until`                    | *runtime\_clock.c*            |
| `oseo_internal_platform_clock_open`                 | *runtime\_clock\_posix.c*     |
| `oseo_internal_async_iterator_key_matches`          | *runtime\_iterator.c*         |
| `oseo_internal_validate_string_length`              | *runtime\_string.c*           |
| `oseo_internal_string_protocol_dispatch`            | *runtime\_string\_match.c*    |
| `oseo_internal_regexp_string_iterator_prototype`    | *runtime\_string\_match.c*    |
| `oseo_internal_regexp_string_iterator_create`       | *runtime\_string\_match.c*    |
| `oseo_internal_get_substitution`                    | *runtime\_string\_match.c*    |
| `oseo_internal_string_builder_append`               | *runtime\_string.c*           |
| `oseo_internal_string_builder_release`              | *runtime\_string.c*           |
| `oseo_internal_regexp_symbol_dispatch`              | *runtime\_regexp\_symbol.c*   |
| `oseo_internal_regexp_iteration_step`               | *runtime\_regexp\_symbol.c*   |
| `oseo_internal_regexp_exec`                         | *runtime\_regexp.c*           |
| `oseo_internal_regexp_create`                       | *runtime\_regexp.c*           |
| `oseo_internal_array_join_element_string`           | *runtime\_primitive.c*        |
| `oseo_internal_map_builtin_dispatch`                | *runtime\_map.c*              |
| `oseo_internal_map_prototype`                       | *runtime\_map.c*              |
| `oseo_internal_map_intrinsic`                       | *runtime\_map.c*              |
| `oseo_internal_install_map_global`                  | *runtime\_map.c*              |
| `oseo_internal_same_value_zero`                     | *runtime\_descriptor.c*       |
| `oseo_internal_array_intrinsic`                     | *runtime\_array.c*            |
| `oseo_internal_install_array_global`                | *runtime\_array.c*            |
| `oseo_internal_to_array_length`                     | *runtime\_array.c*            |
| `oseo_internal_array_buffer_builtin_dispatch`       | *runtime\_array\_buffer.c*    |
| `oseo_internal_array_buffer_intrinsic`              | *runtime\_array\_buffer.c*    |
| `oseo_internal_array_buffer_release`                | *runtime\_array\_buffer.c*    |
| `oseo_internal_install_array_buffer_global`         | *runtime\_array\_buffer.c*    |
| `oseo_internal_shared_array_buffer_intrinsic`       | *runtime\_array\_buffer.c*    |
| `oseo_internal_install_shared_array_buffer_global`  | *runtime\_array\_buffer.c*    |
| `oseo_internal_atomics_builtin_dispatch`            | *runtime\_atomics.c*          |
| `oseo_internal_atomics_intrinsic`                   | *runtime\_atomics.c*          |
| `oseo_internal_install_atomics_global`              | *runtime\_atomics.c*          |
| `oseo_internal_atomics_waiter_timeout`              | *runtime\_atomics.c*          |
| `oseo_internal_atomics_timeout_enqueue`             | *runtime\_event\_loop.c*      |
| `oseo_internal_atomics_waiter_notified`             | *runtime\_atomics.c*          |
| `oseo_internal_shared_block_retain`                 | *runtime\_array\_buffer.c*    |
| `oseo_internal_shared_block_release`                | *runtime\_array\_buffer.c*    |
| `oseo_internal_shared_array_buffer_from_block`      | *runtime\_array\_buffer.c*    |
| `oseo_internal_agent_yield`                         | *runtime\_agent.c*            |
| `oseo_internal_agent_suspend`                       | *runtime\_agent.c*            |
| `oseo_internal_agent_list_waiter`                   | *runtime\_agent.c*            |
| `oseo_internal_agent_unlist_waiter`                 | *runtime\_agent.c*            |
| `oseo_internal_agent_notify_one`                    | *runtime\_agent.c*            |
| `oseo_internal_agent_receive`                       | *runtime\_agent.c*            |
| `oseo_internal_agent_keeps_alive`                   | *runtime\_agent.c*            |
| `oseo_internal_agent_idle`                          | *runtime\_agent.c*            |
| `oseo_internal_agent_context_destroy`               | *runtime\_agent.c*            |
| `oseo_internal_agent_builtin_dispatch`              | *runtime\_agent.c*            |
| `oseo_internal_function_realm`                      | *runtime\_realm.c*            |
| `oseo_internal_callee_realm`                        | *runtime\_realm.c*            |
| `oseo_internal_realm_state`                         | *runtime\_realm.c*            |
| `oseo_internal_realm_intrinsic`                     | *runtime\_realm.c*            |
| `oseo_internal_constructor_realm_default`           | *runtime\_realm.c*            |
| `oseo_internal_function_receiver`                   | *runtime\_realm.c*            |
| `oseo_internal_realm_enter`                         | *runtime\_realm.c*            |
| `oseo_internal_realm_leave`                         | *runtime\_realm.c*            |
| `oseo_internal_realm_create`                        | *runtime\_realm.c*            |
| `oseo_internal_realm_global`                        | *runtime\_realm.c*            |
| `oseo_internal_realm_host_install`                  | *runtime\_realm.c*            |
| `oseo_internal_eval_intrinsic`                      | *runtime\_realm.c*            |
| `oseo_internal_realm_builtin_dispatch`              | *runtime\_realm.c*            |
| `oseo_internal_realm_init`                          | *runtime\_core.c*             |
| `oseo_internal_realm_release`                       | *runtime\_core.c*             |
| `oseo_internal_typed_array_validate`                | *runtime\_typed\_array.c*     |
| `oseo_internal_typed_array_out_of_bounds`           | *runtime\_typed\_array.c*     |
| `oseo_internal_typed_array_element_size`            | *runtime\_typed\_array.c*     |
| `oseo_internal_object_define_data`                  | *runtime\_descriptor.c*       |
| `oseo_internal_define_data_reported`                | *runtime\_descriptor.c*       |
| `oseo_internal_define_accessor_reported`            | *runtime\_descriptor.c*       |
| `oseo_internal_set_prototype_reported`              | *runtime\_object.c*           |
| `oseo_internal_virtual_string_iterator_descriptor`  | *runtime\_descriptor.c*       |
| `oseo_internal_primitive_wrapper_prototype`         | *runtime\_object\_builtin.c*  |

### Documented component cycles

The extraction confirmed these irreducible cycles. Each is accepted as a
pair of named interfaces rather than removed, because both directions
express observable language semantics. Where a cycle names the object
side, it means the object family as a whole: *runtime\_string.c*,
*runtime\_object.c*, *runtime\_property.c*, *runtime\_descriptor.c*,
*runtime\_array.c*, *runtime\_object\_builtin.c*, *runtime\_arguments.c*,
and *runtime\_enumeration.c*.

 -  property access to promise: `oseo_object_get`, owned by
    *runtime\_property.c*, materializes `then`, `catch`, and `finally`
    through `oseo_internal_promise_method_function`, while promise code
    builds ordinary objects through public object operations;
 -  function to promise: the built-in code-range table delegates the
    promise range to `oseo_internal_promise_builtin_dispatch`, while promise
    code re-enters callables through `oseo_call_function`;
 -  object and primitive: array-length semantics in *runtime\_array.c*
    and descriptor semantics in *runtime\_descriptor.c* call
    `oseo_internal_to_number`, while coercions and operators use public
    object reads and `oseo_internal_own_descriptor`;
 -  binding and object: module-namespace creation builds its backing
    object through public object operations. The global this value a
    nullish receiver resolves to is one ordinary object created through
    `oseo_object_literal_create` whose var-scoped Script properties are
    defined through `oseo_object_define`. Object reads, writes,
    descriptor queries, and definitions resolve both a module-namespace
    entry and a global-object binding through the cell the property
    stores;
 -  error and the throwing components: core, binding, object, function,
    primitive, promise, and event-loop semantics create typed catchable
    errors through `oseo_internal_throw_error`, while error-intrinsic
    construction builds ordinary objects, strings, and internal
    functions through the public object and function operations;
 -  function and symbol: function creation applies `SetFunctionName`
    to a symbol key through `oseo_internal_symbol_name`, while the
    `Symbol` intrinsic and its well-known symbols are built through the
    public function and object operations;
 -  property access and iterator: `oseo_object_get` materializes an
    array's `Symbol.iterator` and an array iterator's `next` through
    `oseo_internal_iterator_method`, while the iterator component reads
    elements, reads and calls `next` and `return`, and reads the
    well-known iterator symbol through public object, symbol, and
    function operations;
 -  event loop and Atomics: a finite `Atomics.waitAsync` timeout enters the
    timer queue through `oseo_internal_atomics_timeout_enqueue`, while a
    timer turn that reaches that job calls
    `oseo_internal_atomics_waiter_timeout`, because the timer queue owns the
    host timeout job and the Atomics component owns the WaiterList whose
    membership decides whether the job times the waiter out;
 -  Atomics and agents: in a multi-agent cluster *runtime\_atomics.c* lists,
    notifies, and suspends waiters through the cluster store in
    *runtime\_agent.c*, while the agent component resolves a waiter another
    agent notified through `oseo_internal_atomics_waiter_notified`, because
    the cluster owns the shared store and the Atomics component owns each
    agent's heap waiter and its promise;
 -  event loop and agents: an agent's event loop takes incoming work through
    `oseo_internal_agent_receive` and gives up its turn through
    `oseo_internal_agent_idle`, while the agent component turns a retrieved
    broadcast into a due timer callback through `oseo_set_timeout`.

The event-loop component is a one-way dependent: timer turns drain jobs
through `oseo_internal_jobs_drain_until` and
`oseo_internal_jobs_reached_promise`, and `await` and timers construct
promises through promise-owned entry points, while no promise code calls
into the event loop.

The clock components form a one-way chain below the event loop: timer
registration and turns call `oseo_internal_clock_start`,
`oseo_internal_clock_now`, and `oseo_internal_clock_wait_until`, context
destruction calls `oseo_internal_clock_destroy`, and *runtime\_clock.c*
reaches the platform only through `oseo_internal_platform_clock_open` and the
adapter table it returns. Neither clock component calls back into the event
loop, promises, or generated code.

### Intrinsic graph root evidence

M5b node `intrinsic-graph-root` gives `OseoContext` one
`intrinsics[OSEO_INTRINSIC_COUNT]` table. *runtime\_function.c* owns root
materialization and dispatches component slots to their existing builders;
*runtime\_memory.c* traces the table as one permanent realm root. Ordinary
objects and functions inherit from the materialized `%Object.prototype%`
and callable `%Function.prototype%`. Arrays, promises, iterators, generators,
errors, symbols, and asynchronous generators expose their existing methods and
constructors through ordinary prototype objects instead of name comparison in
*runtime\_property.c*.

The public context layout and intrinsic accessor move `abiVersion` to `m5-46`.
The structural runtime tests reject a return of `default_intrinsics` or
`OseoVirtualProperty`. Fixed and generated native tests cover method
identity, prototype replacement, both specialization policies, and forced
collection. The node owns no test262 inventory roots and changes no reviewed
compatibility count.

### Ephemeron tracing checkpoint evidence

M5b node `ephemeron-tracing-checkpoint` adds five collector-only heap kinds to
*runtime\_memory.c*: tables and their entry records, weak references,
finalization registries, and finalization cells. Tables strongly trace only
their entry chain.

Collection parks an entry on its unmarked key and activates the value when
that key becomes reachable. It clears dead weak targets and unlinks dead
ephemeron entries and consumed finalization cells so the sweep reclaims them.
It then publishes eligible finalization cells to the context's rooted FIFO,
sorting each collection's batch by registration order. The collector performs
neither allocation nor callback invocation in these phases.

Nine private helpers create and inspect those records for the later weak
collections component. The public context layout gains the cleanup queue and
its ordering state, moving `abiVersion` to `m5-107`. No global, intrinsic,
built-in code ID, or generated-code operation is added.

Fixed sanitized native evidence covers ephemeron chains and cycles, clearing
timing, delayed cleanup, collection forced at every safepoint, and the AArch64
Linux cross-link. The generated native domain at seed `0x60006f00` compares
bounded cyclic graphs and cleanup permutations with an independent fixed-point
model under both specialization policy settings. The node owns no test262
paths and admits no language-profile family.

The entry chain is collector traversal state, not the indexed representation
for JavaScript lookup. The weak-collections component, recorded below under
weak collection evidence, adds that index, its synchronization with
dead-entry unlinking, and the job-scoped strong root required by
`WeakRef.prototype.deref`. Private target inspection at this checkpoint does
not implement `KeepDuringJob`.

### Object prototype evidence

M5b node `object-prototype` populates the existing realm-owned
`%Object.prototype%` with `hasOwnProperty`, `isPrototypeOf`,
`propertyIsEnumerable`, `toString`, `toLocaleString`, `valueOf`, and its
`constructor` link. *runtime\_object\_builtin.c* owns the methods and its
reserved built-in code range; ordinary lookup continues to use the shared
object and property components. The later `object-constructor` node still owns
callable constructor behavior and primitive wrapper objects.

The public intrinsic table expands for the constructor and methods, moving
`abiVersion` to `m5-47`. Fixed and generated native differential evidence
covers descriptors, prototype identity, both specialization policies,
deliberate shape-guard misses, and forced collection. The node reviews only
its declared `%Object.prototype%` test262 inventory root.

M5b node `generic-string-coercion` connects that materialized method to the
conversion. *runtime\_primitive.c* keeps ownership of `ToPrimitive` and
retires the two private text substitutes it selected by intrinsic prototype
identity: a virtual receiver-sensitive tag text and a function-and-promise
unsupported diagnostic. OrdinaryToPrimitive now reads `valueOf` and
`toString` with the ordinary property lookup and calls whichever function it
finds. So `%Object.prototype.toString%` composes every tag from one owner,
and a deleted or replaced default is observable. Array text keeps its
deferred conversion, which the Array prototype nodes own because it honors a
user `join` and shares the conversion cycle stack.

Fixed and generated native differential evidence covers `@@toPrimitive`
dispatch and its rejections, hint order and fallthrough, `@@toStringTag` in
own, inherited, non-string, getter, and shadowing forms, and every builtinTag
receiver. It covers deleted and replaced default methods, both specialization
policies, deliberate shape-guard misses, generic fallback, and collection
forced at every safepoint. The node adds no component, no internal helper,
and no generated-code entry point, and moves `abiVersion` to `m5-79`.

### Object constructor evidence

M5b node `object-constructor` makes the realm-owned `Object` identity callable
and constructible in *runtime\_object\_builtin.c*. The same component owns
`ToObject`, primitive wrapper state and String wrapper properties,
`Object.is`, `Object.getPrototypeOf`, and `Object.setPrototypeOf`. Wrapper
objects retain their primitive values in traced ordinary-object fields and
reach stable realm-owned primitive prototypes.

The public intrinsic table and ordinary-object layout expand, moving
`abiVersion` to `m5-51`. Fixed and generated native differential evidence
covers both specialization policies, false hints, deliberate guard misses,
generic fallback, global `Object` replacement, and collection forced at every
safepoint. The node reviews all five declared test262 inventory roots.

### Boolean intrinsic evidence

M5b node `boolean-intrinsic` materializes `%Boolean%` in
*runtime\_boolean.c*. The component owns its callable and constructible
conversion, the false-valued `%Boolean.prototype%`, branded wrapper objects,
and the `toString` and `valueOf` brand checks. The binding component installs
the constructor as the realm global's writable, non-enumerable, configurable
`Boolean` property, and Object conversion reuses the completed prototype.

The public intrinsic table expands, one built-in code range and three internal
helpers are added, and `abiVersion` moves to `m5-119`. Fixed and generated
native differential evidence covers falsy and truthy inputs, object conversion
without primitive coercion, branded and unbranded receivers, and derived and
alternate prototype construction. It covers both specialization policies,
false hints, deliberate shape-guard misses, generic fallback, and collection
forced at every safepoint. The node reviews its declared Boolean test262
inventory root.

### Object define-property evidence

M5b node `object-define-property` admits `Object.defineProperty` over the
shared property-key and descriptor components. The Object built-in component
orders target validation, property-key coercion, and descriptor conversion.
The descriptor component owns attribute defaults, data and accessor
compatibility, mutation, aliases, and module-namespace restrictions.

The completed semantic checkpoint moves `abiVersion` to `m5-52` without a
public layout change. Fixed and generated native differential evidence covers
both specialization policies, false hints, generic fallback, deliberate
invalid and abrupt descriptors, and collection forced at every safepoint. The
node reviews only its declared `Object.defineProperty` test262 inventory root.

### Promise intrinsic evidence

M5b node `promise-intrinsic` materializes `%Promise%` in *runtime\_promise.c*.
The component keeps its existing ownership of promises, reactions, thenable
jobs, and job draining. It gains the constructor, the prototype links, the
`Symbol.species` accessor, the `resolve`, `reject`, `withResolvers`, and `try`
statics, and the PromiseCapability record that `then`, `finally`, and the two
existing combinators build from SpeciesConstructor or their `this` value. The
binding component installs the global property beside the `Object` and `Number`
ones through `oseo_internal_install_promise_global`.

The materialized value replaces three generated-code entry points, so
`abiVersion` moves to `m5-53` and `oseo_promise_construct`,
`oseo_promise_race`, and `oseo_promise_reject` leave the public header. Fixed
and generated native differential evidence covers both specialization
policies, false hints, deliberate guard misses, generic fallback, subclass
capabilities, foreign capability constructors, and collection forced at every
safepoint. The node reviews the seven declared `Promise` inventory roots and
promotes no path outside them.

### Promise combinator evidence

M5b node `promise-all-and-race` completes the two existing combinators in
*runtime\_promise.c*. They read the receiver's `resolve` once, retain the
constructor and method across iterator safepoints, and use the shared iterator
component for every acquisition, step, and conditional close. `Promise.all`
owns per-index fulfillment state and preserves input order, while both
combinators share the callback identities their algorithms require.

The completed semantic checkpoint moves `abiVersion` to `m5-67` without a
public layout or generated-code entry-point change. Fixed and generated native
differential evidence covers both specialization policies, false hints,
generic fallback, deliberate guard misses, subclass and species behavior, and
collection forced at every safepoint. The node reviews only its declared
`Promise.all` and `Promise.race` test262 inventory roots.

### PromiseResolve constructor-read evidence

M5b node `promise-resolve-constructor-read` completes the shared
PromiseResolve operation in *runtime\_promise.c*. It reads a native Promise
value's `constructor` before identity reuse and propagates an abrupt getter
through await, asynchronous generators, and asynchronous iterator
continuations. Non-Promise thenables retain their existing path.

The node adds no component, internal helper, built-in code ID, intrinsic
slot, or generated-code entry point. It moves `abiVersion` to `m5-120` after
the Boolean intrinsic's `m5-119`. Fixed and generated native differential
evidence covers both specialization policies, false hints, guard misses,
generic fallback, and collection forced at every safepoint. It declares no
test262 inventory roots, so the applicable upstream paths remain outside
the reviewed subset.

### globalThis binding evidence

M5b node `globalthis-binding` extends *runtime\_binding.c*. The global object
creation installs its own `globalThis` property last, and the new
`oseo_unresolvable_cell_create` entry point creates the hidden cell whose read
throws the `ReferenceError` naming an unresolvable global reference. The exit
reporter in *runtime\_error.c* keeps the rejection boundary text for an
intrinsic error reason while still printing its kind marker.

The node adds no component, internal helper, built-in code ID, intrinsic slot,
or heap kind. Its generated-code entry point moves `abiVersion` to `m5-122`
after TypedArray sorting's `m5-121`. Fixed and generated native differential
evidence covers both specialization policies, false hints, guard misses,
generic fallback, and collection forced at every safepoint, and the node
reviews its declared *test/built-ins/global/* inventory root.

### Object descriptor query evidence

M5b node `object-descriptor-queries` completes the reporting half of the
descriptor checkpoint in *runtime\_object\_builtin.c*. One
FromPropertyDescriptor body now serves both
`Object.getOwnPropertyDescriptor` and the new
`Object.getOwnPropertyDescriptors`, and the same component owns the ordinary
own-key walk the plural query needs, including the array `length` and
function `prototype` the property vector does not store. The descriptor
component keeps its ownership of `[[GetOwnProperty]]`, so neither query adds
a second reading path.

Reporting the unstored `prototype` in creation order needs one shared
`OseoFunction` field rather than a new call between components, the way
`prototype_writable` already works. *runtime\_function.c* records the
position MakeConstructor gives it. *runtime\_descriptor.c* moves that
position when `[[Delete]]` removes one of the properties created ahead of
it. *runtime\_object\_builtin.c* only reads it.

The completed semantic checkpoint moves `abiVersion` to `m5-54` without a
public layout change. Fixed and generated native differential evidence covers
both specialization policies, false hints, deliberate guard misses, generic
fallback, primitive conversion targets, symbol keys, and collection forced at
every safepoint. The node reviews its two declared test262 inventory roots
and promotes no path outside them.

### ArrayBuffer evidence

M5b node `array-buffer` adds *runtime\_array\_buffer.c* as the runtime's
twenty-fifth reviewed asset and `OSEO_HEAP_ARRAY_BUFFER` as its eighteenth
heap kind. The record embeds the ordinary object layout, so property access,
descriptors, and prototype operations reach it through the paths that already
exist; only tracing, destruction, and the object predicate learned the new
kind.

`[[ArrayBufferData]]` is the first runtime state that is host memory rather
than traced values, so its ownership is stated once and enforced in one
place. Exactly one buffer owns each Data Block.

`oseo_internal_array_buffer_release` frees the block and leaves the record
detached, and it is the only release path: *runtime\_memory.c* calls it when
the collector destroys a buffer, and the detaching half of
ArrayBufferCopyAndDetach calls it while the buffer stays alive. Because the
release detaches, a block a transfer already gave up cannot be freed a second
time.

No operation copies a block pointer between records: a resizable buffer
reserves its whole maximum at allocation so `resize` never reallocates, and
both transfers and `slice` allocate a second block and copy into it.

Both native execution targets build under the address and undefined-behavior
sanitizers, so the forced-collection fixture and the generated property suite
execute these rules under them.

The new component moves `abiVersion` to `m5-55` without a public layout
change. Fixed and generated native differential evidence covers both
specialization policies, false hints, deliberate guard misses, generic
fallback, resize, detach, transfer ownership, species allocation, and
collection forced at every safepoint. The node reviews its one declared
test262 inventory root and promotes no path outside it.

### Object integrity-level evidence

M5b node `object-integrity-levels` exposes the extensibility flag reserved by
the intrinsic graph root through the six Object integrity statics.
SetIntegrityLevel applies each stored property transition through the shared
descriptor component, preserving ordinary and exotic compatibility rules.
TestIntegrityLevel also inspects array `length` and function `prototype`, the
two admitted own data properties stored outside the property vector.

The completed operation pair moves `abiVersion` to `m5-56` without a public
layout change. Fixed and generated native differential evidence covers both
specialization policies, false hints, deliberate guard hits and misses,
generic fallback, ordinary and exotic targets, primitives, and collection
forced at every safepoint. The node reviews its six declared test262 inventory
roots and promotes only previously reviewed cases whose extensibility
prerequisite it satisfies.

### Object define-properties evidence

M5b node `object-define-properties` adds `Object.defineProperties` to
*runtime\_object\_builtin.c* over the components it already composes. One
shared ToPropertyDescriptor body now serves both define entry points, and one
shared DefinePropertyOrThrow body applies every converted descriptor
through the descriptor component. The plural entry point reuses the ordinary
own-key walk the descriptor-reporting query owns. The collection pass roots
every collected key and descriptor field, completes before the first
definition, and applies the collected descriptors in own-key order. An abrupt
collection leaves the target untouched, while an abrupt definition keeps its
predecessors.

The completed collection checkpoint moves `abiVersion` to `m5-60` without
a public layout change. Fixed and generated native differential evidence
covers both specialization policies, false hints, deliberate guard
misses, generic fallback, abrupt collection and definition orders,
namespace sources and targets, and collection forced at every safepoint.
The node reviews only its declared `Object.defineProperties` test262
inventory root.

### String intrinsic evidence

M5b node `string-intrinsic` materializes `%String%` in *runtime\_string.c*.
The component keeps its existing ownership of string values and property-key
comparison, and gains the constructor, %String.prototype%, the exotic own
properties every String wrapper exposes, and the `fromCharCode`,
`fromCodePoint`, and `raw` statics. The definition of those own properties
moves here from *runtime\_object\_builtin.c*, so ToObject and `new String`
build one shape from one owner. The binding component installs the global
property beside the `Object`, `Number`, and `Promise` ones through
`oseo_internal_install_string_global`.

The materialized value adds no generated-code entry point; `abiVersion` moves
to `m5-62` for the expanded intrinsic table. `Object.prototype.toString` reads
the `[[StringData]]` brand in the Object statics component, so it reports
`[object String]` for a wrapper. Fixed and
generated native differential evidence covers both specialization policies,
false hints, deliberate guard misses, generic fallback, lone surrogates,
astral code points, coercion order, and collection forced at every safepoint.
The node reviews 145 of the 150 paths under its four declared inventory roots.

M5b node `string-prototype-access` keeps ownership in *runtime\_string.c* and
adds ordinary `at`, `charAt`, `charCodeAt`, `codePointAt`, `toString`, and
`valueOf` functions to the materialized prototype. Its existing `constructor`
property continues to link to the realm-owned `String` constructor. The four
access methods are generic over every non-nullish receiver and preserve
receiver-before-position coercion, `ToString`, `ToIntegerOrInfinity`, and
UTF-16 indexing. `toString` and `valueOf` instead accept only String primitives
and objects branded with `[[StringData]]`, including `%String.prototype%`.

The `concat`, `lastIndexOf`, `localeCompare`, `match`, `replace`, `search`,
`slice`, `split`, `substring`, `toLocaleLowerCase`, `toLocaleUpperCase`,
`toLowerCase`, `toUpperCase`, and `trim` methods remain source-located M5b
boundaries. Fixed and generated native differential evidence covers generic
and branded receivers, coercion order, abrupt conversions, UTF-16 edge cases,
both specialization policies, generic fallback, and collection at every
safepoint. The node reviews all 105 paths under its declared inventory roots,
with 89 passes and 16 explicit prerequisite boundaries. It adds no
generated-code entry point and moves `abiVersion` to `m5-63`.

M5b node `array-prototype-iterative` keeps ownership in *runtime\_array.c* and
adds ordinary `every`, `forEach`, and `some` functions to the materialized
`%Array.prototype%`. The component shares one snapshot-length loop that
performs HasProperty and Get at each visited index, calls the validated
callback with the value, index, and converted receiver, and preserves the
specified early result for `every` and `some`. The loop remains generic over
ordinary array-like and primitive receivers, so deletion, creation,
inheritance, and length mutation are observed at the specified step.

Fixed and generated native differential evidence covers callback validation
and order, sparse and inherited entries, mutation during iteration, primitive
and ordinary array-like receivers, abrupt completion, both specialization
policies, generic fallback, and collection at every safepoint. The node adds no
generated-code entry point and moves `abiVersion` to `m5-64`.

M5b node `string-prototype-search-and-slice` keeps the same component ownership
and adds ordinary `concat`, `indexOf`, `lastIndexOf`, `includes`, `startsWith`,
`endsWith`, `slice`, and `substring` functions. Receiver conversion precedes
later operands, `concat` converts arguments in order, search-string conversion
precedes position conversion, and the three predicate methods perform
`IsRegExp` first. Matching and extraction operate on UTF-16 code units. The
search methods clamp their converted positions, while `slice` applies relative
negative indices and `substring` clamps and swaps its endpoints.

The `match`, `replace`, `search`, and `split` methods remain source-located M5b
boundaries at this checkpoint. Fixed and generated native differential
evidence covers generic receivers, `@@match`, conversion order, abrupt
conversions, UTF-16 edge cases, both specialization policies, generic
fallback, and collection at every safepoint. The node reviews all 253 paths
under its declared inventory roots, with 217 passes and 36 explicit
prerequisite boundaries. It adds no generated-code entry point and moves
`abiVersion` to `m5-65`.

M5b node `string-prototype-case` keeps the same component ownership and adds
ordinary and locale lower- and uppercase conversion, trimming, normalization,
and deterministic locale comparison. The generated
*runtime\_unicode\_tables.h* asset derives case maps, normalization data,
combining classes, and contextual case properties from the same pinned inputs
as `@oseo/unicode`; *runtime\_string.c* is its only consumer. The runtime never
consults host locale state, a C library classifier, or host Unicode data.

Fixed and generated native differential evidence covers full and contextual
case mapping, the ECMAScript trim set, canonical and compatibility
normalization including Hangul, canonical comparison, generic conversion and
abrupt completion, both specialization policies, false hints, deliberate
shape-guard misses, generic fallback, and collection at every safepoint. All
312 declared inventory paths are reviewed, with 290 passes and 22 explicit
prerequisite boundaries: nine `Reflect.construct`, nine Boolean-wrapper
intrinsic, and four dynamic `eval`. The node adds no generated-code entry point,
allocates seven code IDs inside the existing String range, adds the one
generated header asset, and moves `abiVersion` to `m5-84`.

M5b node `string-prototype-pad` keeps the same component ownership and adds
ordinary `repeat`, `padStart`, `padEnd`, `isWellFormed`, and `toWellFormed`
functions. Repetition and padding enforce the reviewed maximum UTF-16 length
before allocation, padding converts its filler only when padding is needed,
and the well-formedness pair detects or replaces lone surrogates without
disturbing valid pairs. The node allocates five code IDs inside the existing
String range, adds no component, heap kind, intrinsic slot, public layout, or
generated-code entry point, and moves `abiVersion` to `m5-118`.

None of the M5b array-prototype nodes in this section adds a generated-code
entry point. Their fixed and generated native differential evidence covers
both specialization policies and collection at every safepoint. The
`array-prototype-copying`, `array-prototype-sort`, `array-prototype-reduction`,
and `array-prototype-index-search` nodes also cover false hints and deliberate
guard hits and misses.

M5b node `array-prototype-species-mapping` keeps ownership in
*runtime\_array.c* and adds ordinary `filter` and `map` functions to the
materialized `%Array.prototype%`. Both methods retain the shared
snapshot-length HasProperty and Get iteration contract, then create their
results through ArraySpeciesCreate. Array receivers perform the observable
`constructor` and `Symbol.species` reads; generic receivers use the realm
Array without those reads. Its differential evidence also covers sparse and
generic receivers, default and custom species, abrupt reads, mutation, and
generic fallback. The node moves `abiVersion` to `m5-66`.

M5b node `array-prototype-copying` remains in *runtime\_array.c* because the
methods share ordinary property access, ArraySpeciesCreate, collector roots,
and recursion state with the existing Array intrinsic. Moving their loops into
generated code would add a runtime crossing without replacing any semantic
primitive. The component adds `concat`, `flat`, `flatMap`, `join`, `slice`,
`toLocaleString`, and `toString` to the materialized `%Array.prototype%`.

The copying paths preserve sparse HasProperty behavior and generic receiver
order. `concat` honors `Symbol.isConcatSpreadable`. `concat`, `flat`,
`flatMap`, and `slice` use ArraySpeciesCreate and propagate every constructor,
species, indexed, callback, and coercion abrupt completion. Flattening skips
holes and uses the deterministic runtime depth boundary for cycles or
unbounded depth. `toLocaleString` calls every non-nullish element method with
no arguments, as ECMA-262 specifies; M5c node `array-tolocalestring-arguments`
removed the earlier forwarding of the rooted outer locales and options.

Its differential evidence also covers every species fallback. The node moves
`abiVersion` to `m5-69`.

M5b node `array-prototype-sort` also remains in *runtime\_array.c* because
sorting reuses the same ordinary property access, collector roots, and
array-like length reading the copying methods already own. The component adds
`sort` and `toSorted` to the materialized `%Array.prototype%` and retires the
`sort` entry from the unadmitted boundary table.

Both methods reject a non-callable comparator before converting the receiver.
SortIndexedProperties then reads every index into one collected list, skipping
holes for `sort` and reading through them for `toSorted`, before the first
comparison runs. The collected list roots its own storage and grows in place,
because the element count is unknown until the read loop ends; every slot the
list declares to the collector stays initialized. One bottom-up merge sort over
that list and one equally rooted scratch buffer supplies the required
stability and stops at the first abrupt comparison. `sort` then writes the
sorted elements back with Set and deletes the trailing indices with
DeletePropertyOrThrow. `toSorted` fills the plain Array it allocated before
reading, so neither method reads `constructor` or `Symbol.species`.

Its differential evidence also covers sparse, generic, and frozen receivers,
undefined and hole ordering, comparator coercion and abrupt completion,
stability, and mutation observed through accessors during collection and
write-back. The node allocates its two code IDs inside the existing Array
range and moves `abiVersion` to `m5-76`.

M5b node `array-prototype-reduction` also remains in *runtime\_array.c*
because both methods reuse the ordinary property access, collector roots, and
array-like length reading the iterative methods already own. The component
adds `reduce` and `reduceRight` to the materialized `%Array.prototype%` and
retires both entries from the unadmitted boundary table.

One accumulator loop serves both methods: `reduce` visits ascending indices
and `reduceRight` descending ones over the shared HasProperty/Get path, so
holes are skipped and inherited entries participate. The receiver is converted
and its length read before the callable check. Initial-value presence follows
the argument count rather than an undefined test; a missing initial value is
replaced by the first present element in traversal order; a traversal that
ends without an accumulator throws a TypeError. The callback receives the
accumulator, element, index, and converted receiver with an undefined this
value. The receiver, callback, and accumulator stay rooted across user code,
so element and accumulator identity survive a collection inside any callback
or accessor.

Its differential evidence also covers sparse, generic, inherited, primitive,
and frozen receivers, both traversal orders, accumulator seeding, the
empty-traversal TypeError, callback argument order, abrupt completion at each
observable step, and mutation during the snapshot-length loop. The node
allocates its two code IDs inside the existing Array range and moves
`abiVersion` to `m5-83`.

M5b node `array-prototype-index-search` also remains in *runtime\_array.c*
because relative-index search reuses the ordinary property access, array-like
length conversion, and collector roots the other Array methods own. The
component adds `at`, `includes`, `indexOf`, and `lastIndexOf` to the
materialized `%Array.prototype%` and retires the two deferred search entries.

All four methods convert the receiver and snapshot its length before relative
index conversion. `indexOf` and `lastIndexOf` traverse present properties in
opposite directions through HasProperty then Get and compare with strict
equality. `includes` reads through holes and uses SameValueZero, while `at`
performs one direct Get or returns undefined out of range. The receiver and
searched value remain rooted across conversion and property access, so generic
and inherited receivers, live mutation, and identity survive collection.

Fixed and generated native differential evidence covers strict equality,
SameValueZero, sparse and generic receivers, both search directions, relative
indices and infinities, observable ordering, mutation, abrupt completion, both
specialization policies, false hints, deliberate guard hits and misses,
generic fallback, and collection at every safepoint. The node adds no
generated-code entry point, allocates four code IDs inside the existing Array
range, and moves `abiVersion` to `m5-85`.

### RegExp symbol method evidence

M5b node `regexp-symbol-methods` adds *runtime\_regexp\_symbol.c*, which
owns the five `RegExp.prototype` well-known symbol methods and the
`RegExp.escape` static. The component executes only through
`oseo_internal_regexp_exec`, so every method observes an overridden `exec`,
and it reads `flags`, `lastIndex`, `constructor`, `Symbol.species`, `index`,
`groups`, `length`, and the numbered capture properties through ordinary
property access.

*runtime\_regexp.c* keeps the pattern grammar, the artifact, and built-in
execution, and gains only `RegExpCreate` and the exported `RegExpExec` the new
component and the String component call. *runtime\_string\_match.c* retires
its String-only pattern approximation: `match`, `matchAll`, and `search` now
perform RegExpCreate and Invoke when GetMethod finds no method on their
operand, and its RegExp String iterator record holds the iterating RegExp with
the frozen `global` and `unicode` decisions rather than a fallback cursor. Its
GetSubstitution operation gains the capture and named-capture arguments the
earlier String node reserved for this one, and the growable UTF-16 accumulator
both replacement paths use is now the one *runtime\_string.c* already owned.

The five deferred code IDs become real ones and the range gains a
twenty-first for `escape`, so no other component renumbers. Fixed and
generated native differential evidence covers descriptors, generic receivers,
species construction, sticky and unicode traversal, every GetSubstitution
reference form, functional replacers with their named-capture object, the
complete iterator protocol, `EncodeForRegExpEscape` over every escaping class,
both specialization policies, false hints, deliberate shape-guard misses, and
collection at every safepoint. The node adds no generated-code entry point and
moves `abiVersion` to `m5-87`.

M5b node `array-prototype-mutation` also remains in *runtime\_array.c*. It
adds `push`, `pop`, `shift`, `unshift`, `splice`, `fill`, `copyWithin`, and
`reverse` to the materialized `%Array.prototype%`. These methods reuse the
ordinary property operations, array-like length conversion, species creation,
and collector roots that the other Array methods already own.

Every indexed move uses HasProperty before Get, then Set for a present source
or DeletePropertyOrThrow for a hole. This preserves sparse receivers and turns
an inherited source into an own destination. `copyWithin` selects its direction
before overlap, `reverse` observes both sides before writing, and `splice`
creates and roots its species result before collecting removed elements.
Receiver, arguments, moved values, and results stay rooted across every
observable conversion and property operation.

Fixed and generated native differential evidence covers all eight methods,
sparse and generic receivers, hole preservation, inherited values, overlap,
species construction, length limits and writes, coercion order, and abrupt
completion. It also covers both specialization policies, false hints,
deliberate guard hits and misses, generic fallback, and collection at every
safepoint. The node adds no generated-code entry point, allocates seven code
IDs inside the existing Array range because `push` already owns its ID, and
moves `abiVersion` to `m5-88`.

M5b node `array-prototype-predicate-search` also remains in *runtime\_array.c*.
It adds `find`, `findIndex`, `findLast`, and `findLastIndex` to the
materialized `%Array.prototype%` over the ordinary property access, array-like
length conversion, and collector roots the other Array methods already own.

One predicate loop serves all four methods. The receiver is converted and its
length read before the callable check. `find` and `findIndex` visit ascending
indices and `findLast` and `findLastIndex` descending ones. Every index is read
with Get rather than filtered through HasProperty, so a hole reaches the
predicate as `undefined`.

The predicate receives the element, index, and converted receiver with the
caller's `this` argument. Its first truthy result returns the element or its
index, and an exhausted search returns `undefined` or `-1`. The receiver,
predicate, `this` argument, and current element stay rooted across user code,
so the returned element survives a collection inside any predicate or accessor.

Fixed and generated native differential evidence covers all four methods,
sparse, generic, inherited, primitive, and frozen receivers, both traversal
directions, hole visits, result truthiness, length coercion and clamping,
mutation during the snapshot-length loop, and abrupt completion at each
observable step. It also covers both specialization policies, false hints,
deliberate guard hits and misses, generic fallback, and collection at every
safepoint. The node adds no generated-code entry point, allocates four code IDs
inside the existing Array range, and moves `abiVersion` to `m5-93`.

M5b node `array-prototype-iterators` completes the Array iterator cluster
across *runtime\_array.c* and *runtime\_iterator.c*. The Array component
installs ordinary `entries`, `keys`, and `values` functions on the materialized
`%Array.prototype%` and gives `Symbol.iterator` the exact cached `values`
function. The iterator component owns the materialized
`%ArrayIteratorPrototype%`, its `next` and `Symbol.toStringTag` properties, and
the branded iterator record's key, value, and key-value result kinds.

Each step reads the target's live array-like length, advances the cursor before
an observable element Get, and clears the target at exhaustion. Keys avoid the
element read, values preserve sparse and inherited lookup, and entries allocate
and root a fresh pair Array. The existing object layout's iterator state
changes from a Boolean brand to an enum kind, and the collector follows the
target for every nonzero kind.

Fixed and generated native differential evidence covers metadata, prototype
identities, all three result kinds, generic and sparse receivers, live
mutation, reentrancy, and abrupt completion. It also covers both specialization
policies, deliberate guard hits and misses, generic fallback, and collection at
every safepoint. The node adds no component or generated-code entry point,
allocates two IDs inside the existing iterator range and two realm intrinsic
slots, and moves `abiVersion` to `m5-97`.

M5b node `json-parse` adds *runtime\_json.c* as the owner of the replaceable
`JSON` namespace and its ordinary, non-constructible `parse` function. The
component parses the JSON lexical grammar directly from the ToString result's
UTF-16 code units, creates ordinary Arrays and objects, preserves `-0`, and
defines duplicate `__proto__` names as ordinary data without invoking object
literal prototype semantics. Malformed syntax and trailing input complete with
`SyntaxError`; parsing never compiles or executes the text as JavaScript.
Both parser and reviver recursion stop at the shared runtime call-depth bound
with a deterministic `RangeError` instead of exhausting the native stack.
The namespace also exposes the sibling `stringify` function's standard
descriptor. The separate `json-stringify` node below completes that function.
Defining the namespace's own `Symbol.toStringTag` also exposed that
`Symbol.prototype` lacked its standard tag property: the symbol component
now defines it, and the `Object.prototype.toString` fallback for Symbol
values reports `Object` once that property is removed instead of a private
built-in tag.

When the second argument is callable, the component walks the parsed graph in
post-order. Arrays snapshot length and visit ascending indices, while objects
snapshot enumerable own string keys in OrdinaryOwnPropertyKeys order before
the first recursive callback. Every callback receives the current holder,
name, and value; an `undefined` result deletes the property and every other
result is installed with CreateDataProperty semantics. A fresh wrapper owns
the parsed result under the empty name so the final callback follows the same
operation. The input conversion completes before parsing or reviver
classification, preserving source-text ordering.

Fixed and generated native differential evidence covers valid and malformed
grammar, escaped and lone-surrogate strings, number forms, duplicate names,
bounded nesting near the runtime limit, namespace and function descriptors,
post-order traversal, deletion,
replacement, the final wrapper, input conversion ordering, both specialization
policies, false hints, deliberate guard hits and misses, generic fallback, and
collection at every safepoint. The node adds one runtime component, one
built-in code ID range, and two realm intrinsic slots, adds no generated-code
entry point, and moves `abiVersion` to `m5-103`.

M5b node `json-stringify` extends *runtime\_json.c* with
SerializeJSONProperty, SerializeJSONArray, and SerializeJSONObject. The
component owns `toJSON` lookup, function and Array replacers, wrapper
conversion, string quoting, gap construction, pretty-print indentation, and
active-ancestor cycle detection. It snapshots Array lengths and object key
lists before recursive values, routes Proxy observations through the existing
internal methods, and holds partial output in the shared host-memory UTF-16
builder so collection during user code cannot invalidate it.

Fixed and generated native differential evidence covers primitive and wrapper
values, well-formed lone-surrogate output, sparse Arrays, ordinary and Proxy
objects, key order, both replacer forms, numeric and string gaps, BigInt,
cycles, abrupt completion, both specialization policies, false hints,
deliberate guard misses with generic fallback, and collection at every
safepoint. The completed algorithm reuses the JSON range's reserved stringify
code ID and the existing JSON namespace, adds no intrinsic, heap kind,
component, internal helper, generated header asset, or generated-code entry
point, leaves the fixed specialization allocation count at 47, and moves
`abiVersion` to `m5-105`.

M5b node `array-prototype-change-by-copy` remains in *runtime\_array.c*. It
adds `with`, `toSpliced`, and `toReversed` to the materialized
`%Array.prototype%`. The methods reuse the component's ordinary property
operations, array-like length conversion, realm Array allocator, and collector
roots, but deliberately do not call its ArraySpeciesCreate helper.

Each method snapshots the receiver length before it allocates a plain Array.
Indexed reads use Get and result writes use CreateDataProperty, so holes become
own `undefined` values and inherited values are copied. `toReversed` reads in
descending source order, `toSpliced` skips deleted entries, and `with` skips
the replaced entry. Receiver, arguments, current values, and result stay
rooted across every conversion, allocation, and property read.

Fixed and generated native differential evidence covers generic, sparse,
inherited, primitive, and frozen receivers, plain-Array allocation, length and
index coercion, mutation during reads, abrupt completion, both specialization
policies, false hints, deliberate guard hits and misses, generic fallback, and
collection at every safepoint. The node adds no component, generated-code
entry point, or realm intrinsic slot, leaves the fixed specialization
allocation count at 65, allocates three code IDs in the existing Array range,
and moves `abiVersion` to `m5-115`.

### Lazy iterator helper evidence

M5b node `iterator-helpers-lazy` adds `map`, `filter`, `take`, `drop`, and
`flatMap` to *runtime\_iterator.c*, which already owns the synchronous
iterator protocol and `%IteratorPrototype%`. The helpers stay in that
component because every one of them is the protocol applied to an
already-captured iterator record; they add no translation unit and no
generated-code entry point.

An Iterator Helper object is a new heap kind whose record carries the
captured `[[UnderlyingIterator]]`, the mapper or predicate, the callback
counter, the remaining count `take` and `drop` decrement, and the inner
record `flatMap` is flattening. Storing that state on the helper rather
than on every ordinary object keeps the ordinary layout unchanged, and the
collector reaches all of it through the helper alone.

The node allocates seven code IDs inside the existing iterator range, adds
one internal helper, adds eight realm intrinsics, and moves `abiVersion` to
`m5-91`. Fixed and generated native differential evidence covers all five
helpers, chained pipelines, argument validation that closes the underlying
iterator before reading `next`, close forwarding and its suppression after
exhaustion, the re-entrancy `TypeError`, `flatMap` inner-then-outer close
order, both specialization policies, deliberate guard hits and misses,
generic fallback, and collection at every safepoint. One re-entrancy
observation is a fixed native assertion in *tests/native.ts* rather than a
differential fixture, because the two reference hosts disagree about it and
this runtime follows the specified behavior.

### Eager iterator helper evidence

M5b node `iterator-helpers-eager` adds `reduce`, `toArray`, `forEach`, `some`,
`every`, and `find` to *runtime\_iterator.c*, which already owns the
synchronous iterator protocol, `%IteratorPrototype%`, and the lazy helpers
these six complete. They stay in that component for the same reason: each one
is the protocol applied to an already-captured iterator record. They add no
translation unit and no generated-code entry point.

An eager helper needs no heap kind, because it never suspends. One root frame
holds the receiver, the callback, the captured `next` method, the `toArray`
result array, and the contiguous callback argument list for the length of the
drain, so the accumulator and every in-flight value survive a collection at any
safepoint inside user code.

The node allocates six code IDs inside the existing iterator range, adds six
realm intrinsics, adds no internal helper, and moves `abiVersion` to `m5-100`.
Fixed and generated native differential evidence covers all six methods,
receiver and callback validation with the close it performs before `next` is
read, the reduce accumulator with and without an initial value, the
empty-iterator `TypeError`, and the early stop `some`, `every`, and `find`
perform. It also covers close failures in both the abrupt and the
normal-completion position, both specialization policies, deliberate guard hits
and misses, generic fallback, and collection at every safepoint.

### String iterator evidence

M5b node `string-iterator` materializes %String.prototype%[`Symbol.iterator`]
and `%StringIteratorPrototype%` in *runtime\_iterator.c*, which already owns
the synchronous iterator protocol and `%ArrayIteratorPrototype%`. The String
intrinsic component installs the method as an ordinary own property while it
builds `%String.prototype%`, so the bootstrap virtual descriptor never reaches
user code. The iterator reuses the ordinary object's shared iterator state: one
kind field brands the object and selects the Array or String `next`, one traced
target slot holds the snapshot String, and one cursor advances by Unicode code
point. No heap kind or translation unit is added.

The node allocates two code IDs inside the existing iterator range, adds three
realm intrinsics, adds three internal helpers, and moves `abiVersion` to
`m5-102`. Fixed and generated native differential evidence covers method and
prototype metadata, receiver conversion, branding, BMP and astral code points,
lone surrogates, permanent exhaustion, and `for-in` array-pattern destructuring
of each String key. It also covers both specialization policies, deliberate
guard hits and misses, generic fallback, and collection at every safepoint.

### Set evidence

M5b node `set-intrinsic` adds *runtime\_set.c* and two collector-traced heap
kinds. A Set embeds the ordinary object layout and owns an insertion-ordered
element vector. Deletion leaves a tombstone, so an iterator cursor never moves
backward, and re-insertion appends a new live slot. SameValueZero lookup folds
both zero signs together and treats every `NaN` as one value. The vector is
never compacted, so storage and each linear membership scan grow with the
lifetime insertion count rather than with `size`. The language profile records
that limit under its known gaps.

Set iterators trace the Set whose live element vector they traverse. The
constructor obtains the instance's observable `add` method before it acquires
the input iterator, and it closes that iterator exactly when a completed step
is followed by an abrupt `add`. Fixed and generated native differential
evidence covers both specialization policies, false hints, deliberate guard
hits and misses, generic fallback, live mutation during iteration and
`forEach`, and collection forced at every safepoint.

The new component moves `abiVersion` to `m5-104` without a public layout
change. The node reviews its sixteen declared test262 inventory roots and
promotes the twelve already-reviewed Object, Map, and Symbol cases whose only
unmet prerequisite was a constructible `Set`.

### Set composition evidence

M5b node `set-composition-methods` extends *runtime\_set.c* in place with
`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`,
`isSupersetOf`, and `isDisjointFrom`. The seven methods share one rooted frame
layout for the receiver, the set-like operand, its `has` and `keys` methods,
the result, and the keys iterator with its captured `next` method, so every
value read back after user code runs is reachable from a root. A receiver
walk reacquires the element vector after each `has` call, and results are
appended to a fresh Set through the same growth safepoint the core `add` uses.
Early termination closes the keys iterator through the existing
`oseo_iterator_close`. The methods take seven code IDs inside the existing Set
range and add no realm intrinsic slot, heap kind, component, internal helper,
or generated-code entry point. Fixed and generated native differential
evidence covers both specialization policies, false hints, deliberate guard
hits and misses, generic fallback, receiver mutation during `has` and `keys`,
and collection forced at every safepoint. The node moves `abiVersion` to
`m5-110`.

### TypedArray constructor evidence

M5b node `typed-array-constructors` adds *runtime\_typed\_array.c* as the
runtime's forty-first reviewed asset and `OSEO_HEAP_TYPED_ARRAY` as its
twenty-ninth heap kind. Each view embeds the ordinary object layout and owns a
traced reference to exactly one `ArrayBuffer`; it never owns or caches the
buffer's Data Block. Element access therefore reacquires the buffer after
every converting safepoint and validates the current view bounds before it
touches bytes.

The constructor cluster materializes `%TypedArray%` and one constructor and
prototype pair for every Number and BigInt element kind. A view records its
element kind, byte offset, and fixed or length-tracking element length.
Construction allocates a fresh buffer for a length, iterable, array-like, or
typed-array source, while the buffer path retains the supplied backing store.
Number and BigInt content types cannot mix, and integer conversion uses
unsigned modular arithmetic before bytes are copied, which avoids signed C
overflow. Loads and stores use `memcpy`, so unaligned host accesses and aliasing
do not introduce undefined behavior.

Prototype method and accessor lookups and `%TypedArray%` static API lookups
stop at source-located boundaries owned by their later M5b nodes, and
deletion aimed at a deferred property stops at the same boundary before any
mutation. An own or intermediate prototype property still shadows each
deferred default property.

The component moves `abiVersion` to `m5-106` and grows the public intrinsic
table by 24 slots; the value representation and the generated-code entry
points are unchanged.
Fixed and generated native differential evidence covers every element kind,
all five construction sources, both specialization policies, false hints,
deliberate guard misses, generic fallback, shared-buffer observation, and
collection forced at every safepoint. The node reviews new cases only from
its declared test262 inventory root; thirty-six already-reviewed cases
outside that root, twenty-four ArrayBuffer transfer cases, one DataView
receiver case, and eleven `Object.seal` cases, move to pass because the
constructors they need now exist.

M5c node `typed-array-construction-order` moves `abiVersion` to `m5-132`.
For a primitive first argument, `typed_array_construct` now runs ToIndex
before the new target's `prototype` read and allocates the view and its
buffer only after both succeed. The new target and the argument stay rooted
across that conversion. The undefined new target check stays first, and the
zero-argument and object branches still allocate the view before they
convert, iterate, or read the argument, as AllocateTypedArray requires. The
change adds no code ID, intrinsic, heap kind, or entry point.

M5c node `typed-array-feature-admission` moves `abiVersion` to `m5-133` and
adds `Float16Array` to *runtime\_typed\_array.c*'s kind tables, with an
appended element kind, two appended realm slots, and one appended
constructor code ID. Element reads and writes call
`oseo_internal_float16_bits` and `oseo_internal_float16_number`, which
*runtime\_data\_view.c* exports from its existing exact encoder, so a
TypedArray and a DataView never round one value differently.
`typed_array_construct` is unchanged: it finds the new kind through the
constructor code table. *runtime\_function.c* routes the appended slots
to the cluster, and *runtime\_atomics.c* rejects the kind in
ValidateIntegerTypedArray. No heap kind or entry point is added.

The `resizable-array-buffer-harness` node moved `abiVersion` to `m5-134` for
a `"__proto__"` write guard in *runtime\_property.c* that
`annexb-object-accessors` removed in `m5-153`; both walks now reach the
ordinary setter.

### Clock and wakeup evidence

M5b node `nio-clock-wakeup-checkpoint` adds *runtime\_clock.c* and
*runtime\_clock\_posix.c* under
[ADR 0025](./adr/0025-native-clock-and-wakeup.md). `OseoClockAdapter` in
*oseo\_runtime.h* is the replaceable boundary: monotonic nanoseconds, epoch
real-time milliseconds, a deadline wait that may return early, a coalescing
wakeup that another thread may request, a capability record, and close. No
platform handle crosses it, and the deterministic test adapter under
*tests/native-io/* is not a runtime asset. `OseoContext` gains the adapter,
its state, the monotonic origin, the facility restriction bits, and a started
flag, and six generated-code boundary declarations install, restrict, open,
wake, read, and describe the realm's clock.

The Linux adapter waits in `ppoll` on an eventfd and the macOS adapter in
`kevent` on `EVFILT_USER`; both fall back to a nonblocking self-pipe and then
to a sleep with no wakeup, and real time falls back from `CLOCK_REALTIME` to
`time`. A missing monotonic clock is an owned `OSEO2001` diagnostic rather
than a real-time substitute.

The event loop now drops canceled head timers before it waits, waits through
the adapter until the earliest live deadline has elapsed, and caches that
elapsed time for the task it runs. Fixed probe, scheduler-harness, and
differential fixture evidence and generated schedules against an independent
model cover every facility configuration, idle CPU use, descriptor and thread
lifetime, wakeups, wall-clock jumps, failures, both specialization policies, a
guard miss, and collection forced at every safepoint. The node adds no code
ID, intrinsic, or heap kind and moves `abiVersion` to `m5-108`.

### TypedArray core evidence

M5b node `typed-array-core` keeps the view record unchanged and adds the
integer-indexed exotic operations to *runtime\_typed\_array.c*. One helper
classifies a canonical numeric key into an element index; `SIZE_MAX` stands for
a key that can never be valid.

The descriptor, property, primitive, enumeration, JSON, Proxy, and Object
built-in components call the component's element get, set, define,
own-property, and index-key helpers instead of their former boundary. The
own-key snapshots place the current indices ahead of the stored keys, and a
view's property vector never holds a canonical numeric key. The
receiver-provenance flag that let only a `[[Set]]` continuation reach a
TypedArray element through a trap-free Proxy is removed, because the view's
`[[DefineOwnProperty]]` now answers every definition.

The prototype accessors, `at`, `set`, `subarray`, and the three iterator
methods take twelve code IDs from the TypedArray range. `set` writes Number
elements through the same conversion as indexed stores, copies a same-kind
typed source with `memmove`, and snapshots a cross-kind source that shares the
target's buffer before converting it, so no step reads bytes it already
overwrote.

The Array component records the original `Array.prototype.toString` in the new
`OSEO_INTRINSIC_ARRAY_TO_STRING` slot, so the TypedArray cluster can share that
identity even when a program replaced the Array method first; the TypedArray
cluster's failure path now clears only its own slots. The component moves
`abiVersion` to `m5-109`; the value representation and the generated-code entry
points are unchanged.

### Single-agent Atomics evidence

M5b node `atomics-single-agent` adds `shared` to the ArrayBuffer record instead
of a second buffer kind, so the TypedArray, DataView, and collector paths that
already accept an ArrayBuffer value reach a SharedArrayBuffer unchanged. Only
the brand checks in *runtime\_array\_buffer.c* read it.

The SharedArrayBuffer constructor, accessors, `grow`, `slice`, and species
getter take seven code IDs from the ArrayBuffer range. `slice` shares the
ArrayBuffer bounds, species construction, and copy with a brand parameter.

The new *runtime\_atomics.c* takes built-in code range index 25 and reads a
view through three TypedArray component helpers: validation with the current
length, the out-of-bounds state with the current buffer length, and the element
size. It reads and writes element bytes through local copies, so no access
assumes an aligned block.

The `OSEO_HEAP_ATOMICS_WAITER` record roots one waiter's buffer, promise, and
timeout job. The context gains the collector-rooted head and tail of the
WaiterList FIFO, and a timer gains a `waiter` field so one queue holds both
`setTimeout` callbacks and waiter timeout jobs. A waiter job takes id 0, which
`clearTimeout` never matches.

Four public intrinsic slots hold `%SharedArrayBuffer.prototype%`,
`%SharedArrayBuffer%`, its species marker, and `%Atomics%`. The component moves
`abiVersion` to `m5-111`; the value representation and the generated-code entry
points are unchanged.

### Agent cluster evidence

M5b node `atomics-and-shared-memory` adds *runtime\_agent.c* under
[ADR 0026](./adr/0026-agent-clusters-and-shared-memory.md). A Shared Data Block
becomes a reference-counted record, `OseoSharedBlock`, that holds its bytes,
its current length, and its growable maximum. A SharedArrayBuffer object
references it instead of owning it. Every read of a shared buffer's length goes
through the block, so a grow in one agent is the length every agent observes.

The TypedArray, DataView, and ArrayBuffer components read the length through
the one inline accessor, and TypedArray `set` treats two objects over one block
as the same buffer.

The component takes built-in code range index 28 for the eight `$262.agent`
functions and is the second translation unit that asks for operating-system
interfaces beyond C11. It creates one POSIX thread per started agent and guards
every cluster state change with one mutex.

Exactly one agent holds the turn at a time, so no two threads touch a block, a
heap, or cluster state at once. A blocked agent waits in its own clock adapter,
and the agent that makes it ready wakes that adapter through `oseo_clock_wake`.

The context gains the agent record and the collector-rooted broadcast callback,
the Atomics waiter record gains its block and cluster entry, the runtime input
gains one source, and *oseo\_runtime.h* gains the agent program table and two
generated-code entry points, `oseo_test262_host_install` and `oseo_agent_hole`.
The component moves `abiVersion` to `m5-123`.

### Cross-realm evidence

M5c node `cross-realm-host` adds *runtime\_realm.c* under
[ADR 0027](./adr/0027-realms-beyond-the-initial-realm.md).

`OseoRealm` now holds the intrinsic table, the global this value, both literal
caches, and the Math.random state. `OseoContext` embeds its initial realm,
points at the running realm, and keeps the agent's heap, job queues, well-known
symbols, and registered symbol representatives shared by every realm. Every
runtime read of a realm-owned field goes through the running realm pointer.

A created realm is a heap record of the new kind `OSEO_HEAP_REALM`, which the
collector traces and whose caches it frees; a function's and a job's `realm`
slot and the running realm's record keep it alive.

`oseo_call_function` enters the callee's realm around every ordinary and
built-in [[Call]] and [[Construct]] and roots the realm it leaves until the
call returns. Generator resumptions and promise jobs enter their own realms,
and the GetPrototypeFromConstructor sites of the Array, ArrayBuffer, Boolean,
DataView, Date, Error, Iterator, Map, Number, Object, Promise, RegExp, Set,
String, TypedArray, and weak-collection components materialize their default in
GetFunctionRealm's realm.

The component takes built-in code range index 29 for `%eval%` and
`createRealm`. The intrinsic table gains `%eval%`, the global object installs
it, `%Function%`'s boundary diagnostic becomes `OSEO1001`, the runtime input
gains one source, and `abiVersion` moves to `m5-127`.

### TypedArray iterative methods evidence

M5b node `typed-array-iterative` adds the seven iteration methods to
*runtime\_typed\_array.c* without changing the view record or the component's
helper surface. Each method validates the receiver, snapshots the view length,
checks the callback, and reads every snapshot index through the existing
integer-indexed element getter, so a callback that detaches or shrinks the
buffer only makes later reads `undefined`. `map` reuses the component's
`typed_array_species_create` before its first callback, `filter` collects its
selected values and then species-creates with the captured count, and the
reduction pair walks the snapshot in either direction with the empty-view
rule. The seven methods take seven code IDs from the TypedArray range and add
no helper, intrinsic slot, heap kind, component, or generated-code entry
point; the component moves `abiVersion` to `m5-112`.

Fixed and generated native differential evidence at seed `0x60007400` covers
the seven methods over Number and BigInt kinds, default, null, and subclass
species, present and absent reduction initial values, and detach and shrink
during the first callback, under both specialization policies with collection
forced at every safepoint, a deliberate false-hint guard miss, and an
independent model of every callback and result. The node reviews all 398
paths under its seven inventory roots.

### Weak collection evidence

M5b node `weak-collections` adds *runtime\_weak\_collection.c* as the
runtime's forty-fifth reviewed asset and four heap kinds, 36 through 39, for
the source-visible `WeakMap`, `WeakSet`, `WeakRef`, and
`FinalizationRegistry` objects. Each embeds the ordinary object layout and
strongly traces exactly one collector record from the ephemeron checkpoint: an
ephemeron table, a weak reference, or a finalization registry. Collector
phases, phase order, and the no-allocation, no-callback rule are unchanged.

*runtime\_memory.c* extends those records rather than the phases. An
ephemeron table owns an open-addressed index from key address to entry, and
each entry gains an untraced back link, so source-level lookup and deletion
do not walk the chain. Deletion unlinks the entry and tombstones its slot at
once; when the collector unlinks an entry whose key died, it tombstones the
same slot without allocating, and the sweep frees the index with its table.
A finalization cell gains a weak unregister token that clears with the other
weak edges. Unregistration marks matching live and queued cells consumed, the
cleanup dequeue skips consumed cells, and registry compaction keeps a consumed
cell that is still queued alive until that dequeue.

The public context gains the KeptAlive set that `WeakRef` construction and
`deref` fill and that the collector marks as roots. *runtime\_promise.c* clears
it before every promise job. *runtime\_event\_loop.c* clears it before every
timer turn and after the script or a timer callback and the promise jobs it
enabled. It then runs one cleanup job per registry with queued records before
the next timer, including each timer an internal await drives.

The component, the four heap kinds, eighteen intrinsic slots, one built-in code
ID range, and the context fields move `abiVersion` to `m5-113`. No
generated-code entry point is added.

Fixed and generated native differential evidence, a native-only cleanup
observation, and sanitized fixed C evidence with the AArch64 Linux cross-link
cover the node under both specialization policies and collection forced at
every safepoint. The node reviews 249 paths from its four test262 inventory
roots and promotes 25 already reviewed `Map`, `Set`, and `Object` cases whose
last unmet prerequisite was a weak collection. Two of them, the `Map` and `Set`
value-domain cases, also needed the landed `typed-array-core` node.

### TypedArray search and join evidence

M5b node `typed-array-search-and-join` adds nine search and join methods to
*runtime\_typed\_array.c* without changing the view record or the component's
helper surface. Each method validates the receiver and snapshots the view
length before converting an argument or calling user code.

The predicate searches and `includes` read every visited snapshot index through
the existing integer-indexed element getter, and `indexOf` and `lastIndexOf`
add the integer-indexed presence test. `join` and `toLocaleString` append each
element's string into a host-memory `OseoStringBuilder`, so collection between
two appends cannot move the partial result. The stringifiers push the receiver
onto the context's existing array-string stack that *runtime\_array.c* and
*runtime\_primitive.c* already consult, which makes cross-component re-entry
render an empty string.

The nine methods take nine code IDs from the TypedArray range and add no
helper, intrinsic slot, heap kind, component, or generated-code entry point.
The component moves `abiVersion` to `m5-114`.

Fixed and generated native differential evidence at seed `0x60007600` covers
the ten methods over Number and BigInt kinds with `NaN`, signed-zero, and
infinite elements, plain and observably converted fromIndex, separator, and
locale inputs, and detach and shrink during the first callback or conversion.
It runs under both specialization policies, with collection forced at every
safepoint, a deliberate false-hint guard miss, and an independent model of
every observation. The node reviews all 356 paths under its ten inventory roots.

M5c node `typed-array-tolocalestring-arguments` makes `toLocaleString` call
every element method with no arguments, as ECMA-262 specifies, instead of
forwarding the rooted outer locales and options. The stringifier now roots one
fewer argument slot. The generated evidence compares Node.js and Deno with a
labeled ECMA-402 model and native output with an ECMA-262 model. Slot
`0x60007601` adds a dedicated element argument domain. The component's
`abiVersion` is unchanged.

### Symbol prototype and registry evidence

M5b node `symbol-intrinsic` completes *runtime\_symbol.c* with `Symbol.for`,
`Symbol.keyFor`, and the `%Symbol.prototype%` methods, description getter,
`Symbol.toPrimitive` method, and tag. The GlobalSymbolRegistry is a
process-wide open-addressed hash table of immutable UTF-16 keys guarded by an
atomic flag and never freed. `OseoContext` gains the `registered_symbols`
open-addressed table of representatives keyed by registry entry, whose every
slot the collector marks as a root, so each context keeps one Symbol per entry.

Symbol identity is the entry rather than the heap value. The shared
`same_registered_symbol` predicate in *runtime\_internal.h* joins two
representatives of one entry. Strict and loose equality in
*runtime\_primitive.c*, `oseo_internal_same_value` and
`oseo_internal_same_value_zero` in *runtime\_descriptor.c*, and
`oseo_internal_property_key_equal` in *runtime\_string.c* each consult it after
their pointer test fails, so Map, Set, and every property operation use the
same rule. The predicate reads only the two heap headers and their entry
pointers and stores nothing.

`oseo_internal_local_symbol` keeps the storage side of the same rule. The
property append paths in *runtime\_descriptor.c* and *runtime\_property.c*,
`map_append_entry` in *runtime\_map.c*, and `set_append` in *runtime\_set.c*
replace a registered symbol with the receiving context's own representative
before they store it. Every key a lookup probes is a value the probing context
owns, and a stored key outlives the context that first registered it.

A value position keeps whatever representative reached it. The collector traces
more than forty value fields across twenty heap kinds, from an ordinary
property value and an array element to a Map value, a WeakMap value, a settled
promise's result, and a suspended generator's saved slot. Every one of them
accepts an arbitrary value, so localizing at each store could not be complete.
A representative therefore outlives the context that created it.

The `retained` header flag in *runtime\_internal.h* names a representative and
the description it holds. `oseo_internal_retire_registered_symbols` takes every
flagged object out of a dying heap into a process-wide list that keeps it
reachable, and `oseo_context_destroy` calls it before its final collection, so
a store another context made stays readable and still names the same registry
entry. A retired object leaves with its mark set so no later collection traces
it.

Retiring costs one symbol and one string for each key the destroyed context
registered, so the retained total grows with the number of destroyed contexts
that used the registry, not with the number of keys. One context retains one
pair per key it registered; an embedder that creates and destroys contexts in a
loop retains one pair per context and key. Bounding it by the entry count
instead would need one process-owned representative per entry, which would
replace the per-context representative this component's identity rule is built
on, so the component keeps the cost.

A receiving context does still trace a foreign value while its own roots hold
one as an argument, and only the owning heap's own sweep clears a mark on that
heap. `oseo_context_destroy` therefore drops every mark through
`oseo_internal_clear_heap_marks` before that collection and frees the rest of
the heap whatever another context marked.

A build of the cluster that fails partway keeps the well-known symbols it
already created, because materializing the constructor materializes
`%Function.prototype%`, whose `[Symbol.hasInstance]` key no later build can
rewrite. A retry reuses those symbols and creates only the ones still missing.

The component takes six code IDs from the Symbol range and six intrinsic slots,
adds two internal helpers of its own and one collector helper in
*runtime\_memory.c*, and no heap kind, component, or generated-code entry
point, and moves `abiVersion` to `m5-116`.

### TypedArray mutation evidence

M5b node `typed-array-mutation` adds six mutation and copying methods to
*runtime\_typed\_array.c*. The component gains three file-static helpers and no
`oseo_internal_` entry: one resolves an element range's first Data Block byte,
one copies a same-kind element prefix between two views, and one builds the
same-kind result `with` and `toReversed` allocate through this realm's concrete
constructor rather than SpeciesConstructor.

Each method validates the receiver and snapshots the view length before
converting an argument. `fill` then revalidates unconditionally, and
`copyWithin` and `slice` revalidate only when their clamped count is positive,
so a detach throws a `TypeError` and a shrink clamps the write to the bytes the
Data Block still holds. `with` instead answers IsValidIntegerIndex against the
surviving view and throws a `RangeError`.

`reverse`, `toReversed`, the same-kind branch of `slice`, and the surviving
prefix of `with` exchange or copy raw bytes, which keeps a Float NaN payload
that the number representation would canonicalize. Only a cross-kind species
result converts one element at a time, and only that loop allocates, so it
re-reads both view records between elements.

The six methods take six code IDs from the TypedArray range and add no
intrinsic slot, heap kind, component, or generated-code entry point; the
component moves `abiVersion` to `m5-117`.

Fixed and generated native differential evidence at seed `0x60007900` covers
the six methods over Number and BigInt kinds with `NaN`, signed-zero, and
infinite elements, omitted, plain, infinite, fractional, negative, and
observably converted relative indices and element values, species and
same-type result construction, and detach, shrink, and grow during the first
argument conversion, under both specialization policies with collection
forced at every safepoint, a deliberate false-hint guard miss, and an
independent model of every observation. The node reviews all 258 paths under
its six inventory roots.

### TypedArray sorting evidence

M5b node `typed-array-sort` adds `sort` and `toSorted` to
*runtime\_typed\_array.c*. The component gains two file-static helpers and one
shared method body with no `oseo_internal_` entry.

The method body checks a supplied comparator for callability before it
validates the receiver, captures the validated length and every element, and
then runs a stable bottom-up merge sort over rooted Number or BigInt values.
The default comparison is numeric, places `NaN` after other Numbers and
negative zero before positive zero, and compares BigInts directly. A supplied
comparator is called with `undefined` as `this`, and its result passes through
ToNumber with `NaN` treated as equality; either abrupt completion stops before
writeback.

`sort` writes the sorted snapshot back to the receiver and returns that same
view. `toSorted` allocates a same-element-kind result before collecting the
source elements, ignores `constructor` and `Symbol.species`, writes the
snapshot to the new view, and returns it. Comparator-driven detach, shrink,
and grow therefore affect only the later in-place writes and the source
observation, not the already captured list or a `toSorted` result.

The two methods take two code IDs from the TypedArray range and add no
intrinsic slot, heap kind, component, or generated-code entry point; the
component moves `abiVersion` to `m5-121`.

Fixed and generated native differential evidence at seed `0x60007d00` covers
Number and BigInt kinds, numeric default, ascending, descending, equal, `NaN`,
and observably coerced comparator results, stable ordering, abrupt completion,
detach, shrink, and grow during the first comparison, in-place and copied
results, both specialization policies, collection forced at every safepoint,
a deliberate false-hint guard miss, and an independent model. The node reviews
all 47 paths under its two inventory roots.

### TypedArray statics evidence

M5b node `typed-array-statics` adds `%TypedArray%.from` and `%TypedArray%.of`
to *runtime\_typed\_array.c*, the last members of that component. It gains
five file-static helpers and no `oseo_internal_` entry: the two static method
bodies, TypedArrayCreateFromConstructor, which TypedArraySpeciesCreate now
calls instead of repeating Construct, ValidateTypedArray, and the
minimum-length check, an IteratorToList helper that the iterable construction
path shares, and a LengthOfArrayLike helper that the array-like construction
path wraps with its allocation-size check.

`from` validates its receiver and mapper before the `Symbol.iterator` lookup.
It collects an iterable source into a rooted argument list before
construction, and reacquires that list's view for each element because mapper
calls and conversions can collect. It reads an array-like source one index at
a time after construction. Both statics store through TypedArraySetElement, so
a detached, shrunk, or grown result only changes which writes land.

The component also retires its two deferred-surface queries,
`oseo_internal_typed_array_deferred_diagnostic` and
`oseo_internal_typed_array_deferred_own_keys_diagnostic`. It also retires the
calls in *runtime\_property.c*, *runtime\_primitive.c*, *runtime\_descriptor.c*,
and *runtime\_object\_builtin.c* that stopped lookup, `in`, own-property tests,
descriptor queries, deletion, and own-key walks at them. The methods take two
code IDs from the TypedArray range and add no intrinsic slot, heap kind,
component, or generated-code entry point; the component moves `abiVersion` to
`m5-124`.

Fixed and generated native differential evidence at seed `0x60008000` covers
array, array-like, iterable, and TypedArray sources, plain and converting `of`
arguments, four element kinds, no, scaling, and converting mappers, intrinsic,
derived, longer, shorter, and resizable receivers, detach, shrink, and grow of
the result during the first mapper call or conversion, both specialization
policies, collection forced at every safepoint, a deliberate false-hint guard
miss, and an independent model of stored values and event order. The node
reviews all 42 paths under its four inventory roots.

### Function prototype evidence

M5b node `function-prototype` completes the callable realm root in
*runtime\_function.c*. The component owns `call`, `apply`, `bind`, `toString`,
`Symbol.hasInstance`, bound-function state, source-text state, and the circular
`Function` constructor link. The shared primitive component delegates
`instanceof` to the callable right operand's `Symbol.hasInstance` method and
uses `oseo_internal_ordinary_has_instance` for the standard fallback.

The public function-kind and intrinsic tables expand, moving `abiVersion` to
`m5-48`. Fixed and generated native differential evidence covers descriptors,
bound calls and construction, source forms, custom has-instance dispatch, both
specialization policies, deliberate shape-guard misses, and forced collection.
The node reviews all four of its declared test262 inventory roots.

### Array constructor evidence

M5b node `array-constructor` makes `Array` a replaceable intrinsic value and
completes its realm cluster in *runtime\_array.c*. The component owns the
length-argument constructor, `Symbol.species`, `from`, `of`, and `isArray`.
`Array.from` shares the iterator component and closes an active iterator when
mapping or indexed definition becomes abrupt. Both collection statics use the
ordinary construction ABI for a constructible receiver and fall back to a
realm array otherwise. Unadmitted pre-ES2015 Array prototype methods have
descriptor-complete boundary functions that retain an explicit unsupported
capability until their own graph nodes land.

The public intrinsic table expands, moving `abiVersion` to `m5-61`. Fixed and
generated native differential evidence covers descriptors, sparse length
construction, generic receivers, iterator closing, both specialization
policies, false hints, deliberate shape-guard misses, and forced collection.
The node reviews only its declared Array test262 inventory roots.

### Object-family split evidence

The M5b preparation unit divided the 3,168-line *runtime\_object.c* into
eight translation units totaling 3,263 lines. The 95-line growth is the
per-unit include lines, the ownership comment each file now carries, and
the statements re-wrapped to stay at or below 80 columns after eleven
helpers took the longer `oseo_internal_` names:

| Component                    | Lines |
| ---------------------------- | ----- |
| *runtime\_string.c*          | 114   |
| *runtime\_object.c*          | 285   |
| *runtime\_property.c*        | 549   |
| *runtime\_descriptor.c*      | 405   |
| *runtime\_array.c*           | 472   |
| *runtime\_object\_builtin.c* | 728   |
| *runtime\_arguments.c*       | 311   |
| *runtime\_enumeration.c*     | 399   |

The split moved function bodies without editing them. Comparing the
token streams of every function before and after, the only differences
are inserted line breaks and braces around single-statement `if` bodies
that the 80-column rule required. External text symbols across the
family grew from 42 to 53, which is exactly the eleven promoted helpers:
`oseo_internal_ascii_string`, `oseo_internal_string_equal`,
`oseo_internal_property_key_equal`, `oseo_internal_array_index`,
`oseo_internal_string_own_property`,
`oseo_internal_own_property_index`, `oseo_internal_remove_property`,
`oseo_internal_grow_properties`,
`oseo_internal_cell_backed_property`,
`oseo_internal_require_property_key`, and
`oseo_internal_set_array_length`. No public declaration in
*oseo\_runtime.h* was added, removed, or changed.

`abiVersion` stays `m5-43`. It names the generated-code ABI contract
*oseo\_runtime.h* declares, and that contract is untouched. The archive
reuse key already hashes every asset's name, kind, and contents, so a
source reorganization invalidates a cached archive without a version
bump.

On `linux-x86_64-gnu`, the pinned test262 subset reports
`tests=4861/4861 pass=2934`, unchanged from the ratchet baseline.

### Evidence compared with the baseline

With the same pinned Zig, strict C11 warnings, and sanitizer
configuration on `macos-aarch64`:

 -  external text symbols grew from 110 to 124: the 110 public
    declarations are unchanged, and the 14 `oseo_internal_` helpers are
    the intended cross-component mechanism;
 -  the sanitized runtime archive is 994 KiB across eight objects,
    against the 876 KiB single baseline object; the growth is the
    expected duplication of `static inline` value helpers and sanitizer
    metadata across translation units;
 -  the `console.log("hello")` fixture executable is 1.2 MiB against the
    1.1 MiB baseline, with identical observable output;
 -  JavaScript observations are unchanged: the complete differential
    fixture corpus, the pinned test262 manifest with canonical digest
    `sha256:d4345fd27f1f2c4099197b28b2249e0c2943d42ffd8f2a8dedcb36ccc367ac34`,
    and the target parity record all pass unmodified.

### Closing verification

The clean-checkout verification ran on macOS AArch64 from a fresh
detached Git worktree of the commit that recorded the ownership rules,
with dependencies installed by `mise deps` into the fresh tree. All of
the following passed in order with no failure or interruption:

1.  `mise run check`;
2.  `mise run test`, covering the Node.js and Deno package tests, the
    host-native differential fixtures with the AArch64 Linux cross-link
    and strict-warning and sanitizer policies, the architecture probes,
    and the pinned test262 subset;
3.  `mise run test:property:native`;
4.  `mise run test:property:extended` at ten times the ordinary case
    budget under both hosts.

In the compared symbol and size metrics, the only differences from the
recorded baseline are the ones explained above: the fourteen intended
`oseo_internal_` symbols, and the archive and fixture growth from
per-unit duplication of `static inline` value helpers and sanitizer
metadata.

Continuous integration then confirmed the same result on both supported
execution targets:
[run 29688299958]
at commit `918535a` passed the repository check job, all six
bootstrap-host test jobs, and both native jobs, with
`test-native (ubuntu-latest, linux-x86_64-gnu)` and
`test-native (macos-15, macos-aarch64)` each running `mise run check`,
`mise run test`, and `mise run test:property:extended` green. This
closes the plan.

[run 29688299958]: https://github.com/dahlia/oseo/actions/runs/29688299958


Baseline before extraction
--------------------------

The baseline was recorded on the commit that introduced this document, with
`mise run check` and `mise run test` passing from the same working tree on
macOS AArch64. The baseline native observations are the checked-in records
at that commit: the reviewed differential fixture corpus in
*tests/native.ts* (Node.js, Deno, specialization-disabled, and
specialization-enabled native execution with selected forced-collection
fixtures and the AArch64 Linux cross-link) and the pinned test262 manifest
*tests/test262/results.yaml* with canonical digest
`sha256:d4345fd27f1f2c4099197b28b2249e0c2943d42ffd8f2a8dedcb36ccc367ac34`
and its digest-pinned target parity record
*tests/test262/target-parity.yaml*. The migration must reproduce these
observations unchanged.

### Runtime assets

`@oseo/runtime-c` publishes one versioned runtime input with
`abiVersion` `m5-4` and exactly two reviewed assets, in this order:

1.  *native/oseo\_runtime.h*, 550 lines, kind `header`;
2.  *native/runtime.c*, 5,566 lines, kind `source`.

`RuntimeInput.assets` can already describe more than one source, but
`NativeBuildInput` carries a single `runtimeSourcePath`, and the CLI,
`@oseo/testkit`, and the Zig adapter select exactly one C source. The
package check requires both *native/oseo\_runtime.h* and
*native/runtime.c* in the packed npm artifact; it does not reject
additional native assets.

### Generated-code ABI declarations

*oseo\_runtime.h* declares the complete generated-code boundary:

 -  the `OseoValue`, `OseoStatus`, `OseoFunctionKind`, `OseoResult`,
    `OseoRootFrame`, `OseoContext`, `OseoFunctionDispatcher`,
    `OseoPromiseState`, `OseoPropertyAttributes`, and `OseoPropertyCache`
    types, with `OseoContext` and `OseoRootFrame` layouts fully visible
    and `OseoHeapObject` forward-declared as an opaque type;
 -  four `static inline` guarded-path primitives: `oseo_value_is_smi`,
    `oseo_value_unbox_smi`, `oseo_smi_try_add`, and `oseo_value_box_smi`;
 -  110 function declarations, every one defined exactly once in
    *runtime.c*.

### Archive symbols

Compiling *runtime.c* alone for `macos-aarch64` with the repository's
pinned Zig, strict C11 warnings, and the address and undefined-behavior
sanitizers yields 110 external text symbols. Every external symbol uses the
`oseo_` prefix and matches one declaration in *oseo\_runtime.h*; no
internal helper leaks external linkage. The same translation unit defines
110 `static` file-local helpers plus six `static` forward declarations
(`to_number`, `own_descriptor`, `promise_method_function`,
`timer_array_string`, `timer_delay_number`, and
`timer_default_array_string`), each naming a helper defined later in the
same file.

### Selected sizes

With the sanitizer configuration above on `macos-aarch64`:

| Artifact                                  | Size    |
| ----------------------------------------- | ------- |
| *runtime.o* (single translation unit)     | 876 KiB |
| `console.log("hello")` fixture executable | 1.1 MiB |

### Property budgets

The ordinary gate runs the reviewed per-property case floors from
[*PLAN-PT.md*](../PLAN-PT.md): 1,000 cases for pure model properties, 250
for compiler-stage properties, and 10 for native compile-and-execute
properties, using the checked-in seed set. The extended tier
(`mise run test:property:extended`) runs ten times the ordinary budget at
large size with seeds 1592590337, 1592590338, and 1592590339.

### Dependency inventory

The single translation unit groups its 220 function definitions into the
responsibilities named by the plan. The observed
cross-responsibility dependencies that shape the internal header are:

 -  Value tagging, kind predicates, and heap-object casts are used by every
    responsibility and are small enough to remain inline.
 -  GC-managed heap allocation and publication (`allocate_heap_bytes`,
    `publish_heap`) are called by every responsibility that creates heap
    objects; collection and tracing must see every heap kind. Root slot
    arrays, object property storage, coercion text buffers, and
    timer-conversion string buffers are separate direct `calloc`, `malloc`,
    or `realloc` allocations with their own cleanup paths. The complete
    accounting and ownership of those allocations is planned in
    [*PLAN-GC.md*](../PLAN-GC.md).
 -  Coercions (`to_number`, `value_string`, `ascii_string`) are called from
    object semantics (array length, property keys, descriptors) and from
    operators, console output, and timer argument conversion.
 -  Generic property access calls back into promise code:
    `oseo_object_get` materializes `then`, `catch`, and `finally` through
    `promise_method_function`. This object-to-promise edge is the one
    planned cycle to resolve or document during extraction.
 -  Promise job execution is entered from two scheduler paths: entry-task
    and event-loop checkpoints call `oseo_jobs_drain`, while a timer turn
    drains through `jobs_drain_until` together with the rejection
    checkpoint. Timers and `await` call back into promise construction and
    function dispatch.
 -  Function creation builds on ordinary objects, and generic dispatch is
    invoked from promises, timers, and the event loop through the
    context's function dispatcher.
