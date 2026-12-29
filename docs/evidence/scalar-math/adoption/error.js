// Refuse a BigInt operand and catch the TypeError.
let errors = 0;
for (let i = 0; i < 500_001; i++) {
  try {
    Math.round(1n);
  } catch (error) {
    if (error instanceof TypeError) errors = errors + 1;
  }
}
console.log(errors === 500_001);
