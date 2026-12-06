// Encode a string whose last unit is an unpaired surrogate, so each call
// scans the prefix and then creates and throws the realm's URIError.
const input = "path to/café\ud83d";
let errors = 0;
for (let index = 0; index < 500_001; index++) {
  try {
    encodeURIComponent(input);
  } catch (error) {
    if (error instanceof URIError) errors = errors + 1;
  }
}
console.log(errors === 500_001);
