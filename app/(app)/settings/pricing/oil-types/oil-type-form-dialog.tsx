"use client";

import { useEffect, useTransition } from "react";
import { useForm, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { createOilType, updateOilType } from "@/lib/actions/pricing";
import type { OilGroup, OilSellOption, OilType } from "@/lib/db/types";
import { OIL_SELL_OPTIONS, OIL_SELL_OPTION_LABEL, autoOilPartNumber } from "@/lib/utils/oil-sell-options";

type FormValues = {
  code: string;
  name: string;
  is_base: boolean;
  oil_group_id: string;
  bulk_cost_per_litre: string;
  gallon_cost_per_litre: string;
  litres_per_gallon: string;
  is_taxable: boolean;
  is_engine_oil: boolean;
  active: boolean;
  bulk_part_number: string;
  gallon_part_number: string;
  retail_part_number: string;
  bulk_price_per_litre: string;
  gallon_price_per_jug: string;
  retail_price_per_litre: string;
  mhsw_bulk_per_litre: string;
  mhsw_gallon_per_jug: string;
  mhsw_retail_per_litre: string;
  mhsw_buy_per_litre: string;
  mhsw_buy_per_jug: string;
};

const blank: FormValues = {
  code: "",
  name: "",
  is_base: false,
  oil_group_id: "",
  bulk_cost_per_litre: "0",
  gallon_cost_per_litre: "0",
  litres_per_gallon: "4.546",
  is_taxable: true,
  is_engine_oil: true,
  active: true,
  bulk_part_number: "",
  gallon_part_number: "",
  retail_part_number: "",
  bulk_price_per_litre: "",
  gallon_price_per_jug: "",
  retail_price_per_litre: "",
  mhsw_bulk_per_litre: "0.06",
  mhsw_gallon_per_jug: "0",
  mhsw_retail_per_litre: "0.06",
  mhsw_buy_per_litre: "0",
  mhsw_buy_per_jug: "0",
};

// One row per way the oil is sold (0170): its own part number, price and MHSW.
type SellFields = {
  part: "bulk_part_number" | "gallon_part_number" | "retail_part_number";
  price: "bulk_price_per_litre" | "gallon_price_per_jug" | "retail_price_per_litre";
  mhsw: "mhsw_bulk_per_litre" | "mhsw_gallon_per_jug" | "mhsw_retail_per_litre";
  unit: string;
};
const SELL_FIELDS: Record<OilSellOption, SellFields> = {
  bulk: { part: "bulk_part_number", price: "bulk_price_per_litre", mhsw: "mhsw_bulk_per_litre", unit: "L" },
  gallon: { part: "gallon_part_number", price: "gallon_price_per_jug", mhsw: "mhsw_gallon_per_jug", unit: "jug" },
  retail: { part: "retail_part_number", price: "retail_price_per_litre", mhsw: "mhsw_retail_per_litre", unit: "L" },
};

/** What the oil group charges for an option, shown in a blank price box. */
function groupPrice(group: OilGroup | undefined, option: OilSellOption, jug: number): number | null {
  if (!group) return null;
  if (option === "bulk") return group.bulk_price_per_litre ?? null;
  if (option === "retail") return group.retail_price_per_litre ?? group.bulk_price_per_litre ?? null;
  if (group.pricing_mode === "highest_cost") {
    return group.gallon_price_per_litre != null && jug > 0
      ? Math.round(Number(group.gallon_price_per_litre) * jug * 100) / 100
      : null;
  }
  return group.gallon_price_per_container ?? null;
}

const str = (v: number | string | null | undefined) => (v == null ? "" : String(v));
const priceOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

export function OilTypeFormDialog({
  open,
  onOpenChange,
  mode,
  oilType,
  oilGroups = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  oilType?: OilType;
  /** Groups this grade can be priced by. Empty until migration 0133. */
  oilGroups?: OilGroup[];
}) {
  const [isPending, startTransition] = useTransition();
  const form = useForm<FormValues>({ defaultValues: blank });
  const watchedGroupId = form.watch("oil_group_id");
  const watchedJug = form.watch("litres_per_gallon");
  const watchedCode = form.watch("code");

  useEffect(() => {
    if (!open) return;
    form.reset(
      mode === "edit" && oilType
        ? {
            code: oilType.code,
            name: oilType.name,
            is_base: oilType.is_base,
            oil_group_id: oilType.oil_group_id ?? "",
            bulk_cost_per_litre: String(oilType.bulk_cost_per_litre),
            gallon_cost_per_litre: String(oilType.gallon_cost_per_litre),
            litres_per_gallon: String(oilType.litres_per_gallon),
            is_taxable: oilType.is_taxable,
            is_engine_oil: oilType.is_engine_oil,
            active: oilType.active,
            bulk_part_number: oilType.bulk_part_number ?? "",
            gallon_part_number: oilType.gallon_part_number ?? "",
            retail_part_number: oilType.retail_part_number ?? "",
            bulk_price_per_litre: str(oilType.bulk_price_per_litre),
            gallon_price_per_jug: str(oilType.gallon_price_per_jug),
            retail_price_per_litre: str(oilType.retail_price_per_litre),
            mhsw_bulk_per_litre: str(oilType.mhsw_bulk_per_litre ?? 0),
            mhsw_gallon_per_jug: str(oilType.mhsw_gallon_per_jug ?? 0),
            mhsw_retail_per_litre: str(oilType.mhsw_retail_per_litre ?? 0),
            mhsw_buy_per_litre: str(oilType.mhsw_buy_per_litre ?? 0),
            mhsw_buy_per_jug: str(oilType.mhsw_buy_per_jug ?? 0),
          }
        : blank,
    );
  }, [open, mode, oilType, form]);

  const onSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      const payload = {
        code: values.code.toUpperCase().trim(),
        name: values.name.trim(),
        // Not edited here any more (oil groups replaced it), but the flag is
        // still the fallback for grades in no group and UpdateOilTypeInput
        // defaults it to false — so send the value the oil already has, or
        // ticking any other field would silently clear the base grade.
        is_base: mode === "edit" ? (oilType?.is_base ?? false) : false,
        oil_group_id: values.oil_group_id || null,
        bulk_cost_per_litre: Number(values.bulk_cost_per_litre),
        gallon_cost_per_litre: Number(values.gallon_cost_per_litre),
        litres_per_gallon: Number(values.litres_per_gallon),
        is_taxable: values.is_taxable,
        is_engine_oil: values.is_engine_oil,
        active: values.active,
        bulk_part_number: values.bulk_part_number.trim() || null,
        gallon_part_number: values.gallon_part_number.trim() || null,
        retail_part_number: values.retail_part_number.trim() || null,
        // Blank price = the oil group's price.
        bulk_price_per_litre: priceOrNull(values.bulk_price_per_litre),
        gallon_price_per_jug: priceOrNull(values.gallon_price_per_jug),
        retail_price_per_litre: priceOrNull(values.retail_price_per_litre),
        mhsw_bulk_per_litre: Number(values.mhsw_bulk_per_litre) || 0,
        mhsw_gallon_per_jug: Number(values.mhsw_gallon_per_jug) || 0,
        mhsw_retail_per_litre: Number(values.mhsw_retail_per_litre) || 0,
        mhsw_buy_per_litre: Number(values.mhsw_buy_per_litre) || 0,
        mhsw_buy_per_jug: Number(values.mhsw_buy_per_jug) || 0,
      };
      const res =
        mode === "create"
          ? await createOilType(payload)
          : await updateOilType({ ...payload, id: oilType!.id });
      if (!res.ok) {
        toast.error(res.error);
        if (res.fieldErrors) {
          for (const [k, v] of Object.entries(res.fieldErrors)) {
            form.setError(k as keyof FormValues, { message: v.join(", ") });
          }
        }
        return;
      }
      toast.success(mode === "create" ? "Oil type created" : "Oil type updated");
      onOpenChange(false);
    });
  });

  const group = oilGroups.find((g) => g.id === watchedGroupId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "New oil type" : "Edit oil type"}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[160px_1fr]">
              <FormField
                control={form.control}
                name="code"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Code *</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="15W40"
                        maxLength={30}
                        className="uppercase"
                        {...field}
                        onChange={(e) => field.onChange(e.target.value.toUpperCase())}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name *</FormLabel>
                    <FormControl>
                      <Input placeholder="Delo 400 LE 15W40" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormField
                control={form.control}
                name="bulk_cost_per_litre"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Bulk cost $ / litre *</FormLabel>
                    <FormControl>
                      <Input type="number" min="0" step="0.0001" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="gallon_cost_per_litre"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Gallon cost $ / gallon *</FormLabel>
                    <FormControl>
                      <Input type="number" min="0" step="0.0001" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="litres_per_gallon"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Litres per gallon *</FormLabel>
                    <FormControl>
                      <Input type="number" min="0.1" step="0.001" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">
              Jug size in litres for this oil (Chevron 3.78, Mobil 4, Shell 5; 4.546 = Imperial
              gallon). Used to convert the per-gallon price into a per-litre rate when pricing
              oil-change jobs.
            </p>

            {oilGroups.length === 0 ? (
              <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Oil group</span> — no groups exist
                yet, so this grade is charged at the single base grade&apos;s rate on a sales
                line. Create one under Settings → Pricing → Oil groups.
              </div>
            ) : (
              <FormField
                control={form.control}
                name="oil_group_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Oil group</FormLabel>
                    <FormControl>
                      <select
                        className="border-input bg-background ring-offset-background focus-visible:ring-ring flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:outline-none"
                        value={field.value}
                        onChange={(e) => field.onChange(e.target.value)}
                      >
                        <option value="">No group — use the base grade</option>
                        {oilGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                            {g.bulk_price_per_litre != null
                              ? ` — $${Number(g.bulk_price_per_litre).toFixed(2)}/L`
                              : ""}
                          </option>
                        ))}
                      </select>
                    </FormControl>
                    <FormDescription className="text-xs">
                      The price an oil line of this grade is charged at on a sales job, unless
                      the grade has its own price below. The cost fields above stay the
                      shop&apos;s own cost and are unaffected.
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <div className="space-y-2 rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">How it&apos;s sold</p>
                <p className="text-xs text-muted-foreground">
                  The sales job asks which one. Each has its own part number (printed on the
                  invoice), price and MHSW. Leave a part # blank to use the one shown (the
                  oil&apos;s code, plus -GAL or -RTL). Leave a price blank to use the oil group&apos;s. MHSW
                  goes on the job&apos;s automatic &quot;MHSW — oil&quot; line: Bulk and Retail
                  per litre, Gallon per jug. Retail is a walk-in&apos;s litre or two, and the oil
                  past the engine&apos;s capacity on an oil change.
                </p>
              </div>
              <div className="grid grid-cols-[64px_1fr_1fr_1fr] items-center gap-2">
                <span />
                <span className="text-xs text-muted-foreground">Part #</span>
                <span className="text-xs text-muted-foreground">Price</span>
                <span className="text-xs text-muted-foreground">MHSW</span>
                {OIL_SELL_OPTIONS.map((opt) => {
                  const gp = groupPrice(group, opt, Number(watchedJug) || 0);
                  return (
                    <SellOptionRow
                      key={opt}
                      label={OIL_SELL_OPTION_LABEL[opt]}
                      form={form}
                      fields={SELL_FIELDS[opt]}
                      partPlaceholder={autoOilPartNumber(watchedCode, opt) ?? "Part #"}
                      pricePlaceholder={
                        gp != null ? `Group $${Number(gp).toFixed(2)}` : group ? "Needs a price" : "Group price"
                      }
                    />
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">MHSW when buying</p>
                <p className="text-xs text-muted-foreground">
                  What the supplier charges. It fills the MHSW box on an expense line for this oil,
                  where you can still change it. Example: $0.22 a litre is $1.10 on a 5 L jug.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>Bulk</span>
                  <UnitInput unit="L" {...form.register("mhsw_buy_per_litre")} />
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>Gallon</span>
                  <UnitInput unit="jug" {...form.register("mhsw_buy_per_jug")} />
                </label>
              </div>
            </div>

            <FormField
              control={form.control}
              name="is_taxable"
              render={({ field }) => (
                <FormItem className="flex items-center gap-2 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
                  </FormControl>
                  <div className="leading-none">
                    <FormLabel className="cursor-pointer">Taxable (gallon)</FormLabel>
                    <FormDescription className="text-xs">
                      When checked, gallon oil sales of this grade attract HST. The price grid shows pre- and post-tax columns.
                    </FormDescription>
                  </div>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="is_engine_oil"
              render={({ field }) => (
                <FormItem className="flex items-center gap-2 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
                  </FormControl>
                  <div className="leading-none">
                    <FormLabel className="cursor-pointer">Engine oil</FormLabel>
                    <FormDescription className="text-xs">
                      When checked, this grade appears in the Oil-change price grid. Uncheck for coolant / transmission / differential fluids.
                    </FormDescription>
                  </div>
                </FormItem>
              )}
            />

            {mode === "edit" && (
              <FormField
                control={form.control}
                name="active"
                render={({ field }) => (
                  <FormItem className="flex items-center gap-2 space-y-0">
                    <FormControl>
                      <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
                    </FormControl>
                    <FormLabel className="cursor-pointer">Active</FormLabel>
                  </FormItem>
                )}
              />
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? "Saving…" : mode === "create" ? "Create" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** One "How it's sold" row: part number, price (blank = group), MHSW. */
function SellOptionRow({
  label,
  form,
  fields,
  partPlaceholder,
  pricePlaceholder,
}: {
  label: string;
  form: UseFormReturn<FormValues>;
  fields: SellFields;
  partPlaceholder: string;
  pricePlaceholder: string;
}) {
  return (
    <>
      <span className="text-sm font-medium">{label}</span>
      <Input placeholder={partPlaceholder} maxLength={40} aria-label={`${label} part number`} {...form.register(fields.part)} />
      <UnitInput
        unit={fields.unit}
        placeholder={pricePlaceholder}
        aria-label={`${label} price per ${fields.unit}`}
        {...form.register(fields.price)}
      />
      <UnitInput unit={fields.unit} aria-label={`${label} MHSW per ${fields.unit}`} {...form.register(fields.mhsw)} />
    </>
  );
}

function UnitInput({ unit, ...props }: React.ComponentProps<typeof Input> & { unit: string }) {
  return (
    <div className="relative">
      <Input type="number" min="0" step="0.0001" className="pr-10" {...props} />
      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
        /{unit}
      </span>
    </div>
  );
}
