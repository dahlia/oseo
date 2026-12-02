Windows target support plan
===========================

Status
------

Implementation status is planned. The first target candidate is
`windows-x86_64-gnu`. A target decision will record its deployment contract
once compile, link, and native execution evidence is available. Windows
support proceeds on its own schedule alongside M6.

[ADR 0014](./docs/adr/0014-native-target-support.md) defines what counts as
target evidence. [ADR 0015](./docs/adr/0015-native-target-identifiers.md)
defines target identity. [*PLAN-BACKEND.md*](./PLAN-BACKEND.md) owns the C
toolchain boundary, and [*PLAN-RELEASE.md*](./PLAN-RELEASE.md) owns release
packaging. Windows ARM64 and an MSVC-compatible target can each have a later
admission decision based on their own use cases and evidence.


Target and deployment contract
------------------------------

The `gnu` suffix identifies the MinGW-w64 link environment on Windows. The
Zig adapter maps `windows-x86_64-gnu` to `x86_64-windows-gnu`. Toolchain
identity, the minimum supported Windows version, and the CRT and DLL
requirements belong in the target decision and build records. An alternate
toolchain adapter would need to prove the same artifact contract.

Start with the pinned `zig cc` and the Windows system Universal C Runtime
(UCRT). An exploratory Linux build with Zig 0.17.1 linked a small C program
for `x86_64-windows-gnu`. The PE import table named UCRT API sets and
`KERNEL32.dll`. In the same environment the `x86_64-windows-msvc` build
could not resolve its target libc. This supports trying the GNU route first
with Oseo's existing Zig provisioning. The probe covered a small C program
through link and inspection. The first checkpoint must repeat it with
generated C and the Oseo runtime, then execute the result on Windows.

Generated executables link in the Oseo runtime and any Oseo platform
adapters they use. The baseline deployment test runs the resulting `.exe`
on a clean installation of the minimum supported Windows version with the
declared system DLLs. Check the PE imports and exercise startup there with
only the operating system's components installed. Record any additional
dependency before accepting it as part of the deployment contract. The
[Microsoft CRT distribution guidance] describes the system UCRT boundary.

[Microsoft CRT distribution guidance]: https://learn.microsoft.com/en-us/cpp/windows/determining-which-dlls-to-redistribute


Delivery checkpoints
--------------------

1.  **Build and run a program on Windows.** Cross-build generated C and the
    runtime on Linux with the explicit Zig target. Inspect the executable's
    architecture and imports. Run it on a clean Windows x64 VM at the
    proposed minimum version and check the expected output and exit status.
    Include checks for LLP64 assumptions, pointer and value representation,
    forced collection, and a timer or wakeup path. Record the required
    compiler inputs and the permitted host and target pairs. Make the first
    target decision at this checkpoint and record the default `.exe` names
    for implicit and explicit target selection under
    [ADR 0037](./docs/adr/0037-retained-native-executables.md).
    Before admitting `oseo build` for this target, extend the publication
    contract to recognize a valid PE destination. Check on the Linux build
    host that a second build can replace its previous `.exe` and that the
    publisher refuses and preserves a text file with the same suffix.
2.  **Build and test on a Windows host.** Validate toolchain selection and
    acquisition, runtime archive reuse, `oseo build`, and execution under
    the supported compiler hosts. Exercise paths with spaces and non-ASCII
    characters, argument round trips, temporary-file cleanup, and diagnostics.
    Repeat the executable publication checks on Windows under Node.js and
    Deno, including destination identity checks before replacement.
    Establish native fixtures, property tests, and test262 parity for the
    advertised profile. Record the Windows sanitizer coverage supported by
    the chosen toolchain and retain the exact host and target in failures.
3.  **Admit Windows to the release matrix.** Require the Windows native CI
    gate for the supported profile. Verify both the generated program and
    the released CLI on a clean Windows VM. Use the `.zip` layout with
    `oseo.exe` defined by [*PLAN-RELEASE.md*](./PLAN-RELEASE.md), including
    its pinned-toolchain acquisition and license requirements. Document
    the minimum Windows version, supported host and target combinations,
    and available runtime capabilities. Rehearse GitHub publication with the
    complete set of staged CLI archives for Linux, macOS, and Windows. Verify
    that the publisher releases the tested Windows ZIP and fails when it is
    missing.

Each checkpoint records whether the evidence came from cross-linking,
Windows execution, or a clean deployment environment. The test262
classification remains shared, with Windows parity evidence attached under
[ADR 0014](./docs/adr/0014-native-target-support.md).


Native I/O and cryptography
---------------------------

Implement Windows clock and wakeup support at the platform boundary in
[*PLAN-NIO.md*](./PLAN-NIO.md). For network I/O, probe Winsock overlapped
operations and [I/O completion ports] (IOCP), and evaluate name resolution
and cancellation separately. An I/O operation retains its buffers and
completion state through terminal completion, including when cancellation
was requested. Evaluate I/O rings for file operations if measurements justify
it. Scheduling and JavaScript-visible completion stay in the shared runtime.

For HTTPS, probe [Schannel] with Windows certificate trust, including
hostname and chain verification, administrator trust changes, and failure
handling. Probe [Cryptography API: Next Generation][CNG] for Web Crypto
against the frozen algorithm and key-format matrix. Record any coverage gaps
before accepting a Windows provider and trust decision under
[*PLAN-CRYPTO.md*](./PLAN-CRYPTO.md) and [*PLAN-M6.md*](./PLAN-M6.md).
Add Windows execution evidence for each network and cryptography capability
as it enters the advertised profile.

[I/O completion ports]: https://learn.microsoft.com/en-us/windows/win32/fileio/i-o-completion-ports
[Schannel]: https://learn.microsoft.com/en-us/windows/win32/secauthn/performing-authentication-using-schannel
[CNG]: https://learn.microsoft.com/en-us/windows/win32/seccng/cng-portal


Continuous integration
----------------------

The existing [Windows Node.js and Deno jobs] exercise the compiler's host
code. Add a Windows x64 native job that runs a generated executable on a
standard GitHub-hosted runner with an explicit Windows image label. Keep the
Linux cross-link and PE inspection as separate evidence. Run a small
build-and-execute test on pull requests first. Add the Windows native and
test262 lanes to the required aggregate when Windows joins the supported
execution targets. Track the hosted runner image and minimum supported
Windows version separately.

Measure queue time and test time before choosing shard sizes. Windows jobs
share the standard [GitHub Actions concurrency limit] with the existing
hosted jobs. If Windows CI becomes a recurring bottleneck, evaluate
third-party GitHub Actions runner services such as Avrea, Namespace, or
Blacksmith. Compare queue time, execution time, available concurrency, and
cost using the same tests. Check each service's eligibility for a public
repository owned by a personal GitHub account and its treatment of fork pull
requests at the time of evaluation.

[Windows Node.js and Deno jobs]: ./.github/workflows/main.yaml
[GitHub Actions concurrency limit]: https://docs.github.com/en/actions/reference/limits#job-concurrency-limits-for-github-hosted-runners
