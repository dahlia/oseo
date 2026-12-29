import { throwError, throwRangeError } from "oseo:private/realm";

/**
 * Maps one terminal completion to the settlement of its promise. The
 * returned value resolves the promise and a thrown value rejects it. A
 * requested cancellation that won rejects with the saved reason itself.
 */
export function settle(status, bytes, detail, cancelRequested, reason) {
  if (status === 0) return bytes;
  if (status === 2 && cancelRequested) throw reason;
  if (status === 3) throwRangeError("The native result has a bad length.");
  if (status === 2) throwError("The backend cancelled the operation.");
  throwError("The native operation failed: " + detail + ".");
}
