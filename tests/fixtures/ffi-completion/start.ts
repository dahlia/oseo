import { publish, requestCancel, reserve } from "./bridge.ffi.js";

/**
 * Mode 0 starts an operation and returns the `Started` value of the
 * asynchronous binding sketch: one nonzero status for a failed start, or
 * zero and the token. The reserving call allocates that value. Publishing
 * comes after it and returns nothing, so no allocation follows publication.
 * Mode 1 asks to cancel the operation whose token is `tag`.
 */
export function bridge(
  mode: number,
  tag: number,
  snapshot: ArrayBuffer,
  size: number,
): number | [status: number] | [status: number, token: number] {
  if (mode === 1) return requestCancel(tag);
  const started = reserve(tag, snapshot, size);
  if (started.length === 2) publish(started[1]);
  return started;
}
