"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { fetchAllRows, fetchAllRowsParallel } from "@/lib/supabase/fetch-all";
import { requireProfile } from "@/lib/auth/require";
import { wrapAction } from "@/lib/actions/_utils";
import type {
  EngineFilter,
  EngineFilterOption,
  EngineType,
  OilGroup,
  OilType,
  Part,
  PartBrand,
  PartCategory,
  PartPackage,
  PartPackageItem,
  PartPackageItemRow,
  PartPackageWithItems,
  ServiceCost,
  StatutoryRate,
  GallonTier,
  VolumeTier,
} from "@/lib/db/types";
import {
  AddEngineFilterOptionInput,
  ApplyEngineLabourPackagesInput,
  CreateEngineTypeInput,
  CreateOilGroupInput,
  CreateOilTypeInput,
  OIL_BUY_MHSW_FIELDS,
  OIL_SELL_OPTION_FIELDS,
  CreatePartBrandInput,
  CreatePartCategoryInput,
  CreatePartInput,
  CreatePartPackageInput,
  CreateServiceCostInput,
  CreateTransmissionServiceInput,
  CreateVolumeTierInput,
  DeleteEngineFilterInput,
  DeleteEngineTypeInput,
  MergeEngineTypesInput,
  DeleteVolumeTierInput,
  LockOilPricesInput,
  LockPartPackageInput,
  MergePartPackagePricesInput,
  RemoveEngineFilterOptionInput,
  SetEngineLabourPackageInput,
  ToggleActiveInput,
  UnlockOilPricesInput,
  UnlockPartPackageInput,
  UpdateEngineFilterOptionInput,
  UpdateEngineTypeInput,
  SetOilGroupMembersInput,
  UpdateOilGroupInput,
  UpdateOilTypeInput,
  UpdatePartBrandInput,
  UpdatePartCategoryInput,
  UpdatePartInput,
  UpdatePartPackageInput,
  UpdateServiceCostInput,
  UpdateTransmissionServiceInput,
  SetGallonTiersInput,
  UpdateVolumeTierInput,
  UpsertEngineFilterInput,
} from "@/lib/schemas/pricing";
import {
  effectiveCatalogPriceForItem,
  isLockDateLive,
  isPartPackageLocked,
} from "@/lib/utils/package-pricing";
import { normalizePartPricing } from "@/lib/utils/part-pricing";
import { computePartSellTiers } from "@/lib/utils/part-sell-prices";
import { oilLabel } from "@/lib/utils/oil-labels";
import {
  matchEngineToPackage,
  type MatchConfidence,
  type MatchablePackage,
} from "@/lib/utils/engine-package-match";
import {
  REFERENCE_TAGS,
  getCachedActiveEngineTypes,
  getCachedEngineFilterOptions,
  getCachedActiveOilGroups,
  getCachedActiveOilTypes,
  getCachedActivePartBrands,
  getCachedActivePartCategories,
  getCachedAppSettings,
  getCachedServiceCosts,
  getCachedGallonTiers,
  getCachedVolumeTiers,
  revalidateReference,
} from "@/lib/cache/reference";
import { applyPartsSearch, orFilterValue } from "@/lib/utils/parts-search";
import { jugsFor } from "@/lib/utils/oil-rate";
import {
  gallonTierFor,
  hasGallonTiers,
  volumeTierPremium,
  type GallonTierRow,
  type VolumeTierRow,
} from "@/lib/utils/oil-tier";
import { costBucketFor } from "@/lib/utils/cost-bucket";
import {
  engineRowKey,
  expandEngineRows,
  groupFilterOptions,
  type EnginePricingRow,
} from "@/lib/utils/engine-rows";
import { TRANSMISSION_KIND_LABEL } from "@/lib/utils/transmission";

/**
 * True when a Postgres/PostgREST error just means "that table isn't there yet".
 *
 * The oil price-lock tables ship in migration 0122; until it's applied the
 * pricing pages must still render (minus the lock UI) instead of 500-ing.
 */
function isMissingRelation(err: { code?: string } | null): boolean {
  return err?.code === "PGRST205" || err?.code === "42P01";
}

/** True when the error means "that column isn't there yet" — same idea, for a
 *  column a pending migration adds to a table that already exists. */
function isMissingColumn(
  err: { code?: string; message?: string } | null,
  column: string,
): boolean {
  if (!err || (err.code !== "PGRST204" && err.code !== "42703")) return false;
  return (err.message ?? "").includes(column);
}

const NEEDS_0150 =
  "Filter options need migration 0150_engine_filter_options.sql — apply it to the database, then try again.";

/**
 * Every engine's filter options (migration 0150). [] until the table exists, so
 * every engine prices as a single row — exactly how it worked before.
 */
async function loadEngineFilterOptions(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<EngineFilterOption[]> {
  const { data, error } = await supabase
    .from("engine_filter_options")
    .select("id, engine_type_id, package_id, label, oil_capacity_litres, sort_order");
  if (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
  return (data ?? []) as EngineFilterOption[];
}

// ============================================================================
// Engine → part package, and the fuel + grease that package consumes.
//
// Both oil pages need this and used to disagree: /pricing/oil-detail read real
// per-package fuel and grease, while /pricing/oil-grid/detail showed a single
// flat service_costs row (code ilike '%grease%') repeated for every engine —
// and no such row exists, so that column was blank for all 69 engines, with no
// fuel column at all. One resolver now feeds both. (client 2026-08-31.)
// ============================================================================

export type LabourPackageRow = {
  id: string;
  name: string;
  labor_selling_price: number;
  active: boolean;
};

/**
 * What one job's package holds, in dollars, bucketed by part category
 * (part_categories.cost_bucket, 0147 — see lib/utils/cost-bucket.ts).
 * `filter_items` counts the filter lines, so a package that lists no filters
 * can be told apart from one whose filters cost $0.
 */
export type PackageExtras = { fuel: number; grease: number; filter: number; filter_items: number };

const NO_EXTRAS: PackageExtras = { fuel: 0, grease: 0, filter: 0, filter_items: 0 };

export type EnginePackageMatch = {
  pkg: LabourPackageRow | null;
  /** How we got there: the explicit 0130 link, the legacy name match, or nothing. */
  source: "package" | "package-name-match" | "parts";
  /** Null when no package resolved — the job's usage is unknown, not zero. */
  extras: PackageExtras | null;
};

/** Case- and whitespace-insensitive key, used for both package lookups. */
const normPackageName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Loads every package plus the fuel/grease inside it, and returns the lookup
 * both oil pages use to get from an engine to those numbers.
 *
 * Fuel and grease live ONLY in `part_package_items` — `engine_filters` holds
 * filters and nothing else — which is why they were missing from the pricing
 * pages while the Excel tabs carried a combined "Fuel / Grease" cost column all
 * along. They run $6–$10 a job, straight off the profit line.
 *
 * Each item lands in the bucket its part CATEGORY says (costBucketFor):
 * "Fuel Filter" and "Fuel Separator" are filters, only the bare "Fuel" (diesel
 * treatment, per litre) and "Grease" (per kg) categories are fuel and grease.
 * Filters are summed too — the Oil detail page takes an engine's filter cost
 * from its package (client 2026-09-15: "pull filter pricing from packages,
 * same as fuel / grease / labour", with the package's quantities, so LF17503
 * × 2 counts twice). Cost basis is cost × quantity throughout (Sell MHSW is
 * charged on the job's own MHSW line since 0169).
 *
 * Engine → package resolves by the explicit `engine_types.labour_package_id`
 * link (migration 0130) first, then falls back to an exact engine-name ==
 * package-name match for engines nobody has linked. That name match only ever
 * covered 27 of 69 engines — the gap 0130 exists to close — so it stays purely
 * as a fallback and an unlinked engine reports `extras: null`, not $0.
 */
/** Every package with the fuel/grease it consumes, plus the two lookups. */
async function loadPackagesWithExtras(supabase: Awaited<ReturnType<typeof createClient>>) {
  const [packagesRes, items] = await Promise.all([
    // Inactive packages are included so an explicit link to one still resolves
    // instead of silently dropping to the fallback.
    supabase.from("part_packages").select("id, name, labor_selling_price, active"),
    loadPackageItemCosts(supabase),
  ]);
  if (packagesRes.error) throw packagesRes.error;

  const rows = ((packagesRes.data ?? []) as LabourPackageRow[]).map((p) => ({
    ...p,
    labor_selling_price: Number(p.labor_selling_price) || 0,
  }));
  const byId = new Map<string, LabourPackageRow>();
  const byName = new Map<string, LabourPackageRow>();
  for (const p of rows) {
    byId.set(p.id, p);
    if (p.active) byName.set(normPackageName(p.name), p);
  }

  const extrasByPackage = new Map<string, PackageExtras>();
  for (const it of items) {
    if (!it.parts) continue; // oil / Trans & Diff lines — not a part category
    const bucket = costBucketFor(it.parts.part_categories);
    if (bucket !== "filter" && bucket !== "fuel" && bucket !== "grease") continue;
    const line = Number(it.parts.cost) * (Number(it.quantity) || 0);
    const slot = extrasByPackage.get(it.package_id) ?? { ...NO_EXTRAS };
    if (bucket === "filter") {
      slot.filter += line;
      slot.filter_items += 1;
    } else if (bucket === "fuel") slot.fuel += line;
    else slot.grease += line;
    extrasByPackage.set(it.package_id, slot);
  }

  return { rows, byId, byName, extrasByPackage };
}

type PackageItemCostRow = {
  package_id: string;
  quantity: number;
  parts: {
    cost: number;
    mhsw_fee: number;
    // `*` rather than naming cost_bucket: before migration 0147 the column
    // isn't there and costBucketFor falls back to the category name.
    part_categories: { name?: string | null; cost_bucket?: string | null } | null;
  } | null;
};

/**
 * Every package item's part cost and category. Paged, because PostgREST caps
 * one response at 1,000 rows whatever .limit() asks for — past that, packages
 * would silently lose items and under-count their filters, fuel and grease.
 */
async function loadPackageItemCosts(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<PackageItemCostRow[]> {
  const PAGE = 1000;
  const out: PackageItemCostRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("part_package_items")
      .select("id, package_id, quantity, parts:part_id(cost, mhsw_fee, part_categories:category_id(*))")
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...((data ?? []) as unknown as PackageItemCostRow[]));
    if ((data ?? []).length < PAGE) return out;
  }
}

async function loadEnginePackages(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<
  (engine: {
    manufacturer: string;
    model: string;
    labour_package_id?: string | null;
  }) => EnginePackageMatch
> {
  const { byId, byName, extrasByPackage } = await loadPackagesWithExtras(supabase);

  return (engine) => {
    const linked = engine.labour_package_id ? byId.get(engine.labour_package_id) ?? null : null;
    const named = linked
      ? null
      : byName.get(normPackageName(`${engine.manufacturer} ${engine.model}`)) ?? null;
    const pkg = linked ?? named;
    return {
      pkg,
      source: linked ? "package" : named ? "package-name-match" : "parts",
      extras: pkg ? extrasByPackage.get(pkg.id) ?? { ...NO_EXTRAS } : null,
    };
  };
}

// ============================================================================
// Read-only catalog queries — RLS already allows SELECT to all authenticated.
// Cost columns are stripped from the response for non-owners.
// ============================================================================

const CUSTOMER_VIEW_HIDDEN_KEYS: (keyof Part)[] = ["cost", "mhsw_fee", "margin_value"];

// Shape returned by Supabase when we select a parts row joined to its category.
type PartJoinRow = Omit<Part, "category" | "unit_of_measure"> & {
  part_categories: {
    name: string;
    unit_of_measure: Part["unit_of_measure"];
  } | null;
};

const PART_SELECT = "*, part_categories:category_id(name, unit_of_measure)";

function mergePartCategory<T extends PartJoinRow>(
  row: T,
): T & Pick<Part, "category" | "unit_of_measure"> {
  const cat = row.part_categories;
  return {
    ...row,
    category: cat?.name ?? "",
    unit_of_measure: cat?.unit_of_measure ?? "pcs",
  };
}

export async function listOilTypes(): Promise<OilType[]> {
  return (await getCachedActiveOilTypes()) as OilType[];
}

/** Active engines, each with the filter options it is sold with (if any). */
export async function listEngineTypes(): Promise<EngineType[]> {
  const [engines, options] = await Promise.all([
    getCachedActiveEngineTypes(),
    getCachedEngineFilterOptions(),
  ]);
  const byEngine = groupFilterOptions(options as EngineFilterOption[]);
  return (engines as EngineType[]).map((e) => ({
    ...e,
    filter_options: byEngine.get(e.id) ?? [],
  }));
}

export interface PriceListRow extends Part {
  service_cost_name: string | null;
}

export async function listParts(filter?: {
  category_id?: string;
  brand?: string;
  q?: string;
}): Promise<PriceListRow[]> {
  const profile = await requireProfile();
  const supabase = await createClient();

  type Row = PartJoinRow & { service_costs: { name: string } | null };
  // Paged past the 1,000-row cap, as in listAllParts.
  const data = await fetchAllRowsParallel<Row>((from, to, count) => {
    let q = supabase
      .from("parts")
      .select(`${PART_SELECT}, service_costs:service_cost_id(name)`, { count })
      .eq("active", true)
      .order("brand")
      .order("part_number")
      .order("id");

    if (filter?.category_id) q = q.eq("category_id", filter.category_id);
    if (filter?.brand) q = q.eq("brand", filter.brand);
    // Shared safe search (delimiter-proof, also covers brand) — mirrors
    // getAllFilterSellPrices; the old raw `.or()` missed brand and broke on
    // PostgREST delimiters , . : ( ). (client 2026-06-30 — search "not working".)
    q = applyPartsSearch(q, filter?.q, ["part_number", "description", "brand"]);
    return q.range(from, to);
  });

  const hideCost = (profile.role !== "owner" && profile.role !== "co_owner");
  return data.map((r) => {
    const merged = mergePartCategory(r);
    const row: PriceListRow = {
      ...normalizePartPricing(merged),
      service_cost_name: r.service_costs?.name ?? null,
    };
    if (hideCost) {
      for (const k of CUSTOMER_VIEW_HIDDEN_KEYS) (row as unknown as Record<string, unknown>)[k] = 0;
    }
    return row;
  });
}

export async function listServiceCosts(): Promise<ServiceCost[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("service_costs")
    .select("*")
    .eq("active", true)
    .order("name");
  if (error) throw error;
  return (data ?? []) as ServiceCost[];
}

export async function listVolumeTiers(): Promise<VolumeTier[]> {
  // Cached across requests (every sales job form reads it); pricing writes
  // clear it through revalidatePricing.
  return (await getCachedVolumeTiers()) as VolumeTier[];
}

/** Tiers by whole jugs, for oil changes poured from gallons (0175). Null until
 *  that migration is applied. */
export async function listGallonTiers(): Promise<GallonTier[] | null> {
  return (await getCachedGallonTiers()) as GallonTier[] | null;
}

// ============================================================================
// Oil-change price grid — engines × oil types, using the SQL function
// oil_change_price(engine, oil, container).
// ============================================================================

export interface PriceGridCell {
  engine_id: string;
  /** The filter option this row is, on an engine that has them. */
  option_id: string | null;
  oil_type_id: string;
  bulk: number | null;
  /** Gallon price BEFORE tax. */
  gallon: number | null;
  /** Gallon price WITH HST applied — null when oil_types.is_taxable is false. */
  gallon_with_tax: number | null;
}

export async function getOilChangeGrid(): Promise<{
  /** One per engine, or per filter option of an engine that has them. */
  rows: EnginePricingRow[];
  oilTypes: OilType[];
  /** Keyed `${row.key}|${oil_type_id}`. */
  cells: Map<string, PriceGridCell>;
  hstRate: number;
}> {
  const supabase = await createClient();

  // Priced by the same code as Oil detail (loadOilPricingData / priceOilRows):
  // package labour and filters, the oil group's rate, tier premium, manual
  // prices and live locks. That is what a sale charges, so the grid and the
  // print list show it too. They used to run a cost-up formula of their own
  // that ignored groups and packages (client 2026-11-02).
  const [data, settingsRes] = await Promise.all([
    loadOilPricingData(supabase),
    supabase.from("app_settings").select("hst_rate").eq("id", 1).single(),
  ]);
  const hstRate = Number(settingsRes.data?.hst_rate ?? 0.13);

  const oilTypes = (data.oilTypesRes.data ?? []) as OilType[];
  const rows = expandEngineRows((data.enginesRes.data ?? []) as EngineType[], data.filterOptions);

  const cells = new Map<string, PriceGridCell>();
  for (const o of oilTypes) {
    const bulkByRow = new Map(priceOilRows(data, o, "bulk").rows.map((r) => [r.row_key, r.selling]));
    const gallonByRow = new Map(priceOilRows(data, o, "gallon").rows.map((r) => [r.row_key, r.selling]));
    for (const row of rows) {
      const capacity = Number(row.engine.oil_capacity_litres);
      const priced = Number.isFinite(capacity) && capacity > 0;
      const bulk = priced ? bulkByRow.get(row.key) ?? null : null;
      const gallon = priced ? gallonByRow.get(row.key) ?? null : null;
      // Item #21 — apply HST when the oil type is flagged taxable.
      const gallon_with_tax =
        gallon != null && o.is_taxable ? Math.round(gallon * (1 + hstRate) * 100) / 100 : null;
      cells.set(`${row.key}|${o.id}`, {
        engine_id: row.engine_id,
        option_id: row.option_id,
        oil_type_id: o.id,
        bulk,
        gallon,
        gallon_with_tax,
      });
    }
  }

  return { rows, oilTypes, cells, hstRate };
}

// ============================================================================
// "All Filter Sell Price" — mirrors the eponymous Excel tab. Computes the 4
// service-mode prices per filter (see computePartSellTiers for the source).
//
//   Over the Counter = List price (cost + margin; MHSW is its own job line)
//   With Service     = Total cost (incl. Buy MHSW) + Service charge  (may be −)
//   Without Service  = Linked labour (service_cost) + List price
//   Customer Supplies = customer_supplies_labour (flat — customer brings their own filter)
//
// "Service charge" is the app_settings.counter_premium default (per-part
// override on parts.counter_premium); customer_supplies_labour is likewise
// configurable so the owner can tune them without touching code.
// ============================================================================

export interface FilterSellPriceRow {
  id: string;
  part_number: string;
  brand: string;
  category: string;
  /** For the page's category filter, which matches in the browser. */
  category_id: string | null;
  description: string | null;
  list_price: number;
  cost: number;
  mhsw_fee: number;
  service_cost: number;
  service_cost_name: string | null;
  /** null when the part has no cost data — UI shows "—" instead of $-0.01. */
  without_service: number | null;
  with_service: number | null;
  over_counter: number | null;
  customer_supplies: number;
  /** Full list of customer-supplies options (≥1); the All-filter page shows them all. */
  customer_supplies_options: number[];
  /** Tiers held at a fixed price (parts.*_price override) rather than computed.
   *  Surfaced so the list shows WHY a price ignores cost/margin edits. */
  fixed_tiers: { without_service: boolean; with_service: boolean; over_counter: boolean };
  /** Bundled in a package. The list shows the calculated With Service price, but
   *  adding this part to a job on its own charges $0 for it (the package already
   *  did), so the row is marked rather than leaving the two surfaces to disagree
   *  silently. */
  in_package: boolean;
}

export async function getAllFilterSellPrices(filter?: {
  category_id?: string;
  brand?: string;
  q?: string;
}): Promise<{
  rows: FilterSellPriceRow[];
  counter_premium: number;
  customer_supplies_labour: number;
  effective_date: string | null;
}> {
  const supabase = await createClient();

  type Row = PartJoinRow & {
    service_costs: { name: string; cost: number } | null;
    without_service_price: number | null;
    with_service_price: number | null;
    over_counter_price: number | null;
    in_package: boolean;
  };
  const [partRows, settingsRes] = await Promise.all([
    // Paged past the 1,000-row cap, as in listAllParts.
    fetchAllRowsParallel<Row>((from, to, count) => {
      let q = supabase
        .from("parts")
        .select(`${PART_SELECT}, service_costs:service_cost_id(name, cost)`, { count })
        .eq("active", true)
        .order("brand")
        .order("part_number")
        .order("id");
      if (filter?.category_id) q = q.eq("category_id", filter.category_id);
      if (filter?.brand) q = q.eq("brand", filter.brand);
      q = applyPartsSearch(q, filter?.q, [
        "part_number",
        "description",
        "brand",
      ]);
      return q.range(from, to);
    }),
    supabase
      .from("app_settings")
      .select("counter_premium, customer_supplies_labour, price_list_effective_date")
      .eq("id", 1)
      .single(),
  ]);
  const counterPremium = Number(settingsRes.data?.counter_premium ?? 10);
  const customerSuppliesLabour = Number(settingsRes.data?.customer_supplies_labour ?? 20);
  const effectiveDate = settingsRes.data?.price_list_effective_date ?? null;

  const rows: FilterSellPriceRow[] = partRows.map((r) => {
    const merged = mergePartCategory(r);
    const part = normalizePartPricing(merged);
    const svcCost = Number(r.service_costs?.cost ?? 0);
    // Per-part overrides + per-part counter/labour (fall back to global) — see
    // computePartSellTiers. The override columns are populated from the Excel
    // "All Filter Sell Price" tab (see supabase/seed/may2026_*.sql).
    const tiers = computePartSellTiers(
      part,
      svcCost,
      counterPremium,
      customerSuppliesLabour,
    );
    const withSvc = tiers.with_service;
    const withoutSvc = tiers.without_service;
    const overCounter = tiers.over_counter;
    const customerSupplies = tiers.customer_supplies;
    return {
      id: part.id,
      part_number: part.part_number,
      brand: part.brand,
      category: part.category,
      category_id: part.category_id ?? null,
      description: part.description,
      list_price: Number(part.list_price),
      cost: Number(part.cost),
      mhsw_fee: Number(part.mhsw_fee),
      service_cost: svcCost,
      service_cost_name: r.service_costs?.name ?? null,
      without_service: withoutSvc,
      with_service: withSvc,
      over_counter: overCounter,
      customer_supplies: customerSupplies,
      customer_supplies_options: tiers.customer_supplies_options,
      fixed_tiers: {
        without_service: r.without_service_price != null,
        with_service: r.with_service_price != null,
        over_counter: r.over_counter_price != null,
      },
      in_package: r.in_package === true,
    };
  });

  return {
    rows,
    counter_premium: counterPremium,
    customer_supplies_labour: customerSuppliesLabour,
    effective_date: effectiveDate,
  };
}

// ============================================================================
// Per-oil pricing detail (mirrors the "15W40", "10W30", ... tabs).
//
// One row per engine, columns: Selling, Cost, Filter Cost, Oil Cost, Fuel,
// Grease, Profit, Cost%, Profit%. The selling-price column is the same
// .99-rounded number the Oil-Change grid surfaces; cost columns are admin-only.
// ============================================================================

export interface OilDetailRow {
  /** Unique per row — the option's id, or the engine's when it has none. */
  row_key: string;
  engine_id: string;
  /** The filter option this row is, on an engine that has them. */
  option_id: string | null;
  engine_name: string;
  oil_capacity_litres: number;
  selling: number | null;
  /** True when `selling` came from an engine_sell_prices override (vs cost-up). */
  is_override: boolean;
  /** ID of the engine_sell_prices row backing the override (null if cost-up). */
  override_id: string | null;
  /**
   * PROPOSED selling price = total cost (filter + oil + fuel + grease) + tier
   * premium + labour, exactly as entered (no .99 round-up). Shown in its own column
   * next to the live Selling price so the owner can verify it before we make
   * it the price. (client 2026-08-07.)
   */
  computed_selling: number | null;
  /** Snapshot from a live price lock; null when this page isn't locked. */
  locked_price: number | null;
  filter_cost: number;
  oil_cost: number;
  /** Diesel/fuel treatment used on the job, from the engine's package. */
  fuel_cost: number;
  /** Grease used on the job, from the engine's package. */
  grease_cost: number;
  /** False when no package resolved, so fuel/grease are unknown rather than $0. */
  extras_known: boolean;
  /** Where filter_cost came from: the filters in the engine's package, or — for
   *  an engine with no package, or one that lists no filters — the filter set
   *  wired to the engine itself (engine_filters). Never both added together. */
  filter_source: "package" | "engine_filters";
  /** The labour charge for this engine's oil change (the Labour column). */
  service_cost: number;
  /** Where `service_cost` came from — a linked package, a name match, or the
   *  summed part service-costs (the last is a fallback, not a package price). */
  service_cost_source: "package" | "package-name-match" | "parts";
  /** Name of the package `service_cost` came from; null for the parts fallback. */
  service_cost_package: string | null;
  /** The volume tier premium charged on top — profit, not a cost. */
  volume_tier_premium: number;
  /** filter + oil + fuel + grease. Labour and the tier premium are not in it. */
  total_cost: number;
  /** selling − total_cost, so it carries the labour charge AND the tier premium.
   *  null when selling is null (no data to compute against). */
  profit: number | null;
  cost_pct: number | null;     // 0..1
  profit_pct: number | null;   // 0..1
}

export interface OilPriceLockInfo {
  id: string;
  oil_type_id: string;
  container: "bulk" | "gallon";
  lock_until: string;
  /** True while lock_until is today or later. */
  is_live: boolean;
  /** How many rows the snapshot covers. */
  item_count: number;
}

export interface OilDetailResponse {
  oil_type: OilType;
  container: "bulk" | "gallon";
  rows: OilDetailRow[];
  /** All oil types (for the page selector). */
  oil_types: OilType[];
  /** The price lock for this (oil type, container), live or expired. */
  lock: OilPriceLockInfo | null;
  /** False until migration 0122 creates the lock tables — hides the lock UI. */
  lock_supported: boolean;
  /** Active group this oil is priced by, when its rate is set: Selling is then
   *  the Computed price at the group rate, shared by every grade in it. In
   *  highest-cost mode `anchor` is the dearest grade every other one follows. */
  price_group: {
    id: string;
    name: string;
    anchor: { code: string; name: string } | null;
  } | null;
  /** False until migration 0130 adds engine_types.labour_package_id. */
  labour_link_supported: boolean;
  /** Engines whose Labour is the parts fallback, not a package charge. */
  unlinked_labour_count: number;
}

/**
 * Everything the oil price pages read, in one batch. Oil detail, the oil-change
 * grid and the print list all price from this through priceOilRows, so they
 * can't drift apart: the grid and print list had their own older cost-up
 * formula and stopped matching what a sale charges (client 2026-11-02).
 */
async function loadOilPricingData(supabase: Awaited<ReturnType<typeof createClient>>) {
  const [
    enginesRes,
    oilTypesRes,
    filtersRes,
    tiersRes,
    gallonTiers,
    overrideRows,
    matchEnginePackage,
    locksRes,
    filterOptions,
    groupsRes,
  ] =
    await Promise.all([
      supabase
        .from("engine_types")
        .select("*")
        .eq("active", true)
        .order("manufacturer")
        .order("model"),
      supabase
        .from("oil_types")
        .select("*")
        // Engine oils only — the selector chips must not list trans / diff / gear /
        // fuel fluids (they have no per-engine oil-change pricing). Matches the
        // Oil-change grid + Print list. (client 2026-06-30.)
        .eq("active", true)
        .eq("is_engine_oil", true)
        .order("name"),
      // `*` so engine_option_id comes along once migration 0150 adds it.
      supabase
        .from("engine_filters")
        .select("*, parts:part_id(cost, mhsw_fee, service_costs:service_cost_id(cost))"),
      supabase.from("volume_tiers").select("oil_type_id, min_litres, premium"),
      listGallonTiers(),
      // ~1,400 rows and growing — past the 1000-row REST cap, which .limit()
      // can't lift. Page through them (see fetchAllRows). Reading only the
      // first 1000 left every override past the cap invisible: those rows
      // showed the cost-up .99 price and ignored every edit (client 2026-10-10).
      fetchAllRows((from, to) =>
        supabase.from("engine_sell_prices").select("*").order("id").range(from, to),
      ),
      // Package labour + the fuel/grease that package consumes. The Labour
      // column shows the "Labor charge" of the package wired to the engine
      // (engine_types.labour_package_id, set in settings/pricing/engine-types).
      loadEnginePackages(supabase),
      // Every price lock (oil type + container), with its snapshots: the
      // grid prices all oils at once, Oil detail picks its own.
      supabase
        .from("oil_price_locks")
        .select("id, oil_type_id, container, lock_until, oil_price_lock_items(*)"),
      loadEngineFilterOptions(supabase),
      supabase.from("oil_groups").select("*").eq("active", true),
    ]);
  if (enginesRes.error) throw enginesRes.error;
  if (oilTypesRes.error) throw oilTypesRes.error;
  if (filtersRes.error) throw filtersRes.error;
  if (tiersRes.error) throw tiersRes.error;
  // Migration 0122 not applied yet → the page still renders, the lock UI just
  // reports itself unavailable (lock_supported below).
  const lockSupported = !locksRes.error;
  if (locksRes.error && !isMissingRelation(locksRes.error)) throw locksRes.error;


  return {
    enginesRes,
    oilTypesRes,
    filtersRes,
    tiersRes,
    gallonTiers: gallonTiers ?? [],
    overrideRows,
    matchEnginePackage,
    locksRes,
    filterOptions,
    groupsRes,
    lockSupported,
  };
}

type OilPricingData = Awaited<ReturnType<typeof loadOilPricingData>>;

/** One oil + container priced for every engine row: package labour and
 *  filters, the oil group's rate, tier premium, overrides and live locks. */
function priceOilRows(d: OilPricingData, oilType: OilType, container: "bulk" | "gallon") {
  const oilTypes = (d.oilTypesRes.data ?? []) as OilType[];
  const { enginesRes, filtersRes, tiersRes, gallonTiers, overrideRows, matchEnginePackage, locksRes, filterOptions, groupsRes } = d;

  type LockRow = {
    id: string;
    oil_type_id: string;
    container: "bulk" | "gallon";
    lock_until: string;
    oil_price_lock_items:
      | { engine_type_id: string; engine_option_id?: string | null; locked_price: number }[]
      | null;
  };
  const lockRow = ((locksRes.data ?? []) as unknown as LockRow[]).find(
    (l) => l.oil_type_id === oilType.id && l.container === container,
  );
  const lockItems = lockRow?.oil_price_lock_items ?? [];
  const lockIsLive = isLockDateLive(lockRow?.lock_until);
  // Keyed by row (engineRowKey), as are the overrides and filter costs below.
  const lockedPriceByRow = new Map<string, number>();
  for (const li of lockItems) {
    lockedPriceByRow.set(
      engineRowKey(li.engine_type_id, li.engine_option_id),
      Number(li.locked_price),
    );
  }
  const lock: OilPriceLockInfo | null = lockRow
    ? {
        id: lockRow.id,
        oil_type_id: lockRow.oil_type_id,
        container: lockRow.container,
        lock_until: lockRow.lock_until,
        is_live: lockIsLive,
        item_count: lockItems.length,
      }
    : null;

  type OverrideRow = {
    id: string;
    engine_type_id: string;
    engine_option_id?: string | null;
    oil_type_id: string;
    container: "bulk" | "gallon";
    sell_price: number;
  };
  const overrideMap = new Map<string, { id: string; price: number }>();
  for (const o of overrideRows as OverrideRow[]) {
    overrideMap.set(
      `${engineRowKey(o.engine_type_id, o.engine_option_id)}|${o.oil_type_id}|${o.container}`,
      { id: o.id, price: Number(o.sell_price) },
    );
  }

  type FilterRow = {
    engine_type_id: string;
    engine_option_id?: string | null;
    quantity: number;
    parts: {
      cost: number;
      mhsw_fee: number;
      service_costs: { cost: number } | null;
    } | null;
  };
  const enginePartCost = new Map<string, number>();
  const engineServiceCost = new Map<string, number>();
  for (const f of (filtersRes.data ?? []) as unknown as FilterRow[]) {
    if (!f.parts) continue;
    const qty = Number(f.quantity) || 0;
    const key = engineRowKey(f.engine_type_id, f.engine_option_id);
    enginePartCost.set(
      key,
      (enginePartCost.get(key) ?? 0)
        + Number(f.parts.cost) * qty,
    );
    engineServiceCost.set(
      key,
      (engineServiceCost.get(key) ?? 0)
        + Number(f.parts.service_costs?.cost ?? 0) * qty,
    );
  }

  /** The tier premium `oilId` charges on this engine: by whole jugs for gallon
   *  (0175) when it has gallon tiers, else by litres — as a sales job does. */
  const tierFor = (oilId: string, cap: number, jugs: number | null): number =>
    jugs != null && hasGallonTiers(gallonTiers as GallonTierRow[], oilId)
      ? Number(gallonTierFor(gallonTiers as GallonTierRow[], oilId, jugs)?.premium ?? 0) || 0
      : volumeTierPremium((tiersRes.data ?? []) as VolumeTierRow[], oilId, cap);

  /** Round any positive price up to the next .99. Anything ≤ 0 → null. */
  const round99 = (n: number): number | null =>
    Number.isFinite(n) && n > 0 ? Math.ceil(n) - 0.01 : null;

  const lpg = Number(oilType.litres_per_gallon);
  // An oil in an ACTIVE group is priced at the group's rate — the same rate a
  // sales job charges — so every grade in the group shows one price per engine
  // (in highest-cost mode, the dearest member's, e.g. Delo 400 XLE SB 15W40).
  // Those rows sell at the Computed figure, not a per-grade manual override.
  // A group with no rate set for this container falls back to the oil's own
  // cost, as sales lines do. (client 2026-10-16.)
  const group = oilType.oil_group_id
    ? ((groupsRes.data ?? []) as OilGroup[]).find((g) => g.id === oilType.oil_group_id) ?? null
    : null;
  let groupPerLitre: number | null = null;
  if (group) {
    if (container === "bulk") {
      groupPerLitre = group.bulk_price_per_litre != null ? Number(group.bulk_price_per_litre) : null;
    } else if (group.pricing_mode === "highest_cost") {
      groupPerLitre = group.gallon_price_per_litre != null ? Number(group.gallon_price_per_litre) : null;
    } else if (group.gallon_price_per_container != null && lpg > 0) {
      groupPerLitre = Number(group.gallon_price_per_container) / lpg;
    }
    if (groupPerLitre != null && !(groupPerLitre > 0)) groupPerLitre = null;
  }
  const groupPriced = groupPerLitre != null;
  // Highest-cost mode: every grade sells at the price of the group's dearest
  // grade (client 2026-10-20 — "whatever the highest 15W40 sells at, the rest
  // follow, so we don't set each one by hand"). The rate above already is that
  // grade's cost; its tier premium has to be borrowed too, or a grade with
  // tiers of its own (Total 10W30) would drift off the shared price. Same pick
  // as private.oil_group_highest_costs (0145): highest cost per litre.
  const anchorOil =
    groupPriced && group?.pricing_mode === "highest_cost"
      ? oilTypes
          .filter((o) => o.oil_group_id === group.id)
          .map((o) => {
            const jug = Number(o.litres_per_gallon);
            const rate =
              container === "gallon"
                ? jug > 0 ? Number(o.gallon_cost_per_litre) / jug : 0
                : Number(o.bulk_cost_per_litre);
            return { oil: o, rate: Number.isFinite(rate) ? rate : 0 };
          })
          .filter((m) => m.rate > 0)
          .sort((a, b) => b.rate - a.rate || a.oil.name.localeCompare(b.oil.name))[0]?.oil ?? null
      : null;
  const tierOilId = anchorOil?.id ?? oilType.id;
  // What this grade actually costs us. Only the SELLING price follows the
  // group; cost, Computed and profit stay this grade's own, so the page shows
  // which brand makes how much (client 2026-10-26 — "computerized prices stay
  // separate, their cost is different, or how do we know the profit?").
  const ownPerLitre = container === "gallon"
    ? (Number.isFinite(lpg) && lpg > 0 ? Number(oilType.gallon_cost_per_litre) / lpg : NaN)
    : Number(oilType.bulk_cost_per_litre);

  // One row per engine, or per filter option: `e` is the engine as that row
  // prices it (the option's name, capacity and package), `row.key` what its
  // prices, locks and filters are stored under.
  const rows: OilDetailRow[] = expandEngineRows(
    (enginesRes.data ?? []) as EngineType[],
    filterOptions,
  ).map((row) => {
    const e = row.engine;
    const cap = Number(e.oil_capacity_litres);
    // Labour = the linked package's "Labor charge"; else the same-named package's
    // (legacy); else the summed part service-costs for this engine.
    const match = matchEnginePackage(e);
    // Filter cost comes from the package too, at the package's quantities and
    // only for items in a Filter category (client 2026-09-15). An engine with
    // no package — or a package that lists no filters — keeps the filter set
    // wired to the engine. One or the other, never both: adding them together
    // is exactly the double count the Excel sheet was blamed for.
    const packageFilters = match.extras != null && match.extras.filter_items > 0;
    const filterCost = packageFilters ? match.extras!.filter : enginePartCost.get(row.key) ?? 0;
    const labourPkg = match.pkg;
    const serviceCost = labourPkg
      ? Number(labourPkg.labor_selling_price) || 0
      : engineServiceCost.get(row.key) ?? 0;
    const serviceCostSource: OilDetailRow["service_cost_source"] = match.source;
    // Fuel + grease ride along with the labour package: no package resolved
    // means we don't know what the job consumes, not that it consumes nothing.
    const extras = match.extras;
    const fuelCost = extras?.fuel ?? 0;
    const greaseCost = extras?.grease ?? 0;
    // Gallon oil is costed by WHOLE jugs (round up), not litres × per-litre cost
    // — an opened jug can't be sold on (client 2026-12-16, sheet "Litre VS
    // Gallon Price"). Matches the sales form, which adds ceil(litres / jug).
    const jugs = container === "gallon" && lpg > 0 ? jugsFor(cap, lpg) : null;
    // The tier this grade would charge on its own, and the one the group's
    // selling price carries (the dearest grade's, in highest-cost mode).
    const ownTier = tierFor(oilType.id, cap, jugs);
    const tier = groupPriced ? tierFor(tierOilId, cap, jugs) : ownTier;
    const oilCost = Number.isFinite(ownPerLitre)
      ? jugs != null
        ? jugs * Number(oilType.gallon_cost_per_litre)
        : ownPerLitre * cap
      : 0;
    // Cost = filter + oil + fuel + grease: what the job actually consumes,
    // mirroring the Excel tabs where the combined "Fuel / Grease" column sits
    // inside cost. Labour and the volume tier premium are CHARGES — nothing is
    // spent on either — so each is its own line and both land in profit. The
    // tier used to be counted as a cost, which understated profit by exactly
    // the premium. (client 2026-06-30, fuel/grease 2026-08-27, tier 2026-09-30.)
    const totalCost = filterCost + oilCost + fuelCost + greaseCost;
    // Cost-up price = everything we spend + the labour and tier we charge.
    // Adding fuel and grease to the cost therefore raises this basis by the
    // same $6-$10 — that is the point: a proposed price that didn't cover them
    // was short. Engines with a manual anchor (most of them) are untouched.
    const sellBasis = totalCost + ownTier + serviceCost;
    // A live lock wins over everything (mirrors public.oil_change_price), then
    // the manual override, then cost-up. round99 returns null when the result
    // isn't positive so we don't render "-$0.01" for empty oils.
    const override = overrideMap.get(`${row.key}|${oilType.id}|${container}`);
    const lockedPrice = lockIsLive ? lockedPriceByRow.get(row.key) ?? null : null;
    // Proposed formula price: total cost + labour, unrounded. Null when there
    // is nothing to price against, so the column shows "—" rather than $0.00.
    const computedSelling =
      Number.isFinite(sellBasis) && sellBasis > 0 ? Math.round(sellBasis * 100) / 100 : null;
    // The group's price: the same job with the oil at the group's rate — in
    // highest-cost mode, the dearest grade's Computed price.
    // Gallon: whole jugs at the group's price per jug (what a sale charges).
    const groupOil =
      groupPerLitre == null
        ? NaN
        : jugs != null
          ? jugs * (Math.round(groupPerLitre * lpg * 100) / 100)
          : groupPerLitre * cap;
    const groupBasis = groupPerLitre != null
      ? filterCost + groupOil + fuelCost + greaseCost + tier + serviceCost
      : NaN;
    const groupSelling =
      Number.isFinite(groupBasis) && groupBasis > 0 ? Math.round(groupBasis * 100) / 100 : null;
    const liveSelling = groupPriced
      ? groupSelling
      : override
        ? override.price
        : Number.isFinite(ownPerLitre) && ownPerLitre > 0
          ? round99(sellBasis)
          : null;
    const selling = lockedPrice ?? liveSelling;
    // When selling is null (no price data), profit/margin are also unknown —
    // return null so the UI shows "—" instead of "0%" or "100%".
    const profit = selling != null ? selling - totalCost : null;
    const costPct = selling != null && selling > 0 ? totalCost / selling : null;
    const profitPct = costPct != null ? 1 - costPct : null;
    return {
      row_key: row.key,
      engine_id: row.engine_id,
      option_id: row.option_id,
      engine_name: `${e.manufacturer} ${e.model}`,
      oil_capacity_litres: cap,
      selling,
      is_override: !groupPriced && !!override,
      override_id: groupPriced ? null : override?.id ?? null,
      computed_selling: computedSelling,
      locked_price: lockedPrice,
      filter_cost: filterCost,
      oil_cost: oilCost,
      fuel_cost: fuelCost,
      grease_cost: greaseCost,
      extras_known: extras != null,
      filter_source: packageFilters ? "package" : "engine_filters",
      service_cost: serviceCost,
      service_cost_source: serviceCostSource,
      service_cost_package: labourPkg?.name ?? null,
      volume_tier_premium: tier,
      total_cost: totalCost,
      profit,
      cost_pct: costPct,
      profit_pct: profitPct,
    };
  });


  return { rows, lock, groupPriced, group, anchorOil };
}

export async function getOilDetail(
  oilCode: string,
  container: "bulk" | "gallon",
): Promise<OilDetailResponse | null> {
  const supabase = await createClient();
  const d = await loadOilPricingData(supabase);

  const oilTypes = (d.oilTypesRes.data ?? []) as OilType[];
  const oilType = oilTypes.find((o) => o.code === oilCode);
  if (!oilType) return null;

  const { rows, lock, groupPriced, group, anchorOil } = priceOilRows(d, oilType, container);

  // The column only exists once 0130 is applied; before that every row falls
  // through to the name match and the settings picker hides itself.
  const labourLinkSupported = ((d.enginesRes.data ?? []) as EngineType[]).some(
    (e) => "labour_package_id" in e,
  );

  return {
    oil_type: oilType,
    container,
    rows,
    oil_types: oilTypes,
    lock,
    lock_supported: d.lockSupported,
    price_group:
      groupPriced && group
        ? {
            id: group.id,
            name: group.name,
            anchor: anchorOil ? { code: anchorOil.code, name: anchorOil.name } : null,
          }
        : null,
    labour_link_supported: labourLinkSupported,
    unlinked_labour_count: rows.filter((r) => r.service_cost_source === "parts").length,
  };
}



// ============================================================================
// Print List — the technician's print-friendly price card. One row per engine,
// columns are gallon-container sell prices for every active oil type.
// ============================================================================

/** A single column on the Print List. Matches the Excel layout: each oil has
 *  a gallon column always; synthetic oils additionally have a bulk column;
 *  three reference bulk columns close out the table (15W40, 10W30, 5W30). */
export interface PrintListColumn {
  key: string;
  label: string;        // e.g. "Standard 15W-40"
  sublabel: string;     // e.g. "15W40 · Gallon"
  oil_type_id: string;
  container: "bulk" | "gallon";
  is_reference: boolean; // true for the 3 reference bulk columns at the end
}

export interface PrintListRow {
  /** Unique per row — the option's id, or the engine's when it has none. */
  row_key: string;
  engine_id: string;
  engine_name: string;
  oil_capacity_litres: number;
  /** Same length + order as PrintListResponse.columns. */
  prices: Array<number | null>;
}

export interface PrintListResponse {
  columns: PrintListColumn[];
  rows: PrintListRow[];
  effective_date: string | null;
  company_name: string;
}

export async function getPrintList(): Promise<PrintListResponse> {
  const supabase = await createClient();
  const [{ rows: engineRows, oilTypes, cells }, settingsRes] = await Promise.all([
    getOilChangeGrid(),
    supabase
      .from("app_settings")
      .select("company_name, price_list_effective_date")
      .eq("id", 1)
      .single(),
  ]);

  // One column per oil (gallon + bulk) for EVERY oil the grid has — the
  // empty-column pass below drops containers with no configured price, so the
  // Print List shows the SAME oils as the oil-change grid. (client 2026-07-22 —
  // was a hardcoded Excel subset that hid some oils.)
  const columns: PrintListColumn[] = [];
  for (const o of oilTypes) {
    const label = oilLabel(o);
    columns.push({
      key: `${o.id}-gallon`,
      label,
      sublabel: "Gallon",
      oil_type_id: o.id,
      container: "gallon",
      is_reference: false,
    });
    columns.push({
      key: `${o.id}-bulk`,
      label,
      sublabel: "Bulk",
      oil_type_id: o.id,
      container: "bulk",
      is_reference: false,
    });
  }

  // First pass: build raw prices for every column so we can detect empty ones.
  type RawRow = {
    row_key: string;
    engine_id: string;
    engine_name: string;
    oil_capacity_litres: number;
    prices: Array<number | null>;
  };
  const rawRows: RawRow[] = engineRows.map((row) => ({
    row_key: row.key,
    engine_id: row.engine_id,
    engine_name: `${row.engine.manufacturer} ${row.engine.model}`,
    oil_capacity_litres: Number(row.engine.oil_capacity_litres),
    prices: columns.map((col) => {
      const cell = cells.get(`${row.key}|${col.oil_type_id}`);
      return col.container === "bulk" ? cell?.bulk ?? null : cell?.gallon ?? null;
    }),
  }));

  // Second pass: drop any column where no engine has a price. This keeps
  // transmission/differential/fuel "oils" (no engine-oil cost configured) out
  // of the Print List so it actually fits on the page and matches the Excel.
  const keepIdx: number[] = [];
  for (let i = 0; i < columns.length; i++) {
    if (rawRows.some((r) => r.prices[i] != null)) keepIdx.push(i);
  }
  const filteredColumns = keepIdx.map((i) => columns[i]);
  const rows: PrintListRow[] = rawRows.map((r) => ({
    row_key: r.row_key,
    engine_id: r.engine_id,
    engine_name: r.engine_name,
    oil_capacity_litres: r.oil_capacity_litres,
    prices: keepIdx.map((i) => r.prices[i]),
  }));

  return {
    columns: filteredColumns,
    rows,
    effective_date: settingsRes.data?.price_list_effective_date ?? null,
    company_name: settingsRes.data?.company_name ?? "Quick Truck Lube & Oil Ltd.",
  };
}

// ============================================================================
// Item #19 — Detailed oil-change pricing breakdown.
//
// For each engine we expose every filter brand option separately, plus a
// labour line (sum of service_costs across the engine's filter rows) and the
// fuel + grease the engine's package consumes. The shape is intentionally wide
// so the page can pivot rows = engines × columns = brand variants without
// re-querying.
// ============================================================================

export interface OilChangeDetailBrand {
  brand: string;
  filter_cost: number;
  labour: number;
  parts: Array<{ part_number: string; quantity: number; cost: number; mhsw_fee: number }>;
}

export interface OilChangeDetailRow {
  /** Unique per row — the option's id, or the engine's when it has none. */
  row_key: string;
  /** The engine as this row prices it (a filter option carries its label). */
  engine: EngineType;
  brands: OilChangeDetailBrand[];
  /** Diesel/fuel treatment used on the job, from the engine's package. */
  fuel: number;
  /** Grease used on the job, from the engine's package. */
  grease: number;
  /** False when no package resolved, so fuel/grease are unknown rather than $0. */
  extras_known: boolean;
  /** Name of the package the two came from, for the cell tooltip. */
  extras_package: string | null;
  /** The filters in the engine's package, cost × the package's qty —
   *  what Oil detail uses as filter cost. Null when there's no package or it
   *  lists no filters (Oil detail then falls back to the brand columns). */
  package_filter_cost: number | null;
}

export async function getOilChangeDetails(): Promise<{
  rows: OilChangeDetailRow[];
  hstRate: number;
}> {
  const supabase = await createClient();

  const [enginesRes, filtersRes, settingsRes, matchEnginePackage, filterOptions] = await Promise.all([
    supabase
      .from("engine_types")
      .select("*")
      .eq("active", true)
      .order("manufacturer")
      .order("model"),
    supabase
      .from("engine_filters")
      .select(
        "*, parts:part_id(brand, part_number, cost, mhsw_fee, service_costs:service_cost_id(cost))",
      ),
    supabase.from("app_settings").select("hst_rate").eq("id", 1).single(),
    loadEnginePackages(supabase),
    loadEngineFilterOptions(supabase),
  ]);

  if (enginesRes.error) throw enginesRes.error;
  if (filtersRes.error) throw filtersRes.error;
  const hstRate = Number(settingsRes.data?.hst_rate ?? 0.13);

  type FilterJoin = {
    engine_type_id: string;
    engine_option_id?: string | null;
    quantity: number;
    parts: {
      brand: string;
      part_number: string;
      cost: number;
      mhsw_fee: number;
      service_costs: { cost: number } | null;
    } | null;
  };

  const grouped = new Map<string, Map<string, OilChangeDetailBrand>>();
  for (const r of (filtersRes.data ?? []) as unknown as FilterJoin[]) {
    if (!r.parts) continue;
    const qty = Number(r.quantity) || 0;
    const part = r.parts;
    const brand = part.brand ?? "(none)";
    const filterCost = Number(part.cost) * qty;
    const labourCost = Number(part.service_costs?.cost ?? 0) * qty;

    const rowKey = engineRowKey(r.engine_type_id, r.engine_option_id);
    const byEngine = grouped.get(rowKey) ?? new Map<string, OilChangeDetailBrand>();
    const slot =
      byEngine.get(brand) ??
      ({ brand, filter_cost: 0, labour: 0, parts: [] } satisfies OilChangeDetailBrand);
    slot.filter_cost += filterCost;
    slot.labour += labourCost;
    slot.parts.push({
      part_number: part.part_number,
      quantity: qty,
      cost: Number(part.cost),
      mhsw_fee: Number(part.mhsw_fee),
    });
    byEngine.set(brand, slot);
    grouped.set(rowKey, byEngine);
  }

  const rows: OilChangeDetailRow[] = expandEngineRows(
    (enginesRes.data ?? []) as EngineType[],
    filterOptions,
  ).map((row) => {
    const e = row.engine;
    // Fuel + grease ride along with the engine's package: no package resolved
    // means we don't know what the job consumes, not that it consumes nothing.
    const match = matchEnginePackage(e);
    return {
      row_key: row.key,
      engine: e,
      brands: Array.from(grouped.get(row.key)?.values() ?? []).sort((a, b) =>
        a.brand.localeCompare(b.brand),
      ),
      fuel: match.extras?.fuel ?? 0,
      grease: match.extras?.grease ?? 0,
      extras_known: match.extras != null,
      extras_package: match.pkg?.name ?? null,
      package_filter_cost:
        match.extras && match.extras.filter_items > 0 ? match.extras.filter : null,
    };
  });

  return { rows, hstRate };
}

// ============================================================================
// Statutory rate editor (Phase 4 — federal rate annual update)
// ============================================================================

const StatutoryRateInput = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  type: z.enum(["ei_employee", "ei_employer_multiplier", "cpp_employee", "cpp2_employee"]),
  rate: z.coerce.number().min(0).max(1),
  annual_max_insurable: z.coerce.number().min(0).optional().nullable(),
  annual_max_pensionable: z.coerce.number().min(0).optional().nullable(),
  annual_max_pensionable2: z.coerce.number().min(0).optional().nullable(),
  basic_exemption: z.coerce.number().min(0).optional().nullable(),
});

export const upsertStatutoryRate = wrapAction({
  schema: StatutoryRateInput,
  page: "settings_statutory",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<StatutoryRate> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("statutory_rates")
      .upsert(input, { onConflict: "year,type" })
      .select("*")
      .single();
    if (error) throw error;
    revalidatePath("/settings/statutory-rates");
    return data as StatutoryRate;
  },
});

export async function listStatutoryRates(year?: number): Promise<StatutoryRate[]> {
  const supabase = await createClient();
  let q = supabase.from("statutory_rates").select("*").order("year", { ascending: false }).order("type");
  if (year) q = q.eq("year", year);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as StatutoryRate[];
}

// ============================================================================
// Admin read helpers — unlike listOilTypes/listEngineTypes/listParts above,
// these return BOTH active and inactive rows so the admin tables can show
// deactivated entries with a toggle to re-activate them.
// ============================================================================

export async function listAllOilTypes(): Promise<OilType[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("oil_types")
    .select("*")
    .order("name");
  if (error) throw error;
  return (data ?? []) as OilType[];
}

/** Every engine, each with the filter options it is sold with (if any). */
export async function listAllEngineTypes(): Promise<EngineType[]> {
  const supabase = await createClient();
  const [{ data, error }, options] = await Promise.all([
    supabase.from("engine_types").select("*").order("manufacturer").order("model"),
    loadEngineFilterOptions(supabase),
  ]);
  if (error) throw error;
  const byEngine = groupFilterOptions(options);
  return ((data ?? []) as EngineType[]).map((e) => ({
    ...e,
    filter_options: byEngine.get(e.id) ?? [],
  }));
}

/** Slim package list for the engine → labour-package picker. */
export interface LabourPackageOption {
  id: string;
  name: string;
  labor_selling_price: number;
  active: boolean;
}

export async function listLabourPackageOptions(): Promise<LabourPackageOption[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("part_packages")
    .select("id, name, labor_selling_price, active")
    .order("active", { ascending: false })
    .order("name");
  if (error) throw error;
  return (data ?? []).map((p) => ({
    id: p.id as string,
    name: p.name as string,
    labor_selling_price: Number(p.labor_selling_price) || 0,
    active: Boolean(p.active),
  }));
}

/** One engine's proposed link, for the auto-link review dialog. */
export interface EngineLabourSuggestion {
  engine_id: string;
  engine_name: string;
  oil_capacity_litres: number;
  suggested_package_id: string | null;
  suggested_package_name: string | null;
  suggested_labour: number | null;
  confidence: MatchConfidence;
  reason: string;
  /** Everything that fitted, so an ambiguous row shows the real choice. */
  candidates: { id: string; name: string; labor_selling_price: number }[];
}

/**
 * Proposes a package for every active engine that has no link yet.
 *
 * Nothing is written — the caller reviews these and applies the ones it wants.
 * Engines whose name can't identify a single package (the brand-silent
 * duplicate rows, mostly) come back with `suggested_package_id: null` and the
 * candidates listed, because guessing between packages that charge $79.68 and
 * $149.64 is worse than leaving the row flagged.
 */
export async function suggestEngineLabourPackages(): Promise<EngineLabourSuggestion[]> {
  const supabase = await createClient();
  const [enginesRes, packages, filterOptions] = await Promise.all([
    supabase
      .from("engine_types")
      .select("*")
      .eq("active", true)
      .order("manufacturer")
      .order("model"),
    loadPackagesWithExtras(supabase),
    loadEngineFilterOptions(supabase),
  ]);
  if (enginesRes.error) throw enginesRes.error;
  // An engine with filter options gets its packages from them, not this link.
  const hasOptions = new Set(filterOptions.map((o) => o.engine_type_id));

  const matchable: MatchablePackage[] = packages.rows
    .filter((p) => p.active)
    .map((p) => ({
      id: p.id,
      name: p.name,
      labor_selling_price: p.labor_selling_price,
      fuel: packages.extrasByPackage.get(p.id)?.fuel ?? 0,
      grease: packages.extrasByPackage.get(p.id)?.grease ?? 0,
      filter: packages.extrasByPackage.get(p.id)?.filter ?? 0,
    }));

  const engines = (enginesRes.data ?? []) as EngineType[];
  return engines
    .filter((e) => !e.labour_package_id && !hasOptions.has(e.id))
    .map((e) => {
      const engineName = `${e.manufacturer} ${e.model}`;
      const match = matchEngineToPackage(engineName, matchable);
      return {
        engine_id: e.id,
        engine_name: engineName,
        oil_capacity_litres: Number(e.oil_capacity_litres),
        suggested_package_id: match.pkg?.id ?? null,
        suggested_package_name: match.pkg?.name ?? null,
        suggested_labour: match.pkg ? match.pkg.labor_selling_price : null,
        confidence: match.confidence,
        reason: match.reason,
        candidates: match.candidates.map((c) => ({
          id: c.id,
          name: c.name,
          labor_selling_price: c.labor_selling_price,
        })),
      };
    });
}

/** False until migration 0130 adds engine_types.labour_package_id. */
export async function engineLabourPackageSupported(): Promise<boolean> {
  const supabase = await createClient();
  const { error } = await supabase.from("engine_types").select("labour_package_id").limit(1);
  return !error;
}

export async function listAllServiceCosts(): Promise<ServiceCost[]> {
  return (await getCachedServiceCosts()) as ServiceCost[];
}

export interface AdminPartRow extends Part {
  service_cost_name: string | null;
}

export async function listAllParts(filter?: {
  category_id?: string;
  brand?: string;
  q?: string;
  status?: "all" | "active" | "inactive";
}): Promise<AdminPartRow[]> {
  const supabase = await createClient();
  type Row = PartJoinRow & { service_costs: { name: string } | null };
  // Paged: `.limit(2000)` never lifted PostgREST's 1,000-row cap, and the
  // catalogue is already ~870 parts.
  const data = await fetchAllRowsParallel<Row>((from, to, count) => {
    let query = supabase
      .from("parts")
      .select(`${PART_SELECT}, service_costs:service_cost_id(name)`, { count })
      .order("brand")
      .order("part_number")
      .order("id");

    if (filter?.status === "active") query = query.eq("active", true);
    else if (filter?.status === "inactive") query = query.eq("active", false);
    if (filter?.category_id) query = query.eq("category_id", filter.category_id);
    if (filter?.brand) query = query.eq("brand", filter.brand);
    if (filter?.q) {
      const term = `%${filter.q.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      query = query.or(`part_number.ilike.${term},description.ilike.${term}`);
    }
    return query.range(from, to);
  });
  return data.map((r) => {
    const merged = mergePartCategory(r);
    return {
      ...normalizePartPricing(merged),
      service_cost_name: r.service_costs?.name ?? null,
    };
  });
}

/**
 * Active categories for dropdown suggestions in the Part form. Returns the
 * id (so a Select can submit a category_id), the name, and the unit_of_measure
 * so the UI can show "Filters (pcs)" etc.
 */
export type PartCategoryOption = Pick<
  PartCategory,
  "id" | "name" | "unit_of_measure" | "cost_bucket"
>;

export async function listPartCategories(): Promise<PartCategoryOption[]> {
  return (await getCachedActivePartCategories()) as PartCategoryOption[];
}

/** An active part in a Grease category — what a free-grease line can draw. */
export type GreasePartOption = Pick<
  Part,
  "id" | "brand" | "part_number" | "description" | "unit_of_measure" | "category_id" | "is_taxable"
> & {
  /** The quantity the packages use for it most often (e.g. 0.8 kg a truck). */
  usual_qty: number;
};

/**
 * Grease parts for the free-grease offer, the shop's usual grease first: the
 * one the part packages use most. The offer line is a real catalog line at $0
 * so the grease comes off inventory like any other part.
 */
export async function listGreaseParts(): Promise<GreasePartOption[]> {
  const categories = (await getCachedActivePartCategories()) as PartCategoryOption[];
  // The unit lives on the category (kg for Grease), not the part.
  const unitByCategory = new Map(
    categories.filter((c) => c.cost_bucket === "grease").map((c) => [c.id, c.unit_of_measure]),
  );
  if (unitByCategory.size === 0) return [];

  const supabase = await createClient();
  const { data: parts, error } = await supabase
    .from("parts")
    .select("id, brand, part_number, description, category_id, is_taxable")
    .eq("active", true)
    .in("category_id", [...unitByCategory.keys()])
    .order("brand")
    .order("part_number");
  if (error) throw error;
  const rows = ((parts ?? []) as Omit<GreasePartOption, "usual_qty" | "unit_of_measure">[]).map(
    (p) => ({ ...p, unit_of_measure: unitByCategory.get(p.category_id)! }),
  );
  if (rows.length === 0) return [];

  const { data: uses, error: usesErr } = await supabase
    .from("part_package_items")
    .select("part_id, quantity")
    .in("part_id", rows.map((p) => p.id));
  if (usesErr) throw usesErr;

  // Per part: how many packages use it, and its most common quantity.
  const usage = new Map<string, { count: number; qtys: Map<number, number> }>();
  for (const u of (uses ?? []) as { part_id: string; quantity: number }[]) {
    const slot = usage.get(u.part_id) ?? { count: 0, qtys: new Map() };
    slot.count += 1;
    const q = Number(u.quantity);
    if (q > 0) slot.qtys.set(q, (slot.qtys.get(q) ?? 0) + 1);
    usage.set(u.part_id, slot);
  }
  const usualQty = (id: string) => {
    let best = 1;
    let seen = 0;
    for (const [q, n] of usage.get(id)?.qtys ?? []) {
      if (n > seen) [best, seen] = [q, n];
    }
    return best;
  };

  return rows
    .map((p) => ({ ...p, usual_qty: usualQty(p.id) }))
    .sort((a, b) => (usage.get(b.id)?.count ?? 0) - (usage.get(a.id)?.count ?? 0));
}

export async function listPartBrands(): Promise<string[]> {
  return await getCachedActivePartBrands();
}

/**
 * Full rows (active + inactive) for the admin pages.
 */
export async function listAllPartCategories(): Promise<PartCategory[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("part_categories")
    .select("*")
    .order("sort_order")
    .order("name");
  if (error) throw error;
  return (data ?? []) as PartCategory[];
}

export async function listAllPartBrands(): Promise<PartBrand[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("part_brands")
    .select("*")
    .order("sort_order")
    .order("name");
  if (error) throw error;
  return (data ?? []) as PartBrand[];
}

/** A pickable part plus its computed sell tiers (With Service / Without Service
 *  / Over Counter + Customer Supplies). Used by the sales job part-add dialog so
 *  the user can choose which price applies. Tiers fold in per-part counter
 *  premium / customer-supplies labour with the global fallback. */
export type PartForPicker = Part & {
  with_service: number | null;
  without_service: number | null;
  over_counter: number | null;
  customer_supplies: number;
};

type PickerPartRow = PartJoinRow & { service_costs: { cost: number } | null };

function getPickerSettings() {
  return getCachedAppSettings().catch(() => null) as Promise<{
    counter_premium?: number | null;
    customer_supplies_labour?: number | null;
  } | null>;
}

export async function listPartsForPicker(q?: string): Promise<PartForPicker[]> {
  const supabase = await createClient();
  let query = supabase
    .from("parts")
    .select(`${PART_SELECT}, service_costs:service_cost_id(cost)`)
    .eq("active", true)
    .order("brand")
    .order("part_number")
    .limit(50);
  query = applyPartsSearch(query, q, [
    "part_number",
    "description",
    "brand",
  ]);
  // Settings come from the cross-request cache (updatePricingSettings
  // revalidates it), so each picker search is one database round trip.
  const [partsRes, settings] = await Promise.all([query, getPickerSettings()]);
  if (partsRes.error) throw partsRes.error;
  return toPartsForPicker((partsRes.data ?? []) as unknown as PickerPartRow[], settings);
}

/**
 * Every active part, priced exactly as listPartsForPicker prices them, for the
 * sales form to search in the browser (app/api/picker/parts). ~870 rows, so
 * it is paged past the 1,000-row cap ahead of time.
 */
export async function listAllPartsForPicker(): Promise<PartForPicker[]> {
  const supabase = await createClient();
  const [rows, settings] = await Promise.all([
    fetchAllRowsParallel<PickerPartRow>((from, to, count) =>
      supabase
        .from("parts")
        .select(`${PART_SELECT}, service_costs:service_cost_id(cost)`, { count })
        .eq("active", true)
        .order("brand")
        .order("part_number")
        .order("id")
        .range(from, to),
    ),
    getPickerSettings(),
  ]);
  return toPartsForPicker(rows, settings);
}

function toPartsForPicker(
  rows: PickerPartRow[],
  settings: Awaited<ReturnType<typeof getPickerSettings>>,
): PartForPicker[] {
  const counterPremium = Number(settings?.counter_premium ?? 10);
  const customerSuppliesLabour = Number(settings?.customer_supplies_labour ?? 20);
  return rows.map((row) => {
    const part = normalizePartPricing(mergePartCategory(row));
    const svcCost = Number(row.service_costs?.cost ?? 0);
    // The ONLY surface that zeroes With Service for a bundled part: the job's
    // tier dialog, where the package has already charged for it. The price
    // lists / part editor deliberately keep the calculated price. (client
    // 2026-09-08 — see computePartSellTiers.)
    const tiers = computePartSellTiers(
      part,
      svcCost,
      counterPremium,
      customerSuppliesLabour,
      { bundledWithServiceIsFree: true },
    );
    return {
      ...part,
      with_service: tiers.with_service,
      without_service: tiers.without_service,
      over_counter: tiers.over_counter,
      customer_supplies: tiers.customer_supplies,
    };
  });
}

export interface EngineFilterRow extends EngineFilter {
  part: Part;
}

export interface EngineTypeDetail {
  engine: EngineType;
  /** Every filter wired to the engine; on an engine with filter options each
   *  one carries the `engine_option_id` it belongs to. */
  filters: EngineFilterRow[];
  /** The filter brands the engine is sold with. Empty = sold one way. */
  options: EngineFilterOption[];
  /** False until migration 0150 — the options editor hides itself. */
  options_supported: boolean;
}

export async function getEngineTypeDetail(id: string): Promise<EngineTypeDetail | null> {
  const supabase = await createClient();
  const { data: engine, error: eErr } = await supabase
    .from("engine_types")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (eErr) throw eErr;
  if (!engine) return null;

  const { data: filters, error: fErr } = await supabase
    .from("engine_filters")
    .select("*, part:part_id(*, part_categories:category_id(name, unit_of_measure))")
    .eq("engine_type_id", id)
    .order("id");
  if (fErr) throw fErr;

  type Row = EngineFilter & { part: PartJoinRow };
  const rows = ((filters ?? []) as unknown as Row[]).map((r) => ({
    ...r,
    part: mergePartCategory(r.part),
  }));

  const { data: options, error: oErr } = await supabase
    .from("engine_filter_options")
    .select("id, engine_type_id, package_id, label, oil_capacity_litres, sort_order")
    .eq("engine_type_id", id)
    .order("sort_order")
    .order("label");
  if (oErr && !isMissingRelation(oErr)) throw oErr;

  return {
    engine: engine as EngineType,
    filters: rows,
    options: (options ?? []) as EngineFilterOption[],
    options_supported: !oErr,
  };
}

// ============================================================================
// Shared revalidate helper — every pricing write can change the oil-change
// grid, the filter list, the staff catalogue page, and the admin pages.
// ============================================================================
function revalidatePricing(entity?: string) {
  // Every pricing writer funnels through here, so this is the one place that
  // has to drop the cached oil types / engine types / part categories /
  // brands / service costs. Clearing the whole pricing tag rather than the
  // one table that changed keeps this correct as writers get added — pricing
  // edits are rare and the re-read is a single query.
  revalidateReference(REFERENCE_TAGS.pricing);
  revalidatePath("/pricing");
  revalidatePath("/pricing/filters");
  revalidatePath("/pricing/oil-grid");
  revalidatePath("/pricing/all-filter-price");
  revalidatePath("/pricing/oil-detail");
  revalidatePath("/pricing/print-list");
  revalidatePath("/settings/pricing");
  if (entity) revalidatePath(`/settings/pricing/${entity}`);
}

// ============================================================================
// oil_groups — a named base price shared by several grades (mig 0133)
//
// Every read tolerates the table being missing so the app keeps working until
// the migration is pasted in; an empty list means every oil falls back to the
// single is_base grade, i.e. exactly today's behaviour.
// ============================================================================

/** Active groups, for the sales oil picker. [] until migration 0133. */
export async function listOilGroups(): Promise<OilGroup[]> {
  // Cached like the oil types; [] before migration 0133.
  return (await getCachedActiveOilGroups()) as OilGroup[];
}

/** Active AND inactive, for the settings table. [] until migration 0133. */
export async function listAllOilGroups(): Promise<OilGroup[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("oil_groups")
    .select("*")
    .order("sort_order")
    .order("name");
  if (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
  return (data ?? []) as OilGroup[];
}

const OIL_GROUP_AUTO_NEEDS_MIGRATION =
  "Pricing a group from its most expensive oil needs migration 0145_oil_group_highest_cost.sql — apply it to the database, then try again.";

/** PostgREST / Postgres rejecting a write because `pricing_mode` isn't there yet. */
function isMissingPricingMode(error: { code?: string; message?: string }): boolean {
  return (
    (error.code === "PGRST204" || error.code === "42703") &&
    /pricing_mode/i.test(error.message ?? "")
  );
}

/**
 * The row a group save writes. In highest_cost mode the prices are derived by
 * the database (trg_oil_groups_highest_cost), so the typed ones are left out —
 * which also keeps the manual gallon price intact for switching back.
 */
function oilGroupWriteRow<T extends Partial<CreateOilGroupInput>>(input: T) {
  if (input.pricing_mode !== "highest_cost") return input;
  const { bulk_price_per_litre: _bulk, gallon_price_per_container: _gallon, ...rest } = input;
  void _bulk;
  void _gallon;
  return rest;
}

/** True when the database predates 0157 and has no retail price column. */
function isMissingRetailPrice(error: { code?: string; message?: string } | null): boolean {
  return (
    !!error &&
    (error.code === "PGRST204" || error.code === "42703") &&
    /retail_price_per_litre/i.test(error.message ?? "")
  );
}

/**
 * Drops retail_price_per_litre for a database without 0157 — but only when it
 * is blank or 0. A typed price would be lost without a word, so the save stops
 * and says why instead.
 */
function withoutRetailPrice<T extends { retail_price_per_litre?: unknown }>(row: T) {
  const { retail_price_per_litre: retail, ...rest } = row;
  if (Number(retail) > 0) {
    throw new Error(
      "Saving an extra-oil retail price needs migration 0157_extra_oil_retail.sql — apply it to the database, then try again. Clear the price to save the rest.",
    );
  }
  return rest;
}

/** Drops pricing_mode for a database without 0145 — only valid for manual saves. */
function withoutPricingMode<T extends { pricing_mode?: unknown }>(row: T) {
  const { pricing_mode: _mode, ...rest } = row;
  void _mode;
  return rest;
}

export const createOilGroup = wrapAction({
  schema: CreateOilGroupInput,
  page: "settings_pricing_oil_groups",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<OilGroup> => {
    const supabase = await createClient();
    const insert = (row: object) =>
      supabase.from("oil_groups").insert(row).select("*").single();
    let { data, error } = await insert(oilGroupWriteRow(input));
    if (isMissingRetailPrice(error)) {
      ({ data, error } = await insert(withoutRetailPrice(oilGroupWriteRow(input))));
    }
    if (error && isMissingPricingMode(error)) {
      if (input.pricing_mode === "highest_cost") throw new Error(OIL_GROUP_AUTO_NEEDS_MIGRATION);
      ({ data, error } = await insert(withoutPricingMode(input)));
    }
    if (error) throw error;
    revalidatePricing("oil-groups");
    return data as OilGroup;
  },
});

export const updateOilGroup = wrapAction({
  schema: UpdateOilGroupInput,
  page: "settings_pricing_oil_groups",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<OilGroup> => {
    const supabase = await createClient();
    const update = (row: object) =>
      supabase.from("oil_groups").update(row).eq("id", id).select("*").single();
    let { data, error } = await update(oilGroupWriteRow(fields));
    if (isMissingRetailPrice(error)) {
      ({ data, error } = await update(withoutRetailPrice(oilGroupWriteRow(fields))));
    }
    if (error && isMissingPricingMode(error)) {
      if (fields.pricing_mode === "highest_cost") throw new Error(OIL_GROUP_AUTO_NEEDS_MIGRATION);
      ({ data, error } = await update(withoutPricingMode(fields)));
    }
    if (error) throw error;
    revalidatePricing("oil-groups");
    return data as OilGroup;
  },
});

/**
 * Set exactly which grades a group prices, from the group's own dialog.
 *
 * Grades ticked join the group, and grades that were in it but are no longer
 * ticked are released back to the base-grade fallback (oil_group_id = null).
 * Scoping the release to THIS group is what stops it from stealing grades that
 * belong to another one.
 *
 * One transaction via set_oil_group_members (0145), so an auto-priced group
 * never prices from a half-applied member list. Before that migration it falls
 * back to the original two writes.
 */
export const setOilGroupMembers = wrapAction({
  schema: SetOilGroupMembersInput,
  page: "settings_pricing_oil_groups",
  roles: ["owner", "co_owner"],
  handler: async ({ group_id, oil_type_ids }): Promise<{ member_count: number }> => {
    const supabase = await createClient();

    const { error: rpcErr } = await supabase.rpc("set_oil_group_members", {
      p_group: group_id,
      p_oil_type_ids: oil_type_ids,
    });
    if (rpcErr && rpcErr.code !== "PGRST202") throw rpcErr;

    if (rpcErr) {
      // Released: in this group, not in the new list.
      let release = supabase
        .from("oil_types")
        .update({ oil_group_id: null })
        .eq("oil_group_id", group_id);
      if (oil_type_ids.length > 0) release = release.not("id", "in", `(${oil_type_ids.join(",")})`);
      const { error: relErr } = await release;
      if (relErr) throw relErr;

      if (oil_type_ids.length > 0) {
        const { error: addErr } = await supabase
          .from("oil_types")
          .update({ oil_group_id: group_id })
          .in("id", oil_type_ids);
        if (addErr) throw addErr;
      }
    }

    revalidatePricing("oil-groups");
    revalidatePath("/settings/pricing/oil-types");
    return { member_count: oil_type_ids.length };
  },
});

export const toggleOilGroupActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_oil_groups",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<OilGroup> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("oil_groups")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("oil-groups");
    return data as OilGroup;
  },
});

// ============================================================================
// oil_types — create / update / toggle active
// ============================================================================

/**
 * Exactly one oil type may be the base grade (mig 0131 enforces it with a
 * partial unique index). Every consumer picks the base with `.find(is_base)`,
 * so a second base row would silently shadow the first. Clearing the old base
 * before writing the new one turns the tick into a "move the base here".
 */
async function demoteOtherBaseOils(
  supabase: Awaited<ReturnType<typeof createClient>>,
  exceptId?: string,
) {
  let q = supabase.from("oil_types").update({ is_base: false }).eq("is_base", true);
  if (exceptId) q = q.neq("id", exceptId);
  const { error } = await q;
  if (error) throw error;
}

/**
 * Write an oil_types row; on a database without 0170 the Bulk / Gallon /
 * Retail fields are dropped and the rest saved — unless one of them was
 * actually set, which needs the migration.
 */
async function writeOilType(
  write: (row: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>,
  row: Record<string, unknown>,
) {
  let { data, error } = await write(row);
  const missing = (cols: readonly string[]) =>
    Boolean(error) &&
    (error!.code === "PGRST204" || error!.code === "42703") &&
    cols.some((k) => (error!.message ?? "").includes(k));
  // Without 0171: save the rest, unless a buying MHSW was actually typed.
  if (missing(OIL_BUY_MHSW_FIELDS)) {
    if (OIL_BUY_MHSW_FIELDS.some((k) => Number(row[k]) > 0)) {
      throw new Error(
        "MHSW when buying needs migration 0171_oil_buy_mhsw.sql — apply it to the database, then try again.",
      );
    }
    row = Object.fromEntries(
      Object.entries(row).filter(([k]) => !(OIL_BUY_MHSW_FIELDS as readonly string[]).includes(k)),
    );
    ({ data, error } = await write(row));
  }
  if (missing(OIL_SELL_OPTION_FIELDS)) {
    // What the form sends untouched: no prices, bulk part # = the code (or
    // none), and the default MHSW. Anything else was typed and needs 0170.
    const untouched = OIL_SELL_OPTION_FIELDS.every((k) => {
      const v = row[k];
      if (v == null || v === "") return true;
      if (k === "bulk_part_number") return v === row.code;
      if (k.startsWith("mhsw_")) return v === 0 || (k !== "mhsw_gallon_per_jug" && v === 0.06);
      return false;
    });
    if (!untouched) {
      throw new Error(
        "Bulk / Gallon / Retail part numbers, prices and MHSW need migration 0170_oil_sell_options.sql — apply it to the database, then try again.",
      );
    }
    const rest = { ...row };
    for (const k of OIL_SELL_OPTION_FIELDS) delete rest[k];
    ({ data, error } = await write(rest));
  }
  if (error) throw error;
  return data as OilType;
}

export const createOilType = wrapAction({
  schema: CreateOilTypeInput,
  page: "settings_pricing_oil_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<OilType> => {
    const supabase = await createClient();
    if (input.is_base) await demoteOtherBaseOils(supabase);
    const data = await writeOilType(
      (row) => supabase.from("oil_types").insert(row).select("*").single(),
      input,
    );
    revalidatePricing("oil-types");
    return data;
  },
});

export const updateOilType = wrapAction({
  schema: UpdateOilTypeInput,
  page: "settings_pricing_oil_types",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<OilType> => {
    const supabase = await createClient();
    if (fields.is_base) await demoteOtherBaseOils(supabase, id);
    const data = await writeOilType(
      (row) => supabase.from("oil_types").update(row).eq("id", id).select("*").single(),
      fields,
    );
    revalidatePricing("oil-types");
    return data;
  },
});

export const toggleOilTypeActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_oil_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<OilType> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("oil_types")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("oil-types");
    return data as OilType;
  },
});

// ============================================================================
// engine_types — create / update / toggle active
// ============================================================================

export const createEngineType = wrapAction({
  schema: CreateEngineTypeInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<EngineType> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("engine_types")
      .insert(input)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("engine-types");
    return data as EngineType;
  },
});

export const updateEngineType = wrapAction({
  schema: UpdateEngineTypeInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<EngineType> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("engine_types")
      .update(fields)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("engine-types");
    return data as EngineType;
  },
});

export const toggleEngineTypeActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<EngineType> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("engine_types")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("engine-types");
    return data as EngineType;
  },
});

/**
 * Wires an engine to the package whose labour charge is its oil-change labour.
 *
 * Engine names and package names never lined up reliably (see migration 0130),
 * so this link is what the oil-detail Labour column reads. Passing null unlinks.
 */
export const setEngineLabourPackage = wrapAction({
  schema: SetEngineLabourPackageInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ id, labour_package_id }): Promise<EngineType> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("engine_types")
      .update({ labour_package_id })
      .eq("id", id)
      .select("*")
      .single();
    if (error) {
      // 42703 = column doesn't exist → migration 0130 hasn't been applied.
      if (error.code === "42703" || error.code === "PGRST204") {
        throw new Error(
          "Labour packages need migration 0130 — apply it before linking engines.",
        );
      }
      throw error;
    }
    revalidatePricing("engine-types");
    return data as EngineType;
  },
});

/**
 * Links several engines to their packages in one go, after a human has looked
 * at the proposals from `suggestEngineLabourPackages`.
 *
 * The updates fire together: the database is in Seoul and the shops are in
 * Ontario, so 28 sequential round-trips would take half a minute.
 */
export const applyEngineLabourPackages = wrapAction({
  schema: ApplyEngineLabourPackagesInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ links }): Promise<{ linked: number }> => {
    const supabase = await createClient();
    const results = await Promise.all(
      links.map((l) =>
        supabase
          .from("engine_types")
          .update({ labour_package_id: l.package_id })
          .eq("id", l.engine_id)
          .select("id")
          .single(),
      ),
    );
    const failed = results.find((r) => r.error);
    if (failed?.error) {
      if (failed.error.code === "42703" || failed.error.code === "PGRST204") {
        throw new Error(
          "Labour packages need migration 0130 — apply it before linking engines.",
        );
      }
      throw failed.error;
    }
    revalidatePricing("engine-types");
    return { linked: results.length };
  },
});

// ----------------------------------------------------------------------------
// engine_filter_options — the filter brands an engine is sold with (0150).
// Adding and removing go through SQL functions because both move the engine's
// prices, locks and filters between "the engine" and "this option", which has
// to happen in one transaction or a price list shows a gap in between.
// ----------------------------------------------------------------------------

export const addEngineFilterOption = wrapAction({
  schema: AddEngineFilterOptionInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("add_engine_filter_option", {
      p_engine: input.engine_type_id,
      p_package: input.package_id,
      p_label: input.label,
      p_capacity: input.oil_capacity_litres,
    });
    if (error) {
      if (error.code === "PGRST202") throw new Error(NEEDS_0150);
      throw error;
    }
    revalidatePricing("engine-types");
    return { id: data as string };
  },
});

export const updateEngineFilterOption = wrapAction({
  schema: UpdateEngineFilterOptionInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<EngineFilterOption> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("engine_filter_options")
      .update(fields)
      .eq("id", id)
      .select("id, engine_type_id, package_id, label, oil_capacity_litres, sort_order")
      .single();
    if (error) {
      if (isMissingRelation(error)) throw new Error(NEEDS_0150);
      if (error.code === "23505") {
        throw new Error("This engine already has a filter option with that name or that package.");
      }
      throw error;
    }
    revalidatePricing("engine-types");
    return data as EngineFilterOption;
  },
});

export const removeEngineFilterOption = wrapAction({
  schema: RemoveEngineFilterOptionInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ id }): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { error } = await supabase.rpc("remove_engine_filter_option", { p_option: id });
    if (error) {
      if (error.code === "PGRST202") throw new Error(NEEDS_0150);
      throw error;
    }
    revalidatePricing("engine-types");
    return { id };
  },
});

export const deleteEngineType = wrapAction({
  schema: DeleteEngineTypeInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string }> => {
    const supabase = await createClient();
    // engine_filters/engine_sell_prices cascade automatically; sales_jobs.engine_type_id
    // has no cascade, so a job with real history blocks the delete via FK violation.
    const { error } = await supabase.from("engine_types").delete().eq("id", input.id);
    if (error) {
      if (error.code === "23503") {
        // Only counted on this failure path, so a normal delete stays one
        // round trip. The code lets the Engine types page offer "Merge into…"
        // instead of a dead end — a duplicate's history can move, not vanish.
        const { count } = await supabase
          .from("sales_jobs")
          .select("id", { count: "exact", head: true })
          .eq("engine_type_id", input.id);
        const jobs = count ?? 0;
        throw Object.assign(
          new Error(
            jobs > 0
              ? `This engine is on ${jobs} sales job${jobs === 1 ? "" : "s"}, so it can't be deleted. Merge it into the engine it duplicates, or deactivate it.`
              : "This engine has been used on a sales job and can't be deleted — merge it into the engine it duplicates, or deactivate it.",
          ),
          { code: "engine_in_use" },
        );
      }
      throw error;
    }
    revalidatePricing("engine-types");
    return { id: input.id };
  },
});

/**
 * Folds a duplicate engine into the one it duplicates: its sales jobs move to
 * the kept engine, then the duplicate is deleted (merge_engine_types, 0144).
 * The duplicate's own filters, manual prices and price-lock rows are dropped,
 * never copied — copying them would change what the kept engine charges.
 */
export const mergeEngineType = wrapAction({
  schema: MergeEngineTypesInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ target_id, source_id }): Promise<{ moved_jobs: number }> => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("merge_engine_types", {
      p_target: target_id,
      p_source: source_id,
    });
    if (error) {
      if (error.code === "PGRST202") {
        throw new Error(
          "Merging engines needs migration 0144_merge_engine_types.sql — apply it to the database, then try again.",
        );
      }
      throw error;
    }
    revalidatePricing("engine-types");
    return { moved_jobs: Number(data) || 0 };
  },
});

// ============================================================================
// parts — create / update / toggle active
// ============================================================================

/**
 * Side-effect: if the part references a brand name that isn't yet in the
 * `part_brands` lookup, upsert it so the dropdown picks it up next time.
 * Categories are now FK-linked so they can't drift.
 */
async function syncBrandRef(
  supabase: Awaited<ReturnType<typeof createClient>>,
  brand: string,
) {
  const br = brand.trim();
  if (!br) return;
  const { error } = await supabase
    .from("part_brands")
    .upsert({ name: br }, { onConflict: "name", ignoreDuplicates: true });
  if (error) console.error("[syncBrandRef]", error);
}

// Lightweight, debounce-friendly check for the Part form's "this part number
// is already in the catalog" warning. Match is case-insensitive on
// part_number alone — the (part_number, brand) unique constraint is the
// hard guard at the DB level; this surfaces same-number-different-brand
// collisions too because that's almost always a typo / duplicate entry.
export async function checkPartNumberExists(input: {
  part_number: string;
  excludeId?: string | null;
}): Promise<{ exists: boolean; matches: { id: string; part_number: string; brand: string; active: boolean }[] }> {
  const partNumber = input.part_number.trim();
  if (partNumber.length < 2) return { exists: false, matches: [] };

  const supabase = await createClient();
  let query = supabase
    .from("parts")
    .select("id, part_number, brand, active")
    .ilike("part_number", partNumber)
    .limit(5);
  if (input.excludeId) query = query.neq("id", input.excludeId);

  const { data, error } = await query;
  if (error) throw error;
  const matches = (data ?? []) as { id: string; part_number: string; brand: string; active: boolean }[];
  return { exists: matches.length > 0, matches };
}

export const createPart = wrapAction({
  schema: CreatePartInput,
  page: "settings_pricing_parts",
  // Adding a part also works with the Add-only right (client 2026-12-17:
  // view only / view + add / view + add + edit).
  add: "settings_pricing_parts",
  handler: async (input): Promise<Part> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("parts")
      .insert(input)
      .select(PART_SELECT)
      .single();
    if (error) throw error;
    await syncBrandRef(supabase, input.brand);
    revalidatePricing("parts");
    revalidatePath("/settings/pricing/categories");
    revalidatePath("/settings/pricing/brands");
    return mergePartCategory(data as unknown as PartJoinRow);
  },
});

export const updatePart = wrapAction({
  schema: UpdatePartInput,
  page: "settings_pricing_parts",
  // Who: the page's Update right (Admin, or a parts manager given it).
  handler: async ({ id, ...fields }): Promise<Part> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("parts")
      .update(fields)
      .eq("id", id)
      .select(PART_SELECT)
      .single();
    if (error) throw error;
    await syncBrandRef(supabase, fields.brand);
    revalidatePricing("parts");
    revalidatePath("/settings/pricing/categories");
    revalidatePath("/settings/pricing/brands");
    return mergePartCategory(data as unknown as PartJoinRow);
  },
});

export const togglePartActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_parts",
  // Who: the page's Update right (Admin, or a parts manager given it).
  handler: async (input): Promise<Part> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("parts")
      .update({ active: input.active })
      .eq("id", input.id)
      .select(PART_SELECT)
      .single();
    if (error) throw error;
    revalidatePricing("parts");
    return mergePartCategory(data as unknown as PartJoinRow);
  },
});

// ============================================================================
// service_costs — create / update / toggle active
// ============================================================================

export const createServiceCost = wrapAction({
  schema: CreateServiceCostInput,
  page: "settings_pricing_service_costs",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<ServiceCost> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_costs")
      .insert(input)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("service-costs");
    return data as ServiceCost;
  },
});

export const updateServiceCost = wrapAction({
  schema: UpdateServiceCostInput,
  page: "settings_pricing_service_costs",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<ServiceCost> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_costs")
      .update(fields)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("service-costs");
    return data as ServiceCost;
  },
});

export const toggleServiceCostActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_service_costs",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<ServiceCost> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_costs")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("service-costs");
    return data as ServiceCost;
  },
});

// ============================================================================
// volume_tiers — create / update / delete (no active flag on this table;
// rows are cheap and FK-owned by oil_types via cascade).
// ============================================================================

export const createVolumeTier = wrapAction({
  schema: CreateVolumeTierInput,
  page: "settings_pricing_volume_tiers",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<VolumeTier> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("volume_tiers")
      .insert(input)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("volume-tiers");
    return data as VolumeTier;
  },
});

export const updateVolumeTier = wrapAction({
  schema: UpdateVolumeTierInput,
  page: "settings_pricing_volume_tiers",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<VolumeTier> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("volume_tiers")
      .update(fields)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("volume-tiers");
    return data as VolumeTier;
  },
});

/**
 * Save the gallon tiers of one oil, or the same set on several (0175). The set
 * replaces what those oils had; an empty one puts them back on their litre
 * tiers. New brackets go in before old ones come out, so an oil change priced
 * in between never finds none.
 */
export const setGallonTiers = wrapAction({
  schema: SetGallonTiersInput,
  page: "settings_pricing_volume_tiers",
  roles: ["owner", "co_owner"],
  handler: async ({ oil_type_ids, tiers }): Promise<{ oils: number }> => {
    const supabase = await createClient();
    const needs0175 = (err: { code?: string }) =>
      isMissingRelation(err)
        ? new Error("Gallon tiers need migration 0175_gallon_tiers.sql — apply it to the database, then try again.")
        : err;
    if (tiers.length > 0) {
      const { error } = await supabase
        .from("gallon_tiers")
        .upsert(
          oil_type_ids.flatMap((oil_type_id) => tiers.map((t) => ({ oil_type_id, ...t }))),
          { onConflict: "oil_type_id,min_jugs" },
        );
      if (error) throw needs0175(error);
    }
    let stale = supabase.from("gallon_tiers").delete().in("oil_type_id", oil_type_ids);
    if (tiers.length > 0) {
      stale = stale.not("min_jugs", "in", `(${tiers.map((t) => t.min_jugs).join(",")})`);
    }
    const { error: delErr } = await stale;
    if (delErr) throw needs0175(delErr);
    revalidatePricing("volume-tiers");
    return { oils: oil_type_ids.length };
  },
});

export const deleteVolumeTier = wrapAction({
  schema: DeleteVolumeTierInput,
  page: "settings_pricing_volume_tiers",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { error } = await supabase
      .from("volume_tiers")
      .delete()
      .eq("id", input.id);
    if (error) throw error;
    revalidatePricing("volume-tiers");
    return { id: input.id };
  },
});

// ============================================================================
// engine_filters — upsert (by engine + part unique) and delete
// ============================================================================

export const upsertEngineFilter = wrapAction({
  schema: UpsertEngineFilterInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async ({ engine_option_id, ...input }): Promise<EngineFilter> => {
    const supabase = await createClient();
    // 0150 made a filter unique per (engine, part, option). Before it the
    // column isn't there, and the only key is (engine, part).
    let { data, error } = await supabase
      .from("engine_filters")
      .upsert(
        { ...input, engine_option_id: engine_option_id ?? null },
        { onConflict: "engine_type_id,part_id,engine_option_id" },
      )
      .select("*")
      .single();
    if (isMissingColumn(error, "engine_option_id")) {
      if (engine_option_id) throw new Error(NEEDS_0150);
      ({ data, error } = await supabase
        .from("engine_filters")
        .upsert(input, { onConflict: "engine_type_id,part_id" })
        .select("*")
        .single());
    }
    if (error) throw error;
    revalidatePricing("engine-types");
    return data as EngineFilter;
  },
});

export const deleteEngineFilter = wrapAction({
  schema: DeleteEngineFilterInput,
  page: "settings_pricing_engine_types",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { error } = await supabase
      .from("engine_filters")
      .delete()
      .eq("id", input.id);
    if (error) throw error;
    revalidatePricing("engine-types");
    return { id: input.id };
  },
});

// Search action used by the engine-detail part picker.
export const searchPartsForEngine = wrapAction({
  schema: z.object({ q: z.string().trim().max(100).optional() }),
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<Part[]> => {
    return listPartsForPicker(input.q);
  },
});

// ============================================================================
// part_categories — create / update (with cascade rename on parts) / toggle
// ============================================================================

/** The write was refused because part_categories.cost_bucket isn't there yet (0147). */
function isMissingCostBucket(error: { code?: string; message?: string }): boolean {
  return (
    (error.code === "PGRST204" || error.code === "42703") &&
    /cost_bucket/i.test(error.message ?? "")
  );
}

/** Drops cost_bucket for a database without 0147 — the category-name rule
 *  (costBucketFor) covers it until then. */
function withoutCostBucket<T extends { cost_bucket?: unknown }>(row: T) {
  const { cost_bucket: _bucket, ...rest } = row;
  void _bucket;
  return rest;
}

export const createPartCategory = wrapAction({
  schema: CreatePartCategoryInput,
  page: "settings_pricing_categories",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<PartCategory> => {
    const supabase = await createClient();
    const insert = (row: object) =>
      supabase.from("part_categories").insert(row).select("*").single();
    let { data, error } = await insert({ ...input, name: input.name.trim() });
    if (error && isMissingCostBucket(error)) {
      ({ data, error } = await insert({ ...withoutCostBucket(input), name: input.name.trim() }));
    }
    if (error) throw error;
    revalidatePricing("categories");
    revalidatePath("/settings/pricing/parts");
    return data as PartCategory;
  },
});

export const updatePartCategory = wrapAction({
  schema: UpdatePartCategoryInput,
  page: "settings_pricing_categories",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<PartCategory> => {
    const supabase = await createClient();
    const update = (row: object) =>
      supabase.from("part_categories").update(row).eq("id", id).select("*").single();
    let { data, error } = await update({ ...fields, name: fields.name.trim() });
    if (error && isMissingCostBucket(error)) {
      ({ data, error } = await update({ ...withoutCostBucket(fields), name: fields.name.trim() }));
    }
    if (error) throw error;
    // Parts are FK-linked, so a name change is automatically visible on every
    // part — no cascade needed.
    revalidatePricing("categories");
    revalidatePath("/settings/pricing/parts");
    return data as PartCategory;
  },
});

export const togglePartCategoryActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_categories",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<PartCategory> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("part_categories")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("categories");
    revalidatePath("/settings/pricing/parts");
    return data as PartCategory;
  },
});

// ============================================================================
// part_brands — create / update (with cascade rename on parts) / toggle
// ============================================================================

export const createPartBrand = wrapAction({
  schema: CreatePartBrandInput,
  page: "settings_pricing_brands",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<PartBrand> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("part_brands")
      .insert({ ...input, name: input.name.trim() })
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("brands");
    revalidatePath("/settings/pricing/parts");
    return data as PartBrand;
  },
});

export const updatePartBrand = wrapAction({
  schema: UpdatePartBrandInput,
  page: "settings_pricing_brands",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<PartBrand> => {
    const supabase = await createClient();
    const { data: prev, error: prevErr } = await supabase
      .from("part_brands")
      .select("name")
      .eq("id", id)
      .single();
    if (prevErr) throw prevErr;

    const nextName = fields.name.trim();
    const { data, error } = await supabase
      .from("part_brands")
      .update({ ...fields, name: nextName })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;

    if (prev && prev.name !== nextName) {
      const { error: cascadeErr } = await supabase
        .from("parts")
        .update({ brand: nextName })
        .eq("brand", prev.name);
      if (cascadeErr) throw cascadeErr;
    }

    revalidatePricing("brands");
    revalidatePath("/settings/pricing/parts");
    return data as PartBrand;
  },
});

export const togglePartBrandActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_brands",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<PartBrand> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("part_brands")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePricing("brands");
    revalidatePath("/settings/pricing/parts");
    return data as PartBrand;
  },
});

/**
 * Transparent upsert used when the user types a brand-new category/brand name
 * in the Part form. Creates the row if missing; does nothing if it already
 * exists. Returns the canonical name (trimmed).
 */
export const ensurePartCategory = wrapAction({
  schema: z.object({ name: z.string().trim().min(1).max(80) }),
  page: ["settings_pricing_parts", "settings_pricing_categories"],
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ name: string }> => {
    const supabase = await createClient();
    const name = input.name.trim();
    const { error } = await supabase
      .from("part_categories")
      .upsert({ name }, { onConflict: "name", ignoreDuplicates: true });
    if (error) throw error;
    revalidatePricing("categories");
    return { name };
  },
});

export const ensurePartBrand = wrapAction({
  schema: z.object({ name: z.string().trim().min(1).max(80) }),
  page: ["settings_pricing_parts", "settings_pricing_brands"],
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ name: string }> => {
    const supabase = await createClient();
    const name = input.name.trim();
    const { error } = await supabase
      .from("part_brands")
      .upsert({ name }, { onConflict: "name", ignoreDuplicates: true });
    if (error) throw error;
    revalidatePricing("brands");
    return { name };
  },
});

// ============================================================================
// Price history (audit log for cost / list-price / mhsw / oil cost / labour)
// ============================================================================

export interface PriceHistoryRow {
  id: string;
  entity_type: "part" | "oil_type" | "service_cost";
  entity_id: string;
  field: string;
  old_value: number | null;
  new_value: number | null;
  changed_by: string | null;
  changed_at: string;
  entity_label: string;
  changed_by_label: string | null;
}

export async function listPriceHistory(
  limit = 200,
): Promise<PriceHistoryRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("price_history")
    .select("*")
    .order("changed_at", { ascending: false })
    .limit(limit);
  if (error) throw error;

  const rows = (data ?? []) as Omit<PriceHistoryRow, "entity_label" | "changed_by_label">[];
  if (rows.length === 0) return [];

  const partIds = rows.filter((r) => r.entity_type === "part").map((r) => r.entity_id);
  const oilIds = rows.filter((r) => r.entity_type === "oil_type").map((r) => r.entity_id);
  const svcIds = rows.filter((r) => r.entity_type === "service_cost").map((r) => r.entity_id);
  const userIds = rows.map((r) => r.changed_by).filter((v): v is string => !!v);

  const [parts, oils, svcs, users] = await Promise.all([
    partIds.length
      ? supabase.from("parts").select("id, part_number, brand").in("id", partIds)
      : Promise.resolve({ data: [] }),
    oilIds.length
      ? supabase.from("oil_types").select("id, code, name").in("id", oilIds)
      : Promise.resolve({ data: [] }),
    svcIds.length
      ? supabase.from("service_costs").select("id, code, name").in("id", svcIds)
      : Promise.resolve({ data: [] }),
    userIds.length
      ? supabase.from("profiles").select("id, full_name, email").in("id", userIds)
      : Promise.resolve({ data: [] }),
  ]);

  const partMap = new Map(((parts.data ?? []) as { id: string; part_number: string; brand: string }[]).map((p) => [p.id, `${p.brand} ${p.part_number}`]));
  const oilMap = new Map(((oils.data ?? []) as { id: string; code: string; name: string }[]).map((o) => [o.id, `${o.code} — ${o.name}`]));
  const svcMap = new Map(((svcs.data ?? []) as { id: string; code: string; name: string }[]).map((s) => [s.id, `${s.code} — ${s.name}`]));
  const userMap = new Map(((users.data ?? []) as { id: string; full_name: string | null; email: string }[]).map((u) => [u.id, u.full_name ?? u.email]));

  return rows.map((r) => ({
    ...r,
    entity_label:
      r.entity_type === "part"
        ? partMap.get(r.entity_id) ?? "(deleted part)"
        : r.entity_type === "oil_type"
        ? oilMap.get(r.entity_id) ?? "(deleted oil type)"
        : svcMap.get(r.entity_id) ?? "(deleted service cost)",
    changed_by_label: r.changed_by ? userMap.get(r.changed_by) ?? null : null,
  }));
}

// ============================================================================
// Min-margin alerts — list active parts whose margin is below the configured
// app_settings.min_margin_alert_pct threshold. Margin = list_price - cost (the
// list price holds no Sell MHSW since 0169),
// expressed as a fraction of list_price.
// ============================================================================

export interface LowMarginPart {
  id: string;
  part_number: string;
  brand: string;
  category: string;
  cost: number;
  list_price: number;
  mhsw_fee: number;
  margin_amount: number;
  margin_pct: number;
}

export async function listLowMarginParts(): Promise<{
  threshold_pct: number;
  parts: LowMarginPart[];
}> {
  const supabase = await createClient();
  const [{ data: settings, error: setErr }, { data: parts, error: partsErr }] = await Promise.all([
    supabase.from("app_settings").select("min_margin_alert_pct").eq("id", 1).single(),
    supabase
      .from("parts")
      .select(
        "id, part_number, brand, cost, list_price, mhsw_fee, part_categories:category_id(name)",
      )
      .eq("active", true),
  ]);
  if (setErr) throw setErr;
  if (partsErr) throw partsErr;

  const thresholdFrac = Number((settings as { min_margin_alert_pct: number } | null)?.min_margin_alert_pct ?? 0);
  if (thresholdFrac <= 0) return { threshold_pct: 0, parts: [] };

  type Row = {
    id: string;
    part_number: string;
    brand: string;
    cost: number;
    list_price: number;
    mhsw_fee: number;
    part_categories: { name: string } | null;
  };
  const list = (parts ?? []) as unknown as Row[];
  const flagged: LowMarginPart[] = [];
  for (const p of list) {
    const lp = Number(p.list_price);
    if (lp <= 0) continue;
    const marginAmount = lp - Number(p.cost);
    const marginFrac = marginAmount / lp;
    if (marginFrac < thresholdFrac) {
      flagged.push({
        id: p.id,
        part_number: p.part_number,
        brand: p.brand,
        category: p.part_categories?.name ?? "",
        cost: Number(p.cost),
        list_price: lp,
        mhsw_fee: Number(p.mhsw_fee),
        margin_amount: Math.round(marginAmount * 100) / 100,
        margin_pct: Math.round(marginFrac * 1000) / 10,
      });
    }
  }
  flagged.sort((a, b) => a.margin_pct - b.margin_pct);
  return { threshold_pct: Math.round(thresholdFrac * 1000) / 10, parts: flagged };
}

// ============================================================================
// Sales-form auto-fill — wrapper around oil_change_price() RPC.
// ============================================================================

export const lookupOilChangePrice = wrapAction({
  schema: z.object({
    engine_type_id: z.string().uuid(),
    /** The filter option, on an engine that has them. */
    engine_option_id: z.string().uuid().nullable().optional(),
    oil_type_id: z.string().uuid(),
    oil_container: z.enum(["bulk", "gallon"]),
  }),
  roles: ["owner", "co_owner", "manager", "staff"],
  handler: async (input): Promise<{ sub_total: number | null }> => {
    const supabase = await createClient();
    // p_option_id only when there is one: before migration 0150 the function
    // takes three arguments and would not be found with a fourth.
    const { data, error } = await supabase.rpc("oil_change_price", {
      p_engine_id: input.engine_type_id,
      p_oil_type_id: input.oil_type_id,
      p_container: input.oil_container,
      ...(input.engine_option_id ? { p_option_id: input.engine_option_id } : {}),
    });
    if (error) throw error;
    return { sub_total: data == null ? null : Number(data) };
  },
});

// ============================================================================
// engine_sell_prices — manual override per (engine, oil, container), and per
// filter option on an engine that has them (0150).
// Owner-only writes. Fall-through to cost-up if no row exists.
// ============================================================================

export interface EngineSellPriceRow {
  id: string;
  engine_type_id: string;
  engine_option_id?: string | null;
  oil_type_id: string;
  container: "bulk" | "gallon";
  sell_price: number;
  notes: string | null;
}

export async function listEngineSellPrices(): Promise<EngineSellPriceRow[]> {
  const supabase = await createClient();
  // Past the 1000-row REST cap, which .limit() can't lift — page through.
  return fetchAllRows<EngineSellPriceRow>((from, to) =>
    supabase
      .from("engine_sell_prices")
      .select("*")
      .order("engine_type_id")
      .order("id")
      .range(from, to),
  );
}

const UpsertEngineSellPriceInput = z.object({
  engine_type_id: z.string().uuid(),
  /** The filter option the price is for, on an engine that has them. */
  engine_option_id: z.string().uuid().nullable().optional(),
  oil_type_id: z.string().uuid(),
  container: z.enum(["bulk", "gallon"]),
  sell_price: z.coerce.number().positive("Must be greater than zero"),
  notes: z.string().trim().max(200).nullable().optional().or(z.literal("")),
});

export const upsertEngineSellPrice = wrapAction({
  schema: UpsertEngineSellPriceInput,
  page: ["pricing_oil_detail", "pricing_oil_grid"],
  roles: ["owner", "co_owner"],
  handler: async (input, profile): Promise<EngineSellPriceRow> => {
    const supabase = await createClient();
    const row = {
      engine_type_id: input.engine_type_id,
      oil_type_id: input.oil_type_id,
      container: input.container,
      sell_price: input.sell_price,
      notes: input.notes || null,
      created_by: profile.id,
      updated_by: profile.id,
    };
    // 0150 made a price unique per (engine, oil, container, option). Before it
    // the column isn't there, and the only key is the first three.
    let { data, error } = await supabase
      .from("engine_sell_prices")
      .upsert(
        { ...row, engine_option_id: input.engine_option_id ?? null },
        { onConflict: "engine_type_id,oil_type_id,container,engine_option_id" },
      )
      .select("*")
      .single();
    if (isMissingColumn(error, "engine_option_id")) {
      if (input.engine_option_id) throw new Error(NEEDS_0150);
      ({ data, error } = await supabase
        .from("engine_sell_prices")
        .upsert(row, { onConflict: "engine_type_id,oil_type_id,container" })
        .select("*")
        .single());
    }
    if (error) throw error;
    revalidatePricing("sell-prices");
    return data as EngineSellPriceRow;
  },
});

export const deleteEngineSellPrice = wrapAction({
  schema: z.object({ id: z.string().uuid() }),
  page: ["pricing_oil_detail", "pricing_oil_grid"],
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { error } = await supabase
      .from("engine_sell_prices")
      .delete()
      .eq("id", input.id);
    if (error) throw error;
    revalidatePricing("sell-prices");
    return { id: input.id };
  },
});

// ============================================================================
// oil_price_locks — freeze the oil-detail page's selling prices for a while.
// Same model as the part-package lock: snapshot the effective price of every
// engine row, and while the lock is live that snapshot is what we charge —
// part costs, oil costs, labour and tier premiums can move underneath it.
// ============================================================================

export const lockOilPrices = wrapAction({
  schema: LockOilPricesInput,
  page: ["pricing_oil_detail", "pricing_oil_grid"],
  roles: ["owner", "co_owner"],
  handler: async (
    { oil_type_id, container, lock_until },
    profile,
  ): Promise<{ lock_until: string; item_count: number }> => {
    const supabase = await createClient();

    const { data: oilRow, error: oilErr } = await supabase
      .from("oil_types")
      .select("code")
      .eq("id", oil_type_id)
      .single();
    if (oilErr) throw oilErr;

    // Snapshot exactly what the page shows — getOilDetail is the one place
    // that knows the override / package-labour / cost-up precedence.
    const detail = await getOilDetail((oilRow as { code: string }).code, container);
    if (!detail) throw new Error("Oil type not found");

    const { data: lockRow, error: lockErr } = await supabase
      .from("oil_price_locks")
      .upsert(
        {
          oil_type_id,
          container,
          lock_until,
          created_by: profile.id,
          updated_by: profile.id,
        },
        { onConflict: "oil_type_id,container" },
      )
      .select("id")
      .single();
    if (lockErr) throw lockErr;
    const lockId = (lockRow as { id: string }).id;

    // Re-locking replaces the old snapshot rather than merging into it.
    const { error: delErr } = await supabase
      .from("oil_price_lock_items")
      .delete()
      .eq("lock_id", lockId);
    if (delErr) throw delErr;

    // Rows with no price (oil with no cost configured) can't be locked — the
    // table requires locked_price > 0, and there is nothing to freeze.
    // engine_option_id only on the rows that have one, so this still inserts
    // before migration 0150 adds the column (no engine has options then).
    const items = detail.rows
      .filter((r) => r.selling != null && r.selling > 0)
      .map((r) => ({
        lock_id: lockId,
        engine_type_id: r.engine_id,
        ...(r.option_id ? { engine_option_id: r.option_id } : {}),
        locked_price: r.selling as number,
        filter_cost: Math.round(r.filter_cost * 100) / 100,
        oil_cost: Math.round(r.oil_cost * 100) / 100,
        labour: Math.round(r.service_cost * 100) / 100,
        tier_premium: Math.round(r.volume_tier_premium * 100) / 100,
      }));
    if (items.length > 0) {
      const { error: insErr } = await supabase
        .from("oil_price_lock_items")
        .insert(items);
      if (insErr) throw insErr;
    }

    revalidatePricing();
    return { lock_until, item_count: items.length };
  },
});

export const unlockOilPrices = wrapAction({
  schema: UnlockOilPricesInput,
  page: ["pricing_oil_detail", "pricing_oil_grid"],
  roles: ["owner", "co_owner"],
  handler: async ({ oil_type_id, container }): Promise<{ ok: true }> => {
    const supabase = await createClient();
    // Items cascade with the lock row.
    const { error } = await supabase
      .from("oil_price_locks")
      .delete()
      .eq("oil_type_id", oil_type_id)
      .eq("container", container);
    if (error) throw error;
    revalidatePricing();
    return { ok: true };
  },
});

// ============================================================================
// Pricing-related app_settings — counter premium + customer-supplies labour
// (these are the GLOBAL DEFAULTS; per-part values override them), and the
// price-list effective date. Owner-only.
//
// NOTE: vacation_pay_rate / wsib_rate used to live here too, but they are a
// payroll concern and now live in the Payroll settings panel
// (updatePayrollSettings in lib/actions/payroll.ts). They are still stored on
// app_settings — just edited from /payroll.
// ============================================================================

const PricingSettingsInput = z.object({
  // Service charge — may be negative (discounts the With Service price).
  counter_premium: z.coerce.number().min(-9999999),
  customer_supplies_labour: z.coerce.number().min(0),
  dump_truck_surcharge: z.coerce.number().min(0),
  // Grease-only job fee (0149); optional so a save without it leaves it alone.
  grease_only_fee: z.coerce.number().min(0).max(9999).optional(),
  // MHSW per litre of bulk oil (0169); optional like the grease fee.
  mhsw_oil_per_litre: z.coerce.number().min(0).max(99).optional(),
  price_list_effective_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .or(z.literal("")),
});

export const updatePricingSettings = wrapAction({
  schema: PricingSettingsInput,
  page: "settings_pricing",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ ok: true }> => {
    const supabase = await createClient();
    const { error } = await supabase
      .from("app_settings")
      .update({
        counter_premium: input.counter_premium,
        customer_supplies_labour: input.customer_supplies_labour,
        dump_truck_surcharge: input.dump_truck_surcharge,
        price_list_effective_date: input.price_list_effective_date || null,
        ...(input.grease_only_fee !== undefined ? { grease_only_fee: input.grease_only_fee } : {}),
        ...(input.mhsw_oil_per_litre !== undefined ? { mhsw_oil_per_litre: input.mhsw_oil_per_litre } : {}),
      })
      .eq("id", 1);
    if (error) {
      if ((error.code === "PGRST204" || error.code === "42703") && /grease_only_fee/.test(error.message ?? "")) {
        throw new Error(
          "The grease-only fee needs migration 0149_sales_auto_lines.sql — apply it to the database, then try again.",
        );
      }
      if ((error.code === "PGRST204" || error.code === "42703") && /mhsw_oil_per_litre/.test(error.message ?? "")) {
        throw new Error(
          "MHSW on bulk oil needs migration 0169_mhsw_own_line.sql — apply it to the database, then try again.",
        );
      }
      throw error;
    }
    revalidateReference(REFERENCE_TAGS.appSettings);
    revalidatePath("/settings/pricing");
    revalidatePath("/pricing/all-filter-price");
    revalidatePath("/pricing/print-list");
    return { ok: true };
  },
});

export const updateMinMarginAlertPct = wrapAction({
  schema: z.object({ pct: z.coerce.number().min(0).max(100) }),
  page: "settings_pricing",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ pct: number }> => {
    const supabase = await createClient();
    const frac = Math.round((input.pct / 100) * 10000) / 10000;
    const { error } = await supabase
      .from("app_settings")
      .update({ min_margin_alert_pct: frac })
      .eq("id", 1);
    if (error) throw error;
    revalidateReference(REFERENCE_TAGS.appSettings);
    revalidatePath("/settings/pricing");
    revalidatePath("/analytics/products");
    return { pct: input.pct };
  },
});

// ============================================================================
// part_packages — pre-defined bundles of parts the user can drop onto a job
// ============================================================================

function revalidatePartPackages() {
  revalidatePath("/settings/pricing");
  revalidatePath("/settings/pricing/packages");
  revalidatePath("/sales/new");
  // A package's filters, fuel, grease and labour feed the oil-change pages.
  revalidatePath("/pricing/oil-detail", "layout");
  revalidatePath("/pricing/oil-grid/detail");
}

// Every field a package item carries — for the settings screens, lockPartPackage
// and the sales package picker alike, so they all get the same shape.
const PACKAGE_ITEM_SELECT =
  "id, package_id, part_id, quantity, unit_price, locked_unit_price, position, created_at, oil_type_id, litres, oil_container, transmission_service_id, " +
  "part:parts(id, brand, part_number, description, list_price, extra_price, category_id, cost, mhsw_fee, counter_premium, is_taxable, part_categories:category_id(name, unit_of_measure)), " +
  "oil_type:oil_types(id, code, name, bulk_cost_per_litre, gallon_cost_per_litre, litres_per_gallon, is_taxable), " +
  "transmission_service:transmission_services(id, name, service_kind, is_synthetic, sell_price, sell_price_2, labour, litres, oil_types:oil_type_id(code, name))";

type PackageItemPartShape = {
  id: string;
  brand: string;
  part_number: string;
  description: string | null;
  list_price: number;
  extra_price: number;
  category_id: string;
  cost: number;
  mhsw_fee: number;
  counter_premium: number | null;
  is_taxable: boolean;
  part_categories: {
    name: string;
    unit_of_measure: Part["unit_of_measure"];
  } | null;
};
type PackageItemOilShape = {
  id: string;
  code: string;
  name: string;
  bulk_cost_per_litre: number;
  gallon_cost_per_litre: number;
  litres_per_gallon: number;
  is_taxable: boolean;
};
type PackageItemTransShape = {
  id: string;
  name: string;
  service_kind: string;
  is_synthetic: boolean;
  sell_price: number;
  sell_price_2: number | null;
  labour: number | null;
  litres: number | null;
  oil_types: { code: string; name: string } | null;
};
type PackageItemDbRow = Omit<PartPackageItem, "id"> & {
  id: string;
  part: PackageItemPartShape | null;
  oil_type: PackageItemOilShape | null;
  transmission_service: PackageItemTransShape | null;
};

function toPackageItemRow(row: PackageItemDbRow): PartPackageItemRow {
  const cat = row.part?.part_categories;
  // A package charges each part at its COST only (no Sell MHSW since 0169 —
  // the job's MHSW line charges it) —
  // NO service/labour markup. Labour for a package is a single separate line
  // (the package's own "Labor charge" / labor_selling_price), never folded
  // per-part. (client 2026-06-30 — previously added the counter_premium
  // "service charge" here, which doubled up against the package labour.)
  const partCostBasis =
    row.part == null
      ? 0
      : Math.max(
          0,
          Math.round(Number(row.part.cost) * 100) / 100,
        );
  const merged: PartPackageItemRow = {
    id: row.id,
    package_id: row.package_id,
    part_id: row.part_id,
    quantity: row.quantity,
    unit_price: row.unit_price,
    locked_unit_price: row.locked_unit_price,
    position: row.position,
    created_at: row.created_at,
    oil_type_id: row.oil_type_id,
    litres: row.litres,
    oil_container: row.oil_container,
    transmission_service_id: row.transmission_service_id,
    part: row.part
      ? {
          id: row.part.id,
          brand: row.part.brand,
          part_number: row.part.part_number,
          description: row.part.description,
          list_price: Number(row.part.list_price),
          extra_price: Number(row.part.extra_price ?? 0),
          category_id: row.part.category_id,
          cost: Number(row.part.cost),
          mhsw_fee: Number(row.part.mhsw_fee),
          is_taxable: row.part.is_taxable,
          category: cat?.name ?? "",
          unit_of_measure: cat?.unit_of_measure ?? "pcs",
          package_unit_price: partCostBasis,
        }
      : null,
    oil_type: row.oil_type ?? null,
    transmission_service: row.transmission_service
      ? {
          id: row.transmission_service.id,
          name: row.transmission_service.name,
          service_kind: row.transmission_service.service_kind,
          is_synthetic: row.transmission_service.is_synthetic,
          sell_price: Number(row.transmission_service.sell_price),
          sell_price_2:
            row.transmission_service.sell_price_2 == null
              ? null
              : Number(row.transmission_service.sell_price_2),
          labour:
            row.transmission_service.labour == null
              ? null
              : Number(row.transmission_service.labour),
          litres: row.transmission_service.litres,
          oil_type_name: row.transmission_service.oil_types
            ? oilLabel(row.transmission_service.oil_types)
            : null,
        }
      : null,
  };
  return merged;
}

async function fetchPackageItems(
  supabase: Awaited<ReturnType<typeof createClient>>,
  packageIds: string[],
): Promise<Map<string, PartPackageItemRow[]>> {
  const out = new Map<string, PartPackageItemRow[]>();
  if (packageIds.length === 0) return out;
  const { data, error } = await supabase
    .from("part_package_items")
    .select(PACKAGE_ITEM_SELECT)
    .in("package_id", packageIds)
    .order("position");
  if (error) throw error;
  for (const row of (data ?? []) as unknown as PackageItemDbRow[]) {
    const arr = out.get(row.package_id) ?? [];
    arr.push(toPackageItemRow(row));
    out.set(row.package_id, arr);
  }
  return out;
}

export async function listAllPartPackages(): Promise<PartPackageWithItems[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("part_packages")
    .select("*")
    .order("active", { ascending: false })
    .order("name");
  if (error) throw error;
  const packages = (data ?? []) as PartPackage[];
  const itemsByPkg = await fetchPackageItems(supabase, packages.map((p) => p.id));
  return packages.map((p) => ({ ...p, items: itemsByPkg.get(p.id) ?? [] }));
}

export async function getPartPackage(id: string): Promise<PartPackageWithItems | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("part_packages")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const itemsByPkg = await fetchPackageItems(supabase, [id]);
  return { ...(data as PartPackage), items: itemsByPkg.get(id) ?? [] };
}

export async function listPackagesForPicker(): Promise<PartPackageWithItems[]> {
  const supabase = await createClient();
  // ONE round trip: the items ride along as an embedded resource instead of a
  // second query after the packages come back. The database is in Seoul and
  // the shops are in Ontario, so the old two-step read was the bulk of the
  // "Add package" lag. Same item shape as fetchPackageItems (toPackageItemRow).
  //
  // Returns EVERY active package, not a search page: the picker loads the list
  // once and filters it in the browser, so typing never waits on Seoul.
  // 1000 is PostgREST's max-rows ceiling.
  const { data, error } = await supabase
    .from("part_packages")
    .select(`*, part_package_items(${PACKAGE_ITEM_SELECT})`)
    .eq("active", true)
    .order("name")
    .order("position", { referencedTable: "part_package_items" })
    .limit(1000);
  if (error) throw error;
  type Row = PartPackage & { part_package_items: PackageItemDbRow[] | null };
  return ((data ?? []) as unknown as Row[]).map(({ part_package_items, ...pkg }) => ({
    ...pkg,
    items: (part_package_items ?? []).map(toPackageItemRow),
  }));
}

/** Write a package with its "without service" extra (0176), or without it on a
 *  database that doesn't have the column yet. */
async function writeWithoutServiceExtra<R extends { error: { code?: string; message?: string } | null }>(
  value: number | null | undefined,
  write: (extra: { without_service_extra?: number | null }) => PromiseLike<R>,
): Promise<R> {
  // 0 means the same as blank: one price, and nothing to ask on the job form.
  const res = await write(value === undefined ? {} : { without_service_extra: value || null });
  if (!isMissingColumn(res.error, "without_service_extra")) return res;
  if (value) {
    throw new Error(
      "The without-service price needs migration 0176_without_service_and_legal_name.sql — apply it to the database, then try again.",
    );
  }
  return write({});
}

export const createPartPackage = wrapAction({
  schema: CreatePartPackageInput,
  page: "settings_pricing_packages",
  roles: ["owner", "co_owner"],
  handler: async (input, profile): Promise<PartPackage> => {
    const supabase = await createClient();
    const { data: pkg, error: pkgErr } = await writeWithoutServiceExtra(
      input.without_service_extra,
      (extra) =>
        supabase
          .from("part_packages")
          .insert({
            name: input.name.trim(),
            description: input.description ?? null,
            active: input.active,
            labor_selling_price: input.labor_selling_price,
            labor_description: input.labor_description ?? null,
            ...extra,
            created_by: profile.id,
            updated_by: profile.id,
          })
          .select("*")
          .single(),
    );
    if (pkgErr) throw pkgErr;

    const rows = input.items.map((it, i) => ({
      package_id: (pkg as PartPackage).id,
      part_id: it.part_id ?? null,
      transmission_service_id: it.transmission_service_id ?? null,
      quantity: it.quantity,
      unit_price: it.unit_price ?? null,
      position: i,
    }));
    const { error: itemsErr } = await supabase.from("part_package_items").insert(rows);
    if (itemsErr) throw itemsErr;

    revalidatePartPackages();
    return pkg as PartPackage;
  },
});

export const updatePartPackage = wrapAction({
  schema: UpdatePartPackageInput,
  page: "settings_pricing_packages",
  roles: ["owner", "co_owner"],
  handler: async ({ id, items, ...fields }, profile): Promise<PartPackage> => {
    const supabase = await createClient();

    // Block edits while the package is locked — owner must unlock first or
    // use the merge dialog. Otherwise a delete-then-insert would wipe the
    // locked snapshots and silently break price stability.
    const { data: existing, error: existingErr } = await supabase
      .from("part_packages")
      .select("lock_until")
      .eq("id", id)
      .single();
    if (existingErr) throw existingErr;
    if (isPartPackageLocked(existing as { lock_until: string | null })) {
      throw new Error(
        "This package is price-locked. Unlock it before editing parts or labor.",
      );
    }

    const { data: pkg, error: pkgErr } = await writeWithoutServiceExtra(
      fields.without_service_extra,
      (extra) =>
        supabase
          .from("part_packages")
          .update({
            name: fields.name.trim(),
            description: fields.description ?? null,
            active: fields.active,
            labor_selling_price: fields.labor_selling_price,
            labor_description: fields.labor_description ?? null,
            ...extra,
            updated_by: profile.id,
          })
          .eq("id", id)
          .select("*")
          .single(),
    );
    if (pkgErr) throw pkgErr;

    // Replace-all for the items this form manages (parts + Trans & Diff
    // services), preserving oil-typed rows — those are seeded / managed via the
    // oil-grid linkage and never sent through this form, so a blanket delete
    // would silently wipe them.
    const { error: delErr } = await supabase
      .from("part_package_items")
      .delete()
      .eq("package_id", id)
      .is("oil_type_id", null);
    if (delErr) throw delErr;

    // New part/trans rows go after any preserved oil rows.
    const { count: oilCount } = await supabase
      .from("part_package_items")
      .select("id", { count: "exact", head: true })
      .eq("package_id", id)
      .not("oil_type_id", "is", null);
    const offset = oilCount ?? 0;

    const rows = items.map((it, i) => ({
      package_id: id,
      part_id: it.part_id ?? null,
      transmission_service_id: it.transmission_service_id ?? null,
      quantity: it.quantity,
      unit_price: it.unit_price ?? null,
      position: offset + i,
    }));
    const { error: insErr } = await supabase.from("part_package_items").insert(rows);
    if (insErr) throw insErr;

    revalidatePartPackages();
    return pkg as PartPackage;
  },
});

export const lockPartPackage = wrapAction({
  schema: LockPartPackageInput,
  page: "settings_pricing_packages",
  roles: ["owner", "co_owner"],
  handler: async ({ id, lock_until }, profile): Promise<PartPackage> => {
    const supabase = await createClient();

    // Pull the package + items so we can snapshot effective catalog prices.
    const itemsByPkg = await fetchPackageItems(supabase, [id]);
    const items = itemsByPkg.get(id) ?? [];

    const { data: pkgRow, error: pkgErr } = await supabase
      .from("part_packages")
      .select("*")
      .eq("id", id)
      .single();
    if (pkgErr) throw pkgErr;
    const pkg = pkgRow as PartPackage;

    // Snapshot each item's effective catalog price → locked_unit_price.
    for (const it of items) {
      const snap = effectiveCatalogPriceForItem(it);
      const { error } = await supabase
        .from("part_package_items")
        .update({ locked_unit_price: snap })
        .eq("id", it.id);
      if (error) throw error;
    }

    // Snapshot the labor selling price.
    const { data: updated, error: updErr } = await supabase
      .from("part_packages")
      .update({
        lock_until,
        labor_locked_selling_price: pkg.labor_selling_price,
        updated_by: profile.id,
      })
      .eq("id", id)
      .select("*")
      .single();
    if (updErr) throw updErr;

    revalidatePartPackages();
    return updated as PartPackage;
  },
});

export const unlockPartPackage = wrapAction({
  schema: UnlockPartPackageInput,
  page: "settings_pricing_packages",
  roles: ["owner", "co_owner"],
  handler: async ({ id }, profile): Promise<PartPackage> => {
    const supabase = await createClient();

    const { error: clrErr } = await supabase
      .from("part_package_items")
      .update({ locked_unit_price: null })
      .eq("package_id", id);
    if (clrErr) throw clrErr;

    const { data: updated, error: updErr } = await supabase
      .from("part_packages")
      .update({
        lock_until: null,
        labor_locked_selling_price: null,
        updated_by: profile.id,
      })
      .eq("id", id)
      .select("*")
      .single();
    if (updErr) throw updErr;

    revalidatePartPackages();
    return updated as PartPackage;
  },
});

export const mergePartPackagePrices = wrapAction({
  schema: MergePartPackagePricesInput,
  page: "settings_pricing_packages",
  roles: ["owner", "co_owner"],
  handler: async ({ id, items, labor_selling_price }, profile): Promise<PartPackage> => {
    const supabase = await createClient();

    // Apply the user's chosen prices: write both unit_price (the override the
    // catalog respects) AND locked_unit_price (the snapshot), so future edits
    // and future drift checks all share the same baseline.
    for (const it of items) {
      const { error } = await supabase
        .from("part_package_items")
        .update({
          unit_price: it.new_unit_price,
          locked_unit_price: it.new_unit_price,
        })
        .eq("id", it.item_id)
        .eq("package_id", id);
      if (error) throw error;
    }

    const { data: updated, error: updErr } = await supabase
      .from("part_packages")
      .update({
        labor_selling_price,
        labor_locked_selling_price: labor_selling_price,
        updated_by: profile.id,
      })
      .eq("id", id)
      .select("*")
      .single();
    if (updErr) throw updErr;

    revalidatePartPackages();
    return updated as PartPackage;
  },
});

export const togglePartPackageActive = wrapAction({
  schema: ToggleActiveInput,
  page: "settings_pricing_packages",
  roles: ["owner", "co_owner"],
  handler: async (input, profile): Promise<PartPackage> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("part_packages")
      .update({ active: input.active, updated_by: profile.id })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePartPackages();
    return data as PartPackage;
  },
});

// ============================================================================
// Trans & Diff — flat-priced service catalogue (Excel "Trans & Diff" tab).
// ============================================================================

export type TransmissionServiceKind =
  | "allison_trans"
  | "diff"
  | "trans"
  | "combined"
  | "specialty_trans"
  | "coolant_flush";

export interface TransmissionService {
  id: string;
  name: string;
  service_kind: TransmissionServiceKind;
  is_synthetic: boolean;
  oil_type_id: string | null;
  oil_type_name: string | null;
  litres: number | null;
  sell_price: number;
  /** Optional second oil (services that use two fluids). */
  oil_type_id_2: string | null;
  oil_type_name_2: string | null;
  litres_2: number | null;
  sell_price_2: number | null;
  /** 1 or 2 — which oil's sell price is charged when added to a job. */
  default_oil: number;
  /** Packaging: bulk / gallon / pail (or null). */
  container: "bulk" | "gallon" | "pail" | null;
  labour: number | null;
  notes: string | null;
  sort_order: number;
  active: boolean;
}

// Shared row shape + mapper for the two Trans & Diff list queries (both embed
// oil 1 and oil 2 by their code/name).
type TransServiceJoinRow = Omit<
  TransmissionService,
  "oil_type_name" | "oil_type_name_2"
> & {
  oil_types: { code: string; name: string } | null;
  oil_types_2: { code: string; name: string } | null;
};

function mapTransServiceRow(r: TransServiceJoinRow): TransmissionService {
  return {
    id: r.id,
    name: r.name,
    service_kind: r.service_kind,
    is_synthetic: r.is_synthetic,
    oil_type_id: r.oil_type_id,
    oil_type_name: r.oil_types ? oilLabel(r.oil_types) : null,
    litres: r.litres,
    sell_price: Number(r.sell_price),
    oil_type_id_2: r.oil_type_id_2 ?? null,
    oil_type_name_2: r.oil_types_2 ? oilLabel(r.oil_types_2) : null,
    litres_2: r.litres_2 ?? null,
    sell_price_2: r.sell_price_2 == null ? null : Number(r.sell_price_2),
    default_oil: Number(r.default_oil ?? 1),
    container: r.container ?? null,
    labour: r.labour == null ? null : Number(r.labour),
    notes: r.notes,
    sort_order: r.sort_order,
    active: r.active,
  };
}

export async function listTransmissionServices(): Promise<{
  groups: { kind: TransmissionServiceKind; label: string; rows: TransmissionService[] }[];
}> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("transmission_services")
    .select("*, oil_types:oil_type_id(code, name), oil_types_2:oil_type_id_2(code, name)")
    .eq("active", true)
    .order("sort_order")
    .order("name");
  if (error) throw error;

  const rows: TransmissionService[] = (data ?? []).map((r: TransServiceJoinRow) =>
    mapTransServiceRow(r),
  );

  // Preserve the kind order from the enum literal above for stable section order.
  const order: TransmissionServiceKind[] = [
    "allison_trans", "trans", "diff", "combined", "specialty_trans", "coolant_flush",
  ];
  const byKind = new Map<TransmissionServiceKind, TransmissionService[]>();
  for (const r of rows) {
    const arr = byKind.get(r.service_kind) ?? [];
    arr.push(r);
    byKind.set(r.service_kind, arr);
  }
  const groups = order
    .filter((k) => byKind.has(k))
    .map((kind) => ({
      kind,
      label: TRANSMISSION_KIND_LABEL[kind],
      rows: byKind.get(kind) ?? [],
    }));
  return { groups };
}

// ----------------------------------------------------------------------------
// transmission_services — create / update / toggle active (owner / co_owner)
// ----------------------------------------------------------------------------
function revalidateTransDiff() {
  revalidatePath("/pricing/trans-diff");
  revalidatePath("/pricing");
}

export const createTransmissionService = wrapAction({
  schema: CreateTransmissionServiceInput,
  page: "pricing_trans_diff",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("transmission_services")
      .insert(input)
      .select("id")
      .single();
    if (error) throw error;
    revalidateTransDiff();
    return { id: (data as { id: string }).id };
  },
});

export const updateTransmissionService = wrapAction({
  schema: UpdateTransmissionServiceInput,
  page: "pricing_trans_diff",
  roles: ["owner", "co_owner"],
  handler: async ({ id, ...fields }): Promise<{ id: string }> => {
    const supabase = await createClient();
    const { error } = await supabase
      .from("transmission_services")
      .update(fields)
      .eq("id", id);
    if (error) throw error;
    revalidateTransDiff();
    return { id };
  },
});

export const toggleTransmissionServiceActive = wrapAction({
  schema: ToggleActiveInput,
  page: "pricing_trans_diff",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<{ id: string; active: boolean }> => {
    const supabase = await createClient();
    const { error } = await supabase
      .from("transmission_services")
      .update({ active: input.active })
      .eq("id", input.id);
    if (error) throw error;
    revalidateTransDiff();
    return { id: input.id, active: input.active };
  },
});

/**
 * Flat, searchable list of active Trans & Diff services for the package
 * builder's picker. Searches name + kind label.
 */
export async function listTransServicesForPicker(
  q?: string,
): Promise<TransmissionService[]> {
  const supabase = await createClient();
  let query = supabase
    .from("transmission_services")
    .select("*, oil_types:oil_type_id(code, name), oil_types_2:oil_type_id_2(code, name)")
    .eq("active", true)
    .order("sort_order")
    .order("name")
    .limit(100);
  if (q && q.trim()) {
    // Quoted: a raw comma or period in the search box broke the .or() filter.
    const term = orFilterValue(q.trim());
    query = query.or(`name.ilike.${term},notes.ilike.${term}`);
  }
  const { data, error } = await query;
  if (error) throw error;

  return (data ?? []).map((r: TransServiceJoinRow) => mapTransServiceRow(r));
}
