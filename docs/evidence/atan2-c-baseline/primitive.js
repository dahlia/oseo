// Alternate the ordinate to exercise both signs of the finite result.
let y = 0.75;
const x = 0.75;
let total = 0;
for (let index = 0; index < 1_000_001; index++) {
  total = total + Math.atan2(y, x);
  y = -y;
}
console.log(Math.abs(total - Math.PI / 4) < 1e-15);
