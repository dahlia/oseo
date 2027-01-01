Runtime optimization survey
===========================

Oseo already shares short strings and stores signed 48-bit integers directly
in a tagged word. The [performance plan](../../PLAN-PERF.md#runtime-experiments)
asks which costs remain once the
[automatic collector](../../PLAN-GC.md#delivery-order) runs. The sources below
describe other implementations or proposals. The experiments and stopping
conditions are specific to Oseo. No row reports a measured Oseo speedup.

Start with the four priority comparisons. Profile the 21 conditional
candidates and build only those that fit the prototype budget. For the
eight entries marked “Survey”, estimate the opportunity without implementing
them in this cycle. Record a decision for every ID under the
[combined workload protocol](../../PLAN-PERF.md#combined-workloads). When
another engine uses JIT feedback, Oseo needs a proof or a runtime guard with a
compiled generic fallback.


Strings and keys
----------------

| ID  | Scope       | Precedent                                      | What to measure or rule out                                                                                                                  |
| --- | ----------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Priority    | [Lua short strings] and [CPython interning]    | Vary admission and length independently. Count hash probes and weak table rebuilds against allocations saved.                                |
| S2  | Conditional | [QuickJS atoms] and [CPython immortal objects] | Compare fixed build-time key IDs with a bounded empty and single-character cache. Measure startup RSS. Never retain arbitrary input forever. |
| S3  | Conditional | [PEP 393] and [QuickJS strings]                | Compare Latin-1 and UTF-16 storage. Include widening costs and preserve lone surrogates and code-unit indexing.                              |
| S4  | Conditional | [SpiderMonkey string layouts]                  | Evaluate inline storage, ropes and slices separately. Charge headers, flattening pauses and large parents retained by small slices.          |
| S5  | Conditional | [V8 string serialization]                      | Separate segmented output from word-at-a-time and SIMD escape scans. Test short tails and unaligned input on both targets.                   |
| S6  | Conditional | [V8 number formatting]                         | Compare Dragonbox where conversion dominates. Require exact text for exponent boundaries, negative zero and subnormals.                      |

[Lua short strings]: https://www.lua.org/source/5.4/lstring.c.html
[CPython interning]: https://github.com/python/cpython/blob/3.14/InternalDocs/string_interning.md
[QuickJS atoms]: https://bellard.org/quickjs/quickjs.html
[CPython immortal objects]: https://peps.python.org/pep-0683/
[PEP 393]: https://peps.python.org/pep-0393/
[QuickJS strings]: https://bellard.org/quickjs/quickjs.html
[SpiderMonkey string layouts]: https://raw.githubusercontent.com/mozilla-firefox/firefox/main/js/src/vm/StringType.h
[V8 string serialization]: https://v8.dev/blog/json-stringify
[V8 number formatting]: https://v8.dev/blog/json-stringify


Values and arithmetic
---------------------

| ID  | Scope       | Precedent                                                                           | What to measure or rule out                                                                                                         |
| --- | ----------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| N1  | Priority    | [QuickJS numbers], [V8 representation selection] and [JavaScriptCore integer nodes] | Compare `i32`, `u32` and bounded `i64` regions against `f64` and tagged code. Include guard misses and conversions.                 |
| N2  | Conditional | [V8 elements kinds]                                                                 | Compare integer, double and tagged elements with explicit hole tracking. Measure widening copies and transitions to sparse storage. |
| N3  | Survey      | [PyPy integer caching] and [V8 BigInt storage]                                      | Count duplicate small BigInt values and check tag space and ownership conflicts. Ordinary small numbers are already immediate.      |
| N4  | Survey      | [V8 pointer compression]                                                            | Estimate savings on heap fields alone. Check address ranges, alignment, external pointers and ABI costs before proposing a change.  |
| N5  | Conditional | [V8 escape analysis]                                                                | Replace private temporary records with scalar fields only if identity, exceptions and suspension cannot expose them.                |
| N6  | Conditional | [Luau inlining and loop unrolling]                                                  | Test inlining, constant folding and bounds check removal separately. Account for code growth, buffer detachment and reentry.        |

The [ECMAScript Number definition] governs rounding even inside a
specialized region. A wider integer register does not extend the precision
of JavaScript arithmetic.

[QuickJS numbers]: https://bellard.org/quickjs/quickjs.html
[V8 representation selection]: https://v8.dev/blog/maglev
[JavaScriptCore integer nodes]: https://raw.githubusercontent.com/WebKit/WebKit/main/Source/JavaScriptCore/dfg/DFGNode.h
[V8 elements kinds]: https://v8.dev/blog/elements-kinds
[PyPy integer caching]: https://doc.pypy.org/en/latest/interpreter-optimizations.html
[V8 BigInt storage]: https://v8.dev/blog/bigint
[V8 pointer compression]: https://v8.dev/blog/pointer-compression
[V8 escape analysis]: https://v8.dev/blog/disabling-escape-analysis
[Luau inlining and loop unrolling]: https://luau.org/performance/
[ECMAScript Number definition]: https://tc39.es/ecma262/2026/multipage/ecmascript-data-types-and-values.html#sec-ecmascript-language-types-number-type


Objects and collections
-----------------------

| ID  | Scope       | Precedent                                                  | What to measure or rule out                                                                                                       |
| --- | ----------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| O1  | Conditional | [V8 hidden classes], [PEP 412] and [PyPy map dictionaries] | Measure repeated key layouts and inline fields separately. Track shape transitions and deletion costs.                            |
| O2  | Conditional | [PEP 659], [Luau inline caches] and [V8 prototype access]  | Compare monomorphic reads with two or four cache entries. Test fixed-slot stores separately. Fall back on invalidation.           |
| O3  | Conditional | [Lua tables] and [V8 fast properties]                      | Find when a secondary index pays for itself beside an ordered vector. Preserve enumeration order after deletion and reinsertion.  |
| O4  | Conditional | [V8 object hashes]                                         | Compare linear `Map` and `Set` lookup with an ordered array and hash index. Check `SameValueZero`, iterator state and relocation. |
| O5  | Conditional | [V8 enumeration caches]                                    | Count rebuilt key lists. Check inherited, shadowed and deleted names and proxy traps before sharing lists.                        |
| O6  | Conditional | [V8 spread] and [Luau table creation]                      | Separate preallocation from dense copying. Test custom iterators, holes and inherited indexes.                                    |
| O7  | Survey      | [V8 stable sorting]                                        | Record sorted run lengths, comparator calls and temporary roots before considering an adaptive merge strategy.                    |

[V8 hidden classes]: https://v8.dev/blog/fast-properties
[PEP 412]: https://peps.python.org/pep-0412/
[PyPy map dictionaries]: https://doc.pypy.org/en/latest/interpreter-optimizations.html
[PEP 659]: https://peps.python.org/pep-0659/
[Luau inline caches]: https://luau.org/performance/
[V8 prototype access]: https://v8.dev/blog/fast-super
[Lua tables]: https://www.lua.org/source/5.4/ltable.c.html
[V8 fast properties]: https://v8.dev/blog/fast-properties
[V8 object hashes]: https://v8.dev/blog/hash-code
[V8 enumeration caches]: https://v8.dev/blog/fast-for-in
[V8 spread]: https://v8.dev/blog/spread-elements
[Luau table creation]: https://luau.org/performance/
[V8 stable sorting]: https://v8.dev/blog/array-sort


Calls and built-ins
-------------------

| ID  | Scope       | Precedent                           | What to measure or rule out                                                                                                                 |
| --- | ----------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Conditional | [PEP 590] and [PyPy method calls]   | Locate actual argument copies. Compare borrowing contiguous roots with direct calls while preserving the receiver and observable arguments. |
| C2  | Conditional | [Luau upvalues and closures]        | Separate immutable capture by value from code sharing. Never merge distinct JavaScript function identities.                                 |
| C3  | Conditional | [Luau built-in calls] and [PEP 709] | Test callee guards and frame elimination separately. Preserve realms, overrides, `caller` and exception locations.                          |
| C4  | Conditional | [V8 async functions]                | Count internal promises and reaction records. Remove only unobservable intermediates and verify job order and rejection reporting.          |
| C5  | Conditional | [V8 JSON serialization]             | Compare iterative traversal and cached key escaping on simple inputs. Never repeat getters, `toJSON()` or replacer calls.                   |
| C6  | Survey      | [V8 regular expression tiers]       | Rank static patterns by call frequency and AOT code cost. Exclude runtime JIT compilation.                                                  |
| C7  | Survey      | [V8 built-in placement]             | Measure distances to frequently called helpers before accepting a toolchain dependency.                                                     |

[PEP 590]: https://peps.python.org/pep-0590/
[PyPy method calls]: https://doc.pypy.org/en/latest/interpreter-optimizations.html
[Luau upvalues and closures]: https://luau.org/performance/
[Luau built-in calls]: https://luau.org/performance/
[PEP 709]: https://peps.python.org/pep-0709/
[V8 async functions]: https://v8.dev/blog/fast-async
[V8 JSON serialization]: https://v8.dev/blog/json-stringify
[V8 regular expression tiers]: https://v8.dev/blog/regexp-tier-up
[V8 built-in placement]: https://v8.dev/blog/short-builtin-calls


Allocation and collection
-------------------------

| ID  | Scope       | Precedent                                       | What to measure or rule out                                                                                                     |
| --- | ----------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Priority    | [Perceus] and [Koka storage reuse]              | Separate direct construction from static consumption of private results. Simulate counts before trying counted reuse (H).       |
| P2  | Survey      | [QuickJS cycle removal] and [PEP 703]           | Estimate global reference updates, deferred work and cycle tracing. Deferred counts alone cannot prove exclusivity.             |
| G1  | Priority    | [Luau pacing] and [Lua collection modes]        | Compare fixed and adaptive thresholds in the non-moving collector. Record debt, pauses and limit failures.                      |
| G2  | Conditional | [CPython allocation] and [Luau sweeping]        | Isolate size classes, page sweeping, large allocations and bounded free lists. Check fragmentation, RSS and sanitizer coverage. |
| G3  | Conditional | [V8 young generation] and [Dart collection]     | Start with a single-threaded copying nursery. Charge barriers, promotion and pinning against full collections avoided.          |
| G4  | Survey      | [V8 collection phases] and [concurrent marking] | Attribute pause and CPU time by phase. Estimate separate opportunities for incremental, parallel and concurrent work.           |
| G5  | Survey      | [Ruby compaction checks]                        | Assess stale-address detection after forced evacuation. Reopen old-generation compaction only with fragmentation evidence.      |

[Koka's C backend]
separates reference counting in *Parc.hs*, reuse analysis in *ParcReuse.hs*
and field update specialization in *ParcReuseSpec.hs*. Oseo can test the
benefit of eliminating a copy before deciding whether to track ownership
dynamically.

[Perceus]: https://www.microsoft.com/en-us/research/wp-content/uploads/2020/11/perceus-tr-v4.pdf
[Koka storage reuse]: https://koka-lang.github.io/koka/doc/book.html#sec-fbip
[QuickJS cycle removal]: https://bellard.org/quickjs/quickjs.html
[PEP 703]: https://peps.python.org/pep-0703/
[Luau pacing]: https://luau.org/performance/
[Lua collection modes]: https://www.lua.org/manual/5.4/manual.html#2.5
[CPython allocation]: https://docs.python.org/3/c-api/memory.html
[Luau sweeping]: https://luau.org/performance/
[V8 young generation]: https://v8.dev/blog/orinoco-parallel-scavenger
[Dart collection]: https://mrale.ph/dartvm/gc.html
[V8 collection phases]: https://v8.dev/blog/trash-talk
[concurrent marking]: https://v8.dev/blog/concurrent-marking
[Ruby compaction checks]: https://ruby-doc.org/core-3.1.0/GC.html
[Koka's C backend]: https://github.com/koka-lang/koka/tree/facb7932ce6871fdb063f762a304bd8238f35fba/src/Backend/C
