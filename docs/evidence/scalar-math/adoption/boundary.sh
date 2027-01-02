#!/usr/bin/env bash
# Build only the separate Zig observer. Clang keeps the original one.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mkdir "${1:?new output directory}"
cd "$1"
sdk=$(xcrun --show-sdk-path)
xcrun mig -arch arm64 -server exceptions.c -sheader exceptions.h \
    -user /dev/null -header /dev/null "$sdk/usr/include/mach/exc.defs"
sed '
    /^\/\* Set exactly one/i\
#include "boundary.h"
    /state.__bvr\[0\] = addresses/i\
        check(thread_set_state(target, ARM_DEBUG_STATE64,\
            (thread_state_t)&state, ARM_DEBUG_STATE64_COUNT));
    /state.__bcr\[0\] =/a\
        breakpoints(&state);
    /if (bytes > peak) peak = bytes;/a\
        boundary_step(pc, bytes, state);
    /previous_sp = sp;/i\
    if (depth || resume_pc) heap_event(pc, state);
    /if (code\[1\] != 0) {/a\
        if (!depth && pc != addresses[0]) {\
            if ((uint32_t)code[1] != (uint32_t)pc) _exit(124);\
            heap_event(pc, &state);\
            arm(0);\
            memcpy(next, old, sizeof state);\
            *out = size;\
            return KERN_SUCCESS;\
        }
    /target = mach_thread_self();/i\
    setup_boundary();
    /^static void report(void) {/a\
    print_boundary();
' "$here/observe-macos.c" > boundary.c
clang -arch arm64 -O2 -Wall -Werror -I"$here" -c boundary.c -o observe.o

# Check known stack levels, actual tail branch, allocation operands and
# the identity of the object allocated before dispatch entry.
clang -arch arm64 "$here/boundary-test.S" observe.o -o toy
bash "$here/stubs.sh" toy
nm toy | awk '$3 == "_dispatch" {print $1, "dispatch"}' > toy.watch
OBSERVE=toy.watch OSEO_STUBS=toy.stubs DYLD_BIND_AT_LAUNCH=1 \
    ./toy 2> toy.rows
awk '
    $1 == "peak" && $4 == 48 { localpeak++ }
    $1 == "exit" { print $3, $7, $9 }
    END { exit localpeak != 1 }
' toy.watch.paths > toy.exits
diff -u toy.exits - <<'ROWS'
32 dispatch+8 free+0
32 dispatch+14 calloc+0
32 dispatch+18 free+0
48 dispatch+28 calloc+0
32 dispatch+30 free+0
ROWS
awk '
    NR == 1 && $1 == 0 && $2 == "malloc" && $3 == 7 { a=$5 }
    NR == 2 && $1 == 0 && $2 == "realloc" && $3 == a && $4 == 9 { b=$5 }
    NR == 3 && $1 == 1 && $2 == "free" && $3 == b { first++ }
    NR == 4 && $1 == 2 && $2 == "calloc" && $3 == 2 && $4 == 8 { c=$5 }
    NR == 5 && $1 == 3 && $2 == "free" && $3 == c { second++ }
    NR == 6 && $1 == 4 && $2 == "calloc" && $3 == 4 && $4 == 4 { d=$5 }
    NR == 7 && $1 == 5 && $2 == "free" && $3 == d { third++ }
    $1 == "site" && $2 == 1 && $4 == "release+0" { tail++ }
    $0 == "end 7 5 1 1" { complete++ }
    END { exit !(a && b && c && d && first && second && third &&
        tail && complete) }
' toy.watch.heap
