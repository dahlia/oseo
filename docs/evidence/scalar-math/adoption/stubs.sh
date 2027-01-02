#!/usr/bin/env bash
# Refuse a different set of allocator imports. The second realpath
# in checked compiler support takes a caller-owned output buffer.
set -euo pipefail
exe=${1:?}
nm -u "$exe" | grep -Ei 'alloc|free|align|strn?dup|realpath' |
    grep -Ev '^(_mach_port_allocate|_realpath\$DARWIN_EXTSN)$' |
    LC_ALL=C sort | diff -u - <(
        printf '%s\n' _calloc _free _malloc _realloc _realpath
    )
otool -Iv "$exe" | awk '
    /^Indirect/ {intext=$0 ~ /__TEXT,__stubs/}
    intext && $3 ~ /^_(malloc|calloc|realloc|free|realpath)$/ {
        print $1, substr($3, 2)
    }' > "$exe.stubs"
test "$(wc -l < "$exe.stubs")" -eq 5
