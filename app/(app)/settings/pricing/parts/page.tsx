import { PageHelp } from "@/components/help/page-help";
import { requirePage } from "@/lib/auth/require";
import { canAddOnPage, canUpdatePage } from "@/lib/permissions/check";
import {
  listAllParts,
  listAllServiceCosts,
  listPartBrands,
  listPartCategories,
} from "@/lib/actions/pricing";
import { getAppSettings } from "@/lib/actions/reference";

import { PartsTable } from "./parts-table";

export const dynamic = "force-dynamic";

export default async function PartsAdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const profile = await requirePage("settings_pricing_parts");
  // Three levels (client 2026-12-17): view only, view + add, view + add + edit.
  const canEdit = canUpdatePage(profile, "settings_pricing_parts");
  const canAdd = canAddOnPage(profile, "settings_pricing_parts");
  const sp = await searchParams;
  // Only Active / Inactive tabs (no "All"); default to Active.
  const status: "active" | "inactive" = sp.status === "inactive" ? "inactive" : "active";

  const [parts, serviceCosts, categories, brands, settings] = await Promise.all([
    // The whole tab: search, category and brand filter in the browser
    // (parts-table.tsx), so typing never waits on a server render.
    listAllParts({ status }),
    listAllServiceCosts(),
    listPartCategories(),
    listPartBrands(),
    getAppSettings(),
  ]);

  return (
    <div className="flex flex-col gap-4 max-w-7xl">
      {/* Wide table — print in landscape with the chrome hidden. */}
      <style>{"@media print { @page { size: landscape; margin: 0.4in; } body { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }"}</style>

      <div className="print:hidden">
        <h1 className="text-2xl font-semibold tracking-tight">Parts catalogue</h1>
        <p className="text-sm text-muted-foreground">
          {parts.length} part{parts.length === 1 ? "" : "s"} total
        </p>
      </div>

      {/* Print-only header */}
      <div className="hidden print:block">
        <h1 className="text-xl font-bold">Parts price list</h1>
      </div>

      <div className="print:hidden">
      <PageHelp id="settings-pricing-parts">
        <p>
          The filter catalogue — everything you sell on the counter. Each part has a cost (what you pay),
          an MHSW environmental fee, and a margin. The list price is calculated automatically.
        </p>
        <ul>
          <li><strong>Part # + brand</strong> is unique — a single brand won&apos;t have two rows with the same number.</li>
          <li><strong>List price</strong> = cost + margin, and it appears on the filter price list that staff see. The Sell MHSW is not in the list price: each job charges it on its own &quot;MHSW — parts&quot; line.</li>
          <li><strong>Margin</strong> can be either a fixed dollar amount or a percent of the cost.</li>
          <li><strong>Service cost</strong> (optional) links this part to a labour charge. When the part is installed on an engine, that labour is added to the oil-change price automatically.</li>
          <li>Deactivate a part (never delete) — it stays on historical jobs but disappears from the price list.</li>
        </ul>
      </PageHelp>
      </div>

      <PartsTable
        parts={parts}
        serviceCosts={serviceCosts}
        categories={categories}
        brands={brands}
        globalCounterPremium={settings.counter_premium}
        globalCustomerSuppliesLabour={settings.customer_supplies_labour}
        initialFilters={{ status }}
        canAdd={canAdd}
        canEdit={canEdit}
      />
    </div>
  );
}
