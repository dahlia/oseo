import assert from "node:assert/strict";
import type { CompilerHost } from "../../../packages/compiler/src/index.ts";
import { selectScalar } from "../../../tests/scalar-entry/runtime.ts";

const asset = (name: string, kind: "header" | "source") => ({
  name,
  kind,
  url: new URL(name, import.meta.url),
});

/** Only the paired resource probe can select this replacement. */
export function candidate(host: CompilerHost) {
  return selectScalar(host, {
    entry: new URL("math.ts.txt", import.meta.url),
    declaration: new URL("floor.ffi.d.ts", import.meta.url),
    signature: { parameters: ["number", "number", "number"], result: "number" },
    symbol: "scalar_floor",
    provider: "scalar_floor.c",
    header: "scalar_floor.h",
    extra: [
      asset("scalar_floor.h", "header"),
      asset("scalar_floor.c", "source"),
    ],
    site: "runtime_math.c",
    include(source) {
      const start = source.indexOf("/*\n * Math.round,");
      const end = source.indexOf("/*\n * The realm's xorshift");
      assert.ok(start > 0 && end > start);
      const routed = [
        source.slice(0, start),
        '#include "scalar.h"\n\n',
        source.slice(end),
      ]
        .join("")
        .replace("math_round(value)", "oseo_scalar(0, value, 0)")
        .replace("math_sign(value)", "oseo_scalar(1, value, 0)")
        .replace("math_clz32(value)", "oseo_scalar(2, value, 0)")
        .replace("math_imul(first, second)", "oseo_scalar(3, first, second)");
      assert.equal(routed.split("oseo_scalar(").length, 5);
      return routed;
    },
  });
}
