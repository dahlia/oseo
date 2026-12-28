// @oseo-ffi-version 2
// @oseo-ffi-include "outputs.h"

// @oseo-ffi write_probe
// @oseo-ffi-abi (out int[b],out ubytes[n],out uint64_t,size_t,int) -> status
export function write(
  b: ArrayBuffer,
  n: number,
  mode: number,
): [status: number] | [status: number, written: number, value: bigint];

// @oseo-ffi pair_probe
// @oseo-ffi-abi (out double, out int64_t) -> void
export function pair(): [number, bigint];

// @oseo-ffi pair_probe
// @oseo-ffi-abi (out double, out int64_t as safe) -> void
export function safePair(): [number, number];

// @oseo-ffi output_calls
// @oseo-ffi-abi () -> int
export function calls(): number;
