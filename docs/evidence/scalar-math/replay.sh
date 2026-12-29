#!/usr/bin/env bash
# Build both selections, observe each executable three times in both
# collection modes, and apply the resource limits. Usage: replay.sh DIRECTORY
set -euo pipefail
root=docs/evidence/scalar-math
source "$root/env.sh"
out=${1:?}
for build in optimized checked gcc; do
    dir=$out/$build
    mkdir -p "$dir"
    configure "$build"
    for selection in c ts; do
        node "$root/build.ts" "$dir" "$selection" math
    done
    cmp "$dir/c-math.c" "$dir/ts-math.c"
done
pids=()
for build in optimized checked gcc; do
    for selection in c ts; do
        for gc in ordinary forced; do
            for run in 1 2 3; do
                python3 "$root/measure.py" \
                    "$out/$build/$selection-math" "$gc" "$run" &
                pids+=($!)
                if ((${#pids[@]} == 6)); then
                    for pid in "${pids[@]}"; do wait "$pid"; done
                    pids=()
                fi
            done
        done
    done
done
status=0
for build in optimized checked gcc; do
    echo "== $build"
    python3 "$root/compare.py" "$out/$build" || status=1
done
exit "$status"
