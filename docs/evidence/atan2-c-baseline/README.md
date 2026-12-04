Math.atan2() C baseline results
===============================

The December 3, 2026 run measured the existing C implementation on an AMD
Ryzen 7 7700X running Linux `7.3.6-300.fc45.x86_64`. The CLI ran under Node.js
`v24.22.3` and used Zig `0.17.1` for the `linux-x86_64-gnu` target. The runner
used Python `3.15.2`. The protocol, runner and inputs were hashed at 10:35:11
UTC before the coordinator opened the exclusive measurement window. The
raw samples record the compiler revision and the SHA-256 digests of those
files and the runtime archives.
[*Protocol*](./PROTOCOL.md) · [*Raw JSON samples*](./results.json.txt)

To replay the recorded C revision, copy this directory into the same
repository-relative location in that checkout before following the protocol.
The runner uses the CLI from the checkout that contains the runner. Verify
the revision and input digests in the output before comparing samples.

| Workload or build      |           Median | Median absolute deviation / median |
| ---------------------- | ---------------: | ---------------------------------: |
| Primitive              |   411.55 ns/call |                              2.32% |
| Two object conversions | 1,012.25 ns/call |                              1.25% |
| Cold archive build     |          10.10 s |                              0.03% |
| Warm archive build     |        287.43 ms |                              0.24% |

The linked primitive executable was 4,442,736 bytes and the linked coercion
executable was 4,450,592 bytes. Each cold build published an archive with the
same SHA-256 digest. All three paired warm builds preserved their respective
archive file identities and contents. The untimed coercion build invoked
`zig cc` once with the last cached archive as a link input. All warmups and
measured call samples passed the checksum.

The Math namespace fixture exercises missing and extra arguments, exception
identity and conversion order, and reentry from each operand's `valueOf()`.
The first nested call converts two objects to `-0` and `1`. The second uses a
negative ordinate after the outer call has converted its positive ordinate.
The fixture checks the two nested results and the outer call's finite angle.
The native runner exercises this fixture with
collection at every safepoint and with both specialization policies. The
existing Math fixture and test262 observations cover function metadata,
nonconstructibility, signed zero, infinities, NaN and finite accuracy.
[*Math namespace fixture*](../../../tests/native/fixtures/math-namespace.ts) ·
[*Math evidence record*](../../language-profile-m5/families/math-namespace.yaml)


Target checks
-------------

Separate, untimed builds of the primitive input used the same optimized
configuration. On `linux-x86_64-gnu`, `readelf --wide -d` showed a dependency
on `libm.so.6` and `readelf --wide -s` showed the undefined dynamic symbol
`atan2@GLIBC_2.2.5`. The `linux-aarch64-musl` binary was a static AArch64 ELF
with a defined `atan2` symbol and no interpreter segment in
`readelf --wide -l`.

The checked and optimized Math fixture runs compared Linux x86-64 execution
with Node.js `v24.22.3` and Deno `2.9.8`. Both runs also cross-linked the Math
fixture for `linux-aarch64-musl`. Native execution on `macos-aarch64` remains
part of the candidate comparison.
