// Encode one 3,584-unit string so per-unit work dominates the call.
let input = "";
for (let index = 0; index < 512; index++) {
  input = input + "a /é中😀";
}
let total = 0;
for (let index = 0; index < 10_001; index++) {
  total = total + encodeURIComponent(input).length;
}
console.log(total === 174_097_408);
