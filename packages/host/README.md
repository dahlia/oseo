@oseo/host
==========

`@oseo/host` supplies the [Oseo compiler] with filesystem, temporary-directory,
and subprocess operations on Node.js and Deno. Use `createNodeHost()` on
Node.js or `createDenoHost()` on Deno. If you use only the Oseo CLI, you do
not need to install this adapter separately.

Install with `npm install @oseo/host` or `deno add jsr:@oseo/host`, then
import from `@oseo/host`.

[Oseo compiler]: https://github.com/dahlia/oseo/tree/main/packages/compiler


Load a module graph
-------------------

Use `createFileModuleResolution()` to load a file entry point and follow
relative imports, local absolute file URLs, and installed ESM packages. The
resolver uses the nearest installed package directory and follows its
`exports`, `imports`, and package-scope rules. It identifies each module by
the real path of its file, so two links to the same file share one module.
Create a new `createPackageIndex()` for each build because an index keeps
what it first observed. `extraConditions` can activate additional executable
conditions alongside `oseo` and `import`. `default` always matches and
`types` is rejected. Paths ending in `.json` are JSON modules. The compiler
checks their import attributes and contents.

Add `@oseo/compiler` and `@oseo/parser-babel` to your project to run this
example. Save it as *inspect.mjs* beside the *main.js* you want to load.
On Deno, grant read access to the source files.

~~~~ js
import { buildModuleGraph } from "@oseo/compiler";
import {
  createFileModuleResolution,
  createPackageIndex,
} from "@oseo/host";
import { babelModuleFrontend } from "@oseo/parser-babel";

const files = createFileModuleResolution(createPackageIndex());
const entry = await files.resolveEntry(
  new URL("./main.js", import.meta.url).href,
);
if (entry.canonicalId === undefined) {
  throw new Error(JSON.stringify(entry.diagnostics));
}
const { diagnostics, graph, trace } = await buildModuleGraph(
  babelModuleFrontend,
  files.loader,
  files.resolver,
  entry.canonicalId,
  { root: { observation: entry.observation } },
);

if (graph === undefined) {
  throw new Error(JSON.stringify(diagnostics));
}
console.log(`Loaded ${graph.modules.length} modules`);
console.log(trace.packages);
~~~~

`createFileModuleLoader()` and `fileModuleResolver` compare URLs and read
through a compiler host. Use them when the host supplies its own text or the
URLs name no file. `readsLocalFiles()` tells whether a host reads the files that
an index would.


Native builds
-------------

The adapters report normalized operating-system and architecture names
so callers can check whether a native target can run on the current host.
The optional persistent cache uses `XDG_CACHE_HOME` or *~/.cache* on Linux
and *~/Library/Caches* on macOS. Oseo does not prune cached archives. If you
remove them, the next native build recreates the archives it needs.

On Node.js, use `createNodeHost({ delegateSpawns: true })` to run subprocesses
through a reusable helper. Call `await host.close()` to drain accepted
requests and shut down the helper.


Publish an executable
---------------------

To retain a linked executable, use `createExecutablePublisher()` on either
host. Call `inspect(destination, protectedPaths)` before building, with the
entry source and graph sources in `protectedPaths`. Pass the returned
destination record to `publish(linkedPath, inspectedDestination)` after a
successful link. Publication stages the file beside its destination so
readers do not see partial bytes; it does not guarantee crash durability.
See the [publication contract] and the [host implementation notes].

[publication contract]: https://github.com/dahlia/oseo/blob/main/docs/adr/0037-retained-native-executables.md
[host implementation notes]: https://github.com/dahlia/oseo/blob/main/docs/development/package-host.md
