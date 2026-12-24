/** "1–5 gal", or "11+ gal" for the last bracket. `mins` are where all start. */
export function bracketLabel(min: number, mins: readonly number[]): string {
  const next = Math.min(...mins.filter((n) => n > min));
  if (!Number.isFinite(next)) return `${min}+ gal`;
  return next - 1 > min ? `${min}–${next - 1} gal` : `${min} gal`;
}
