// @oseo-ffi-version 1
// @oseo-ffi-include "probe.h"

// @oseo-ffi recorded
// @oseo-ffi-abi (int, bytes[n], size_t, bytes[n], double) -> double
export function record(
  tag: number,
  a: ArrayBuffer,
  n: number,
  b: ArrayBuffer,
  value: number,
): number;

// @oseo-ffi result
// @oseo-ffi-abi () -> int
export function count(): number;

// @oseo-ffi reset_calls
// @oseo-ffi-abi () -> void
export function reset(): void;
