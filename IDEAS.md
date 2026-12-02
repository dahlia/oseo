Ideas for Oseo
==============

These ideas are open for exploration. The examples sketch possible
interfaces. Schedules and option names are undecided.


WebAssembly Component Model imports
-----------------------------------

Oseo could let TypeScript import a [WebAssembly component][component-model].
When `oseo build` compiles the source, it could translate the component's
WebAssembly code to native code for the selected target and link it
statically into the executable. A TypeScript program could then call a
library written in another language through its component interface.

How would Oseo map the component's [WebAssembly Interface Types (WIT)][wit]
to TypeScript and supply the host functions the component imports? The core
module work in [*PLAN-WASM.md*](./PLAN-WASM.md) could provide a starting
point for compilation and linking.

[component-model]: https://github.com/WebAssembly/component-model
[wit]: https://github.com/WebAssembly/component-model/blob/main/design/mvp/WIT.md


Explicit type assumptions
-------------------------

A directive such as `// @oseo-ensure-type` could mark selected parameters or
local variables whose declared types the compiler may assume without
checking. For those values it could omit the guards and generic fallback
paths used for specialization. An unexported helper or private method with
a small set of call sites might be a place to try it.

Today [*DESIGN.md*](./DESIGN.md#design-goals) requires type hints to preserve
observable behavior even when they are wrong. What would an explicit
assumption guarantee, and what happens if a caller breaks it?


Build-time feature flags
------------------------

`oseo build` could accept application flags and expose them as compile-time
values through `import.meta.flags`. The following build could keep an
optional data table and set the buffer capacity to 4,096.

~~~~ sh
oseo build -f includeDataTable --flag-number bufferSize=4096 src.ts
~~~~

`import.meta.flags.includeDataTable` and `import.meta.flags.bufferSize`
could be folded to `true` and `4096`. If the table is referenced only from
the enabled branch, a build with the flag disabled could omit it.

One possible spelling uses `-f foo` for `true`, `-F foo` for `false`,
`-f foo=bar` for the string `"bar"`, and `--flag-number foo=1234` for
`1234`. A form such as `--flag-json foo='[1,2,3]'` could supply structured
values. How should an omitted flag behave, and could a flag determine
which modules the build includes?


Desktop app builds
------------------

A command such as `oseo build --gui src.ts` could produce a
[macOS *.app* bundle][apple-bundle] containing the native executable and an
*Info.plist*. On Windows it could select the
[GUI subsystem][windows-subsystem] and a startup path suited to that target,
such as a C runtime entry that calls `wWinMain()`.

Which app metadata and resources should the build take from the project,
and which should it infer from the source entry?

[apple-bundle]: https://developer.apple.com/documentation/bundleresources/placing-content-in-a-bundle
[windows-subsystem]: https://learn.microsoft.com/en-us/cpp/build/reference/subsystem-specify-subsystem
