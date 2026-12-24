// Collapse package line items into a single display line.
//
// A package added to a sales job is stored as several `sales_job_items` rows
// (one per part / oil / service, plus a labour row), all sharing one
// `package_group` uuid. For display — the job detail view, the PDF invoice,
// and the line-items editor — we never show that breakdown: each package
// instance becomes ONE line with its name and combined total. The underlying
// rows stay in the database so HST splits, product analytics, and cost
// reporting remain correct.

export interface GroupableLine {
  package_group?: string | null;
  package_label?: string | null;
}

/**
 * Stable grouping key for a line. Prefers the per-instance `package_group`
 * uuid; falls back to the `package_label` snapshot for pre-0068 rows (which
 * never carried a group id). Returns null for standalone lines.
 */
export function packageGroupKey(it: GroupableLine): string | null {
  if (it.package_group) return it.package_group;
  if (it.package_label) return `label:${it.package_label}`;
  return null;
}

export type DisplayRow<T> =
  | { type: "single"; item: T }
  | {
      type: "package";
      key: string;
      /** Package name to show on the collapsed line. */
      label: string;
      /** Combined total of every line in the package instance. */
      total: number;
      /** Combined total of the taxable lines only. */
      taxableTotal: number;
      /** The underlying rows (kept for callers that still need them). */
      items: T[];
    };

/**
 * Walk `items` in order, collapsing runs that share a package group into a
 * single `package` row emitted at the position of the group's first item.
 * Standalone lines pass through as `single` rows.
 *
 * @param amount   line total for an item (stored line_total, or computed).
 * @param taxable  whether the item contributes to the HST base.
 */
export function buildDisplayRows<T extends GroupableLine>(
  items: T[],
  amount: (it: T) => number,
  taxable: (it: T) => boolean,
  label: (it: T) => string,
): DisplayRow<T>[] {
  const out: DisplayRow<T>[] = [];
  const groupIndex = new Map<string, number>(); // key → index in `out`

  for (const it of items) {
    const key = packageGroupKey(it);
    if (key == null) {
      out.push({ type: "single", item: it });
      continue;
    }
    const amt = round2(amount(it));
    const taxAmt = taxable(it) ? amt : 0;
    const existing = groupIndex.get(key);
    if (existing == null) {
      out.push({
        type: "package",
        key,
        label: label(it),
        total: amt,
        taxableTotal: taxAmt,
        items: [it],
      });
      groupIndex.set(key, out.length - 1);
    } else {
      const row = out[existing] as Extract<DisplayRow<T>, { type: "package" }>;
      row.total = round2(row.total + amt);
      row.taxableTotal = round2(row.taxableTotal + taxAmt);
      row.items.push(it);
    }
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Group-key prefix of an oil folded together with its tier premium. */
export const OIL_TIER_GROUP = "oil-tier:";

export interface FoldableLine extends GroupableLine {
  description: string;
  quantity: number | string;
  unit_price: number | string;
  oil_type_id?: string | null;
  oil_container?: "bulk" | "gallon" | "retail" | null;
  auto_fee?: string | null;
  is_extra_oil?: boolean;
  is_customer_supplied?: boolean;
  /** Set on an oil line moved into a package row by foldOilChange. */
  folded_oil?: boolean;
}

/**
 * Packages sold beside an oil change, never the oil change itself: every
 * grease package (trailer, truck, free, greaser refill) and a fuel filter
 * change. The oil never prints inside one of these.
 */
const SIDE_PACKAGE = /greas|^\s*fuel filter change/i;

/** "40 L" / "3 gal" for an oil line. */
export function oilQtyText(it: FoldableLine): string {
  return `${Number(it.quantity)} ${it.oil_container === "gallon" ? "gal" : "L"}`;
}

/**
 * Show an oil change as ONE line: package + oil + volume tier premium (client
 * 2026-11-24, again 2026-12-03). The oil and the premium join the engine's
 * package, whether or not there is a premium. That is the package with the
 * most lines, leaving out side packages (see SIDE_PACKAGE) and any package
 * with an oil of its own (Trans & Diff) — the order they were added in doesn't
 * matter. With no such package the oil and premium still show as one line.
 *
 * Which oil: the job's oil-change oil (every line of it); on a job without
 * one, the only oil line. Retail oil, extra oil past the engine's capacity,
 * returns and customer-supplied oil stay on their own lines.
 *
 * Display only — the stored lines, HST and reports don't change.
 */
export function foldOilChange<T extends FoldableLine>(
  items: T[],
  jobOilTypeId?: string | null,
): (T & { folded_oil?: boolean })[] {
  const sold = items.filter(
    (it) =>
      it.oil_type_id &&
      packageGroupKey(it) == null &&
      !it.auto_fee &&
      !it.is_extra_oil &&
      it.oil_container !== "retail" &&
      !it.is_customer_supplied &&
      Number(it.unit_price) >= 0,
  );
  const ofJob = jobOilTypeId ? sold.filter((it) => it.oil_type_id === jobOilTypeId) : [];
  const oils = ofJob.length > 0 ? ofJob : sold.length === 1 ? sold : [];
  if (oils.length === 0) return items;
  const tiers = items.filter((it) => it.auto_fee === "oil_tier_premium");

  // The engine's package: most lines, first one on a tie.
  const withOil = new Set(items.filter((it) => it.oil_type_id).map((it) => packageGroupKey(it)));
  const candidates = new Map<string, { first: T; lines: number }>();
  for (const it of items) {
    const key = packageGroupKey(it);
    if (key == null || withOil.has(key) || SIDE_PACKAGE.test(it.package_label ?? "")) continue;
    const seen = candidates.get(key);
    if (seen) seen.lines += 1;
    else candidates.set(key, { first: it, lines: 1 });
  }
  let best: { first: T; lines: number } | null = null;
  for (const c of candidates.values()) if (!best || c.lines > best.lines) best = c;
  const host = best?.first;

  if (host) {
    const hostKey = packageGroupKey(host);
    const moved = new Set<T>([...oils, ...tiers]);
    const join = (it: T): T & { folded_oil?: boolean } => ({
      ...it,
      package_group: hostKey,
      package_label: host.package_label,
      folded_oil: oils.includes(it),
    });
    const rest = items.filter((it) => !moved.has(it));
    let after = 0;
    rest.forEach((it, i) => {
      if (packageGroupKey(it) === hostKey) after = i + 1;
    });
    return [...rest.slice(0, after), ...oils.map(join), ...tiers.map(join), ...rest.slice(after)];
  }

  // No package: one oil and its premium share a row of their own.
  if (oils.length !== 1 || tiers.length !== 1) return items;
  const oil = oils[0]!;
  const tier = tiers[0]!;
  const label = `${oil.description} × ${oilQtyText(oil)} (incl. volume tier)`;
  const key = `${OIL_TIER_GROUP}${oil.oil_type_id}`;
  // The premium sits right under its oil, wherever it was on the job.
  const rest = items.filter((it) => it !== tier);
  return rest.flatMap((it) =>
    it === oil
      ? [
          { ...it, package_group: key, package_label: label },
          { ...tier, package_group: key, package_label: label },
        ]
      : [it],
  );
}
