#!/usr/bin/env bash
# Generate the Mach server, then check both builds against known stack use.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "${1:?output directory}"
sdk=$(xcrun --show-sdk-path)
xcrun mig -arch arm64 -server exceptions.c -sheader exceptions.h \
    -user /dev/null -header /dev/null "$sdk/usr/include/mach/exc.defs"
clang -arch arm64 -O2 -Wall -Werror -I. -c "$here/observe-macos.c" -o observe.o
for kind in normal worse; do
    flags=-UWORSE
    bytes=32 depth=2 peak=96 steps=12
    if [[ $kind == worse ]]; then
        flags=-DWORSE
        bytes=64 depth=3 peak=128 steps=17
    fi
    clang -arch arm64 "$flags" "$here/stack-test.S" observe.o -o toy
    nm toy | awk '$2 == "T" && ($3 == "_dispatch" || $3 == "_callback") {
        print $1, substr($3, 2)
    }' | sort > toy.watch
    OBSERVE=toy.watch ./toy 2> "$kind.rows"
    awk -v bytes="$bytes" -v depth="$depth" -v peak="$peak" -v steps="$steps" '
        BEGIN {
            for (i = 1; i <= 3000; ++i) {
                print i, "callback", bytes, depth
                print i, "peak", peak, steps
            }
        }
    ' | diff -u - "$kind.rows"
done
