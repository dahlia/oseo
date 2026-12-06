const localRange = RangeError.prototype;
const localURI = URIError.prototype;
const foreignRange = foreign.RangeError.prototype;
const foreignURI = foreign.URIError.prototype;
const exactPrefix = "A".repeat(253);
const errorPrefix = exactPrefix + "A";
const rangeFirst = errorPrefix + " \udc00";
const uriFirst = errorPrefix + "\ud800 ";

function check(condition, label) {
  if (!condition) throw new Error(label);
}

function capture(encode, input) {
  try {
    encode(input);
  } catch (error) {
    return error;
  }
  throw new Error("Encode returned normally");
}

function checkError(error, prototype, message) {
  check(Object.getPrototypeOf(error) === prototype, "error prototype");
  check(error.message === message, "error message");
}

function replacedConstructor() {
  throw new Error("global error constructor was called");
}
globalThis.RangeError = replacedConstructor;
globalThis.URIError = replacedConstructor;
foreign.RangeError = replacedConstructor;
foreign.URIError = replacedConstructor;

check(
  RangeError === replacedConstructor &&
    URIError === replacedConstructor &&
    foreign.RangeError === replacedConstructor &&
    foreign.URIError === replacedConstructor,
  "replaced global constructors",
);
check(
  localRange !== foreignRange && localURI !== foreignURI,
  "distinct realms",
);

// Function source strings are capped too, so keep the cases at script scope.
for (const [encode, reenter, rangePrototype, uriPrototype] of [
  [encodeURI, foreign.encodeURIComponent, localRange, localURI],
  [encodeURIComponent, foreign.encodeURI, localRange, localURI],
  [foreign.encodeURI, encodeURIComponent, foreignRange, foreignURI],
  [foreign.encodeURIComponent, encodeURI, foreignRange, foreignURI],
]) {
  const exact = encode(exactPrefix + " ");
  check(exact.length === 256 && exact === exactPrefix + "%20", "exact cap");
  check(encode("\ud83d\ude00") === "%F0%9F%98%80", "supplementary scalar");
  let calls = 0;
  const malformed = {
    toString() {
      calls++;
      check(reenter(" ") === "%20", "nested Encode");
      return uriFirst;
    },
  };
  for (const [input, nextInput, prototype, message] of [
    [rangeFirst, rangeFirst, rangePrototype, "Invalid string length."],
    [
      uriFirst,
      malformed,
      uriPrototype,
      "URI encoding received an unpaired surrogate.",
    ],
  ]) {
    const first = capture(encode, input);
    const second = capture(encode, nextInput);
    check(first !== second, "fresh error objects");
    checkError(first, prototype, message);
    checkError(second, prototype, message);
  }
  check(calls === 1, "one coercion per call");

  const marker = { tag: "original" };
  check(
    capture(encode, {
      toString() {
        throw marker;
      },
    }) === marker,
    "forwarded object",
  );
  check(
    capture(encode, {
      toString() {
        throw 0;
      },
    }) === 0,
    "forwarded zero",
  );
}
console.log("private cap 256 passed");
