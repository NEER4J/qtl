// The three ways an oil (or coolant) is sold — Bulk, Gallon, Retail — each with
// its own part number, price and MHSW on Settings → Pricing → Oil types (client
// call 2026-11-30, migration 0170). Plain module: the sales form runs it in the
// browser and the auto-line reconcile uses it too.
//
// Prices live with the picker's rate rule (oilLineRate in
// components/sales/oil-picker-button.tsx); this file is the part number and the
// MHSW.

import type { OilSellOption, OilType } from "@/lib/db/types";

export const OIL_SELL_OPTIONS: readonly OilSellOption[] = ["bulk", "gallon", "retail"];

export const OIL_SELL_OPTION_LABEL: Record<OilSellOption, string> = {
  bulk: "Bulk",
  gallon: "Gallon",
  retail: "Retail",
};

type OilPartNumbers = Pick<OilType, "code" | "bulk_part_number" | "gallon_part_number" | "retail_part_number">;
type OilMhsw = Pick<OilType, "mhsw_bulk_per_litre" | "mhsw_gallon_per_jug" | "mhsw_retail_per_litre">;

/** Suffix on the automatic part number of an option left blank. Bulk has
 *  none: it is the oil's code, as migration 0170 started it. */
export const OIL_PART_SUFFIX: Record<OilSellOption, string> = {
  bulk: "",
  gallon: "-GAL",
  retail: "-RTL",
};

/** The part number an option gets when none is typed: the oil's code plus the
 *  option's suffix (client 2026-12-02), e.g. 15W40-GAL. Null with no code. */
export function autoOilPartNumber(code: string | null | undefined, option: OilSellOption): string | null {
  const c = code?.trim();
  return c ? `${c}${OIL_PART_SUFFIX[option]}` : null;
}

/** The part number this oil is sold under as `option`: the one set on the oil,
 *  else the automatic one (see autoOilPartNumber). */
export function oilPartNumber(oil: OilPartNumbers, option: OilSellOption): string | null {
  const n =
    option === "gallon"
      ? oil.gallon_part_number
      : option === "retail"
        ? oil.retail_part_number
        : oil.bulk_part_number;
  return n?.trim() ? n.trim() : autoOilPartNumber(oil.code, option);
}

/**
 * MHSW per unit of an oil line: per litre for bulk and retail, per jug for
 * gallon. Before 0170 an oil has none of its own: bulk then uses the 0169
 * per-litre setting (`fallbackPerLitre`) as it did, and gallon is 0 as it was.
 * Retail with nothing set follows bulk.
 */
export function oilMhswRate(oil: OilMhsw, option: OilSellOption, fallbackPerLitre = 0): number {
  const bulk = oil.mhsw_bulk_per_litre != null ? Number(oil.mhsw_bulk_per_litre) : Number(fallbackPerLitre);
  let rate: number;
  if (option === "gallon") rate = Number(oil.mhsw_gallon_per_jug ?? 0);
  else if (option === "retail") {
    rate = oil.mhsw_retail_per_litre != null ? Number(oil.mhsw_retail_per_litre) : bulk;
  } else rate = bulk;
  return Number.isFinite(rate) && rate > 0 ? rate : 0;
}

/**
 * MHSW for ONE of a Trans & Diff service: the fluid(s) it uses × each fluid's
 * MHSW. Only a Coolant Flush for now (client 2026-11-30: coolant carries MHSW;
 * trans / diff fluids not confirmed). Its fluid quantity is in gallons (jugs)
 * unless the service is set to bulk. Both fluids count, as both are charged.
 * Recorded on the line as mhsw_unit when the service is added.
 */
export function transServiceMhswUnit(
  service: {
    service_kind: string;
    container: "bulk" | "gallon" | "pail" | null;
    oil_type_id: string | null;
    litres: number | null;
    oil_type_id_2: string | null;
    litres_2: number | null;
  },
  oilTypes: readonly (OilMhsw & { id: string })[],
  fallbackPerLitre = 0,
): number {
  if (service.service_kind !== "coolant_flush") return 0;
  const option: OilSellOption = service.container === "bulk" ? "bulk" : "gallon";
  let total = 0;
  for (const [id, qty] of [
    [service.oil_type_id, service.litres],
    [service.oil_type_id_2, service.litres_2],
  ] as const) {
    const oil = id ? oilTypes.find((o) => o.id === id) : undefined;
    const n = Number(qty) || 0;
    if (!oil || n <= 0) continue;
    total += n * oilMhswRate(oil, option, fallbackPerLitre);
  }
  return Math.round(total * 100) / 100;
}
