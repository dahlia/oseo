const argument = {
  valueOf() {
    return -1;
  },
};
globalThis.operand = argument;
Math.abs(argument);
Math.acos(argument);
Math.acosh(argument);
Math.asin(argument);
Math.asinh(argument);
Math.atan(argument);
Math.atanh(argument);
Math.atan2(argument, argument);
Math.cbrt(argument);
Math.ceil(argument);
Math.clz32(argument);
Math.cos(argument);
Math.cosh(argument);
Math.exp(argument);
Math.expm1(argument);
Math.f16round(argument);
Math.floor(argument);
Math.fround(argument);
Math.hypot(argument, argument);
Math.imul(argument, argument);
Math.log(argument);
Math.log1p(argument);
Math.log10(argument);
Math.log2(argument);
Math.max(argument, argument);
Math.min(argument, argument);
Math.pow(argument, argument);
Math.random();
Math.round(argument);
Math.sign(argument);
Math.sin(argument);
Math.sinh(argument);
Math.sqrt(argument);
Math.tan(argument);
Math.tanh(argument);
Math.trunc(argument);
let closed = false;
try {
  Math.sumPrecise({
    [Symbol.iterator]() {
      return this;
    },
    next() {
      return { done: false, value: null };
    },
    return() {
      closed = true;
      return {};
    },
  });
} catch (error) {
  if (!(error instanceof TypeError)) throw error;
}
if (!closed || Math.pow(0.75, 3) !== 0.421875) throw new Error("edges");
