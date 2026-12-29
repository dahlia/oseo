// One primitive call and, where the unit converts an operand, one call with a
// compiled conversion for each unit in ../runtime-type2/UNITS.md. screen.py
// lists the same calls for each dispatcher, in this order.
const n = {
  valueOf() {
    return 2;
  },
};
const s = {
  toString() {
    return "2a";
  },
};
const bytes = new Uint8Array(8);
const view = new DataView(new ArrayBuffer(8));
const map = new Map();
const three = [1, 2, 3];
let last;
Number.isSafeInteger(3);
Object.is(0, -0);
map.set(-0, 1);
Date.UTC(2024, 1, 29, 12, 34, 56, 789);
Date.UTC(n, 1);
three.at(1.5);
three.at(n);
"abcdef".slice(-3, -1);
"abcdef".slice(n);
String.fromCharCode(65601);
String.fromCharCode(n);
view.setInt8(0, 300);
view.setInt8(0, n);
last = new ArrayBuffer(8);
last = new ArrayBuffer(n);
Object.keys(bytes);
JSON.parse("-12.5e3");
JSON.parse({
  toString() {
    return "2";
  },
});
parseInt("  2a", 16);
parseInt(s);
last = new RegExp("\\x41[0-9]{2,3}");
last = new RegExp(s);
RegExp.escape("a-b c\n");
"a\u{1f600}".isWellFormed();
String.prototype.isWellFormed.call(s);
"abc".replace("b", "[$1$01$&]");
"abc".replace("b", s);
Uint8Array.fromHex("01ff");
escape("a é");
escape(s);
decodeURIComponent("%C3%A9%20");
Math.fround(0.1);
Math.fround(n);
Math.f16round(0.1);
Math.atan2(1, 2);
Math.atan2(n, n);
Math.pow(0.75, 3);
Math.pow(n, n);
Math.sqrt(2);
Math.hypot(3, 4);
Math.max(1, 2);
Math.random();
Math.sumPrecise(three);
Math.round(2.5);
Math.round(n);
Math.sign(-3);
Math.sign(n);
Math.clz32(1);
Math.clz32(n);
Math.imul(-1, 5);
Math.imul(n, n);
console.log(last ? "done" : "");
