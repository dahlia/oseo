M6 plan for the Minimum common web API
======================================

Status
------

Implementation status: planned, not started. M6 implements the web-platform
surface standardized by WinterTC's [Minimum common web API] while M5
continues toward its ECMA-262 claim. Individual API groups may begin as soon
as their engine prerequisites are stable; completing M6 and making a
WinterTC conformance claim still depends on the ECMAScript requirements
named by the targeted standard edition.

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md), [*PLAN-DYN.md*](./PLAN-DYN.md),
[*docs/language-profile-m5.md*](./docs/language-profile-m5.md),
[*PLAN-GC.md*](./PLAN-GC.md),
[*PLAN-NIO.md*](./PLAN-NIO.md), [*PLAN-PT.md*](./PLAN-PT.md),
[*PLAN-WASM.md*](./PLAN-WASM.md), the frozen language profiles, and accepted
records under *docs/adr/*. The completed runtime componentization recorded in
[*docs/runtime-components.md*](./docs/runtime-components.md) establishes
component ownership for each new web API family. The same ownership covers
TypeScript implementations, generated adapters, and handwritten C. Evidence
that changes one of these contracts updates the affected document in the same
change.

[Minimum common web API]: https://min-common-api.proposal.wintertc.org/


Goal
----

M6 gives Oseo the shared web-platform surface that every major edge runtime
already provides: encoding, URLs, events, abort signals, timers, structured
cloning, blobs, streams, `fetch()`, Web Crypto, and the required
WebAssembly APIs. A group is complete only when its interfaces, methods,
and properties pass the applicable web-platform tests, its behavior is
rooted in the collector, and its failures surface as owned diagnostics or
the specified language values.

Intermediate releases publish per-interface coverage without describing
partial coverage as WinterTC conformance. Oseo claims conformance only when
every interface in the targeted Minimum common web API edition passes, the
documented deviations satisfy that edition's server-runtime rules, and the
underlying ECMAScript implementation meets the requirement the standard
names.


Entry evidence
--------------

M6 group work begins from these contracts:

 -  the M4 native scheduler owns promise jobs, timers, a deterministic
    logical clock, and shutdown, and pending promises alone do not keep an
    executable alive;
 -  generated programs reach host capabilities only through the documented
    runtime ABI, never by calling Node.js or Deno;
 -  the compatibility manifest and test262 harness report honest
    classifications, and [ADR 0016](./docs/adr/0016-dynamic-source-boundary.md)
    keeps dynamic source evaluation explicitly unsupported while
    [*PLAN-DYN.md*](./PLAN-DYN.md) owns its deferred capability track;
 -  property suites retain seeds, replay paths, and structured inputs under
    [*PLAN-PT.md*](./PLAN-PT.md);
 -  [*PLAN-WASM.md*](./PLAN-WASM.md) keeps build-time static modules separate
    from APIs that accept bytes after execution starts; and
 -  strict C warnings, sanitizers, Linux AMD64 execution, macOS AArch64
    execution, and AArch64 Linux compile-link evidence gate every native
    change.


Standards boundary
------------------

An architecture decision opens M6 by freezing the targeted Minimum common
web API edition, the web-platform-test revision, and the deviation policy
for server runtimes. The record classifies every interface in the standard
as planned, deferred, or deviating, so coverage reports have a stable
denominator, exactly as [ADR 0013](./docs/adr/0013-m5-edition-and-manifest.md)
fixed the ECMA-262 claim boundary.

Web-platform tests join the repository the way test262 did: a pinned
revision, a reviewed subset manifest with per-case classifications, an
owned harness adapter that reports unavailable capabilities honestly, and a
gate that rejects drift from reviewed classifications. The harness adapter
implements *testharness.js* observation rather than replacing tested
behavior with native shortcuts.


Dependency-ordered API groups
-----------------------------

Each group lands as one or more coherent semantic units with its
prerequisites named. The order may change when web-platform tests expose a
shared prerequisite; changing it updates this plan in the same change.

1.  Text encoding and URLs. `TextEncoder`, `TextDecoder`, `URL`, and
    `URLSearchParams`. Prerequisites: a UTF-8 transcoding boundary for the
    runtime's UTF-16 strings and the binary-data built-ins from the M5
    stream, because encoding APIs produce `Uint8Array` values.
2.  Events and abort signals. `Event`, `EventTarget`, `AbortController`,
    and `AbortSignal`. `AbortSignal.timeout()` remains deferred to group 3.
    Prerequisites: stable class-shaped built-ins from M5 and reentrancy rules
    for listener invocation order.
3.  Timers, performance, and error reporting. Standardized `setTimeout`
    and `setInterval` behavior beyond the M4 subset, `AbortSignal.timeout()`,
    `queueMicrotask()`, `performance.now()`, `structuredClone()`, and host error
    reporting events. Prerequisites: the completed clock and wakeup integration
    checkpoint from [*PLAN-NIO.md*](./PLAN-NIO.md) and the serialization walk
    shared with later `Blob` work.
4.  Binary payload containers. `Blob`, `File`, and `FormData`.
    Prerequisites: groups 1 and 3.
5.  Streams. `ReadableStream`, `WritableStream`, `TransformStream`, and
    the compression streams. Prerequisites: the complete promise and
    queuing semantics from M5 and group 2 abort integration. Streams are
    the largest single specification in the profile and receive their own
    conformance matrix before implementation begins.
6.  HTTP primitives. `Headers`, `Request`, `Response`, and `fetch()`.
    Prerequisites: groups 1 through 5; accepted and implemented socket and
    name-resolution backends on Linux AMD64 and macOS AArch64, including the
    cancellation, buffer-lifetime, and fallback decisions under
    [*PLAN-NIO.md*](./PLAN-NIO.md); and the shared provider and trust decision
    described below. The in-memory objects form a sub-checkpoint
    that may land first: `Headers`, `Request`, and `Response` constructed
    and read by the program, with string and byte bodies, need groups 1
    and 4 and no transport, and stream-backed bodies join when group 5
    lands. The first Hono scenario of [*PLAN-PKG.md*](./PLAN-PKG.md)
    consumes that sub-checkpoint. It does not complete group 6; `fetch()`
    and the network, name-resolution, and TLS prerequisites do.
7.  Web Crypto. `crypto.getRandomValues()`, `crypto.randomUUID()`, and
    `SubtleCrypto`. Prerequisites: binary data, the Web Crypto standards
    decision, and the shared provider and trust decision.
    [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md) owns the frozen algorithm matrix,
    provider-independent semantic boundary, target artifact packs, security
    updates, and conformance evidence. Oseo does not implement
    primitives itself without recorded rationale.
8.  WebAssembly. The JavaScript and web APIs required by the targeted
    edition. [*PLAN-WASM.md*](./PLAN-WASM.md) owns the core and API feature
    matrices, runtime store, JavaScript value boundary, execution engine,
    artifacts, limits, security policy, and conformance evidence. A prior
    static-import checkpoint may precompile known *.wasm* modules, but group 8
    additionally requires an architecture decision for arbitrary runtime bytes
    and does not count that checkpoint as API completion.
9.  Remaining globals and integration. `globalThis` surface audit,
    `console` beyond the M1 intrinsic, base64 and timer edge behavior, and
    the documented server-runtime deviations.


Native I/O boundary
-------------------

[*PLAN-NIO.md*](./PLAN-NIO.md) owns the platform-neutral operation and
completion ABI, platform probes, system-facility selection, fallbacks, and
deterministic test adapter. M6 consumes that boundary; it does not choose an
I/O backend inside `fetch()` or a Streams implementation.

Groups 1 and 2 extend the deterministic scheduler without native I/O; the
time-based `AbortSignal` method remains absent until group 3. The NIO clock and
wakeup checkpoint already makes existing positive-delay timers wait for elapsed
monotonic time in production before M5 exposes `Date`. Group 3 consumes that
integration to standardize timer edge behavior and add `AbortSignal.timeout()`
and `performance.now()`; it does not first activate elapsed waiting.

Groups 4 and 5 can implement their data and queuing semantics before a real
network backend exists, and so can the in-memory HTTP objects of group 6.
Before `fetch()` begins, both supported execution targets need accepted and
implemented socket and name-resolution capabilities with cancellation, buffer
ownership, wakeup, and liveness behavior.

Sandboxed tests keep using the deterministic adapter and injected endpoints
rather than public network access. The M6-owned HTTPS security decision below is
a separate prerequisite.

Host traces are not entry evidence for M6 as a whole or for starting any group.
Once the versioned trace loader in [*PLAN-NIO.md*](./PLAN-NIO.md) lands, an
NIO-backed native completion property must retain them before that property
enters a gate. Groups 1 and 2 do not wait for this future work.

An operating-system completion becomes an Oseo task. Oseo still owns timer and
microtask ordering, rejection checkpoints, and shutdown. No platform callback
may invoke JavaScript directly or make a backend's incidental completion order
the unspecified language scheduler.


HTTPS security boundary
-----------------------

[*PLAN-NIO.md*](./PLAN-NIO.md) ends at asynchronous byte transport. M6 owns
the TLS client and trust behavior of `fetch()`. M6 accepts one provider and
trust decision for HTTPS and Web Crypto. It follows the target profiles and
provider probes in [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md). The in-memory part of
group 6 can proceed while that decision is open. HTTPS depends on evidence that
the chosen stack can support the frozen Web Crypto matrix. HTTPS can land
before the Web Crypto API implementation.

The shared decision records the supported TLS and ALPN baseline, SNI behavior,
certificate-chain and hostname verification, certificate-validity time source,
revocation policy, trust-store discovery and override policy, and error mapping.
On macOS, use the platform trust evaluation. On Linux, honor the target's
system trust inputs and administrator changes. Probe the distribution's
trust-policy integration for GnuTLS, including p11-kit where available.
For each target profile that uses OpenSSL, record which policy the adapter
can enforce from its system trust inputs, including limitations of a CA bundle.
Test administrator-installed roots and explicit distrust where the selected
system interface exposes it. Production fails with an owned capability or TLS
error when required trust material is unavailable. Certificate and hostname
verification stay enabled. Handshake cancellation, shutdown, buffer lifetime,
and scheduler handoff follow the transport's liveness rules. If the macOS
HTTPS path uses Network.framework TLS, that framework owns the connection.
The probe records how that path uses the native I/O adapter, including
connection establishment, name resolution, and completion. Resolve any
incompatible macOS transport choice before accepting the shared decision.

Checked-in HTTPS tests use a loopback server, a private test CA, fixed leaf
certificates, and an injected verification time. They cover a valid chain,
unknown issuer, hostname mismatch, expired and not-yet-valid certificates,
handshake cancellation, abrupt peer shutdown, and unavailable trust material.
The test-only CA override never becomes the production default. Native probes
inspect default trust-store discovery without modifying it and retain the
selected source and capability result for Linux AMD64 and macOS AArch64;
AArch64 Linux retains compile-link evidence. No ordinary test contacts a public
HTTPS endpoint.


Compiler and runtime invariants
-------------------------------

Web APIs are runtime capabilities, not language semantics. The compiler core
stays free of web-platform API knowledge; their surfaces enter through the same
intrinsic and host interfaces the M5 built-in streams use, inside the
components recorded in
[*docs/runtime-components.md*](./docs/runtime-components.md).
Static WebAssembly module loading is a deliberate build-side module exception,
not a web API lowering. The generic loader and graph contract admits a binary
module node, while the frontend and linker owned by
[*PLAN-WASM.md*](./PLAN-WASM.md) handle WebAssembly semantics without adding
web-platform API types or operations to JavaScript MIR.

Begin each API group by evaluating an implementation of its JavaScript-visible
behavior in the TypeScript subset Oseo compiles. Prefer
TypeScript for argument handling, state transitions, queueing, and error
mapping where the profile and runtime interfaces support them. Record the
choice for each semantic unit in the group's implementation record, including
which operations need handwritten C and why.

Use the existing runtime interfaces for primitive operations and platform
services. When a unit needs a generated binding, use the private adapters and
TypeScript wrappers described in [*PLAN-FFI.md*](./PLAN-FFI.md). Record the
FFI capability that unit requires. Units that can use the compiled profile
and existing interfaces can proceed once the private runtime-source build
path in [*PLAN-RUNTIME-MIGRATION.md*](./PLAN-RUNTIME-MIGRATION.md#work-plan)
is available. That build path can be developed independently of generated
FFI. Evaluate the in-memory HTTP objects and Streams queueing against the
existing runtime interfaces.

Every new heap kind defines tracing before allocation can collect it.
Callbacks, listeners, stream queues, and in-flight operations are rooted
explicitly, and forced collection runs at every new safepoint in the test
corpus. Specialization remains optional and honest: no web API may depend
on a hint being true, and every fast path keeps a compiled generic
fallback.

Web components use the shared descriptors, mutable slots, memory accounting,
and root-liveness contract in [*PLAN-GC.md*](./PLAN-GC.md). Their explicit
abort, completion, buffer, and shutdown lifetimes do not become finalizers when
collector policy changes.

APIs that the profile does not yet implement are absent or throw the
specified error; they are never silently stubbed. A partially implemented
interface is a reviewed, documented state, not a quiet approximation.


Testing strategy
----------------

Each API group contributes, before it is considered complete:

 -  unit tests for the runtime component and its collector coverage;
 -  differential tests against Node.js and Deno where both hosts implement
    the same standardized behavior;
 -  reviewed web-platform-test cases wired through the owned harness
    adapter, with honest unsupported classifications;
 -  for WebAssembly, pinned core specification tests and a separate static
    module integration manifest under [*PLAN-WASM.md*](./PLAN-WASM.md);
 -  property suites extending the [*PLAN-PT.md*](./PLAN-PT.md) models,
    including generated event orderings, stream command sequences, abort
    schedules, and encoding round trips; and
 -  forced-collection and failure-injection runs across the new
    safepoints.

The M4 deterministic schedule model grows with each group: abort signals,
stream reactions, and fetch completions become generated schedule commands
so event-loop liveness and ordering claims stay tested rather than
asserted. Native adapter cancellation races, partial completions, and fallback
selection remain owned by [*PLAN-NIO.md*](./PLAN-NIO.md) and feed the same
retained schedule evidence.


Performance and code size
-------------------------

Each group records the amount of handwritten C, generated C size, executable
size, and startup cost before and after it lands. Include new native helpers
in the handwritten C measurement. Streams, Web Crypto, and WebAssembly receive
size budgets when their conformance matrices are written. Record each TLS
and compression dependency's target, version or ABI contract, and
replacement boundary.
[*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md) defines the stronger pack, offline-build,
identity, and update requirements for cryptography.
[*PLAN-WASM.md*](./PLAN-WASM.md) separately measures the static AOT compiler,
linked artifacts, runtime support layer, and dynamic execution engine.

Long-running group workloads also record live and peak memory, allocation
rate, collection pauses, and tail latency through [*PLAN-GC.md*](./PLAN-GC.md).
Keep representative service inputs apart from the workloads used to
choose [runtime candidates](./PLAN-PERF.md#combined-workloads).
Synthetic queues, timers and buffers can expose leaks early. They cannot
satisfy the M6 workload requirement for a nursery probe. Record survival
again after any allocation reductions before attributing a pause to the
collector. No M6 group selects a collector by itself.


Delivery order
--------------

The static WebAssembly module checkpoint in [*PLAN-WASM.md*](./PLAN-WASM.md)
may proceed when its graph, compiler, target, and standards entry criteria pass.
It does not depend on the earlier M6 API groups and does not complete group 8.

1.  Freeze the targeted Minimum common web API edition, web-platform-test
    revision, deviation policy, and per-interface denominator in an
    architecture decision.
2.  Land the web-platform-test harness adapter, subset manifest, and gate
    with honest unavailable-capability reporting.
3.  Implement groups 1 and 2 as reviewed semantic units inside owned runtime
    components.
4.  Consume the completed native clock and wakeup integration checkpoint, then
    implement group 3 and the data and queuing semantics in groups 4 and 5.
5.  Complete the native socket and name-resolution adapter decision and both
    supported backends.
6.  Freeze the Web Crypto edition, algorithm matrix, key formats, and
    server-runtime deviations in the separate cryptography standards decision.
7.  Probe the shared provider profiles against that matrix and the HTTPS
    trust requirements. Accept the shared decision and validate the target
    inputs under [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md).
8.  Implement the in-memory `Headers`, `Request`, and `Response`
    sub-checkpoint of group 6. It may precede items 5 through 7 once the
    groups it uses are in place.
9.  Implement `fetch()` with deterministic transport and TLS completion
    injection, completing group 6.
10. Implement and verify the Web Crypto API through
    [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md), completing group 7.
11. Freeze the WebAssembly API matrix, resolve the runtime execution decision,
    and implement group 8 through [*PLAN-WASM.md*](./PLAN-WASM.md), reusing the
    static checkpoint where its semantics and artifacts match.
12. Complete group 9, the deviation documentation, and the integration
    audit.
13. Publish the reproducible conformance evidence and, only when every
    criterion below holds, the WinterTC conformance statement.

Each checkpoint updates the standards manifest, the affected profile and
package documentation, and the living design documents in the same change.


Exit criteria
-------------

M6 is complete only when:

 -  one named Minimum common web API edition and web-platform-test revision
    define the claim, with every interface classified against them;
 -  Oseo passes the applicable web-platform tests for every interface,
    method, and property in that edition, at a pinned revision, from the
    checked-in manifest;
 -  documented deviations satisfy that edition's rules for server
    runtimes;
 -  the underlying ECMAScript implementation meets the ECMA-262 requirement
    named by the standard, through the conformance label gate that
    [ADR 0019](./docs/adr/0019-m5-claim-closure.md) defines or a recorded
    boundary decision that demonstrates conformance to that exact requirement.
    Completing M5 is not sufficient by itself, because M5 closed with
    authorized exclusions and named deferrals inside the claimed edition, as
    the [M5 exit report](./docs/m5c-closure/m5-exit-report.md) records;
 -  every API group records its implementation choices and lives in an
    owned runtime component with complete tracing, rooting, forced-collection,
    and failure-injection coverage;
 -  the platform event adapter keeps deterministic test execution and records
    monotonic-clock, real-time, socket, and name-resolution capabilities plus
    fallbacks per target under [*PLAN-NIO.md*](./PLAN-NIO.md);
 -  `https:` fetch uses a recorded TLS provider and trust source on each
    supported target, validates certificate chains and hostnames, and passes the
    loopback security, cancellation, and failure corpus without a verification
    bypass;
 -  Web Crypto satisfies the frozen algorithm matrix through the same target
    stack as HTTPS, with validated target inputs and documented build-host
    and execution-time dependency requirements;
 -  WebAssembly satisfies its frozen core and API matrices through an accepted
    runtime execution engine, while static-import evidence remains separately
    identifiable and arbitrary runtime bytes are not limited to build-known
    modules;
 -  differential, property, sanitizer, dual-execution-target, and
    cross-link gates cover the complete web API corpus;
 -  capability, performance, and code-size reports are reproducible from
    documented tasks; and
 -  `mise run check`, `mise run test`, and the extended property task pass
    from a clean checkout.
