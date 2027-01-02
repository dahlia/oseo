#!/usr/bin/env bash
# From the repo root, under mise. Build once per selection.
set -euo pipefail
root=docs/evidence/scalar-math
here=$(cd "$(dirname "$0")" && pwd)
source "$root/env.sh"
unset OBSERVE OSEO_STUBS
test "$(uname -sm)" = "Darwin arm64"
case ${2:?choose control or both} in
    control) sides=(c) ;;
    both) sides=(c ts) ;;
    *) exit 2 ;;
esac
(
    cd packages/runtime-c/native
    header=runtime_math_scalar.generated.h
    c=runtime_math.c
    expected=$(cat <<'HASH'
fee4f56df28672f8910a7e99163813162a6feb8919c61c7444ebad58171cd9ee
548b7ec53f8df164ba4038ab47d141ddfcefa8c09c148fa305a5711a7c015452
HASH
    )
    test "$(shasum -a 256 "$header" "$c" | awk '{print $1}')" = "$expected"
)
bash "$here/boundary.sh" "${1:?new output directory}"
out=$(cd "$1" && pwd)
for build in optimized checked clang; do
    configure "$build"
    dir=$out/$build
    mkdir "$dir"
    if [[ $build == clang ]]; then
        bash "$here/observer.sh" "$dir"
    else
        cp "$out/observe.o" "$dir/"
    fi
    for program in mixed math; do
        for side in "${sides[@]}"; do
            node "$root/build.ts" "$dir" "$side" "$program"
            exe=$dir/$side-$program
            cmp "$dir/c-$program.c" "$exe.c"
            if [[ $side == ts ]] && cmp -s "$dir/c-$program" "$exe"; then
                echo "Identical executables for $build $program" >&2
                exit 1
            fi
            if [[ $side == c && $build != clang ]]; then
                # Give process_executable() equal length paths on both sides.
                ln "$exe" "$dir/cc-$program"
                exe=$dir/cc-$program
            fi
            if [[ $build != clang ]]; then
                bash "$here/stubs.sh" "$exe"
            fi
            shasum -a 256 "$exe"
        done
    done
done
