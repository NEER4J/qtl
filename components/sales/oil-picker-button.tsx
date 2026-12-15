"use client";

import { useState } from "react";
import { Droplet, ChevronsUpDown } from "lucide-react";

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
import { formatMoney } from "@/lib/utils/format";
import { oilLabel } from "@/lib/utils/oil-labels";
import { cn } from "@/lib/utils";
import type { OilGroup, OilSellOption, OilType } from "@/lib/db/types";
import {
  OIL_SELL_OPTIONS,
  OIL_SELL_OPTION_LABEL,
  oilMhswRate,
  oilPartNumber,
} from "@/lib/utils/oil-sell-options";
import { oilLineGroup, oilLineRate, oilLineRateOrNull } from "@/lib/utils/oil-rate";

/** How an oil line is sold: bulk and retail per litre, gallon per jug (0170). */
export type OilContainer = OilSellOption;

export { OIL_SELL_OPTIONS, OIL_SELL_OPTION_LABEL, oilPartNumber, oilMhswRate };

/** Unit an oil line is sold in: bulk and retail per litre, gallon per container. */
export function oilUnitLabel(container: OilContainer): string {
  return container === "gallon" ? "gal" : "L";
}

// The price rule lives in lib/utils/oil-rate.ts.
export { oilLineRate, oilLineRateOrNull, oilLineGroup };

// Adds an oil grade as a standalone line item. The container and the quantity
// (litres for bulk, gallons for gallon) are chosen here so the picker can show
// what the line will actually cost before it is added.
export function OilPickerButton({
  oilTypes,
  oilGroups = [],
  onSelect,
}: {
  oilTypes: OilType[];
  oilGroups?: OilGroup[];
  onSelect: (oil: OilType, container: OilContainer, quantity: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<OilContainer>("bulk");
  // Kept as text so a half-typed "2." doesn't get clobbered mid-keystroke.
  const [qtyText, setQtyText] = useState("1");

  const parsedQty = Number(qtyText);
  const qty = Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 1;
  const unit = oilUnitLabel(container);
  const baseOil = oilTypes.find((o) => o.is_base);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQtyText("1");
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" role="combobox" aria-expanded={open}>
          <Droplet className="size-4" /> Add oil
          <ChevronsUpDown className="size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[400px]" align="start">
        <div className="flex items-center gap-1 border-b p-2">
          <span className="mr-1 text-xs text-muted-foreground">Sold as:</span>
          {OIL_SELL_OPTIONS.map((c) => (
            <Button
              key={c}
              type="button"
              size="sm"
              variant={container === c ? "default" : "outline"}
              className="h-7"
              onClick={() => setContainer(c)}
            >
              {OIL_SELL_OPTION_LABEL[c]}
            </Button>
          ))}
          <span className="ml-auto flex items-center gap-1">
            <span className="text-xs text-muted-foreground">Qty:</span>
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.5"
              value={qtyText}
              onChange={(e) => setQtyText(e.target.value)}
              className="h-7 w-16 text-right tabular-nums"
              aria-label={`Quantity in ${unit}`}
            />
            <span className="text-xs text-muted-foreground w-6">{unit}</span>
          </span>
        </div>
        <Command>
          <CommandInput placeholder="Search oil grade…" />
          <CommandList>
            <CommandEmpty>No matching oils.</CommandEmpty>
            <CommandGroup>
              {oilTypes.map((oil) => {
                const label = oilLabel(oil);
                const rate = oilLineRateOrNull(oilTypes, oil, container, oilGroups);
                const group = oilLineGroup(oil, oilGroups);
                const partNo = oilPartNumber(oil, container);
                return (
                  <CommandItem
                    key={oil.id}
                    value={`${label} ${oil.code} ${oil.name} ${partNo ?? ""}`}
                    onSelect={() => {
                      onSelect(oil, container, qty);
                      setOpen(false);
                    }}
                    className={cn("flex items-center justify-between gap-2")}
                  >
                    <span className="truncate">
                      {label}
                      {(group || partNo) && (
                        <span className="block text-[10px] text-muted-foreground">
                          {[partNo, group?.name].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </span>
                    {rate == null ? (
                      <span className="shrink-0 text-right text-[11px] font-medium text-amber-600">
                        No price set
                      </span>
                    ) : (
                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-medium tabular-nums">
                          {formatMoney(Math.round(rate * qty * 100) / 100)}
                        </span>
                        <span className="block text-[11px] tabular-nums text-muted-foreground">
                          {qty} {unit} × ${rate.toFixed(2)}/{unit}
                        </span>
                      </span>
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
        {oilGroups.length > 0 ? (
          <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
            Each grade is charged at its own Bulk / Gallon / Retail price (Oil types), else its
            oil group&apos;s rate. Quantity and price stay editable on the line.
          </p>
        ) : baseOil ? (
          <p className="border-t px-2 py-1.5 text-[11px] text-muted-foreground">
            Every grade is charged at the base rate ({oilLabel(baseOil)}).
            Quantity and price stay editable on the line.
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
