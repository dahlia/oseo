let base = 0.75;
let total = 0;
for (let index = 0; index < 1_000_001; index++) {
  total = total + Math.pow(base, 3);
  base = -base;
}
console.log(total === 0.421875);
