ADR 0039: Native operation completion model
===========================================

Status
------

Accepted on 2026-12-29. The maintainer closed gate `G-NIO` with this record,
as the [rollout status](../evidence/ffi-rollout/STATUS.md) says, and named
the positioned file read as its first consumer.
[Unit F4-09](../evidence/ffi-rollout/WORK-GRAPH.md#f4-09-completion-contract)
of the FFI rollout proposed it on the same day with a candidate that only
test fixtures composed.

The model is part of the default runtime from runtime ABI `m5-171`. The
[F4-09 record](../evidence/ffi-rollout/F4-09.md#what-a-program-without-operations-pays)
shows what a program that starts no native operation pays for it.

The record closes the operation, completion, and cancellation part of
delivery item 1 of [*PLAN-NIO.md*](../../PLAN-NIO.md), which
[ADR 0025](./0025-native-clock-and-wakeup.md) left open. Buffers beyond one
copied result, backend selection, and the trace loader of item 5 stay open.
One question is left for the maintainer:
[what a failed wakeup should do](#a-wakeup-that-fails).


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

Each paragraph names the choice this record makes first.

*Postpone, and keep the model behind a fixture boundary.* The record was
proposed in that state. It cost nothing in the default runtime and kept the
evidence replayable, but no built-in could be asynchronous until a model was
accepted.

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
work graph notes. The runtime marks the promise when the operation is
prepared. From then on `then()` allocates the reaction's job together with the
reaction, and settlement only links those jobs into the microtask queue. A
reaction whose job cannot be reserved is not attached and does not mark the
promise as handled. A promise without the mark takes the existing path after
one comparison.

*One completion per task, alternating with due timers.* Delivering every
ready completion in one task would let microtasks of one operation observe
another operation's settlement before a checkpoint, and would starve timers
under a steady stream. Always preferring timers starves completions the same
way. The loop runs at most one task in a turn and alternates the two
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
that nobody is listening to. Here only the producer's post is terminal. A
request sets a flag and calls the bridge's `cancel` hook, and the mapping sees
whether the caller asked, so a requested cancellation can reject with the
caller's reason and an unrequested one with an error. The cost is that a
backend that ignores the request keeps the promise pending until it completes.

*Reuse the clock adapter's wakeup.* A separate primitive, such as a condition
variable, would duplicate the wait that ADR 0025 selected and would have to be
merged with timer deadlines again. The owner arms the adapter under the
queue lock only while it is about to wait, and a post wakes it only then.

*Map results in a compiled entry or in C, through one hook.* The class of an
operation carries a `settle` function with the signature of a private entry.
A returned value resolves the promise and a thrown value rejects it. The
fixture maps through compiled JavaScript and through C with the same
scenarios.

*A failed mapping is a host diagnostic.* When the result buffer cannot be
allocated, the delivery rejects with a value the caller reserved at start and
allocates nothing more. When the mapping itself runs out of memory, the
delivery task returns the `OSEO2001` diagnostic and the promise stays pending,
as an allocation failure does elsewhere in the runtime. Taking the reserved
rejection in that case too is possible and would be a second decision.

*Offer and claim, not a context argument.* A generated adapter passes a
provider the arguments of its descriptor and nothing else, so a bridge cannot
be told which promise it serves or which context called it. The wrapper
therefore offers the operation around its promise before the call, and the
bridge claims the innermost offer of its thread. A descriptor argument for
the operation would have needed a new carrier in the adapter generator and
would have put a runtime pointer into a binding declaration. The offer is an
activation of the trusted entry, like a scratch lease, so every exit of the
entry withdraws an offer that nothing published.

*Reach the unit through hooks.* The event loop, the collector, and teardown
call the unit through a table of functions that a context's first operation
installs. With direct calls, every executable would link the unit although
most programs start no operation. With the hooks, such a program links none
of it and pays one comparison at each of those points.


Evidence
--------

 -  *packages/runtime-c/native/runtime\_ffi\_completion.h* and
    *runtime\_ffi\_completion.c* are the unit.
    *runtime\_private\_operation.h* declares what the private module
    `oseo:private/operation` gives a trusted entry.
 -  Six assets changed for it: *oseo\_runtime.h*, *runtime\_internal.h*,
    *runtime\_core.c*, *runtime\_memory.c*, *runtime\_event\_loop.c*, and
    *runtime\_promise.c*.
 -  *tests/native-io/deterministic-completion.c* is the deterministic source.
    It posts from the owning thread or another one, before the start returns
    or later, and reports each terminal state.
 -  *tests/fixtures/ffi-completion/* holds the binding declaration, three
    compiled entries, and three native drivers.
 -  *tests/runtime-ffi-completion.test.ts* and
    *tests/property/ffi-completion.property.test.ts* run them.
 -  *docs/evidence/ffi-rollout/f4-09/* compares the runtime with the one of
    the base revision.

The [F4-09 record](../evidence/ffi-rollout/F4-09.md) lists the commands, tool
versions, and results.


Observed results
----------------

All runs are on Linux AMD64. macOS has not run any of this.

 -  Every scenario passes through the C mapping, through compiled entries
    with C glue, and through a compiled wrapper without glue. Each path runs
    with and without a collection at every safepoint. The Linux check that
    replaces the clock's descriptor runs once, on the first path, and the
    refusal after a claim runs only through the wrapper.
 -  ThreadSanitizer, through `zig cc -fsanitize=thread`, reports nothing for
    the whole composed program. With the lock removed from the post in a
    scratch copy of the candidate, it reported the race there.
 -  A start that fails at any of its allocations publishes nothing and
    attempts no later allocation. Once the realm's intrinsics exist, the
    fixture's start makes 2 allocations with the C glue, 16 through the
    two-step entry, and 18 through the wrapper.
 -  With two reactions attached and the result buffer refused, the count of
    allocation attempts from the refusal through settlement and the queueing
    of both jobs is zero, and both reactions receive the reserved rejection in
    registration order.
 -  An ordinary promise makes the allocation attempts it made at runtime ABI
    `m5-170`, and a program without native operations prints the same output
    and links no symbol of the unit.
 -  The generated schedules match an independent model of the contract.

Two assumptions are untested: that the alternation rule is fair enough for
real backends, and that one mutex is cheap enough at real completion rates.
No backend exists to measure either.


Decision
--------

The contract is:

 -  `oseo_internal_ffi_operation_prepare()` reserves a record, a token, the
    token's table slot, and the roots. The first two roots are a pending
    promise without reactions and the fallback rejection. It marks the
    promise as owned. `oseo_internal_ffi_operation_abandon()` undoes it before
    publication. A promise that gained no reaction meanwhile is ordinary
    again, and another operation can be prepared around it. One that gained
    a reaction keeps the reserved jobs and can only be settled.
    `oseo_internal_ffi_operation_publish()` cannot fail and allocates
    nothing.
 -  A trusted entry reaches the same steps through `oseo:private/operation`.
    `offerOperation(promise, fallback, state)` prepares an operation without
    a class and returns its token. The bridge that the entry then calls
    takes it with `oseo_internal_ffi_operation_claim()`, which gives the
    operation its class and request, and publishes it.
    `withdrawOperation()` abandons an offer that was not published, and so
    does every exit of the entry. `cancelOperation(token)` is the cancel
    request.
 -  An operation tells its bridge the context and the queue through
    `oseo_internal_ffi_operation_context()` and
    `oseo_internal_ffi_operation_queue()`. A producer calls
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
 -  An accepted post whose wakeup fails stays accepted. The queue counts it
    and the owner delivers it when its wait next returns.


A wakeup that fails
-------------------

A post wakes the owner only while the owner is about to wait or waits. The
proposal listed one case it could not close: the clock adapter refuses the
wakeup although it has the facility, the post is already accepted, and the
owner keeps waiting.

On Linux the platform adapter writes to its eventfd, or to its pipe when the
eventfd could not be created. It treats `EAGAIN` as a wakeup that is already
pending and retries `EINTR`. Every other error requires that the descriptor
is no longer the adapter's own, which means that other code in the process
closed or replaced it. The fixture produces that state. While the owner
blocks, another thread puts a read-only descriptor in the eventfd's place and
then posts. In 18 of 18 rounds the wakeup failed, the post was accepted, and
the completion was delivered when a 150 ms timer ended the wait. With the
deterministic clock and a `wake` that refuses, the delivery happens at the
timer's deadline and before the timer's own task. Without a timer the
deterministic clock reports a wait that nothing can end, where the platform
adapter would block, and the completion is delivered by the next run of the
loop. The macOS adapter triggers a kqueue user event. Its failures have not
been observed.

This unit decides three things.

 -  The post keeps its result: `true` means accepted. A producer that learned
    of the failed wakeup could do nothing about it, because the completion
    already belongs to the queue.
 -  The queue counts those posts in `OseoOperationCounts.failed_wakeups`, so a
    test or a later diagnostic can see them.
 -  The owner's wait stays unbounded. A bound would make every program with
    an operation in flight wake periodically, which the adapter of ADR 0025
    never does, to cover a state that on Linux needs a corrupted descriptor.

What the runtime should do beyond counting is the maintainer's choice,
because the alternative to counting ends the process and the runtime has no
call to `abort()` today.

 -  Keep the landed behavior. The completion is delivered late, at the next
    deadline. Without a deadline the platform adapter keeps waiting, and the
    completion is delivered only if something else ends the wait, such as a
    later post whose wakeup works.
 -  Stop the process when a wakeup fails, with a message on standard error.
    [libuv aborts][libuv-async] when the write of `uv_async_send()` fails,
    [Go throws][go-netpoll] in `netpollBreak()`, and
    [Tokio panics][tokio-unpark] in the I/O driver's `unpark()`. This makes
    the failure visible but cannot catch a descriptor number that was closed
    and then reused, where the write succeeds on another file.
 -  Bound the wait while an operation is in flight, at the cost above.

The unit recommends keeping the landed behavior until the macOS adapter's
failures are known. If its trigger can fail without a corrupted descriptor,
for example for lack of kernel memory, stopping the process becomes the
better choice, because the hang would then be reachable by a correct program.

[libuv-async]: https://github.com/libuv/libuv/blob/v1.x/src/unix/async.c
[go-netpoll]: https://github.com/golang/go/blob/master/src/runtime/netpoll_epoll.go
[tokio-unpark]: https://github.com/tokio-rs/tokio/blob/master/tokio/src/runtime/io/driver.rs


Consequences
------------

The unit is two headers and one source file in *packages/runtime-c/native/*.
On `linux-x86_64-gnu`, `OseoContext` gains one pointer and `OseoPromise` one
byte that fits in its padding.

 -  A start binding can be one call that returns a status. The wrapper
    offers the operation first, so the call allocates nothing after the
    bridge published it, and the wrapper withdraws the offer when the status
    is not zero. The fixture's `start()` has the descriptor
    `(int, in ubytes[size], size_t) -> int`. The two-step start that the
    proposal needed still works and stays in the fixture.
 -  A bridge needs no C glue to learn its promise or its context. The
    fixture's wrapper is compiled JavaScript that creates the promise,
    offers the operation, and calls the binding.
 -  An entry offers one operation at a time. Offers of nested entries form a
    stack on the thread, and a claim takes the innermost one.
 -  A cluster agent cannot own an operation, because an idle agent waits on
    its cluster's condition variable and not on the clock adapter. The
    runtime refuses the start with a diagnostic.
 -  The runtime's internal await of a promise does not deliver completions.
    Only the final loop of `oseo_event_loop_run()` does.
 -  The end of a delivery task calls F4-07's
    `oseo_internal_ffi_handles_drain()`. It is the fourth point at which the
    resource of an abandoned handle is released, after handle creation,
    `close()`, and teardown. A timer task still does not drain.
 -  The operation record is where the context snapshot that
    [ADR 0022](./0022-async-context-boundary.md) reserves would be stored, as
    one more root. The runtime does not store one.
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
 -  A wakeup that fails although the adapter has the facility delays an
    accepted completion until the owner's wait returns, as
    [described above](#a-wakeup-that-fails). An observed failure of that
    kind in a correct program reopens the choice made there.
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
