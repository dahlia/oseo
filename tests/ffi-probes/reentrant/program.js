// Every line that this prints is compared between the C function and the
// helper, in ordinary runs and with collection at every safepoint. The host
// that runs the test prints the same lines, except the ones for messages.
"use strict";

const lines = [];
const log = (...parts) => {
  lines.push(parts.map(String).join(" "));
};
const keyed = Symbol("keyed");
const outcome = (body) => {
  try {
    return body();
  } catch (error) {
    return error;
  }
};

let depth = 0;
class Sample {
  first = log("first", this instanceof Sample, Object.keys(this).join());
  #secret = log("secret", this.#read === undefined, "first" in this) ?? 11;
  bare;
  [`comp${"uted"}`] = [this.#secret, "bare" in this, this.bare];
  [keyed] = this;
  // Reentry: the outer record stays lent while another one is.
  nested = depth < 2 ? (depth++, new Sample()) : null;
  7 = this.#read();
  last = Object.getOwnPropertyNames(this).join();
  #read() {
    return this.#secret === undefined ? "early" : this.#secret + 1;
  }
  get read() {
    return this.#read();
  }
}

const sample = new Sample();
log(Object.getOwnPropertyNames(sample).join());
log(sample[keyed] === sample, sample.read, sample[7], sample.computed.join());
log(sample.nested.nested.nested, sample.nested[keyed] === sample.nested);
log(sample.last);
const attributes = Object.getOwnPropertyDescriptor(sample, "bare");
log(attributes.writable, attributes.enumerable, attributes.configurable);

// A subclass initializes its own fields after its parent's.
class Derived extends Sample {
  after = [this.last !== undefined, this.read, new.target === undefined].join();
}
log(new Derived().after);

// The thrown value keeps its identity, and earlier fields stay.
const reason = { reason: true };
let partial;
class Throws {
  before = (partial = this) === this;
  broken = (() => {
    throw reason;
  })();
  never = log("never");
}
log(outcome(() => new Throws()) === reason);
log(Object.keys(partial).join());

// Insertion itself can run user code or fail.
// oxlint-disable-next-line typescript/no-extraneous-class -- Returns a value.
class Returns {
  constructor(value) {
    return value;
  }
}
class Defines extends Returns {
  one = 1;
  two = this.one + 1;
}
const traps = [];
const target = {};
const proxy = new Proxy(target, {
  defineProperty(object, key, descriptor) {
    traps.push(key, new Sample().read);
    return Reflect.defineProperty(object, key, descriptor);
  },
});
log(new Defines(proxy) === proxy, target.two, traps.join());
const refused = outcome(() => new Defines(Object.preventExtensions({})));
log(refused instanceof TypeError);
log("message", refused.message);
class Branded extends Returns {
  count = ("count" in this ? this.count : 0) + 1;
  #brand = this.count;
  static brand(value) {
    return value.#brand;
  }
}
const branded = {};
log(new Branded(branded) === branded);
const twice = outcome(() => new Branded(branded));
log(twice instanceof TypeError);
log("message", twice.message);
log(branded.count, Branded.brand(branded));

// Constructing from an initializer again and again.
let remaining = 20;
class Chain {
  length = remaining-- > 0 ? new Chain().length + 1 : 0;
}
log(new Chain().length);

// Many elements, and none that a record holds.
class Many {
  a = 1;
  b = 2;
  c = 3;
  d = 4;
  e = 5;
  f = 6;
  g = 7;
  sum = this.a + this.b + this.c + this.d + this.e + this.f + this.g;
}
log(new Many().sum);
class Methods {
  #only() {
    return "method";
  }
  call() {
    return this.#only();
  }
}
log(new Methods().call());
for (const line of lines) console.log(line);

// The driver calls these from native code.
class Elsewhere {
  list = [];
  #hidden = {};
  read = () => this.#hidden;
}
class Thrower {
  field = (() => {
    throw reason;
  })();
}
globalThis.reason = reason;
globalThis.make = () => new Elsewhere();
globalThis.refuse = () => new Defines(Object.freeze({}));
globalThis.fail = () => new Thrower();
