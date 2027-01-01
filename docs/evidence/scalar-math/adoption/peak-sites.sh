#!/usr/bin/env bash
# Build a separate observer for C controls only. Leave the original intact.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:?output directory}
# Require a fresh directory so the diagnostic cannot replace a scored
# observe.o or reuse any watch files.
mkdir "$out"
out=$(cd "$out" && pwd)
sed '
    /^static atomic_int count;$/a\
#include "peak-sites.h"
    /if (bytes > peak) peak = bytes;/a\
        trace_peak(pc, bytes, state);
    /target = mach_thread_self();/i\
    locate_image();
    /^static void report(void) {/a\
    print_sites();
' "$here/observe-macos.c" > "$out/observe-sites.c"
cd "$out"
sdk=$(xcrun --show-sdk-path)
xcrun mig -arch arm64 -server exceptions.c -sheader exceptions.h \
    -user /dev/null -header /dev/null "$sdk/usr/include/mach/exc.defs"
clang -arch arm64 -O2 -Wall -Werror -I"$here" -c observe-sites.c -o observe.o

# A few dispatches suffice here. The original fixture exceeds the
# diagnostic buffer, which holds one run of the longer Math program.
sed 's/\.rept 3000/.rept 3/' "$here/stack-test.S" > test-sites.S
for variant in normal worse; do
    flags=-UWORSE
    bytes=96 chain='32 0'
    if [[ $variant == worse ]]; then
        flags=-DWORSE
        bytes=128 chain='64 32 0'
    fi
    clang -arch arm64 "$flags" test-sites.S observe.o -o test-sites
    watch=$variant.watch
    nm test-sites | awk '$2 == "T" && $3 == "_dispatch" {
        print $1, substr($3, 2)
    }' > "$watch"
    OBSERVE=$watch ./test-sites 2> "$variant.rows"
    awk -v bytes="$bytes" -v chain="$chain" '
        BEGIN {
            n = split(chain, links)
            for (i = 1; i <= 3; ++i) {
                print "peak", i, bytes, bytes, "callback+0"
                for (j = 1; j <= n; ++j) print "return", i, links[j]
            }
        }
    ' | diff -u - <(awk '
        $1 == "peak" { print $1, $2, $3, $4, $6; next }
        { print $1, $2, $3 }
    ' "$watch.paths")
done

# The last local instruction can belong to a stub. The saved return
# address still identifies the call site in the dispatcher.
cat > crossing.S <<'ASM'
.text
.globl _main, _dispatch
.p2align 2
_main:
    stp x29, x30, [sp, #-16]!
    bl _dispatch
    ldp x29, x30, [sp], #16
    mov w0, #0
    ret
_dispatch:
    stp x29, x30, [sp, #-16]!
    mov x0, #2
    mov x1, #8
    bl _calloc
    bl _free
    ldp x29, x30, [sp], #16
    ret
ASM
clang -arch arm64 crossing.S observe.o -o crossing
nm crossing | awk '$2 == "T" && $3 == "_dispatch" {
    print $1, substr($3, 2)
}' > crossing.watch
DYLD_BIND_AT_LAUNCH=1 OBSERVE=crossing.watch ./crossing 2> crossing.rows
awk '
    $1 == "exit" && $3 == 16 && $7 == "dispatch+10" &&
        $9 == "calloc+0" && $10 == 2 && $11 == 8 { found++ }
    END { exit found != 1 }
' crossing.watch.paths
