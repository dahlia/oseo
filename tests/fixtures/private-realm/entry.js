import {
  createPromise,
  rejectPromise,
  resolvePromise as settle,
  throwError,
  throwRangeError,
  throwSyntaxError,
  throwTypeError,
  throwURIError,
} from "oseo:private/realm";

/** The driver selects one path for each call. */
export function entry(mode, input, state) {
  if (mode === 0) return throwError(input);
  if (mode === 1) throwRangeError(input);
  if (mode === 2) throwSyntaxError(input);
  if (mode === 3) throwTypeError(input);
  if (mode === 4) throwURIError(input);
  if (mode === 5) {
    const promise = createPromise();
    state.promise = promise;
    try {
      throwTypeError(input);
    } catch (error) {
      state.caught = error;
      rejectPromise(promise, error);
      throw error;
    }
  }
  if (mode === 6) {
    const promise = createPromise();
    settle(promise, input);
    return promise;
  }
  if (mode === 7) {
    const promise = createPromise();
    rejectPromise(promise, input);
    return promise;
  }
  if (mode === 8) throw input;
  if (mode === 9) {
    input(state);
    throwTypeError("after the call");
  }
  if (mode === 10) {
    const promise = createPromise();
    settle(promise, input);
    rejectPromise(promise, state);
    return promise;
  }
  if (mode === 11) return createPromise();
  if (mode === 12) settle(input, state);
  if (mode === 13) rejectPromise(input, state);
  return input;
}
