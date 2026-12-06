// Public Encode behavior a replacement must preserve. Node.js and Deno
// print the same lines, so the test compares native output with them.
const OriginalURIError = URIError;
const originalString = String;
const encoders = [encodeURI, encodeURIComponent];

function outcome(encode, value) {
  try {
    return encode(value);
  } catch (error) {
    if (Object.getPrototypeOf(error) === OriginalURIError.prototype) {
      return "URIError";
    }
    if (error instanceof TypeError) return "TypeError";
    return "other";
  }
}

const trace = [];
const hinted = {
  [Symbol.toPrimitive](hint) {
    trace.push(hint);
    return "a b";
  },
};
const ordered = {
  valueOf() {
    trace.push("valueOf");
    return "v";
  },
  toString() {
    trace.push("toString");
    return "t";
  },
};
const fallback = {
  toString() {
    trace.push("toString");
    return {};
  },
  valueOf() {
    trace.push("valueOf");
    return "x/y";
  },
};
console.log(
  "coercion",
  encodeURIComponent(hinted),
  encodeURIComponent(ordered),
  encodeURI(fallback),
  encodeURIComponent(fallback),
  trace.join(","),
);
console.log(
  "primitives",
  encodeURI(),
  encodeURIComponent(null),
  encodeURI(true),
  encodeURI(-0),
  encodeURI(1e21),
  encodeURI(NaN),
  encodeURIComponent(-Infinity),
  encodeURI(10n),
  encodeURI("") === "",
  encodeURIComponent("a", "\ud800"),
);
const marker = {};
let thrown = false;
try {
  encodeURIComponent({
    [Symbol.toPrimitive]() {
      throw marker;
    },
  });
} catch (error) {
  thrown = error === marker;
}
console.log(
  "abrupt",
  thrown,
  outcome(encodeURI, Symbol("s")),
  outcome(encodeURIComponent, Symbol.iterator),
);

const edges = [
  "\u0000",
  "\u007f\u0080",
  "߿ࠀ",
  "퟿",
  "",
  "￾￿",
  "𐀀",
  "􏿿",
  "😀#😀",
  ";/?:@&=+$,#",
  "-_.!~*'()",
  ' %[]\\^`{|}<>"',
];
for (const edge of edges) {
  console.log(
    "edge",
    edge.length,
    outcome(encodeURI, edge),
    outcome(encodeURIComponent, edge),
  );
}
const unpaired = [
  "\ud800",
  "\udc00",
  "a\ud800",
  "\udfffa",
  "\udc00\ud800",
  "\ud800𐀀",
  "𐀀\udc00",
  "ok\ud83d",
];
for (const string of unpaired) {
  console.log(
    "unpaired",
    string.length,
    outcome(encodeURI, string),
    outcome(encodeURIComponent, string),
  );
}

// A long input with every encoded width, checked against its parts.
let long = "";
for (let index = 0; index < 512; index = index + 1) {
  long = long + "a /é中😀";
}
const part = encodeURIComponent("a /é中😀");
console.log(
  "long",
  long.length,
  encodeURIComponent(long) === part.repeat(512),
  encodeURI(long).length,
);

// Reentry from the conversion keeps the outer operand's result separate.
const reentrant = {
  toString() {
    return encodeURIComponent("é ") + encodeURI("中");
  },
};
console.log("reentry", encodeURIComponent(reentrant));

// The functions read code units and %URIError% directly, so replacing
// public methods and constructors changes neither results nor errors.
const charCodeAt = String.prototype.charCodeAt;
const codePointAt = String.prototype.codePointAt;
const toString = String.prototype.toString;
String.prototype.charCodeAt = function () {
  return 65;
};
String.prototype.codePointAt = function () {
  return 65;
};
String.prototype.toString = function () {
  return "patched";
};
globalThis.URIError = function Replacement() {};
globalThis.String = function () {
  return "patched";
};
let intrinsic = false;
try {
  encodeURI("\ud800");
} catch (error) {
  intrinsic =
    Object.getPrototypeOf(error) === OriginalURIError.prototype &&
    error.name === "URIError" &&
    typeof error.message === "string";
}
console.log(
  "patched",
  encodeURIComponent("é /"),
  encodeURI(new originalString("a b")),
  intrinsic,
);
String.prototype.charCodeAt = charCodeAt;
String.prototype.codePointAt = codePointAt;
String.prototype.toString = toString;
globalThis.URIError = OriginalURIError;
globalThis.String = originalString;

let identities = true;
for (const encode of encoders) {
  try {
    new encode("a");
    identities = false;
  } catch (error) {
    identities = identities && error instanceof TypeError;
  }
}
console.log(
  "metadata",
  identities,
  encodeURI.length,
  encodeURIComponent.name,
  Object.hasOwn(encodeURI, "prototype"),
);
