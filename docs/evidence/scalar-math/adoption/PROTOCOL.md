Math-scalar adoption protocol
=============================

This protocol judges the
[`math-scalar` unit](../../runtime-type2/UNITS.md#math-scalar) as the runtime
package would ship it. The [first attempt](../README.md) judged a test
selection. Moving the bodies into the package changes what the C compiler sees
and which files an archive holds, so its result does not carry over.

This document was committed before the packaged form existed. The limits are
those of the [stage protocol](../../runtime-type2/PROTOCOL.md) and the
[attempt's protocol](../PROTOCOL.md). None is relaxed, and the mixed program
below is an addition.


What will be judged
-------------------

 -  The two bodies and the declaration of the attempt move, unchanged, to
    *packages/runtime-c/runtime-src/* as *math-unary.ts.txt*,
    *math-product.ts.txt*, and *math-word.ffi.d.ts.txt*.
 -  A generator writes *native/runtime\_math\_scalar.generated.h*, and a check
    task compares the checked-in bytes with a fresh generation, as for the
    [URI scan](../../uri-encode-c-baseline/shipped-implementation.md). The
    scalar compiler moves from *tests/* to the generator's directory. The
    header carries the MIT notice and a digest of its sources, fits in 80
    columns, and names its adapter without the runtime ABI number, so that
    another unit's ABI change leaves it alone.
 -  *runtime\_math.c* includes that header where the four C helpers were, with
    the attempt's edits. The runtime ABI becomes `m5-172`.
 -  The default runtime uses the bodies. No option selects the C helpers.


The control
-----------

[*control.ts*] puts the C
helpers back into the packaged *runtime\_math.c* and drops the generated
header. The result must have SHA-256
`a99bcac6400de899d667ef9c129f2b5d4f0f4644da912c84407beefa6a5f96b2`, the digest
of that file at `40aaf9ff`. Every other asset and the ABI number are the
candidate's own. The control exists in *tests/* only.

[*control.ts*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/tests/scalar-entry/math/control.ts


Criteria
--------

One failed row stops the adoption: the C default stays, and the record gives
the figure.

`half-moves` and `total-falls`
:   Eight of the 13 operations move, against a minimum of seven, and the
    generator takes over at least one. The handwritten total must stay below
    13. It is 11 by the attempt's count. The row that lists the header among
    the runtime assets is counted as well, which makes 12.

`slot-ceiling`, `depth-ceiling`, `callback-stack`, `peak-stack`, `frame-account`
:   The attempt's definitions, with the same 108 limit lines, 54 callbacks, 135
    dispatches, and three builds. They are repeated for eight rounds of
    [*mixed.js*](./mixed.js): 94 dispatches with 10 callbacks and 92 provider
    entries. That program has two functions, and the compiler may merge its
    callback into the generated function dispatcher, so the callback figure is
    taken at the dispatcher's entry.

`failure` and `memory`
:   As in the attempt.

`behavior`
:   The packaged runtime, the control, and the compiler host agree bit for bit
    over the edge values and a generated domain, with specialization enabled
    and disabled. The Math namespace fixture and the property suites of the
    unit pass. The 31 reviewed test262 entries of the four functions give the
    observations in the checked-in manifest.

`build`
:   The packaged runtime and the control have different archive keys. An edit
    to *runtime\_math.c* or to the header changes the next key, while an
    earlier preparation keeps building from its snapshot. A preparation of one
    implementation refuses to link the other. With a prepared runtime and
    without one, a cold build publishes one archive and a warm build consumes
    it; a build with reuse disabled does not. All of them print the same. The
    `linux-aarch64-musl` cross-link keeps its static profile. The npm package
    contains the header.

`cost`
:   Every executable of the four inputs and of the Math namespace fixture is at
    most 1.01 times the control's size. The [timing limits](#timing) apply.

The [test selection's harness] applies the resource criteria, and
[*gate.ts*] applies `failure`, `memory`, `build`, and size.
[*test262.sh*](./test262.sh) runs the reviewed entries.

The resource criteria are judged on the first run of *replay.sh* against the
packaged form. After it, the bodies, the compiler, the header, and the edits to
*runtime\_math.c* are fixed.

[test selection's harness]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/replay.sh
[*gate.ts*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/gate.ts


Timing
------

| Metric                                                    | Maximum candidate/C ratio |
| --------------------------------------------------------- | ------------------------: |
| Median ns per call: primitive, coercion, error, and mixed |                      1.10 |
| Median cold archive build wall time                       |                      1.15 |
| Median warm archive build wall time                       |                      1.10 |

[*time.py*] runs the frozen
[URI Encode runner](../../uri-encode-c-baseline/measure.py) on the control and
then on the candidate. It changes only the inputs, their iteration counts, and
the CPU variable. Each side is a copy of the built packages, made by
[*stage.ts*], and runs the public CLI with its own default runtime.
The four inputs are the unit's three workloads and *mixed.js*.

The median absolute deviation may be at most 5% of the median for calls and 10%
for builds. Processes other than the runner may use at most 0.5 logical CPUs on
average during a side's run. If a series exceeds its deviation limit or a run
exceeds the CPU limit, the script repeats both sides once and keeps the first
samples. A criterion that is still noisy is unresolved. The verdict is a pass
only if every criterion passes.

A shared host cannot give this evidence. Nothing timed on one is recorded.

[*time.py*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/time.py
[*stage.ts*]: https://github.com/dahlia/oseo/blob/ecd4e40a9ef8208754398ec57c9b62a00e200ae6/docs/evidence/scalar-math/adoption/stage.ts


Before the freeze
-----------------

The harness compared the control with the default runtime while that was still
the same C. No figure of the packaged form existed. *replay.sh* reported no
failure in the three builds, *gate.ts* passed, and *compare.py* rejected copies
of the mixed rows with one callback, peak, live-call count, or output made
worse, and a copy without its product body. The first of those runs showed two
peaks of *mixed.js* in the GCC build that varied by up to 48 bytes, because the
dynamic linker resolved `floor()` and `sqrt()` inside a dispatch. *measure.py*
therefore sets `LD_BIND_NOW` for that program, and three further runs of each
side agreed. *time.py* completed its steps and refused the comparison, as it
should when both sides link the same archive.


What a pass permits
-------------------

With the criteria that this host can judge met, the default may change on the
integration branch while two items stay open: native execution on
`macos-aarch64`, and the timing limits on an exclusive host. The unit counts as
adopted only after both. The control and its supporting files are then deleted,
as the record lists. If either fails, the change is reverted and the C helpers
return.
