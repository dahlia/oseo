Frame-preserving scalar entries
===============================

An empty private entry needs 34 slots. A C numeric helper can run with none
free. For the [Type 3 prerequisite](../runtime-type2/README.md), generate a
private header containing a static C function with only `double` and `bool`
arguments, locals and result. The trusted caller supplies the signature and
passes native scalars. A tagged value must first pass the existing kind check
or successful `ToNumber` and extraction. C retains the generic path, roots,
exceptions and final boxing. No source hint can authorize an unbox. There
is no JavaScript activation, context, completion, frame charge, allocation
or safepoint in the entry. Physical stack use still needs a paired test.


Admission
---------

Use the private module frontend and resolved HIR of one exported ordinary
function with simple parameters. Check binding IDs against the registered
signature and initialized local declarations. Ignore annotations. Allow
finite number and Boolean literals, initialized `let` and `const`, same-kind
assignments to mutable locals, blocks, Boolean `if`, and scalar returns on
every path. Check even dead branches. Permit a single level of counted
`for` loops with a fresh counter from zero, a literal upper bound of at most
32, unit increment and no other counter writes. Reject recursion, captures,
other calls, heap operations, coercing operators, mixed types and everything
outside the grammar with `OSEO1001` at the offending source range. Preserve
earlier parser, import and declaration diagnostics.

Like the statement emitter on `dahlia/atan2-statement-emitter`, use resolved
direct calls before frame lowering. That emitter recognizes two conversions
inside one dispatcher. The
[URI scan](../uri-encode-c-baseline/registered-scan.md) proves bounded
operations and emits a header at one trusted site. Reuse that inclusion model
and binding identity, but check full binary64 values here. Keep this prototype
in private fixtures. Neither user code nor the default runtime can select it.


Numeric contract
----------------

Sequence operands and arguments left to right in separate statements.
Use binary64 constants and round intermediate arithmetic to binary64 before
the next operation, with no reassociation or multiply-add contraction.
Use ordinary ordered comparisons and strict equality on matching kinds.
NaN compares unequal to itself and the two zeros compare equal. Unary minus
flips zero's sign. Handle division by either zero explicitly, returning NaN
for zero or NaN dividends and otherwise infinity with the XOR of the signs.
For `%`, use `fmod()` for finite operands with nonzero divisor, preserve a
finite dividend against infinity and return NaN for other exceptional cases.
For `**`, reuse `oseo_internal_number_exponentiate()`, including NaN exponents,
infinite exponents of ±1 and the runtime's signed-zero and finite power rules.

Use `oseo_internal_number_to_uint32()` for bitwise operands. It maps zeros
and nonfinite inputs to zero and reduces truncated values modulo 2³² before
casting. For `x >>> 0`, convert directly through `uint32_t` when both
`x >= 0` and `x < 4294967296` hold. That excludes nonfinite values and
preserves truncation, including a positive result for either zero sign.
All other inputs still reach the helper.

Mask counts by 31, shift unsigned words, and sign-fill `>>` by
complementing before and after the logical shift for negative inputs. Return
`>>>` unsigned. For other operations subtract 2³² in binary64 when bit 31
is set. Never cast an out-of-range double or shift a negative signed value.


Binding and archive
-------------------

Require the version 1 line comment on the first line of the fixture
before the shared parser erases the version. Allow only direct,
exact-arity calls to a trusted registered version 1
binding with `double` arguments and result. Integer arguments need a range
proof or an abrupt exit, so exclude them. The reviewed bundled provider
must return normally without allocation, reentry or changes to floating-point
mode. Generate a typed adapter using the selected header's function address,
the pilot's alternate-arity check against missing prototypes and its
no-default `_Generic` check. Canonicalize NaNs at the binding boundary.
Keep the system provider allowlist unchanged.

The fixture composer captures the entry, declaration, header and provider
before preparation. Include the generator version, signature, registration
and source digests in the generated asset. Key and stage the same captured
bytes through the runtime asset list. Bind the asset location to that
snapshot and recheck inputs before staging and tool invocations, including
warm links. Reject a changed preparation before use. A production version
would need the CLI's private import guard and distribution checks as well.
