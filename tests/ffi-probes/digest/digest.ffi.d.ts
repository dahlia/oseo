// @oseo-ffi-version 2
// @oseo-ffi-include "digest_bridge.h"

// @oseo-ffi-resource digest_context * release digest_free
export interface Context {
  close(): boolean;
}

// @oseo-ffi digest_create
// @oseo-ffi-abi () -> own Context
export function create(): Context | null;

// @oseo-ffi digest_update
// @oseo-ffi-abi (handle Context, in ubytes[n], size_t) -> int
export function update(
  context: Context,
  input: ArrayBuffer | Uint8Array,
  n: number,
): number;

// @oseo-ffi digest_final
// @oseo-ffi-abi (handle Context,out ubytes[n],size_t,out int[b]) -> status
export function finish(
  context: Context,
  b: ArrayBuffer | Uint8Array,
  n: number,
): [status: number] | [status: number, count: number];

// @oseo-ffi digest_start
// @oseo-ffi-abi (handle Context, in ubytes[n], size_t, int) -> int
export function start(
  context: Context,
  input: ArrayBuffer | Uint8Array,
  n: number,
  mode: number,
): number;

// @oseo-ffi digest_failed
// @oseo-ffi-abi () -> void
export function failed(): void;
