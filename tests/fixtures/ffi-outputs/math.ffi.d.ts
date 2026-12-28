// @oseo-ffi-version 2
// @oseo-ffi-include "math.h"

// @oseo-ffi frexp
// @oseo-ffi-abi (double, out int) -> double
export function frexp(value: number): [fraction: number, exponent: number];
