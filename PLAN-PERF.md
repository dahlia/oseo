Performance plan
================

Status
------

This plan sets out how to measure execution time and memory use in compiled
programs and decide which changes to adopt. The
[2027 runtime survey](./docs/development/runtime-optimization-survey.md) lists
the candidates for comparison. The optimized build configuration and
[preview demo comparison] are complete. The four-kernel comparison and live
profiling remain open. This plan reserves no milestone and changes no language
semantics or compatibility counts.

This plan is governed by [*WHITEPAPER.md*](./WHITEPAPER.md),
[*DESIGN.md*](./DESIGN.md), [*ROADMAP.md*](./ROADMAP.md),
[*PLAN-GC.md*](./PLAN-GC.md), [*PLAN-BACKEND.md*](./PLAN-BACKEND.md),
[*PLAN-REGEXP.md*](./PLAN-REGEXP.md), the
[M2 specialization contract](./docs/specialization-m2.md), and the records
under *docs/adr/*. Evidence that changes one of those contracts updates the
affected document in the same change.

[preview demo comparison]: ./docs/evidence/performance/preview-demos.md


Goal
----

Speed is the property that should distinguish Oseo over time, more than
executable size. The white paper's design compiles a generic path for every
function and, where a cheap guard can select one, a specialized path beside
it. A failed guard enters the generic path that is already compiled, so there
is nothing to deoptimize.

Engines with speculative JIT tiers, such as V8 and JavaScriptCore, reach high
peak speed on long-running dynamic code by observing values at run time.
Oseo cannot observe before it compiles. It can instead use facts a JIT engine
cannot rely on: the module graph is closed at build time and contains no
`eval` or `Function` source under
[ADR 0016](./docs/adr/0016-dynamic-source-boundary.md), optimization time is
spent once at build time, and source type annotations can select specialized
paths. Whether that is enough to match JIT engines is not known. This plan
measures the gap first and prioritizes work based on the measurements.


Current state
-------------

The first runtime comparisons build on two existing representations. The
runtime looks up strings of up to 32 UTF-16 code units in a weak table.
It stores signed 48-bit integers and binary64 numbers directly in
`OseoValue`. A narrower integer path might save conversions or tag checks.
Ordinary numbers already need no separate heap allocation.

Two specializations exist. M2 added a guarded small-integer addition for a
function with exactly two `number` parameters whose body is `return a + b;`,
as the [M2 contract](./docs/specialization-m2.md) records. M3 added
specialized named property reads: an object guard and a private monomorphic
cache per static named-key site select a fixed-slot load, and a miss runs
one generic lookup and may relearn the slot, as
[ADR 0008](./docs/adr/0008-object-layout-and-shapes.md) and the
[M3 language profile](./docs/language-profile-m3.md#specialization) record.
Fixed-slot stores, call specialization, and unboxed numbers in loops do not
exist. After M3, performance work was limited to measured fixes such as
[ordinary array indexed lookup](./docs/m5c-graph/ordinary-array-indexed-lookup-performance.md);
M4, M5, and the language plan were otherwise correctness work.

The frontend reads the primitive annotations `any`, `bigint`, `boolean`,
`null`, `number`, `string`, `undefined`, and `unknown`, the same names in
JSDoc tags, and primitive members of inline object, tuple, and array
annotations on destructuring patterns. Only the M2 addition consumes hints.

Before optimized builds landed, both execution targets used what is now the
`checked` configuration. In that configuration, `describeTarget()` requests
AddressSanitizer and UndefinedBehaviorSanitizer.
The [sanitizer activity audit](./docs/sanitizer-activity.md) records the
verified coverage in the Zig and host C compiler lanes. A `checked` build
compiles the runtime archive with `-O2` and passes no optimization flag
for generated C, so `zig cc` compiles that code in debug mode. Link-time
optimization is disabled with `-fno-lto` when prebuilt objects or additional
generated sources are linked.

The
[M5 performance and code-size report](./docs/evidence/m5-performance/README.md)
times the native test fixtures on one machine in the `checked`
configuration. It is a baseline for those fixtures, not a benchmark, and it
compares Oseo with no other engine. Before work on the measurement
checkpoint began, two investigations sampled stacks by hand:
[regexp property escape match cost](./docs/m5c-graph/regexp-property-escape-match-cost.md)
used GDB, and the array lookup node above names no tool.


Rules
-----

Every optimization in this plan follows the rules in
[*DESIGN.md*](./DESIGN.md) and [*CONTRIBUTING.md*](./CONTRIBUTING.md).
Hints never become correctness requirements: removing or falsifying an
annotation changes speed, never behavior. Each specialized path has
specialization-invariance tests and deliberate guard misses that reach the
compiled generic fallback. A sound typed mode, in which annotations are
trusted without guards, would change that rule and is outside this plan
unless an ADR accepts it.

A checkpoint states the measured cost it targets before implementation and
reports the measured change after it. An optimization without a measured
improvement on the corpus does not land.


Runtime experiments
-------------------

Follow the [roadmap](./ROADMAP.md#garbage-collector-track) as soon as the
prerequisites for each comparison hold. The
[survey](./docs/development/runtime-optimization-survey.md) assigns each
candidate an ID. Freeze a short reference run at revision `16c43d0a9` or
record why it cannot be reproduced. Limit uncollected runs externally. Use the
verified automatic collector B for comparisons at the same source revision.
Until B passes, collect profiles and estimate opportunities only.

Keep the [four-kernel comparison](./benchmarks/README.md) reproducible.
Use separate inputs for repeated and one-off keys, numeric loops with stable
and mixed types, BigInt accumulation, object layouts, sparse arrays,
module startup, JSON, asynchronous queues, cycles and weak references.
Label simulated service traffic. Reserve independent package and service
inputs for confirmation.

### String interning (S1)

In `allocate_string()`, record origin and length separately for static
keys, dynamic keys, literals, ordinary values and requests that forbid
insertion. Treat an unknown origin as an ordinary value. Even a request that
forbids insertion can find an existing entry. Compare the current 32-unit
policy with bypassing the table, lookup alone, cutoffs of 8, 16 and 64 units,
keys alone and admission on the second observation. Change one rule at a time.
Audit pointer equality before bypassing the table. For lookup alone, preload
the same keys, keep the same roots in the control and report setup costs
separately.

A bounded frequency filter may retain hashes. It must never retain the
source or decide equality. Compare length and all code units on a hash
match. Never insert on a request that forbids it. If the optional index cannot
grow, skip insertion without losing existing keys. Preserve the ordinary error
for failed string allocation. Track probe lengths, bytes hashed, allocations
avoided, reindex time and unused capacity. If most hits come from repeated
keys, investigate S2. If distinct Latin-1 values dominate retained bytes,
consider S3. Keep the current policy when neither alternative pays for itself.

### Numeric representations (N1)

Keep the [generic word](./docs/adr/0004-generic-tagged-value.md). Compare
tagged operations with unboxed binary64 regions first. Then measure the
additional benefit of each integer path. MIR must prove or guard the value
kind, range, integrality, possible negative zero and effects. The C backend
checks bounds before narrowing or executing signed arithmetic.

| Path  | First experiment                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `i32` | Use signed 32-bit integers in range. On overflow, use the original operands in a checked wider path or binary64.                                                                            |
| `u32` | Use proven unsigned ranges or operations with unsigned results. Apply the language's shift and conversion rules only where specified.                                                       |
| `i64` | Start with addition and subtraction. Require every input and intermediate to be an exact integer between `-(2 ** 53 - 1)` and `2 ** 53 - 1`. On a miss, perform that operation in binary64. |
| `f64` | Preserve rounding at each operation, negative zero, infinities and NaN. Disable reassociation and implicit fusion that would change results.                                                |

Check finiteness and the sign of zero before integer conversion. Return to
`OseoValue` at incompatible joins, generic calls and suspension. Use
`oseo_number()` to preserve negative zero and canonicalize numeric NaN.
Leave observable buffer bits alone. Never hide a possible heap reference
in an untraced numeric slot. A miss resumes at the current operation without
repeating a conversion or store. Measure reboxing and guard failures. Drop
`i64` if it adds no benefit. If element bandwidth dominates, investigate
N2 separately.

### Screening and acceptance

Prioritize G1, S1, N1 and [P1](./PLAN-GC.md#ownership-and-storage-reuse).
Budget at most three additional prototypes across the whole cycle.
Choose at most one per group and one technique within the chosen row.

 -  For memory management, choose counted reuse (the optional H variant of
    P1), allocator layout (G2) or a copying nursery (G3).
 -  For objects and collections, choose from O1 through O6.
 -  For strings, numbers and calls, choose from S2 through S6, N2, N5,
    N6 or C1 through C5.

First estimate how often the operation runs and how much time and space it
could save. If a fraction `p` of serial execution time could disappear
entirely, the upper bound on relative throughput gain is `p / (1 - p)` for
`0 <= p < 1`. For tail latency, recompute the request distribution without the
relevant intervals. For memory, estimate redundant bytes at the peak. Do not
add overlapping savings. Rank comparable opportunities by potential gain,
implementation scope and ease of rollback. Prefer the simpler option in a tie.
Defer uncertain estimates.

If an experiment changes a compiler or runtime contract, version the
private ABI and archive keys together. Reject mixed artifacts. Keep the
experiment, its evidence and the default switch in separate changes.

Before seeing candidate results, use baseline variability to set sample
sizes and budgets, including build time and generated and executable size.
Select one primary metric per workload from throughput, 99th percentile
request latency (p99) and peak resident set size (RSS). Use elapsed time
for short programs in place of p99. The following thresholds are proposals
for the new experiments. Existing benchmark protocols still apply to their
own results.

 -  On Linux AMD64 and macOS AArch64 separately, alternate run order across
    at least 20 independent process pairs. Match revision, build options,
    host load, specialization, input, seed, heap limit and warmup. Record
    measurement duration and request count. Keep real guard and accounting
    costs in the timed build and collect diagnostic counters separately.
 -  Compute the median paired percentage improvement relative to the
    control. Bootstrap whole pairs for a 95% confidence interval. Require
    its lower bound to reach 5% on each target. On both primary and
    regression workloads, cap the corresponding upper bounds on throughput
    loss, p99 increase and peak RSS increase at 3%, 5% and 5% respectively.
 -  Compare each addition with its immediate control and the final
    configuration with B. Keep the existing default on inconclusive
    evidence or a regression on either target. The required production
    collector has its own [exit criteria](./PLAN-GC.md#exit-criteria)
    independent of the optimization threshold.

### Combined workloads

Check interning with key caches, numeric paths with array storage and
static reuse with collection policy. Where possible, run neither change,
each alone and both together. Otherwise report only the combined effect
and the dependency. Remove redundant complexity. Freeze the configuration
and predicted direction before running held-out inputs once under the
registered protocol. Never tune against the confirmation results.

For every [survey entry](./docs/development/runtime-optimization-survey.md),
retain the hypothesis, control, change, prerequisites, opportunity estimate,
raw samples, build identity, seeds, uncertainty, safety results, cost of
maintenance and rollback procedure under *docs/evidence/*. Record why any
field is unavailable. Adopt only a verified improvement with an owner and
a regression test. Reject a specific variant on a semantic failure or a
demonstrably inadequate upper bound or measured gain. Defer untested and
inconclusive variants with the evidence needed to reopen them.


Checkpoints
-----------

### Measurement

Measuring speed needs an optimized build first. This checkpoint implements
the `optimized` configuration that
[ADR 0036](./docs/adr/0036-optimized-native-build-configuration.md) defines:
`-O2` generated C and runtime with no sanitizers, selected explicitly, beside
the `checked` configuration that stays the default for `oseo run` and the
test gates. The corpus runs `optimized`. The native fixture corpus runs both
configurations on every pull request, and the test262 and native property
suites run `optimized` in a scheduled job and at each checkpoint's exit, so
that the two configurations cannot diverge in behavior unnoticed.

A benchmark corpus and harness come next. The corpus uses well-known
kernels whose licenses allow redistribution, for example Richards,
DeltaBlue, n-body, a ray tracer, JSON processing, and regular expression
matching, limited to the admitted language profile and the
[process input subset](./docs/adr/0038-process-input-and-exit-subset.md).
Each benchmark checks its own output so that a fast wrong result fails.

The harness runs each benchmark compiled by Oseo with specialization enabled
and disabled, and under `node`, `node --jitless`, Deno, and Bun, and builds
the same single-executable forms used in the [preview demo comparison].
Those forms are Node.js single executable applications, `deno compile`,
and `bun build --compile`. Bun and any single-executable tooling are pinned
through mise, as [*CONTRIBUTING.md*](./CONTRIBUTING.md) requires. The
`--jitless` run separates Oseo's distance from an interpreter from its
distance from an optimizing JIT. It records run time, startup time, peak
resident set, executable size, and generated C size from the optimized
build, and the guard, allocation, and collection counters from a separate
build compiled with the compiler's `observeSpecialization` option, on Linux
AMD64 and macOS AArch64, so that instrumentation does not distort the
timings. Results and their
method live in an evidence directory, presented as findings with their
limits.

A profiling method that works on both targets is part of this checkpoint, so
that later checkpoints can attribute time to generic helpers, allocation,
property lookup, calls, and numeric boxing.

An optional follow-up can explain the size of optimized executables by
measuring the contributions of the linked runtime, symbols, and data tables.
Any size reduction needs tests that verify unchanged program behavior.

### Generic path costs

Before adding specialized paths, the generic path should cost as little as
possible, because every guard miss and every unhinted program runs it. This
checkpoint profiles the corpus, reduces the largest measured generic costs in
the runtime and the generated C, and evaluates C compiler options, including
link-time optimization across the runtime and generated code.

### Property access

Named reads already have a monomorphic per-site cache with fixed-slot loads.
This checkpoint extends that model where the corpus shows property cost:
fixed-slot stores, polymorphic sites, indexed and computed keys, and shapes
predicted from object literal sites and class constructors without
annotations. A miss still uses generic property lookup without
reconstructing a frame, as [*DESIGN.md*](./DESIGN.md) requires.

### Calls

The closed module graph lets the compiler resolve many call targets at build
time. Where calls account for enough time, compare direct calls guarded by
callee identity with inlining under the same code-size budget.

### Numbers and hints

The [numeric experiments](#numeric-representations-n1) compare guarded
representations in loops and local variables. The hint vocabulary grows beyond
primitive names: array element types, object and class instance types, and
return types become specialization inputs. Destructuring patterns already map
primitive members of inline annotations. The [language profile] defines which
annotations the compiler currently erases without producing hints.

If profiling shows that repeated guards or boxing are costly in a hot loop,
try loop versioning: compile a specialized loop and a generic loop, and
select between them with guards before the first iteration. Start with
assumptions that hold for the entire loop once checked. Measure execution
time and the code-size cost of duplicating the loop.

A transfer after the loop has started is a separate experiment. It must
pass the live values the generic loop needs without repeating observable
work. [Bun's AOT design] restarts the current iteration only if no observable
work would be repeated. It can restore the old value after certain slot
stores; if an effect prevents a restart, the guard branches to a local
generic path instead.

[language profile]: ./docs/language-profile-es2026.md#erasable-typescript-source
[Bun's AOT design]: https://bun.com/bun-aot-how

### Whole-program inference

Type and shape inference over the closed graph, so that code without
annotations also reaches specialized paths. Annotations then refine what
inference finds rather than being the only source of type facts.

The order after the measurement checkpoint is provisional. Each later
checkpoint starts when the corpus shows that its cost is among the largest
remaining ones.


Relationship to other plans
---------------------------

Allocation and collection costs found by the harness feed
[*PLAN-GC.md*](./PLAN-GC.md), which owns collector changes. A measured
limit of C as the code-generation target is a replacement trigger under
[*PLAN-BACKEND.md*](./PLAN-BACKEND.md), not a migration decided here.
Regular expression matcher costs belong to
[*PLAN-REGEXP.md*](./PLAN-REGEXP.md).


Exit criteria
-------------

This is a continuing track. Its first checkpoint is complete when the
optimized build configuration, the corpus, the harness, the profiling
method, and the first published comparison exist on both native targets and
run from a mise task, and the existing native gates pass in both the
sanitized and the optimized configurations. Each later checkpoint is complete
when its targeted cost has a measured reduction on the corpus, its
specialized paths pass invariance and guard-miss tests, and the evidence
document records the change.
