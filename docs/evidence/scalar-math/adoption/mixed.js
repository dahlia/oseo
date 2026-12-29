// Mix the unit with its siblings, with String and Array work, with a
// conversion that runs user code, and with caught errors.
const rounds = 100_001;
const words = ["alpha", "beta", "gamma", "é", "", "😀"];
const counts = [0, 0, 0, 0, 0, 0, 0, 0];
const factor = {
  valueOf() {
    return -3.5;
  },
};
function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  }
  return value;
}
let total = 0;
let errors = 0;
for (let i = 0; i < rounds; i++) {
  const value = hash(words[i % words.length] + String(i % 10));
  const bucket = Math.min(Math.clz32(value), counts.length - 1);
  counts[bucket] = counts[bucket] + 1;
  const scaled = Math.round(value / 65536) + Math.sign(value);
  const root = Math.floor(Math.sqrt(i));
  total = (total + Math.imul(scaled, factor) + root) % 1000003;
  if (i % 4 === 0) {
    try {
      Math.sign(1n);
    } catch (error) {
      if (error instanceof TypeError) errors = errors + Math.sign(factor);
    }
  }
}
const digest = [total, errors, ...counts].join(",");
console.log(digest === "-535134,-25001,50001,19999,30001,0,0,0,0,0");
