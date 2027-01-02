#!/usr/bin/env bash
# Build both selections, observe each executable three times in both
# collection modes, and apply the resource limits. Usage: replay.sh DIRECTORY
set -euo pipefail
root=docs/evidence/scalar-math
source "$root/env.sh"
out=${1:?}
cc=gcc
if [[ $(uname) == Darwin ]]; then
    cc=clang
    mkdir -p "$out"
    out=$(cd "$out" && pwd)
    bash "$root/adoption/observer.sh" "$out"
fi
for build in optimized checked "$cc"; do
    dir=$out/$build
    mkdir -p "$dir"
    if [[ $cc == clang ]]; then cp "$out/observe.o" "$dir/"; fi
    configure "$build"
    for program in math mixed; do
        for selection in c ts; do
            node "$root/build.ts" "$dir" "$selection" "$program"
        done
        cmp "$dir/c-$program.c" "$dir/ts-$program.c"
    done
done
pids=()
status=0
for build in optimized checked "$cc"; do
    for name in {c,ts}-{math,mixed}; do
        echo "Observing $build $name"
        for gc in ordinary forced; do
            for run in 1 2 3; do
                python3 "$root/measure.py" \
                    "$out/$build/$name" "$gc" "$run" &
                pids+=($!)
                if ((${#pids[@]} == 6)); then
                    for pid in "${pids[@]}"; do wait "$pid" || status=1; done
                    pids=()
                fi
            done
        done
    done
done
if ((status)); then exit "$status"; fi
for build in optimized checked "$cc"; do
    for program in math mixed; do
        echo "== $build $program"
        python3 "$root/compare.py" "$out/$build" "$program" || status=1
    done
done
exit "$status"
