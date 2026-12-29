FFI rollout status
==================

As of 2026-12-29, 27 of the 38 units in the [work graph](./WORK-GRAPH.md)
have landed on the integration branch. The other 11 waited for the
maintainer's decisions below, either directly or through a unit they depend
on. No unit has run on `macos-aarch64`, so every unit's `exec-macos` lane is
open, and no timing in these records comes from an exclusive host.


Finished units
--------------

Step 4 has its synchronous contracts, F4-00 through
[F4-08](./F4-08.md). The completion contract of [F4-09](./F4-09.md) is part
of the default runtime from runtime ABI `m5-171`, after the maintainer
accepted [ADR 0039](../../adr/0039-native-operation-completion.md). The
record leaves one choice to the maintainer:
[what a failed wakeup does](../../adr/0039-native-operation-completion.md#a-wakeup-that-fails)
beyond being counted.

Step 5 has all eight trusted extensions and their five probes on
`linux-x86_64-gnu`, recorded in [F5-00](./F5-00.md) through
[F5-13](./F5-13.md). The probes are private fixtures and replace nothing.

Step 6 has the native input snapshot ([F6-01](./F6-01.md)), the symbol
checks ([F6-02](./F6-02.md)), and the
[supported combinations](./COMBINATIONS.md). There is no user-facing way to
register a binding.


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
`m5-172`, under an [adoption protocol](../scalar-math/adoption/README.md) whose
remaining limits this host cannot judge. `G-STAGE1` still needs the unit's
`macos-aarch64` execution, the timing limits on an exclusive host, and the full
test gates. If a limit fails, the C helpers return.


Maintainer decisions of 2026-12-29
----------------------------------

The maintainer chose `--ffi FILE` for [F6-03](./F6-03.md). Root-project
FFI is experimental. Help says so without listing the option. The released
CLI refuses it until F6-05 opens the preview.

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
    `oseo.ffi`. F7-01 to F7-04 still wait for package delivery steps 2
    and 3.

The FFI stage stays open until both previews and step 8 have evidence, and
production Type 3 migrations start after that.
