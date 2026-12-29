// Follows the 37 sibling dispatches of ../pow-ffi/edges.js. The first four
// calls are the terminal dispatches of ../scalar-entry/README.md. The rest
// reach the branches those four miss.
if (!closed) throw new Error("iterator");
function check(actual, expected) {
  if (!Object.is(actual, expected)) throw new Error("Math result");
}
check(Math.round(2.5), 3);
check(Math.sign(-3), -1);
check(Math.clz32(1), 31);
check(Math.imul(-1, 5), -5);
check(Math.round(-2.5), -2);
check(Math.round(-0.25), -0);
check(Math.round(0.25), 0);
check(Math.round(4503599627370497), 4503599627370497);
check(Math.round(NaN), NaN);
check(Math.sign(-0), -0);
check(Math.sign(4), 1);
check(Math.clz32(0), 32);
check(Math.clz32(-1), 0);
check(Math.clz32(4294967297.5), 31);
check(Math.imul(65537, 65537), 131073);
check(Math.imul(4294967295.5, 2), -2);
check(Math.imul(Infinity, 3), 0);
