// @oseo-ffi-version 2
// @oseo-ffi-include "read_bridge.h"

// @oseo-ffi-resource read_file * release read_close
export interface File {
  close(): boolean;
}

// @oseo-ffi read_open
// @oseo-ffi-abi () -> own File
export function open(): File | null;

// @oseo-ffi read_reserve
// @oseo-ffi-abi (handle File, off_t, size_t) -> int
export function reserve(file: File, offset: number, length: number): number;

// @oseo-ffi read_publish
// @oseo-ffi-abi () -> void
export function publish(): void;
