Oseo changelog
==============

Version 0.2.0
-------------

To be released.

 -  `Math.round()`, `Math.sign()`, `Math.clz32()`, and `Math.imul()` compute
    their results in TypeScript that is generated into the bundled C runtime.
 -  The CLI identifies module files by real path. Links to one file are one
    module, and a query on an import no longer creates another instance.
 -  `run` and `build` report every failure in a module graph, with notes on
    the cause and the importing files.
 -  An invalid or unreadable *package.json* above a source file fails the
    build.
 -  The compiler running on Deno for Windows now accepts absolute paths such as
    `C:\project\entry.ts`. It previously read them as relative paths.
 -  With `--ffi FILE`, a project can use C bindings that an installed package
    declares in the `oseo.ffi` list of its *package.json*. The project must
    approve each binding, and each package that reaches it, in
    *oseo-ffi-approval.json*. The new `oseo build --dump-ffi` lists what an
    approval needs. All of this is experimental and can change in any
    release.
 -  `encodeURI()` and `encodeURIComponent()` use a scan written in
    TypeScript and generated into the bundled C runtime.
 -  Importing `oseo:private/string` from user code reports the missing
    module with `OSEO1001`.
 -  `oseo run` and `oseo build` accept the experimental `--ffi FILE`, which
    lets a root project call C functions through `*.ffi.d.ts` declarations.
    The declaration syntax and the registration file can change in any
    release.


Version 0.1.0
-------------

Released on November 22, 2026.

 -  Oseo's first release compiles a subset of JavaScript and accepts erasable
    TypeScript syntax. It emits C11, and `oseo build` uses Zig to produce a
    native executable that runs without Node.js or Zig.
 -  The standalone CLI includes Node.js and runs on Linux AMD64 (GNU) and
    macOS on Apple Silicon. By default, it downloads and verifies Zig on the
    first native build. You can also install the CLI from npm or use the
    packages from JSR in Deno. See the [installation guide].
 -  Try the numeric demo, line matcher, or small ray tracer. The line matcher
    uses the supported subset of Node.js APIs for program arguments,
    environment variables, and standard input. See the [examples] and
    [supported features].

[installation guide]: https://oseo.dev/using/install
[examples]: https://oseo.dev/using/examples
[supported features]: https://oseo.dev/using/features
