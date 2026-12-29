// @oseo-ffi-version 2
// @oseo-ffi-include "cstring_probe.h"

// @oseo-ffi scan_probe
// @oseo-ffi-abi (cstring ascii lease[n], size_t, out end) -> double
export function scan(data: Lease, n: number): [value: number, end: number];

// @oseo-ffi scan_probe
// @oseo-ffi-abi (cstring ascii append[n], size_t, out end) -> double
export function scanPrefix(data: Lease, n: number): [number, number];

// @oseo-ffi scan_probe
// @oseo-ffi-abi (cstring ascii view[n], size_t, out end) -> double
export function scanView(data: Uint8Array, n: number): [number, number];
