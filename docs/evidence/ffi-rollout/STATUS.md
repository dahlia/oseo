FFI rollout status
==================

As of 2027-01-02, 33 of the 38 units in the [work graph](./WORK-GRAPH.md)
have landed on the integration branch. The other five are F6-05, F7-04, and
F8-01 to F8-03. `G-STAGE1`, the gate that they waited for, closed on
2027-01-02.

The FFI fixtures of every landed unit passed on `macos-aarch64` in `checked`
builds, and those of the runtime and user FFI tests also in `optimized` builds.
The [macOS record](./MACOS.md) has the results and what is still missing. Only
the [`math-scalar` timing](../scalar-math/adoption/README.md#timing) comes from
an exclusive host.


Finished units
--------------

Step 4 has its synchronous contracts, F4-00 through
[F4-08](./F4-08.md). The completion contract of [F4-09](./F4-09.md) is part
of the default runtime from runtime ABI `m5-171`, after the maintainer
accepted [ADR 0039](../../adr/0039-native-operation-completion.md). The
record leaves one choice to the maintainer:
[what a failed wakeup does](../../adr/0039-native-operation-completion.md#a-wakeup-that-fails)
beyond being counted. The contract's two consumers are the
[digest probe](./F4-10.md) and the positioned file read.

Step 5 has all eight trusted extensions and their five probes on
`linux-x86_64-gnu`, recorded in [F5-00](./F5-00.md) through
[F5-13](./F5-13.md). The probes are private fixtures and replace nothing.

Step 6 has the native input snapshot ([F6-01](./F6-01.md)), the symbol
checks ([F6-02](./F6-02.md)), and the
[supported combinations](./COMBINATIONS.md). The `--ffi FILE` option
([F6-03](./F6-03.md)) registers a root project's bindings. It is experimental,
and [F6-05](./F6-05.md) opened it in the published CLI.

Step 7 has the package declaration and locked identity
([F7-01](./F7-01.md)), the approval record ([F7-02](./F7-02.md)), and its
enforcement over the module graph ([F7-03](./F7-03.md)). [F7-04](./F7-04.md)
has the change that opens them in the published CLI, and the maintainer
[approved its format](./F7-04.md#maintainer-decisions-of-2027-01-02). It waits
for `G-STAGE1`, the full gate, and a run on macOS.


What the reverse entry costs
----------------------------

Native code can now call a TypeScript entry through a generated adapter, but
that path exceeds frozen resource limits that the first stage also applied.
[F5-07](./F5-07.md) measured 80 and 323 frame slots for its two hooks in Zig
builds, where the C path charges none. The
[decimal probe](./F5-09.md) and the [reentrant probe](./F5-13.md) fail the
slot limit as well. No limit was changed. A Type 3 unit that replaces the C
body behind such an entry will meet the same limits, so the entry lowering
has to change first.


The stage 1 qualification attempt
---------------------------------

The [`math-scalar` candidate](../scalar-math/README.md) is the first built-in to
meet the frozen limits through a generated adapter on `linux-x86_64-gnu`. Its
two scalar entries charge no slot, and its binding uses the `uint32_t` result of
[F4-03](./F4-03.md). The runtime package has used the bodies since runtime ABI
`m5-172`. It met the [adoption limits](../scalar-math/adoption/README.md) on
Linux, including timing on an exclusive host. The tests passed on
`macos-aarch64` in `checked` and `optimized` builds. The full local gate passed
at commits `5130569c7`, `e4047621d`, and `b2810e030`.

The
[first macOS stack comparison](../scalar-math/adoption/MACOS-STACK.md#result)
failed `peak-stack` in 19 of 1,374 pairs. The maintainer approved a
[second attempt](../scalar-math/adoption/MACOS-SECOND.md#result) on 2027-01-02.
It passed. All 916 Zig executable peaks and 3,768 library entry displacements
matched C. That rule does not bound stack use inside libraries. All 458 Clang
whole-dispatch peaks matched.

With that result `G-STAGE1` is closed: `math-scalar` qualified through its
generated adapter on both execution targets. The control and the harness that
only served the comparison left the tree afterwards. The
[adoption record](../scalar-math/adoption/README.md#what-adoption-removed)
names the last revision that has them.


Maintainer decisions of 2026-12-29
----------------------------------

The maintainer chose `--ffi FILE` for [F6-03](./F6-03.md). Root-project
FFI is experimental. A
[later decision](./F6-05.md#maintainer-decisions-of-2027-01-01) has help list
the option with that label.

The maintainer also settled the gates that the work graph lists under
[blocked steps](./WORK-GRAPH.md#blocked-steps) as follows.

 -  `G-STAGE1`: the gate accepts a built-in that enters through a scalar entry
    lowering with no frame charge, and one that uses a step 4 descriptor. The
    qualification attempt may run while this stage is open. The frozen limits
    stay as they are.
 -  `G-NIO`: ADR 0039 is accepted. The positioned file read is its first
    consumer.
 -  `G-M6-ABORT`: until M6 supplies `AbortSignal`, the cancellation tests use
    a private signal. The two tests of the `abort` event stay open.
 -  `G-CRYPTO`: the digest probe uses OpenSSL's libcrypto on Linux and
    CommonCrypto on macOS. This admits a provider for the probe only and does
    not decide the M6 provider.
 -  `G-M6-ERROR`: the probe reports failures with a realm `Error` whose
    `name` is `OperationError` until M6 supplies `DOMException`.
 -  `G-USER-ADAPTER`: a user binding's adapter is a second generated unit,
    compiled against the staged runtime headers. No public accessor ABI is
    introduced.
 -  `G-PKG`: the maintainer accepted
    [ADR 0033](../../adr/0033-installed-package-resolution.md) for
    delivery step 1 of [*PLAN-PKG.md*](../../../PLAN-PKG.md).
    The [package FFI decisions](../package-resolution/FFI-PROPOSAL.md)
    bind an approval to the package instance's real path relative to the
    real consuming project root, its name and version, and its content
    snapshot digest. The package manifest names declarations in
    `oseo.ffi`.

The FFI stage stays open until both previews and step 8 have evidence, and
production Type 3 migrations start after that.
