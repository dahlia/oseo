Scalar candidate screen
=======================

Use the [frozen unit](../runtime-type2/UNITS.md#math-scalar) at
`02d6880e`. Keep operations 1–4 and 13 in C. The existing dispatcher
still reads, converts, propagates throws, extracts and boxes. Move 5–12
as a group. The TypeScript function handles exceptional inputs, rounding,
sign, leading zeros and the wrapped product. It requests the floor through
a registered binding. The generator owns the typed call in 7 and the
32-bit conversions in 9 and 12. A shared primitive can still serve other
callers. Count each numbered operation once. Eight of thirteen move,
against a minimum of seven.

Charge six additions for entry registration and inclusion, routing by
operation, the scalar call, binding registration, a bundled prototype
and its forwarding definition. That leaves eleven handwritten operations,
below thirteen. The forwarding call to `floor()` counts even though
the generated adapter checks the shim's prototype. There is no direct
system registration for `floor()`. That needs a reviewed target mapping
for *math.h*, shadow and prototype checks, SDK and link inputs in the
build identity and evidence of the actual provider on each target.
Keep the default registry unchanged.

A scalar entry after both conversions cannot move eight of the fifteen
[power operations](../pow-ffi/PROTOCOL.md). The variadic `Math.hypot()`
requires access to the operand vector. Keep the four-function unit intact
and use the [stage limits](../runtime-type2/PROTOCOL.md). Use the power
resource matrix for each member, including both coercion positions of
`Math.imul()`. Compare all sibling callbacks in the same order and end
with one primitive dispatch per member, including a rounding call through
the adapter. Any increased prefix or peak stops qualification. Keep the
C default throughout.
