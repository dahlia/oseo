Version 1 built-in screen
=========================

At `f2e811ae`, only `Math.pow()` can bind its entire numeric operation
to an existing bundled provider with the version 1 prototype. It uses
`oseo_internal_number_exponentiate()`, also called by `numeric_binary()`
for `**`. The [power comparison](./README.md) tests the public call.
Keep both FFI previews pending.


What the composer accepts
-------------------------

The [version 1 grammar](../../../PLAN-FFI.md#pilot-signature-notation)
admits `int` and `double`, a parameter-only `size_t`, read-only
`const void *` prefixes tied to a size, and a result-only `void`.
The [composer](../../../packages/cli/src/private-runtime.ts) also checks
the provider. With no bundled provider, it requires *string.h* and
`memcmp()` for every binding. For a bundled provider it checks for both
a staged header and a staged source. A declaration for an installed
*math.h* symbol alone fails the first check. A forwarding function in a
bundled source would add handwritten work and still need the same entry.

Use the existing module and adapter generators. The dedicated URI scan
does not lower FFI calls. The
[statement experiment](../atan2-ts-candidate/README.md#statement-candidate) on
`dahlia/atan2-statement-emitter` adds a lowering absent from this base. It
belongs in Type 3. That revision also registers the installed `atan2()`
symbol separately. Neither change is present on the comparison base.

The [call list](./calls.tsv) gives file, immediate caller and callee for
each distinct pair. To reproduce it, use the
[inventory](../runtime-migration-inventory/inventory.json) function ranges. The
native subtree matches the inventory revision `1f12d883`. Inspect calls in each
body, excluding comments and member access, then check prototypes, storage and
return behavior. Include the bundled power function and the platform near
misses below. Count multiple uses in one caller once. This gives 169 pairs,
including 14 calls to `memcmp()` and the two callers of the power provider.


Math
----

All 37 functions share `oseo_internal_math_builtin_dispatch()` and
`math_call()`. Code selection and constructor rejection precede the
body. Each `math_operand()` can run user conversion code, including on
the second argument. The variadic path uses `math_operand_list()` and
can reenter for every argument. The
[function table](../../../packages/runtime-c/native/runtime_math.c) fixes
dispatch order.

The [ceiling probe](./ceiling.ts) looked up all 37 properties on the
realm's Math object and called each function at depth zero with 65,536
slots already active. It passed 0.75 and 3, or `[0.75]` for
`sumPrecise()`. Every C call completed normally with a Number in checked
Zig on Linux x86-64 under forced collection. This establishes a successful
path for each method. A private entry on any such path fails before
the first instruction of the TypeScript body. Replay after `mise run build`.

~~~~ sh
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 12m mise exec -- node \
  docs/evidence/pow-ffi/ceiling.ts
~~~~

 -  `math_unary_value()` directly calls `fabs()` for `abs()` and the
    same-named functions for `acos()`, `acosh()`, `asin()`, `asinh()`,
    `atan()`, `atanh()`, `cbrt()`, `ceil()`, `cos()`, `cosh()`, `exp()`,
    `expm1()`, `floor()`, `log()`, `log1p()`, `log10()`, `log2()`,
    `sin()`, `sinh()`, `sqrt()`, `tan()`, `tanh()` and `trunc()`.
    All 24 have one conversion before the provider. Each has the system
    registration and frame barriers. Even a direct adapter called after C
    conversion could take over only extraction, call, boxing and completion,
    four of the ten unary operations obtained by dropping the second operand
    from the [binary inventory](./PROTOCOL.md#boundary-and-limits).
    The threshold is five.
 -  `atan2()` calls libm directly after two conversions. The
    [earlier attempts](../atan2-ts-candidate/README.md) failed the frame
    and physical stack tests. `pow()` takes the bundled route after the
    same two conversions. A direct adapter after C conversion can take
    over at most five of fifteen operations, including both extractions.
    It needs eight. Calling it on raw arguments would reject objects and
    missing operands before conversion.
 -  `round()` calls `floor()` inside `math_round()` after one conversion.
    The negative tie and signed-zero rules remain. `f16round()` and
    `fround()` call `math_round_to_format()` and `round_to_binary()`,
    which also need the exponent output of `frexp()`. `clz32()` and
    `imul()` use shared unsigned conversion after one or two conversions.
    The scalar calls inside it leave the bit operations in C. `sign()`
    uses comparisons and classification macros. None has a direct
    registered provider for the complete numeric operation.
 -  `hypot()` calls `math_hypot()` after variadic conversion. Its `fabs()`
    and `sqrt()` calls leave scaling, accumulation and exceptional-value
    precedence in C. `min()` and `max()` share `math_extremum()` without
    a corresponding external call. `sumPrecise()` can run iterator code
    before `exact_sum_value()` uses `ldexp()`. Its exact accumulator
    needs native limbs. `random()` runs no hooks and mutates realm state.
    These units need argument or state access beyond the scalar signature.


Buffer comparisons
------------------

All 14 `memcmp()` callers compare equality. None compares two fixed
`ArrayBuffer` prefixes. *runtime\_array\_buffer.c*, *runtime\_data\_view.c*
and *runtime\_typed\_array.c* have no such call. The dispatch groups below
give the possible user code before the comparison. The comparisons
themselves run no hooks.

| Dispatch or shared path     | Callers and storage                                                                                                                                                            | Earlier user code                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| String search               | `string_matches_at()` compares UTF-16 at an offset for `startsWith()`, `endsWith()`, `includes()`, `indexOf()` and `lastIndexOf()`.                                            | Receiver, search or position conversion, and RegExp recognition where applicable                    |
| String protocol             | `match_matches_at()` through `string_find()` for the string paths of `split()`, `replace()` and `replaceAll()`                                                                 | Method lookup, conversion and possibly a prior replacement callback                                 |
| Symbol                      | `symbol_registry_find_or_create()` compares a registry key with a String for `Symbol.for()`.                                                                                   | Key conversion                                                                                      |
| RegExp and String protocols | `regexp_name_equal()`, `regexp_earlier_named_capture_participated()`, `lookup_group()` and `parse_atom()` compare UTF-16 names. `intern_set()` compares 32-bit set boundaries. | Pattern, flags and input access or conversion can precede compilation or matching.                  |
| Shared value operations     | `string_table_find()`, `oseo_internal_string_equal()`, `strict_equal_value()` and `oseo_internal_bigint_equal()` compare UTF-16 or BigInt limbs.                               | No conversion in strict equality. Callers can already have run hooks before interning or comparing. |
| Realm and agent harnesses   | `host_eval_script()` and `program_matches()` compare registered source segments.                                                                                               | Host dispatch, outside the public built-in gate                                                     |

Reopen after the appropriate UTF-16, table or limb lease exists and a
complete public unit can use it. Copying data into new buffers adds
allocation and lifetime work to the original comparison. Fabricating
an `ArrayBuffer` around interior pointers breaks the borrowing contract.


Other scalar sites
------------------

The remaining calls in *calls.tsv* are pieces of shared algorithms. The
dispatcher names below correspond to the runtime components. “Can” refers
to the public path before the scalar call, including calls made by a
getter or coercion. A primitive fast path can skip those hooks.

| Dispatch or shared path            | Public work and reentry                                                                                                        | Barrier beyond system registration                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Number                             | `Number.isInteger()` and `Number.isSafeInteger()` do no coercion. Parsing, radix and precision methods can convert arguments.  | `trunc()` and `fabs()` leave number checks, exceptional values and Boolean production in C. Formatting needs digit storage and exponent output. |
| Date                               | `Date.now()` and ordinary field getters run no conversion hooks. Construction, parsing, `UTC()` and setters can coerce.        | Calendar helpers are static. Clock access and internal time slots stay native.                                                                  |
| Array, ArrayBuffer and TypedArray  | Length, relative index, slicing, copying, search and element conversion can run getters, coercion or species constructors.     | Generic object access, typed storage, bounds and detachment checks                                                                              |
| DataView and BigInt                | Offsets, stored values, widths and radix can coerce. Raw decoding and limb comparison themselves run no hooks.                 | Exact widths, byte access, exponent output and protected limbs                                                                                  |
| Atomics                            | Wait and indexed operations can convert. `pause()` does no conversion.                                                         | Shared storage, synchronization and the processor hint                                                                                          |
| Function, Iterator, Set and Proxy  | Apply, bind, iterator helpers, set records and own-key list lengths can run getters, traps and conversions.                    | A scalar clamp leaves the callback, error and argument-list contracts in C.                                                                     |
| JSON, String and RegExp            | Stringification, search, code-point construction, lengths, replacements and split can run hooks. Private unit checks run none. | Text, internal slots, result assembly and callbacks                                                                                             |
| Core, primitive and module helpers | Boxing and module indexing run no hooks. Arithmetic, equality with coercion, indexing and array joining can run them.          | Shared compiler primitives or module metadata, with no separate public built-in to qualify                                                      |
| Process, agent and clock           | Exit code validation accepts primitives only. Deadline arithmetic and descriptor handling run no hooks themselves.             | `exit()` never returns. `close()` and `kqueue()` manage platform resources. Agent harness calls do not qualify.                                 |

The remaining external calls use pointers, variadic prototypes, unsupported
widths or result types. In particular, `strlen()` returns `size_t` and
`strcmp()` takes C strings. Classification macros do not supply ordinary
function addresses. The bundled float16 decoder takes `uint16_t` and the
digit converter takes a UTF-16 pointer. An `OseoValue` is a tagged word,
even where its width matches `size_t`.

Reopen scalar units when a reviewed binding and a frame-preserving path
can move at least half the complete boundary. Recheck even hook-free
units against a successful primitive call with no slots left. The current
private entry charges before it can inspect a value. Changing the
provider or omitting conversion callbacks cannot remove that charge.
