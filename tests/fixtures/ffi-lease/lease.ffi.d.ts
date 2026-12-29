// @oseo-ffi-version 2
// @oseo-ffi-include "lease_probe.h"

// @oseo-ffi lease_shift
// @oseo-ffi-abi (inout lease u8[n], size_t, int) -> int
export function shift(data: Lease, n: number, report: number): number;

// @oseo-ffi lease_pair
// @oseo-ffi-abi (out lease u8[n], out lease u8[n], size_t) -> int
export function pair(a: Lease, b: Lease, n: number): number;

// @oseo-ffi lease_fill
// @oseo-ffi-abi (out lease u32[n], size_t) -> int
export function fill(data: Lease, n: number): number;

// @oseo-ffi lease_first
// @oseo-ffi-abi (in lease u32[n], size_t) -> int
export function first(data: Lease, n: number): number;
