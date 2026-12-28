import { frexp } from "./math.ffi.js";
import { write } from "./outputs.ffi.js";

export function probe(value: number, buffer: ArrayBuffer): number {
  const parts = frexp(value);
  const result = write(buffer, parts[1], 0);
  return result[1] === parts[1] ? parts[0] : -1;
}
