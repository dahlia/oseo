Oseo command-line guide
=======================

Run the CLI
-----------

After [installing Oseo](./install.md), run `oseo --help` to list commands
and options. See [supported features](./features.md) for the measured
language profile and current limits.

Native compilation uses Zig's C toolchain. By default, the CLI downloads
and verifies the pinned Zig release on first use, then reuses the user
cache without accessing the network. The download requires `tar` with XZ
support. To use an existing Zig installation, pass `--zig PATH` to
`oseo build` or `oseo run`. Help, version, completion, and text-only output
do not download Zig.

[Calling C functions](./ffi.md) is experimental. Pass `--ffi FILE` to
`oseo run` or `oseo build` to register the functions that the project can call.
`oseo build --dump-ffi` lists the bindings from installed packages that a build
would use, for review.


Command syntax
--------------

~~~~ text
oseo [RUN_OPTIONS] SOURCE [-- ARGS...]
oseo run [RUN_OPTIONS] SOURCE [-- ARGS...]
oseo build [BUILD_OPTIONS] SOURCE
oseo help [COMMAND...]
oseo completion SHELL
oseo --completion SHELL
oseo --help
oseo --version
~~~~

`SOURCE` is the path of one JavaScript or TypeScript script or module entry.
The source must be a file; `-` does not select standard input. A running
program can read its standard input through `readFileSync(0)` from
`node:fs`.
Options may appear before or after the source path. `run` compiles and
executes a temporary program; the root shortcut uses the same workflow.
`build` retains an executable without starting it.

If you [built from a checkout], replace `oseo` with `mise run oseo`. Use
`-- --` before program arguments: mise consumes the first `--`, and the
second reaches `oseo`. For example:

~~~~ sh
mise run oseo run examples/ray-tracer.ts -- -- 1 1
~~~~

Command names (`run`, `build`, `help`, and `completion`) are reserved in the
shortcut form before `--`, even after a run option. Use `./build`,
`run build`, or `-- build` for a source named
*build*. For example, `oseo --module -- build` treats *build* as the module
source.

Use `oseo help build` or `oseo build --help` for build options. Generate a
shell completion script with `oseo completion bash` (or
`oseo --completion bash`). See `oseo completion --help` for usage.

| Option                       | Behavior                                     |
| ---------------------------- | -------------------------------------------- |
| `--dump-mir`                 | Print Oseo's textual MIR without compiling C |
| `--emit-c`                   | Print the generated C11 translation unit     |
| `--dump-ffi`                 | List package bindings (experimental)         |
| `--ffi FILE`                 | Register C bindings (experimental)           |
| `-o PATH`, `--output PATH`   | Retain a native executable at PATH           |
| `--build-config CONFIG`      | Select checked or optimized native output    |
| `--module`                   | Compile the source as an ECMAScript module   |
| `--script SCRIPT`            | Evaluate a Script before the module entry    |
| `--no-specialization`        | Compile only the generic native path         |
| `--no-runtime-archive-reuse` | Rebuild the C runtime archive for this build |
| `--target TARGET`            | Select an explicit native target             |
| `--zig PATH`                 | Use the given Zig executable                 |
| `--help`                     | Print help generated from the CLI grammar    |
| `--version`                  | Print the lockstep Oseo package version      |

`--dump-mir`, `--emit-c`, and `--dump-ffi` belong to `build` and are mutually
exclusive. Text modes reject `--output`, `--target`, `--build-config`, `--zig`,
and `--no-runtime-archive-reuse`, except that `--dump-ffi` accepts `--target`.

`--build-config checked|optimized` selects the native configuration. `run`
defaults to `checked`; `build` defaults to `optimized`. Unknown options,
duplicate options, a missing source path, and extra positional arguments are
rejected before Oseo reads or compiles the source file.

The `checked` configuration keeps the target's sanitizer requests.
`--build-config optimized` compiles generated C and the runtime with `-O2` and
disables sanitizers. Both configurations disable floating-point contraction and
preserve JavaScript behavior. The MIR and C text modes reject `--build-config`
because their output is configuration-neutral. Runtime archives and harness
objects have separate cache identities for each configuration.
[ADR 0036] defines the
compiler options and verification gates.

[built from a checkout]: ./install.md#build-from-a-checkout
[ADR 0036]: ../adr/0036-optimized-native-build-configuration.md


Retain a native executable
--------------------------

~~~~ sh
oseo build src/hello.ts
oseo build src/hello.ts -o artifacts/hello
oseo build src/hello.ts --target linux-aarch64-musl
~~~~

The default destination is *./hello* in the caller's working directory.
An explicit target appends its ID, as in *./hello-linux-aarch64-musl*.
`--output PATH` (or `-o PATH`) selects another destination. Its parent must
already exist. Successful builds print nothing and never start the artifact.

An existing destination must be a regular ELF or Mach-O file. Directories,
symlinks, other files, and any source in the build graph are refused with
`OSEO3001`. There is no force option. The destination is inspected before
native compilation and again at publication; an intervening replacement is
refused by device and inode.

Publication copies unchanged linker bytes and permissions into a sibling
file, then links or renames it into place. Failures before publication leave
the previous destination unchanged and remove the sibling file; cleanup
failures are reported after the original failure. Filesystems without hard
links use the fallback and race boundary recorded in
[ADR 0037]. Publication is atomic
for readers but does not promise crash durability.

[ADR 0037]: ../adr/0037-retained-native-executables.md


Preview demos from a checkout
-----------------------------

After [building the CLI from a checkout][built from a checkout], run these
commands from the repository root on Linux AMD64 or macOS AArch64.
`oseo build` uses the optimized configuration by default. Use `--zig` to
select the Zig installed by mise and `-o` to save each executable in
*artifacts/preview/*.

~~~~ sh
(
  set -e
  mkdir -p artifacts/preview
  zig_path=$(mise which zig)
  mise run oseo build examples/ray-tracer.ts \
    --zig "$zig_path" -o artifacts/preview/ray-tracer
  ./artifacts/preview/ray-tracer 32 24 > artifacts/preview/image.ppm

  mise run oseo build examples/line-match.ts \
    --zig "$zig_path" -o artifacts/preview/line-match
  printf '서울\n도쿄\n' |
    DEMO_LABEL=travel ./artifacts/preview/line-match '도쿄'

  for demo in numeric-hinted numeric-unhinted numeric-wrong-hints; do
    mise run oseo build "examples/$demo.ts" \
      --zig "$zig_path" -o "artifacts/preview/$demo"
    "./artifacts/preview/$demo" 2 < examples/inputs/numeric-edges.json
  done
)
~~~~

The ray tracer writes a PPM image. The line matcher prints one JSON object
with the matching input line, and all three numeric variants print the same
JSON result. See the sample inputs, expected results, and test commands in
the [preview demos README](../../examples/README.md).


Compile and run a script
------------------------

Save this program as *add.ts*:

~~~~ ts
function add(left: number, right: number) {
  return left + right;
}

console.log(add(20, 22));
~~~~

Run it with no output-mode option:

~~~~ sh
oseo add.ts
~~~~

The command compiles the script and the Oseo C runtime in a temporary
directory, links a native executable, and runs it. The example prints:

~~~~ text
42
~~~~

Oseo forwards the native program's standard output, standard error, and exit
status. It removes the temporary directory whether the run succeeds or fails.

Native builds through `oseo run` and `oseo build` reuse a host-cached C
runtime archive when the host and toolchain support it. Use
`--no-runtime-archive-reuse` to rebuild the archive deliberately, such as when
investigating a suspected stale cache:

~~~~ sh
oseo --no-runtime-archive-reuse add.ts
~~~~

`--dump-mir` and `--emit-c` reject the option because they stop before
native compilation.

Native execution selects `linux-x86_64-gnu` on Linux AMD64 and
`macos-aarch64` on macOS AArch64. The default checked configuration requests
address and undefined-behavior sanitization. `linux-aarch64-musl` remains a
compile-link and inspection target accepted by `build`, not an execution target
on either primary host.

These names are stable Oseo target IDs in operating-system, architecture, and
optional ABI order. They are not Zig target strings. Every Zig request names
the target explicitly. The Zig adapter maps them to its architecture-first
spelling when it creates a compiler request.

Use `--target` to state the execution target explicitly:

~~~~ sh
oseo --target macos-aarch64 add.ts
~~~~

The target must match the normalized execution host. Unknown hosts and
mismatched pairs fail with `OSEO3001` before the toolchain starts. `--dump-mir`
and `--emit-c` are target-neutral and reject `--target` rather than changing or
silently ignoring it.


Inspect MIR
-----------

Use `--dump-mir` to inspect the Oseo-owned middle-level intermediate
representation:

~~~~ sh
oseo build --dump-mir add.ts
~~~~

The output records the specialization policy, basic blocks, values,
safepoints, and control-flow successors. For the eligible function in the
example, enabled mode includes `guard-smi`, `add-smi-checked`, a generic
addition block, and a join block.

MIR output is deterministic for the same source and compiler version. It is a
debugging and testing format, not a stable interchange format between Oseo
versions.


Emit C11
--------

Use `--emit-c` to print the generated C translation unit:

~~~~ sh
oseo build --emit-c add.ts
~~~~

Redirect the output when a separate file is more convenient:

~~~~ sh
oseo build --emit-c add.ts > generated.c
~~~~

The generated unit calls private functions supplied by Oseo's C runtime. It is
not a standalone C program and is primarily intended for backend inspection,
tests, and toolchain debugging.


Disable specialization
----------------------

Specialization is enabled by default. The current specialized path applies
only to a narrow two-parameter addition function whose parameters both have
compatible `number` hints. Every assumption is checked at run time, and a
failed guard enters the compiled generic addition block.

Use `--no-specialization` to select the generic graph explicitly:

~~~~ sh
oseo --no-specialization add.ts
oseo build --no-specialization --dump-mir add.ts
oseo build --no-specialization --emit-c add.ts
~~~~

The option may change MIR, generated C, and native code shape. It must not
change source acceptance, output, errors, side-effect order, or other
JavaScript-visible behavior. The detailed optimization contract is recorded in
[*specialization-m2.md*][specialization].

[specialization]: https://github.com/dahlia/oseo/blob/main/docs/specialization-m2.md


Module entries
--------------

The CLI compiles one script or one closed module graph. A source is treated
as a module when its path ends in *.mjs* or *.mts*, when it contains module
declarations, or when `--module` is passed. Use `--module` when a *.js*
module entry has no import or export declaration, such as a module whose
only module-specific syntax is top-level `await`; goal-symbol sniffing
cannot distinguish every such source from a script.

Relative `./` and `../` imports resolve against the real path of the importing
file, after symbolic links are followed. Local absolute `file:` URLs also
resolve. File module identity uses the real path, so symlink aliases, queries,
and fragments share one instance. A manifest consulted during resolution must
be readable and valid if present.

Install dependencies in *node\_modules/* with your package manager. For a
bare name such as `cookie` or `@scope/name/subpath`, Oseo looks for the
nearest package from the importer's real directory. It reads `exports`,
including subpaths, and resolves a package's self-references and `#` imports
through its own manifest. With absent or null `exports`, the resolver tries
legacy `main` and index entries for a root import and an exact file for a
deep import. A blocked or missing target in the nearest package fails at
that package.

The active conditions are `oseo` and `import`, and `default` always matches.
The order in the manifest controls selection. Pass `--conditions NAME` on
`oseo run` or `oseo build` to activate another condition. Repeat the flag to
add more conditions. `types` is reserved for declaration consumers, so the
CLI rejects it as a condition for executable source.

Installed *.mjs* files are ESM. Installed *.js* files require
`"type": "module"` in the nearest package scope to be treated as ESM.
An installed CommonJS file, a `require`-only export, or a native addon produces
a build diagnostic. Package diagnostics include selection and importer notes
when those facts are available. See the [rung 1a cases][package-rung-1a] for
the exact package versions and operations exercised so far.

`import()` with one string literal argument resolves during the build, in a
module and in a script entry alike; a script resolves it against its own
path. Each target and its closure join the executable and evaluate on their
first request. A target that cannot be resolved, loaded, parsed, or linked
fails the build. Every other `import()` form is rejected.

`--script SCRIPT` evaluates one Script in the same realm before the module
graph links, as a test harness runs before a module test. Its `var`,
function, and lexical declarations form the global environment of every
module in the graph, including imported ones; a module's own declarations
and imports hide them. The option applies only to a module entry, and a
script entry is rejected with a diagnostic.

[package-rung-1a]: ../evidence/package-resolution/PKG-3C.md


Source-language limits
----------------------

TypeScript annotations and JSDoc types are optimization hints. Oseo does not
run the TypeScript type checker. See [supported features](./features.md)
for the scope of the ECMAScript 2026 measurement and the host API boundaries.


Output and diagnostics
----------------------

Successful `--dump-mir` and `--emit-c` commands write their result to standard
output and exit with status `0`. `--help` and `--version` also use standard
output and status `0`. Command-line parse errors and Oseo diagnostics use
standard error and status `1`.

The default execution mode returns the native program's exit status. Its
ordinary output is not mixed with Oseo diagnostics.

Source and host diagnostics begin with this form:

~~~~ text
<sourceId>:<line>:<column>: error[<code>]: <message>
~~~~

A build of a module graph reports every failure it found. Indented lines that
start with `note:` can follow a diagnostic. They classify the failure and list
the imports that led to it.

The current diagnostic classes are:

| Code       | Meaning                                              |
| ---------- | ---------------------------------------------------- |
| `OSEO0001` | The bootstrap parser could not parse the source      |
| `OSEO1001` | Valid syntax is outside the current language profile |
| `OSEO2001` | Execution crossed a defined runtime boundary         |
| `OSEO3001` | The host could not provide a required capability     |
| `OSEO3002` | Root-project FFI registration or use was refused     |

An unreadable source file, a toolchain process that cannot start, or a failed
native host workflow produces `OSEO3001`. Oseo reports an owned diagnostic
instead of exposing a parser exception, host stack trace, or native toolchain
stack.


Troubleshooting
---------------

If the command reports that the source file could not be read, check the path
and file permissions. The CLI resolves the path in the calling process's
current working directory.

If automatic Zig setup fails, check your network connection and whether
`tar` supports XZ. To use an existing installation, check `zig version`
and pass `--zig PATH`. In a repository checkout, `mise install` installs
the pinned tools. You can still use `--dump-mir` or `--emit-c` to inspect
compiler output without Zig.

If Oseo reports `OSEO1001`, compare the source form with the
[supported features](./features.md). A *.ts* filename does not imply
that Oseo accepts the full TypeScript language or performs type checking.

Run `oseo --help` when scripting the command. Its usage and option descriptions
come from the same grammar that parses each invocation.


Program input and exit status
-----------------------------

The initial realm exposes `process.argv`, `process.env`, `process.exitCode`,
`process.exit()`, `process.stdout.write()`, and `process.stderr.write()`.
`process.argv.slice(2)` contains the program's user arguments. Element 0 is the
executable's absolute path; element 1 is its path as invoked, following Node.js
single executable applications. `process.env` is an ordinary snapshot:
assigning a value stores that value without converting it to a string, unlike
Node.js.

`node:process` exports the process object as its default and `argv`, `env`,
`exit`, `stdout`, and `stderr` as named exports. `node:fs` exports
`readFileSync`, also available on its default object. It accepts file
descriptor 0 and returns a `Uint8Array` when no encoding is given, or text when
the encoding is `"utf8"` or `"utf-8"`. Text preserves a leading BOM and
replaces invalid UTF-8. After EOF, repeated reads return an empty `Uint8Array`
or an empty string, depending on the encoding.

Stream writes accept a string or a `Uint8Array`, run synchronously, and
return `true`. String writes use UTF-8 and replace lone surrogates.
Normal completion waits for scheduled work and uses `process.exitCode`
modulo 256, or 0 when it is unset. `process.exit()` flushes output and ends
immediately without running a `finally` block or pending jobs. Uncaught
exceptions, unhandled rejections, and runtime diagnostics give exit status 1.
[ADR 0038] records the validation rules, unsupported forms, and deviations from
Node.js and Deno.

The executable inherits stdin, stdout and stderr for the user program. The
native process owns those descriptors, including closed-pipe behavior, and
the CLI does not capture or print its output again. Library calls capture
output by default; `inheritOutput` selects inherited stdout and stderr and
returns empty output strings. Combining inherited stdin with explicit
`input`, or inherited output with `captureBytes`, throws a `TypeError`.

[ADR 0038]: ../adr/0038-process-input-and-exit-subset.md
