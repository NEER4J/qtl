"use client";

import { Badge } from "@/components/ui/badge";
import { TableCell, TableHead } from "@/components/ui/table";
import {
  setOilLocationJugLimits,
  setOilLocationJugs,
  type InventoryOilRow,
  type OilInventoryData,
} from "@/lib/actions/inventory";

import { StockTable } from "./stock-table";

const matchesOil = (r: InventoryOilRow, q: string) =>
  r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q);

// Gallon JUGS per oil per location (0173) — counted apart from the bulk litres
// on the Oils tab. Whole jugs only, with each shop's own min / max (0174).
export function OilJugsTable({
  data,
  canEdit,
  canEditLimits = false,
}: {
  data: OilInventoryData;
  canEdit: boolean;
  /** Min/max thresholds are policy — owner/co_owner only (oil_location_jug_limits RLS). */
  canEditLimits?: boolean;
}) {
  if (!data.jugs_supported) {
    return (
      <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
        Gallon stock is counted separately from bulk oil. Apply{" "}
        <span className="font-mono text-xs">migration 0173</span> to turn it on.
      </div>
    );
  }

  // The same rows, with the jug counts where the grid expects the quantities.
  const rows = data.oils.map((o) => ({
    ...o,
    qtyByLocation: o.jugsByLocation,
    total: o.jugTotal,
    limitsByLocation: o.jugLimitsByLocation,
  }));

  return (
    <StockTable
      rows={rows}
      locations={data.locations}
      canEdit={canEdit}
      canEditLimits={canEditLimits}
      limitsSupported={data.jug_limits_supported}
      noun="oils"
      totalLabel="Total (jugs)"
      searchPlaceholder="Search oil code or name…"
      matches={matchesOil}
      leadHeaders={
        <>
          <TableHead rowSpan={2} className="min-w-[220px]">Oil</TableHead>
          <TableHead rowSpan={2} className="min-w-[100px]">Type</TableHead>
        </>
      }
      renderLead={(r) => (
        <>
          <TableCell>
            <div className="font-medium">{r.code}</div>
            <div className="text-xs text-muted-foreground">{r.name}</div>
          </TableCell>
          <TableCell>
            {r.is_engine_oil ? (
              <Badge variant="secondary" className="text-xs">Engine oil</Badge>
            ) : (
              <Badge variant="outline" className="text-xs">Other fluid</Badge>
            )}
          </TableCell>
        </>
      )}
      saveQty={(oil_type_id, location_id, qty) =>
        setOilLocationJugs({ oil_type_id, location_id, qty })
      }
      saveLimits={(oil_type_id, location_id, limit) =>
        setOilLocationJugLimits({ oil_type_id, location_id, ...limit })
      }
    />
  );
}
