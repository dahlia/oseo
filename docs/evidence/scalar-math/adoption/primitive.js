// Alternate the unit's four functions over Number operands.
let total = 0;
for (let i = 0; i < 1_000_001; i++) {
  const kind = i % 4;
  if (kind === 0) total = total + Math.round(2.5);
  else if (kind === 1) total = total + Math.sign(-3);
  else if (kind === 2) total = total + Math.clz32(1);
  else total = total + Math.imul(-1, 5);
}
console.log(total === 7_000_003);
