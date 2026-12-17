// Runtime-created errors come from the realm of the called function.
const other = $262.createRealm();
const foreign = other.global;

function prototypeOf(encode, value) {
  try {
    encode(value);
  } catch (error) {
    return Object.getPrototypeOf(error);
  }
  return null;
}

console.log(
  "foreign URIError",
  prototypeOf(foreign.encodeURI, "\ud800") === foreign.URIError.prototype,
  prototypeOf(foreign.encodeURIComponent, "\udc00") ===
    foreign.URIError.prototype,
);
console.log(
  "foreign TypeError",
  prototypeOf(foreign.encodeURIComponent, Symbol()) ===
    foreign.TypeError.prototype,
  prototypeOf(encodeURIComponent, foreign.Symbol()) === TypeError.prototype,
);
console.log(
  "identity",
  foreign.encodeURI !== encodeURI,
  foreign.encodeURIComponent("é /") === encodeURIComponent("é /"),
);
