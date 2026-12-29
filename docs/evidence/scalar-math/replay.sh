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
    for program in math mixed; do
        for selection in c ts; do
            node "$root/build.ts" "$dir" "$selection" "$program"
        done
        cmp "$dir/c-$program.c" "$dir/ts-$program.c"
    done
done
pids=()
for build in optimized checked gcc; do
    for name in {c,ts}-{math,mixed}; do
        for gc in ordinary forced; do
            for run in 1 2 3; do
                python3 "$root/measure.py" \
                    "$out/$build/$name" "$gc" "$run" &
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
    for program in math mixed; do
        echo "== $build $program"
        python3 "$root/compare.py" "$out/$build" "$program" || status=1
    done
done
exit "$status"
