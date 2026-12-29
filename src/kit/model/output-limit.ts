/** An automatic output must fit the form and reserve at least half the context for input. */
export function outputLimit(maxOutputTokens: number, contextWindow: number): number {
  return Math.max(1, Math.min(maxOutputTokens, 65536, Math.floor(contextWindow / 2)));
}
