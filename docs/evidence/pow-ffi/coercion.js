let n = 0.75;
const base = {
  valueOf() {
    return n;
  },
};
const exponent = {
  valueOf() {
    return 3;
  },
};
let total = 0;
for (let index = 0; index < 1_000_001; index++) {
  total = total + Math.pow(base, exponent);
  n = -n;
}
console.log(total === 0.421875);
