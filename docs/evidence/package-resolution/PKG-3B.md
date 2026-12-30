PKG-3B package resolution fixtures
==================================

[Unit PKG-3B](./WORK-GRAPH.md#step-3-installed-esm-and-first-corpus-checkpoint)
checks the [PKG-3A](./PKG-3A.md) resolver against generated installs, a running
Node.js 24.22.3, and
[ADR 0033](../../adr/0033-installed-package-resolution.md). It changes no
source file, so it changes no behavior of the compiler. The observed compiler
behavior is described under [Observations](#observations).


Fixtures
--------

 -  *trees.ts* lays out one installation as npm does with its hoisted and nested
    strategies and as pnpm does with its linked store. Each tree is written
    below a private temporary directory and removed after the test.
 -  *installation.ts* describes that installation: two versions of two names, a
    scoped package, aliases, and a `plugin` 1.0.0 that finds a different peer
    from each dependent.
 -  *oracle.mjs* runs in a Node.js subprocess and refuses any version but
    24.22.3. A resolve hook passes the written conditions to Node.js's own
    resolver and returns the URL, the format, or the error.
 -  *generators.ts* describes the generated trees. *host-resolver.ts* and
    *node-oracle.ts* reduce both resolvers' results to a file or a failure
    class.
 -  *build.ts* runs the CLI with `--dump-mir`, which needs no C compiler, and
    keeps the trace. It is also the program that both compiler hosts run for
    the cross-process comparison.

Node.js caches a resolution by specifier, parent, and import attributes, and
leaves the conditions out of the key. The oracle therefore adds a unique
attribute to every request. Without it, a second condition set gets the first
set's answer.

A one-time comparison installed the same packages from a local registry with
npm 11.19.1 (`--install-strategy=hoisted` and `nested`) and pnpm 12.26.0. The
three layouts matched the generated trees in every path and link, apart from
lockfiles and the installers' own state files. The first version of the builders
failed this comparison twice. npm decides by name and version and ignores
peers, so its hoisted layout has one `plugin`, not two. pnpm also links aliases
into *.pnpm/node\_modules*.


Generated comparison
--------------------

The
[property suite](../../../packages/host/tests/package-resolution.property.test.ts)
runs under both hosts and has the seed block `0x6000a300` to `0x6000a3ff`.

| Domain         | Seed         | Cases | Contents                                                                                |
| -------------- | ------------ | ----- | --------------------------------------------------------------------------------------- |
| `exports` maps | `0x6000a300` | 300   | exact and pattern keys, nested conditions, arrays, invalid targets, extra conditions    |
| `imports` maps | `0x6000a301` | 300   | the same targets, external packages, and the declaring package itself                   |
| Installs       | `0x6000a302` | 150   | nested and linked copies, legacy entries, missing manifests, `type`, and self-reference |

Every request must give the same real file or the same failure class, and a
selected file must have the format that the ADR gives it. A selected CommonJS
file or native addon must also be refused with its own finding, and any other
selected file must be admitted. The classes join errors that differ only in
name. A malformed specifier and a malformed target are one class, for example,
because Node.js can blame either for a target.

These inputs are outside the domain, because the two resolvers differ on them
by decision or because Node.js contradicts itself. The integration tests ask
both resolvers about each of them except the empty string:

 -  the conditions that Node.js always activates;
 -  package names that Node.js reserves for its own modules;
 -  a directory named *node\_modules* directly below another one;
 -  a real target outside its package or below its nested *node\_modules/*;
 -  requests and legacy `main` fields that end in a slash;
 -  `exports` that is a number or a boolean;
 -  an empty string as an external target; and
 -  a dot or *node\_modules* segment that a pattern in `imports` passes to a
    package with `exports`.

The last exclusion is narrow. It drops two of the fifteen requests, and only
when the generated map contains `dep/f/*`, the one target that passes a capture
to a package with `exports`. There, Oseo refuses the subpath before it opens the
package and Node.js may find an invalid target first. With any other target the
two requests stay in the domain. If Node.js refuses one, Oseo must refuse it
too, but the class may differ, because Node.js checks the segment only when a
pattern substitutes it.

A one-time run of the same generators with four other seeds compared 312,000
`exports` requests, 351,968 `imports` requests, and 1,802,772 install requests
at `1c25656ba`, which contains PKG-3A's final code. None disagreed.


Defects found
-------------

The first run found four defects in *packages/host/src/package-target.ts*. The
coordinator confirmed all four, and PKG-3A fixed them. No expectation for these
cases changed.

| Manifest                                                         | Node.js 24.22.3    | Resolver before the fix |
| ---------------------------------------------------------------- | ------------------ | ----------------------- |
| `"exports": "./lib\\a.js"`                                       | selects *lib/a.js* | invalid target          |
| `"exports": ["./lib%2fa.js", "./b.mjs"]`                         | ends the request   | selected *b.mjs*        |
| `"imports": {"#x": [".hidden", "./b.mjs"]}`                      | ends the request   | selected *b.mjs*        |
| `"imports": {"#x/*": ["./lib/*", "q/a.js"]}`, asked as `#x/../a` | ends the request   | selected *a.js* of `q`  |

In the last three, only an invalid package target may continue to the next array
entry. An encoded separator, a malformed package name, and an invalid wildcard
substitution are other errors.

One other expectation did change. The first version of the differences test took
the class of `"exports": false` from the resolver, which then reported an
invalid target. The same fix made it `not-exported`, which is what Node.js's
published algorithm gives, and the test now expects that.


Observations
------------

### A linked workspace without a manifest

Whether this project builds depends on which import comes first:

~~~~ sh
mkdir -p app/packages/lib app/node_modules
cd app
echo '{"name":"app","type":"module"}' > package.json
echo 'export {};' > packages/lib/entry.mjs
ln -s ../packages/lib node_modules/lib
printf 'import "lib/entry.mjs";\nimport "./packages/lib/entry.mjs";\n' > a.mjs
printf 'import "./packages/lib/entry.mjs";\nimport "lib/entry.mjs";\n' > b.mjs
oseo build --dump-mir a.mjs
oseo build --dump-mir b.mjs
~~~~

The build of *a.mjs* succeeds. The build of *b.mjs* fails with the finding
`conflicting-package`. By path, the scope of *entry.mjs* is the project's
manifest. By name, the file is in an installed package without a scope. In the
first build, the package is identified before the path is resolved, so the file
has one view. In the second, the path has already been resolved with the other
view. The
[work graph](./WORK-GRAPH.md#step-3-installed-esm-and-first-corpus-checkpoint)
permits this, because it asks for consistent facts or a failed graph. Giving
the workspace a *package.json* makes both orders build.

### Late assignment with real packages

[PKG-2C](./PKG-2C.md#open-work) left this check to step 3. The tests build each
workspace in three orders. Two entries request it by path and by name, one in
each order. All requests of a module resolve before the first target is visited,
so both entries establish the package before the workspace's own requests. A
third entry requests the workspace by path and then a module that requests it by
name. There, the workspace's own requests resolve before its package is known.

A workspace with its own manifest gives the same modules, scopes, formats, and
targets in every order, including its `imports`, a self-reference, and a
dependency of its own. Its manifest is the nearest one either way, so the
earlier lookups are already right. When the two views do conflict, every order
fails: a *.js* file without a package `type`, which is a module by path and
CommonJS by name, and an alias that only the project's manifest defines. In the
third order, both fail with `conflicting-package`.

Builds also fail when the project requests a linked package by its own name and
a file of the same package through a second linked package that contains it.
PKG-3A's commit `1c9999b16` made that build fail when the request for the inner
package comes first.

### Differences from Node.js

The test of documented differences asks both resolvers, so it also fails if
Node.js stops differing. Four entries are not in the ADR's own examples:

 -  Node.js calls every missing path that ends in a slash a directory, because
    it tests the last character of the path instead of the path. Oseo reports a
    missing file. On Windows such a path ends in a backslash, for which Node.js
    does not look, so the test expects a missing file from both there.
 -  For the legacy `main` value `lib/` beside *lib.js*, Node.js finds the file
    and then opens *lib/.js*, which fails. Oseo continues to the package's
    index.
 -  Node.js ignores `exports` that is a number or a boolean. The ADR permits the
    legacy fallback only when the field is absent or null, so Oseo reports
    `not-exported`, as [Node.js's published algorithm][algorithm] does. As an
    external target in an `imports` array, such a package ends the request.
 -  The ADR checks a subpath before the package is opened, and that error ends
    the request. For the `imports` array
    `["dep/node_modules/a.js", "./b.mjs"]`, Node.js opens `dep` first. If the
    matched target there is invalid, it goes on to *b.mjs*, and Oseo does not.

[algorithm]: https://github.com/nodejs/node/blob/v24.22.3/doc/api/esm.md#resolution-algorithm-specification


FFI
---

An installed package reaches no binding and no private runtime module. The test
tries eleven routes: relative paths, `file:` URLs, a link back to the project,
`imports` aliases, trusted modules of the project, a declaration in the package
itself, and private module names. The project still reaches its binding while
the package is in the graph. This unit adds no runtime input, so adapter bytes
and archive keys cannot change.


Evidence and replay
-------------------

~~~~ sh
mise run build
set -- tests/package-resolution.test.ts \
  packages/host/tests/package-resolution.property.test.ts
mise exec -- node --test "$@"
mise exec -- deno test -A "$@"
mise run check
mise run docs:build
~~~~

A failing property prints a seed and a path. Set `OSEO_PROPERTY_SEED` and
`OSEO_PROPERTY_PATH` to those values to replay it.

DeepSeek Flash reviewed two rounds and Codex seven. Their 18 findings were
confirmed and fixed. Most concerned tests that could pass with a wrong resolver
or depended on directories above the temporary one. Claude Code then read the
whole change, including the last fix, ran the tests, and had no findings.


Open work
---------

 -  Nothing ran on macOS or Windows. Both have ordinary gates configured to run
    these files. Windows needs permission to create links. Some generated maps
    select a path with a literal `*`, which Windows refuses as a name. The
    package index has to see that as a missing file there under both hosts.
 -  The Node.js shard weights are provisional. They scale the largest of three
    local runs on a busy machine, 1.42 seconds for the integration file and 6.07
    seconds for the property file, by the ratios in *tools/node-shard-costs.ts*.
    The integration file has since gained three builds. A second measurement
    ran at more than twice the load and is no better guide: 2.71 and 17.9
    seconds, with the property file almost unchanged. CI has to confirm both
    weights.
 -  The full `mise run test`, test262, and extended property gates are left to
    the coordinator.
 -  The audited negative corpus is left to step 4. This unit covers one early
    case, a CommonJS dependency with the shape of the one that `markdown-it`
    15.0.3 has.
 -  Literal `import()` was checked up to the trace, where it stays a discovery
    edge. The rung 1a unit owns native execution with packages.
