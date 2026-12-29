#!/usr/bin/env bash
# Run the reviewed test262 entries of the four functions through the ordinary
# gate, which compares each with the checked-in manifest. A shard total equal
# to the size of the subset puts one entry in each shard.
set -euo pipefail
subset=tests/test262/subset.yaml
mapfile -t paths < <(sed -n 's/^  - path: //p' "$subset")
total=${#paths[@]}
passed=0
for index in "${!paths[@]}"; do
    path=${paths[index]}
    [[ $path =~ ^test/built-ins/Math/(clz32|imul|round|sign)/ ]] || continue
    output=$(node tools/test262.ts --shard "$((index + 1))/$total")
    [[ $output == *"tests=1/$total pass=1 "* ]] || {
        printf '%s\n%s\n' "$path" "$output" >&2
        exit 1
    }
    passed=$((passed + 1))
done
echo "passed $passed of the $total reviewed entries"
((passed == 31))
