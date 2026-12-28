// @oseo-ffi-version 2
// @oseo-ffi-include "ranges.h"

// @oseo-ffi sum_input
// @oseo-ffi-abi (in ubytes[length], size_t) -> int
export function sumInput(
  input: ArrayBuffer | Uint8Array,
  length: number,
): number;

// @oseo-ffi fill_output
// @oseo-ffi-abi (out bytes[capacity], size_t, int) -> int
export function fillOutput(
  output: ArrayBuffer | Uint8Array,
  capacity: number,
  first: number,
): number;

// @oseo-ffi invert
// @oseo-ffi-abi (inout ubytes[length], size_t) -> void
export function invert(bytes: ArrayBuffer | Uint8Array, length: number): void;

// @oseo-ffi exchange
// @oseo-ffi-abi (size_t,in bytes[n],out ubytes[m],inout bytes[m],size_t) -> int
export function exchange(
  n: number,
  input: ArrayBuffer | Uint8Array,
  output: ArrayBuffer | Uint8Array,
  state: ArrayBuffer | Uint8Array,
  m: number,
): number;

// @oseo-ffi same_input
// @oseo-ffi-abi (in bytes[length], in bytes[length], size_t) -> int
export function sameInput(
  left: ArrayBuffer | Uint8Array,
  right: ArrayBuffer | Uint8Array,
  length: number,
): number;

// @oseo-ffi touch_empty
// @oseo-ffi-abi (out bytes[capacity], size_t) -> int
export function touchEmpty(
  output: ArrayBuffer | Uint8Array,
  capacity: number,
): number;

// @oseo-ffi touch_two_empty
// @oseo-ffi-abi (out ubytes[capacity], inout ubytes[capacity], size_t) -> int
export function touchTwoEmpty(
  left: ArrayBuffer | Uint8Array,
  right: ArrayBuffer | Uint8Array,
  capacity: number,
): number;

// @oseo-ffi call_count
// @oseo-ffi-abi () -> int
export function callCount(): number;

// @oseo-ffi reset_count
// @oseo-ffi-abi () -> void
export function resetCount(): void;

// @oseo-ffi next_number
// @oseo-ffi-abi () -> double
export function nextNumber(): number;
