// Stock-sufficiency helpers for sales — "don't let the sale go through if the
// item isn't in stock" (client 2026-07-23). Shared by createSalesJob /
// updateSalesJob in lib/actions/sales.ts, which run this BEFORE writing
// anything so a shortfall never leaves a half-created job behind.
//
// NOTE: this is a plain server-side module, NOT a "use server" file. A Server
// Actions file may only export async functions, and these are internal
// helpers (a sync formatter + a client-taking query), not client-callable
// actions — so they live here and are imported by inventory.ts / sales.ts.
import type { createClient } from "@/lib/supabase/server";
import { isMhswCategoryName } from "@/lib/utils/mhsw";

export interface StockConsumingLine {
  part_id?: string | null;
  oil_type_id?: string | null;
  quantity: number;
  unit_price: number;
  /** Customer-supplied lines never draw on the shop's own stock. */
  is_customer_supplied?: boolean;
  /** A standalone gallon oil line counts JUGS and draws on the jug stock (0173). */
  oil_container?: "bulk" | "gallon" | "retail" | null;
  /** Package oil quantity is an item count, never scaled by jug size. */
  package_group?: string | null;
}

export interface StockShortfall {
  kind: "part" | "oil";
  id: string;
  label: string;
  /** Net additional quantity this save would need beyond what's on hand. */
  required: number;
  available: number;
  unit: string;
}

/** A standalone gallon line — counted in jugs against oil_location_jugs, the same
 *  rule as the stock trigger (0173). Package oil is litres, as before. */
function isJugLine(line: StockConsumingLine): boolean {
  return Boolean(line.oil_type_id) && line.oil_container === "gallon" && !line.package_group;
}

/**
 * Net "how much MORE of this part/oil would this save consume" per catalogue
 * item. A return/credit line (unit_price < 0) gives stock back, so it's
 * netted as negative consumption rather than ignored. Oil is counted in litres,
 * gallon oil in jugs (key "jug:").
 */
function netConsumptionByKey(lines: StockConsumingLine[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const line of lines) {
    if (line.is_customer_supplied) continue;
    const key = line.part_id
      ? `part:${line.part_id}`
      : line.oil_type_id
        ? `${isJugLine(line) ? "jug" : "oil"}:${line.oil_type_id}`
        : null;
    if (!key) continue;
    const qty = Number(line.quantity) || 0;
    const signed = Number(line.unit_price) < 0 ? -qty : qty;
    map.set(key, (map.get(key) ?? 0) + signed);
  }
  return map;
}

/**
 * Compares the NET change in stock requirement (new lines minus old lines —
 * so editing an existing job doesn't double-count what it's already
 * reserved) against on-hand qty at `locationId`. Returns one entry per
 * catalogue item that would go short; empty array means the save is safe to
 * proceed.
 */
export async function findStockShortfalls(
  supabase: Awaited<ReturnType<typeof createClient>>,
  locationId: string,
  newLines: StockConsumingLine[],
  oldLines: StockConsumingLine[] = [],
): Promise<StockShortfall[]> {
  const newMap = netConsumptionByKey(newLines);
  const oldMap = netConsumptionByKey(oldLines);

  const netNeeded = new Map<string, number>();
  for (const [key, qty] of newMap) {
    const net = qty - (oldMap.get(key) ?? 0);
    if (net > 0.0001) netNeeded.set(key, net);
  }
  if (netNeeded.size === 0) return [];

  const partIds = [...netNeeded.keys()]
    .filter((k) => k.startsWith("part:"))
    .map((k) => k.slice(5));
  const oilIds = [...netNeeded.keys()]
    .filter((k) => k.startsWith("oil:"))
    .map((k) => k.slice(4));
  const jugIds = [...netNeeded.keys()]
    .filter((k) => k.startsWith("jug:"))
    .map((k) => k.slice(4));

  const [
    { data: partStock, error: partStockErr },
    { data: partNames, error: partNamesErr },
    { data: oilStock, error: oilStockErr },
    { data: oilNames, error: oilNamesErr },
  ] = await Promise.all([
    partIds.length
      ? supabase
          .from("part_location_stock")
          .select("part_id, qty")
          .eq("location_id", locationId)
          .in("part_id", partIds)
      : Promise.resolve({ data: [], error: null }),
    partIds.length
      ? supabase
          .from("parts")
          .select("id, brand, part_number, part_categories:category_id(name)")
          .in("id", partIds)
      : Promise.resolve({ data: [], error: null }),
    oilIds.length
      ? supabase
          .from("oil_location_stock")
          .select("oil_type_id, qty")
          .eq("location_id", locationId)
          .in("oil_type_id", oilIds)
      : Promise.resolve({ data: [], error: null }),
    oilIds.length + jugIds.length
      ? supabase.from("oil_types").select("id, code, name").in("id", [...oilIds, ...jugIds])
      : Promise.resolve({ data: [], error: null }),
  ]);

  // Jugs are only checked where they are being counted (a row exists) — an oil
  // nobody has counted yet never blocks a sale (0173). Before the migration
  // there is no table at all, so nothing is checked.
  const jugStockMap = new Map<string, number>();
  if (jugIds.length) {
    const { data: jugStock, error: jugStockErr } = await supabase
      .from("oil_location_jugs")
      .select("oil_type_id, qty")
      .eq("location_id", locationId)
      .in("oil_type_id", jugIds);
    const missingTable =
      (jugStockErr as { code?: string } | null)?.code === "PGRST205" ||
      (jugStockErr as { code?: string } | null)?.code === "42P01";
    if (jugStockErr && !missingTable) throw jugStockErr;
    for (const r of jugStock ?? []) jugStockMap.set(r.oil_type_id as string, Number(r.qty));
  }
  if (partStockErr) throw partStockErr;
  if (partNamesErr) throw partNamesErr;
  if (oilStockErr) throw oilStockErr;
  if (oilNamesErr) throw oilNamesErr;

  const partStockMap = new Map(
    (partStock ?? []).map((r) => [r.part_id as string, Number(r.qty)]),
  );
  const partLabelMap = new Map(
    (partNames ?? []).map((p) => [p.id as string, `${p.brand} ${p.part_number}`]),
  );
  // MHSW is a fee, not stock (client 2026-11-19) — never short.
  type CatJoin = { name: string | null } | { name: string | null }[] | null;
  const nonStockPartIds = new Set(
    (partNames ?? [])
      .filter((p) => {
        const c = (p as { part_categories?: CatJoin }).part_categories;
        return isMhswCategoryName(Array.isArray(c) ? c[0]?.name : c?.name);
      })
      .map((p) => p.id as string),
  );
  const oilStockMap = new Map(
    (oilStock ?? []).map((r) => [r.oil_type_id as string, Number(r.qty)]),
  );
  const oilLabelMap = new Map(
    (oilNames ?? []).map((o) => [o.id as string, `${o.code} — ${o.name}`]),
  );

  const shortfalls: StockShortfall[] = [];
  for (const [key, required] of netNeeded) {
    const isPart = key.startsWith("part:");
    const isJug = key.startsWith("jug:");
    const id = key.slice(isPart ? 5 : 4);
    if (isPart && nonStockPartIds.has(id)) continue;
    if (isJug && !jugStockMap.has(id)) continue; // jugs not counted yet
    const available = isPart
      ? (partStockMap.get(id) ?? 0)
      : isJug
        ? (jugStockMap.get(id) ?? 0)
        : (oilStockMap.get(id) ?? 0);
    if (required > available + 0.0001) {
      const base = (isPart ? partLabelMap.get(id) : oilLabelMap.get(id)) ?? "Unknown item";
      shortfalls.push({
        kind: isPart ? "part" : "oil",
        id,
        label: isJug ? `${base} (gallon)` : base,
        required,
        available,
        unit: isPart ? "" : isJug ? " gal" : "L",
      });
    }
  }
  return shortfalls;
}

export function formatStockShortfalls(shortfalls: StockShortfall[]): string {
  // Gallon lines make fractional litres (3 × 4.546) — keep the message readable.
  const n = (v: number) => Number(v.toFixed(2));
  const lines = shortfalls.map(
    (s) =>
      `${s.label}: need ${n(s.required)}${s.unit}, have ${n(s.available)}${s.unit}`,
  );
  return `Not enough stock to complete this sale — ${lines.join("; ")}.`;
}
