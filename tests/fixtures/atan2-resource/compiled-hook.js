globalThis.atan2Operand = {
  valueOf() {
    console.log("compiled entered");
    const allocated = { n: 0 };
    const nested = Math.atan2(allocated.n, 1);
    console.log("compiled nested");
    return nested;
  },
};
