// What one unit of an oil line is charged: per litre for bulk and retail, per
// jug for gallon. Plain module so the picker, the sales form, the Oil types
// table and tests share one rule.
//
// Order:
//   1. the oil's own price for that way of selling (0170),
//   2. its oil group's price (0133),
//   3. only for an oil in NO group: the base grade's rate, else its own cost.
//
// An oil in a group whose price is blank has NO price (client 2026-12-02: 5W30
// and 5W40 were being charged the 15W40 base rate). The caller gets null, shows
// "no price set" and won't save the line at $0.
//
// A group priced from its most expensive oil (pricing_mode 'highest_cost', mig
// 0145) stores its gallon rate PER LITRE, because jug sizes differ within a
// group — so the line's container price is that rate × this oil's own jug size.
// A group rate of null means "not set"; 0 is a real price.

import type { OilGroup, OilSellOption, OilType } from "@/lib/db/types";

/**
 * Whole jugs needed for `litres` of oil sold by the gallon (client 2026-12-16:
 * "we open the jug and the rest is useless to us", so a gallon oil is charged
 * and costed by whole jugs — round up — not litres × the per-litre rate). The
 * small tolerance stops 37.8 L / 3.78 L = 10.000000000000002 becoming 11.
 * With no jug size, falls back to the litres as before.
 */
export function jugsFor(litres: number, jug: number): number {
  if (!(jug > 0)) return litres;
  return Math.max(0, Math.ceil(litres / jug - 1e-9));
}

const price = (v: number | string | null | undefined): number | null =>
  v != null && Number.isFinite(Number(v)) ? Number(v) : null;

/** A group's price for ONE container of this oil, or null when not set. */
function groupGallonRate(group: OilGroup, oil: OilType): number | null {
  if (group.pricing_mode !== "highest_cost") return price(group.gallon_price_per_container);
  const perLitre = price(group.gallon_price_per_litre);
  const jug = Number(oil.litres_per_gallon);
  if (perLitre == null || !(jug > 0)) return null;
  return Math.round(perLitre * jug * 100) / 100;
}

/** The charge per unit, or null when no price has been set for this oil. */
export function oilLineRateOrNull(
  oilTypes: readonly OilType[],
  oil: OilType,
  container: OilSellOption,
  oilGroups: readonly OilGroup[] = [],
): number | null {
  const own = price(
    container === "gallon"
      ? oil.gallon_price_per_jug
      : container === "retail"
        ? oil.retail_price_per_litre
        : oil.bulk_price_per_litre,
  );
  if (own != null) return own;

  const group = oil.oil_group_id ? oilGroups.find((g) => g.id === oil.oil_group_id) : undefined;
  if (container === "retail") {
    return price(group?.retail_price_per_litre) ?? oilLineRateOrNull(oilTypes, oil, "bulk", oilGroups);
  }
  if (group) {
    return container === "gallon" ? groupGallonRate(group, oil) : price(group.bulk_price_per_litre);
  }

  const priceOil = oilTypes.find((o) => o.is_base) ?? oil;
  return price(container === "gallon" ? priceOil.gallon_cost_per_litre : priceOil.bulk_cost_per_litre);
}

/** The charge per unit; 0 when none is set (see oilLineRateOrNull). */
export function oilLineRate(
  oilTypes: readonly OilType[],
  oil: OilType,
  container: OilSellOption,
  oilGroups: readonly OilGroup[] = [],
): number {
  return oilLineRateOrNull(oilTypes, oil, container, oilGroups) ?? 0;
}

/** The group an oil is priced by, for showing WHY a rate is what it is. */
export function oilLineGroup(oil: OilType, oilGroups: readonly OilGroup[]): OilGroup | null {
  if (!oil.oil_group_id) return null;
  return oilGroups.find((g) => g.id === oil.oil_group_id) ?? null;
}
