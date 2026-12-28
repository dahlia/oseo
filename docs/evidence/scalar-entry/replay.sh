#!/usr/bin/env bash
# Use a new output directory under the caller's private TMPDIR.
set -euo pipefail
root=docs/evidence/scalar-entry
out=$(mktemp -d "${TMPDIR:?}/scalar-replay.XXXXXXXX")
echo "$out"
for build in checked optimized gcc; do
    dir=$out/$build
    mkdir "$dir"
    unset OSEO_NATIVE_BUILD_CONFIG OSEO_NATIVE_TOOLCHAIN OSEO_HOST_CC
    if [[ $build = gcc ]]; then
        export OSEO_NATIVE_TOOLCHAIN=host-cc OSEO_HOST_CC=gcc
    else
        export OSEO_NATIVE_BUILD_CONFIG=$build
    fi
    for side in c ts; do
        unset OSEO_GC_EVERY_SAFEPOINT
        mise exec -- node "$root/probe.ts" "$dir" "$side" >"$dir/$side.log"
    done
    cmp "$dir/c.c" "$dir/ts.c"
    cmp "$dir/c.log" "$dir/ts.log"
    bash "$root/measure.sh" "$dir"
done
bash "$root/rows.sh" "$out" >"$out/stack.txt"
diff -u "$root/stack.txt" "$out/stack.txt"
