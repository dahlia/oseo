Native I/O plan
===============

Historical Zig 0.16.0 runs did not provide ASan coverage. The separate Linux
host C sanitizer lane now verifies instrumentation; its measured scope is
recorded in the [activity audit](docs/sanitizer-activity.md). This does not
retroactively validate earlier gates or establish macOS ASan coverage. Zig
address self-checks remain TODOs.


Status
------

Implementation status: active. The clock and wakeup checkpoint is
implemented; socket, name-resolution, and file work has not started. This plan
defines the cross-milestone native I/O boundary that connects Oseo's
deterministic scheduler to operating-system clocks, wakeups, sockets, and
files. It does not reserve a numbered milestone or select a platform backend
before measured prototypes exist.

M5b node `nio-clock-wakeup-checkpoint` delivered the first backend decision,
[ADR 0025](./docs/adr/0025-native-clock-and-wakeup.md). The runtime owns a
platform-neutral clock adapter with separate monotonic and epoch real-time
readings, a deadline wait, and a coalescing cross-thread wakeup.

Linux selects `CLOCK_MONOTONIC` with `ppoll` on an eventfd. macOS selects
`CLOCK_UPTIME_RAW` with `kevent` on `EVFILT_USER`. Both read `CLOCK_REALTIME`.
Both fall back to a self-pipe, then to a sleep without wakeup, and to `time`
for real time.

Production timer waits now take monotonic elapsed time, while the
deterministic adapter under *tests/native-io/* reproduces the logical clock as
the test oracle. `mise run probe:native-io:clock` reproduces the measurements.
The Linux AMD64 measurements are recorded; macOS AArch64 execution evidence
comes from that host's native test gate rather than from the recorded run.

M5b node `date-nio-clock-integration` moved `Date` onto the real-time
capability, so `Date.now()` and the other current-time reads no longer read a
host clock directly and never take the monotonic origin.

The initial production consumers are M5's `Date` family and M6's standardized
clock work. `fetch()` is the first network consumer. Later consumers include
selected M7 file APIs, subprocess pipes, and any interactive runtime work that
waits for external events. Work may begin with isolated probes while M5
continues, but a platform backend enters the runtime only after its ABI,
fallback, and target requirements are recorded in an architecture decision.

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-GC.md*](./PLAN-GC.md),
[*docs/language-profile-m5.md*](./docs/language-profile-m5.md),
[*PLAN-M6.md*](./PLAN-M6.md),
[*PLAN-PT.md*](./PLAN-PT.md), [ADR 0012](./docs/adr/0012-native-event-loop.md),
and the target decisions under *docs/adr/*. Evidence from a probe must update
the affected plan or decision instead of turning a provisional backend into an
undocumented dependency.


Goal
----

Oseo needs a completion-driven native I/O adapter that leaves JavaScript
scheduling semantics in the runtime core. A platform backend submits work,
waits efficiently, reports completion, and exposes its liveness. It never runs
JavaScript callbacks directly or owns the ECMAScript job queue.

The adapter should use a modern operating-system facility when that facility
supports the required operation, works on the selected target, and wins a
representative measurement. Every optimized backend keeps a documented
fallback for older kernels, restricted sandboxes, unavailable operations, and
setup failure. A backend name is not a performance claim.

The initial design must support five separations:

 -  deterministic tests from wall-clock and real-network execution;
 -  monotonic deadlines from epoch-based real-time observation;
 -  JavaScript task ordering from operating-system completion order;
 -  the platform-neutral runtime ABI from backend-specific handles and buffers;
 -  an operation's requested cancellation from the point at which its resources
    are safe to release.


Non-goals
---------

This plan does not require one operating-system API to implement every kind of
I/O. A target may combine a completion queue for sockets, a different path for
regular files, and a small worker pool for blocking system interfaces.

It does not require an I/O ring on a platform that has no suitable ring API.
Nor does it require Oseo to use an API merely because it is newer than the
fallback. Adoption needs compatibility, safety, and workload evidence.

M6 and M7 own HTTP, TLS, URL, stream, and Node.js API semantics.
[*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md) owns Windows target admission and
its toolchain, ABI, and CI checkpoints. This plan defines the native I/O
adapter contract those checkpoints use.

The native I/O adapter is private runtime infrastructure. It is not a stable
embedder API or a route to Node-API compatibility.


Entry evidence
--------------

Native I/O work starts from these implemented contracts:

 -  the M4 runtime owns FIFO promise jobs, timer tasks, rejection checkpoints,
    a deterministic logical clock, and shutdown;
 -  each timer task drains microtasks before the next task starts, while a
    pending promise alone does not keep an executable alive;
 -  generated programs reach host capabilities through the runtime ABI rather
    than Node.js or Deno;
 -  runtime heap objects, roots, safepoints, and function dispatch have explicit
    ownership;
 -  Linux AMD64 and macOS AArch64 execute the native corpus, while AArch64 Linux
    retains compile-link and inspection evidence; and
 -  the runtime is split into owned translation units behind one private
    internal header.

ADR 0012 deliberately excluded I/O readiness, real clocks, and system-library
handles from M4. Its logical scheduler remains the semantic oracle and the
default test implementation while this plan adds an external event source.


Adapter contract to decide
--------------------------

The first architecture decision freezes a small platform-neutral contract
before a production backend enters the runtime. The contract describes
behavior and ownership, not a union of Linux, Apple, and Windows data types.

### Operations and capabilities

The adapter reports capabilities for monotonic time, epoch-based real time,
cross-thread wakeup, socket accept, connect, receive, send, shutdown, name
resolution, and the file operations admitted by a consumer plan. Optional
operations remain absent when the target or sandbox cannot provide them.
Callers either select a recorded fallback or report an owned failure for an
unavailable capability.

Each capability record includes the backend name, minimum operating-system or
kernel requirement, supported operation and flag set, fallback, cancellation
behavior, and whether it needs a new system library. Detection occurs at run
time where an operating system can disable or vary a facility independently of
the compiled target.

### Submission and completion

Submitting an operation produces an opaque runtime-owned token. A completion
returns that token, status, transferred byte count, and operation-specific
result. Backend pointers, file descriptors, native handles, submission queue
entries, and completion queue entries do not enter compiler IR or JavaScript
heap layouts.

The contract must define queue saturation and partial progress. Submission may
apply backpressure or return an owned resource failure; it may not lose a
request. Reads and writes can complete partially, and consumers must not assume
that one submission transfers the requested length.

An operating-system completion becomes an Oseo task. The runtime runs that
task, drains the FIFO microtask queue, performs the rejection checkpoint, and
only then starts another task. A backend callback cannot call a generated
function from an arbitrary worker thread.

If asynchronous context propagation is admitted, the runtime restores an I/O
operation's context snapshot where the completion becomes an Oseo task. The
proposed
[ADR 0022](./docs/adr/0022-async-context-boundary.md) reserves the snapshot
slot on the runtime-side operation record; the reservation is provisional
and becomes binding when that record is accepted. The slot never crosses
the adapter contract, and a backend neither reads nor writes it.

### Waiting, clocks, and liveness

The scheduler tells the adapter the next monotonic timer deadline, if any, and
whether a referenced native operation remains live. The adapter waits until an
I/O completion, wakeup, or deadline. It must not busy-poll by default or leave a
hidden worker that keeps the executable alive after all referenced work ends.

The real-time capability reports milliseconds from the Unix epoch for `Date`
and other APIs that require civil time. It never drives a timer deadline.
Forward or backward adjustment of the system wall clock therefore changes
subsequent real-time observations without accelerating, delaying, or replaying
scheduled tasks.

Tests replace the real adapter with a deterministic implementation that accepts
independent monotonic and real-time values plus an explicit completion sequence.
Tests can advance either clock and inject a wall-clock discontinuity without
sleeping. Production completion order may be nondeterministic where the host API
permits it; the language-level contract must say which order is observable
instead of sorting results after the fact.

### Cancellation and resource lifetime

Cancellation is a race between a request and its completion. The contract
distinguishes a cancellation request, an accepted cancellation, and the final
completion that makes buffers and handles safe to release. Every submitted
operation reaches exactly one terminal runtime state even when the operating
system reports a late completion.

An in-flight operation roots its promise, callback state, handle, buffers,
and any snapshot stored in its reserved context slot.
Native code must not retain a movable heap address across a safepoint. The first
implementation may copy into runtime-owned native storage or use an explicit
pinning contract, but that choice needs collector and failure-injection tests.
Closing an adapter, ring, descriptor, or handle does not by itself prove that a
kernel or worker has stopped touching its buffers.

[*PLAN-GC.md*](./PLAN-GC.md) owns any pinned or stable heap space and measures
its collector cost. This plan owns whether an operation copies into native
storage or requests that facility. Before the
[nursery experiment](./PLAN-GC.md#generational-collector-investigation), record
which buffers use copies, stable native storage or pinning and when
cancellation or completion releases each one. Include the retained bytes and
pin duration in the comparison. The first adapter should not make a general
pinning API a prerequisite when bounded native storage satisfies the same
lifetime contract.


Platform candidates
-------------------

The candidate table guides probes. It is not an accepted backend decision.

| Target or family       | Primary candidates                                  | Required fallback or boundary                        |
| ---------------------- | --------------------------------------------------- | ---------------------------------------------------- |
| Linux                  | `io_uring` for supported socket and file operations | `epoll` for readiness and workers for blocking calls |
| macOS                  | Network.framework, Dispatch I/O, and `kqueue`       | `kqueue` plus bounded workers where needed           |
| Windows, future target | Winsock overlapped I/O with IOCP for sockets        | overlapped file I/O or bounded workers where needed  |
| Deterministic tests    | in-memory clock, resolver, and completion source    | none; this is the semantic oracle                    |

Clock probes select separate native facilities for monotonic deadlines and
epoch real time on each current target. They record resolution, failure
behavior, system-library or framework linkage, and the fallback. A backend
never substitutes real time for a missing monotonic clock or derives epoch time
from a monotonic counter without an explicit synchronization contract.

Name-resolution probes select the native resolver facility and its fallback
separately from socket I/O. They record address-family behavior, cancellation,
worker or framework use, shutdown with a request in flight, system-library
linkage, and capability failure.

The Linux probe compares direct [`io_uring`][Linux io_uring manual] system
calls, `liburing`, and [libuv] as a portable baseline. It records kernel feature
detection, sandbox restrictions, static-link effects, and the AArch64 musl
cross-link. SQ polling or registered buffers are optional optimizations, not
baseline requirements.

The macOS probe treats networking and file I/O as separate questions.
[Network.framework][Apple networking guidance] offers a C interface and
system-managed transport behavior; [Dispatch I/O][Apple Dispatch I/O] offers
asynchronous descriptor operations; `kqueue` provides the lower-level readiness
path, and libuv supplies a portable baseline. The probe must account for
framework linkage, Blocks or language extensions, Zig toolchain support, binary
size, and whether the selected API keeps the shared runtime source within its
documented C contract.

For Windows, probe Winsock overlapped operations with I/O completion ports
(IOCP). Evaluate name resolution and cancellation separately. For file I/O,
consider [Windows I/O rings][Windows I/O Ring API] if measurements justify
their use. Query operation support at runtime for any ring path and keep the
selected fallback available. Record the Windows ABI in the target decision.
Windows work proceeds under [*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md)
independently of the M6 work on Linux and macOS.

[Linux io_uring manual]: https://man7.org/linux/man-pages/man7/io_uring.7.html
[libuv]: https://docs.libuv.org/en/v1.x/design.html
[Apple networking guidance]: https://developer.apple.com/documentation/technotes/tn3151-choosing-the-right-networking-api
[Apple Dispatch I/O]: https://developer.apple.com/documentation/dispatch/dispatchio
[Windows I/O Ring API]: https://learn.microsoft.com/en-us/windows/win32/api/ioringapi/


Probe and measurement plan
--------------------------

Checked-in I/O probes live under *tests/native-io/probes/*. They run through
named `mise` tasks and retain source, compiler invocation, target,
operating-system version, capability results, and observations. A benchmark
number without those inputs is not architecture evidence. The clock and wakeup
probe runs through `mise run probe:native-io:clock`; socket and resolver probes
have no task yet.

The M5 and M6 native probe corpus covers:

 -  monotonic clock reads, epoch real-time reads, and a wakeup from another
    thread;
 -  name resolution for local success and owned failure, cancellation before
    dispatch and while pending, fallback selection, and adapter shutdown with a
    request in flight;
 -  loopback TCP accept, connect, partial receive, partial send, and orderly or
    abrupt shutdown;
 -  cancellation before submission, while pending, and racing with completion;
 -  queue saturation, socket or operation-handle closure, and backend shutdown
    with work in flight;
 -  a long idle wait that demonstrates the absence of busy polling; and
 -  unavailable or restricted facilities taking the documented fallback.

Native clock probes are read-only. They must not induce a wall-clock jump or
write the system real-time clock. The deterministic adapter corpus separately
injects forward and backward wall-clock discontinuities and verifies that they
change real-time observations without moving monotonic deadlines or reordering
timer tasks.

The deferred M7 file probe corpus begins only after an admitted M7 consumer
names the required operations. It covers bounded reads and writes with ordinary
and registered buffers where available, file-specific cancellation and closure,
queue saturation, and shutdown with work in flight. Those probes do not enter
the M5 or M6 corpus.

Socket probes use loopback or an injected endpoint. Native resolver smoke tests
use local names such as `localhost` and inputs rejected before a public query.
Resolver lifecycle probes connect the production adapter to a probe-owned
provider whose answer or failure can be delayed; this exercises the native
submission, cancellation, fallback, wakeup, and shutdown paths without changing
host-global resolver settings. The deterministic adapter supplies generated
answers, address families, failures, and completion times. Ordinary checks do
not depend on external DNS, public hosts, or ambient network availability.

Measurements include clock resolution and call cost, setup cost, executable and
runtime-library size, system calls, idle CPU use, allocation, throughput, and
tail latency under small and batched operations. Clock probes record monotonic
behavior, epoch accuracy, and the selected fallback. Resolver probes record the
selected facility and fallback, address-family results, cancellation outcome,
worker occupancy where applicable, and bounded shutdown time. Safety evidence
includes strict warnings, address and undefined-behavior sanitizers, forced
collection, injected allocation failure, and repeated cancellation races. A
candidate wins only for the operation and target represented by the evidence.
Buffer and operation storage report managed, native, pinned, and copied bytes
through the accounting categories in [*PLAN-GC.md*](./PLAN-GC.md).


Testing and observability
-------------------------

Deterministic adapter conformance uses a command model that covers submit,
including generated resolve operations, inject-completion, cancel, close, wake,
advance-monotonic-time, set-real-time, reference, and unreference. It compares
terminal operation state, clock observations, visible task order, root
lifetime, and scheduler liveness. Synthetic completion and clock commands
belong only to this adapter. They are not operations that a native backend must
implement.

Native conformance drives submit, cancel, close, wake, reference, and
unreference through the same public adapter surface, then observes the host's
clock values and completion events. Clock probes check monotonic behavior,
resolution, elapsed waits within recorded tolerances, epoch accuracy, and
fallback selection. They never advance the monotonic clock or write the system
real-time clock. Wall-clock discontinuity semantics remain a deterministic
adapter test.

Property tests extend [*PLAN-PT.md*](./PLAN-PT.md). They generate completion
batches, partial transfers, cancellation races, equal-deadline timers,
wall-clock jumps, name-resolution answers and failures, task-created
microtasks, resource exhaustion, and shutdown. Failing native runs retain the
backend, target, operating-system or kernel version, capability set, seed,
replay path, and an observed merged scheduler trace. Its header binds the trace
to the versioned canonical structured-input digest and issued-operation digest
defined by [*PLAN-PT.md*](./PLAN-PT.md). Each trace event has a sequence number
and monotonic observation. Real-time capability reads are trace events that
record the returned epoch value and their position among scheduler events; a
deterministic wall-clock discontinuity records the newly injected epoch value.
The trace also records issued operations, timer deadlines supplied to each wait,
wait-return reasons, completion order and batching, operation results,
partial-transfer counts, cancellation outcomes, and the enqueue and dequeue
positions of completion, timer, and wakeup tasks. Replay validates both digests,
advances the deterministic monotonic clock to the recorded observations, sets
deterministic real time before each recorded real-time read or discontinuity,
injects each completion batch, and checks the recorded clock results and
scheduler task order. This reproduces the adapter-visible interleaving, not a
kernel or backend implementation defect. The retained native evidence remains
authoritative for such a defect. A seed and command path alone are not a replay
claim for a native race.

Test observations distinguish requested, submitted, completed, canceled,
failed, and released operations. Private counters may record waits, wakeups,
submissions, completions, fallback selections, and copied bytes. They are not
part of the program-visible API and are removed before differential output
comparison.


Relationship to compatibility work
----------------------------------

M5's `Date` family consumes the completed clock and wakeup checkpoint. That
checkpoint supplies epoch real time and moves existing production timer waits
to monotonic elapsed time. `Date.now()` and `Date` operations that obtain the
current time use real time rather than the logical or monotonic clock.
Standards, differential, and property tests inject fixed clock values; M5 code
does not bypass this adapter to read a host clock directly.

M6 groups that use only pure data and the deterministic scheduler do not wait
for native I/O. Its standardized timeout and performance work consumes the
monotonic contract from this plan. `fetch()` begins only after the network
capabilities, cancellation, buffer ownership, and deterministic adapter have an
accepted decision and an implemented backend on both supported execution
targets, and after M6 accepts the shared HTTPS and Web Crypto provider and
trust decision in [*PLAN-M6.md*](./PLAN-M6.md).

M6 owns Web API semantics, HTTP and TLS behavior, trust-store policy, streams,
abort integration, and web-platform-test evidence. This plan owns transport
submission and completion. Neither layer may bypass the other by embedding
JavaScript scheduling rules in a platform callback.

M7 selected file APIs consume the same operation, cancellation, and buffer
contracts. File capability work may extend the adapter after M6 networking
lands; M6 does not need to pre-implement the whole Node.js filesystem surface.


Positioned file read probe
--------------------------

The maintainer named
[F4-11](./docs/evidence/ffi-rollout/STATUS.md#maintainer-decisions-of-2026-12-29)
as the first consumer of
[ADR 0039](./docs/adr/0039-native-operation-completion.md). The
[fixture](./tests/native-io/probes/read-at/) adds no default runtime asset or
public API. The work graph called for a worker and a written ring trace. This
probe also runs a ring where available and includes a Dispatch I/O
implementation. It selects no production backend and leaves delivery steps 5
through 9 below unchanged.

The compiled TypeScript helper accepts a private file handle, a nonnegative
safe integer position, a length of 1 through 65,536 bytes and a private
signal. It reserves a promise and an allocation error before calling the
generated adapter. The bridge claims the offer, leases the file, allocates
exactly the requested capacity and registers the abort algorithm. The
helper checks the signal again before publication. A second request while
the slot is occupied fails with `EBUSY`. The three targets use signed
64-bit `off_t`. No admitted request reaches its limit, so the native driver
also tests the last representable byte and a range that crosses it.

The producer posts one count or error to the existing queue. Delivery
checks the count against the allocation, copies only the bytes read into a
fresh `ArrayBuffer` and releases the storage. TypeScript returns the buffer
unchanged, including an empty buffer at EOF. It maps a native failure to a
`FileError` carrying the saved `errno`. A requested cancellation that wins
rejects with the first reason. An unsolicited one reports `ECANCELED`. The
cancel hook borrows the platform request under the commitment lock, drops that
lock before asking the platform to stop and returns the lease afterwards. The
finish hook joins the producer, removes the observer and drops the file lease
even when delivery cannot allocate the result.

### Platform paths

 -  Linux uses a two-entry ring and direct system calls. One entry submits
    `IORING_OP_READ` (Linux 5.6 or later). The other can request cancellation
    by the read's user data. Only the read completion ends kernel access to
    the buffer. The worker waits with `poll()`. Setup, mapping or submission
    failure and an unsupported read select `pread()` on the same worker.
    A read [interrupted during cancellation][ring cancellation]
    can report `EINTR`. The worker checks for cancellation before retrying.
    The driver injects that result with and without an abort request.
    Neither path adds a library.
 -  The macOS bridge uses `DISPATCH_IO_RANDOM` on a new file description
    whose initial position is zero. It copies the regions of each callback,
    waits for the last callback and channel cleanup, then posts. Cancellation
    uses `DISPATCH_IO_STOP`. Blocks stay in the Darwin branch. Zig compiled
    it to an arm64 Mach-O object. The automatic and active cancellation
    tests require Dispatch I/O on a Mac. Native behavior and linkage to
    libSystem still need verification there.
 -  A Network.framework bridge would retain the connection, queue and
    handler blocks through the final callback. An IOCP bridge would retain
    the file handle, `OVERLAPPED` record and destination through the packet
    for the read, even after a cancel request. Neither trace selects or
    tests a backend.

[ring cancellation]: https://man7.org/linux/man-pages/man7/io_uring_cancelation.7.html

### Evidence and replay

On Linux AMD64, kernel `7.3.9-300.fc45.x86_64`, the automatic path used
`io_uring`. An injected `ENOSYS` selected the worker. The live cancellation
lost to the read. The driver also pauses the worker before reading and after
commitment, and waits for an accepted post before firing a late abort.
Those cases test both outcomes without relying on kernel timing. Closing the
handle denies another read while a different file opens on another descriptor.
The original read still returns its own bytes. Its descriptor becomes reusable
after the last lease ends.

Failure injection covers both native reservations, refusal after claim,
submission failure, a write-only descriptor, excess count, both result
allocations and every allocation of a warm start. The two reactions
receive the same allocation error in registration order with zero further
allocation attempts through enqueue. Teardown discards a queued result or
refuses a late post, with one storage release in either order.

When the clock refuses a wakeup during a real worker read, the queue counts
one failure. The fixture ends the otherwise unbounded wait with a diagnostic.
The next run delivers once. This reproduces the consequence in ADR 0039.
It gives no evidence that a working platform clock can fail this way and
leaves the response beyond counting open.

~~~~ sh
mise run build
set -- tests/runtime-ffi-read-at-probe.test.ts \
  tests/property/ffi-read-at.property.test.ts
mise exec -- node --test --test-concurrency=1 "$@"
mise exec -- deno test -A "$@"
OSEO_NATIVE_BUILD_CONFIG=optimized mise exec -- node --test \
  --test-concurrency=1 "$@"
OSEO_NATIVE_TOOLCHAIN=host-cc mise exec -- node --test \
  --test-concurrency=1 "$@"
mise exec -- zig cc -target aarch64-macos -std=c11 -Wall -Wextra \
  -Werror -pedantic -Ipackages/runtime-c/native \
  -c tests/native-io/probes/read-at/read_bridge.c -o "$TMPDIR/read.o"
~~~~

There was no previous asynchronous file reader. The new bridge, including
its header and both platform headers, adds 511 handwritten C lines.
The generated adapter and the test driver are separate. TypeScript owns
validation, the abort checks and the mapping to promise results.

The checked Zig build passed on Node.js 24.22.3 and Deno 2.9.8. Node.js
also passed with optimized Zig 0.17.1 and with GCC 16.2.1 under ASan and
UBSan. The warm start made 22 allocation attempts, or 26 under forced
collection. Adding the three private prototypes left the version 1
adapter bytes and archive keys unchanged across all three targets and
both configurations.

The [property](./tests/property/ffi-read-at.property.test.ts) compares
counts and bytes with `FileHandle.read()` on 64 generated regular files
(seed `0x6000be00`). It exercises both paths with and without forced
collection. It makes no claim about replaying native interleavings.
The fixed test checks archive publication and reuse, stale preparation,
standalone linking and a static AArch64 musl cross-link. The shared host
supplies no decision timing. Shard weights follow F4-10 pending CI data.

M6 still owns the two real `abort` event cases. Stopping propagation must
not suppress cancellation, and a synthetic event must leave the read
pending. Neither case can run with the private signal.


Delivery order
--------------

1.  Freeze the platform-neutral operation, completion, cancellation, buffer,
    clock, wakeup, and liveness model with a deterministic test adapter. The
    clock, wakeup, and timer liveness part is frozen by ADR 0025 with the
    deterministic adapter in *tests/native-io/deterministic-clock.c*.
    [ADR 0039](./docs/adr/0039-native-operation-completion.md), accepted on
    2026-12-29, freezes the operation, completion, cancellation, and
    referenced-operation liveness parts. The default runtime contains them
    from runtime ABI `m5-171`, with the deterministic completion source in
    *tests/native-io/deterministic-completion.c*. The buffer part remains
    open beyond one copied result.
2.  Add the checked-in native probe harness and retain reproducible build,
    target, capability, safety, and measurement records. The clock probe
    harness is in place; socket and resolver probes extend it.
3.  Probe monotonic time, epoch real time, and wakeup candidates and fallbacks
    on Linux AMD64 and macOS AArch64, preserving AArch64 musl compile-link
    evidence. This probe is complete; ADR 0025 records the Linux AMD64 run.
4.  Accept the clock and wakeup backend decision, then integrate those
    capabilities and switch existing production timer waits and deadlines from
    instant logical-clock advancement to monotonic elapsed time. Deterministic
    tests keep the injected logical scheduler oracle, and promise-job semantics
    do not change. This step is complete and recorded in ADR 0025; the `Date`
    consumer follows in `date-nio-clock-integration`.
5.  Before native completion properties enter a gate, add the explicit
    versioned-trace loader required by [*PLAN-PT.md*](./PLAN-PT.md) and retain
    merged-scheduler-trace and deterministic trace-replay records.
6.  Probe socket and name-resolution candidates and fallbacks on Linux AMD64
    and macOS AArch64, including cancellation, framework, toolchain, and
    C-language boundary costs.
7.  Accept the socket and name-resolution backend decisions, then integrate the
    capabilities required by M6.
8.  Probe and select file backends only when an admitted M7 consumer requires
    them; file work does not gate M5 or M6.
9.  Run the isolated Windows probes needed for the first target decision,
    including clock or wakeup evidence. Integrate production backends after
    that decision and verify each advertised capability in Windows native CI.

The clock and wakeup checkpoint closes independently of socket, name-resolution,
and file investigation. Each capability checkpoint updates the adapter
decision, target descriptions, runtime component ownership, and affected
consumer plan. A probe that rejects a modern facility is useful evidence and
leaves the fallback as the selected backend instead of blocking compatibility
work.


Documentation changes
---------------------

The accepted backend decision updates [*DESIGN.md*](./DESIGN.md), target
documentation, and [*docs/runtime-components.md*](./docs/runtime-components.md)
with the stable adapter ownership and selected system dependencies.
[*ROADMAP.md*](./ROADMAP.md) records the native I/O track status without copying
the per-platform decision table.

The `Date` family of the
[*M5 language profile*](./docs/language-profile-m5.md) records the real-time
gate for `Date`, while
[*PLAN-M6.md*](./PLAN-M6.md) records which monotonic-clock, socket, and
name-resolution gates its API groups consume. M7 planning records file gates
when that milestone receives an active plan. Contributor and package
documentation name commands only after the corresponding probes or backends
exist.


Exit criteria
-------------

The initial native I/O track is complete when:

 -  one accepted architecture decision defines the platform-neutral adapter,
    scheduler handoff, cancellation, buffer lifetime, and liveness rules;
 -  deterministic monotonic-time, real-time, and completion injection remain
    the semantic oracle for scheduler, M5, M6, and property tests;
 -  native race failures retain an observed merged scheduler trace that places
    completions relative to timer deadlines, records epoch real-time reads, and
    replays through the deterministic adapter without reproducing kernel
    timing;
 -  the property task selects that trace through an explicit artifact path,
    validates its suite, generated-case, and issued-operation identity, and
    never ignores the input or chooses an implicit latest failure;
 -  Linux AMD64 and macOS AArch64 have measured monotonic-clock, real-time,
    wakeup, socket, and name-resolution backends plus documented fallbacks;
 -  AArch64 Linux retains compile-link and adapter capability inspection
    evidence;
 -  unsupported kernels, restricted facilities, and setup failures select a
    tested fallback or report an owned capability failure;
 -  no in-flight operation loses its rooted JavaScript state or releases a
    native buffer before terminal completion;
 -  cancellation, partial completion, saturation, shutdown, and late completion
    pass model, property, failure-injection, and sanitizer tests;
 -  M6 can implement `fetch()` without importing a platform handle into compiler
    IR or giving a backend ownership of promise-job semantics;
 -  capability and performance reports are reproducible from documented tasks;
    and
 -  `mise run check`, `mise run test`, the applicable native tasks, and the
    extended property task pass from a clean checkout.

The initial track closes on the Linux and macOS evidence above. Apply the same
adapter and evidence contracts before advertising each Windows capability
under [*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md).
