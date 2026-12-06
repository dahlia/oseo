// Reuse one object so the loop measures the ToString conversion without
// allocating the operand. The string hint selects toString over valueOf.
const operand = {
  toString() {
    return "path to/café?中=😀";
  },
  valueOf() {
    return 0;
  },
};
let total = 0;
for (let index = 0; index < 1_000_001; index++) {
  const encoded =
    index % 2 === 0 ? encodeURI(operand) : encodeURIComponent(operand);
  total = total + encoded.length;
}
console.log(total === 45_000_042);
