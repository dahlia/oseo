import { scale } from "./math.ffi.js";
import { exponent } from "./gated.ffi.js";

export function probe(value: number, power: number): number {
  return scale(value, exponent(power));
}
