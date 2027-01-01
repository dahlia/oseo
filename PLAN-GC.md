Garbage collector evolution plan
================================

Sanitizer evidence (2026-09-17): historical Zig 0.16.0 runs did not
provide ASan coverage. The separate Linux host C sanitizer lane now verifies
instrumentation; its measured scope is recorded in the
[activity audit](docs/sanitizer-activity.md). This does not retroactively
validate earlier gates or establish macOS ASan coverage. Zig address
self-checks remain TODOs.


Status
------

Oseo completed [M5](./docs/m5c-closure/m5-exit-report.md) and the
[follow-up language work](./docs/m5c-closure/language-exit-report.md) with a
precise, non-moving, stop-the-world mark-and-sweep collector. It uses linked
root frames and supports weak collections and finalization. In ordinary runs,
the runtime collects only when it destroys the context.

The next checkpoint keeps that collector and adds memory accounting, automatic
collection under allocation pressure, and a checked heap limit. The tracer will
visit mutable slots, and the compiler will identify live roots at each
safepoint. This work has no numbered milestone. Any decision to move objects
awaits measurements from the current language corpus and representative M6
workloads.

The [delivery order](#delivery-order) targets a production collector in 2027.
Start each dependent task as soon as its prerequisites pass, even if that
moves the entire schedule forward. The
[runtime experiments](./PLAN-PERF.md#runtime-experiments) measure how much
allocation remains after changes to strings, numeric code and ownership.

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-BACKEND.md*](./PLAN-BACKEND.md),
[ECMAScript 2026 language profile](./docs/language-profile-es2026.md),
[*PLAN-M6.md*](./PLAN-M6.md), [*PLAN-NIO.md*](./PLAN-NIO.md),
[*PLAN-PT.md*](./PLAN-PT.md), [*PLAN-WASM.md*](./PLAN-WASM.md),
[ADR 0006](./docs/adr/0006-root-stack-and-safepoints.md), and
[ADR 0008](./docs/adr/0008-object-layout-and-shapes.md). If evidence changes
one of those contracts, update the affected document in the same change.


Goal
----

Oseo needs one collector implementation for every native program backend that
shares the current object model. The compiler owns the semantic facts needed
for collection: safepoints, live heap-bearing values, heap stores, and any
metadata required to find or update those values. A backend chooses how to
encode those facts. The runtime owns allocation, tracing, collection policy,
spaces, barriers, and memory limits.

The current C11 backend may keep linked root frames while another backend uses
stack maps or a different private frame layout. Both must expose equivalent
roots to the same runtime collector and pass the same liveness evidence.
Adding a backend does not create another heap or another collector policy.
A target with an incompatible memory model, such as a future WebAssembly
strategy that uses host-managed references, requires its own representation
decision under [*PLAN-WASM.md*](./PLAN-WASM.md) rather than an accidental copy
of the native collector.

Each agent has its own heap. All realms in that agent share it under
[ADR 0026](./docs/adr/0026-agent-clusters-and-shared-memory.md) and
[ADR 0027](./docs/adr/0027-realms-beyond-the-initial-realm.md).
Measure how many objects survive after the compiler eliminates avoidable
allocations. Those lifetimes will help determine whether a copying nursery
would save enough tracing to cover relocation, barriers and promotion.


Non-goals
---------

This plan does not replace the reference collector merely because a more
advanced algorithm exists. It does not select Immix, a semispace collector,
MMTk, or a concurrent design by name before a probe reaches the entry criteria
below.

The plan does not introduce conservative stack scanning. Conservative retention
would weaken Oseo's precise tagged-value contract, hide missing roots, and make
moving collection harder to validate.

It does not define a stable public embedding or native-addon API. Heap layouts,
root encodings, barriers, and handles remain private while the language and
runtime profiles are expanding.

Garbage collection is not the lifetime mechanism for operating-system
operations. Files, sockets, mappings, executable artifacts, and in-flight
buffers keep explicit close, completion, and ownership rules. Collection may
make an unreachable wrapper eligible for cleanup, but a finalizer cannot prove
that a kernel or worker has stopped using a resource.

This plan adds no JavaScript APIs. The
[M5 language profile](./docs/language-profile-m5.md) records the original
coverage of `WeakMap`, `WeakSet`, `WeakRef`, and `FinalizationRegistry`.
Changes to collection policy must preserve their observable semantics.


Implemented baseline
--------------------

The current collector:

 -  `OseoValue` tags identify heap references precisely;
 -  generated functions register contiguous root slots in linked frames;
 -  the runtime context owns persistent roots for jobs, promises, timers,
    intrinsics, symbols, and errors;
 -  every implemented heap kind has explicit tracing;
 -  marking uses an iterative work list, so deep and cyclic graphs do not
    recurse on the native stack;
 -  collection can run at every declared safepoint; and
 -  ordinary tests exercise allocation and root-budget failures.

Native builds enforce strict warnings. The
[sanitizer audit](./docs/sanitizer-activity.md) identifies which runs actually
instrumented the runtime.

The baseline is deliberately simple. Each published object joins one allocation
list, each object is allocated separately, and every collection marks all
reachable objects before sweeping the complete list. Ordinary allocation
triggers collection only in the force-every-safepoint mode. Root slot arrays,
property vectors, argument storage, coercion buffers, and similar auxiliary
allocations use separate allocation and cleanup paths.

Root storage is also conservative within the precise protocol. MIR and the C
backend reserve slots from broad function-level value and argument counts.
That is safe, but it can scan dead slots, retain dead values until a frame
returns, and make wide functions consume more root budget than their live set
requires.

These costs do not yet justify a particular replacement. They define the first
measurements and refactorings.


Collector invariants
--------------------

Every collector policy preserves the following rules:

 -  JavaScript object identity and observable behavior do not depend on a
    physical address;
 -  every operation that may collect is a declared safepoint;
 -  every live heap-bearing value is discoverable at each safepoint;
 -  raw object, field, property-entry, shape, buffer, and code pointers do not
    survive a safepoint unless an accepted contract pins them;
 -  a helper does not collect after producing an unpublished, unrooted result;
 -  every heap kind defines its size, edges, and owned cleanup before allocation
    can collect it;
 -  compiler-owned metadata is validated before generated code or a late
    artifact can run;
 -  specialization does not change root visibility, barrier behavior,
    allocation failure, or collection results; and
 -  exceeding a memory, root, or collector work limit produces an owned failure
    at the documented boundary.

Collection remains private and unobservable except through specified language
features such as weak references or finalization. Test counters and
diagnostic records are removed before differential output comparison.


Ephemeron and finalization checkpoint
-------------------------------------

M5b introduced weak edges in two steps. The `ephemeron-tracing-checkpoint`
implemented tracing, clearing, and cleanup scheduling in the runtime.
The `weak-collections` component exposed those operations to JavaScript.

One marked ephemeron table strongly reaches its entry records but not their
keys or values. An entry discovered before its key parks on a collector-only
list owned by the key object. When the key becomes reachable, the collector
activates every waiting value on the ordinary worklist. This computes the
fixed point without repeated full passes. A key-value cycle with no independent
strong path therefore dies, while an activated value may reveal a key that
activates another table.

The collector follows each table's entry chain to find and clear entries.
JavaScript lookups use a separate index.

Only after that fixed point does the collector clear an unmarked weak target
and unlink an ephemeron entry whose key stayed unmarked, so the same sweep
reclaims the entry record and a churning table does not grow. Marked
finalization registries then publish dead-target cells to one collector-owned
FIFO. Each collection sorts its newly eligible cells by their realm-wide
registration ordinal and appends that batch to the FIFO. The FIFO retains the
registry and holdings as strong edges and is itself a context root until the
scheduler consumes each record. A record the scheduler has consumed is unlinked
from its registry at the next collection so a long-lived registry does not
retain one dead cell per registration.

Collection performs no allocation and invokes no callback during those phases.
The private cleanup dequeue writes the registry and holdings into caller-owned
root slots without collecting. The native event loop runs cleanup jobs at a
later checkpoint. This separation keeps forced collection at every safepoint
sound because the collector never invokes user code.

Each ephemeron table owns an open-addressed index keyed by heap address, and
each entry carries an untraced back link. A source-level delete unlinks its
entry and tombstones the index slot immediately. When the collector unlinks an
entry whose key died, it tombstones that slot in the same pass without
allocating.

Finalization cells carry a weak unregister token that clears with the other
weak edges. Unregistration marks matching live and queued cells consumed; the
cleanup dequeue skips a consumed cell, and compaction keeps a consumed cell
that is still queued alive until then.

The private inspection helper reads a weak target without retaining it.
Constructing a `WeakRef` or calling `WeakRef.prototype.deref()` adds a live
target to the context's `KeptAlive` root set. The job queue clears it before
every promise job, so each reaction ends the set of the script, timer callback,
or earlier reaction before it, including the reactions an internal await drains.

The native event loop clears it again after the script or a timer callback and
every promise job it enabled, and the same checkpoint then runs one cleanup job
per registry before the next timer. Every timer turn also clears the set before
its callback, because an internal await can drive a timer turn directly. Such an
await runs the same cleanup checkpoint before each timer turn it drives while
its promise stays pending, so a record one of its timers queues runs before the
next. Its drains stop once that promise settles, and the outer loop runs any
remaining work.

Jobs follow each registry's oldest record in the FIFO, and a job consumes every
record of its registry, including one queued while it runs, before promise jobs
drain. Ordering by registration ordinal therefore holds among the records one
collection publishes, not across collections.

Collection currently runs only when forced at every safepoint or when a context
is destroyed, so in an ordinary run no weak target clears and no cleanup job
runs. A pressure-driven collection trigger remains the policy work this plan
owns.

The context counts its published ephemeron tables, weak-reference records,
finalization registries, and finalization cells until its sweep removes them.
These exact owner-local counts let collection skip a weak-edge clearing,
cleanup scheduling, or registry compaction scan only when that scan has no
applicable records. Consuming or unregistering a cell does not decrement its
count before sweep. Ordinary root tracing, ephemeron fixed-point tracing,
phase order, sweep, and every forced collection remain unchanged. In
particular, an empty local count cannot bypass tracing of foreign records
reached through roots. Runtime ABI `m5-137` records the context layout.


Tracing and object metadata
---------------------------

The first structural change replaces value-only marking with mutable slot
visiting. A tracer must receive the address of each `OseoValue` edge rather
than a copied value:

~~~~ c
visit_slot(visitor, &object->prototype);
visit_slot(visitor, &object->properties[index].value);
visit_slot(visitor, &frame->slots[index]);
~~~~

A non-moving collector can mark through the same interface. A moving collector
can rewrite the slot after forwarding its referent. Root frames, context roots,
object fields, indexed storage, continuation state, and runtime-owned queues
all use this one slot contract.

Heap-kind dispatch moves behind a reviewed descriptor table. A descriptor
records enough information to:

 -  identify fixed and variable object size;
 -  enumerate strong `OseoValue` slots;
 -  classify weak or ephemeron edges;
 -  release non-GC storage owned by the object;
 -  identify large, pinned, executable-artifact, or other special treatment;
    and
 -  support heap verification without duplicating the tracing switch.

Descriptors remain private runtime data. Generating their repetitive parts from
one checked heap-kind schema is preferable once enough kinds exist to justify
the generator. Hand-written special cases may remain where layout or cleanup is
genuinely irregular, but the descriptor inventory must still prove that every
published kind is covered.

Native data that cannot contain `OseoValue` edges need not become a managed
object. Its owner must nevertheless report its bytes, cleanup path, and
relationship to heap reachability. Static matcher tables and read-only program
metadata are examples. Dynamic matcher artifacts, resizable backing stores, and
loaded code records need explicit owners before they can outlive a call.


Root metadata and backend boundary
----------------------------------

MIR records the live heap-bearing values at each safepoint. A compiler pass
validates those live sets, assigns reusable root locations, and clears a
location when its value is no longer live. Function-wide root counts remain a
checked storage bound, not a substitute for safepoint liveness.

The C11 reference path may continue to push one linked frame around a generated
function or a bounded region. Its slot stores must reflect the compiler-owned
live sets. A later backend may encode the same facts in stack maps, spill
locations, callee-save registers, or smaller shadow frames. The runtime sees a
`RootEnumerator` behavior, not a backend name.

A root-liveness replay compares the MIR live set at every possible collection
with the roots reported by the generated artifact. It covers normal calls,
abrupt exits, cleanup regions, constructors, suspension, resumption, runtime
callbacks, and late artifacts when those capabilities land. A backend cannot
infer missing liveness by scanning generated machine code.

The compiler also identifies every heap store that may need a barrier. The
initial non-generational collector emits no barrier work, but pointer-bearing
stores should pass through a small owned operation or an equally inspectable
lowering rule before a generational probe begins. Direct assignments scattered
through generated and runtime code are not a safe barrier insertion strategy.


Production mark-and-sweep checkpoint
------------------------------------

The first checkpoint keeps objects non-moving and collection stop-the-world.
It adds the policy and accounting missing from the reference implementation
before changing the collection algorithm.

The runtime records requested, committed, live, and peak bytes. It distinguishes
managed object bodies, managed backing stores, root storage, collector
metadata, and native or external storage retained on behalf of heap objects.
A separately allocated property vector must still be counted as a cost even
when the object header is small.

Ordinary allocation triggers collection from an explicit policy based on bytes
allocated since the last collection, the previous live size, a minimum growth
allowance, and the configured heap limit. Exact constants are measurement
inputs, not ABI. Tests can replace the adaptive policy with a deterministic
threshold.

Record one owner for each physical allocation. For shared native storage,
record the physical allocation once. Until a sharing policy is approved, charge
its full size against each holding agent's limit and report those charges
separately. Reserve space before allocation, including overlapping buffers
during growth. Check all size arithmetic. Commit each successful resize
separately. For example, if the string table grows `entries` but fails to grow
`hashes`, the larger `entries` buffer still counts even though the logical
capacity has not changed. Release only the unused reservation.

Start with a growth allowance equal to the larger of a minimum increment
and a fraction of the last live size, capped by the remaining budget.
Allocation debt schedules collection at the next declared safepoint.
It never allows a request to exceed the hard limit. If the request itself
would exceed the limit, collect only if the site is a declared safepoint
with complete roots. Otherwise refuse the request. Recheck the limit
before allocating. For a real allocation failure at a safe site, collect and
retry once. Allow at most one full collection per request, including a
collection before allocation. If recovery has already run, the retry fails, or
the site cannot safely collect, return the owned failure. Audit roots and
reacquire raw pointers on every retry path.

Preserve the allocation order in the reference failure tests. An injected
failure returns immediately. In
[the heap fixture](./tests/fixtures/runtime-heap.c), failure on the second
attempt must leave the count at two. Inject failures at each variant's own
allocation sites as well. Test recovery from resource pressure separately,
including both outcomes of the retry.

Each collection records:

 -  reason and collector policy;
 -  heap bytes and object counts before and after collection;
 -  roots and heap slots visited;
 -  mark, sweep, and total pause time;
 -  reclaimed objects and bytes;
 -  auxiliary and external bytes retained by live owners;
 -  high-water marks and configured limits; and
 -  target, backend, specialization, sanitizer, and workload identity.

These observations are private diagnostics. Ordinary programs do not read them.

The first checkpoint may retain one native allocation per object. A separate
allocator probe compares that baseline with pages and size classes for small
objects plus a large-object path. A page allocator lands only with evidence for
allocation throughput, sweep cost, committed memory, fragmentation, sanitizer
coverage, and both supported execution targets.


Collector test modes
--------------------

One stress switch cannot expose every class of collector defect. The native
and property harnesses should support these explicit modes:

 -  ordinary adaptive collection;
 -  full collection at every declared safepoint;
 -  a tiny deterministic heap or allocation-debt threshold;
 -  collection before a selected allocation count;
 -  deterministic allocation and root-budget failure;
 -  heap verification before and after collection; and
 -  barrier and remembered-set verification once a generational probe exists.

Moving probes add forced evacuation, forced promotion, and pinned or
large-object cases. Incremental probes add a deterministic slice schedule.
Parallel or concurrent probes retain the thread schedule facts needed to
distinguish a reproducible semantic failure from an unrecorded race.

The heap verifier checks headers, kind descriptors, object extents, slot tags,
allocation-space membership, forwarding state where applicable, remembered
edges, root-frame links, and accounting totals. It must be callable from tests
without changing the source program's behavior.


Measurement corpus
------------------

Collector comparisons use complete behaviors rather than allocation
microbenchmarks alone. The initial corpus includes:

 -  the native differential fixtures with both specialization policies;
 -  deep, wide, cyclic, and heavily shared object graphs;
 -  closures, exceptions, constructors, modules, promises, continuations,
    queues, timers, and top-level `await`;
 -  grammar-generated programs and applicable test262 cases for the
    current language profile, including weak collections and finalization;
 -  regular expression objects, matcher artifacts, work areas, and results; and
 -  compiler-core functions admitted by the self-hosting profile.

M6 adds long-running server-style workloads with events, abort state, streams,
fetch buffers, Web Crypto, WebAssembly, native completions, and idle periods.
M7 contributes representative package graphs and file workloads. Dynamic
artifact and REPL probes enter only after their own loader and lifetime
contracts are accepted.

Allocation-only probes remain useful for isolating allocator cost, survival
curves, promotion, remembered-set traffic, and fragmentation. They cannot by
themselves justify a project-wide collector migration.


Measurements and retained evidence
----------------------------------

Every retained run names the source revision, target, program backend,
collector implementation and policy, specialization mode, sanitizer mode,
workload, warmup rule, repetition count, and host load assumptions.

The measurement record includes:

 -  allocation count, requested bytes, committed bytes, peak resident memory,
    and allocation throughput;
 -  live bytes after each full collection and survival by object kind;
 -  root slots reserved, reported, live, and visited;
 -  collection count, causes, total collector time, maximum pause, and pause
    percentiles;
 -  bytes traced, swept, copied, promoted, and pinned where applicable;
 -  remembered-set size, barrier executions, dirty-card work, and verified
    old-to-young edges;
 -  free-space distribution, large-object bytes, and measured fragmentation;
    and
 -  workload throughput and tail latency outside collection.

Measurements separate collector improvement from semantic or build changes.
A faster run that drops forced-collection, sanitizer, target, or differential
coverage is not comparable evidence. A lower pause that raises memory beyond a
reviewed bound records the tradeoff rather than being reported as an
unqualified win.


Ownership and storage reuse
---------------------------

[Perceus]
uses ownership and the last use of each value to place reference count
operations. The garbage-free result assumes a cycle-free model. In
[Koka's list example], an unshared node can supply the storage for the next
result. A JavaScript `Array.prototype.map()` callback can read the original
array after earlier iterations. Rewriting those elements in place would change
what it sees. Start with private BigInt intermediates instead.

[Perceus]: https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf
[Koka's list example]: https://koka-lang.github.io/koka/doc/book.html#sec-fbip

### Separate copying from reuse

Compare three builds at the same revision. B is the verified production
mark-and-sweep baseline. In D, write an addition result directly into fresh
storage instead of copying temporary limbs in `publish_bigint()`. Compare D
with B first. If the remaining allocations still matter, compare D with D
plus the static reuse experiment U. If direct construction is impractical,
compare U with B and report the different control.

In U, compute last uses backwards over normal, exceptional, cleanup, loop,
suspension and resumption edges. Track fresh storage, aliases, outstanding
borrows and escapes forwards to a fixed point. At joins require the same
proof on every incoming edge. Treat a helper that can return an input as
creating an alias. Discard the proof on an unknown call, capture, heap
store, reentry or suspension. A type annotation cannot establish ownership.

Before reusing storage, establish exclusive ownership across all
realms, suspended frames, callbacks and runtime roots in the agent. Exclude
shared native storage. Keep a borrowed value's owner rooted through the
borrow. Check that each exit transfers or releases ownership exactly once
and no later read uses the old value. In B and U, releasing a root leaves
reclamation to tracing. Reject invalid metadata before execution. When
proof fails, use the ordinary allocation path.

The [BigInt storage contract](./PLAN-BIGINT.md#collector-ownership) applies
before any destructive experiment. Keep physical capacity separate from
normalized length. Check sign, carry, resource limits and input overlap
before consuming storage. Finish all fallible work before the first write.
Allow no safepoint during the update. Preserve the allocation header and
list membership and never publish the same block twice.

For `const t = x + 1n; return t + 2n;` with `x` equal to `7n`, force a
collection between operations, recover `8n` from the root and check that the
result is `10n`. Returning `[t, t + 2n]` must preserve `[8n, 10n]`. Exercise
cross-realm aliases, input-returning helpers and carries that need more
space. Record rejection reasons, avoided bytes and the cost of the checks.

### When counting might help

If static analysis often loses track of genuinely exclusive values, first
simulate counts for a closed set of immutable leaves. Compare every copy,
transfer and release with an independent enumeration of owning slots across
the agent. Temporary root copies and borrows do not create owners. A single
mismatch stops the experiment. The side table must hold weak entries and
remove each entry before the allocator can reuse its address.

Only then consider counted reuse (H), which pays for real count updates. Permit
reuse only with one owner, no outstanding borrow and no escape. Permanently
exclude exposed values and unknown or saturated counts. Tracing still
determines reachability. Compare against U or, where U cannot apply, the same
path in D or B with counting disabled.

A heap-wide Perceus variant (P2) would require evidence across several heap
kinds and an audit of every call, queue, helper and heap store. Estimate the
cost of retaining the replacement before releasing the old reference,
draining zero-count candidates iteratively and handling weak observers
before reuse. Full tracing would still have to collect unreachable cycles,
resolve ephemerons and rebuild survivor counts without double decrements.
Counts cannot act as roots. Record maximum pause, release depth and peak
queue length where applicable. Defer implementation to a separate decision.


Generational collector investigation
------------------------------------

A generational probe begins only when the production mark-and-sweep checkpoint
has complete accounting and representative workloads show all of the
following:

 -  allocation or full-heap collection consumes a material part of a reviewed
    workload;
 -  survival measurements show a useful short-lived population;
 -  root and slot tracing can update mutable locations;
 -  heap stores pass through an auditable barrier boundary;
 -  the native I/O buffer decision defines copying, pinning, or native storage;
    and
 -  both supported execution targets can run the probe with the required
    sanitizers and metadata checks.

The first moving probe should keep its scope narrow: a bump-allocated copying
nursery, a non-moving old generation, and a separate large-object path. Objects
that exceed a measured size, require a stable address, or own incompatible
native storage bypass the nursery. Promotion age and nursery size remain policy
inputs.

The remembered set records old-to-young edges. The probe compares card marking
with any simpler precise set only if both use the same compiler-owned store
inventory. A verification mode scans the old generation after each minor
collection and fails if an edge was missing from the remembered set.

In verification builds, scan for missing old-to-young edges before
evacuation as well. Give a movable young object a single reference from
an old field, force it to move and verify both the new address and the
field's value. Rebuild or repair address-based ephemeron and `KeptAlive`
indexes before the mutator resumes. Reject the probe if it cannot preserve
these lookups.

Relocation uses forwarding state and updates every root and heap slot through
the slot visitor. A copied object cannot leave a stale interior pointer,
property entry pointer, matcher work pointer, or runtime queue pointer behind.
The existing rule that raw pointers are reacquired after a safepoint remains
mandatory.

An architecture decision selects, defers, or rejects the generational design.
It records nursery organization, promotion, barriers, large objects, pinned
objects, interior pointers, target metadata, failure behavior, and rollback to
the non-moving reference collector.


Old-generation and latency candidates
-------------------------------------

The first generational probe does not need a sophisticated old generation.
Page-based non-moving mark-and-sweep keeps native ownership and diagnosis
simple. Later evidence may open narrower investigations:

| Evidence                                           | Candidate investigation                               |
| -------------------------------------------------- | ----------------------------------------------------- |
| sweep time or fragmentation dominates              | segregated pages, lazy sweep, or a mark-region design |
| long full-collection pauses dominate               | incremental old-generation marking                    |
| collector CPU limits throughput on multicore hosts | parallel marking or sweeping                          |
| pause remains unacceptable after incremental work  | concurrent old-generation collection                  |
| explicit root traffic dominates generated code     | denser shadow frames or backend stack maps            |
| copying native buffers dominates I/O workloads     | bounded pinning or a dedicated stable buffer space    |

Incremental marking requires a barrier and a deterministic slice model.
Concurrent collection additionally requires a memory model, mutator
coordination, root handshakes, shutdown rules, sanitizer strategy, and race
replay evidence. Neither enters because a server runtime is expected to be
concurrent eventually. Tail-latency measurements must identify the pause that
the added machinery is meant to remove.

An Immix-style or other mark-region old generation is a candidate only after
the page baseline measures fragmentation and evacuation opportunity. Fully
compacting the old generation is not the default assumption because native I/O
and future host integration benefit from an explicit stable-address boundary.


External collector toolkits
---------------------------

An external toolkit such as [MMTk] may be probed after Oseo has the same
runtime boundaries that an external collector would require: mutable slot
tracing, root enumeration, object-size and layout descriptors, barrier hooks,
allocation slow paths, and target-specific build support.

The probe compares integration size, build and distribution cost, supported
targets, available policies, diagnostics, sanitizer behavior, and the amount of
Oseo-specific fast-path code retained in generated or runtime C. A no-collection
or mark-sweep binding is useful boundary evidence, not proof that a production
policy is ready.

The internal interfaces should not copy one toolkit's public types. Oseo must
remain able to keep its reviewed C collector when a toolkit lacks a target,
complicates static distribution, or cannot express the private object and
failure contracts.

[MMTk]: https://www.mmtk.io/


Relationship to other tracks
----------------------------

The language profiles record standards coverage. The production mark-and-sweep
checkpoint leaves those compatibility counts unchanged. This plan covers
collection policy, memory accounting, tracing metadata, and measurements.
New heap kinds must use the descriptor and slot contracts.

M6 supplies the first long-running web workloads likely to expose retained
memory and tail pauses. API components still own their JavaScript roots and
resource cleanup. A collector optimization cannot replace an explicit abort,
stream, fetch, or shutdown lifetime.

[*PLAN-WASM.md*](./PLAN-WASM.md) owns WebAssembly stores, instances, linear
memories, tables, globals, references, wrappers, and compiled artifacts. This
plan owns their managed-slot tracing, native and external byte accounting,
stable-address or pinning costs, and collector verification. Linear bytes are
not scanned as `OseoValue` slots, while tables or globals that retain JavaScript
references must expose mutable slots through the ordinary tracing contract.

[*PLAN-NIO.md*](./PLAN-NIO.md) owns operation completion and native buffer
lifetime. This plan owns stable heap addresses, pinned spaces, and the
collector cost of any pinning choice. The first native I/O implementation may
prefer runtime-owned native storage so moving collection does not wait for a
general pinning API.

[*PLAN-BACKEND.md*](./PLAN-BACKEND.md) owns program code generation. This plan
owns the collector and the behavior through which a backend reports roots and
barrier sites. A backend replacement and a collector replacement are separate
decisions even when one probe shares stack-map evidence with the other.

[*PLAN-DYN.md*](./PLAN-DYN.md) and [*PLAN-REPL.md*](./PLAN-REPL.md) own loaded
code publication and lifetime. This plan supplies tracing and companion-table
rules that can retain an artifact through live functions, continuations,
frames, jobs, and diagnostics. Raw instruction pointers never become ordinary
heap edges.

[*PLAN-REGEXP.md*](./PLAN-REGEXP.md) owns matcher artifacts and work areas.
Dynamic artifacts report their managed and native bytes through this plan's
accounting contract. Static read-only artifacts do not enter the movable heap
merely to reuse object tracing.

[*PLAN-PT.md*](./PLAN-PT.md) owns generators, shrinking, replay, execution
tiers, and retained property failures. This plan adds collector modes, heap
verification, liveness replay, barrier verification, and measurement fields to
that shared infrastructure.


Decision and replacement triggers
---------------------------------

The non-moving reference collector remains available until an accepted
decision says otherwise. A trigger opens an investigation; it does not choose
the result.

 -  unbounded ordinary heap growth shows that the production mark-and-sweep
    checkpoint is required before more long-running workloads are admitted;
 -  allocation cost or full-heap collection exceeds a reviewed throughput or
    pause budget;
 -  measured short-lived allocation makes nursery collection likely to avoid
    substantial old-heap work;
 -  fragmentation or sweep cost exceeds the recorded page or object-list
    baseline;
 -  M6 or M7 tail latency repeatedly exceeds a reviewed budget because of a
    named collector phase;
 -  root traffic or explicit-frame size exceeds a reviewed code-size, memory,
    or call-cost budget;
 -  a native I/O or late-artifact consumer needs a stable-address contract that
    current native copying cannot satisfy within its budget; or
 -  a supported target or backend cannot provide required collector metadata
    safely through the current encoding.

An isolated microbenchmark, an unrecorded production impression, or preference
for a collector family is not a replacement trigger.


Delivery order
--------------

The [2027 roadmap](./ROADMAP.md#garbage-collector-track) gives target
windows. Advance immediately when the evidence is ready. A late baseline
reduces the scope of the experiments. It never reduces the required checks.

### Establish the baseline

Freeze the measurement schema and record a short run of the reference
collector with an external stop limit. Land accounting and safepoint audits
before enabling automatic collection in private builds. Add mutable slots,
descriptors, MIR root replay, dead-slot clearing and the verifier in
separately reviewable changes. Run every [exit check](#exit-criteria)
before freezing B as the control. Repeat a fixed live workload and compare
bytes and object counts just after full collections. Investigate unexplained
growth by owner. If only resident memory grows, separate native buffers
from fragmentation.

### Choose one further collector experiment

Run the [ownership comparisons](#ownership-and-storage-reuse) and measure
survival again. Choose at most one additional memory prototype under the
[selection rules](./PLAN-PERF.md#screening-and-acceptance).

 -  Try H if simulated counts agree and enough exclusive leaves remain.
 -  Try pages or size classes (G2) if allocation, sweeping or fragmentation
    dominates.
 -  Try a copying nursery (G3) only after the
    [entry criteria](#generational-collector-investigation) pass with
    representative M6 evidence. First inventory pointer stores without adding
    barrier work to B. Test forced promotion, remembered sets, pinned and large
    objects on both execution targets.

If none qualifies or the probe cannot finish in this stage, keep B. Record
the missing evidence and what would reopen the choice.

### Verify the default and recovery

Compare the remaining configuration with B on long runs at the same
revision. Record a provisional choice and its maintenance cost in an ADR.
Obtain the required layout and collector decisions before adoption. Run
the full ordinary, standards, property, sanitizer, target and workload
corpus before changing a default. Keep the default change in its own commit.
Rehearse rebuilding with B and replaying the same input in a fresh process.
Do not convert a running heap. If B itself fails, restore the last verified
artifact and leave the production checkpoint open.

Confirm the choice during the
[combined workload checks](./PLAN-PERF.md#combined-workloads). Preserve
negative results and minimal reproductions even when experimental code is
removed. Incremental work, parallelism, concurrent collection, stack maps and
general pinning still require their own measured triggers.


Documentation changes
---------------------

The production mark-and-sweep checkpoint updates [*DESIGN.md*](./DESIGN.md),
[*docs/runtime-components.md*](./docs/runtime-components.md), runtime package
documentation, and contributor commands that exist at that point. It records
the selected allocation policy and limits without turning private constants
into language guarantees.

A moving or generational decision updates ADR 0006 or supersedes its
collector-specific part with a new record. It also updates ADR 0008 where
object headers, layout identity, or metadata movement changes. Backend,
native-I/O, dynamic-artifact, and REPL records change only when their own
encoding or lifetime contracts are affected.

[*ROADMAP.md*](./ROADMAP.md) records whether this track is at the reference,
production mark-and-sweep, ownership or allocator experiments, generational
investigation, or selected implementation stage. Public CLI documentation names
collector or heap options only after they are supported and tested interfaces.


Exit criteria
-------------

The production mark-and-sweep checkpoint is complete when:

 -  ordinary execution collects from a documented adaptive policy and respects
    a checked heap limit;
 -  managed, auxiliary, root, collector, and external memory are accounted
    without double counting;
 -  an eligible failed allocation collects and retries once before returning
    an owned failure;
 -  every heap kind uses mutable slot tracing and the complete descriptor
    inventory;
 -  safepoint liveness, root location reuse, and dead-slot clearing are
    validated against generated C;
 -  heap verification and every required collector test mode pass;
 -  cycle observations and workload measurements are reproducible on Linux
    AMD64 and macOS AArch64, with AArch64 Linux retaining compile-link and
    structural evidence; and
 -  `mise run check`, `mise run test`, the applicable native tasks, and the
    extended property task pass from a clean checkout.

A later collector investigation is complete when its trigger, baseline,
candidate, target support, memory tradeoff, pause and throughput results,
failure behavior, and maintenance cost are retained, and an accepted
architecture decision selects, defers, or rejects it. This track remains a
living plan after any one decision because M6, M7, dynamic artifacts, and
self-hosting will add new allocation and lifetime evidence.
