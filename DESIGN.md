Oseo design
===========

Sanitizer evidence (2026-09-17): historical Zig 0.16.0 runs did not
provide ASan coverage. The separate Linux host C sanitizer lane now verifies
instrumentation; its measured scope is recorded in the
[activity audit](docs/sanitizer-activity.md). This does not retroactively
validate earlier gates or establish macOS ASan coverage. Zig address
self-checks remain TODOs.


Status
------

This is a living design document. It records the constraints that should remain
true as Oseo grows, the boundaries between its major components, and the
decisions that later implementation work must preserve.
The [*WHITEPAPER.md*](./WHITEPAPER.md) white paper explains why Oseo should
exist; this document describes how it is intended to work.

The design may change at any point during development. Experiments, conformance
tests, implementation experience, and compatibility work will expose mistakes
and missing constraints. When they do, this document should change with the
implementation. A statement here describes the current design, not an immutable
promise. Changes that affect the core guarantees require an explicit rationale;
changes to provisional mechanisms are expected as evidence accumulates.

Several low-level choices are deliberately provisional. They need small,
measured prototypes before they become architecture decisions. Those choices
are called out below and should be recorded as architecture decision records
once settled.


Design goals
------------

Oseo compiles JavaScript and TypeScript functions ahead of time into native
code. A compiled function has a generic path that implements the language
semantics available in that Oseo release. It may also have specialized paths
guarded by cheap runtime checks. A failed guard transfers control to generic
code that is already present in the binary.

The following rules define the design:

 -  TypeScript annotations and JSDoc types are optimization hints. Adding,
    removing, or falsifying a hint must not change a program's observable
    behavior.
 -  Specialization must be removable. Compiling a program with specialization
    disabled must preserve its result, output, exceptions, and externally
    visible side effects.
 -  Generic execution is native execution. Oseo does not require an interpreter,
    runtime profiling tier, or deoptimization mechanism to preserve correctness.
 -  Oseo reports unsupported syntax and unsupported host capabilities
    explicitly. It must not silently assign partial or approximate semantics to
    them.
 -  The compiler must remain usable under Node.js and Deno. The compiler core
    must also stay within the TypeScript subset that Oseo intends to compile
    when it becomes self-hosting.
 -  Correctness comes before peak performance. A fast path is accepted only when
    its guard, overflow behavior, exceptional behavior, and fallback are covered
    by tests.


Supported semantics
-------------------

“Generic” does not mean that the first Oseo release implements all of
ECMA-262. Early releases will support an explicit language profile. Within that
profile, every accepted construct must have defined JavaScript behavior for
every value that can reach it. Syntax outside the profile is a compile-time
error.

The profile expands by adding complete semantic units. For example, supporting
the `+` operator for objects also requires the relevant primitive-conversion
behavior and user-observable calls. Oseo must not accept an object-valued `+`
expression and quietly substitute numeric addition.

Each release should publish its supported language profile and test262 results.
Passing selected test262 tests is evidence for a profile; it is not a claim of
ECMAScript conformance. Oseo should claim conformance only when it meets the
requirements of the applicable ECMA-262 edition.


Initial technical direction
---------------------------

Some choices follow directly from the white paper. Others are starting points
that may change after the first vertical slice.

| Area                   | Direction                                                     | Status                              |
| ---------------------- | ------------------------------------------------------------- | ----------------------------------- |
| Compiler language      | TypeScript                                                    | Decided                             |
| Bootstrap hosts        | Node.js and Deno                                              | Decided                             |
| Type information       | Syntax-level hints, without TypeScript type checking          | Decided                             |
| Optimization model     | Guarded specialized paths beside a generic path               | Decided                             |
| Execution targets      | `linux-x86_64-gnu` and `macos-aarch64`                        | Implemented                         |
| Portability target     | `linux-aarch64-musl` compile-link and inspection              | Implemented                         |
| Initial native backend | Generate C11, then invoke Zig's C toolchain by default        | Implemented in M1                   |
| Generic value          | One 64-bit tagged word                                        | Decided in principle                |
| Initial value layout   | NaN-boxing with an immediate signed 48-bit integer            | Accepted for both execution targets |
| Initial collector      | Non-moving, stop-the-world mark and sweep with explicit roots | Implemented in M1                   |
| First specialization   | Guarded signed 48-bit addition with one generic fallback      | Implemented in M2                   |
| Static Wasm modules    | Compile closed *.wasm* dependencies ahead of time             | Planned under *PLAN-WASM.md*        |

The accepted M0 choices and their replacement triggers are recorded under
[*docs/adr/*](./docs/adr/). Choices that remain provisional require an
architecture decision record with alternatives, probe evidence, and the
conditions that would justify revisiting the choice.


Compiler architecture
---------------------

The compiler is split into stages with owned representations between them:

~~~~ mermaid
flowchart TD
    source[JavaScript or TypeScript source] --> parser[Bootstrap parser]
    parser --> syntax[Oseo syntax tree and extracted hints]
    syntax --> hir[Normalized high-level IR]
    hir --> mir[Control-flow MIR]
    mir --> generic[Generic lowering]
    mir --> specialized[Guarded specialization]
    generic --> operations[Backend-neutral machine operations]
    specialized --> operations
    operations --> backend[Initial C11 backend]
    backend --> native[Native object code and Oseo runtime]
~~~~

No stage after the source frontend may depend on the bootstrap parser's AST.
The frontend converts parser-specific nodes, comments, and source locations into
Oseo-owned data structures immediately. This boundary lets Oseo use a mature
parser during bootstrap and replace it later without rewriting optimization or
code generation.

M0 established this architecture as eight publishable packages under
*packages/*. `@oseo/compiler` owns the interfaces, and concrete parser, backend,
runtime, toolchain, and host packages depend inward on those contracts. The CLI
is the composition root. `@oseo/testkit` consumes injected public interfaces
rather than package-private source. Automated checks reject dependency cycles,
private cross-package imports, and concrete dependencies from compiler core.

M1 removed the synthetic backend input. Production input now traverses owned
syntax, resolved HIR, generic MIR, deterministic C11 lowering, static runtime
linking, and native execution. M2 added guarded specialization to this same
pipeline without creating a second composition path.

M5b added `@oseo/unicode` as a ninth package. It owns one reviewed copy of the
Unicode Character Database and the tables generated from it, and nothing else.
Its allowed internal dependency set is empty, so a table lookup cannot pull the
compiler core, a backend, or the runtime adapter in behind it.

Unicode answers therefore come from reviewed bytes rather than from a host
locale, a `wchar_t` classification routine, or a C library regular-expression
facility. A cross-compiled target agrees with the host that built it.

`mise run check:unicode-tables` rebuilds the tables in memory from the pinned
inputs and fails when the checked-in module differs, so the pinned version, the
input digests, and the generated data cannot disagree.

The compiler package keeps those stages in package-private source modules.
*source.ts* and *syntax.ts* own frontend-neutral inputs. *modules.ts* owns graph
construction and linking. *hir.ts*, *hir-build.ts*, and *hir-print.ts* separate
the HIR representation from construction and rendering. *mir.ts*,
*mir-build.ts*, *mir-specialize.ts*, and *mir-print.ts* do the same for generic
lowering, guarded specialization, and MIR rendering. *module-compile.ts* owns
whole-graph asynchronous compilation, *module-json.ts* constructs JSON module
data through generic owned syntax, *compile.ts* composes source compilation,
and *native.ts* owns native extension contracts. *index.ts* remains the public
export and composition surface.

Automated boundary checks reject cycles in the compiler and Babel adapter
source graphs.

The Babel adapter isolates raw parser shapes in *babel.ts*, source indexing and
diagnostics in *locations.ts*, and hint extraction in *hints.ts*. Its
expression, pattern, statement, function, hoisting, and asynchronous conversion
remain one mutually recursive unit in *convert.ts*. *modules.ts* owns module
entry conversion, and *index.ts* is the only public composition surface.


Source frontend
---------------

The frontend parses JavaScript, TypeScript syntax, and JSDoc comments. It does
not invoke `tsc`, resolve TypeScript types, or reject a program because its type
annotations are inconsistent.

The frontend produces two kinds of information:

 -  a syntax tree containing only constructs understood by the current language
    profile;
 -  hints attached to parameters, bindings, expressions, properties, and return
    sites.

Hints must retain their provenance. Diagnostics and IR dumps should distinguish
an explicit TypeScript annotation, a JSDoc annotation, and a fact proven from
syntax or control flow. Proven facts may remove a guard; user annotations may
select a specialization but do not remove the guard that makes it safe.

The bootstrap adapter uses `@babel/parser` with TypeScript syntax, comments,
tokens, and recoverable errors enabled. Parser dependencies belong behind the
frontend boundary. Code in the compiler core must not import them or rely on
their object layout, traversal helpers, or host-specific module behavior. Fatal
and recoverable parser failures become Oseo-owned diagnostics before leaving
the adapter.


Intermediate representations
----------------------------

The high-level IR normalizes syntax while retaining JavaScript evaluation
order, lexical scope, source locations, and abrupt completion behavior.
Syntactic sugar should disappear here rather than leak into every backend.

The mid-level IR is a control-flow graph. It makes guards, conversions, runtime
calls, exceptional edges, and boxing explicit. Its initial operation set should
be small, including operations equivalent to:

~~~~ text
guard_tag
guard_shape
unbox_smi
unbox_number
box_number
add_smi_checked
call_generic
call_runtime
branch
phi
return
throw
~~~~

The names and exact grouping may change. The required property is that a test
can tell whether a guard exists, where its failure edge goes, and whether a
specialized block allocates or calls a generic helper.

M2 implements `guard-smi`, `unbox-smi`, checked addition, boxing, explicit
fallback blocks, and block-parameter result joins. Textual MIR names the
enabled or disabled policy, selected hint provenance, both guard successors,
the overflow successor, the one generic block, and the join. Disabled mode
retains the M1 graph without guarded operations.

MIR is the complete semantic input to native backends. It owns primitive
constants, binding reads and writes, operators, direct call targets, basic
blocks, parameters, hint provenance, and terminators. MIR parameters are copied
instead of retaining HIR parameter objects. A backend must not replay attached
HIR or source syntax, because doing so would let optimized MIR and native
execution diverge.

JavaScript evaluation order must be fixed before specialization. An optimizer
may not reorder property access, conversion, calls, or exceptions merely because
a hint suggests a primitive type.


Generic and specialized paths
-----------------------------

Every accepted function has a generic entry or generic continuation capable of
executing that function for every value supported by the current language
profile. Specialization adds guarded blocks to the same compiled unit or adds
private specialized entries that converge on the same generic implementation.
The representation is an implementation choice; the following behavior is not:

1.  A call reaches a guard selected from static facts and source hints.
2.  Passing the guard enters code that may use unboxed machine values and known
    object layouts.
3.  Failing the guard branches directly to generic code.
4.  Overflow, a shape mismatch, or any invalidated local assumption also returns
    to an appropriate generic continuation.
5.  No state visible to JavaScript may be committed before a guard that can
    still fail, unless the generic continuation is defined to resume after that
    state.

The first specialization is a checked small-integer addition selected by
consistent `number` parameter hints. M2 restricts selection to an exact
two-parameter return addition. Wrong annotations, integer overflow, negative
zero, non-integer numbers, strings, and every other admitted primitive enter
the same compiled generic addition block. The detailed implemented contract is
recorded in [*docs/specialization-m2.md*](./docs/specialization-m2.md).

Object specialization follows the same rule. A shape guard can enable fixed-slot
property access, but a miss must use generic property lookup without
reconstructing or deoptimizing a speculative frame.


Value representation
--------------------

The generic ABI passes and returns a single machine word named `OseoValue` in
this document. It must represent at least numbers, strings, booleans, `null`,
`undefined`, symbols, big integers, and heap object references as those values
enter the supported language profile.

The initial runtime uses a NaN-boxed layout on both supported execution
targets. It canonicalizes numeric NaN
to `0x7ff8000000000000`, stores signed 48-bit small integers immediately, and
uses a distinct tag for heap references below the checked 48-bit user-address
limit. The tag masks are private runtime ABI. ADR 0014 accepts this layout for
macOS AArch64 only with the checked publication boundary, allocator evidence,
forced collection, and address and undefined-behavior sanitizer coverage. The
runtime rejects a pointer with high address or metadata bits before publishing
it and never silently strips pointer authentication or top-byte metadata.

Specialized blocks may hold raw integers, doubles, or pointers in native
registers. A value must be converted back to `OseoValue` before it crosses a
generic ABI boundary, becomes visible to the garbage collector, or is stored in
a generic heap slot.

[*PLAN-BIGINT.md*](./PLAN-BIGINT.md) owns the exact BigInt value and arithmetic
boundary. ADR 0023 selects an all-heap normalized sign-and-magnitude value with
30-bit limbs for M5a. Tag 7 remains unused so any later immediate representation
must earn its ABI cost with measured evidence. BigInt constants, generic
operations, and generated C depend on a private runtime interface rather than
the selected limb layout.

The [numeric experiments](./PLAN-PERF.md#numeric-representations-n1)
keep the NaN-boxed word at generic boundaries. Even when a register holds a
64-bit integer, every intermediate must agree with JavaScript rounding.
The [interning experiments](./PLAN-PERF.md#string-interning-s1) preserve
string equality by UTF-16 contents regardless of table membership.

The M2 path recognizes and unboxes immediate values through private runtime
inline primitives. Checked addition validates both operand and result ranges
before C signed arithmetic. Overflow branches to generic addition before a
boxed result is committed.

All C operations used by the initial backend must avoid undefined behavior.
Checked integer arithmetic, shifts, pointer conversion, and floating-point
corner cases need explicit helpers where the C abstract machine does not match
ECMAScript.


Runtime and object model
------------------------

The runtime supplies generic semantic operations, allocation, garbage
collection, strings, objects, host hooks, and diagnostics needed by generated
code. It is a private ABI during early development. Native-addon compatibility
does not constrain it.

Increment `abiVersion` in *packages/runtime-c/src/index.ts* once per landing
that changes the runtime ABI. Keep the `m5-` prefix.

The C runtime is not the intended home of every standard built-in. Once the
language profile can express them, built-in families may be self-hosted in
the compiled TypeScript subset and compiled by Oseo, with only primitive
operations remaining native, following the practice of mainstream engines.
[*ROADMAP.md*](./ROADMAP.md) records this direction under M8; the choice is
made per family with recorded evidence when the family lands.

Regular expressions add a narrower compiler inside that boundary.
[*PLAN-REGEXP.md*](./PLAN-REGEXP.md) requires an Oseo-owned pattern and matcher
representation shared by dynamic construction and ahead-of-time literal
compilation. A literal may lower to native C or an immutable compact artifact,
but each evaluation still allocates a fresh `RegExp` object. Matcher strategy,
Unicode data, mutable object state, and collector-owned work areas remain
separate contracts so a static fast path cannot replace generic ECMAScript
behavior.

BigInt adds a private exact-integer subsystem at the value boundary.
[*PLAN-BIGINT.md*](./PLAN-BIGINT.md) keeps literal conversion, numeric
coercion, arithmetic, comparison, printing, and fixed-width truncation behind
one canonical value contract. A heap-backed magnitude remains a primitive, and
an immediate or arithmetic fast path cannot replace the generic semantics.

An ordinary object is expected to contain a header and indexed storage. The
header identifies the object's runtime kind, garbage-collector state, and shape.
Shapes are immutable descriptions of property layout and attributes. Adding a
property normally follows a shape transition; objects that cannot use stable
shapes fall back to dictionary storage.

Prototype lookup, accessors, proxies, property descriptors, and enumeration
order are observable language semantics. Fixed-slot specialized access is added
only after the corresponding generic behavior exists. Arrays, functions,
closures, typed arrays, and other exotic objects build on the same collector
and property model but may have distinct layouts.

An intrinsic enters through a table or an owned runtime interface whose
identity and attributes are testable. Generated C must not duplicate mutable
singleton state, and a generic algorithm stays authoritative wherever a fast
path cannot prove its preconditions. Large intrinsic tables and built-in
families extend the runtime components recorded in
[*docs/runtime-components.md*](./docs/runtime-components.md), and a large
table or generated source expansion needs a size budget and a replacement
boundary.

The realm's global object is an ordinary object that owns the standard
constructors as replaceable properties. Top-level Script `var` and function
declarations become its properties, Script lexical declarations stay in a
declarative record, and module bindings stay module-scoped. A known global
keeps a property-backed cell, so compiled code reaches it directly, while an
unresolved global reference falls back to a run-time lookup on the realm's
global object. That fallback gives dynamically created global properties the
required lookup path without giving up closed-world resolution of known
names.


Memory management
-----------------

The initial collector uses an inspectable rooting protocol. Generated code
records live generic values in linked root frames around allocation points and
runtime calls that may collect. Each frame points to a contiguous slot array and
the previous frame. A non-moving mark-and-sweep collector avoids relocation
barriers while the object representation and compiler ABI are still changing.
Root slot arrays are allocated independently of generated C stack frames.

A deterministic aggregate root-slot budget is checked before entering generated
C so compiler spill space for wide functions cannot bypass the owned runtime
failure boundary. Continuation dispatch charges the same conservative
callable-frame cost before entering a generator, asynchronous function, or
asynchronous generator body. That charge lasts only for the active native
invocation and is released on return, throw, or suspension; the traced heap
frame remains owned by its continuation.

MIR must identify allocation and collection safepoints. Specialized raw values
that denote heap objects must either be described to the collector or be boxed
and rooted before a safepoint. Tests should be able to request collection at
every safepoint.

Each new heap kind defines its tracing before an allocation can collect it.
Every raw pointer is reacquired from a rooted value after a safepoint.
Resource limits produce owned diagnostics unless the selected edition requires
a catchable language value. Semantic units supply their roots and heap
layouts through the shared slot, descriptor, and root-liveness contracts
rather than adding family-specific collection paths.

A last use in MIR says when a local reference dies. It says nothing
about other references to the same storage. The
[ownership experiments](./PLAN-GC.md#ownership-and-storage-reuse) require a
separate proof across all realms in the agent before consuming a private
intermediate. Tracing remains authoritative for reclamation, including cycles,
weak references and finalization.

A moving or generational collector is a later performance decision. Introducing
one will require a separate decision record covering write barriers, interior
pointers, pinned objects, and generated-code metadata.

[*PLAN-GC.md*](./PLAN-GC.md) defines the work that precedes that decision:
complete memory accounting, an ordinary automatic collection policy, mutable
slot tracing, safepoint-specific root liveness, and measured replacement
triggers. The collector remains one runtime service across native program
backends that share this object model.

A backend may choose its root encoding, but the compiler owns the live-set and
safepoint facts and the runtime owns tracing and collection policy. A future
WebAssembly strategy with an incompatible memory model requires its own
representation decision under [*PLAN-WASM.md*](./PLAN-WASM.md).

Weak edges use a collector-owned phase boundary rather than ordinary object
tracing. The collector parks an ephemeron entry on its unmarked key, then
activates the value when that key becomes reachable. The ordinary worklist
therefore reaches the fixed point without repeated full passes. It then
unlinks dead ephemeron entries, clears dead weak targets, appends
each collection's finalization records to a FIFO in registration order, and
only then
sweeps, which also reclaims the unlinked entry records. Collection neither
allocates nor invokes user code while publishing cleanup work; the runtime
scheduler consumes rooted records at an explicit later checkpoint. The M5b
checkpoint first exposed this only to runtime components. The later
`weak-collections` unit exposes it to JavaScript through an address-keyed
index over each ephemeron table and a job-scoped KeptAlive root set for
`WeakRef`, and after the current job's promise jobs drain, the native event
loop runs one cleanup job per registry that consumes all of its queued
finalization records.


Calls, exceptions, and abrupt completion
----------------------------------------

The call ABI must support generic calls, specialized private entries, closures,
constructors, rest parameters, and eventual host calls. Only the generic ABI is
stable across independently compiled units. Specialized entries are private to
the linked program and may change between builds.

A non-strict function binds its receiver once before parameter evaluation.
Nullish values select the callee realm's global this value; other primitives
produce fresh Boolean, Number, String, Symbol, or BigInt wrappers through
`ToObject`. The generated entry roots that value for the call, and a
suspension record retains it across resumes. Lexical arrows capture the
bound receiver, while strict functions preserve the original value.

This binding is separate from a primitive property Reference: its original
primitive still reaches an inherited getter, even when lookup uses a box.
An algorithm that actually performs `ToObject`, such as `Array.from`'s
array-like branch, instead uses that one object's identity for its reads.

Exceptions, `return`, `break`, and `continue` are represented explicitly before
backend lowering. A generic call returns a two-word `OseoResult` containing an
`OseoStatus` and an `OseoValue`. Normal and thrown values use the same value
field. `return`, `break`, and `continue` are resolved within a compiled
function; only thrown completion crosses an ordinary call boundary. Private
helpers that are proven not to throw may return a value directly.

A proper tail call (ECMA-262 15.10) is the one other completion a generated
body returns: `OSEO_STATUS_TAIL_CALL` reports that the body recorded the call
it owes in the context and released its frame. Only `oseo_call_function`, the
single generic call entry, and `oseo_call_complete` for a direct call ever
receive it, and both perform recorded calls in a loop before returning. The
compiler marks a tail call only where IsInTailPosition holds, so no recorded
call can skip work its caller still owed.

Cleanup regions record the destination block and cleanup depth for every
control transfer. A `finally` clause runs only when the transfer leaves its
protected region. A `break` from an inner `switch` and a `continue` targeting a
loop inside the same region therefore stay direct, while a transfer to an outer
target resumes through each exited cleanup from the inside out. ADR 0017 owns
this representation and its ordering contract.

Synchronous `for-of` lowering treats the acquired iterator as another cleanup
region. Normal exhaustion, a failed iterator step, and a `continue` targeting
the same loop bypass `IteratorClose`; a head-assignment failure or transfer out
of the loop enters the close block. The stored completion decides whether a
close-time language error replaces a non-throw completion or yields to the
original throw.

A `const`, `let`, or `var` declaration head may use the same recursive array or
object binding patterns as a standalone declaration. Lexical pattern names enter
the temporal dead zone before iterator acquisition and receive fresh cells
before each iteration. A pattern failure closes its own nested iterators before
closing the outer `for-of` iterator.

An assignment head may use the corresponding recursive assignment patterns.
Its identifier and member leaves write existing targets without creating
cells, and a target failure follows the same inner-before-outer cleanup order.

Array literal spread reuses the same iterator acquisition and step operations
without creating a cleanup region. Array accumulation never calls
`IteratorClose` for acquisition, step, value, or append failures. A literal
containing spread starts from an empty rooted array and appends values or holes
through runtime operations that create own indexed properties without
consulting the prototype. Literals without spread keep the fixed-length path.
A spread before a later top-level await point keeps its accumulated prefix in
the module evaluator's traced asynchronous frame.

Standalone array binding declarations lower their recursive patterns
through the same iterator operations. Each pattern owns a backend-local done
state so normal exhaustion suppresses later steps and closing. Elisions still
step, defaults execute only for `undefined`, nested patterns open nested cleanup
regions, and rest drains the iterator into a rooted array. A step failure
returns directly because the iterator record has already completed abruptly;
later target or default failures close every still-open pattern from the inside
out. The stored completion preserves the original throw over a failing close.

The frontend predeclares every lexical name before evaluating the initializer,
and direct awaited initializers resume by initializing those existing cells.
`var` pattern names join the existing function-scope hoisting pass as
`undefined`-initialized cells, then pattern leaves write those cells in source
order.

A declaration list of any kind may mix plain and array declarators without
changing redeclaration or parameter-sharing behavior. A `const` or `let` list
reaches the compiler as one declaration whose declarators are expanded into the
statement list that contains it. This keeps ECMAScript's one scope for the whole
list instead of adding a block that would reset the declared cells a second
time.

Standalone object binding declarations use the same compiler-owned recursive
patterns and binding leaves. Lowering checks `RequireObjectCoercible` before it
evaluates the first property name, converts computed and static names through
the shared property-key operation, reads from left to right, and selects a
default only for `undefined`. Nested object and array patterns compose directly;
a final identifier rest target snapshots own keys in ECMAScript order, excludes
the already evaluated property keys, and copies the remaining enumerable values
through the generic property-read path. The fresh result uses ordinary writable,
enumerable, and configurable data properties. This keeps symbol exclusions,
primitive string indices, and future accessor behavior on the same
`CopyDataProperties` path.

Catch parameters reuse the same recursive binding initialization after
capturing the pending thrown value into the catch environment. Every leaf
binding is created uninitialized before the pattern runs. Array patterns retain
their conditional iterator cleanup, object patterns retain nullish and
property-order behavior, and a pattern failure skips the catch body while
continuing through an enclosing `finally` or abrupt target.
Synchronous function binding-pattern, default, and rest parameters reuse the
same operations without changing the generic call ABI. The frontend replaces
each pattern source parameter with a private plain parameter, initializes every
source binding in order in the outer function environment, then enters a
private lexical body block. A default selects its initializer only when the raw
argument is `undefined`. A rest marker survives through HIR and MIR so the C
backend can copy every argument from that parameter index into a fresh array.

This environment split keeps later parameters in their temporal dead zones
during earlier defaults, prevents body declarations from becoming visible to
parameter initializers, and adds no observable call. It also preserves dynamic
`this` for ordinary functions and lexical `this` for arrows. HIR and MIR retain
JavaScript function length separately from the ABI parameter count, so the
first default or rest parameter truncates only the reported `length`.

Name-based JSDoc parameter hints attach to the binding-identifier leaf they
describe, not the hidden aggregate ABI parameter. Owned syntax and HIR retain
that leaf metadata so adding, removing, or falsifying it cannot alter binding
initialization.

Inline object, tuple, and array TypeScript annotations use a frontend-owned
structural mapping from syntactically visible primitive member types to
binding-identifier leaves. This mapping does not resolve aliases or interfaces
and does not invoke the TypeScript type checker. Standalone declarations and
classic `for` declaration heads reuse the mapping.

Optional members remain unhinted. Array element types continue through
unambiguous nested array rest targets. Direct fixed-length tuple spreads expand
before mapping, so their members and following suffix retain their syntactic
positions. Expanded members follow the ordinary primitive-hint rules; other
member types remain unhinted.

Variadic array rests and type-reference spreads remain unhinted where their
length makes a position ambiguous. Object targets inside an array rest remain
unhinted. Object member types map only through noncomputed source properties,
so even a computed literal key remains unhinted.

Annotations that require type resolution erase without hints. When an inline
annotation's container shape disagrees with a binding subtree, mapping stops
only for that subtree and leaves its binding leaves unhinted without a
diagnostic. Sibling mappings continue. The same rule applies to root container
mismatches. The
[erasable TypeScript family](./docs/language-profile-es2026/families/erasable-typescript.yaml)
records the source-language boundary independently from the hint vocabulary.

When a parameter list contains an expression, a body `var` that shares a
parameter name receives a distinct body cell initialized from an outer copy of
the completed parameter binding. A closure created by a parameter initializer
therefore retains the parameter cell when the body later writes its `var` cell.
Lists without parameter expressions reuse the parameter cell. A top-level body
function declaration owns its body binding even when a same-name `var` also
appears, so that declaration suppresses a synthetic parameter-copy binding.

An asynchronous function creates the same parameter environment inside its
owned asynchronous executor. Defaults, patterns, and rest collection therefore
complete before the body begins, while an abrupt initializer rejects the
returned promise instead of escaping synchronously from the call.

Destructuring assignment reuses those recursive array and object operations
after evaluating its right operand once. Identifier leaves write existing
cells, so immutable and imported bindings retain their ordinary assignment
errors, while member leaves retain their object and key expressions as owned
assignment references. A member reference evaluates its object and computed-key
expression before the corresponding iterator step, source property read, or
default. Property-key conversion and storage occur after the selected value is
known. A nullish member base fails before property-key conversion and resumes
through any active pattern cleanup. The expression produces the original
right-hand value.

Array patterns conditionally close their iterators after an early normal
completion or a target or default failure. Object patterns check coercibility
before computed source keys and share the same ordered reads and
`CopyDataProperties` path. Await inside a member target remains outside the
admitted continuation positions.

Update expressions retain an owned reference rather than rewriting to an
ordinary assignment. An identifier target performs one checked read, numeric
coercion, arithmetic by one, and one checked write. A member target evaluates
its object and key expression once while retaining the raw key value. It
converts that value independently for the read and write, because both
conversions are observable and may select different properties. Prefix forms
produce the assigned value; postfix forms retain the coerced previous value
across the checked write. A nullish base fails its object-coercibility check
after the key expression but before either key conversion. These paths reuse
existing MIR numeric, property, and binding operations and add no runtime ABI
operation.

Call argument spread reuses iterator acquisition and step without a cleanup
region, then appends ordinary and iterated values to a rooted private argument
list. The call target and method receiver are resolved before accumulation, and
arguments are appended from left to right. Abrupt acquisition, step, value, or
append completion returns without `IteratorClose` or invoking the call. Calls
without spread retain fixed positional lowering. A spread before a later
top-level await point keeps its argument list in the same traced frame as array
spread. Construction allocates its receiver only after argument
accumulation succeeds, and `Promise` construction borrows the same dynamic
argument view while preserving its executor contract.


Modules and whole-program compilation
-------------------------------------

Oseo compiles a resolved module graph rather than compiling one source file in
isolation and discovering ordinary imports at run time. Static ECMAScript
imports are resolved before native code generation. The linker records module
instantiation order, live bindings, and top-level evaluation order.

M4 canonicalizes `file:` identities through a host-neutral resolver and records
source hashes before linking. Tarjan components make cycles inspectable. The
compiler allocates every exported cell and shared namespace before lowering
each module body into a private evaluator. Imports reuse exporter cell
identifiers, so evaluator boundaries do not copy a binding or make C
declaration order semantic.

M5c extends this graph with default-only JSON nodes and owned static import
attributes. The file host supplies the module-kind discriminant and original
content digest. It removes leading U+FEFF characters from JSON files before
grammar validation, while the digest still identifies the original content.
Interior U+FEFF data, JavaScript files, and custom loader text stay unchanged.
The compiler validates every request before deduplication.
JSON grammar is checked during graph discovery. Generic data construction
prepares each JSON value before any JavaScript evaluator starts. Synthetic
linking initializes the default export cell to `undefined`, and the JSON
module's evaluator publishes the prepared value, preserving aliases
and cycles without reading mutable realm JSON globals.
ADR 0009 bounds this contract; dynamic import options remain outside it.

Static WebAssembly modules may later join the same closed graph without
becoming ECMAScript source. Their binary imports and exports, content digests,
instance identity, start order, and native artifacts need an explicit graph
node and linking contract. [*PLAN-WASM.md*](./PLAN-WASM.md) separates that
build-time AOT path from the runtime-byte JavaScript and web APIs required by
M6.

Module evaluation runs through one runtime driver, as unit 1 of the
[static-specifier import design](./docs/static-specifier-import-design.md)
specifies. The build emits a module table that holds each module's compiled
evaluator, whether it has top-level await, and its static requested modules in
source order. Startup performs the edition's Evaluate on the entry over that
table: InnerModuleEvaluation runs synchronous modules in its depth-first walk,
ExecuteAsyncModule starts each dependency-ready module with top-level await, and
AsyncModuleExecutionFulfilled and AsyncModuleExecutionRejected settle importers
in the order the edition fixes, including asynchronous cycles. The driver
attaches its internal reactions directly and never reads `then` or the global
`Promise`. An evaluator with top-level await is a compiled asynchronous function
whose traced frame keeps every partly evaluated statement. The entry task
reports an owned diagnostic when no runtime-owned job or timer can make
progress.

The same table serves literal `import()`, as unit 3 of that design specifies.
It also lists every module that only `import()` reaches, linked and
instantiated at startup, and each target's namespace object. A call site
passes its target's constant table index to the runtime's EvaluateImportCall,
which returns a new promise from the realm's intrinsic `%Promise%` and queues
ContinueDynamicImport at once because the host load completes synchronously
from the table. A later job runs Evaluate on the target, and the call's
promise settles with the shared namespace or the cached evaluation error.
The default frontends turn `staticSpecifierImports` on, so the profile admits
that form; a Script resolves its requests against its own file.

Dynamic import, `eval()`, and the `Function` constructor conflict with a purely
ahead-of-time model because they can introduce new source after the native
binary has been built.
[ADR 0016](./docs/adr/0016-dynamic-source-boundary.md) keeps them outside
the language profile with owned diagnostics and honest manifest
classifications. Supporting any of them requires an explicit design that
does not quietly introduce an interpreter or JIT tier. Staged compilation
is the recorded candidate for `eval`. Build-time-resolvable dynamic import is
admitted only for one string literal argument, as described above; every
other form stays rejected.
[*PLAN-DYN.md*](./PLAN-DYN.md) scopes the capability derivation, optional
runtime composition, artifact loading, and evidence required by either route.

Interactive compilation is a separate tool boundary. A future REPL may accept
source between submissions and ask a supported compiler host to produce a new
native unit, but that does not expose source compilation to an executing Oseo
program or admit `eval`. [*PLAN-REPL.md*](./PLAN-REPL.md) requires a persistent
session, explicit incremental artifacts, and owned code lifetime before such a
unit can join a running process. Its loader and lifetime evidence can satisfy
shared [*PLAN-DYN.md*](./PLAN-DYN.md) entry criteria without changing the
language profile. Replaying earlier submissions is not a valid substitute
because it would repeat visible effects and lose object identity.

The host resolver reads *package.json* `exports` and `imports` over an
installed *node\_modules* tree under [*PLAN-PKG.md*](./PLAN-PKG.md).
It supplies canonical real-path identities and package observations to the
same closed module graph used for explicit files. The compiler records the
resolved instances, selections, and failures in a trace. It links only a
complete, validated graph. CommonJS and broader Node.js resolution belong to
M7. The [rung 1a record](./docs/evidence/package-resolution/PKG-3C.md) tracks
the first checkpoint's native evidence.


Host boundary and event loop
----------------------------

Generated programs use runtime host interfaces rather than calling Node.js or
Deno. The M4 native runtime provides promise jobs, a timer scheduler, and
shutdown. Later compatibility profiles add networking, cryptography, files, and
other capabilities through the same boundary.

The compiler itself uses narrow host adapters for file access, subprocesses,
environment variables, and diagnostics. Node.js and Deno adapters implement the
same internal interface. Compiler-core tests run against both adapters.

The adapters also normalize execution-host operating-system and architecture
facts without selecting a native target. The CLI and test composition layers
choose a host-native target or reject an unknown or mismatched pair before the
toolchain runs. Target descriptions contain only immutable artifact and
sanitizer facts; they do not claim universal executability.

Promises and the ECMAScript job queue precede web APIs that depend on them. M4
owns promises, reactions, thenable jobs, rejection checkpoints, a timer queue,
and a deterministic logical clock in the C runtime. Asynchronous functions use
generated continuation closures, so a suspension returns from the native C
frame before a queued reaction resumes it. Each timer task drains microtasks
before the next timer, and pending promises alone do not keep the executable
alive.

The runtime ABI is the replacement boundary for a platform event adapter.
Streams, `fetch()`, and I/O readiness remain outside M4 and must extend the
same documented scheduling and liveness model. [*PLAN-NIO.md*](./PLAN-NIO.md)
owns the measured probes, deterministic test adapter, platform capability
model, and decisions that turn this replacement boundary into a native I/O
interface. Platform completions become runtime tasks; they do not call
generated functions directly or take ownership of the ECMAScript job queue.

Monotonic time drives waits and timer deadlines; epoch-based real time supplies
`Date` and other civil-time observations. Adjustment of the real-time clock
must not accelerate or delay scheduled work.

[ADR 0025](./docs/adr/0025-native-clock-and-wakeup.md) implements the first
part of that interface. The runtime reads monotonic and real time and waits
through a platform-neutral clock adapter with a coalescing cross-thread
wakeup. So production timer turns take monotonic elapsed time while the M4
ordering rules stay unchanged. The Linux and macOS adapter links only the C
library and starts no thread, and a deterministic adapter outside the runtime
assets keeps the logical clock as the test oracle.


Native backend
--------------

The initial backend emits shared C11 for `linux-x86_64-gnu`, `macos-aarch64`,
and `linux-aarch64-musl`. A separate native toolchain adapter invokes pinned
`zig cc` with an explicit target by default. Linux on AMD64 and macOS on
AArch64 execute their matching artifacts. AArch64 Linux remains compile-link
and inspection evidence. This keeps the first implementation in TypeScript,
produces native functions, and makes generated control flow easy to inspect.
The compiler supports `--emit-c` and `--dump-mir` from the first executable
milestone.

Zig is a pinned bootstrap tool, not part of the generated program's semantic
contract. Toolchain selection stays behind an interface so another C compiler
can replace Zig without changing backend lowering or runtime semantics.
[*PLAN-BACKEND.md*](./PLAN-BACKEND.md) owns the future same-host system
compiler adapters and their selection policy. An automatic adapter may fall
back only when Zig cannot be found or started, not after a Zig compile or link
failure, and every adapter identity participates in artifact reuse keys.

Oseo target IDs use operating-system, architecture, and optional ABI order.
They are stable compiler identifiers, not Zig or LLVM target strings. Concrete
toolchain adapters own the mapping from structured target facts to their
external spelling. `NativeOperatingSystem` remains an operating-system type;
only execution-host detection may report `unknown`.

The C backend is downstream of a backend-neutral interface. Oseo may later emit
LLVM IR, use another code generator, or write object files directly without
changing source semantics or specialization decisions. Backend-specific
optimizations must not become prerequisites for correctness.
[*PLAN-BACKEND.md*](./PLAN-BACKEND.md) defines the evidence, replacement
triggers, and candidate boundaries for that deferred decision. It does not
schedule a migration or weaken the C11 path as the reference and portability
backend.

A static WebAssembly compiler is a separate frontend and artifact producer,
not an alternate backend for Oseo's JavaScript MIR. It may share the pinned
toolchain, final linker, or a future lower machine-operation layer only after
WebAssembly validation, traps, memory accesses, calls, and metadata are fixed
before that boundary. [*PLAN-WASM.md*](./PLAN-WASM.md) owns that compiler and
the runtime engine needed for arbitrary module bytes.

The backend lowers MIR blocks, operations, and terminators directly. HIR is not
retained in `MirFunction`, and changing a MIR operation changes emitted C. This
keeps `--dump-mir`, specialization passes, and native execution on one semantic
path.

Runtime code is linked as a static library in the initial design. The
runtime package lists its headers and C sources as an ordered collection of
reviewed assets, and the build contract carries every runtime source path
in that order. The toolchain adapter compiles each runtime translation
unit separately with the same target, C11 mode, warning, sanitizer, and
include policy, gives each object a deterministic collision-free name, and
archives the objects in input order before linking generated C against the
complete archive. Filesystem enumeration and shell glob order never select
sources or archive layout.

The runtime implementation is split across
component translation units for context lifecycle, memory, bindings,
objects, functions, errors, symbols, iterators, primitives, promises,
and the event loop, sharing the
package-private *runtime\_internal.h* that is never included by generated
C; [*docs/runtime-components.md*](./docs/runtime-components.md) records
that componentization and its ownership rules.

Generated programs may
still depend on
selected system libraries. Those dependencies must be listed as part of
the target definition and must not be confused with Node-API addon
support. Native I/O libraries and system frameworks are selected per operation
and target under [*PLAN-NIO.md*](./PLAN-NIO.md), with a tested fallback rather
than an assumption that one API covers every clock, socket, and file operation.

M6 owns TLS client behavior and system trust above the native transport.
HTTPS, Web Crypto, and the selected `node:crypto` operations share the
target's provider stack through Oseo-owned adapters. Generated programs
include their Oseo runtime and adapter code in the executable. Third-party
and system library dependencies follow the target profile in
[*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md). Official compilation uses validated
target inputs without requiring cryptography packages from the compiler host.

The complete runtime archive is an implementation input, not a requirement that
every executable retain every component. [*PLAN-DYN.md*](./PLAN-DYN.md) defines
the future capability requirement graph and retained manifest that can select a
reviewed component closure. Static-linker dead stripping alone is not a
capability contract.

Runtime archive reuse preserves the same package direction. The concrete
toolchain adapter calculates the reuse key and accepts a prebuilt archive in
place of runtime source paths. Its key covers the ordered runtime source and
header names, kinds, and contents, the runtime ABI version, its complete
compile, archive, and link invocations, the observed toolchain identity and
environment snapshot and policy, and the complete target and sanitizer
description.

The host captures the adapter-owned allowlist once for a native
workflow. The identity probe and every Zig build request use that immutable
snapshot, which is also included directly in the reuse key. Unlisted ambient
inputs such as `CPATH` and `SDKROOT` cannot affect compilation. Mutable
compiler-input overrides such as `ZIG_LIBC`, `ZIG_LIB_DIR`,
`C_INCLUDE_PATH`, and Nix compiler flags are also excluded instead of treating
their path strings as content identities. The supported targets use the pinned
Zig installation and reviewed Oseo runtime assets.

Temporary build paths are represented by stable placeholders so relocating one
build does not change the artifact identity. Runtime objects are compiled from
their stable relative source names with the runtime directory as the process
working directory and a relative include path. A file-prefix map remains for
compiler metadata that canonicalizes the working directory. Source and header
paths embedded in sanitizer records therefore never name the deleted producer
directory, and equivalent builds in different temporary directories produce
identical archives.

Each workflow observes a nonempty toolchain identity against its own snapshot.
A host that cannot read its environment, including a Deno host without
`--allow-env`, disables archive reuse for that workflow and builds with ordinary
child inheritance.

The host adapter owns the persistent cache directory, its lifetime, existence
checks, per-artifact leases, and atomic publication. Linux follows
`XDG_CACHE_HOME` with a *~/.cache* fallback, while macOS uses
*~/Library/Caches*. Both place archives under an Oseo-owned namespace. The
selected root is resolved to an absolute normalized path before clients
receive it, so a toolchain process with a different working directory observes
the same archive. The
namespace API accepts portable leaf names other than `.` and `..`, so a cache
client cannot select a parent or sibling namespace.

The lease serializes the
check-through-publication interval for one key, so
concurrent cold callers build that archive once. Each lease records an owner
token and renewable expiration time in a token-specific state file. An active
owner advances that expiration while it holds the lease.

Release and stale
reclamation first rename the exact observed state file, so only the process
that atomically claims that state may move the complete lock directory to a
unique disposal path before deleting it. A replacement can then use the stable
path without any earlier remover targeting it. Renewal overwrites only its
already-claimed state file without permission to recreate a missing path. If a
reclaimer replaces the directory, a suspended renewal therefore loses
ownership instead of joining or removing the replacement lease. An exclusive
state file protects the ownerless interval between directory creation and
initial owner publication.

A host without cache support, or one whose cache
setup, lookup, lease, or publication fails, continues through the rebuilding
path. The
CLI's `--no-runtime-archive-reuse` option selects that same path deliberately
when staleness is under investigation.

A cache hit still copies the reviewed
public runtime header needed to compile generated C, but it does not copy
runtime source translation units or create their objects in the execution
working directory. Content-addressed archives remain until the operating
system or user removes the Oseo cache namespace. This checkpoint does not add
automatic age or count pruning. Removing the archive namespace is safe and
causes the next native execution to rebuild it.

A future regular expression component follows the same rule. Literal-only
programs may retain immutable matcher artifacts and shared execution primitives
without retaining the dynamic pattern parser and compiler. Reachable dynamic
`RegExp` construction adds those components explicitly, as required by
[*PLAN-REGEXP.md*](./PLAN-REGEXP.md).


Self-hosting
------------

Self-hosting is a constraint on the compiler from its first implementation, not
a cleanup phase at the end. The repository should keep three dependency layers:

~~~~ mermaid
flowchart BT
    hosts[Node.js and Deno host entry points]
    adapters[Source frontend and backend adapters]
    core[Restricted compiler core]
    hosts --> adapters
    adapters --> core
~~~~

The restricted compiler core uses only the TypeScript and JavaScript features
tracked in a machine-readable compiler profile. Host-specific APIs enter through
interfaces. Bootstrap-only parser dependencies remain outside the core.

As Oseo's language profile grows, continuous integration should compile an
increasing portion of the compiler core. The self-hosting milestone is reached
when an existing trusted Oseo compiler builds a native compiler, and that native
compiler can build an equivalent compiler from the same source. Reproducible or
bit-for-bit identical output is a separate goal.


Compatibility layers
--------------------

ECMAScript semantics, web-platform APIs, Node.js APIs, and package resolution
are separate layers. A package may be useful before Oseo conforms to every
standard, but compatibility claims must name the layer and tested surface.

WinterTC's [Minimum common web API] is not merely a list of globals.
Conformance requires the referenced web-platform behavior and ECMA-262
conformance. During development, Oseo should report API coverage and
web-platform-test results without describing partial coverage as WinterTC
conformance.

Selected Node.js APIs come after a useful web-platform runtime exists. Native
addons remain a non-goal. Package experiments should begin earlier, however, so
measured failures can inform the order in which language, web, Node.js, and
resolution features are built.

[Minimum common web API]: https://min-common-api.proposal.wintertc.org/


Testing and observability
-------------------------

Oseo needs tests that distinguish semantic correctness from successful
compilation. The test strategy has six layers:

 -  Unit tests cover parsing, hint extraction, normalization, MIR construction,
    value tags, and runtime helpers.
 -  Differential tests run the same source under Oseo and a reference JavaScript
    runtime, comparing output, exit status, returned values, and exceptions.
 -  Specialization-invariance tests compile with specialization enabled and
    disabled, then compare all observable behavior. Generated tests should
    mutate or remove hints.
 -  Structural tests inspect MIR, generated C, and selected machine code to
    confirm that guards and fallback edges exist and that important fast paths
    avoid allocation and generic helper calls.
 -  Standards tests add applicable test262 and web-platform-test cases as the
    supported profiles expand.
 -  Property tests generate structured programs, values, module graphs, and
    schedules, then compare reference, specialization, collection, or model
    observations.

For specializations whose fallback edges are hard to reach through inputs
alone, consider a test-only build that forces a selected guard to fail
without changing its inputs. A structural test shows that the guard has a
compiled generic successor. A native test must verify that execution took
that edge and that the result, exceptions, and visible side effects match
the build with specialization disabled. This supplements natural guard
misses and false-hint tests; it does not replace them.

Property suites use explicit reviewed seeds, case budgets, and size limits.
They retain structured inputs through source printing so failures shrink within
the admitted profile. A failure report records enough metadata to replay the
same case directly. Interrupted or incomplete runs are failures, not shortened
passes. M4 begins this infrastructure with `fast-check`; M5 extends the same
models and replay contract into grammar-based differential generation.

Grammar-based generators produce scope-correct programs in the active
profile, without a second random-program framework. They retain structured
inputs until printing and shrink without introducing dangling bindings or
unsupported syntax. Controlled invalid mutations assert the exact diagnostic
phase, code, and location. Every semantic family identifies its generated
values and boundary classes, its independent reference or executable model,
behavior-preserving transformations, forced-collection and failure-injection
points, and direct seed and path replay. Bounded native properties stay in the
ordinary gate. The extended tier runs larger programs and at least ten times
the ordinary case budget, and any defect it finds leaves a minimized ordinary
regression fixture.

Each property source owns one non-overlapping, aligned seed block in the
checked-in registry. The compatibility ratchet validates every ordinary seed
against that ownership before comparing monotonic seed sets and case budgets.

The M4 native schedule property prints promise commands, repeated async
suspensions, timer deadlines, cancellations, and task-created microtasks from
one structured model. It compares the model with Node.js, Deno,
specialization-disabled native execution, and specialization-enabled execution
with collection forced at each safepoint. The ordinary gate runs ten native
cases; the extended task increases both case count and schedule size.
Each run records the normalized execution host, exact native target, and
sanitizer modes in its retained failure context.

The native integration command is *tests/native.ts*. It owns argument
parsing, deterministic shard selection, orchestration, and stable summaries.
The immutable fixture contract and ordered semantic families live under
*tests/native/*; their explicit concatenation order, rather than filesystem
enumeration or import side effects, determines shard membership. Non-catalog
module, diagnostic, runtime, and target inspections use shard-owned scenario
modules under *tests/native/scenarios/*.

Compile time, generated C size, executable size, peak runtime allocation, and
selected workload latency guide ordering and specialization, but they never
waive a semantic failure. Collector measurements distinguish requested,
committed, live, auxiliary, and external bytes and record collection pauses
under [*PLAN-GC.md*](./PLAN-GC.md), so one peak-allocation number cannot
justify a collector or allocator change. Optimization work starts from a
generic oracle, structural guard evidence, and a measured bottleneck, and it
keeps disabled-policy and guard-miss tests. The
[M5 performance and code-size report](./docs/evidence/m5-performance/README.md)
records the M5 baseline. The
[runtime survey](./docs/development/runtime-optimization-survey.md) separates
candidate techniques from results. Follow the
[paired comparisons](./PLAN-PERF.md#screening-and-acceptance) when evaluating a
change to the default.

Test builds should expose counters for guard hits, guard misses, generic helper
calls, allocations, and collections. These counters are diagnostics, not part of
the program-visible runtime API.

M2 observation-enabled builds emit one private counter record. The testkit
removes it from process stderr before differential comparison. Ordinary CLI
builds neither update specialized counters nor print an observation record.

M3 pins a reviewed test262 subset and retains its complete frontmatter and
native observations in a deterministic manifest. M5 freezes the measurement
boundary and manifest schema in
[ADR 0013](./docs/adr/0013-m5-edition-and-manifest.md): one counted row per
upstream path with executed variants, execution mode, dependency tags, and
module-graph evidence recorded inside it.

A partitioned index and record files carry exactly six classifications.
Expected-negative covers matched parse, resolution, and runtime negatives.
Infrastructure failures are kept apart from harness defects.

Applicable Script cases run in every requested strictness mode with
specialization disabled and enabled. Module and asynchronous cases run under
the deterministic native scheduler through the explicit CLI module goal.

The gate rejects semantic failures, harness failures, or changes from the
reviewed classification instead of counting unsupported cases as passes.
Summaries keep raw, path-group, and dependency-tag totals.

The checked-in compatibility manifest is the source of truth for measured
progress. Each result records the exact test262 revision, path, frontmatter,
strictness mode, harness includes, requested phase, actual phase, target,
specialization policy, and observation; module and asynchronous cases also
record their graph and scheduler mode. Harness failures identify defects in
the adapter or harness, and infrastructure failures identify host, process,
toolchain, or temporary-storage failures. Unsupported, harness, and
infrastructure results never increase the pass count. A newly supported
feature moves tests out of unsupported only after every applicable variant
executes, and a changed upstream revision is a reviewed manifest change, not
an automatic percentage update.

The reviewed subset and the partitioned result manifest describe the same set
of paths. *results.yaml* indexes the sorted path-group partitions and carries
their derived summary. Adding an entry to one side without regenerating the
other is not a state the repository holds, even briefly, because the gate then
fails while every count still looks healthy.

Measured compatibility moves in one direction. A path recorded as a pass does
not move to another classification, the reviewed subset does not lose a path,
and a generated domain does not lose a seed or shrink its case budget. The
language profile grows the same way within a release line: removing an
admitted behavior requires evidence, a migration note, and an updated
manifest. A change may still reverse a measurement when the evidence demands
it, such as an upstream revision that withdraws a test or a defect that shows
a recorded pass was wrong. It records the reversal and its reason in the same
change. Reaching a green gate is not such a reason; weakening a measurement
and improving an implementation look the same in a diff, and only the recorded
reason separates them.

`mise run test262:update --accept-promotions` accepts only a reviewed result
whose prior expected classification was not `pass` and whose observation is
now `pass`. It rewrites that path's expectation in *subset.yaml* and reports
every rewritten path. A demotion, any other classification mismatch, and every
semantic, harness, or infrastructure failure still abort the update. The
compatibility ratchet stays the regression defense because it independently
compares actual results and reviewed paths with the Git baseline. It is global
and monotonic, and it rejects a lower pass count, a path leaving `pass`, or a
removed subset path unless a separate, exact, reasoned override records the
deliberate reversal.

`mise run check:m5b-node-scope` adds an authorship axis for graph-scheduled
work. When `OSEO_M5B_NODE` names a node, additions, removals, and
classification changes outside that node's inventory roots fail, except two
directional improvements: a reviewed path may move to `pass`, or from
`unsupported-profile-feature` to `expected-negative` when the node removes the
named unsupported boundary and makes the negative expectation observable. No
other move between non-pass classifications is directional; it belongs to the
path's owning node or needs a separately reviewed policy change. A node
without an inventory block cannot change reviewed evidence. The check also
rejects newly added ratchet overrides, while removing a stale override stays
allowed. A run that names no node enforces nothing, so a coordinator merge,
manifest regeneration, and CI cross node boundaries legitimately. Neither
axis replaces the other.

Coverage reports group results by syntax, abstract operation, intrinsic,
built-in object, module behavior, and asynchronous behavior. Raw totals remain
available so a large group cannot hide a regression in a smaller dependency,
and known gaps link to the profile section, implementation issue, or
architecture decision that owns them.

The test262 adapter grows before the corresponding manifest. Required harness
includes are implemented as reviewed source, not replaced with native
shortcuts that bypass the behavior under test, and the adapter reports a
module, asynchronous, agent, realm, or negative-phase capability as
unavailable until the harness can observe it. Selected cases first cover one
semantic dependency and its boundaries, and broader directories enter only
after their shared prerequisite is implemented. A change to the reviewed set
includes the manifest delta, unsupported reasons, runtime cost, and any newly
required harness surface.

ADR 0015 keeps `linux-x86_64-gnu` as the canonical manifest target. ADR 0014
adds a digest-pinned parity record over the index and every ordered partition.
Each supported execution host reruns the complete reviewed subset and
normalizes only the target ID before comparing the manifest, so target
evidence cannot duplicate compatibility counts.

The test262 runner compiles admitted Script harnesses into reusable objects and
links each case with its own unit and launcher. The
[harness fragment ABI](./docs/harness-fragment-abi.md) defines admission,
source mapping, and cache ownership.

Shadowing and other admission failures use the exact original assembled source
through whole-Script compilation; build failures stay infrastructure failures.
`OSEO_TEST262_HARNESS_REUSE=disabled` forces whole-Script compilation for a
comparison run. These operational choices never change manifest schema,
variant coverage, or compatibility classifications.

The compiler must print stable source locations for unsupported syntax and
failed compilation. IR and C dumps should retain enough source information to
trace a native block back to the originating expression.


Remaining architecture decisions
--------------------------------

M0 accepted the bootstrap parser, initial C boundary, x86-64 value layout,
generic call result, and explicit root protocol. ADR 0016 keeps `eval`, the
`Function` constructor, and dynamic import explicitly unsupported during M5
and names staged compilation as the only design-compatible route to admitting
them later. [*PLAN-DYN.md*](./PLAN-DYN.md) records the capability, packaging,
artifact, and evidence gates for that future work.

`eval`, the `Function` constructor, dynamic import, realms, and source text
created after linking can conflict with closed ahead-of-time compilation, and
none of them enters through an interpreter hidden in a runtime helper. Before
one is admitted, an architecture decision must define when source becomes
known; how bindings, strictness, realms, and module identity are preserved;
whether produced artifacts stay independent of the bootstrap runtime; how
collection and code lifetime are rooted; which targets can execute the
feature; and how test262 observations stay comparable. A measured
incompatibility may remain explicitly unsupported, and a claim that an
ahead-of-time constraint prevents is reported as incomplete.
[*PLAN-REPL.md*](./PLAN-REPL.md) treats source accepted between interactive
submissions as a tool-level compilation boundary; it admits no `eval` and
does not change this standards classification. The following questions
still need decision records before the affected implementation becomes a
dependency of later milestones:

 -  the long-term native code-generation backend, as scoped by
    [*PLAN-BACKEND.md*](./PLAN-BACKEND.md);
 -  the long-term collector organization, including moving generations,
    barriers, pinned or large objects, and pause policy, as scoped by
    [*PLAN-GC.md*](./PLAN-GC.md);
 -  the BigInt immediate and heap representations, arithmetic component,
    literal materialization, and replacement boundary, as scoped by
    [*PLAN-BIGINT.md*](./PLAN-BIGINT.md);
 -  the provider and trust decision shared by HTTPS and Web Crypto, including
    the cryptographic algorithm matrix, target artifact packs, update policy,
    and provider replacement boundary in [*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md);
 -  the native event-loop and system-library boundary, including the
    completion, cancellation, buffer-lifetime, and fallback decisions scoped by
    [*PLAN-NIO.md*](./PLAN-NIO.md);
 -  the global object and dynamic global binding resolution, where a
    mutable `globalThis` meets closed-world name resolution;
 -  capability-aware runtime composition and the staged compiler service,
    including bounded dynamic import, late artifact validation, compiler
    absence in closed builds, and code lifetime, as scoped by
    [*PLAN-DYN.md*](./PLAN-DYN.md);
 -  the interactive session and incremental artifact boundary, including
    cross-unit bindings, code lifetime, reclamation, and target support, as
    scoped by [*PLAN-REPL.md*](./PLAN-REPL.md);
 -  the static WebAssembly module integration, AOT compiler, JavaScript value
    boundary, runtime store, and dynamic execution strategy required by the
    intended WinterTC profile, as scoped by
    [*PLAN-WASM.md*](./PLAN-WASM.md).

[*ROADMAP.md*](./ROADMAP.md) orders the experiments and implementation work that
resolve these questions.
