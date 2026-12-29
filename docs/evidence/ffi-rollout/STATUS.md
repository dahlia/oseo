FFI rollout status
==================

As of 2026-12-29, 27 of the 38 units in the [work graph](./WORK-GRAPH.md)
have landed on the integration branch. The other 11 wait for the
maintainer's decisions below, either directly or through a unit they depend
on. No unit has run on `macos-aarch64`, so every unit's `exec-macos` lane is
open, and no timing in these records comes from an exclusive host.


Finished units
--------------

Step 4 has its synchronous contracts, F4-00 through
[F4-08](./F4-08.md). The completion contract of [F4-09](./F4-09.md) exists
only as a candidate that test fixtures compose. The default runtime does not
contain it, and [ADR 0039](../../adr/0039-native-operation-completion.md)
is still proposed.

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


Decisions the maintainer has to make
------------------------------------

The work graph describes each gate under
[blocked steps](./WORK-GRAPH.md#blocked-steps).

| Gate             | Question                                                                                       | Blocks               |
| ---------------- | ---------------------------------------------------------------------------------------------- | -------------------- |
| `G-STAGE1`       | May a built-in that uses a step 4 descriptor or a new entry lowering satisfy the preview gate? | F6-05, F7-04, F8     |
| `G-CRYPTO`       | Which SHA-256 provider may the probe use on each execution target?                             | F4-10                |
| `G-M6-ERROR`     | May the digest probe use a stand-in for `OperationError` until M6 supplies `DOMException`?     | F4-10                |
| `G-NIO`          | Is ADR 0039 accepted, and is the positioned read its first consumer?                           | F4-09 landing, F4-11 |
| `G-M6-ABORT`     | May the cancellation tests use a private signal until M6 supplies `AbortSignal`?               | Part of F4-11        |
| `G-USER-ADAPTER` | Is a user binding's adapter a second generated unit, or does it use a public accessor ABI?     | F6-03                |
| `G-PKG`          | What identity does an approval bind to, and how does a package name its declaration files?     | F7                   |

`G-PKG` also needs delivery steps 1 to 3 of
[*PLAN-PKG.md*](../../../PLAN-PKG.md), which have not started, and
[ADR 0033](../../adr/0033-installed-package-resolution.md) is proposed, not
accepted.

Until these are settled, step 8 cannot run, the FFI stage stays open, and
production Type 3 migrations do not start.
