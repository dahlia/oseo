Replaying the power comparison
==============================

Use the [frozen control](./PROTOCOL.md) at
`5b91ef1cc477c7cf12ad6070ccdcf18a92948f8e` with *stack.py* from this
record on Linux x86-64. The runtime sources at this record are identical.
The following commands run from the repository root in Bash. Use an empty
*artifacts/ffi/* directory. The selection exists only in this scratch
directory. It changes the copy of *runtime\_math.c* staged by the test
composer, leaving every shipped asset alone.

~~~~ sh
mkdir -p artifacts/ffi
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 12m mise run build
cat >artifacts/ffi/c.ts <<'EOF'
import { probe } from "../../docs/evidence/pow-ffi/probe.ts";
await probe(process.argv[2]);
EOF
cat >artifacts/ffi/ts.ts <<'EOF'
import { readFileSync, writeFileSync } from "node:fs";
import { defaultComponents } from "../../packages/cli/src/index.ts";
import { probe } from "../../docs/evidence/pow-ffi/probe.ts";

const url = (name) => new URL(name, import.meta.url);
const entry = url("power.ts");
const declaration = url("power.ffi.d.ts");
writeFileSync(entry, `import { exponentiate } from "./power.ffi.js";
export function power(base, exponent) {
  return exponentiate(+base, +exponent);
}
`);
writeFileSync(declaration, `// @oseo-ffi-version 1
// @oseo-ffi-include "runtime_internal.h"
// @oseo-ffi oseo_internal_number_exponentiate
// @oseo-ffi-abi (double, double) -> double
export function exponentiate(base: number, exponent: number): number;
`);

const original = defaultComponents.runtime.getRuntimeInput();
const assets = original.assets.map((asset) => {
  if (asset.name !== "runtime_math.c") return asset;
  const math = readFileSync(asset.url, "utf8");
  const start = math.indexOf("    double first = 0.0;", math.indexOf(
    "static OseoResult math_call("));
  const last = math.indexOf("    if (operation == OSEO_MATH_IMUL)", start);
  const end = math.indexOf("\n}", last);
  if (start < 0 || last < start || end < last) throw new Error("Math body");
  const selected = math.slice(0, start) + `    if (operation == OSEO_MATH_POW) {
        extern OseoResult oseo_private_entry_power(OseoContext *,
            OseoValue, size_t, const OseoValue *);
        return oseo_private_entry_power(context, oseo_undefined(),
            argument_count, arguments);
    }
` + math.slice(start, last) +
    "    return normal(oseo_number(math_imul(first, second)));" +
    math.slice(end);
  writeFileSync(url(asset.name), selected);
  return { ...asset, url: url(asset.name) };
});
const generatedInputs = [
  {
    kind: "ffi-adapter",
    moduleIndex: 0,
    name: "internal_ffi_0.c",
    url: declaration,
    trustedEntries: [entry.href],
    logicalHeader: "runtime_internal.h",
    header: "runtime_internal.h",
    provider: "runtime_primitive.c",
  },
  {
    kind: "private-ffi-entry",
    name: "power_entry.c",
    url: entry,
    exportName: "power",
    symbol: "oseo_private_entry_power",
  },
];
await probe(process.argv[2], {
  getRuntimeInput: () => ({ ...original, assets, generatedInputs }),
});
EOF
~~~~

Run the C control first. Each invocation of *probe.ts* asserts that
ordinary and forced collection give identical rows for its selection.
Diff the two selections separately. An exit status of 1 from `diff`
means that the two logs differ. GCC also prints its version.

~~~~ sh
cat >artifacts/ffi/run <<'EOF'
#!/bin/bash
set -eu
for mode in "${@:2}"; do
    tag=artifacts/ffi/$1-$mode
    unset OSEO_NATIVE_BUILD_CONFIG OSEO_NATIVE_TOOLCHAIN OSEO_HOST_CC
    if [[ $mode == gcc ]]; then
        export OSEO_NATIVE_TOOLCHAIN=host-cc OSEO_HOST_CC=gcc
    else
        export OSEO_NATIVE_BUILD_CONFIG=$mode
    fi
    systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
        timeout --kill-after=15s 12m \
        mise exec -- node artifacts/ffi/$1.ts "$tag" >"$tag.log" 2>&1
done
EOF
bash artifacts/ffi/run c checked optimized gcc
bash artifacts/ffi/run ts checked optimized gcc
for mode in checked optimized gcc; do
    diff -u artifacts/ffi/{c,ts}-$mode.log
done
~~~~

Use [*stack.py*](./stack.py) with GDB on the saved executables. The
probe compares the stack pointer at instruction boundaries, so it
does not count red-zone accesses without a stack adjustment. Only
the debugger runs disable leak detection to permit tracing. The
first 37 dispatches follow the Math table. The script checks the
44 callback hits and steps through the terminal call on dispatch
38, the second power call. Keep the same collection setting on replay.

~~~~ sh
cat >artifacts/ffi/trace <<'EOF'
#!/bin/bash
set -euo pipefail
for tag in "$@"; do
    for mode in ordinary forced; do
        file=artifacts/ffi/$tag-$mode
        unset OSEO_GC_EVERY_SAFEPOINT
        if [[ $mode == forced ]]; then export OSEO_GC_EVERY_SAFEPOINT=1; fi
        systemd-run --user --scope --quiet \
            -p MemoryMax=8G -p MemorySwapMax=0 \
            timeout --kill-after=15s 12m \
            gdb -q -nx -batch -x docs/evidence/pow-ffi/stack.py "$file" \
            2>&1 | grep -E '^(edge |provider |.*[Ee]rror:)' >"$file.gdb"
        grep '^provider peak' "$file.gdb"
    done
done
EOF
bash artifacts/ffi/trace c-checked c-optimized c-gcc
bash artifacts/ffi/trace ts-checked ts-optimized ts-gcc
~~~~

To inspect the generated source sizes, prepare the same inputs without
linking. The result is specific to these entry and declaration texts.

~~~~ sh
sed '/^await probe(/,$d' artifacts/ffi/ts.ts >artifacts/ffi/inspect.ts
cat >>artifacts/ffi/inspect.ts <<'EOF'
import { prepareNativeRuntime } from "../../packages/cli/src/index.ts";
import { describeTarget } from "../../packages/compiler/src/index.ts";
import { createNodeHost } from "../../packages/host/src/index.ts";
import { nativeToolchain } from "../../tests/native-toolchain.ts";
const prepared = await prepareNativeRuntime(
  createNodeHost(), nativeToolchain, describeTarget("linux-x86_64-gnu"),
  { getRuntimeInput: () => ({ ...original, assets, generatedInputs }) },
);
for (const asset of prepared.assets.filter((a) => a.generated)) {
  console.log(asset.name, Buffer.byteLength(asset.contents));
}
EOF
systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
  timeout --kill-after=15s 12m mise exec -- node artifacts/ffi/inspect.ts
~~~~

Check the host loader on each saved ordinary executable. Look for the
binding of `pow` from that executable to libm in the loader log.

~~~~ sh
for tag in c-checked ts-checked c-optimized ts-optimized c-gcc ts-gcc; do
    file=artifacts/ffi/$tag-ordinary
    systemd-run --user --scope --quiet -p MemoryMax=8G -p MemorySwapMax=0 \
        timeout --kill-after=15s 12m env LD_DEBUG=bindings "$file" \
        >"$file.stdout" 2>"$file.loader"
    grep "binding file .*$tag-ordinary.*symbol .pow'" "$file.loader"
done
~~~~
