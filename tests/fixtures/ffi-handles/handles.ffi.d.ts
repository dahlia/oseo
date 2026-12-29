// @oseo-ffi-version 2
// @oseo-ffi-include "handles.h"

// @oseo-ffi-resource probe_context * release context_free
export interface Context {
  close(): boolean;
}

// @oseo-ffi-resource probe_session release session_close
export interface Session {
  close(): boolean;
}

// @oseo-ffi context_create
// @oseo-ffi-abi (int) -> own Context
export function create(seed: number): Context | null;

// @oseo-ffi context_measure
// @oseo-ffi-abi (int, out int64_t as safe) -> own Context
export function measure(seed: number): [context: Context | null, size: number];

// @oseo-ffi context_read
// @oseo-ffi-abi (handle Context) -> int
export function read(context: Context): number;

// @oseo-ffi context_sum
// @oseo-ffi-abi (handle Context, handle Context) -> int
export function sum(left: Context, right: Context): number;

// @oseo-ffi session_open
// @oseo-ffi-abi (int, out own Session, out own Context, out int) -> status
export function open(
  mode: number,
):
  | [status: number]
  | [status: number, session: Session, context: Context, flag: number];

// @oseo-ffi session_read
// @oseo-ffi-abi (handle Session) -> int
export function readSession(session: Session): number;

// @oseo-ffi handle_calls
// @oseo-ffi-abi () -> int
export function calls(): number;

// @oseo-ffi handles_created
// @oseo-ffi-abi () -> int
export function created(): number;

// @oseo-ffi handles_released
// @oseo-ffi-abi () -> int
export function released(): number;
