// Reuse two objects so the loop measures conversion without allocation
// of the operands.
let y = 0.75;
const ordinate = {
  valueOf() {
    return y;
  },
};
const abscissa = {
  valueOf() {
    return 0.75;
  },
};
let total = 0;
for (let index = 0; index < 1_000_001; index++) {
  total = total + Math.atan2(ordinate, abscissa);
  y = -y;
}
console.log(Math.abs(total - Math.PI / 4) < 1e-15);
