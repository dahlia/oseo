Stage 1 gate screen
===================

One candidate can meet every frozen limit on paper: the `math-scalar` unit,
bound to `oseo_internal_number_to_uint32()` through the `uint32_t` result
descriptor of [F4-03](../ffi-rollout/F4-03.md). This screen was written before
that candidate existed. The [protocol](./PROTOCOL.md) says how it is judged.

All figures are from `linux-x86_64-gnu` at `fe356364`, with Zig 0.17.1 and GCC
16.2.1.


What a candidate has to do
--------------------------

The [gate decision](../ffi-rollout/STATUS.md#maintainer-decisions-of-2026-12-29)
accepts a built-in that enters through a scalar lowering without a frame
charge, or one that uses a step 4 descriptor. The
[frozen criteria](../runtime-type2/PROTOCOL.md#criteria) still apply. Together
they leave four questions to ask of a unit before anything is built.

1.  Can the body run without a managed value? A body that needs one needs an
    entry with a context, and that entry
    [charges at least 34 slots](../runtime-type2/README.md#what-the-probe-measured).
    Every C path here completes with no slots free.
2.  Do at least half of the numbered operations move, and does the total fall?
    The scalar entry holds only `double` and `bool`, so reading, converting,
    propagating a throw, unboxing, and boxing stay in C.
3.  Does the C path already call a function that a registration can name? The
    built-in has to call a provider. Where C calls none, the binding adds a
    live native call that nothing charges, and `frame-account` fails.
4.  Does the C path leave enough stack for the entry and the adapter?


Counting
--------

A scalar entry costs two handwritten operations: its registration with the
declaration, and its call. It needs no argument vector, root, or abrupt
completion. A selector shared by several bodies costs one more. So does a
result that C has to convert back to an integer type.

A binding costs one operation if a registration can already name the provider.
That holds for a function that the runtime defines and declares, and for
`ldexp()` and `frexp()`, which [F4-04](../ffi-rollout/F4-04.md) added to the
installed *math.h* mapping. Any other installed function also needs a mapping,
so it costs two. A new C function costs three: the registration, its
declaration, and its definition.

“Best total” takes the cheapest binding the unit could use. The baselines and
the numbered operations are those of [*UNITS.md*](../runtime-type2/UNITS.md).

| Unit                  | Baseline | Moves | Needs | Best total | Counts | C path calls         |
| --------------------- | -------: | ----: | ----: | ---------: | ------ | -------------------- |
| `number-predicates`   |        8 |     4 |     4 |          9 | fail   | `trunc()`, `fabs()`  |
| `same-value`          |       10 |     3 |     5 |          - | fail   | none for Numbers     |
| `collection-key`      |        3 |     2 |     2 |          6 | fail   | none                 |
| `date-arithmetic`     |       19 |    19 |    10 |          5 | pass   | `floor()`, `fmod()`  |
| `integer-or-infinity` |        7 |     3 |     4 |          - | fail   | `trunc()`            |
| `relative-index`      |        5 |     4 |     3 |          7 | fail   | none                 |
| `modular-integer`     |        6 |     5 |     3 |          6 | fail   | `trunc()`, `fmod()`  |
| `element-bytes`       |        8 |     7 |     4 |          6 | pass   | `trunc()`, `fmod()`  |
| `length-range`        |        5 |     3 |     3 |          7 | fail   | none                 |
| `index-key`           |        4 |     0 |     2 |          - | fail   | makes a String       |
| `math-scalar`         |       13 |     8 |     7 |         11 | pass   | `number_to_uint32()` |
| `json-text`           |        5 |     5 |     3 |          7 | fail   | none                 |
| `numeric-text`        |        5 |     5 |     3 |          7 | fail   | none                 |
| `regexp-pattern`      |        5 |     5 |     3 |          6 | fail   | none                 |
| `regexp-escape`       |        4 |     4 |     2 |          7 | fail   | none                 |
| `surrogate`           |        2 |     2 |     1 |          6 | fail   | none                 |
| `replacement-digit`   |        2 |     2 |     1 |          6 | fail   | none                 |
| `binary-text`         |        2 |     2 |     1 |          7 | fail   | none                 |
| `uri-escape`          |        3 |     3 |     2 |          7 | fail   | none                 |
| `timer-delay`         |        4 |     2 |     2 |          7 | fail   | none                 |
| `native-tag`          |        2 |     0 |     1 |          - | fail   | tests C enumerators  |

`same-value`, `integer-or-infinity`, `index-key`, and `native-tag` fail before
a total matters. `modular-integer` would total 5 with a binding to
`oseo_internal_number_to_uint32()`, but its C calls `trunc()` and `fmod()`
directly, so that binding fails the third question.

The built-ins outside the inventory fall into five groups.

 -  The 24 unary Math functions that call one libm function perform
    [ten operations](../pow-ffi/SCREEN.md#math). With C keeping the conversion
    and the boxing, one moves: the provider call. `Math.atan2()` and
    `Math.pow()` move at most the selection and the call, two of fifteen
    against a minimum of eight.
 -  `Math.hypot()`, `Math.max()`, `Math.min()`, and `Math.sumPrecise()` read an
    argument vector or run an iterator, and `Math.random()` changes realm state.
    A scalar entry can do neither.
 -  The 14 callers of `memcmp()` compare UTF-16 text, limbs, or set boundaries.
    The step 4 descriptors that lend such storage take a managed value, so
    their entry needs a context.
 -  Every other consumer of a step 4 or step 5 descriptor needs a context for
    the same reason. The three probes that measured one, in
    [F5-07](../ffi-rollout/F5-07.md), [F5-09](../ffi-rollout/F5-09.md), and
    [F5-13](../ffi-rollout/F5-13.md), fail the slot limit.
 -  `Math.fround()` and `Math.f16round()` could pass. Their C calls `ldexp()`
    and `frexp()`, and about nine of fourteen operations would move for a total
    of ten. No record has frozen that list, and the entry would have to lower an
    `int` argument and an output slot. It ranks second.


Date arithmetic and element bytes
---------------------------------

Both pass the counts and fail the third or fourth question in the linked C.
Neither `floor()`, `trunc()`, nor `fmod()` has a system mapping, which could be
added. The larger obstacle is what a shared entry does to the call structure.

Of the ten Date helpers, only `date_make_day()` and `date_make_time()` remain
separate functions in the three executables. The compilers merge the other
eight into callers such as `date_fields()`. An entry that serves all of them
has more than 20 call sites, so it stays a function of its own and every one of
those sites gains a live call. `clamped_uint8()`, `number_to_wrapped()`, and
`wrapped_to_signed()` are merged in every build and `integer_bits()` in both
Zig builds, and they have the same problem in two source files.


Stack in the C control
----------------------

[*screen.py*](./screen.py) steps through one public call for each unit, and a
second one with a compiled conversion. Each cell is the peak stack-pointer
displacement in bytes from the dispatcher's first instruction. The second
figure in a cell is the displacement when the conversion starts. No C path
charges a frame slot: the
[Type 2 probe](../runtime-type2/README.md#what-the-probe-measured) and the
[Math probe](../pow-ffi/SCREEN.md#math) ran these calls with 65,536 slots
active.

| Unit                  | Call                             |     Checked |   Optimized | GCC sanitizers |
| --------------------- | -------------------------------- | ----------: | ----------: | -------------: |
| `number-predicates`   | `Number.isSafeInteger(3)`        |         168 |         168 |            872 |
| `same-value`          | `Object.is(0, -0)`               |         248 |         184 |          2,264 |
| `collection-key`      | `map.set(-0, 1)`                 |         632 |         616 |          4,104 |
| `date-arithmetic`     | `Date.UTC()` with eight Numbers  |         568 |         432 |          1,976 |
|                       | `Date.UTC(n, 1)`                 | 2,184/1,520 | 1,432/1,104 |    7,064/4,144 |
| `integer-or-infinity` | `three.at(1.5)`                  |         976 |         848 |          4,816 |
|                       | `three.at(n)`                    | 2,072/1,408 | 1,368/1,040 |    6,920/4,000 |
| `relative-index`      | `"abcdef".slice(-3, -1)`         |         568 |         472 |          4,408 |
|                       | `"abcdef".slice(n)`              | 2,040/1,376 |   1,304/976 |    7,064/4,144 |
| `modular-integer`     | `String.fromCharCode(65601)`     |         584 |         488 |          4,408 |
|                       | `String.fromCharCode(n)`         | 2,056/1,392 |   1,320/992 |    6,936/4,016 |
| `element-bytes`       | `view.setInt8(0, 300)`           |         392 |         264 |          4,384 |
|                       | `view.setInt8(0, n)`             | 1,928/1,264 |   1,240/912 |    6,248/3,328 |
| `length-range`        | `new ArrayBuffer(8)`             |         648 |         480 |          3,816 |
|                       | `new ArrayBuffer(n)`             | 1,960/1,296 |   1,272/944 |    6,168/3,248 |
| `index-key`           | `Object.keys(bytes)`             |       2,480 |       2,352 |          8,176 |
| `json-text`           | `JSON.parse("-12.5e3")`          |       1,840 |       1,664 |          4,800 |
|                       | `JSON.parse(s)`                  | 2,232/1,552 | 1,664/1,184 |    6,296/3,376 |
| `numeric-text`        | `parseInt("  2a", 16)`           |         728 |         472 |          3,936 |
|                       | `parseInt(s)`                    | 2,248/1,568 | 1,496/1,168 |    6,184/3,264 |
| `regexp-pattern`      | `new RegExp("\\x41[0-9]{2,3}")`  |       3,672 |       3,128 |          7,968 |
|                       | `new RegExp(s)`                  | 2,760/1,760 | 2,216/1,872 |    8,424/5,504 |
| `regexp-escape`       | `RegExp.escape("a-b c\n")`       |         984 |         760 |          5,544 |
| `surrogate`           | `text.isWellFormed()`            |         600 |         472 |          2,488 |
|                       | `isWellFormed.call(s)`           | 2,296/1,616 | 1,496/1,168 |    7,544/4,624 |
| `replacement-digit`   | `"abc".replace("b", "[$1]")`     |         888 |         712 |          5,672 |
|                       | `"abc".replace("b", s)`          | 2,376/1,696 | 1,608/1,280 |    8,136/5,216 |
| `binary-text`         | `Uint8Array.fromHex("01ff")`     |       1,160 |         888 |          5,688 |
| `uri-escape`          | `escape("a é")`                  |         536 |         424 |          3,256 |
|                       | `escape(s)`                      | 2,232/1,552 | 1,448/1,120 |    6,120/3,200 |
| `math-scalar`         | round, sign, and clz32, `Number` |         648 |         552 |            760 |
|                       | `Math.imul(-1, 5)`               |         648 |         648 |            760 |
|                       | round, sign, and clz32, `n`      | 2,328/1,664 | 1,576/1,248 |    5,848/2,928 |
|                       | `Math.imul(n, n)`                | 2,328/1,664 | 1,672/1,248 |    5,848/2,928 |
| other Math            | `Math.fround(0.1)`               |         648 |         608 |          3,888 |
|                       | `Math.pow(0.75, 3)`              |         648 |         648 |          3,696 |
|                       | `Math.sumPrecise(three)`         |       3,328 |       3,312 |          7,776 |

`timer-delay` has no built-in dispatcher and `native-tag` has no call of its
own, so neither has a row. The GCC executable binds libm functions on their
first call, and the dynamic linker's stack then sets the peak near 3,700
bytes. The `math-scalar` figures come from calls that follow that binding. A
second run of this program moved seven cells by 16 to 48 bytes, six of them in
the GCC build. The table ranks units; the paired protocol runs each executable
three times.


Why the earlier attempts failed
-------------------------------

[Four private entries](../runtime-type2/README.md#decisions) charged slots that
C does not. The three scalar trials charged none, and each failed for a reason
that can now be located.

### First trial: 96 bytes under GCC

The [first trial](../scalar-entry/README.md) added 96 bytes to every callback
in the GCC build. Its generator declared each product `volatile` to stop the
compiler from fusing it with a later addition. AddressSanitizer keeps a
redzone around each variable that has an address, and a `volatile` one
always does. Compiling the first trial's *runtime\_math.c* with the lane's
flags gives a dispatcher frame of 456 bytes against 360. The frame description
that AddressSanitizer embeds lists three objects that the C has not: `t135`,
`t138`, and `t142`. They are the three products of the `Math.imul()` body, at
32 bytes each, which is the whole difference.

The qualifier is unnecessary. Both toolchains compile every runtime source with
`-ffp-contract=off`.

### Second trial: 32–48 bytes in optimized Zig

The [second trial](../scalar-entry/SUCCESSOR.md) moved the four bodies into one
separate function. Its prologue saves two registers and reserves 72 bytes. The
disassembly shows what those bytes hold: the results of the word conversions
in the `Math.imul()` body, spilled across eight further conversion calls, and
the operand of `Math.round()`, spilled across `floor()`. `Math.sign()` calls
nothing and paid for the frame as well.

`Math.imul()` in C calls `oseo_internal_number_to_uint32()` twice. The
generator called it for both operands of every bitwise operator, even when the
operand was the result of another one and already a 32-bit integer.

### Third trial: 16 operations

The [third trial](../scalar-entry/THIRD.md) gave each function its own entry at
two operations each and kept the `floor()` binding at three. The total was 16
against a baseline of 13. Four entries fail even with the cheapest binding, at
14.


Why this candidate can pass
---------------------------

Two changes remove the three causes.

The binding names the function that `math_clz32()` and `math_imul()` already
call. It is defined and declared in the runtime, so it costs one operation
where `floor()` cost three. The generated adapter takes over two calls that the
C makes by hand. Version 1 could not declare the function, because its result
is `uint32_t`. `Math.round()` then needs no provider: adding and subtracting
2^52 rounds a Number of smaller magnitude to the nearest integer in ordinary
JavaScript arithmetic, and the body corrects the ties.

The four functions use two entries, split by arity. The unary entry takes a
selector for round, sign, and leading zeros. The binary entry holds the
product. No `Math.imul()` temporary can then reach a unary call.

| Handwritten work                     | Operations |
| ------------------------------------ | ---------: |
| Operations 1 to 4 and 13 stay in C   |          5 |
| Register and declare the two entries |          2 |
| Choose the selector of the unary one |          1 |
| Call the two entries                 |          2 |
| Register the binding                 |          1 |
| Total, against a baseline of 13      |         11 |

The stack needs a closer look, because the optimized unary peak of 552 bytes
leaves little slack. Converting the primitive operand already reaches it before
`math_unary_value()` starts. That function is entered at 496 bytes, saves one
register, reserves 16 bytes, and calls the word conversion at 528. For
`Math.clz32(4294967297.5)` the conversion takes the C control to 568. The
candidate must not call it any deeper. In the unary entry nothing is live
across that call, and `Math.round()` calls nothing, so the body has no value to
spill. The binary entry has 152 bytes of room in that build. C keeps one operand
and one result across its two calls, and so does the entry.

Three possibilities could still defeat this, and only a build can show whether
they occur: the
compiler may keep the unary entry separate from `math_unary_value()`, the
adapter may not be merged into the entry, or GCC may enlarge the dispatcher's
frame when it merges both entries.


Replay
------

Replay from `ecd4e40a9`, the last revision with *env.sh* and *build.ts*.

~~~~ sh
source docs/evidence/scalar-math/env.sh
mise run build
for build in checked optimized gcc; do
  mkdir -p "$TMPDIR/screen/$build"
  configure "$build"
  mise exec -- node docs/evidence/scalar-math/build.ts \
    "$TMPDIR/screen/$build" c screen
done
python3 docs/evidence/scalar-math/screen.py "$TMPDIR/screen"
~~~~

For the first two trials, generate the header from *math.ts.txt* with the
*compile.ts* of `69be42cb` or `f7704ace`, compile *runtime\_math.c* with the
edits of the matching *selection.ts*, and disassemble
`oseo_internal_math_builtin_dispatch()` or `oseo_scalar()`.
