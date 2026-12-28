#!/usr/bin/env bash
set -euo pipefail
root=docs/evidence/scalar-entry
dir=${1:?}
for gc in ordinary forced; do
    unset OSEO_GC_EVERY_SAFEPOINT
    if [[ $gc = forced ]]; then export OSEO_GC_EVERY_SAFEPOINT=1; fi
    for side in c ts; do
        file="$dir/$side-$gc"
        gdb -nx -q -batch -x "$root/stack.py" "$file" >"$file.trace" 2>&1
        grep -qx complete "$file.trace"
        addr=$(nm "$file" | awk '
            $3 == "oseo_internal_math_builtin_dispatch" { print $1 }')
        test -n "$addr"
        SCALAR_DISPATCH=$addr "$file" >"$file.out" 2>"$file.peaks"
        test "$(wc -l <"$file.out")" = 108
        test "$(grep -c '^edge ' "$file.peaks")" = 122
        awk '$3 == "terminal" { print $2, $4 }' "$file.trace" >"$file.gdb"
        awk '$2 >= 38 && $2 <= 41 { print $2, $4 }' "$file.peaks" |
            cmp - "$file.gdb"
        grep '^edge .* generated_c_' "$file.trace" >"$file.rows"
        cut -d' ' -f1-4 "$file.peaks" >>"$file.rows"
        test "$(wc -l <"$file.rows")" = 176
    done
    cmp "$dir/c-$gc.out" "$dir/ts-$gc.out"
    # A measured regression is an observation. Finish all three pairs.
    diff -u "$dir/c-$gc.rows" "$dir/ts-$gc.rows" || test $? = 1
done
