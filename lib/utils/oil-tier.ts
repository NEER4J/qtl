// Volume tier premium — the flat amount added to an oil job by how many litres
// it takes (Settings → Pricing → Volume tiers). One rule everywhere: the
// highest bracket whose min litres is at or below the litres, per oil type.
// Same as tierPremiumFor in lib/actions/pricing.ts (oil-change grid), `tierFor`
// in getOilDetail and the SQL oil_change_price().

export interface VolumeTierRow {
  oil_type_id: string;
  min_litres: number;
  premium: number;
}

/** The bracket that applies, or null when the litres are below every bracket. */
export function volumeTierFor(
  tiers: readonly VolumeTierRow[],
  oilTypeId: string,
  litres: number,
): VolumeTierRow | null {
  let best: VolumeTierRow | null = null;
  for (const t of tiers) {
    if (t.oil_type_id !== oilTypeId) continue;
    const min = Number(t.min_litres);
    if (min <= litres && (!best || min > Number(best.min_litres))) best = t;
  }
  return best;
}

// Gallon tiers (0175) — the same premium for an oil change poured from gallons,
// by whole jugs. The client charges it on every oil sold by the gallon because
// jugs are poured by hand, where bulk has a pump (2026-12-23).

export interface GallonTierRow {
  oil_type_id: string;
  min_jugs: number;
  premium: number;
}

/** False for an oil with no gallon tiers: it keeps using its litre tiers. */
export function hasGallonTiers(tiers: readonly GallonTierRow[], oilTypeId: string): boolean {
  return tiers.some((t) => t.oil_type_id === oilTypeId);
}

/** The bracket for this many jugs, or null below the lowest one. A part jug is
 *  an opened jug, so it counts as a whole one. */
export function gallonTierFor(
  tiers: readonly GallonTierRow[],
  oilTypeId: string,
  jugs: number,
): GallonTierRow | null {
  const whole = Math.ceil(jugs - 1e-9);
  let best: GallonTierRow | null = null;
  for (const t of tiers) {
    if (t.oil_type_id !== oilTypeId) continue;
    const min = Number(t.min_jugs);
    if (min <= whole && (!best || min > Number(best.min_jugs))) best = t;
  }
  return best;
}

/** The premium in dollars; 0 below the lowest bracket. */
export function volumeTierPremium(
  tiers: readonly VolumeTierRow[],
  oilTypeId: string,
  litres: number,
): number {
  return Number(volumeTierFor(tiers, oilTypeId, litres)?.premium ?? 0) || 0;
}
