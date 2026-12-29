// @oseo-ffi-version 2
// @oseo-ffi-include "handles_other.h"

// @oseo-ffi-resource probe_context * release context_free
export interface Context {
  close(): boolean;
}

// @oseo-ffi other_create
// @oseo-ffi-abi (int) -> own Context
export function create(seed: number): Context | null;
