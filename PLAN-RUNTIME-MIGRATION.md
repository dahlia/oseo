Runtime migration to TypeScript
===============================

Status
------

This plan moves existing built-in behavior from handwritten C into the
TypeScript subset that Oseo compiles. The first `Math.atan2()` candidate
failed at the active native frame limit. The later statement candidate
matched the logical limits but used more physical stack at a compiled
`Math.abs()` conversion callback in the checked Linux build. The C
implementation remains the default. The
[candidate decision](./docs/evidence/atan2-ts-candidate/README.md) records
both comparisons and the conditions for another attempt. See
[*PLAN-M6.md*](./PLAN-M6.md) for the implementation guidance for new web APIs.

The private build path from step 2 exists. A runtime provider lists each
entry in `RuntimeInput.generatedInputs` with a file name, the function it
declares, and its exported C symbol, which starts with `oseo_private_entry_`
and must be unique. Before any archive key is derived, the
CLI reads each entry once and compiles it with the running host compiler. It
appends the generated unit to the runtime assets after the reviewed sources.
`prepareNativeRuntime` keeps that unit in the same snapshot it keys and stages.
The unit records the generator name and an input digest in a comment, so an
input edit that leaves the compiled body unchanged still changes the archive
key. The digest is SHA-256 over the file's byte size and decoded text, because
a host's decoder may drop a leading byte order mark; entries are therefore
local files. A prepared runtime also records the generator, the
compiler host, the target, the input location, and both digests. Before
staging and again before linking, it rereads each input and compares the
digest, and it repeats that check before every later build step. It also
compares every entry field with the active runtime's, so an edited input or a
different entry is refused before anything links. A user module or `import()`
that reads a registered entry is refused with OSEO3001. The guard compares the
file a module ID reads, so a query suffix, a symbolic link, or a hard link to
the entry is refused too. While an entry is registered, a file import whose
identity the host cannot report is refused, and so is every file import when
an entry's identity is unknown. Built-in modules read no file and stay
available. The wrapper completes a call
that the entry leaves in tail position before it returns. The default runtime
registers no entry. `runNativeCli` and `runNativeUnits` accept a runtime from a
trusted composer, and no command-line option selects one.

*tests/private-runtime-native.test.ts* covers the test entry in
*tests/fixtures/private-runtime/*. A native driver calls the entry through a
cold and then a warm archive, including a call in tail position. The test
also runs an unprepared build with
reuse disabled, edits the input in place, and checks mismatched preparations,
import refusal, and the `--emit-c` output linked on its own against the
prepared runtime. An optimized `linux-aarch64-musl` cross-link is inspected
for the static profile. It passes under both the Node.js and
Deno compiler hosts on `linux-x86_64-gnu`. The Node.js fixture also
passed natively on `macos-aarch64` in the [macOS Node.js CI job].

The Deno test task runs this fixture after the package and demonstration
tests. The [macOS Deno CI job] passed the private runtime and composed
FFI tests through the Deno host on `macos-aarch64`. Its AArch64 Linux test
cross-links the private runtime and inspects the executable.

The original private entry form is a strict Script that declares one
ordinary function and nothing else. That function may use only its own
parameters and locals: no global binding, host intrinsic such as an
unshadowed `console.log`, `arguments` object, nested function, generator, or
async body. Its source must be well-formed UTF-8 without U+FFFD, because the
host decodes it before hashing, and two malformed byte sequences could
otherwise share a digest. A private unit has neither the user program's
function dispatcher nor its Script environment, so these are missing
prerequisites rather than oversights. Each call also allocates a fresh
environment and a private function object, and source locations in a thrown
error name the user program, not the entry. Step 3 needs none of the refused
forms for the `Math.atan2()` wrapper. Its cost measurement must account for
that per-call allocation, or remove it first.

A composing runtime can also supply a private module that exports one
ordinary function and imports named bindings from registered FFI declarations.
At each direct call the compiler follows the import alias to the registered
binding and emits a call to its synchronous C adapter. A shadowing local
retains its ordinary behavior. The compiler rejects an imported FFI binding
used as a value, constructor, tag, optional call, or spread call. User modules
cannot register FFI declarations or import their bindings.

Archive preparation captures each private entry, declaration, bundled header,
and provider source. The archive key covers their generated or staged contents
and the registration mapping. A prepared build checks the active inputs before
staging and linking. For installed headers and libraries the build relies on
the toolchain's target, flags, identity, watched paths, and environment.
Editing a file in an otherwise unchanged SDK tree can escape those checks.
Native fixtures separately check the target prototype and provider.

The private entry charges its actual frame. A direct synchronous adapter call
creates no virtual JavaScript activation, so it can succeed at a call-depth
limit where ordinary wrapper dispatch reports `OSEO2001`. Exhausting the
private entry's own frame budget stops the call before the provider runs.
The first candidate comparison reached the active-frame limit at the public
built-in boundary. A future candidate must also preserve call-depth behavior.

[macOS Node.js CI job]: https://github.com/dahlia/oseo/actions/runs/49977586800/job/154070059774
[macOS Deno CI job]: https://github.com/dahlia/oseo/actions/runs/49977586800/job/154087553805


Motivation
----------

A built-in's argument conversions, state changes, and exceptions are often
expressible in TypeScript. Moving them makes those rules exercise the same
compiler and language profile as application code and reduces the C
contributors maintain. The native runtime supplies primitive operations,
value representation, allocation, and platform services under the
[runtime boundary in *DESIGN.md*](./DESIGN.md#runtime-and-object-model).
The [runtime component ownership record](./docs/runtime-components.md)
continues to apply to the TypeScript source and the native code it calls.

[*M8 in the roadmap*](./ROADMAP.md#m8-self-hosting) builds a native compiler
with the current host compiler, then uses the native compiler to rebuild
itself. Compiling one runtime component with today's Node.js- and
Deno-hosted compilers rehearses part of that build. It tests whether the
compiler can express the component in its supported profile, generate its
native code before assembling the runtime, and link it into the executable.
It also makes the inputs to that step explicit for a later bootstrap stage.
The pilot can begin with either supported compiler host. M8 owns the
native-to-native rebuild and the functional comparison of the two compilers.


First migration
---------------

Use `Math.atan2()`, the first built-in candidate in the
[FFI pilot](./PLAN-FFI.md#pilot-and-rollout). Its
[existing C implementation](./packages/runtime-c/native/runtime_math.c)
converts both operands in order, stops if either conversion throws, and
passes the resulting numbers to the system `atan2()`. Keep the realm's
existing built-in function and have its dispatch call the private
TypeScript wrapper after the constructor check and before the first
conversion. The wrapper implements the public behavior. It performs the
conversions in order and calls the generated adapter once on success.

Pass `undefined` for missing operands and preserve the liveness of the
unconverted operand across user code and collection during the first
conversion. Verify that the compiled profile can express `ToNumber`
with the required behavior on objects, BigInt, and symbols. Use the
registered FFI binding to reach the system function independently of the
public `Math` object. Link only the selected implementation into each
executable.


Work plan
---------

1.  Record the C baseline while the internal FFI pilot is underway. Use the
    [Math evidence record](./docs/language-profile-m5/families/math-namespace.yaml)
    to identify existing tests and fill any gaps in the call contract. List the
    handwritten operations at the boundary, including shared work that the
    candidate still depends on. Record the target, toolchain, build
    configuration, benchmark inputs, run procedure, and acceptable limits for
    call cost, build time, and executable size. Measure call cost for
    representative calls, including primitive operands and coercion through
    objects. Measure the C baseline's clean builds and warm archive reuse
    separately. Save those inputs and settings for the candidate comparison.

2.  Use the current host compiler to emit a test-only private runtime entry
    before assembling the runtime archive. Use existing runtime interfaces
    for this check so it can run independently of the FFI pilot. Generation
    must run without the archive it feeds. Compile from the runtime's
    registered sources and test that user modules cannot import the private
    entry. Record the source revision, generating compiler, target, and
    asset digest. Feed the generated C into the same runtime asset snapshot
    used to prepare and build the archive. Verify that a change in the
    generated test input invalidates reuse.

    Prove the build path with both compiler hosts and the FFI pilot's
    native execution and cross-link targets. Exercise cold and warm
    reuse, test rejection of mismatched prepared inputs before linking,
    and execute an unprepared build with reuse disabled. Check that
    `--emit-c` still produces one user translation unit that links
    separately against the runtime containing the test entry. Land this
    reusable build support once its checks pass, independently of the
    `Math.atan2()` candidate's outcome.

3.  After the private build path and the FFI pilot's `memcmp()` and
    synthetic external function checks pass, verify that the compiled
    profile can express the required conversions. Stop and record any
    missing prerequisite. Build the TypeScript body and its adapter using
    the runtime asset path from step 2. Keep the candidate and its internal
    selection on a review branch during comparison. Verify
    the candidate from Node.js and Deno compiler hosts. Record native
    execution on `linux-x86_64-gnu` and `macos-aarch64`, and compile,
    cross-link, and inspect `linux-aarch64-musl` for the static profile
    required by the FFI pilot. Use a test-only trace
    or equivalent execution evidence to show that a public call reaches
    the TypeScript body and the generated adapter. Check both checked
    and optimized builds, including a generic fallback where a
    specialization applies. Preserve the built-in's identity within each
    realm, its public descriptors, and constructor rejection. Cover
    zero, one, and extra arguments. Trace both conversions in order, followed by
    one adapter call. In a separate case, reenter `Math.atan2()` from the
    first operand's conversion and force collection there. Check both
    calls' adapter arguments and results to verify the second operand
    survives reentry and collection. Compare positive and negative
    zero, NaN, infinities, and finite results with the baseline. When the
    first conversion throws, assert that the second conversion is skipped.
    For either conversion failure, assert that the original thrown value
    reaches the caller with zero calls to the adapter. Test runtime-generated
    errors by their observable contract, including the realm of the error.
    Run the Math evidence lanes in checked and optimized builds and the
    available sanitizer lane. Run the repository check, test, and extended
    property gates before submitting the native change.

    Preserve at least the C control's available native stack at each
    conversion callback, including callbacks in siblings that share a
    dispatcher. Check linked code at the same targets and flags. A successor
    must also bound its terminal stack peaks along the corresponding paths.

    Once both implementations can build, exercise cold and warm builds
    with both selections in one cache. Before linking, compare prepared
    inputs with the active build's expected key and test rejection of a
    stale or mismatched runtime. Build without a prepared runtime and
    with archive reuse disabled. Execute a public call and verify that it
    still reaches the candidate. Keep `--emit-c` a single user translation
    unit. Verify it by linking that output separately against the
    prepared candidate runtime.

4.  Measure the candidate with the trace disabled and the same inputs
    and build settings as the C baseline. Record generated C size
    separately from handwritten C. Count new native helpers and
    dispatch code with the handwritten work. Apply the FFI pilot's
    thresholds to the recorded list of operations. At least half of the
    baseline boundary operations must move out of handwritten C, and
    the generator must take over at least one of those operations. The total
    handwritten work must fall. Adopt the candidate after passing those
    thresholds, the cost limits, and the compatibility and build checks.
    Require evidence that the candidate ran and archive reuse worked. If a
    requirement fails, keep the C default and record the failed criterion and
    the condition for trying again in the migration record. Close the attempt
    with the failed candidate outside the default branch.

5.  Switch the default and remove the `atan2()`-specific C path in one
    commit. Remove the temporary implementation selection in that commit
    and update the component and evidence records with the adoption.
    Keep helpers with other callers. Before landing, test the revert by
    rebuilding the C archive and running the focused behavior checks. Land
    the baseline tests in an independently verifiable change. Land the
    candidate itself with the adoption commit.
    Apply the runtime ABI version policy in the change that
    alters the ABI. Include any user-visible behavior or diagnostic change
    in the changelog with the change that introduces it.

When any step adds a distributed output input, update the
[runtime support inventory](./docs/runtime-support-surface.md) and
distribution checks in that change. Verify that the packaged support
carries the MIT notice required by
[ADR 0021](./docs/adr/0021-runtime-linking-exception.md).


Choosing subsequent migrations
------------------------------

Use the same comparison process for one semantic unit at a time. For
each candidate, record the behavior that can move, the native operations
it still needs, and any missing profile or runtime support. The
[URI handling functions evidence record](./docs/language-profile-m5/families/uri-handling-functions.yaml)
is a starting point for evaluating whether coercion, escaping, and errors can
move with the current string primitives. A unit that uses existing runtime
interfaces can proceed independently of new FFI features. Record a required
generated binding under [*PLAN-FFI.md*](./PLAN-FFI.md).

Compare each replacement at its original public entry points using the
unit's evidence record. Keep native execution evidence separate from
cross-link evidence. Report what moved to TypeScript, what Oseo generated,
and what remains handwritten. Adopt an implementation when it preserves
the contract, reduces the handwritten work including newly introduced
helpers, and meets the limits set for that unit. Retain the C implementation
when a prerequisite is missing and record what would make the next attempt
possible.

The URI family's first unit is Encode, reached through `encodeURI()` and
`encodeURIComponent()`. Its
[baseline record](./docs/evidence/uri-encode-c-baseline/README.md) fixes
twenty handwritten boundary operations and the comparison limits. A
private-entry probe compiled the operand conversion, but the body read code
units through the replaceable `String.prototype.charCodeAt` and could not throw
the called function's realm `URIError`. Each concatenation copies the
accumulated output, so total copying grows with the square of the output
length. A balanced variant merges fixed chunks in levels and produces the
expected output. On the 3,584-unit input, its modeled allocation before
interning savings is 15.4 times the C builder's units. Ordinary runs retain the
allocated units until the context is destroyed. The next unit is a trusted
string-construction primitive for private code, designed together with an
unobservable code-unit read. The generated wrapper charged 1,268 frame slots
before conversion, while both C functions succeed at the 65,536-slot ceiling.
Retain the C implementation until the prerequisites in the baseline record
exist.

A registered scan candidate moved source operations into generated C inside
the URI dispatcher. The checked GCC sanitizer build used 240 more bytes of
stack at a compiled conversion callback. A later shared-span build passed
that callback and used 80 more bytes in seven paired dispatches. The staged
triplet successor reduced stack-pointer movement in all measured Linux
dispatches in both configurations. Its focused native macOS comparison
passed with Node.js and Deno in checked and optimized builds. The paired
Linux comparison passed the frozen call, build, and executable size limits.
The default runtime stages the generated scan header as a regular asset.
`runtime:uri-scan:update` regenerates it from the TypeScript scan during
development, and `check:uri-scan` verifies the bytes. The public build
paths consume the same header with the rest of the native assets. The
[registered scan decision](./docs/evidence/uri-encode-c-baseline/registered-scan.md)
records the qualification attempts and the checks for the shipped runtime.
