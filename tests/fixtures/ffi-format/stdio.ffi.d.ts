// @oseo-ffi-version 2
// @oseo-ffi-include "stdio.h"

// @oseo-ffi snprintf
// @oseo-ffi-format "%.*g" (int in 0..17, double)
// @oseo-ffi-abi (out lease u8[capacity], size_t, format) -> written int
export function general(
  output: Lease,
  capacity: number,
  precision: number,
  value: number,
): number;

// @oseo-ffi snprintf
// @oseo-ffi-format "%.*e" (uint8_t in 0..16, double)
// @oseo-ffi-abi (out lease u8[capacity], size_t, format) -> written int
export function scientific(
  output: Lease,
  capacity: number,
  precision: number,
  value: number,
): number;

// @oseo-ffi snprintf
// @oseo-ffi-format "%.17g" (double)
// @oseo-ffi-abi (out lease u8[n], size_t, format) -> written int
export function fallback(output: Lease, n: number, value: number): number;

// @oseo-ffi snprintf
// @oseo-ffi-format "e%+ld" (long)
// @oseo-ffi-abi (out lease u8[n], size_t, format) -> written int
export function exponent(output: Lease, n: number, value: number): number;
