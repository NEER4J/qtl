import type { PartPackage, PartPackageItemRow } from "@/lib/db/types";
import { jugsFor } from "@/lib/utils/oil-rate";

/**
 * Compute the price this package item would charge today, using the live
 * catalogue: the per-item override (if any), otherwise the part list price,
 * otherwise the oil-type cost × litres.
 */
export function effectiveCatalogPriceForItem(item: PartPackageItemRow): number {
  if (item.unit_price != null) return Number(item.unit_price) || 0;

  if (item.transmission_service_id && item.transmission_service) {
    const s = item.transmission_service;
    // Both oils are charged when a service has two (client 2026-07-16): oil 1 +
    // oil 2 + labour, not just one of them.
    const oil1 = Number(s.sell_price) || 0;
    const oil2 = s.sell_price_2 != null ? Number(s.sell_price_2) || 0 : 0;
    const v = oil1 + oil2 + (Number(s.labour) || 0);
    return Number.isFinite(v) ? v : 0;
  }

  if (item.oil_type_id && item.oil_type) {
    const lpg = Number(item.oil_type.litres_per_gallon) || 4.546;
    const litres = Number(item.litres ?? 0);
    // Gallon oil is whole jugs at the jug price (client 2026-12-16), bulk is
    // litres at the per-litre rate.
    const v =
      item.oil_container === "gallon"
        ? jugsFor(litres, lpg) * Number(item.oil_type.gallon_cost_per_litre)
        : Number(item.oil_type.bulk_cost_per_litre) * litres;
    return Number.isFinite(v) ? v : 0;
  }

  // A package charges each part at its COST (no Sell MHSW — the job's MHSW
  // line charges it, 0169),
  // precomputed server-side in fetchPackageItems. NO service/labour markup is
  // folded in per-part — the package's labour is a single separate line (its
  // own "Labor charge"). (client 2026-06-30.)
  if (item.part) return Number(item.part.package_unit_price) || 0;
  return 0;
}

/** Locked snapshot wins when present; otherwise we fall back to live catalog. */
export function effectiveLockedPriceForItem(item: PartPackageItemRow): number {
  return item.locked_unit_price != null
    ? Number(item.locked_unit_price)
    : effectiveCatalogPriceForItem(item);
}

/** True iff a YYYY-MM-DD lock date is today or in the future (local time). */
export function isLockDateLive(lockUntil: string | null | undefined): boolean {
  if (!lockUntil) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(`${lockUntil}T00:00:00`);
  if (Number.isNaN(d.getTime())) return false;
  return d.getTime() >= today.getTime();
}

/** True iff the package has a lock_until that is today or in the future. */
export function isPartPackageLocked(pkg: Pick<PartPackage, "lock_until">): boolean {
  return isLockDateLive(pkg.lock_until);
}

/** Quantity-weighted catalog total (parts + oil rows, no labor). */
export function packageCatalogItemsTotal(items: PartPackageItemRow[]): number {
  let total = 0;
  for (const it of items) {
    const qty = Number(it.quantity) || 0;
    total += effectiveCatalogPriceForItem(it) * qty;
  }
  return Math.round(total * 100) / 100;
}

/** Quantity-weighted locked total (parts + oil rows, no labor). */
export function packageLockedItemsTotal(items: PartPackageItemRow[]): number {
  let total = 0;
  for (const it of items) {
    const qty = Number(it.quantity) || 0;
    total += effectiveLockedPriceForItem(it) * qty;
  }
  return Math.round(total * 100) / 100;
}
