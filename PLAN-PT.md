Property-based testing plan
===========================

Status
------

Implementation status: active, initial adoption in progress. M4 landed the
pinned runner, explicit replay configuration, deterministic module-graph
properties, and bounded native asynchronous schedule properties. M5 extended
these models into grammar-based compatibility work under the property contract
in [*DESIGN.md*](./DESIGN.md#testing-and-observability).

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-GC.md*](./PLAN-GC.md), [*PLAN-WASM.md*](./PLAN-WASM.md), the frozen
language profiles, and the accepted records under *docs/adr/*. When generated
evidence invalidates an assumption in one of those documents, the
implementation change must update the affected document rather than weakening
the property.


Goal
----

Property-based tests should search the admitted JavaScript and TypeScript state
space for violations of Oseo's semantic contracts. They complement reviewed
fixtures and standards suites by generating structured programs, values, state
transitions, module graphs, and schedules, then shrinking a failure to the
smallest case that still exposes it.

The strongest properties compare independent observations:

 -  Oseo execution against Node.js and Deno reference execution;
 -  specialization-enabled execution against specialization-disabled
    execution;
 -  ordinary collection against collection forced at every safepoint;
 -  source hints against removed or deliberately false hints;
 -  equivalent module graphs, schedules, and source transformations; and
 -  implementation state against a small executable model.

A generated case is useful only when its domain and oracle are explicit. Merely
compiling random source without crashing is fuzzing evidence, not evidence that
the compiler preserved JavaScript behavior.


Relationship to the roadmap
---------------------------

M4 established generated module graphs, promise transitions, asynchronous
continuations, and task schedules. The shared runner uses unchanged package
test sources under Node.js and Deno. A bounded native suite compares generated
schedules with both hosts, both specialization policies, forced collection, and
an independent observation model.

M5 broadens this work into grammar-based differential generation across the
expanded ECMAScript profile. M5 should reuse the generator, shrinker,
observation, and replay contracts established here. It must not begin with a
second unrelated random-program framework.

The collector track in [*PLAN-GC.md*](./PLAN-GC.md) extends the same generated
programs with ordinary adaptive collection, every-safepoint collection,
deterministic tiny heaps, selected allocation counts, heap verification, root
liveness replay, and later barrier verification. Collector policy changes do
not create a second random-program or replay framework.

The deferred interactive-development track in
[*PLAN-REPL.md*](./PLAN-REPL.md) extends the same infrastructure with structured
submission sequences, persistent bindings, code-artifact lifetimes, and prompt
schedules. Those properties begin only after the REPL session model has an
accepted contract; this plan does not invent the interactive semantics.

The deferred dynamic-source track in [*PLAN-DYN.md*](./PLAN-DYN.md) adds
capability derivation, finite dynamic module sets, late artifact validation,
compiler-enabled execution, and code-reclamation models. Those properties
begin only after the applicable capability or semantic unit has an accepted
contract. A REPL property does not count as language-level `eval` evidence.

The native I/O track in [*PLAN-NIO.md*](./PLAN-NIO.md) extends the schedule
model with injected completions, partial transfers, cancellation races,
wakeups, independently injected monotonic and epoch real time, wall-clock
discontinuities, name-resolution answers and failures, and fallback selection.
Its deterministic adapter remains the oracle. Native conformance observes
clocks and completions without synthetic clock control. When that work lands, a
failing native run must retain its host-selected merged scheduler trace,
including monotonic observations, epoch real-time reads, timer deadlines, and
scheduler task order, then replay that trace through the deterministic adapter.
Real kernel timing is retained evidence, not a property precondition.

The regular expression work in
[*PLAN-REGEXP.md*](./PLAN-REGEXP.md) adds a structured pattern grammar whose
shrinker preserves captures, references, assertions, and flag-sensitive
validity. It compares dynamic construction, generic matching, and
ahead-of-time literal strategies with both reference hosts. The matcher model
does not become a second random-source framework; it composes with the same
seed, replay, target, specialization, and forced-collection controls.

The BigInt work in [*PLAN-BIGINT.md*](./PLAN-BIGINT.md) adds structured sign
and magnitude values, exact literals in every admitted radix, coercion cases,
operator trees, and fixed-width conversions. Its shrinker preserves the
mathematical boundary under test, including immediate-range transitions,
carry and borrow edges, mixed numeric types, and allocation points. Bounded
operations compare an independent sign-and-magnitude model as well as both
reference hosts.

The WebAssembly work in [*PLAN-WASM.md*](./PLAN-WASM.md) adds typed binary
module models, controlled invalid encodings, mixed ECMAScript and WebAssembly
graphs, store command sequences, and JavaScript boundary values. Static AOT and
runtime execution compare the same admitted module where both paths exist. The
shrinker preserves validation, import, trap, conversion, memory, table, or
reference behavior rather than reducing every failure to an empty module.

Property tests do not replace test262 or later web-platform tests. Standards
suites prove behavior for reviewed specification cases. Property tests explore
combinations, values, transformations, and execution states that a fixed suite
cannot enumerate economically.


Tool choice
-----------

Use [`fast-check`] as the generation, shrinking, replay, and property runner.
Pin one stable release through pnpm in the root development dependencies. Do
not use an experimental build or introduce another package manager lockfile.

`fast-check` remains test infrastructure. Compiler core, frontend, backend,
runtime, host, and toolchain production sources must not import it. Initial
arbitraries live beside the tests that own them. A generator becomes a public
`@oseo/testkit` API only after two or more packages need the same semantic
model and its ownership contract is stable.

Prefer compositional arbitraries such as `record`, `tuple`, `oneof`, `option`,
`array`, `letrec`, and `commands`. Do not use `gen` in replay-critical suites;
its generated dependencies do not retain the same shrinking and replay
properties as a composed arbitrary. Avoid `filter` as the main way to obtain
valid programs. Construct admitted inputs directly so the runner spends its
budget executing properties rather than discarding cases.

Keep the structured case as the property input and print source inside the
predicate. Mapping a generated program to an opaque source string before the
property runs discards the structure needed for useful shrinking and failure
reports.

Pass runner parameters explicitly through an Oseo-owned test helper. Do not
rely on process-global configuration that one suite can leak into another. The
helper owns the reviewed seed set, case count, size limit, timeout policy, and
failure reporter while returning ordinary `fast-check` parameters.

[`fast-check`]: https://fast-check.dev/


Property contracts
------------------

Every property suite defines four things in code and in its test description:

1.  The domain names the generated inputs and the applicable language profile.
2.  The preconditions state facts guaranteed by construction. Broad rejection
    with `filter` or a property-local early return is not a domain definition.
3.  The oracle names the observations or model states being compared.
4.  The failure report prints enough information to replay and understand the
    minimized case without adding debug statements.

A property must be deterministic once its seed, replay path, compiler options,
target, and injected host state are fixed. It must not depend on wall-clock
timing, filesystem enumeration order, ambient environment variables, or an
unrecorded random source.

Native I/O observation is not deterministic merely because its generated
command seed is fixed. Once native I/O properties exist, such a run must record
the merged scheduler trace required to turn completion order, timer placement,
and epoch real-time observations into injected host state. Deterministic replay
uses that trace with the test adapter and does not require the kernel to choose
the same order again.

Native properties select the supported target from normalized execution-host
facts. Replay and retained failure records include the operating system,
architecture, exact target, and sanitizer modes. Linux AMD64 and macOS AArch64
run the same ordinary and extended generated domains; AArch64 Linux remains
compile-link evidence rather than a property execution.

The property runner's success count means executed cases. Unsupported syntax,
discarded generations, reference disagreement, infrastructure failures, and
timeouts must not be counted as semantic passes.


Generated program model
-----------------------

Generate a small Oseo-owned test model rather than bootstrap-parser nodes or
raw source fragments. The model mirrors only the frozen language profile needed
by a suite. It does not become another compiler IR and must not be imported by
production code.

The initial model covers:

 -  all admitted primitive values, with named representations for `NaN`,
    infinities, and negative zero;
 -  lexical bindings, parameters, calls, returns, and admitted control flow;
 -  generic arithmetic, comparison, conversion, and concatenation;
 -  TypeScript and JSDoc hints with explicit provenance;
 -  ordinary objects, arrays, descriptors, prototypes, and property updates;
 -  closures, receivers, constructors, exceptions, and abrupt completion; and
 -  an ordered observation log that reference and native executions can print.

Generators must be scope aware. A binding reference can name only a binding
available at that point, and shrinking must not leave a dangling name. One
acceptable representation uses binding slots in the generated model and
assigns source names only when printing. The printer must produce stable source
for a fixed model and preserve the evaluation order represented by that model.

Keep valid and invalid generation separate. A valid generator produces source
accepted by the named profile. An invalid generator begins with a valid model
and applies one controlled mutation, such as an unsupported syntax form or an
invalid early error. The resulting property asserts the exact diagnostic phase,
owned error code, and source location.


Value and boundary generation
-----------------------------

Uniform random values under-sample the boundaries that distinguish JavaScript
semantics from C or tagged-word behavior. Each value arbitrary combines broad
generation with reviewed boundary classes.

Number generation includes:

 -  immediate signed 48-bit limits and their adjacent values;
 -  safe-integer limits and values just outside them;
 -  positive and negative zero;
 -  integer, fractional, subnormal, infinite, and `NaN` values;
 -  values whose addition, subtraction, or conversion crosses a boundary; and
 -  decimal source spellings that map to the same binary64 value.

String generation includes empty strings, ASCII, non-ASCII BMP code units,
surrogate code units, embedded NUL, numeric-looking strings, and property names
with special object behavior. Object and array generation emphasizes absent
properties, stored `undefined`, index boundaries, descriptor changes, prototype
replacement, and shape-invalidating mutations.

Reviewed boundary cases remain ordinary example-based tests. They may also be
passed to the property runner as explicit examples, but random generation must
not become their only coverage.


Shrinking contract
------------------

Shrinking is part of the test design. A suite is incomplete if its typical
failure leaves a program too large to understand or produces an invalid case
outside the property's domain.

Program shrinkers should try, in this order where applicable:

1.  Remove unrelated functions, statements, bindings, object properties, and
    module nodes.
2.  Reduce control-flow depth, expression depth, argument counts, and command
    sequence length.
3.  Replace complex values with boundary representatives such as `0`, `-0`, an
    empty string, `undefined`, or one small object.
4.  Reduce names, source locations, hint sets, and graph labels without changing
    the failing semantic relation.

Removing syntax must preserve binding closure, evaluation prerequisites, and
the language profile. Module-graph shrinking must preserve resolvable edges and
canonical identities unless the property deliberately tests a resolution
failure. Schedule shrinking must preserve the enqueue relations required to
reach the failing observation.

Do not disable shrinking to make a slow suite fit the ordinary test budget.
Reduce the number or size of generated cases, split the property, or move an
exploratory workload to the extended tier. Replay of a minimized failure must
remain available.


Frontend and diagnostic properties
----------------------------------

The parser adapter and frontend properties cover both accepted and rejected
source:

 -  printing a valid generated model and parsing it produces owned syntax with
    the expected structure, locations, and hints;
 -  parsing the same source twice produces identical owned output and
    diagnostics;
 -  bootstrap-parser objects, errors, and stack traces never cross the frontend
    boundary;
 -  removing comments that are not JSDoc leaves executable behavior unchanged;
 -  TypeScript and equivalent JSDoc hints select equivalent specialization;
 -  removing or falsifying a hint can change specialization selection but not
    accepted generic semantics; and
 -  each controlled invalid mutation produces a stable, source-located owned
    diagnostic at the documented phase.

Parser robustness over arbitrary bytes and unrestricted JavaScript grammar is
a separate fuzzing concern. It may reuse replay utilities, but it must report a
different evidence class and must not inflate the valid-program property count.

The M5 class constructor early-error suite generates class declarations and
named or anonymous expressions, zero or one constructor for valid bodies, and
two to four constructors for invalid bodies. Up to three permitted member
groups, four constructor spellings, four line endings, strict directives and
prefix lines preserve useful syntax and location boundaries. Invalid bodies may
also place an unsupported field before the first constructor or an unsupported
import in its body, so masking by earlier syntax stays covered; both shrink
away.

Its two domains reserve `0x60008700` and `0x60008701` and add 64 ordinary
cases, with the same construction and shrinking at ten times the budget in the
extended gate.

Node.js syntax checks and Deno `eval --ext=js` provide independent oracles. The
explicit JavaScript goal avoids TypeScript transpilation changing the source
being measured. A fixed multiline static constructor method retains the
minimized oracle-methodology regression.

Invalid bodies reject with exact `OSEO0001` spans under both specialization
options before HIR or MIR exists; there is no native executable, allocation,
safepoint or guard to observe.

The M5 optional legacy lookup suite generates one to three prototype levels for
either `__lookupGetter__` or `__lookupSetter__`. Each level is empty or holds a
user method, a getter that returns a method, or a non-callable value, over an
intrinsic, null, or proxy root.

A chain of empty levels over the intrinsic prototype is rewritten to start with
a user method, so the first domain never needs a precondition. Its independent
model chooses the innermost defined level. Node.js and Deno must agree with
that model before native execution runs. Native execution runs under both
specialization options with absent, truthful, and false hints and collection at
every safepoint. Native runs assert collections and, when specialized,
shape-guard misses.

The second domain generates zero to three empty levels over the intrinsic
prototype after one or two shadowed warm reads. It checks the exact stdout,
line and column, and `OSEO1001` text. Its reference is the profile rule, not a
reference host, because Node.js and Deno implement the optional methods. The
runtime prints no counters after that uncatchable diagnostic, so this domain
checks the specialized read shape in MIR while the first domain measures misses
through the same read.

The family reserves `0x60008800` and `0x60008801` and adds 20 ordinary cases,
with the same construction and shrinking at ten times the budget in the
extended gate.


HIR and MIR properties
----------------------

Generated owned syntax should exercise normalization and lowering without
asserting incidental block numbers or temporary names. Add reusable validators
for representation invariants before expanding structural generation.

The validators and properties check that:

 -  every binding, block, value, parameter, and continuation reference resolves;
 -  every block has one terminator and every successor accepts the supplied
    block arguments;
 -  source evaluation order is retained before specialization;
 -  abrupt completion and exceptional edges remain explicit;
 -  every collecting operation is a declared safepoint with a sufficient root
    budget;
 -  lowering the same owned input and options twice is deterministic;
 -  disabled specialization contains no guarded operation or private fast path;
 -  an enabled guard miss and overflow edge reach the named generic block; and
 -  MIR printing remains stable enough to reproduce a minimized graph.

Direct arbitrary MIR generation is deferred until the validators define a
complete well-formedness contract. Initial suites generate source or owned
syntax and reach MIR through production stages so they do not spend most of
their cases constructing impossible compiler states.


Differential semantic properties
--------------------------------

For every valid generated program shared by the reference hosts, compare the
complete observation under Node.js, Deno, specialization-disabled native
execution, and specialization-enabled native execution. The observation
includes standard output, standard error after private counter removal, exit
status, returned values exposed by the fixture protocol, and thrown completion.

Reference disagreement is a failed or unsupported test premise, not a native
pass. The suite must retain the generated source and classify whether the
language profile accidentally admitted host-specific behavior.

Metamorphic properties may avoid a reference engine when the transformation is
known to preserve behavior. Initial transformations include:

 -  add, remove, or falsify TypeScript and JSDoc hints;
 -  rename generated lexical bindings consistently;
 -  switch specialization policy;
 -  vary non-semantic source whitespace and comments; and
 -  reorder declarations or module inputs only where the frozen profile proves
    that order unobservable.

Do not add a transformation merely because it is usually safe. JavaScript
coercion, property access, getters, exceptions, and asynchronous scheduling
make many familiar compiler rewrites observable.


Specialization properties
-------------------------

Each specialization contributes a generated domain before it is accepted. The
domain covers guard hits, each distinct guard miss, overflow or shape failure,
and a path that commits visible state before or after the guarded operation.

For every generated case:

 -  enabled and disabled observations are equal;
 -  truthful, absent, and false hints have equal observations;
 -  each selected specialization has its required guard and one compiled
    generic fallback;
 -  counters distinguish hits, misses, overflow, and generic helper calls;
 -  a miss does not replay a call, conversion, property key, or side effect; and
 -  the fast path retains its documented allocation and helper-call limits.

Counter expectations come from the generated model, not from copying the
runtime's counters after execution. A structural assertion remains necessary
when observational equality alone cannot prove that the fast path exists.


Runtime and collector properties
--------------------------------

Use model-based command sequences for stateful runtime behavior. A small model
tracks properties, attributes, prototypes, array length, closure cells, and
expected completion. Commands apply one operation to both the model and the
native program, then compare observations at deliberate checkpoints.

Collector properties run the same generated program under ordinary collection
and collection forced at every declared safepoint. Generated programs keep
values live across nested calls, closure capture, allocation, thrown
completion, constructor return, and specialized-to-generic transitions.

As [*PLAN-GC.md*](./PLAN-GC.md) checkpoints land, the same properties add tiny
deterministic heaps, selected-allocation collection, heap verification, dead
root-slot checks, and forwarding or barrier verification. A moving probe must
exercise mutable root and heap slots, promotion, large objects, and any accepted
pinning boundary before becoming a default.

For the [runtime comparisons](./PLAN-PERF.md#runtime-experiments), retain
the candidate ID, guard outcome, rejection reason, side-effect order and
seed alongside the existing replay record. Generate inputs at run time
as well as constants so constant folding cannot hide a guard.

 -  Vary string origin, repetition and hash collisions around 8, 16, 32 and
    64 UTF-16 units. Sixteen copies of U+1F600 fit the current table's
    length limit. Appending `a` crosses it. Include lone surrogates and
    distinct normalization forms. After collection check dead entries
    disappear and surviving neighbors remain searchable.
 -  Test `2147483647 + 1`, `(-1) >>> 0`, both signed 48-bit boundaries
    and their neighbors. `(2 ** 53 + 1) - 2 ** 53` must yield positive
    zero. Include `Object.is(0 * -1, -0)`, `1 / -0`, NaN, underflow, string
    concatenation, mixed BigInt errors and a throwing `valueOf()` that
    records how often it ran.
 -  Force collection during a borrow and between BigInt additions.
    Compare exclusive results with captured and cross-realm aliases.
    Exercise a rooted cycle and a dead cycle, a `WeakMap` value pointing
    back to its key, job-scoped retention and cleanup cancellation. Check
    ordering at controlled checkpoints without fixing ordinary cleanup times.
 -  Where applicable, vary holes versus stored `undefined`, inherited
    indexes, custom iterators, deleted and reinserted keys, getter calls,
    distinct function identities and promise job order.

Failure injection is generated independently of program generation. Allocation
failure points, root-budget exhaustion, and supported host failures are selected
from declared operations. The property verifies the owned diagnostic or
language completion and confirms that cleanup restores runtime state.

Inject failures separately into each string table buffer growth and
verify charges after partial success. A failure injected on attempt two
must stop at two. Exercise real allocation recovery separately with a
successful retry and a failing retry at a verified safepoint.

Sanitizer findings fail the property even when JavaScript observations match.
The minimized source, compiler options, collection mode, failure point, and
sanitizer output belong to one retained failure record.


M4 module and asynchronous properties
-------------------------------------

The landed M4 model follows the frozen profile and architecture records. Later
extensions update the model only after their corresponding profile section and
decision are current.

Module generators create canonical module identifiers, source modules, import
and export entries, dependency edges, and controlled aliases. They cover
acyclic graphs, synchronous cycles, strongly connected components, missing or
ambiguous exports, and failures during evaluation. Properties compare live-cell
identity, namespace keys, evaluation order, failure propagation, and one native
instance per canonical module.

Promise and job generators use model-based commands for construction,
settlement, handler attachment, chaining, rejection, and queue draining. The
model checks single settlement, FIFO reaction order, self-resolution behavior,
and the frozen unhandled-rejection checkpoint.

Asynchronous-function generators choose suspension points and locals that are
live across each `await`. Properties compare continuation results, thrown
completion, collection at every suspension safepoint, and enabled or disabled
specialization without retaining a native C stack frame.

Timer and event-loop properties use an injected deterministic clock and task
source. They must not wait for real time. Generated schedules vary deadlines,
equal-deadline insertion order, microtasks created by tasks, referenced handles,
and pending promises. The model decides whether the executable should make
progress, remain alive, or exit.


WebAssembly properties
----------------------

WebAssembly generators begin only after the applicable core feature and module
integration matrices are frozen. A typed structured module is the primary
input. Binary encoding is derived from that model so valid properties do not
filter arbitrary bytes until one happens to validate.

The valid model covers admitted types, functions, blocks, imports, exports,
globals, memories, tables, data and element segments, start functions, and
references. It can compose a mixed graph whose WebAssembly imports resolve to
ECMAScript or WebAssembly exports. An independent model predicts validation,
instantiation order, results, mutations, traps, and published exports.

Controlled invalid generators mutate one length, index, opcode, type,
declaration, limit, import, or section rule at a time. They compare the owned
build diagnostic or specified JavaScript error phase without requiring hosts to
word diagnostics identically. Shrinking retains the invalid rule and byte
offset relationship.

Stateful commands instantiate modules, invoke exports, grow memories, read and
write linear bytes, mutate tables and globals, trigger traps, and release
wrappers. Properties compare static AOT with independent reference engines and,
once M6 lands, with Oseo's runtime-byte engine. Ordinary and forced collection
must retain every JavaScript reference reachable from a store, instance, table,
global, wrapper, or suspended imported call.

Failure records add the minimized module model, encoded bytes, feature matrix,
mixed graph, import object, compiler and engine identities, target artifacts,
and trap or publication schedule to the shared seed and replay contract. A
fixed defect leaves an ordinary binary or source fixture even when its random
seed remains useful exploration evidence.


M5 synchronous iterator properties
----------------------------------

The first M5 source-to-native grammar property generates bounded integer
iterables, each admitted identifier or member `for-of` head form,
early-transfer positions, and normal or throwing `return` methods. Its
independent model predicts the result or error, accumulated values,
iterator-step count, and close count. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled execution
with collection forced at every safepoint. The separate binding property below
owns declaration-pattern heads.

The ordinary suite uses seed `0x60001800`, ten successful cases, at most five
values, and no filtering. The extended tier raises the reviewed size to nine
values and runs ten times the ordinary budget through the shared replay
controls. Fixed native fixtures retain the non-generated boundaries: lexical
TDZ, fresh closure cells, assignment failure, nested outward transfer, step
failure without close, and close-completion precedence.


M5 array spread properties
--------------------------

The array literal spread property generates two bounded integer sequences per
case and uses them in one literal with two spread segments. The first segment
varies across ordinary array, custom iterable, captured-`next`, throwing-step,
and non-iterable modes. Its independent model predicts the accumulated values
and hole, left-to-right marker order, iterator-step count, close count, and
thrown error identity. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled execution
with collection forced at every safepoint.

The ordinary suite uses seed `0x60000500`, ten successful cases, at most five
values per spread, and no filtering. The extended tier raises the reviewed
size to nine values per spread and runs ten times the ordinary budget through
the shared replay controls. Fixed native fixtures retain multiple spreads,
captured method invalidation, abrupt steps without close, holes, and evaluation
order.


M5 argument spread properties
-----------------------------

The call and constructor argument spread property generates two bounded integer
sequences per case and combines ordinary arguments with spread segments. Each
case selects an intrinsic, method, dynamic function, or ordinary constructor
consumer. Its independent model predicts the result, left-to-right marker
order, iterator-step count, close count, and thrown error identity. Each case
compares Node.js, Deno, specialization-disabled native execution, and
specialization-enabled native execution with collection forced at every
safepoint.

The ordinary suite uses seed `0x60000900`, ten successful cases, at most five
values per spread, and no filtering. The extended tier raises the reviewed size
to nine values per spread and runs ten times the ordinary budget through the
shared replay controls. Fixed native fixtures retain `Promise` construction,
callee-before-argument evaluation, abrupt spreads without close, and the
absence of invocation after a spread failure.


M5 array binding properties
---------------------------

The array binding property generates a standalone `const`, `let`, or `var`
declaration with one recursive array pattern. Shapes cover an ordinary head, an
elision with an `undefined` default, a nested array, an identifier rest, and a
nested array rest. Inputs vary across arrays, custom iterators, abrupt steps,
throwing defaults, and absent, truthful, or deliberately false TypeScript hints
from homogeneous array, fixed tuple-spread, and tuple-rest annotations.

Its independent model predicts the bound value, step count, close count, thrown
error identity, and the exact binding leaves that receive hints, including
unambiguous leaves inside a nested array rest and members or suffixes after a
fixed tuple spread. Nested array patterns also vary matching and scalar
annotation members; a scalar mismatch leaves that subtree unhinted without
changing the modeled execution.

Each case compares Node.js, Deno, specialization-disabled native execution, and
specialization-enabled native execution with collection forced at every
safepoint. Fixed frontend regressions retain variadic array rests,
type-reference spreads, and object targets inside an array rest as unhinted.
They also pin the ordinary unsupported-type diagnostic for a member exposed by
fixed spread expansion.

The ordinary suite uses seed `0x60000400`, ten successful cases, at most five
values, and no filtering. The extended tier raises the reviewed size to nine
values and runs ten times the ordinary budget through the shared replay
controls. Fixed native fixtures retain lexical temporal dead zones, `var`
hoisting and redeclaration, function-name inference, direct awaited
initialization and writes, early and exhausted iterators, nested close order,
abrupt steps without close, and close-completion precedence.


M5 object binding properties
----------------------------

The object binding property generates a standalone `const`, `let`, or `var`
declaration with static, computed, defaulted, nested object, or nested array
properties. Inputs vary across ordinary objects, strings, numbers, `null`,
`undefined`, and absent, truthful, or deliberately false TypeScript hints.

Its independent model predicts the bound value, computed-key and default order,
and nullish `TypeError`. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled execution
with collection forced at every safepoint.

Generated computed properties include literal and dynamic keys with absent,
truthful, and false annotations. They remain unhinted because the structural
mapping admits only noncomputed source properties. Nested array and object
properties also vary matching and scalar annotation members; a scalar mismatch
leaves that subtree unhinted without changing the modeled execution.

The ordinary suite uses seed `0x60002000`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain
temporal dead zones, function-name inference, symbol keys, primitive property
reads, nested patterns, nullish ordering, `var` hoisting, and awaited
initialization.

The object rest property uses seed `0x60002200` and generates `const`, `let`,
and `var` declarations with static, computed string, or computed symbol
exclusions. Its independent oracle predicts the selected value, ordered string
keys, retained and excluded symbols, omitted non-enumerable and inherited
properties, fresh data descriptors, and computed-key evaluation count. Each
case compares Node.js, Deno, and both native specialization policies, with
collection forced on the enabled path. The ordinary suite runs ten cases over
five bounded own properties without filtering; the extended tier runs ten times
that budget. Fixed native fixtures retain empty exclusions, primitive string
indices, nested rest targets, symbol exclusions, and declaration-kind hoisting.


M5 catch binding properties
---------------------------

The catch binding property generates an array or object catch parameter with a
default and rest target. Inputs vary between a present value, a missing value,
and `null`. Its independent model predicts the selected bound value, retained
rest value, or escaped nullish `TypeError`. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled native
execution with collection forced at every safepoint.

The ordinary suite uses seed `0x60000a00`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain fresh
catch cells, function-name inference, iterator cleanup after a default failure,
step failure without close, nullish object failure, and `finally` execution
when catch parameter initialization completes abruptly.


M5 function binding properties
------------------------------

The function parameter binding property generates a synchronous or asynchronous
function with an array or object parameter containing a default and rest
target. Inputs vary between a present value, a missing value, and `null`, plus
an absent, truthful, or deliberately false name-based JSDoc or structurally
mapped TypeScript hint. Its independent model predicts the selected bound
value, retained rest value, or observed nullish `TypeError`. TypeScript cases
also generate nested container mismatches that remain unhinted without changing
the modeled execution. Asynchronous cases observe errors through promise
rejection. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled native
execution with collection forced at every safepoint.

The ordinary suite uses seed `0x60002600`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. The asynchronous and hint dimensions
use the same direct structured generation and shrinking. TypeScript cases use
inline object and tuple annotations whose primitive member hints map directly
to binding leaves. Fixed native fixtures retain nested defaults and rest,
arrows, asynchronous rejection, constructors, later-parameter temporal dead
zones, iterator cleanup after a default failure, body-declaration isolation,
and function length.


M5 default parameter properties
-------------------------------

The default parameter property generates a synchronous function whose second
identifier parameter defaults to the first parameter plus a bounded integer.
The call either supplies the second value or omits it. Its independent model
predicts the selected value and a function length of one. Each case compares
Node.js, Deno, specialization-disabled native execution, and
specialization-enabled native execution with collection forced at every
safepoint.

The ordinary suite uses seed `0x60000d00`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain
explicit `undefined`, null, prior and later references, body-declaration
isolation, abrupt initializers, constructors, arrows, function-name inference,
and function length.


M5 rest parameter properties
----------------------------

The rest parameter property generates a synchronous function with zero to
three fixed identifier parameters followed by one rest parameter. The call
supplies zero to six bounded integer arguments. Its independent model slices
the argument list at the fixed-parameter count and predicts the fresh array's
length, first value, last value, and the function length. Each case compares
Node.js, Deno, specialization-disabled native execution, and
specialization-enabled native execution with collection forced at every
safepoint.

The ordinary suite uses seed `0x60002900`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain empty
and nonempty suffixes, heap-valued arguments under forced collection, fresh
identity, arrows, constructors, array and object binding patterns, and function
length.


M5 parameter and body var properties
------------------------------------

The parameter and body `var` property generates a synchronous function whose
default, array-pattern, object-pattern, or plain sibling parameter is captured
by a parameter initializer. The body either writes a same-name `var`, or gives
the binding to a top-level function declaration with a same-name `var`
redeclaring it. Its independent model predicts the distinct body value and
captured parameter value. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled native
execution with collection forced at every safepoint.

The ordinary suite uses seed `0x60002700`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain
default and binding-pattern captures, a plain sibling binding, an arrow, and a
rest-only list that reuses its parameter cell. They also retain a top-level
function declaration that owns the body binding beside a same-name `var`.


M5 for-of binding properties
----------------------------

The `for-of` binding property generates a `const`, `let`, or `var` declaration
head with an array or object pattern, default, and rest target. Inputs vary
between present, missing, and nullish values. Its independent model predicts
both closure observations, including fresh per-iteration lexical cells and the
one shared `var` cell, or the escaped nullish `TypeError`. Each case compares
Node.js, Deno, specialization-disabled native execution, and
specialization-enabled execution with collection forced at every safepoint.

The ordinary suite uses seed `0x60001700`, ten successful cases, two
iterations, bounded integer values, and no filtering. The extended tier runs
ten times the ordinary budget through the shared replay controls. Fixed native
fixtures retain lexical temporal dead zones, function-name inference, object
rest, `var` retention, and outer iterator close after pattern failure.


M5 destructuring assignment properties
--------------------------------------

The destructuring assignment property generates an array or object assignment
pattern with an existing identifier or member target, default, and rest target.
Inputs vary between present, missing, and nullish values. Its independent model
predicts the assigned value, retained rest value, original right-hand result
identity, or nullish `TypeError` without changing the previous target. Each
case compares Node.js, Deno, specialization-disabled native execution, and
specialization-enabled execution with collection forced at every safepoint.

The ordinary suite uses seed `0x60001000`, ten successful cases, bounded integer
values, and no filtering. The extended tier runs ten times the ordinary budget
through the shared replay controls. Fixed native fixtures retain function-name
inference, member object, key, conversion, read, and default order,
member-target failure cleanup, step failure without close, immutable-target
failure with close, computed-key suppression for nullish source inputs and
member bases, and direct awaited right operands. Fourteen reviewed test262
cases pin identifier writes, nested patterns, defaults, rest, result identity,
nullish and immutable-target errors, and function-name inference under both
strictness and specialization policies.


M5 classic for binding properties
---------------------------------

The classic `for` binding property generates a `const`, `let`, or `var`
declaration head with an array or object pattern, default, and rest target.
Inputs vary between present, missing, and nullish values plus absent, truthful,
or deliberately false TypeScript hints. Its independent cell model predicts
constant observations, fresh per-iteration `let` closures, the one shared final
`var` cell, or an escaped nullish `TypeError`. Each case compares Node.js, Deno,
specialization-disabled native execution, and specialization-enabled execution
with collection forced at every safepoint.

The ordinary suite uses seed `0x60001300`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain array
defaults and rest, object rest, temporal dead zones, nullish failure,
conditional iterator close, lexical closure identity, and post-loop `var`
values. Seven reviewed test262 cases pin the admitted paths.


M5 for-of assignment properties
-------------------------------

The `for-of` assignment property generates an array or object assignment
pattern with existing identifier or member leaves, defaults, and rest. Two
outer iterations vary present, missing, and nullish inputs. Its independent
model predicts the final targets, retained rest values, accumulated body
result, or escaped `TypeError`, together with the outer iterator close count.
Each case compares the model with Node.js, Deno, specialization-disabled native
execution, and specialization-enabled execution with collection forced at
every safepoint.

The ordinary suite uses seed `0x60001600`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain
identifier and member targets, defaults, object rest, immutable-target failure,
nullish member key-conversion suppression, and inner-before-outer iterator
cleanup. Six reviewed test262 cases pin identifier, member, default, and
array-rest heads.


M5 compound assignment properties
---------------------------------

The compound assignment property generates one of the 15 arithmetic,
exponentiation, bitwise, shift, or logical operators with either an identifier
or computed member target. Inputs use bounded integers, with direct nullish
cases for `??=`. Its independent model predicts the assigned result, whether
the right operand and write run, and the object, key, property-key conversion,
and right-operand evaluation counts. Each case compares the model with Node.js,
Deno,
specialization-disabled native execution, and specialization-enabled execution
with collection forced at every safepoint.

The ordinary suite uses seed `0x60000c00`, ten successful cases, bounded
integer values, and no filtering. The extended tier runs ten times the
ordinary budget through the shared replay controls. Fixed native fixtures
retain every operator, expression results, logical short-circuiting, identifier
function-name inference, unnamed property functions, member-reference order,
observable read and write key conversions, and immutable-target failure.
Forty-two reviewed test262 cases pin `+=` inside `for-of` binding loops.


M5 update expression properties
-------------------------------

The update expression property generates prefix or postfix `++` or `--` with
an identifier or computed member target. Inputs vary across bounded numbers,
numeric strings, booleans, and null. Its independent model predicts the
coerced previous value, stored value, expression result, object and key
evaluation counts, and separate read and write key conversion counts. Each
case compares the model with Node.js, Deno, specialization-disabled native
execution, and specialization-enabled native execution with collection forced
at every safepoint.

The ordinary suite uses seed `0x60002e00`, ten successful cases, one update per
program, and no filtering. The extended tier runs ten times the ordinary
budget through the shared replay controls. Fixed native fixtures retain all
four forms, numeric-string coercion, negative zero, infinities, `NaN`, distinct
read and write properties, member-reference order, nullish-base key-conversion
suppression, and immutable-target failure. Four reviewed test262 cases cover
the four forms, and two parse negatives retain strict `arguments` early errors.


Test placement and package boundaries
-------------------------------------

Package-owned properties live under *packages/<package>/tests/* and use the
*.property.test.ts* suffix. They import `test` from `node:test` and `assert`
from `node:assert/strict`, exactly like other cross-host tests. The same files
run unchanged under Node.js and Deno.

Cross-package source-to-native properties live under *tests/property/*. Test
models, printers, and arbitraries that serve only those properties stay in that
directory. Do not import them from production packages or package-owned tests.

An arbitrary shared by package tests may move to a documented public
`@oseo/testkit` subpath. That move requires a package-boundary review. The
public type must describe Oseo's test model rather than exposing a concrete
runner type as an engine contract. `@oseo/compiler` must not depend on
`@oseo/testkit` or `fast-check`.

Generated source, C, executables, and replay metadata go to a temporary
directory. Successful runs remove them. Failures retain them through the
existing native-fixture artifact protocol. Do not commit transient generated
artifacts.


Execution tiers and budgets
---------------------------

Property testing uses two execution tiers. Both are deterministic once their
reported seeds and injected host state are known. A native I/O conformance run
is observational evidence until its merged scheduler trace is replayed through
the deterministic adapter.

The ordinary gate runs through `mise run test`. Package-level pure properties
are discovered by the Node.js and Deno tasks. Cross-package native properties
are discovered by the Node.js task and can run alone through
`mise run test:property:native`. The initial minimum per property and reviewed
seed is:

| Property cost                          | Successful cases |
| -------------------------------------- | ---------------- |
| Pure model, printer, or runtime helper | 1,000            |
| Frontend, HIR, MIR, or C emission      | 250              |
| Native compile and execution           | 10               |

The extended tier runs through `mise run test:property:extended`. It executes at
least ten times the ordinary case count and varies size limits and reviewed
seeds. Native builds retain their execution host, target, and sanitizer
context. The task runs before a release and when a change alters generators,
lowering, the runtime, or specialization. A scheduled continuous-integration
owner and a
machine-readable aggregate summary remain adoption work.

Case floors may change only after recording test duration, generated size, and
bug-finding evidence. A time limit must mark an incomplete suite as a failure;
it must not turn unexecuted cases into a pass. Slow shrinking may continue in
the extended tier, but ordinary failures must still print a direct replay.

The ordinary gate uses a small checked-in seed set so Node.js and Deno receive
the same cases. The extended tier adds explicitly recorded seeds chosen by its
invocation. Seeds that found a defect are added to the reviewed set unless the
minimized regression fixture makes the seed redundant and the removal is
explained.

Every ordinary property family owns one source file and one aligned block of
256 signed 32-bit seeds in *tests/property-seeds.yaml*. A new family reserves
an unused block in that registry before choosing a seed. Multiple domains in
one family take distinct slots from its block; the same domain may reuse its
seed when two runner calls deliberately exercise the same generated cases.
Blocks and assignments remain stable after review. A seed change still needs
an exact compatibility-ratchet override and must preserve or deliberately
replace shrinking and replay quality. `OSEO_PROPERTY_SEED` is a replay or
extended-run selection and does not transfer ownership of the ordinary seed.


Replay and failure records
--------------------------

Every failure report includes:

 -  suite name and language profile;
 -  `fast-check` version, random generator, seed, replay path, size, and run
    count;
 -  command replay metadata for model-based properties;
 -  Node.js, Deno, target, specialization, collector, and sanitizer modes;
 -  minimized structured input and printable source;
 -  reference and native observations;
 -  private counters when enabled; and
 -  the retained artifact directory for a native failure.

The current property tasks accept `OSEO_PROPERTY_SEED`, `OSEO_PROPERTY_PATH`,
`OSEO_PROPERTY_RUN_SCALE`, and `OSEO_PROPERTY_SIZE` without editing a test.
`test:property:native` does not yet load scheduler traces or recognize
`OSEO_PROPERTY_TRACE`; native I/O property work has not started.

Before a native I/O property enters a test gate, its implementation must add a
versioned merged scheduler trace to the failure record, including monotonic
observations, epoch real-time reads, timer deadlines, wait returns, and task
order. The trace header binds the schedule to the minimized case with a digest
of its versioned canonical structured-input serialization and a separate digest
of the issued-operation stream. It must also add `OSEO_PROPERTY_TRACE` as an
explicit trace-file input. Trace replay must require that explicit input. When
it is supplied, the task must reject an unreadable, incompatible, or
header-mismatched trace instead of ignoring the input or selecting an implicit
latest failure.

That future implementation must print a shell-safe invocation containing the
reported seed, replay path, and trace path. With `OSEO_PROPERTY_TRACE` set,
`test:property:native` must check that the trace header matches the suite, seed,
replay path, canonical structured-input digest, and issued-operation digest,
then replay it through the deterministic adapter. It computes both digests from
the reconstructed case before injecting any clock or completion event. Without
the trace input, running the same seed against a production backend is a new
observational run, not deterministic replay. The planned invocation shape is:

~~~~ sh
# Planned interface; not implemented by the current task.
OSEO_PROPERTY_SEED='...' OSEO_PROPERTY_PATH='...' \
  OSEO_PROPERTY_TRACE='...' mise run test:property:native
~~~~

A fixed defect is represented by a reviewed example-based regression test or
fixture containing the minimized case. Seed replay is diagnostic metadata, not
the permanent regression test: a dependency update or arbitrary refactor may
change a shrink path even though the underlying compiler defect is unchanged.

Do not rerun a failing random seed until it happens to pass. A reproducible
semantic failure blocks the change. A non-reproducible failure blocks the
property suite until its unrecorded input, ambient state, or race is found and
removed.


Changes to *CONTRIBUTING.md*
----------------------------

The first implementation change updates [*CONTRIBUTING.md*](./CONTRIBUTING.md)
in the same commit. It refreshes the opening milestone description and adds a
“Property-based tests” subsection under “Tests and checks.”

The contributor guidance states that:

 -  a new semantic unit should identify useful invariants and generated domains
    during test design, even when an example test remains the smallest proof;
 -  new syntax, operators, values, runtime states, and module behavior extend
    their applicable valid and invalid generators;
 -  specializations add generated hit, miss, overflow or invalidation, false-
    hint, and disabled-policy cases;
 -  generators construct admitted structured inputs instead of filtering broad
    random source;
 -  a property keeps its structured input until the predicate prints source;
 -  tests record explicit domains, oracles, seeds, and size limits;
 -  failures are replayed with the reported metadata, minimized, and preserved
    as ordinary regression fixtures before the implementation is fixed;
 -  changing a generator must preserve or deliberately replace its shrinking
    and replay quality;
 -  example, differential, structural, sanitizer, and standards tests remain
    required where they prove a contract that generated observations cannot;
    and
 -  contributors run the applicable ordinary and extended property tasks shown
    by `mise tasks` before submitting generator, compiler, or runtime changes.

The guide also documents test placement, the *.property.test.ts* naming rule,
the distinction between the ordinary and extended tiers, and how to attach a
replay command and minimized source to a bug report or change description.


Documentation changes
---------------------

The implementation that establishes the ordinary property gate updates
[*DESIGN.md*](./DESIGN.md) to name the generator and replay contracts in the
testing strategy. It updates [*ROADMAP.md*](./ROADMAP.md) to record that the M5
grammar-based work extends infrastructure begun during M4.

Each language-profile document identifies the generated domain for newly
admitted syntax and values. Each specialization contract names its generated
hit and fallback classes. M4 profile and decision documents name the model used
for module, promise, continuation, and event-loop properties.

Commands are documented only after they exist. Dependency versions, case
budgets, supported domains, and known generation gaps describe tested current
behavior rather than intended coverage.


Delivery order
--------------

1.  Pin `fast-check` through pnpm and prove one unchanged *.test.ts* property
    under Node.js and Deno. Add shared configuration with explicit seeds,
    complete failure reporting, and incomplete-run failure behavior.
2.  Add value, hint, and small closed-program models for the M2 and M3 profile.
    Add stable printers and unit tests that prove generated models remain in the
    named profile.
3.  Add compiler representation validators and high-volume frontend, HIR, MIR,
    diagnostic, determinism, and specialization-structure properties.
4.  Add bounded source-to-native differential properties across reference
    hosts, specialization policies, and forced collection. Retain minimized
    artifacts on failure.
5.  Add model-based object, array, descriptor, prototype, closure, exception,
    and collector command sequences. Close any M3 defects they expose before
    treating the generator as M4 entry evidence.
6.  Add the ordinary property gate, checked-in seed set, direct replay
    interface, and extended exploration task. Measure both tiers and publish
    their initial budgets in the task descriptions.
7.  Update *CONTRIBUTING.md*, *DESIGN.md*, and *ROADMAP.md* with the landed
    workflow, task names, contributor requirements, and cross-milestone status.
8.  Extend the model and properties with each M4 module, promise, asynchronous,
    and event-loop semantic unit. Do not build all M4 generators as one final
    milestone task.
9.  Expand the same infrastructure into M5 grammar-based differential
    generation, standards-derived domains, and broader value combinations.
10. Extend it with each admitted WebAssembly static-module and runtime-API
    checkpoint, sharing the typed module, mixed-graph, store, shrink, and replay
    contracts owned by [*PLAN-WASM.md*](./PLAN-WASM.md).

Each checkpoint lands with ordinary example tests for fixed defects, current
documentation, and `mise run check` plus the applicable test tasks passing. A
generator that finds an architectural contradiction is successful evidence;
record the minimized case and update the affected plan or decision before
changing the implementation contract.


Exit criteria
-------------

This plan has no single milestone completion date. Its initial adoption phase
is complete when:

 -  one pinned property runner works from the same test source under Node.js and
    Deno without entering production package dependencies;
 -  valid generators cover the implemented M2 and M3 semantic units and invalid
    generators produce owned diagnostic cases;
 -  generated cases shrink to valid, printable, directly replayable inputs;
 -  compiler validators reject malformed HIR and MIR before backend lowering;
 -  ordinary differential properties compare both reference hosts, both
    specialization policies, and forced collection within a measured budget;
 -  model-based runtime properties cover objects, arrays, prototypes, closures,
    abrupt completion, failure injection, and collection safepoints;
 -  every discovered semantic defect leaves a minimized regression fixture;
 -  the ordinary property gate is part of `mise run test`, and the extended tier
    has a documented task and scheduled continuous-integration owner;
 -  failure reports retain seeds, replay paths, source, observations, modes, and
    native artifacts without manual instrumentation;
 -  *CONTRIBUTING.md* describes when and how contributors extend, run, replay,
    shrink, and preserve property tests;
 -  *DESIGN.md*, *ROADMAP.md*, and applicable profile documents describe the
    landed property contracts accurately; and
 -  `mise run check`, `mise run test`, and the extended property task pass from
    a clean checkout.

After initial adoption, every new semantic unit and specialization treats its
generated domain and properties as ordinary acceptance criteria. M5 completes
the grammar-based expansion, but property-based testing remains a permanent
part of Oseo's correctness evidence after M5.
