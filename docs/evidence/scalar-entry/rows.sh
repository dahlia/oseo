#!/usr/bin/env bash
# Each row has one dispatch, one event and six control/trial pairs.
set -euo pipefail
dir=$1
rows=()
for build in checked optimized gcc; do
    for gc in ordinary forced; do
        rows+=("$dir/$build/c-$gc.rows" "$dir/$build/ts-$gc.rows")
    done
done
paste "${rows[@]}" | awk '
    NF != 48 { exit 1 }
    {
        name = $3
        sub(/^generated_c_oseo_function_/, "cb", name)
        printf "%d %s", $2, name
        for (i = 1; i <= NF; i += 4) {
            if ($i != "edge" || $(i+1) != $2 || $(i+2) != $3) exit 1
            printf " %d", $(i+3)
        }
        print ""
    }
    END { if (NR != 176) exit 1 }
'
