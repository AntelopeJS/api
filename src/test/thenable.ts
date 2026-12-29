function withoutPrototype<T extends object>(value: T): T {
  Reflect.setPrototypeOf(value, null);
  return value;
}

/**
 * Builds a null-prototype thenable that settles like `settled`, so only its
 * own `then` makes it awaitable.
 */
export function nullPrototypeThenable<T>(
  settled: () => PromiseLike<T>,
): PromiseLike<T> {
  return withoutPrototype<PromiseLike<T>>({
    then: (onfulfilled, onrejected) => settled().then(onfulfilled, onrejected),
  });
}
