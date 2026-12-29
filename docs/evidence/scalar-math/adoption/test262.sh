#!/usr/bin/env bash
# Run the reviewed test262 entries of the four functions through the ordinary
# gate, which compares each with the checked-in manifest. A shard total equal
# to the size of the subset puts one entry in each shard.
set -euo pipefail
list=$(node --input-type=module -e '
import { readFileSync } from "node:fs";
import { parseReviewedSubset } from "./tools/test262.ts";
const text = readFileSync("tests/test262/subset.yaml", "utf8");
const { tests } = parseReviewedSubset(text);
const unit = /^test\/built-ins\/Math\/(?:clz32|imul|round|sign)\//u;
tests.forEach(({ path }, index) => {
  if (unit.test(path)) console.log(`${index + 1}/${tests.length} ${path}`);
});')
passed=0
while read -r shard path; do
    output=$(node tools/test262.ts --shard "$shard")
    [[ $output == *"tests=1/${shard#*/} pass=1 "* ]] || {
        printf '%s\n%s\n' "$path" "$output" >&2
        exit 1
    }
    echo "pass $path"
    passed=$((passed + 1))
done <<< "$list"
echo "passed $passed entries"
((passed == 31))
