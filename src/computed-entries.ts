import type { ComputedParameter } from "@antelopejs/interface-api";

/**
 * The computed properties of a controller with their keys, symbol keys
 * included: a class decorator, such as one of `interface-auth`, sets its
 * provider under a symbol.
 */
export function ownEntries(
  table: Record<PropertyKey, ComputedParameter>,
): Array<[PropertyKey, ComputedParameter]> {
  const bySymbol: Record<symbol, ComputedParameter> = table;
  const symbols = Object.getOwnPropertySymbols(bySymbol).map(
    (symbol): [PropertyKey, ComputedParameter] => [symbol, bySymbol[symbol]],
  );
  return [...Object.entries(table), ...symbols];
}
