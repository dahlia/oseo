// Alternate the two public Encode functions over one string literal with
// unreserved, reserved, space, and two-, three-, and four-octet units.
const input = "path to/café?中=😀";
let total = 0;
for (let index = 0; index < 1_000_001; index++) {
  const encoded =
    index % 2 === 0 ? encodeURI(input) : encodeURIComponent(input);
  total = total + encoded.length;
}
console.log(total === 45_000_042);
