Number predicate C baseline
===========================

The C control is `f2e811ae8f2170604ee862032214421de6ac3895`. The migration
unit includes `Number.isFinite()`, `Number.isInteger()`,
`Number.isSafeInteger()`, and `Number.isNaN()`. The safe-integer predicate
shares `number_is_integer()` with the integer predicate.
[*runtime\_number.c*](../../../packages/runtime-c/native/runtime_number.c)
owns the four dispatch arms and the three helper bodies.

The realm registers four distinct built-ins with length `1`. Each
examines its first argument without coercion and ignores later arguments.
A missing first argument, a boxed Number, or any other non-Number yields
`false`. The finite predicate accepts both zeros and all finite fractions.
The integer predicate also requires an integral value. The safe variant
bounds the magnitude at 9,007,199,254,740,991. The NaN predicate accepts
only the Number NaN. The Number constructor, the Number parsing functions,
and the coercing global `isFinite()` and `isNaN()` are separate units.

The [resource test](../../../tests/number-predicates-resource.test.ts)
retrieves each public function from its realm's `Number` object and calls it
with a primitive operand that yields `true`. The driver crosses active-slot
counts 0, 65,535, and 65,536 with call depths 0, 255, and 256. The C path
returns `true` at every slot count when the depth is below 256. At depth 256
the ordinary call path reports `OSEO2001: Maximum call depth exceeded.`
for every slot count. The test also checks zero allocator attempts
across each call and restoration of the caller's counters, roots,
activation, realm and constructor scope.

~~~~ sh
mise run build
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout 600s mise exec -- node --test tests/number-predicates-resource.test.ts
~~~~

The existing
[Number intrinsic evidence](../../language-profile-m5/families/number-intrinsic.yaml)
covers the public semantics beyond these resource boundaries. The
[comparison protocol](./PROTOCOL.md) fixes the order and acceptance criteria
for replacing the C implementation.

The [decision record](./DECISION.md) gives the comparison and replay.
