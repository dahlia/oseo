// @oseo-ffi-version 2
// @oseo-ffi-include "format_probe.h"

// @oseo-ffi print_probe
// @oseo-ffi-format "%.*g" (int in 0..17, double)
// @oseo-ffi-abi (out lease u8[capacity], size_t, format) -> written int
export function print(
  output: Lease,
  capacity: number,
  precision: number,
  value: number,
): number;
