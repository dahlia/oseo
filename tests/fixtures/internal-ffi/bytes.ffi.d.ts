// @oseo-ffi-version 1
// @oseo-ffi-include "string.h"

// @oseo-ffi memcmp
// @oseo-ffi-abi (bytes[size], bytes[size], size_t) -> int
export function compare(
  lhs: ArrayBuffer,
  rhs: ArrayBuffer,
  size: number,
): number;
