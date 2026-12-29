// @oseo-ffi-version 2
// @oseo-ffi-include "completion_bridge.h"

// @oseo-ffi completion_reserve
// @oseo-ffi-abi (int, in ubytes[size], size_t, out uint64_t as safe) -> status
export function reserve(
  tag: number,
  snapshot: ArrayBuffer | Uint8Array,
  size: number,
): [status: number] | [status: number, token: number];

// @oseo-ffi completion_publish
// @oseo-ffi-abi (uint64_t as safe) -> void
export function publish(token: number): void;

// @oseo-ffi completion_start
// @oseo-ffi-abi (int, in ubytes[size], size_t) -> int
export function start(
  tag: number,
  snapshot: ArrayBuffer | Uint8Array,
  size: number,
): number;

// @oseo-ffi completion_cancel
// @oseo-ffi-abi (uint64_t as safe) -> int
export function requestCancel(token: number): number;

// @oseo-ffi completion_last_tag
// @oseo-ffi-abi () -> int
export function lastTag(): number;
