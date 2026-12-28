Number predicate migration decision
===================================

Defer the Type 2 migration of `Number.isFinite()`, `Number.isInteger()`,
`Number.isSafeInteger()`, and `Number.isNaN()`. All four fail the first
requirement in the [frozen protocol](./PROTOCOL.md). The shipping runtime
continues to dispatch to the C predicates.

The C baseline and protocol were committed at
`8f8bbc0ca5993b6095b2c05a663b50125792437a` from
`f2e811ae8f2170604ee862032214421de6ac3895`. The test runtime compiles
[*predicate.ts*](../../../tests/fixtures/number-predicates/predicate.ts)
through `RuntimeInput.generatedInputs`. Its temporary copy of
*runtime\_number.c* routes the four existing predicate arms to the
generated symbol and supplies operand zero and the predicate selector.
The TypeScript uses only the current compiler's type check, arithmetic,
and comparisons.


Public frame and call-depth limits
----------------------------------

The same driver looks up the public functions on each context's realm
`Number` object and calls them through `oseo_call_function()`. Each trial
uses an operand with a true result in the C implementation. In checked
`linux-x86_64-gnu` executables built using Node.js 24.22.3 and Zig 0.17.1,
all four functions produced the same pattern.

| Initial call depth | Initial active slots | C           | TypeScript  |
| -----------------: | -------------------: | ----------- | ----------- |
|          0 and 255 |                    0 | `true`      | `true`      |
|          0 and 255 |               65,535 | `true`      | Frame error |
|          0 and 255 |               65,536 | `true`      | Frame error |
|                256 | 0, 65,535 and 65,536 | Depth error | Depth error |

The frame error was `OSEO2001: Maximum active native frame budget exceeded.`
The depth error was `OSEO2001: Maximum call depth exceeded.` Both carried an
`undefined` thrown value. All 36 rows restored the caller's counters,
roots, activation, realm and constructor scope in both selections.


Shared wrapper cost
-------------------

The generated candidate charges `OSEO_CALLABLE_FRAME_COST(134u)` at entry,
which is 134 slots under this Zig lane. The wrapper charges the frame
before allocating roots, a fresh environment, and a private function. At
zero initial active slots, the C calls make zero allocator attempts and
the candidate makes 11 per call. The replay inspects the generated
wrapper and observes the allocator attempts in the native driver.

[*constant.ts*](../../../tests/fixtures/number-predicates/constant.ts)
replaces the predicate body with `return true;` and uses the same ABI and
dispatch. Its wrapper charges `OSEO_CALLABLE_FRAME_COST(34u)`
and makes 8 allocator attempts per roomy call. It reproduces
the same frame and call-depth rows. The two entries exercise the same
unconditional frame check and allocations generated for every ordinary
private entry. The runtime checks this frame charge before any allocator
attempt for the entry. It explains the failure on any scalar path that
replaces a C success with zero available slots by an unconditional
private entry call. A scalar path with existing frame charges may have a
different comparison at its own public boundary.


Replay
------

Run these commands from the branch with Node.js 24.22.3 and Zig 0.17.1.
The first test verifies the C control. The two private-entry tests pass
when they reproduce the incompatibility.

~~~~ sh
mise run build
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout 600s mise exec -- node --test tests/number-predicates-resource.test.ts
~~~~

The focused run before the package build needed the workspace's built
entry points. The first private replay used the specialization counter,
which omits function and environment objects. The final replay uses
`OseoContext.allocation_attempts`, which counts allocator attempts for heap
and work storage. The initial C frame and depth results stand.

The scoped Node.js replay passed all three tests. A later run of the same
file through `deno test -A` with Deno 2.9.8 on `linux-x86_64-gnu` passed them
too, with the same frame costs and allocator attempts. The commit hooks ran
`mise run check`. The full test gate, test262 regeneration and extended
properties are assigned to the coordinator.


Reopening
---------

Reopen when a candidate preserves the C public behavior at both ceilings
and accounts for every real native frame and live root. Replay the same
comparison first. The physical stack, handwritten operation count, public
metadata and argument behavior, forced collection, optimized and host C
sanitizer builds, later steps under the Deno host, macOS execution,
Linux AArch64 cross-link,
archive and standalone emission checks, size and timing remain open.
No timing samples were collected on the shared workstation. The frozen
limits still apply.
