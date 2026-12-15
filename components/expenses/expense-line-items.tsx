"use client";

import { useMemo, useState } from "react";
import { ChevronsUpDown, Droplet, Package, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { prefetchPreloadedList, usePreloadedList } from "@/hooks/use-preloaded-list";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ExpensePartPickerRow } from "@/lib/actions/expenses";
import {
  PromotionPickerButton,
  promotionLabel,
} from "@/components/sales/promotion-picker-button";
import type { OilType, Promotion } from "@/lib/db/types";
import { formatDate, formatMoney } from "@/lib/utils/format";
import { oilLabelWithCode } from "@/lib/utils/oil-labels";

export interface ExpenseLineItem {
  /** Local-only client id used for React keys; not persisted. */
  client_id: string;
  /** When set, the row was loaded from the server. */
  id?: string;
  part_id: string | null;
  vendor_part_id: string | null;
  // An oil purchase — mutually exclusive with part_id.
  oil_type_id: string | null;
  oil_container: "bulk" | "gallon" | null;
  description: string;
  quantity: number;
  unit_cost: number;
  /** MHSW the vendor billed per unit — the "Environmental charge" line under
   *  the part on their invoice. Kept apart from unit_cost, like HST (client
   *  2026-11-20); it still counts toward the bill's sub total. */
  mhsw_unit?: number;
  /** Snapshot of the part's last buying price at the moment it was picked,
   *  shown in the row so the user can see how today's unit_cost compares. */
  last_buying_price?: number | null;
}

/** Qty x (unit cost + MHSW) per line — the bill's sub total before HST. */
export function lineItemsSubTotal(items: ExpenseLineItem[]): number {
  return items.reduce(
    (sum, it) =>
      sum +
      (Number(it.quantity) || 0) * ((Number(it.unit_cost) || 0) + (Number(it.mhsw_unit) || 0)),
    0,
  );
}

/** MHSW paid on this bill: qty x MHSW per line. */
export function lineItemsMhswTotal(items: ExpenseLineItem[]): number {
  return items.reduce(
    (sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.mhsw_unit) || 0),
    0,
  );
}

function makeClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `row-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function newExpenseLineItem(partial: Partial<ExpenseLineItem> = {}): ExpenseLineItem {
  return {
    client_id: makeClientId(),
    part_id: null,
    vendor_part_id: null,
    oil_type_id: null,
    oil_container: null,
    description: "",
    quantity: 1,
    unit_cost: 0,
    mhsw_unit: 0,
    last_buying_price: null,
    ...partial,
  };
}

function OilPickerButton({
  oilTypes,
  onPick,
}: {
  oilTypes: OilType[];
  onPick: (oil: OilType, container: "bulk" | "gallon") => void;
}) {
  const [open, setOpen] = useState(false);

  if (oilTypes.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Droplet className="size-4" /> Add oil purchase
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[420px]" align="start">
        <Command>
          <CommandInput placeholder="Search oil grade…" />
          <CommandList className="max-h-[360px]">
            <CommandEmpty>No matching oil grades.</CommandEmpty>
            <CommandGroup>
              {oilTypes.map((oil) => (
                <CommandItem
                  key={oil.id}
                  value={`${oil.code} ${oil.name}`}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="min-w-0 truncate">{oilLabelWithCode(oil)}</span>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        onPick(oil, "bulk");
                        setOpen(false);
                      }}
                    >
                      Bulk
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        onPick(oil, "gallon");
                        setOpen(false);
                      }}
                    >
                      Gallon
                    </Button>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// The catalogue with last buying prices, loaded once and searched in the
// browser. Saving an expense changes a last buying price, so expense-form.tsx
// drops this copy (invalidatePreloadedList) and the next open loads it fresh.
export const EXPENSE_PARTS_URL = "/api/picker/expense-parts";
const EXPENSE_PARTS_MAX_AGE_MS = 60_000;
const MAX_VISIBLE_PARTS = 200;

function prefetchExpenseParts() {
  prefetchPreloadedList(EXPENSE_PARTS_URL, EXPENSE_PARTS_MAX_AGE_MS);
}

function PartsCatalogPicker({
  onPick,
}: {
  onPick: (part: ExpensePartPickerRow) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const catalogue = usePreloadedList<ExpensePartPickerRow[]>(EXPENSE_PARTS_URL, {
    open,
    maxAgeMs: EXPENSE_PARTS_MAX_AGE_MS,
  });
  const indexed = useMemo(
    () =>
      (catalogue.data ?? []).map((part) => ({
        part,
        haystack: `${part.part_number} ${part.description ?? ""} ${part.brand}`.toLowerCase(),
      })),
    [catalogue.data],
  );
  // listPartsForExpensePicker's rule: every word in the part #, description or
  // brand, in brand / part # order.
  const results = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out: ExpensePartPickerRow[] = [];
    for (const row of indexed) {
      if (!words.every((w) => row.haystack.includes(w))) continue;
      out.push(row.part);
      if (out.length === MAX_VISIBLE_PARTS) break;
    }
    return out;
  }, [indexed, q]);
  const emptyText =
    catalogue.data === null
      ? catalogue.failed
        ? "Couldn't load the catalogue. Close and reopen to retry."
        : "Loading parts…"
      : "No matching parts.";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          onPointerEnter={prefetchExpenseParts}
          onFocus={prefetchExpenseParts}
        >
          <Package className="size-4" /> Add part from catalog
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[640px]" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search by part #, brand, description…"
            value={q}
            onValueChange={setQ}
          />
          <CommandList className="max-h-[360px]">
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              <div className="px-2 pt-1 pb-1 text-[10px] uppercase tracking-wide text-muted-foreground grid grid-cols-[1fr_auto] gap-2">
                <span>Part</span>
                <span className="text-right pr-1">Last buying price</span>
              </div>
              {results.map((p) => (
                <CommandItem
                  key={p.id}
                  value={`${p.part_number} ${p.brand} ${p.description ?? ""}`}
                  onSelect={() => {
                    onPick(p);
                    setOpen(false);
                    setQ("");
                  }}
                  className="grid grid-cols-[1fr_auto] gap-2 items-start"
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate">
                      {p.part_number} <span className="text-muted-foreground">— {p.brand}</span>
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      {p.description || p.category}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    {p.last_buying_price != null ? (
                      <>
                        <div className="text-sm font-medium">
                          {formatMoney(p.last_buying_price)}
                        </div>
                        {p.last_buying_date && (
                          <div className="text-[10px] text-muted-foreground">
                            {formatDate(p.last_buying_date)}
                          </div>
                        )}
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function ExpenseLineItems({
  items,
  onChange,
  oilTypes = [],
}: {
  items: ExpenseLineItem[];
  onChange: (next: ExpenseLineItem[]) => void;
  /** Omit (or pass []) to hide the "Add oil purchase" button — used where the
   *  caller hasn't loaded oil types (e.g. an older embed of this component). */
  oilTypes?: OilType[];
}) {
  const oilById = useMemo(
    () => new Map(oilTypes.map((o) => [o.id, o])),
    [oilTypes],
  );

  const addPart = (p: ExpensePartPickerRow) => {
    // The part's Buy MHSW seeds the MHSW column. The catalogue cost already
    // includes it (part form: cost = base + Buy MHSW), so take it back out
    // when there's no earlier bill to copy the unit cost from.
    const mhsw_unit = p.mhsw_buy || 0;
    const unit_cost =
      p.last_buying_price ??
      Math.round(((p.cost ?? 0) - mhsw_unit) * 10000) / 10000;
    onChange([
      ...items,
      newExpenseLineItem({
        part_id: p.id,
        vendor_part_id: null,
        description: `${p.brand} ${p.part_number}${p.description ? ` — ${p.description}` : ""}`,
        quantity: 1,
        unit_cost,
        mhsw_unit,
        last_buying_price: p.last_buying_price,
      }),
    ]);
  };

  const addOil = (oil: OilType, container: "bulk" | "gallon") => {
    // Seed what we last paid. gallon_cost_per_litre is stored per JUG and
    // bulk_cost_per_litre per litre (see lib/actions/pricing.ts), which is
    // exactly the unit `quantity` is counted in for each container.
    const unit_cost =
      container === "gallon"
        ? Number(oil.gallon_cost_per_litre) || 0
        : Number(oil.bulk_cost_per_litre) || 0;
    onChange([
      ...items,
      newExpenseLineItem({
        oil_type_id: oil.id,
        oil_container: container,
        description: `${oilLabelWithCode(oil)} (${container})`,
        quantity: 1,
        unit_cost,
        // What the supplier charges as MHSW on this oil (0171), editable.
        mhsw_unit:
          Number(container === "gallon" ? oil.mhsw_buy_per_jug : oil.mhsw_buy_per_litre) || 0,
      }),
    ]);
  };

  const addPromotion = (promo: Promotion) => {
    const subtotal = lineItemsSubTotal(items);
    const raw =
      promo.discount_type === "percent"
        ? (subtotal * Number(promo.discount_value)) / 100
        : Number(promo.discount_value);
    const amount = Math.round(Math.abs(raw) * 100) / 100;
    onChange([
      ...items,
      newExpenseLineItem({
        description: `${promo.name} (${promotionLabel(promo)})`,
        quantity: 1,
        unit_cost: -amount,
      }),
    ]);
  };

  const removeRow = (clientId: string) => {
    onChange(items.filter((x) => x.client_id !== clientId));
  };

  const patchRow = (clientId: string, patch: Partial<ExpenseLineItem>) => {
    onChange(items.map((x) => (x.client_id === clientId ? { ...x, ...patch } : x)));
  };

  const total = lineItemsSubTotal(items);
  const mhswTotal = lineItemsMhswTotal(items);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <PartsCatalogPicker onPick={addPart} />
        <OilPickerButton oilTypes={oilTypes} onPick={addOil} />
        <PromotionPickerButton onSelect={addPromotion} />
        <div className="text-xs text-muted-foreground">
          Pick a part or oil to add a row — each one increases that
          item&apos;s on-hand stock at this location. Count oil the way the
          vendor billed it: bulk in litres, gallons in jugs (each jug is
          converted to litres for stock). Non-itemised expenses (rent,
          utilities) can leave items empty and enter Sub Total directly below.
        </div>
      </div>

      {items.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-center text-muted-foreground">
          No line items yet. Add a part from the catalog above.
        </div>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow>
                <TableHead>Description</TableHead>
                <TableHead className="w-24 text-right">Qty</TableHead>
                <TableHead className="w-32 text-right">Unit cost</TableHead>
                <TableHead className="w-28 text-right" title="MHSW the vendor charged per unit (their Environmental charge line)">
                  MHSW / unit
                </TableHead>
                <TableHead className="w-32 text-right">Last buying price</TableHead>
                <TableHead className="w-32 text-right">Line total</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row) => {
                const qty = Number(row.quantity) || 0;
                const cost = Number(row.unit_cost) || 0;
                const mhsw = Number(row.mhsw_unit) || 0;
                const lineTotal = qty * (cost + mhsw);
                // Oil stock is kept in litres, so a gallon line has to be
                // scaled by that oil's own jug size (4.546 / 3.785 / 4.0 all
                // occur) — mirrors migration 0132's trigger. An oil that's
                // since been deactivated won't be in the picker list, in which
                // case we just skip the preview rather than guess.
                const oil = row.oil_type_id ? oilById.get(row.oil_type_id) : undefined;
                const isGallon = row.oil_container === "gallon";
                const lpg = Number(oil?.litres_per_gallon);
                const litres = !row.oil_type_id
                  ? null
                  : isGallon
                    ? (lpg > 0 ? qty * lpg : null)
                    : qty;
                const last = row.last_buying_price;
                const drift =
                  last != null && last > 0 ? (cost - last) / last : null;
                return (
                  <TableRow key={row.client_id}>
                    <TableCell>
                      <Input
                        value={row.description}
                        onChange={(e) => patchRow(row.client_id, { description: e.target.value })}
                        placeholder="e.g. 5W30 oil — 5L"
                      />
                      {(row.part_id || row.oil_type_id) && (
                        <p className="text-[10px] text-muted-foreground mt-1">
                          {row.part_id
                            ? "From catalog"
                            : litres != null
                              ? `Oil purchase — adds ${Number(litres.toFixed(2))} L to oil stock here`
                              : "Oil purchase — added to oil stock here"}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        {/* step="any": a gallon jug is 3.785 / 4.546 L, and a
                            step of 0.01 made the browser refuse to submit a
                            3-decimal quantity. */}
                        <Input
                          type="number"
                          min="0"
                          step="any"
                          className="text-right"
                          value={row.quantity}
                          onChange={(e) =>
                            patchRow(row.client_id, { quantity: Number(e.target.value) })
                          }
                        />
                        {row.oil_type_id && (
                          <span className="text-[10px] uppercase text-muted-foreground w-7 text-left">
                            {isGallon ? "gal" : "L"}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        step="any"
                        className="text-right"
                        value={row.unit_cost}
                        onChange={(e) =>
                          patchRow(row.client_id, { unit_cost: Number(e.target.value) })
                        }
                      />
                      {row.oil_type_id && (
                        <p className="text-[10px] text-muted-foreground mt-1 text-right">
                          {isGallon ? "per jug" : "per litre"}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min="0"
                        step="any"
                        className="text-right"
                        value={row.mhsw_unit ?? 0}
                        onChange={(e) =>
                          patchRow(row.client_id, { mhsw_unit: Number(e.target.value) })
                        }
                      />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {last != null ? (
                        <div className="flex flex-col items-end">
                          <span>{formatMoney(last)}</span>
                          {drift != null && Math.abs(drift) >= 0.005 && (
                            <span
                              className={
                                drift > 0
                                  ? "text-[10px] text-amber-600"
                                  : "text-[10px] text-emerald-600"
                              }
                            >
                              {drift > 0 ? "+" : ""}
                              {(drift * 100).toFixed(1)}%
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(lineTotal)}
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => removeRow(row.client_id)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="flex items-center justify-end gap-6 px-4 py-2 border-t bg-muted/30 text-sm">
            {mhswTotal !== 0 && (
              <span>
                <span className="text-muted-foreground">of which MHSW</span>
                <span className="ml-3 font-medium tabular-nums">{formatMoney(mhswTotal)}</span>
              </span>
            )}
            <span>
              <span className="text-muted-foreground">Items total</span>
              <span className="ml-3 font-medium tabular-nums">{formatMoney(total)}</span>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
