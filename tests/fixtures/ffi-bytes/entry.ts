import { callCount, exchange, fillOutput, sumInput } from "./ranges.ffi.js";

/** Operands arrive from a callback that keeps no reference to them. */
export function ranges(mode: number, next: (index: number) => never): number {
  if (mode === 0) return exchange(next(0), next(1), next(2), next(3), next(4));
  if (mode === 1) return fillOutput(next(0), next(1), next(2));
  if (mode === 2) return sumInput(next(0), next(1));
  return callCount();
}
