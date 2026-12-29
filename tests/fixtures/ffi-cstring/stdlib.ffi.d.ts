// @oseo-ffi-version 2
// @oseo-ffi-include "stdlib.h"

// @oseo-ffi strtod
// @oseo-ffi-abi (cstring ascii lease[n], size_t, out end) -> double
export function parse(data: Lease, n: number): [value: number, end: number];

// @oseo-ffi strtod
// @oseo-ffi-abi (cstring ascii append[n], size_t, out end) -> double
export function parsePrefix(data: Lease, n: number): [number, number];

// @oseo-ffi strtod
// @oseo-ffi-abi (cstring ascii view[n], size_t, out end) -> double
export function parseView(data: Uint8Array, n: number): [number, number];
