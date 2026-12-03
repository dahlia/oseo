"use strict";

// A test-only private runtime entry. The private runtime build path compiles
// this Script into runtime C before the archive is assembled; only a runtime
// caller reaches it, through the generated symbol oseo_private_entry_test.
// It uses parameters, locals, and operators that existing runtime interfaces
// already implement, and no global bindings.
function oseoPrivateTestEntry(left: unknown, right: unknown): unknown {
  if (right === false) throw left;
  // A call in tail position, which the wrapper must complete.
  if (typeof right === "function") return right(left);
  const scaled = +(left as number) * 2;
  return scaled + +(right as number);
}
