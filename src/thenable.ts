/** A value, or a thenable that settles with it. */
export type Awaitable<T> = T | PromiseLike<T>;

function isPromiseLike<T>(value: Awaitable<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/**
 * Returns the promise a thenable settles through, or `undefined` for a plain
 * value. A native promise is returned as is; any other thenable is assimilated
 * through `Promise.resolve`.
 */
export function pendingOf<T>(value: Awaitable<T>): Promise<T> | undefined {
  return isPromiseLike(value) ? Promise.resolve(value) : undefined;
}

/**
 * Maps the value an `Awaitable<T>` settles with through `onFulfilled`: at once
 * for a plain value, or as the fulfillment handler of the promise
 * {@link pendingOf} returns.
 */
export function continueWith<T, U>(
  value: Awaitable<T>,
  onFulfilled: (result: T) => Awaitable<U>,
): Awaitable<U> {
  return isPromiseLike(value)
    ? Promise.resolve(value).then(onFulfilled)
    : onFulfilled(value);
}
