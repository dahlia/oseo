import {
  cancelOperation,
  offerOperation,
  withdrawOperation,
} from "oseo:private/operation";
import { createPromise, rejectPromise, throwError } from "oseo:private/realm";
import { start } from "./bridge.ffi.js";

/**
 * The wrapper a public asynchronous built-in would be. Mode 0 creates the
 * promise, offers the operation that will settle it, and starts the work
 * in one binding call, which claims the offer and publishes. A start the
 * bridge refuses withdraws the offer and rejects the promise here. Mode 1
 * asks to cancel the operation whose token is `tag`.
 */
export function wrapper(mode, tag, snapshot, size, fallback, reason) {
  if (mode === 1) return cancelOperation(tag);
  const promise = createPromise();
  offerOperation(promise, fallback, reason);
  const status = start(tag, snapshot, size);
  if (status !== 0) {
    withdrawOperation();
    try {
      throwError("The native operation failed: " + status + ".");
    } catch (error) {
      rejectPromise(promise, error);
    }
  }
  return promise;
}
