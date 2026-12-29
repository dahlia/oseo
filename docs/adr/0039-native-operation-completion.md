ADR 0039: Native operation completion model
===========================================

Status
------

Proposed, 2026-12-29, by
[unit F4-09](../evidence/ffi-rollout/WORK-GRAPH.md#f4-09-completion-contract)
of the FFI rollout. The maintainer has not frozen the I/O completion model,
so gate `G-NIO` is closed and this record decides nothing yet.

Until it is accepted, the default runtime contains no part of the model. The
candidate lives under *tests/native-io/completion-candidate/*, only test
fixtures compose it, and it takes no runtime ABI number. The default runtime's
assets, archive key, and behavior are the ones of the base revision; the
[F4-09 record](../evidence/ffi-rollout/F4-09.md#the-default-runtime-is-unchanged)
shows how that was checked.

Acceptance would close the operation, completion, and cancellation part of
delivery item 1 of [*PLAN-NIO.md*](../../PLAN-NIO.md), which
[ADR 0025](./0025-native-clock-and-wakeup.md) left open. Buffers beyond one
copied result, backend selection, and the trace loader of item 5 stay open
either way.


Context
-------

A native operation that finishes later needs four things the runtime does not
have: a place to keep what the operation holds alive, a way for another thread
to report the outcome, a point in the event loop where that outcome becomes a
promise settlement, and a rule for what cancellation and teardown mean.

Three earlier results constrain the answer.

 -  [ADR 0025](./0025-native-clock-and-wakeup.md) gave the scheduler one
    blocking wait and one wakeup that another thread may request. It did not
    say what a wakeup delivers.
 -  [F4-08](../evidence/ffi-rollout/F4-08.md#limits-for-later-units) found
    that resolving a promise with an object reads `then`, that nothing stops
    a second settlement except the promise's own state, and that queueing the
    reaction jobs allocates after the promise is already settled.
 -  [F4-05](../evidence/ffi-rollout/F4-05.md) returns a status and its outputs
    as a fresh array that the adapter allocates after the provider returns.

The *Asynchronous binding sketch* of [*PLAN-FFI.md*](../../PLAN-FFI.md)
states the target: reserve before publishing, deliver only after the owning
task returns, treat a failed submission after publication as a completion, and
release native result storage once on every terminal path.


Required contract
-----------------

 -  An operation has a token that is unique for the life of its context.
 -  Any thread may report the outcome. The report cannot fail for lack of
    memory and cannot be lost because a queue is full.
 -  Exactly one outcome is delivered for each published operation, or none if
    the context is destroyed first. A late or repeated report is refused and
    touches no freed memory.
 -  Delivery is one task on the thread that owns the context. It never runs
    inside the call that published the operation. It ends with the microtask
    and rejection checkpoints of a timer task.
 -  Cancellation is a request that races the outcome. It never frees native
    state that a producer may still use.
 -  The operation keeps its promise and the values its mapping needs alive
    while it is in flight, under forced collection as well.
 -  After the native call has succeeded, a failure to allocate its result
    cannot leave the promise pending or drop a reaction. A failure inside
    the mapping ends the run with a host diagnostic.
 -  A context can be destroyed with operations in flight. The queue stays
    valid until every producer has let go of it.
 -  A promise that no operation owns allocates and behaves as it does today.
 -  A deterministic source can stand in for every producer, so the contract
    has an oracle that does not depend on kernel timing.


Alternatives considered
-----------------------

Each paragraph names the choice this record proposes first.

*Postpone, and keep the model behind a fixture boundary.* This is the state
the record is in. It costs nothing in the default runtime and keeps the
evidence replayable, but no public built-in can be asynchronous until the
maintainer accepts a model.

*Name an operation by queue and token, not by record address.* The work
graph's sketch passes the producer a record pointer and returns nothing. A
producer that posts twice, or after teardown, would then write through freed
memory, and the runtime could not tell it so. With a token the queue looks the
operation up under its lock and answers `false`. The cost is one hash probe
for each post, and a second function for producers:
`oseo_ffi_completion_queue_release()`.

*Reserve at start, not at completion.* The completion slot is part of the
operation record, and the token table is grown when the record is prepared.
A producer therefore never allocates in order to post, and the queue has no
capacity to exhaust. Allocating a node at post time would be simpler but turns
memory pressure on a worker thread into a lost completion.

*Reserve reaction jobs only for a promise an operation owns.* Reserving for
every promise would change the allocation profile of all promise code, as the
work graph notes. The candidate marks the promise when the operation is
prepared. From then on `then()` allocates the reaction's job together with the
reaction, and settlement only links those jobs into the microtask queue. A
reaction whose job cannot be reserved is not attached and does not mark the
promise as handled. A promise without the mark takes the existing path after
one comparison.

*One completion per task, alternating with due timers.* Delivering every
ready completion in one task would let microtasks of one operation observe
another operation's settlement before a checkpoint, and would starve timers
under a steady stream. Always preferring timers starves completions the same
way. The candidate runs at most one task in a turn and alternates the two
sources while both have work, starting with the completion.

*Resolve through the ordinary promise resolve steps.* The result is a fresh
`ArrayBuffer`, so resolving reads `then` from it once, and user code that
defined `ArrayBuffer.prototype.then` runs inside the delivery task. This is
what a web platform promise does. The operation is already terminal and its
native state released before that read, so the user code cannot corrupt it.
Fulfilling directly would avoid user code in the task but would make these
promises differ from every other one.

*Cancellation as a request.* The alternative is to settle the promise the
moment the caller cancels and to drop the later completion. That gives two
writers of the terminal state and leaves native storage owned by a producer
that nobody is listening to. In the candidate only the producer's post is
terminal. A request sets a flag and calls the bridge's `cancel` hook, and the
mapping sees whether the caller asked, so a requested cancellation can reject
with the caller's reason and an unrequested one with an error. The cost is
that a backend that ignores the request keeps the promise pending until it
completes.

*Reuse the clock adapter's wakeup.* A separate primitive, such as a condition
variable, would duplicate the wait that ADR 0025 selected and would have to be
merged with timer deadlines again. The candidate arms the adapter under the
queue lock only while the owner is about to wait, and a post wakes it only
then.

*Map results in a compiled entry or in C, through one hook.* The class of an
operation carries a `settle` function with the signature of a private entry.
A returned value resolves the promise and a thrown value rejects it. The
fixture maps through compiled JavaScript and through C with the same
scenarios.

*A failed mapping is a host diagnostic.* When the result buffer cannot be
allocated, the candidate rejects with a value the caller reserved at start and
allocates nothing more. When the mapping itself runs out of memory, the
delivery task returns the `OSEO2001` diagnostic and the promise stays pending,
as an allocation failure does elsewhere in the runtime. Taking the reserved
rejection in that case too is possible and would be a second decision.


Probe evidence
--------------

 -  *tests/native-io/completion-candidate/runtime\_ffi\_completion.h* and
    *runtime\_ffi\_completion.c* are the candidate unit.
    *default-runtime.patch* is its change to six default assets:
    *oseo\_runtime.h*, *runtime\_internal.h*, *runtime\_core.c*,
    *runtime\_memory.c*, *runtime\_event\_loop.c*, and *runtime\_promise.c*.
 -  *tests/native-io/completion-candidate.ts* applies the patch by content to
    copies outside the repository and composes the runtime.
 -  *tests/native-io/deterministic-completion.c* is the deterministic source.
    It posts from the owning thread or another one, before the start returns
    or later, and reports each terminal state.
 -  *tests/fixtures/ffi-completion/* holds the start and mapping entries, the
    binding declaration, and three drivers.
 -  *tests/runtime-ffi-completion.test.ts* and
    *tests/property/ffi-completion.property.test.ts* run them.

The [F4-09 record](../evidence/ffi-rollout/F4-09.md) lists the commands, tool
versions, and results.


Observed results
----------------

All runs are on Linux AMD64. macOS has not run any of this.

 -  Every scenario passes through the C mapping and through the compiled
    entries, with and without a collection at every safepoint, in checked and
    optimized builds, under Node.js and Deno, and under GCC's address and
    undefined-behavior sanitizers.
 -  ThreadSanitizer, through `zig cc -fsanitize=thread`, reports nothing for
    the whole composed program. With the lock removed from the post in a
    scratch copy, it reports the race there.
 -  A start that fails at any of its allocations publishes nothing and
    attempts no later allocation. The fixture's start has 2 allocations with
    the C glue and 16 through the compiled entry once the realm's intrinsics
    exist.
 -  With two reactions attached and the result buffer refused, the count of
    allocation attempts from the refusal through settlement and the queueing
    of both jobs is zero, and both reactions receive the reserved rejection in
    registration order.
 -  An ordinary promise makes the same allocation attempts at every step in
    the default runtime and in the candidate, and a program without native
    operations prints the same output from both.
 -  1,200 generated schedules at the large size match an independent model of
    the contract.

Two assumptions are untested: that the alternation rule is fair enough for
real backends, and that one mutex is cheap enough at real completion rates.
No backend exists to measure either.


Decision
--------

Nothing is decided. If the maintainer accepts this record, the contract is:

 -  `oseo_internal_ffi_operation_prepare()` reserves a record, a token, the
    token's table slot, and the roots. The first two roots are a pending
    promise without reactions and the fallback rejection. It marks the
    promise as owned. `oseo_internal_ffi_operation_abandon()` undoes it before
    publication. `oseo_internal_ffi_operation_publish()` cannot fail and
    allocates nothing.
 -  A bridge takes a queue reference on the owning thread. A producer calls
    `oseo_ffi_completion_post()` with the queue, the token, a status, a
    32-bit detail, and owned storage. An accepted post transfers the storage.
    A refused one leaves it with the caller. A post that carries storage for
    a class without a release function is refused.
 -  The event loop treats a published operation as it treats a timer for
    liveness. A turn delivers the oldest posted completion as one task, or
    runs one due timer, or waits.
 -  Delivery checks the reported count against the storage, the class
    bounds, and the runtime's `ArrayBuffer` data limit, copies the bytes into
    a fresh `ArrayBuffer`, releases the storage
    and the bridge's request, and then settles the promise through the class
    mapping. While an operation owns a promise, nothing else can settle it.
    After its checkpoints the task releases the handle resources that
    F4-07's collector queued.
 -  `oseo_internal_ffi_operation_request_cancel()` is accepted once for a
    published operation that has not been delivered.
 -  Destroying the context asks every unasked operation to stop, closes the
    queue, releases posted storage, and drops the context's queue reference.
    Memory is freed when the last producer releases its reference.


Consequences
------------

Landing the candidate means moving the two files into
*packages/runtime-c/native/*, applying the patch, adding the assets, taking
the next ABI number, and listing the symbols. `OseoContext` gains one pointer
and `OseoPromise` one byte.

 -  A start binding needs two steps. F4-05's adapter allocates its result
    array after the provider returns, so a single call cannot publish and then
    return without allocating. The fixture reserves in a call that returns
    `[status]` or `[0, token]` and publishes in a second call that returns
    nothing. A descriptor that lets one adapter do both in order would remove
    the second call.
 -  No descriptor or private intrinsic yet hands a promise to a bridge or a
    context to a provider. The fixture uses C glue for that. A public built-in
    needs one of the two before it can start an operation from compiled code.
 -  A cluster agent cannot own an operation, because an idle agent waits on
    its cluster's condition variable and not on the clock adapter. The
    candidate refuses the start with a diagnostic.
 -  The runtime's internal await of a promise does not deliver completions.
    Only the final loop of `oseo_event_loop_run()` does.
 -  The end of a delivery task calls F4-07's
    `oseo_internal_ffi_handles_drain()`. It is the fourth point at which the
    resource of an abandoned handle is released, after handle creation,
    `close()`, and teardown. A timer task still does not drain.
 -  The operation record is where the context snapshot that
    [ADR 0022](./0022-async-context-boundary.md) reserves would be stored, as
    one more root. The candidate does not store one.
 -  An operation always keeps the loop alive. There is no way to unreference
    one.
 -  Count bounds belong to the class, not to one operation, and the detail is
    one 32-bit integer.


Failure modes and replacement triggers
--------------------------------------

 -  A consumer that needs several completions from one operation, such as a
    stream, does not fit a record with one slot.
 -  A backend that completes faster than one task at a time can deliver needs
    a batch rule, and the alternation with timers would have to be revisited
    with measurements.
 -  A producer that cannot take a mutex, such as a signal handler, cannot
    post.
 -  A target whose clock adapter has no wakeup cannot start an operation at
    all.
 -  A wakeup that fails although the adapter has the facility leaves an
    accepted completion queued while the owner waits without a deadline. The
    post cannot report it, and the candidate does not detect it. The platform
    adapter fails that way only when a write to its own descriptor fails. A
    bounded wait while operations are in flight would remove the case at the
    price of idle wakeups.
 -  macOS AArch64 execution, exclusive-host timing, and the full gates are
    open. A failure there reopens the affected part.
 -  Accepting a production backend's completion property into a gate still
    requires the versioned trace loader of
    [*PLAN-PT.md*](../../PLAN-PT.md). The property added here generates only
    schedules for the deterministic source.


Links
-----

 -  [ADR 0012](./0012-native-event-loop.md) defines the event loop and its
    tasks.
 -  [ADR 0022](./0022-async-context-boundary.md) reserves the context
    snapshot.
 -  [ADR 0025](./0025-native-clock-and-wakeup.md) defines the wait and the
    wakeup this model uses.
 -  [*PLAN-FFI.md*](../../PLAN-FFI.md) and [*PLAN-NIO.md*](../../PLAN-NIO.md)
    state the requirements.
 -  The [F4-09 record](../evidence/ffi-rollout/F4-09.md) holds the evidence.
