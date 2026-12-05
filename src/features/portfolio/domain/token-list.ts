// One rule for the token list a wallet refresh checks, the same for every chain.

/** The tokens to check, from lists in order of precedence (the built-in list, the user's
 *  additions, then every token that already has a wallet holding, so a token added on another
 *  device keeps updating here). The first entry for a token wins. Anything malformed (from a
 *  hand-edited backup, say) is left out rather than read. */
export function mergeTokenLists<T>(
  lists: readonly (readonly unknown[])[],
  isReadable: (t: unknown) => t is T,
  keyOf: (t: T) => string,
  normalize: (t: T) => T,
): T[] {
  const out = new Map<string, T>();
  for (const list of lists) {
    for (const t of list) {
      if (isReadable(t) && !out.has(keyOf(t))) out.set(keyOf(t), normalize(t));
    }
  }
  return [...out.values()];
}
