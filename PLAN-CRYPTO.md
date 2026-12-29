Cryptography integration plan
=============================

Status
------

The private [SHA-256 probe](./docs/evidence/ffi-rollout/F4-10.md) has
run on Linux. The standards freeze and the shared provider comparison
remain open. [Delivery step 3](#delivery-order) records the limits of the
probe.

This plan owns the shared provider and distribution policy for M6
HTTPS and Web Crypto and the selected M7 `node:crypto` surface. The target
profiles below guide the probes. An architecture decision records the
supported providers, versions, and trust boundaries once the evidence exists.

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-BACKEND.md*](./PLAN-BACKEND.md), [*PLAN-BIGINT.md*](./PLAN-BIGINT.md),
[*PLAN-GC.md*](./PLAN-GC.md), [*PLAN-M6.md*](./PLAN-M6.md),
[*PLAN-NIO.md*](./PLAN-NIO.md), [*PLAN-PT.md*](./PLAN-PT.md), the frozen
standards and compatibility manifests, and accepted records under
*docs/adr/*. Evidence that changes one of those contracts updates the affected
document in the same change.


Goal
----

Oseo should expose cryptography through one private, provider-independent
runtime boundary. M6 uses that boundary for `crypto.getRandomValues()`,
`crypto.randomUUID()`, and `SubtleCrypto`. M7 may use it for the measured
`node:crypto` surface that is not already covered by Web Crypto.

JavaScript-visible semantics remain Oseo's responsibility. A provider performs
cryptographic primitives and manages opaque key material. It does not choose
algorithm names, parameter validation, key usages, extractability, error
priority, promise scheduling, or Node.js compatibility behavior.

HTTPS and Web Crypto use the same provider stack on each target. The selected
M7 `node:crypto` operations reuse that stack. Oseo owns the API semantics and
can replace a provider behind its private operation table.

Official builds use validated target inputs and can run offline once those
inputs are provisioned. The compiler host needs no separately installed TLS or
cryptography library, headers, or `pkg-config` for this work. The generated
executable's dependencies follow its target profile.


Non-goals
---------

Oseo does not implement cryptographic primitives from scratch as part of M6 or
M7. An owned implementation of a primitive requires a separate rationale,
expert review, known-answer and side-channel evidence, and a maintenance plan.

[*PLAN-M6.md*](./PLAN-M6.md) defines the HTTPS behavior and trust requirements,
including certificate-chain and hostname verification and trust discovery.
M6's shared architecture decision records how the selected stacks meet those
requirements and the Web Crypto matrix.

This plan does not promise the complete Node.js `crypto` module. M7 selects
operations from package evidence and publishes the exact supported surface.
Node-API, OpenSSL engine configuration, arbitrary provider loading, and
compatibility with undocumented Node.js internals remain outside that claim.

Provider availability does not imply standards support. Oseo may omit an
algorithm that a provider offers, and it must not expose a provider algorithm
through Web Crypto unless the frozen Web Crypto edition and manifest admit it.

FIPS validation is not inferred from an OpenSSL version, static linking, or
provider support. A future FIPS profile needs its own validated module,
configuration, operational policy, target scope, update process, and claim.


Standards and compatibility boundary
------------------------------------

The M6 opening decision freezes the targeted Minimum common web API edition and
web-platform-test revision. Before the shared provider probes, freeze the Web
Crypto edition, algorithm matrix, key formats, and server-runtime deviations
against that test revision in a cryptography standards decision.
[Web Cryptography Level 2] is currently a working draft, so its latest text is
evidence for a candidate matrix rather than an unversioned moving contract.

The initial Web Crypto candidate matrix contains:

 -  cryptographically secure random bytes and UUID generation;
 -  SHA-1, SHA-256, SHA-384, and SHA-512 digests;
 -  HMAC, HKDF, and PBKDF2;
 -  AES-CTR, AES-CBC, AES-GCM, and AES-KW;
 -  RSASSA-PKCS1-v1\_5, RSA-PSS, and RSA-OAEP;
 -  ECDSA and ECDH with P-256, P-384, and P-521;
 -  Ed25519 and X25519 when the frozen edition includes them; and
 -  raw, SPKI, PKCS8, and JWK key import and export where the selected
    algorithm defines those formats.

This list is not an implementation claim. The frozen matrix records every
operation, key type, format, hash and curve combination, parameter constraint,
and allowed deviation. SHA-1 remains available only where the selected Web
Crypto contract requires it; its presence is not a recommendation for new
protocol design.

M7 freezes a separate `node:crypto` compatibility manifest from measured
package scenarios. The manifest distinguishes:

 -  Web Crypto aliases and shared key conversions;
 -  Node.js one-shot and incremental hash, MAC, cipher, signature, and key
    derivation APIs;
 -  synchronous, callback, promise, and stream-shaped completion behavior;
 -  `KeyObject`, public and private key construction, and serialization;
 -  random bytes, random integers, UUIDs, and timing-safe comparison;
 -  X.509 and certificate utilities selected by package evidence; and
 -  unsupported provider, engine, legacy cipher, or native-addon behavior.

Algorithms added by Node.js outside the frozen Web Crypto matrix, including
new password hashing, SHA-3, KMAC, ChaCha, or post-quantum families, remain
deferred until package evidence justifies them and the selected provider,
target packs, interoperability corpus, and security review cover them.

[Web Cryptography Level 2]: https://www.w3.org/TR/webcrypto-2/


Oseo-owned semantic boundary
----------------------------

The runtime presents an Oseo-owned operation table to the Web Crypto and
`node:crypto` components. Its types describe bytes, validated algorithm
parameters, opaque keys, operation results, and owned failures. No public
OpenSSL, LibreSSL, BoringSSL, CryptoKit, CommonCrypto, Security, `BCrypt`, or
`NCrypt` type crosses this boundary.

Oseo owns:

 -  recognized algorithm names and aliases;
 -  algorithm normalization and dictionary conversion order;
 -  supported key sizes, hashes, curves, IVs, tags, counters, and salt lengths;
 -  `CryptoKey` type, algorithm metadata, usages, and extractability;
 -  strict raw, JWK, SPKI, and PKCS8 validation and canonical export;
 -  Web Crypto exception class and priority;
 -  Node.js error class, code, argument validation, and synchronous throw
    behavior;
 -  buffer snapshot and result construction semantics;
 -  promise, callback, stream, and scheduler handoff;
 -  cancellation and shutdown behavior where the public operation permits it;
    and
 -  key, temporary, and secret-buffer lifetime and zeroization requests.

The adapter records representation conversions that commonly differ between
providers. AES-GCM tag placement, AES-CTR counter length and overflow, ECDSA
raw `r || s` signatures versus DER encoding, RSA-OAEP labels, RSA-PSS salt
length, and provider-specific key import defaults receive explicit tests.

Provider failures are classified before becoming JavaScript values. Oseo must
not expose provider error queues, numeric reason codes, localized messages, or
incidental validation order as its compatibility contract. Unknown provider
failures retain diagnostic detail for developers while returning the owned
public failure selected by the API layer.

Platform callbacks and provider completion threads never call JavaScript
directly. They publish an owned completion to the scheduler, which controls
promise jobs, callbacks, stream events, rejection checkpoints, and shutdown.


Key and secret ownership
------------------------

A `CryptoKey` or Node.js `KeyObject` owns an Oseo wrapper around an opaque
provider handle. The wrapper records public metadata separately and traces
JavaScript references through the normal collector protocol. Provider key
objects and secret buffers are not stored in movable collector memory unless a
future provider contract proves that safe.

Destruction is explicit and deterministic at the native ownership boundary.
Collector reachability may trigger release of an unreachable wrapper, but
cryptographic cleanup must not depend on finalizer ordering for observable
program behavior. Every partial import, generation, derivation, and conversion
path releases provider state when allocation or validation fails.

Zeroization is applied where the selected provider and compiler make a
documented guarantee. The plan does not claim that erasing one buffer erases
all provider temporaries, registers, allocator copies, or swap. Tests verify
the calls and ownership paths that Oseo controls without overstating the
security property.

Production randomness always comes from the accepted provider or operating
system cryptographic random source. Deterministic bytes are available only
through a test adapter that cannot be selected by an ordinary production
build, environment variable, or JavaScript API.


BigInt separation
-----------------

ECMAScript BigInt and cryptographic multiprecision arithmetic are separate
domains. Web Crypto RSA and elliptic-curve operations do not depend on the
representation or arithmetic component selected by
[*PLAN-BIGINT.md*](./PLAN-BIGINT.md).

The cryptography adapter never exposes private key values as
`OSEO_HEAP_BIGINT`, never passes BigInt limbs to a provider, and never reuses
the JavaScript BigInt arithmetic implementation for RSA or curve operations.
JavaScript BigInt semantics require observable normalization, allocation,
collection, and non-constant-time operations that are unsuitable as a
cryptographic key boundary.

JWK integers are decoded from and encoded to their specified byte
representation directly. SPKI and PKCS8 data remain validated binary formats.
If a selected `node:crypto` API exposes a public numeric field, its conversion
uses an explicit public-data path and does not make provider-private material a
JavaScript BigInt.

An external component evaluated for ECMAScript BigInt, such as GMP, is not a
cryptography provider. Conversely, a provider's internal multiprecision
implementation is not a candidate representation for JavaScript BigInt.


Target profiles and provider selection
--------------------------------------

Initial deployment uses one profile per native target ID. The form in
[ADR 0015](./docs/adr/0015-native-target-identifiers.md) stays unchanged.
Provider and linkage overrides are deferred until a supported use case needs
them. Every generated executable includes the Oseo runtime and its selected
Oseo adapter code. Deployment requires no Oseo shared runtime or adapter
shared objects.

On Linux, the provider and linkage policy follows the `gnu` or `musl` ABI
suffix across architectures. The table lists the current Oseo targets and the
evidence required for each. Each additional Linux architecture and ABI
combination requires its own target admission and evidence.

| Target               | Planned provider and linkage                                                                                                                                                    | Required evidence                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `linux-x86_64-gnu`   | Dynamic glibc. The embedded adapter loads a distribution-managed GnuTLS and Nettle stack, with distribution-managed OpenSSL as the fallback.                                    | Native execution and ELF inspection                               |
| `linux-aarch64-musl` | Static musl, OpenSSL TLS and crypto, and all provider code they require. HTTPS reads trust data from the system at execution time.                                              | Cross-compile, link, and ELF inspection                           |
| `macos-aarch64`      | System TLS and trust through Network.framework and Security.framework. Evaluate CryptoKit, CommonCrypto, and Security for the crypto operations, including any required bridge. | Native execution, framework linkage, and deployment-target checks |

The probes compare coverage, API and ABI stability, security update windows,
licenses and notices, packaging, process-global state, threading, failure
isolation, and binary size. For Linux targets with the GNU ABI
(`linux-*-gnu`), the decision records supported distributions, SONAMEs, the
minimum ABI and symbols for each complete stack, and the accepted trust
integration. For musl, it pins an exact supported OpenSSL source release,
digest, and build configuration. The musl probe checks that the link retains
the provider code required by the matrix and that the build depends on no
loadable OpenSSL provider modules. Successful initialization in the musl
executable requires separate execution evidence.
[*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md) defines the Windows target checkpoints
and the Schannel and CNG probes for a separate Windows provider and trust
decision. The initial M6 provider decision covers the targets in the table.

### Provider selection for `linux-*-gnu`

For Linux targets with the GNU ABI, the embedded adapter explicitly loads
provider libraries at execution time. On first use of the shared stack, it
tries GnuTLS with Nettle, then OpenSSL if the first stack cannot be loaded or
fails its ABI or required-symbol checks. It validates the complete candidate
before publishing the process-wide selection for HTTPS, Web Crypto, and
applicable M7 calls.
A candidate can use directly loaded libraries or their documented
transitive dependencies. Check the ABI of every library the adapter calls
directly, including `libnettle`, `libhogweed`, and OpenSSL's `libcrypto`
where used. For transitive dependencies, verify the distribution package
relationships. Once selected, the stack stays fixed for the process. Report
trust, TLS handshake, and cryptographic operation failures through the owning
API without retrying another stack.

The probes verify which operations GnuTLS can supply through documented
APIs and which need Nettle's symmetric or public-key library. They check
AES-CTR counter wrap, AES-KW, the supported ECDH curves and key formats, and
RSA-OAEP and RSA-PSS parameters. A GnuTLS library with a matching SONAME can
still predate APIs used by the adapter. Record the minimum usable versions and
test incomplete installations. Oseo adapts keys and parameters at the standards
boundary and delegates primitive operations to the selected libraries.

Probe the matrix on each intended distribution with its default policy and
representative restricted policies, including FIPS mode where available.
Record which system crypto configuration each stack and directly called
primitive library applies, and how policy-disabled operations surface as
capability errors. Record the configurations that satisfy the matrix without
bypassing policy or retrying another stack.

### Dependency metadata for `linux-*-gnu`

Executables built for `linux-*-gnu` must have no mandatory `DT_NEEDED`
dependency on either stack, including through another needed library. The
probe inspects the generated ELF and runs it with either complete stack,
both complete stacks, incomplete or incompatible stacks, and neither stack
installed. A build that includes the HTTPS and cryptography adapter records
its runtime dependencies in artifact metadata.

Evaluate [UAPI.12 `.note.dlopen`] for libraries the executable explicitly
loads. Use a `soname` array for interchangeable SONAMEs in preference order
at one load site. A flat array of libraries from both stacks would describe
any single library as enough. Separate required entries would describe both
stacks as mandatory. The packaging dependency accepts either complete stack.
For each stack, cover all directly used libraries and verify that their
packages bring in the required transitive dependencies at the recorded
version and ABI floors. Use distribution package metadata to declare the
alternative stacks where the note or its consumers cannot express them. Check
the dependencies the target packaging tools generate before enabling automatic
dependency inference. At execution time the adapter enforces availability and
compatibility.

[UAPI.12 `.note.dlopen`]: https://uapi-group.org/specifications/specs/elf_dlopen_metadata/


Artifact pack and linking policy
--------------------------------

Official builds consume content-addressed target inputs provisioned by
release automation. The packs record the target and deployment boundary,
toolchain and flags, header and archive digests as applicable, source and
patch digests for bundled dependencies, build and inspection results, and
redistribution notices. Each `linux-*-gnu` pack records the runtime ABI
contract and supplies any declarations the C adapter needs. Linking for
these targets requires no GnuTLS, Nettle, or OpenSSL shared object. The macOS
adapter uses the accepted SDK and framework interfaces. The musl pack supplies
matching headers, configuration, and exact static TLS and crypto archives from
the same OpenSSL build. The musl link step uses those archive paths. The probe
checks that the executable has no shared library or dynamic loader dependency.

The build uses each target's validated inputs and resolves cross-target packs
explicitly. It never substitutes compiler-host headers, libraries, or
`pkg-config` results for a missing pack. The runtime archive reuse key
includes the target pack digest, adapter sources and headers, compile and link
arguments, target, sanitizer mode, and toolchain identity.


Toolchain and distribution boundary
-----------------------------------

Cryptography provider choice and C toolchain choice are independent. The
official reference remains the pinned Zig C compiler and linker driver.
[*PLAN-BACKEND.md*](./PLAN-BACKEND.md) owns any system-compiler adapter and its
selection policy; this plan requires only that every supported adapter consume
the same validated pack ABI and enter its identity in the artifact key.

A future system adapter may support same-host GCC or Clang on Linux and Apple
Clang on macOS. The explicit surface may distinguish `zig`, `system`, and
`auto`. Automatic selection may fall back only when the Zig executable cannot
be found or started. A Zig compile or link failure remains a failure and must
not be hidden by retrying an ambient compiler.

The adapter probes compiler version, reported target, archiver and linker,
C11 support, sysroot or SDK, deployment target, libc, sanitizer behavior, and
the applicable cryptography build interfaces. `linux-aarch64-musl` cross
compilation continues to use Zig unless an explicit cross-compiler adapter
supplies equivalent evidence. Windows builds use a named toolchain adapter.
[*PLAN-WINDOWS.md*](./PLAN-WINDOWS.md) records the first toolchain and CRT
candidates.

A native Oseo compiler can transport target packs as opaque build data,
including static cryptography archives for musl. An official same-target
compiler may embed a compressed pack, extract it into an Oseo-owned
content-addressed cache, validate its digest, and pass exact paths to the
toolchain.

That design gives the user one distribution file, not a process that creates
no files. Cross-target packs can remain optional downloads. A compiler that
still emits C also needs a C compiler, linker, target libc, and on macOS an
accepted SDK boundary. M8 removes Node.js and Deno from the trusted compiler
path; it does not by itself remove Zig or other external native build tools.


Security updates and operational policy
---------------------------------------

On musl, a provider security fix needs a new static pack and regenerated
applications. Record the provider version and pack digest in produced
artifacts so users can identify affected builds. A fix invalidates affected
caches, reruns the cryptography corpus, and triggers a release or rebuild
advisory according to the accepted response policy.

For `linux-*-gnu` applications, an ABI-compatible distribution library
update takes effect when the application restarts. Record the candidate ABI
requirements in the executable and the provider selected at execution time in
diagnostics. macOS framework updates follow the operating-system update path.

The repository records how maintainers monitor upstream advisories, which
severity and applicability findings require a release, and how rejected
findings are justified. Reproducible pinning must not become an excuse to ship
known-vulnerable code after an update is available.

Operating-system policy must not silently add, remove, or substitute algorithms
inside the claimed Web Crypto matrix. A capability failure becomes an owned
startup, compile, or operation error according to the selected boundary. A
separate restricted or FIPS profile publishes its different matrix and
configuration explicitly.

Stack selection is process-wide and initialization is bounded. Providers can
make network requests only for the application transport and trust behavior
specified by the HTTPS decision. Mutable operation state, key ownership, and
teardown remain context-owned. Document which system trust and policy inputs
each adapter uses. Keep arbitrary OpenSSL module discovery outside the
supported surface. Test concurrent initialization and teardown across
independent Oseo contexts.


Evidence and testing
--------------------

The first implementation checks in an operation-by-operation conformance
matrix linking the frozen Web Crypto edition, selected web-platform tests,
provider calls, adapter conversions, and current result. The M7 matrix links
each admitted `node:crypto` export to public Node.js behavior and at least one
measured package scenario.

Fixed and generated tests cover:

 -  published known-answer vectors for every deterministic primitive;
 -  round trips and cross-provider import, export, sign, verify, encrypt,
    decrypt, wrap, unwrap, derive, and serialization behavior;
 -  malformed JWK, DER, SPKI, PKCS8, points, signatures, tags, IVs, counters,
    lengths, usages, and extractability combinations;
 -  validation, conversion, and exception priority with observable inputs;
 -  randomized operations through invariant and interoperability checks rather
    than byte equality;
 -  allocation failure, partial initialization, cancellation, and teardown;
 -  collector pressure around wrappers and asynchronous completions;
 -  multiple contexts, concurrent operations, and provider error isolation;
 -  production-randomness rejection of the deterministic test adapter; and
 -  strict warnings, sanitizers, dual-target execution, and cross-target
    compile-link inspection.

Differential tests compare conforming Web Crypto behavior with the pinned
Node.js and Deno references where their selected editions overlap. Node.js
compatibility tests compare the pinned Node.js release named by M7. Reference
disagreement is retained as infrastructure or standards-version evidence, not
silently resolved in favor of one host.

Test pack provisioning and compilation offline from pinned inputs. Check
license payloads, deterministic metadata, cache relocation, concurrent
extraction, corrupted-pack rejection, and rebuilds after a digest changes.
Inspect the musl archives and executable for required symbols and code, and
check for forbidden dynamic dependencies. Verify provider initialization in
the `linux-x86_64-gnu` and `macos-aarch64` execution lanes.

Measurements record pack size, linked executable size per algorithm family,
dead-stripping behavior, compiler startup, cold and warm extraction, compile
and link time, operation latency, and peak native memory. The system-compiler
matrix is additional portability evidence until an accepted target record
makes one of those adapters part of the supported toolchain set.


Delivery order
--------------

1.  After the M6 opening decision freezes the web-platform-test revision,
    accept a cryptography standards decision that freezes the Web Crypto
    edition, algorithm matrix, key formats, and server-runtime deviations
    against it.

2.  Define the private operation table, owned error taxonomy, key and secret
    lifetime, scheduler handoff, and deterministic test adapter.

3.  Probe the target profiles, stack selection for `linux-*-gnu`, and
    candidate coverage against the frozen matrix. Coordinate the probes needed
    by the shared provider decision before M6 implements HTTPS.

    The [F4-10 digest fixture](./docs/evidence/ffi-rollout/F4-10.md)
    contributes early step 3 evidence for SHA-256 alone. A private build on
    `linux-x86_64-gnu` loads OpenSSL's libcrypto at execution. The
    `macos-aarch64` fixture targets CommonCrypto and awaits a native run.
    This probe uses development headers on a matching execution host. It
    neither provisions an official target pack nor selects the M6 provider.

4.  Accept the M6 provider and trust decision. Record the target and ABI
    floors, linkage, adapter surface, how each stack meets the M6 trust
    requirements, and the security update process.

5.  Build and validate content-addressed target packs, offline release tasks,
    notices, cache keys, and compiler consumption through exact paths.

6.  Implement randomness, UUIDs, digest, symmetric algorithms, derivation,
    asymmetric algorithms, key formats, and `CryptoKey` semantics in matrix
    units.

7.  Close the Web Crypto web-platform-test matrix, collector and scheduler
    evidence, native target gates, packaging measurements, and M6 profile.

8.  Freeze the selected `node:crypto` surface from package evidence, reusing
    Web Crypto operations where their public behavior agrees.

9.  Add Node.js validation, errors, completion forms, `KeyObject`, incremental
    state, serialization, and any separately justified algorithms as measured
    units.

10. Close the M7 compatibility matrix and package scenarios without promoting
    unimplemented exports.

Each checkpoint updates the active standards or compatibility manifest,
runtime ABI version, pack schema, package documentation, security inventory,
and affected living design documents in the same change.


Exit criteria
-------------

The M6 part of this plan is complete only when:

 -  one frozen Web Crypto edition and algorithm matrix define the claim;
 -  every admitted operation, parameter combination, key format, and error
    path passes the applicable pinned web-platform tests;
 -  the accepted shared decision records provider and trust policy, supported
    target roles, build inputs, runtime compatibility, licenses, updates,
    replacement, and the FIPS non-claim;
 -  official builds use validated target inputs without needing an installed
    compiler-host cryptography stack, and generated artifacts match the
    linkage and dependency contract for each target role;
 -  opaque keys, secrets, asynchronous completions, collection, failure, and
    teardown satisfy the owned lifetime contract;
 -  known-answer, malformed-input, differential, interoperability, property,
    sanitizer, target, offline-packaging, and cache evidence passes;
 -  pack identity and linkage requirements are recoverable from produced
    artifacts, and `linux-*-gnu` diagnostics identify the selected stack; and
 -  `mise run check`, `mise run test`, and the extended property task pass from
    a clean checkout within the published gate budgets.

The M7 part is complete only when:

 -  its separate manifest names every supported `node:crypto` export and
    behavior;
 -  the selected package corpus passes;
 -  Node.js errors and completion forms have fixed evidence; and
 -  unavailable exports fail honestly.

Completing M6 does not imply complete `node:crypto` compatibility, and
completing the selected M7 surface does not widen the Web Crypto claim.
