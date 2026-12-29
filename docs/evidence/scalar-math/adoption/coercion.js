// Reuse one object, so that the loop measures its conversion.
const n = {
  valueOf() {
    return 2.5;
  },
};
let total = 0;
for (let i = 0; i < 1_000_001; i++) {
  total = total + Math.round(n);
}
console.log(total === 3_000_003);
