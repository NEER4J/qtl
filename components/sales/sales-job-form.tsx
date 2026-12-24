"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { TimeField12h } from "@/components/ui/time-field-12h";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyDropdownHint } from "@/components/help/empty-state";
import { InfoTip } from "@/components/help/info-tip";
import { createSalesJob, updateSalesJob } from "@/lib/actions/sales";
import {
  createCustomer,
  getCustomerSaleContext,
  type CustomerOutstanding,
  type CustomerSaleContext,
} from "@/lib/actions/customers";
import { oilLabel } from "@/lib/utils/oil-labels";
import { jugsFor } from "@/lib/utils/oil-rate";
import { createVehicle, searchVehicles } from "@/lib/actions/vehicles";
import { VehicleFormDialog } from "@/components/customers/vehicle-form-dialog";
import { FREE_GREASE_NAME, type FreeGreaseOffer } from "@/lib/utils/free-grease";
import { shortlistEngines } from "@/lib/utils/engine-match";
import { isFreeOilChangeEligible } from "@/lib/utils/free-oil-change";
import { costBucketFor } from "@/lib/utils/cost-bucket";
import type { GallonTierRow, VolumeTierRow } from "@/lib/utils/oil-tier";
import {
  autoCharges,
  reconcileAutoLines,
  splitExtraOil,
  swapInPlace,
  ANY_GALLON_OIL,
  AUTO_FEES,
  AUTO_FEE_LABEL,
  GALLON_TIER_MARK,
  type AutoFee,
  type AutoFeeWaivers,
  type AutoLineContext,
  type ExtraOilRule,
} from "@/lib/utils/sales-auto-lines";
import { lookupOilChangePrice, type GreasePartOption } from "@/lib/actions/pricing";
import { SalesJobInput } from "@/lib/schemas/sales";
import type {
  Customer,
  EngineType,
  Location,
  OilGroup,
  OilType,
  PartPackageWithItems,
  PaymentMode,
  ServiceType,
  Technician,
  UserRole,
  Vehicle,
} from "@/lib/db/types";
import { todayISO, formatDate, formatMoney } from "@/lib/utils/format";
import { formatPhone } from "@/lib/utils/phone";
import { CreatableCombobox } from "@/components/pricing/creatable-combobox";

import { CustomerComboBox, prefetchPickerCustomers, type CustomerPick } from "./customer-combobox";
import { prefetchPickerParts } from "@/components/pricing/part-picker";
import { prefetchPickerTransServices } from "@/components/pricing/trans-service-picker";
import { getPickerPackages } from "./package-picker-button";
import { VehicleNoteList, VehicleReviewDialog, vehicleNotes } from "./vehicle-review-dialog";
import { PreviousPendingAlert } from "./previous-pending-alert";
import {
  SalesLineItems,
  lineItemsSubTotal,
  lineItemsTaxableSubTotal,
  newLineItem,
  oilLineItem,
  oilLineDescription,
  needsOilPrice,
  packageLineItems,
  type LineItem,
} from "./sales-line-items";

const PAYMENT_MODES: { value: PaymentMode; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "cheque", label: "Cheque" },
  { value: "debit", label: "Debit" },
  { value: "visa", label: "Visa" },
  { value: "mastercard", label: "Mastercard" },
  { value: "etransfer", label: "E-Transfer" },
  { value: "credit_card", label: "Credit Card" },
  { value: "oc", label: "OC (Outstanding)" },
];

// Form values use strings for numeric inputs (html date/number/text) and
// only get coerced + validated at submit time via the shared zod schema.
interface FormValues {
  location_id: string;
  job_date: string;
  start_time: string;
  end_time: string;
  bay_no: string;
  upper_tech: string;
  lower_tech: string;
  invoice_no: string;
  customer_id: string | null;
  vehicle_id: string | null;
  billing_name: string;
  billing_address: string;
  business_phone: string;
  alt_phone: string;
  customer_order_no: string;
  unit_no: string;
  vehicle_year: string;
  vehicle_make: string;
  vehicle_model: string;
  vin: string;
  engine_size: string;
  license_plate: string;
  contact_no: string;
  email: string;
  odometer: string;
  service_type_id: string;
  advisor_name: string;
  is_dump_truck: boolean;
  free_grease_applied: boolean;
  free_grease_override_reason: string;
  comments: string;
  sub_total: string;
  hst: string;
  total: string;
  paid_amount: string;
  credit_applied: string;
  credited_from_job_id: string | null;
  payment_mode: PaymentMode | "";
  engine_type_id: string;
  /** The filter option, on an engine sold with a choice of filter brand. */
  engine_option_id: string;
  oil_type_id: string;
  oil_container: "bulk" | "gallon" | "";
}

export interface SalesJobFormProps {
  mode: "create" | "edit";
  initial?: Partial<FormValues> & {
    id?: string;
    auto_priced_at?: string | null;
    /** $ snapshot baked into the saved sub_total (edit mode). */
    dump_truck_surcharge?: number;
    /** Staff took over the automatic tier premium / grease-only fee (0149). */
    oil_tier_premium_waived?: boolean;
    grease_only_fee_waived?: boolean;
    /** The MHSW lines (0169). A job from before 0169 has MHSW inside its part
     *  prices, so both start waived on it. */
    mhsw_parts_waived?: boolean;
    mhsw_oil_waived?: boolean;
  };
  locations: Location[];
  serviceTypes: ServiceType[];
  engineTypes: EngineType[];
  oilTypes: OilType[];
  oilGroups?: OilGroup[];
  /** Active roster used to populate Upper tech / Lower tech / Advisor pickers. */
  technicians: Technician[];
  hstRate: number;
  /** Flat $ added to sub_total when the vehicle is a dump truck (app setting). */
  dumpTruckSurcharge: number;
  /** Volume tiers, for the automatic tier premium on oil lines. */
  volumeTiers?: VolumeTierRow[];
  /** The same by whole gallons, for an oil change poured from gallons (0175). */
  gallonTiers?: GallonTierRow[];
  /** Fee for a grease-only job (app setting; 0 = off). */
  greaseOnlyFee?: number;
  /** app_settings.mhsw_oil_per_litre — MHSW per litre of bulk oil (0169). */
  mhswOilPerLitre?: number;
  /** False until migration 0169 is applied: no automatic MHSW lines then. */
  mhswLines?: boolean;
  /** Part categories with their cost bucket — tells a grease line from a filter. */
  partCategories?: { id: string; name: string; cost_bucket?: string | null }[];
  /** Grease parts the free-grease offer can draw, the usual one first. */
  greaseParts?: GreasePartOption[];
  /** Force location to this value (staff role). */
  lockedLocationId?: string | null;
  /** Existing line items (edit mode). */
  initialItems?: LineItem[];
  /** Gates the "sell anyway" stock-shortfall override. */
  currentUserRole?: UserRole;
}

// Mirrors canOverrideStock in lib/actions/sales.ts — supervisor is a manager
// clone (app-layer role checks must list it explicitly, see 0074).
const STOCK_OVERRIDE_ROLES: ReadonlySet<UserRole> = new Set([
  "owner",
  "co_owner",
  "manager",
  "supervisor",
  "staff",
]);

// Mirrors canEditJobDate in lib/actions/sales.ts — only manager / admin may
// re-date an invoice that is already on the books.
const JOB_DATE_EDIT_ROLES: ReadonlySet<UserRole> = new Set([
  "owner",
  "co_owner",
  "manager",
  "supervisor",
]);

// Stable empty defaults: a fresh [] per render would defeat the memoized
// SalesLineItems and re-run every hook that depends on these.
const NO_OIL_GROUPS: OilGroup[] = [];
const NO_TIERS: VolumeTierRow[] = [];
const NO_GALLON_TIERS: GallonTierRow[] = [];
const NO_CATEGORIES: { id: string; name: string; cost_bucket?: string | null }[] = [];
const NO_GREASE_PARTS: GreasePartOption[] = [];

/** Package names compare like the server's engine → package fallback. */
const normPackageName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** One string for an oil change's engine, filter, oil and container picks. */
const ocPickKey = (...picks: (string | null | undefined)[]) => picks.map((p) => p ?? "").join("|");

/**
 * The package an oil change brings in — same link as the Oil detail page: the
 * filter option's package, else the engine's linked package, else a package
 * named after the engine.
 */
function linkedPackage(
  pkgs: readonly PartPackageWithItems[],
  engine: { labour_package_id?: string | null; manufacturer: string; model: string },
  option: { package_id?: string | null } | null,
): PartPackageWithItems | null {
  const linkedId = option?.package_id ?? engine.labour_package_id ?? null;
  return (
    (linkedId ? pkgs.find((p) => p.id === linkedId) : undefined) ??
    pkgs.find((p) => normPackageName(p.name) === normPackageName(`${engine.manufacturer} ${engine.model}`)) ??
    null
  );
}

/** Oil the shop sells on this line: not a package's, a fee, a return or the customer's own. */
const isSoldOil = (it: LineItem) =>
  !it.package_group && !it.auto_fee && !it.is_customer_supplied && Number(it.unit_price) >= 0;

/** A standalone oil line at the regular rate (not extra oil). */
const isPlainOilLine = (it: LineItem) => Boolean(it.oil_type_id) && !it.is_extra_oil && it.oil_container !== "retail" && isSoldOil(it);

/** Description prefix for the $0 line item that represents the free-grease offer. */
const FREE_GREASE_LINE_DESC = `${FREE_GREASE_NAME} (offer)`;

/** The free-grease offer line — a $0 row carrying our label. */
function isFreeGreaseLine(it: LineItem): boolean {
  return it.description.startsWith(FREE_GREASE_LINE_DESC);
}

/**
 * The offer as a line: the grease part itself at $0, so the grease comes off
 * inventory and its quantity can be set like any other part. Without a grease
 * part in the catalogue it falls back to a plain $0 line.
 */
function freeGreaseLine(part: GreasePartOption | undefined, quantity?: number): LineItem {
  if (!part) {
    return newLineItem({ description: FREE_GREASE_LINE_DESC, quantity: 1, unit_price: 0, is_taxable: false });
  }
  return newLineItem({
    part_id: part.id,
    description: `${FREE_GREASE_LINE_DESC} — ${part.brand} ${part.part_number}${
      part.description ? ` ${part.description}` : ""
    }`,
    quantity: quantity ?? part.usual_qty,
    unit_price: 0,
    is_taxable: false,
    unit_of_measure: part.unit_of_measure,
    part_category_id: part.category_id,
  });
}

export function SalesJobForm({
  mode,
  initial,
  locations,
  serviceTypes,
  engineTypes,
  oilTypes,
  oilGroups = NO_OIL_GROUPS,
  technicians,
  hstRate,
  dumpTruckSurcharge,
  volumeTiers = NO_TIERS,
  gallonTiers = NO_GALLON_TIERS,
  greaseOnlyFee = 0,
  mhswOilPerLitre = 0,
  mhswLines = true,
  partCategories = NO_CATEGORIES,
  greaseParts = NO_GREASE_PARTS,
  lockedLocationId,
  initialItems,
  currentUserRole,
}: SalesJobFormProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [addingNewCustomer, setAddingNewCustomer] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerVehicles, setCustomerVehicles] = useState<Vehicle[]>([]);
  const [selectedVehicle, setSelectedVehicle] = useState<Vehicle | null>(null);
  const [addVehicleOpen, setAddVehicleOpen] = useState(false);
  // Track the last auto-filled price so we can detect manual overrides on submit.
  const [lastAutoPrice, setLastAutoPrice] = useState<string | null>(
    initial?.auto_priced_at && initial?.sub_total ? initial.sub_total : null,
  );
  const [lineItems, setLineItems] = useState<LineItem[]>(initialItems ?? []);
  // Which grease the free-grease offer gives: the saved line's part on edit,
  // otherwise the shop's usual grease.
  const [freeGreasePartId, setFreeGreasePartId] = useState<string>(
    () => initialItems?.find(isFreeGreaseLine)?.part_id ?? greaseParts[0]?.id ?? "",
  );
  // Charges staff took over on this job (edited or deleted the automatic line).
  const [autoWaived, setAutoWaived] = useState<AutoFeeWaivers>({
    oil_tier_premium: initial?.oil_tier_premium_waived ?? false,
    grease_only_fee: initial?.grease_only_fee_waived ?? false,
    // A saved job that doesn't say (0169 not applied yet) is an old job.
    mhsw_parts: initial?.mhsw_parts_waived ?? mode === "edit",
    mhsw_oil: initial?.mhsw_oil_waived ?? mode === "edit",
  });
  // Create-mode multi-payment ledger. Each row becomes a sales_payments
  // insert at save time. Edit mode uses the existing AddPaymentDialog on the
  // detail page instead — we don't try to round-trip the ledger through this
  // form (too easy to clobber existing payments).
  const [createPayments, setCreatePayments] = useState<
    { id: string; mode: PaymentMode; amount: string }[]
  >([]);
  const [storeCreditBalance, setStoreCreditBalance] = useState(0);
  // The open free grease of each of the customer's vehicles.
  const [freeGreaseOffers, setFreeGreaseOffers] = useState<Record<string, FreeGreaseOffer>>({});
  // The vehicle just picked, until staff close its pop-up (notes, free grease).
  const [reviewVehicleId, setReviewVehicleId] = useState<string | null>(null);
  const [customerInvoices, setCustomerInvoices] = useState<
    Array<{ id: string; invoice_no: string; job_date: string }>
  >([]);
  const [customerOutstanding, setCustomerOutstanding] = useState<CustomerOutstanding | null>(null);

  // One getCustomerSaleContext request per picked customer, shared by the
  // vehicle list, the credit/invoice effect, the mount hydration and the
  // outstanding alert. They used to be five separate actions, and Next runs
  // actions one at a time, so they queued behind each other.
  const customerContextRef = useRef<{ id: string; promise: Promise<CustomerSaleContext> } | null>(null);
  const loadCustomerContext = useCallback(
    (id: string) => {
      if (customerContextRef.current?.id !== id) {
        const promise = getCustomerSaleContext(id, initial?.id, initial?.id ? initial.job_date : undefined);
        customerContextRef.current = { id, promise };
        // Never keep a failed request: the next caller retries.
        promise.catch(() => {
          if (customerContextRef.current?.promise === promise) customerContextRef.current = null;
        });
      }
      return customerContextRef.current.promise;
    },
    [initial?.id, initial?.job_date],
  );

  // Re-dating a saved invoice is manager/admin only; on a new job everyone
  // still picks the date. Enforced server-side in updateSalesJob.
  const canEditJobDate =
    mode === "create" || (!!currentUserRole && JOB_DATE_EDIT_ROLES.has(currentUserRole));

  // Roster lookups for the tech/advisor pickers. The suggestion list itself is
  // location-filtered (see locationTechSuggestions below). The combobox is
  // creatable — typing a brand-new name commits it on this job; managing the
  // canonical roster happens at /settings/technicians.
  const technicianRoleByName = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of technicians) if (t.role) m.set(t.name, t.role);
    return m;
  }, [technicians]);
  const technicianRoleFor = (name: string) => technicianRoleByName.get(name) ?? null;

  const defaults: FormValues = {
    location_id: lockedLocationId ?? initial?.location_id ?? locations[0]?.id ?? "",
    job_date: initial?.job_date ?? todayISO(),
    start_time: initial?.start_time ?? "",
    end_time: initial?.end_time ?? "",
    bay_no: initial?.bay_no ?? "",
    upper_tech: initial?.upper_tech ?? "",
    lower_tech: initial?.lower_tech ?? "",
    invoice_no: initial?.invoice_no ?? "",
    customer_id: initial?.customer_id ?? null,
    vehicle_id: initial?.vehicle_id ?? null,
    billing_name: initial?.billing_name ?? "",
    billing_address: initial?.billing_address ?? "",
    business_phone: initial?.business_phone ?? "",
    alt_phone: initial?.alt_phone ?? "",
    customer_order_no: initial?.customer_order_no ?? "",
    unit_no: initial?.unit_no ?? "",
    vehicle_year: initial?.vehicle_year ?? "",
    vehicle_make: initial?.vehicle_make ?? "",
    vehicle_model: initial?.vehicle_model ?? "",
    vin: initial?.vin ?? "",
    engine_size: initial?.engine_size ?? "",
    license_plate: initial?.license_plate ?? "",
    contact_no: initial?.contact_no ?? "",
    email: initial?.email ?? "",
    odometer: initial?.odometer ?? "",
    // No default service: the first in the list is Free Grease, so every new
    // job used to start as a free-grease visit (client 2026-10-19).
    service_type_id: initial?.service_type_id ?? "",
    advisor_name: initial?.advisor_name ?? "",
    is_dump_truck: initial?.is_dump_truck ?? false,
    free_grease_applied: initial?.free_grease_applied ?? false,
    free_grease_override_reason: initial?.free_grease_override_reason ?? "",
    comments: initial?.comments ?? "",
    sub_total: initial?.sub_total ?? "",
    hst: initial?.hst ?? "",
    total: initial?.total ?? "",
    paid_amount: initial?.paid_amount ?? "",
    credit_applied:
      initial?.credit_applied != null ? String(initial.credit_applied) : "",
    credited_from_job_id: initial?.credited_from_job_id ?? null,
    payment_mode: initial?.payment_mode ?? "oc",
    engine_type_id: initial?.engine_type_id ?? "",
    engine_option_id: initial?.engine_option_id ?? "",
    oil_type_id: initial?.oil_type_id ?? "",
    // New jobs start on Bulk: 80-90% of oil changes are bulk (client
    // 2026-11-24). An edit keeps what was saved.
    oil_container: initial?.oil_container ?? (mode === "create" ? "bulk" : ""),
  };

  const form = useForm<FormValues>({ defaultValues: defaults });

  // --------------------------------------------------------------------------
  // Dump-truck surcharge — a flat $ folded INTO sub_total while the box is
  // ticked. `appliedSurcharge` is the amount currently baked in (0 when off):
  // on edit it starts from the job's saved snapshot so un-ticking removes
  // exactly what was charged, even if the setting has changed since.
  // --------------------------------------------------------------------------
  const [appliedSurcharge, setAppliedSurcharge] = useState<number>(
    initial?.is_dump_truck ? Number(initial?.dump_truck_surcharge ?? 0) : 0,
  );

  // --------------------------------------------------------------------------
  // Automatic lines — volume tier premium + grease-only fee
  // (lib/utils/sales-auto-lines.ts). Reconciled on every line change staff
  // make and on the free-grease tick, never just because a job was opened, so
  // an old invoice doesn't gain a charge by being looked at.
  // --------------------------------------------------------------------------
  const freeGreaseApplied = useWatch({ control: form.control, name: "free_grease_applied" });
  const bucketByCategory = useMemo(
    () => new Map(partCategories.map((c) => [c.id, costBucketFor(c)])),
    [partCategories],
  );
  const autoLineContext = useCallback(
    (waived: AutoFeeWaivers, freeGrease: boolean): AutoLineContext => ({
      oilTypes,
      tiers: volumeTiers,
      tierCaps: tierCapsRef.current,
      gallonTiers,
      gallonOil: gallonOilRef.current,
      greaseOnlyFee,
      mhswOilPerLitre,
      mhswLines,
      freeGreaseApplied: freeGrease,
      waived,
      bucketOf: (id) => (id ? bucketByCategory.get(id) ?? "other" : "other"),
    }),
    [oilTypes, volumeTiers, gallonTiers, greaseOnlyFee, mhswOilPerLitre, mhswLines, bucketByCategory],
  );

  // The oil change's extra-oil rule, set further down once the engine and oil
  // picks are read; a ref so the handler below always sees the current one.
  const extraOilRuleRef = useRef<ExtraOilRule | null>(null);
  // Litres the oil change's tier is capped at (the engine's capacity), set
  // below with the rule. Independent of the retail price: with none set there
  // is no extra-oil line, and the tier must still stay on the capacity.
  const tierCapsRef = useRef<ReadonlyMap<string, number> | undefined>(undefined);
  // The oil this oil change pours from gallons (priced by the gallon tiers), or
  // null. Set below with the caps.
  const gallonOilRef = useRef<string | null>(null);
  // A quantity box is mid-edit: extra oil is settled when it loses focus.
  const splitPendingRef = useRef(false);

  /** Every staff change to the lines goes through here. */
  const handleLineItemsChange = useCallback(
    (next: LineItem[], opts?: { waive?: AutoFee; freeGrease?: boolean; typing?: boolean }) => {
      const waived = opts?.waive ? { ...autoWaived, [opts.waive]: true } : autoWaived;
      if (opts?.waive) setAutoWaived(waived);
      const ctx = autoLineContext(waived, opts?.freeGrease ?? Boolean(freeGreaseApplied));
      // Oil past the engine's capacity moves to a retail line first, so the
      // tier premium is then worked out on the capacity alone. Not while a
      // quantity is being typed: "405" on the way to "45" would move 365 L,
      // and litres never move back.
      splitPendingRef.current = Boolean(opts?.typing);
      const split = opts?.typing ? next : splitExtraOil(next, extraOilRuleRef.current, newLineItem);
      setLineItems(reconcileAutoLines(split, ctx, newLineItem));
    },
    [autoWaived, autoLineContext, freeGreaseApplied],
  );

  // Latest lines and handler, for async work that finishes after a render.
  const lineItemsRef = useRef(lineItems);
  lineItemsRef.current = lineItems;
  const handleLineItemsChangeRef = useRef(handleLineItemsChange);
  handleLineItemsChangeRef.current = handleLineItemsChange;

  /** A typed quantity is done (its box lost focus): settle the extra oil. */
  const settleTypedQuantity = () => {
    if (splitPendingRef.current) handleLineItemsChange(lineItemsRef.current);
  };

  /** "Add it back" for a charge staff took over. */
  const restoreAutoCharge = (kind: AutoFee) => {
    const waived = { ...autoWaived, [kind]: false };
    setAutoWaived(waived);
    setLineItems((prev) =>
      reconcileAutoLines(prev, autoLineContext(waived, Boolean(freeGreaseApplied)), newLineItem),
    );
  };

  // Picking a customer can tick free grease without touching a line, so re-check
  // the automatic charges when the tick itself changes — but not on the first
  // render, which is just the saved job loading.
  const freeGreaseSeenRef = useRef(Boolean(freeGreaseApplied));
  useEffect(() => {
    const now = Boolean(freeGreaseApplied);
    if (freeGreaseSeenRef.current === now) return;
    freeGreaseSeenRef.current = now;
    setLineItems((prev) => reconcileAutoLines(prev, autoLineContext(autoWaived, now), newLineItem));
  }, [freeGreaseApplied, autoLineContext, autoWaived]);

  // Charges that would apply but are waived — shown with an "Add it back" link.
  const waivedCharges = useMemo(() => {
    const would = autoCharges(lineItems, autoLineContext(autoWaived, Boolean(freeGreaseApplied)));
    return AUTO_FEES.filter(
      (k) => autoWaived[k] && would[k] != null && !lineItems.some((it) => it.auto_fee === k),
    ).map((k) => ({ kind: k, ...would[k]! }));
  }, [lineItems, autoWaived, autoLineContext, freeGreaseApplied]);

  // --------------------------------------------------------------------------
  // Line items drive sub_total whenever there is at least one row.
  // --------------------------------------------------------------------------
  const itemsHaveRows = lineItems.length > 0;
  useEffect(() => {
    if (!itemsHaveRows) return;
    const sum = lineItemsSubTotal(lineItems) + appliedSurcharge;
    form.setValue("sub_total", sum.toFixed(2), { shouldDirty: true });
    // Items take over: any prior auto-priced flag no longer applies.
    setLastAutoPrice(null);
  }, [lineItems, itemsHaveRows, appliedSurcharge, form]);

  const setDumpTruck = (checked: boolean) => {
    if (form.getValues("is_dump_truck") === checked) return;
    const prevApplied = appliedSurcharge;
    const nextApplied = checked ? dumpTruckSurcharge : 0;
    form.setValue("is_dump_truck", checked, { shouldDirty: true });
    setAppliedSurcharge(nextApplied);
    // With line items the sub_total effect above recomputes; a manual or
    // auto-priced sub_total needs the delta applied directly.
    if (!itemsHaveRows) {
      const cur = Number(form.getValues("sub_total"));
      const base = Number.isFinite(cur) ? cur - prevApplied : 0;
      const next = base + nextApplied;
      if (next !== 0 || Number.isFinite(cur)) {
        form.setValue("sub_total", next.toFixed(2), { shouldDirty: true });
      }
    }
  };

  // --------------------------------------------------------------------------
  // Live total computation: sub_total → hst + total
  // When line items exist, HST is computed only on the taxable subset; without
  // items (e.g. catalog-priced oil change), the whole sub_total is taxable.
  // --------------------------------------------------------------------------
  const subTotalRaw = useWatch({ control: form.control, name: "sub_total" });
  const paidRaw = useWatch({ control: form.control, name: "paid_amount" });
  const totalRaw = useWatch({ control: form.control, name: "total" });
  const creditAppliedRaw = useWatch({ control: form.control, name: "credit_applied" });

  useEffect(() => {
    const n = Number(subTotalRaw);
    if (!Number.isFinite(n)) {
      form.setValue("hst", "");
      form.setValue("total", "");
      return;
    }
    // The dump-truck surcharge is inside sub_total but not in the items list,
    // so with items present it has to be added to the taxable base explicitly.
    const taxableBase = itemsHaveRows
      ? lineItemsTaxableSubTotal(lineItems) + appliedSurcharge
      : n;
    const hst = Math.round(taxableBase * hstRate * 100) / 100;
    const total = Math.round((n + hst) * 100) / 100;
    form.setValue("hst", hst.toFixed(2));
    form.setValue("total", total.toFixed(2));
  }, [subTotalRaw, hstRate, form, itemsHaveRows, lineItems, appliedSurcharge]);

  // --------------------------------------------------------------------------
  // Oil-change auto-pricing: when service_type is OC and engine + oil + container
  // are all set, look up the catalog price and pre-fill sub_total.
  // --------------------------------------------------------------------------
  const serviceTypeId = useWatch({ control: form.control, name: "service_type_id" });
  const engineTypeId = useWatch({ control: form.control, name: "engine_type_id" });
  const engineOptionId = useWatch({ control: form.control, name: "engine_option_id" });
  const oilTypeId = useWatch({ control: form.control, name: "oil_type_id" });
  const oilContainer = useWatch({ control: form.control, name: "oil_container" });

  // Advisor + Upper/Lower tech pickers are all filtered by the job's location
  // (client 2026-06): show only technicians whose home location matches, plus
  // any left unassigned (null). Free-text entries are still allowed.
  const selectedLocationId = useWatch({ control: form.control, name: "location_id" });
  const locationTechSuggestions = useMemo(
    () =>
      technicians
        .filter((t) => t.location_id == null || t.location_id === selectedLocationId)
        .map((t) => t.name),
    [technicians, selectedLocationId],
  );

  // Catalog auto-pricing engine list, narrowed by the vehicle's ENGINE SIZE when
  // it matches a catalogue engine (by name/model); falls back to ALL engines if
  // nothing matches. (client 2026-06-28 — was narrowed by vehicle Make.)
  const vehicleEngineSize = useWatch({ control: form.control, name: "engine_size" });
  const vehicleModel = useWatch({ control: form.control, name: "vehicle_model" });
  const { engineOptions, engineMakeFiltered } = useMemo(() => {
    const size = (vehicleEngineSize ?? "").trim();
    const model = (vehicleModel ?? "").trim();
    if (!size && !model) return { engineOptions: engineTypes, engineMakeFiltered: false };
    // Forgiving match (DET60, MP8, VOLVO D13, C13/15 …) on engine size, narrowed
    // by the vehicle model ("DETROIT" + "DET 60"): lib/utils/engine-match.ts.
    const matched = shortlistEngines(engineTypes, size, model);
    return matched.length > 0
      ? { engineOptions: matched, engineMakeFiltered: true }
      : { engineOptions: engineTypes, engineMakeFiltered: false };
  }, [engineTypes, vehicleEngineSize, vehicleModel]);

  const isOilChange = serviceTypes.find((s) => s.id === serviceTypeId)?.code === "OC";

  // When the vehicle's engine size points at exactly one catalogue engine, pick
  // it: the package, its parts and the MHSW then follow without a manual pick
  // (client 2026-11-27: "the engine isn't selected"). New jobs only, and never
  // over an engine staff already chose.
  useEffect(() => {
    if (mode !== "create" || !isOilChange || engineTypeId) return;
    if (!engineMakeFiltered || engineOptions.length !== 1) return;
    form.setValue("engine_type_id", engineOptions[0]!.id, { shouldDirty: true });
  }, [mode, isOilChange, engineTypeId, engineMakeFiltered, engineOptions, form]);

  // An engine sold with a choice of filter brand has one price per option, so
  // the filter has to be picked too. Most engines have no options.
  const filterOptions = useMemo(
    () => engineTypes.find((e) => e.id === engineTypeId)?.filter_options ?? [],
    [engineTypes, engineTypeId],
  );
  // Extra oil is a retail sale (client 2026-10-20): on an oil change with a
  // bulk container, litres past the engine's capacity go on an "Extra oil"
  // line sold as Retail (0170): the oil's own retail price, else its group's.
  // No retail price set = no split.
  // A saved job opened with its oil-change picks as they were saved.
  const ocPicksAsSaved =
    mode === "edit" &&
    ocPickKey(engineTypeId, engineOptionId, oilTypeId, oilContainer) ===
      ocPickKey(initial?.engine_type_id, initial?.engine_option_id, initial?.oil_type_id, initial?.oil_container);
  // A job saved before the retail rule keeps its bulk-rate litres until
  // someone changes its oil-change picks — editing a line mustn't re-price it.
  const savedWithExtraOil = Boolean(initialItems?.some((it) => it.is_extra_oil));
  const savedWithGallonTier = Boolean(
    initialItems?.some((it) => it.auto_fee === "oil_tier_premium" && it.description.includes(GALLON_TIER_MARK)),
  );
  const extraOilRule = useMemo<ExtraOilRule | null>(() => {
    if (!isOilChange || !engineTypeId || !oilTypeId || oilContainer !== "bulk") return null;
    if (ocPicksAsSaved && !savedWithExtraOil) return null;
    const engine = engineTypes.find((e) => e.id === engineTypeId);
    const oil = oilTypes.find((o) => o.id === oilTypeId);
    const group = oil?.oil_group_id ? oilGroups.find((g) => g.id === oil.oil_group_id) : undefined;
    const retail = Number(oil?.retail_price_per_litre ?? group?.retail_price_per_litre);
    if (!engine || !oil || !(retail > 0)) return null;
    const option = filterOptions.find((o) => o.id === engineOptionId);
    const capacity = Number(option?.oil_capacity_litres ?? engine.oil_capacity_litres) || 0;
    if (!(capacity > 0)) return null;
    return {
      oilTypeId: oil.id,
      capacity,
      retailRate: retail,
      description: `Extra oil — ${oilLineDescription(oil, "retail")}`,
    };
  }, [isOilChange, engineTypeId, engineOptionId, oilTypeId, oilContainer, engineTypes, oilTypes, oilGroups, filterOptions, ocPicksAsSaved, savedWithExtraOil]);
  extraOilRuleRef.current = extraOilRule;
  tierCapsRef.current = useMemo(() => {
    if (!isOilChange || !engineTypeId || !oilTypeId) return undefined;
    // A job saved before the rule keeps its tier until its oil-change picks change.
    if (ocPicksAsSaved && !savedWithExtraOil && !savedWithGallonTier) return undefined;
    const engine = engineTypes.find((e) => e.id === engineTypeId);
    const option = filterOptions.find((o) => o.id === engineOptionId);
    const capacity = Number(option?.oil_capacity_litres ?? engine?.oil_capacity_litres) || 0;
    return capacity > 0 ? new Map([[oilTypeId, capacity]]) : undefined;
  }, [isOilChange, engineTypeId, engineOptionId, oilTypeId, engineTypes, filterOptions, ocPicksAsSaved, savedWithExtraOil, savedWithGallonTier]);
  // Gallon tiers are for an oil change poured from gallons. A job saved before
  // them keeps its price: adding a part to an old invoice mustn't raise its oil.
  gallonOilRef.current =
    !isOilChange || (ocPicksAsSaved && !savedWithGallonTier)
      ? null
      : !oilTypeId
        ? ANY_GALLON_OIL
        : oilContainer === "bulk"
          ? null
          : oilTypeId;

  // A filter picked for one engine means nothing on another.
  useEffect(() => {
    if (engineOptionId && !filterOptions.some((o) => o.id === engineOptionId)) {
      form.setValue("engine_option_id", "", { shouldDirty: true });
    }
  }, [engineOptionId, filterOptions, form]);

  useEffect(() => {
    if (!isOilChange) return;
    if (itemsHaveRows) return;
    if (!engineTypeId || !oilTypeId || !oilContainer) return;
    // No price without the filter, and none for a filter left over from the
    // engine picked before (the effect above is about to clear it).
    if (filterOptions.length > 0 && !filterOptions.some((o) => o.id === engineOptionId)) return;
    // Editing a saved job: only re-price once someone changes the engine, oil
    // or container. Opening an old oil-change job used to overwrite its saved
    // sub total with today's catalogue price the moment the page loaded.
    if (
      mode === "edit" &&
      engineTypeId === (initial?.engine_type_id ?? "") &&
      engineOptionId === (initial?.engine_option_id ?? "") &&
      oilTypeId === (initial?.oil_type_id ?? "") &&
      oilContainer === (initial?.oil_container ?? "")
    ) {
      return;
    }
    let cancelled = false;
    (async () => {
      const res = await lookupOilChangePrice({
        engine_type_id: engineTypeId,
        engine_option_id: engineOptionId || null,
        oil_type_id: oilTypeId,
        oil_container: oilContainer as "bulk" | "gallon",
      });
      // Lines arrived meanwhile (the oil change adds its own): they set the
      // sub total, so a late catalogue price must not overwrite it.
      if (cancelled || !res.ok || lineItemsRef.current.length > 0) return;
      if (res.data.sub_total == null) {
        toast.warning("No catalog price found for that engine + oil combo.");
        return;
      }
      // Catalog price + any active dump-truck surcharge; both tracked in
      // lastAutoPrice so the auto-priced flag survives the surcharge.
      const formatted = (res.data.sub_total + appliedSurcharge).toFixed(2);
      form.setValue("sub_total", formatted, { shouldDirty: true });
      setLastAutoPrice(formatted);
    })();
    return () => { cancelled = true; };
  }, [isOilChange, itemsHaveRows, engineTypeId, engineOptionId, filterOptions, oilTypeId, oilContainer, appliedSurcharge, form, mode, initial?.engine_type_id, initial?.engine_option_id, initial?.oil_type_id, initial?.oil_container]);

  // --------------------------------------------------------------------------
  // Oil change → line items. Picking the engine (and filter), oil and container
  // adds the engine's package and the oil at its capacity, so staff don't pick
  // them again under Line items (client 2026-10-19); the tier premium follows
  // through the reconcile. A new pick swaps the lines it added, and a package
  // or oil already on the job isn't doubled.
  // --------------------------------------------------------------------------
  const ocAutoKeysRef = useRef<Set<string>>(new Set());
  const [ocAutoNote, setOcAutoNote] = useState<string | null>(null);
  // The picks the lines were last added for. A saved job starts at its own
  // picks, so opening it adds nothing, and a refresh that only hands the form
  // new lists doesn't swap (and undo) the lines either.
  const ocAppliedRef = useRef<string | null>(
    mode === "edit"
      ? ocPickKey(initial?.engine_type_id, initial?.engine_option_id, initial?.oil_type_id, initial?.oil_container)
      : null,
  );
  // A saved job's own oil-change lines are found the first time its picks change.
  const ocSeededRef = useRef(mode !== "edit");
  useEffect(() => {
    if (!isOilChange || !engineTypeId || !oilTypeId || !oilContainer) return;
    if (filterOptions.length > 0 && !filterOptions.some((o) => o.id === engineOptionId)) return;
    const pickKey = ocPickKey(engineTypeId, engineOptionId, oilTypeId, oilContainer);
    if (pickKey === ocAppliedRef.current) return;
    const engine = engineTypes.find((e) => e.id === engineTypeId);
    const oil = oilTypes.find((o) => o.id === oilTypeId);
    if (!engine || !oil) return;
    const option = filterOptions.find((o) => o.id === engineOptionId) ?? null;
    const container = oilContainer as "bulk" | "gallon";

    let cancelled = false;
    (async () => {
      let pkgs: PartPackageWithItems[] = [];
      try {
        pkgs = await getPickerPackages();
      } catch {
        pkgs = [];
      }
      if (cancelled) return;
      const pkg = linkedPackage(pkgs, engine, option);

      if (!ocSeededRef.current) {
        // First change on a saved job: the package of its saved engine and its
        // saved oil line are what this swap replaces.
        ocSeededRef.current = true;
        const savedEngine = engineTypes.find((e) => e.id === initial?.engine_type_id);
        const savedOption =
          savedEngine?.filter_options?.find((o) => o.id === initial?.engine_option_id) ?? null;
        const savedPkg = savedEngine ? linkedPackage(pkgs, savedEngine, savedOption) : null;
        ocAutoKeysRef.current = new Set(
          lineItemsRef.current
            .filter(
              (it) =>
                (savedPkg != null && it.package_label === savedPkg.name) ||
                (it.oil_type_id === initial?.oil_type_id && isPlainOilLine(it)),
            )
            .map((it) => it.key),
        );
      }

      const current = lineItemsRef.current;
      const kept = current.filter((it) => !ocAutoKeysRef.current.has(it.key));
      const added: LineItem[] = [];
      if (pkg && !kept.some((it) => it.package_label === pkg.name)) added.push(...packageLineItems(pkg));
      // Extra oil doesn't count as the oil change's oil — it's litres past capacity.
      const hasOil = [...kept, ...added].some((it) => it.oil_type_id === oil.id && !it.is_extra_oil && it.oil_container !== "retail");
      // Extra litres already on the job go with the new oil, and back onto a
      // retail line when the new oil has a retail rate.
      const extras = hasOil ? [] : kept.filter((it) => it.is_extra_oil && isSoldOil(it));
      const carried = extras.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
      const capacity = Number(option?.oil_capacity_litres ?? engine.oil_capacity_litres) || 0;
      const litres = capacity + carried;
      const jug = Number(oil.litres_per_gallon);
      const qty = container === "gallon" ? jugsFor(litres, jug) : litres;
      if (qty > 0 && !hasOil) added.push(oilLineItem(oilTypes, oilGroups, oil, container, qty));
      ocAutoKeysRef.current = new Set(added.map((it) => it.key));
      ocAppliedRef.current = pickKey;

      setOcAutoNote(
        added.length === 0
          ? null
          : [
              pkg ? pkg.name : "No package is linked to this engine",
              qty > 0 && !hasOil ? `${oilLabel(oil)} × ${qty} ${container === "gallon" ? "gal" : "L"}` : null,
            ]
              .filter(Boolean)
              .join(" + "),
      );
      // The new package and oil take the place of the ones they replace, ahead
      // of the automatic charges — so switching to Gallon keeps the same order
      // as Bulk (client 2026-12-03).
      handleLineItemsChangeRef.current(
        swapInPlace(current, kept.filter((it) => !extras.includes(it)), added),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [isOilChange, engineTypeId, engineOptionId, filterOptions, oilTypeId, oilContainer, engineTypes, oilTypes, oilGroups, initial?.engine_type_id, initial?.engine_option_id, initial?.oil_type_id]);

  // --------------------------------------------------------------------------
  // Customer picker sync — billing_name, plate, contact, email auto-fill
  // --------------------------------------------------------------------------
  const customerId = useWatch({ control: form.control, name: "customer_id" });

  useEffect(() => {
    if (!customerId) {
      setFreeGreaseOffers({});
      setStoreCreditBalance(0);
      setCustomerInvoices([]);
      setCustomerOutstanding(null);
      form.setValue("credit_applied", "");
      form.setValue("credited_from_job_id", null);
      return;
    }
    let cancelled = false;
    (async () => {
      const ctx = await loadCustomerContext(customerId);
      if (cancelled) return;
      setFreeGreaseOffers(ctx.freeGreaseOffers ?? {});
      setStoreCreditBalance(ctx.creditBalance);
      setCustomerOutstanding(ctx.outstanding);
      setCustomerInvoices(
        ctx.invoiceRefs
          .filter((j) => j.id !== initial?.id)
          .map((j) => ({ id: j.id, invoice_no: j.invoice_no, job_date: j.job_date })),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [customerId, form, initial?.id, loadCustomerContext]);

  // Load what the pickers search before the first click. Plain GETs, so they
  // run alongside the form's server actions rather than queueing with them.
  useEffect(() => {
    if (!initial?.customer_id) prefetchPickerCustomers();
    prefetchPickerParts();
    prefetchPickerTransServices();
  }, [initial?.customer_id]);

  // Hydrate selectedCustomer + vehicles when the form mounts with a
  // customer_id already in `initial` — covers both edit mode AND the
  // "Save & add new job" flow that pre-fills customer_id via querystring.
  useEffect(() => {
    if (initial?.customer_id && !selectedCustomer) {
      (async () => {
        const { customer: c, vehicles: vs } = await loadCustomerContext(initial.customer_id!);
        if (c) {
          setSelectedCustomer(c);
          // In create mode the form's billing/contact fields default to "" —
          // populate them from the customer so the user doesn't have to retype.
          // The address too: it used to be skipped here, so jobs started from
          // a customer page or "Save & add new job" printed with no address
          // (client 2026-10-26).
          if (mode === "create") fillFromCustomer(c);
        }
        setCustomerVehicles(vs);
        // Auto-select the vehicle: an explicit vehicle_id wins; otherwise in
        // create mode (e.g. "Save & add new job") pick the only vehicle so it's
        // pre-filled without the user re-picking it.
        const target = initial.vehicle_id
          ? vs.find((x) => x.id === initial.vehicle_id) ?? null
          : mode === "create" && vs.length === 1
            ? vs[0]
            : null;
        if (target) {
          // create: also fill the vehicle snapshot fields; edit: keep the saved
          // snapshot, just mark the selection.
          if (mode === "create") applyVehicle(target);
          else setSelectedVehicle(target);
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyVehicle = (v: Vehicle | null) => {
    // The free-grease offer belongs to one vehicle: a different truck starts
    // unticked, without the other one's grease line.
    if (v?.id !== selectedVehicle?.id && form.getValues("free_grease_applied")) {
      form.setValue("free_grease_applied", false);
      dropFreeGrease();
    }
    setSelectedVehicle(v);
    setReviewVehicleId(v?.id ?? null);
    form.setValue("vehicle_id", v?.id ?? null);
    form.setValue("license_plate", v?.license_plate ?? "");
    form.setValue("vin", v?.vin ?? "");
    form.setValue("vehicle_year", v?.year != null ? String(v.year) : "");
    form.setValue("vehicle_make", v?.make ?? "");
    form.setValue("vehicle_model", v?.model ?? "");
    form.setValue("engine_size", v?.engine_size ?? "");
    form.setValue("unit_no", v?.unit_number ?? "");
    // The odometer is read off the truck on every visit — the vehicle's saved
    // mileage is an average, not today's reading, so it is never copied in.
    // Dump trucks pre-tick the surcharge box (still un-tickable per job).
    if (v) setDumpTruck(v.is_dump_truck ?? false);
  };

  // After adding a vehicle inline, refresh the picker and select the new one.
  const handleVehicleSaved = async (v: Vehicle) => {
    // The shared context now holds an out-of-date vehicle list.
    customerContextRef.current = null;
    let vs = [v];
    if (selectedCustomer) {
      const ctx = await loadCustomerContext(selectedCustomer.id);
      vs = ctx.vehicles;
      setFreeGreaseOffers(ctx.freeGreaseOffers ?? {});
    }
    setCustomerVehicles(vs);
    applyVehicle(vs.find((x) => x.id === v.id) ?? v);
  };

  /** Take the free-grease line off the job (a different or no customer). */
  const dropFreeGrease = () => {
    setLineItems((prev) =>
      prev.some(isFreeGreaseLine)
        ? reconcileAutoLines(
            prev.filter((it) => !isFreeGreaseLine(it)),
            autoLineContext(autoWaived, false),
            newLineItem,
          )
        : prev,
    );
  };

  /**
   * Tick or untick the free-grease offer. It goes on the job as a real $0 line
   * rather than a hidden flag: the grease shows on the job/invoice and comes
   * off inventory, and a free-only job is a tangible $0 line (not an empty,
   * bogus-outstanding invoice). Through the reconcile, with the NEW tick: a
   * free-grease redemption never carries the grease-only fee.
   */
  const setFreeGrease = (v: boolean) => {
    form.setValue("free_grease_applied", v);
    const without = lineItems.filter((it) => !isFreeGreaseLine(it));
    const part = greaseParts.find((g) => g.id === freeGreasePartId) ?? greaseParts[0];
    handleLineItemsChange(v ? [...without, freeGreaseLine(part)] : without, { freeGrease: v });
  };

  /** Copy the customer's billing details onto the job. */
  const fillFromCustomer = (c: Customer) => {
    form.setValue("billing_name", c.billing_name ?? c.last_or_company ?? "");
    form.setValue("contact_no", formatPhone(c.phone_cell ?? c.contact_no));
    form.setValue("email", c.email ?? "");
    // Billing address (item #3 — billing options live on customer)
    const addr = [
      c.address_1,
      c.address_2,
      [c.city, c.province].filter(Boolean).join(", "),
      c.postal_code,
    ]
      .filter(Boolean)
      .join("\n");
    form.setValue("billing_address", addr);
    form.setValue("business_phone", formatPhone(c.phone_business));
    form.setValue("alt_phone", formatPhone(c.phone_alt_1 ?? c.phone_home));
    if (c.default_pay_method) form.setValue("payment_mode", c.default_pay_method);
  };

  const applyCustomer = async (pick: CustomerPick) => {
    setAddingNewCustomer(false);
    form.setValue("customer_id", pick.id);
    form.setValue("billing_name", pick.billing_name ?? pick.last_or_company ?? "");

    // The picker only holds what it searches. The full, current row arrives
    // with the vehicles and credit in the one context request.
    let ctx: CustomerSaleContext;
    try {
      ctx = await loadCustomerContext(pick.id);
    } catch {
      if (form.getValues("customer_id") === pick.id) {
        toast.error("Couldn't load that customer. Please pick them again.");
        clearCustomer();
      }
      return;
    }
    // Picked someone else while this was loading.
    if (form.getValues("customer_id") !== pick.id) return;
    const c = ctx.customer;
    if (!c) {
      toast.error("That customer is no longer available.");
      clearCustomer();
      return;
    }

    setSelectedCustomer(c);
    fillFromCustomer(c);

    // Free grease starts unticked — staff tick it when the customer takes it.
    form.setValue("free_grease_applied", false);
    form.setValue("free_grease_override_reason", "");
    dropFreeGrease();

    // Vehicles for the picker
    setCustomerVehicles(ctx.vehicles);
    setFreeGreaseOffers(ctx.freeGreaseOffers ?? {});
    // A plate row in the picker names the truck; otherwise a lone vehicle.
    const norm = (p: string | null | undefined) => (p ?? "").replace(/[\s-]/g, "").toUpperCase();
    const byPlate = pick.plate
      ? ctx.vehicles.find((v) => norm(v.license_plate) === norm(pick.plate))
      : undefined;
    if (byPlate) applyVehicle(byPlate);
    else if (ctx.vehicles.length === 1) applyVehicle(ctx.vehicles[0]);
  };

  const clearCustomer = () => {
    setSelectedCustomer(null);
    setAddingNewCustomer(false);
    setCustomerVehicles([]);
    setSelectedVehicle(null);
    setReviewVehicleId(null);
    form.setValue("customer_id", null);
    form.setValue("vehicle_id", null);
    form.setValue("billing_name", "");
    form.setValue("license_plate", "");
    form.setValue("contact_no", "");
    form.setValue("email", "");
    form.setValue("free_grease_applied", false);
    form.setValue("free_grease_override_reason", "");
    dropFreeGrease();
    setDumpTruck(false);
  };

  const startAddingNewCustomer = (name: string) => {
    setSelectedCustomer(null);
    setAddingNewCustomer(true);
    form.setValue("customer_id", null);
    form.setValue("billing_name", name);
    form.setValue("license_plate", "");
    form.setValue("contact_no", "");
    form.setValue("email", "");
  };

  // --------------------------------------------------------------------------
  // Submit
  // --------------------------------------------------------------------------
  const onSubmit = form.handleSubmit((values) => {
    // ⌘/Ctrl+Enter straight from a quantity box: if that moves litres to the
    // extra-oil line, show the settled lines before anything is saved.
    if (splitPendingRef.current) {
      const settled = splitExtraOil(lineItems, extraOilRuleRef.current, newLineItem);
      if (settled.length !== lineItems.length || settled.some((it, i) => it !== lineItems[i])) {
        handleLineItemsChange(lineItems);
        toast.info("Oil past the engine's capacity moved to the extra-oil line — check it, then save again.");
        return;
      }
      splitPendingRef.current = false;
    }
    // Never save oil at $0 just because no price was set for it.
    const unpriced = lineItems.find((it) => needsOilPrice(it, oilTypes, oilGroups));
    if (unpriced) {
      toast.error(`No price is set for ${unpriced.description}. Type its price, then save.`);
      return;
    }
    if (addingNewCustomer && !values.billing_name.trim()) {
      form.setError("billing_name", { message: "Billing name is required" });
      return;
    }
    // A new job is always for a customer's vehicle (client 2026-10-19). A new
    // customer's plate becomes their vehicle when the job saves.
    if (mode === "create") {
      if (!values.customer_id && !addingNewCustomer) {
        toast.error("Pick a customer or add a new one before saving.");
        return;
      }
      if (addingNewCustomer && !values.license_plate.trim()) {
        form.setError("license_plate", { message: "License plate is required — the job needs a vehicle" });
        return;
      }
      if (!addingNewCustomer && !values.vehicle_id) {
        toast.error("Pick or add a vehicle before saving.");
        return;
      }
    }

    startTransition(async () => {
      let customerIdToUse = values.customer_id;
      let vehicleIdToUse = values.vehicle_id ?? null;
      const platePicked = (values.license_plate || "").trim().toUpperCase();

      // Step 1 — create the customer first if we're adding new.
      if (addingNewCustomer) {
        // A plate already on file belongs to that customer: stop before a new
        // customer is made who could never get the vehicle.
        const taken = await searchVehicles({ q: platePicked, limit: 20 });
        if (taken.ok && taken.data.some((v) => v.license_plate.toUpperCase() === platePicked)) {
          form.setError("license_plate", {
            message: "This plate is already on another customer's vehicle — search the plate under Customer and pick them.",
          });
          return;
        }
        const custRes = await createCustomer({
          billing_name: values.billing_name,
          last_or_company: values.billing_name.toUpperCase(),
          contact_no: values.contact_no || null,
          email: values.email || null,
          license_plates: platePicked ? [platePicked] : [],
          notes: null,
          country: "CA",
          phone_notes: {},
          cod_required: false,
          labour_discount_pct: 0,
          parts_discount_pct: 0,
          late_payment_pct: 0,
          late_payment_days: 0,
          pays_hst: true,
        });
        if (!custRes.ok) {
          toast.error(`Couldn't create customer: ${custRes.error}`);
          if (custRes.fieldErrors) {
            for (const [k, v] of Object.entries(custRes.fieldErrors)) {
              form.setError(k as keyof FormValues, { message: v[0] });
            }
          }
          return;
        }
        customerIdToUse = custRes.data.id;
        setSelectedCustomer(custRes.data);
        setAddingNewCustomer(false);
        form.setValue("customer_id", custRes.data.id);

        // The plate typed for the new customer becomes their vehicle.
        const vehRes = await createVehicle({ customer_id: custRes.data.id, license_plate: platePicked });
        if (!vehRes.ok) {
          setCustomerVehicles([]);
          toast.error(`Customer saved, but the vehicle couldn't be added: ${vehRes.error}`, {
            description: "Pick or add a vehicle, then save again.",
          });
          return;
        }
        setCustomerVehicles([vehRes.data]);
        applyVehicle(vehRes.data);
        vehicleIdToUse = vehRes.data.id;
      }

      // Step 2 — validate and submit the sales-job with the (possibly
      // just-created) customer id.
      const stillAutoPriced =
        lastAutoPrice != null && Number(values.sub_total) === Number(lastAutoPrice);

      // Multi-payment path (create mode only): roll up the ledger into the
      // initial_payments array the schema/action understand. Empty rows are
      // dropped silently; a single row collapses cleanly to one ledger entry.
      const cleanedPayments =
        mode === "create"
          ? createPayments
              .map((p) => ({ mode: p.mode, amount: Number(p.amount) || 0 }))
              .filter((p) => p.amount > 0)
          : [];

      const payload = {
        ...values,
        customer_id: customerIdToUse,
        vehicle_id: vehicleIdToUse,
        bay_no: values.bay_no === "" ? null : Number(values.bay_no),
        odometer: values.odometer === "" ? null : Number(values.odometer),
        vehicle_year: values.vehicle_year === "" ? null : Number(values.vehicle_year),
        sub_total: Number(values.sub_total || 0),
        hst: Number(values.hst || 0),
        total: Number(values.total || 0),
        paid_amount: Number(values.paid_amount || 0),
        credit_applied: Number(values.credit_applied || 0),
        credited_from_job_id: values.credited_from_job_id ?? null,
        payment_mode: values.payment_mode === "" ? null : values.payment_mode,
        start_time: values.start_time || null,
        end_time: values.end_time || null,
        engine_type_id: values.engine_type_id || null,
        engine_option_id: values.engine_option_id || null,
        oil_type_id: values.oil_type_id || null,
        // The container only means something with an oil picked.
        oil_container: values.oil_type_id ? values.oil_container || null : null,
        auto_priced_at: stillAutoPriced ? new Date().toISOString() : null,
        dump_truck_surcharge: appliedSurcharge,
        oil_tier_premium_waived: autoWaived.oil_tier_premium,
        grease_only_fee_waived: autoWaived.grease_only_fee,
        mhsw_parts_waived: autoWaived.mhsw_parts,
        mhsw_oil_waived: autoWaived.mhsw_oil,
        initial_payments: cleanedPayments.length > 0 ? cleanedPayments : undefined,
        items: lineItems.map((it) => ({
          part_id: it.part_id,
          description: it.description,
          quantity: Number(it.quantity) || 0,
          unit_price: Number(it.unit_price) || 0,
          mhsw_unit: Number(it.mhsw_unit) || 0,
          is_taxable: it.is_taxable,
          package_label: it.package_label ?? null,
          package_group: it.package_group ?? null,
          oil_type_id: it.oil_type_id ?? null,
          // Only a standalone oil line keeps its container; a package's oil
          // quantity is an item count, not jugs.
          oil_container: it.oil_type_id && !it.package_group ? it.oil_container ?? null : null,
          transmission_service_id: it.transmission_service_id ?? null,
          merged_unit_price: it.merged_unit_price ?? null,
          is_customer_supplied: it.is_customer_supplied ?? false,
          auto_fee: it.auto_fee ?? null,
          is_extra_oil: it.is_extra_oil ?? false,
        })),
      };

      const parsed = SalesJobInput.safeParse(payload);
      if (!parsed.success) {
        // Some fields aren't always rendered (e.g. billing_name when no
        // customer is picked; items.* live outside react-hook-form). Surface
        // those via toast so the click doesn't feel silently dropped.
        const REGISTERED: ReadonlySet<string> = new Set([
          "location_id", "job_date", "start_time", "end_time", "bay_no", "upper_tech", "lower_tech",
          "invoice_no", "billing_name", "license_plate", "contact_no", "email",
          "odometer", "service_type_id", "advisor_name",
          "comments", "sub_total", "hst", "total", "paid_amount", "payment_mode",
          "free_grease_applied", "free_grease_override_reason",
          "engine_type_id", "engine_option_id", "oil_type_id", "oil_container",
        ]);
        const stray: string[] = [];
        for (const issue of parsed.error.issues) {
          const path = issue.path.join(".");
          const top = String(issue.path[0] ?? "");
          if (REGISTERED.has(top) && (selectedCustomer || addingNewCustomer || top !== "billing_name")) {
            form.setError(path as keyof FormValues, { message: issue.message });
          } else if (top === "billing_name") {
            stray.push("Pick a customer or add a new one before saving.");
          } else if (top === "items") {
            stray.push(`Line item ${Number(issue.path[1]) + 1}: ${issue.message}`);
          } else {
            stray.push(`${path || "Form"}: ${issue.message}`);
          }
        }
        if (stray.length > 0) toast.error(stray[0], { description: stray.slice(1).join("\n") || undefined });
        return;
      }

      await submitJob(parsed.data);
    });
  });

  // Pulled out of onSubmit so the "Sell anyway" toast action (fired later, as
  // its own event — not inside the original transition) can resubmit the same
  // validated payload with override_stock_check flipped on, without redoing
  // customer creation / re-validation.
  const submitJob = (data: SalesJobInput) => {
    startTransition(async () => {
      const res =
        mode === "create"
          ? await createSalesJob(data)
          : await updateSalesJob({ ...data, id: initial?.id ?? "" });
      if (!res.ok) {
        const canOverride =
          res.code === "insufficient_stock" &&
          !!currentUserRole &&
          STOCK_OVERRIDE_ROLES.has(currentUserRole);
        toast.error(res.error, {
          action: canOverride
            ? {
                label: "Sell anyway",
                onClick: () => submitJob({ ...data, override_stock_check: true }),
              }
            : undefined,
          description: canOverride
            ? "The sale will save and inventory will go negative if needed."
            : undefined,
        });
        if (res.fieldErrors) {
          for (const [k, v] of Object.entries(res.fieldErrors)) {
            form.setError(k as keyof FormValues, { message: v[0] });
          }
        }
        return;
      }
      toast.success(mode === "create" ? "Job created" : "Job updated");
      router.push(`/sales/${res.data.job.id}`);
      // No router.refresh(): the action's revalidatePath already cleared the
      // router cache, so the push renders fresh. A refresh rendered it twice.
    });
  };

  const freeGreaseOffer = selectedVehicle ? freeGreaseOffers[selectedVehicle.id] ?? null : null;
  const reviewNotes = useMemo(
    () => vehicleNotes(selectedVehicle, selectedCustomer),
    [selectedVehicle, selectedCustomer],
  );
  const reviewOffer = freeGreaseApplied ? null : freeGreaseOffer;

  const locationOptions = useMemo(
    () => locations.filter((l) => l.active),
    [locations],
  );

  return (
    <>
      <Form {...form}>
        <form
          onSubmit={onSubmit}
          className="space-y-6"
          onKeyDown={(e) => {
            // Keyboard-friendly: ⌘/Ctrl+Enter saves from anywhere in the form.
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void onSubmit();
              return;
            }
            // Otherwise save only via the Save button — pressing Enter in a field
            // must not submit. Comboboxes (cmdk) still use Enter to pick an option.
            if (
              e.key === "Enter" &&
              e.target instanceof HTMLElement &&
              e.target.tagName === "INPUT" &&
              !e.target.closest("[cmdk-root]")
            ) {
              e.preventDefault();
            }
          }}
        >
          {/* ----------------------------------------------------------------
               Step 1 — Customer
          ---------------------------------------------------------------- */}
          <section className="rounded-md border p-4 space-y-4">
            <h2 className="text-sm font-semibold uppercase text-muted-foreground">
              Customer
            </h2>

            {/* Mode 1 — picker (no customer chosen yet, not adding new) */}
            {!selectedCustomer && !addingNewCustomer && (
              <FormField
                control={form.control}
                name="customer_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Find or add a customer</FormLabel>
                    <FormControl>
                      <CustomerComboBox
                        value={field.value}
                        billingName={form.getValues("billing_name")}
                        onChange={(id) => field.onChange(id)}
                        onSelectCustomer={applyCustomer}
                        onCreateNew={startAddingNewCustomer}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {/* Mode 2 — existing customer selected */}
            {selectedCustomer && !addingNewCustomer && (
              <div className="space-y-4">
                <div className="rounded-md bg-muted/40 border border-dashed px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-medium truncate">{selectedCustomer.billing_name}</div>
                      <div className="text-xs text-muted-foreground mt-0.5 space-x-3">
                        {selectedCustomer.contact_no && <span>{selectedCustomer.contact_no}</span>}
                        {selectedCustomer.email && <span>{selectedCustomer.email}</span>}
                      </div>
                    </div>
                    <div className="flex gap-2 shrink-0">
                      <a
                        href={`/customers/${selectedCustomer.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-muted-foreground hover:text-foreground underline"
                      >
                        Edit
                      </a>
                      <button
                        type="button"
                        onClick={clearCustomer}
                        className="text-xs text-muted-foreground hover:text-foreground underline"
                      >
                        Change
                      </button>
                    </div>
                  </div>
                </div>

                <PreviousPendingAlert
                  customerId={customerId ?? null}
                  outstanding={customerOutstanding}
                  storeCredit={customerId ? storeCreditBalance : 0}
                />

                {/* Vehicle picker (item #4 — multiple trucks) */}
                <FormItem>
                  <FormLabel>Vehicle</FormLabel>
                  <div className="flex items-stretch gap-2">
                    <div className="flex-1">
                      {customerVehicles.length === 0 ? (
                        <div className="flex h-9 items-center rounded-md border border-dashed px-3 text-sm text-muted-foreground">
                          No vehicles yet — add one →
                        </div>
                      ) : (
                        <Select
                          value={selectedVehicle?.id ?? ""}
                          onValueChange={(vid) => {
                            const v = customerVehicles.find((x) => x.id === vid) ?? null;
                            applyVehicle(v);
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Select a vehicle" />
                          </SelectTrigger>
                          <SelectContent>
                            {customerVehicles.map((v) => (
                              <SelectItem key={v.id} value={v.id}>
                                <span className="font-mono">{v.license_plate}</span>
                                {v.year || v.make || v.model
                                  ? ` — ${[v.year, v.make, v.model].filter(Boolean).join(" ")}`
                                  : ""}
                                {v.carrier_name ? ` · ${v.carrier_name}` : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                    <Button
                      type="button"
                      onClick={() => setAddVehicleOpen(true)}
                      className="shrink-0 font-semibold"
                    >
                      <Plus className="size-4" /> Add vehicle
                    </Button>
                  </div>
                  {mode === "edit" && !selectedVehicle && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      This job was saved without a vehicle. Pick or add one, then save. A plate that&apos;s
                      on another customer can be moved here from Add vehicle.
                    </p>
                  )}
                </FormItem>

                <VehicleFormDialog
                  open={addVehicleOpen}
                  onOpenChange={setAddVehicleOpen}
                  customerId={selectedCustomer.id}
                  onSaved={handleVehicleSaved}
                />

                {/* Dump-truck surcharge — pre-ticked when the picked vehicle is
                    flagged as a dump truck; the amount is set under
                    Settings → Pricing catalogue. */}
                <div className="flex items-start gap-3 rounded-md border p-3">
                  <Checkbox
                    id="is_dump_truck"
                    checked={form.watch("is_dump_truck")}
                    onCheckedChange={(v) => setDumpTruck(v === true)}
                    className="mt-0.5"
                  />
                  <div className="flex-1">
                    <label htmlFor="is_dump_truck" className="block cursor-pointer text-sm font-medium">
                      Is this a dump truck?
                    </label>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {form.watch("is_dump_truck")
                        ? `Adds ${formatMoney(appliedSurcharge)} to the sub total.`
                        : dumpTruckSurcharge > 0
                          ? `Ticking adds ${formatMoney(dumpTruckSurcharge)} to the sub total.`
                          : "No surcharge amount is configured — set it under Settings → Pricing catalogue."}
                    </p>
                  </div>
                </div>

                {/* The unit's notes stay in sight after the pop-up is closed. */}
                {reviewNotes.length > 0 && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100">
                    <VehicleNoteList notes={reviewNotes} />
                  </div>
                )}

                {/* Free grease: one per vehicle within 30 days of its oil change. */}
                {selectedVehicle && (freeGreaseOffer || freeGreaseApplied) && (
                  <FreeGreaseBanner
                    offer={freeGreaseOffer}
                    applied={form.watch("free_grease_applied")}
                    overrideReason={form.watch("free_grease_override_reason")}
                    greaseParts={greaseParts}
                    greasePartId={freeGreasePartId}
                    onChangeApplied={setFreeGrease}
                    onChangeGreasePart={(id) => {
                      setFreeGreasePartId(id);
                      const current = lineItems.find(isFreeGreaseLine);
                      const part = greaseParts.find((g) => g.id === id);
                      if (!current || !part) return;
                      // Swap the grease, keeping the quantity staff set.
                      handleLineItemsChange(
                        lineItems.map((it) =>
                          it === current
                            ? { ...freeGreaseLine(part, Number(current.quantity) || undefined), key: it.key }
                            : it,
                        ),
                      );
                    }}
                    onChangeReason={(v) => form.setValue("free_grease_override_reason", v)}
                  />
                )}

                {/* Free oil-change banner — item #29. Informational; actual
                    discount application is handled at line-item entry time. */}
                {isFreeOilChangeEligible(selectedCustomer) && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                    <strong>Free oil change available</strong> until{" "}
                    {formatDate(selectedCustomer.free_oil_change_until!)}. When the service is OC,
                    set the oil-change line price to zero to apply the offer.
                  </div>
                )}
              </div>
            )}

            {/* Mode 3 — adding new customer inline */}
            {addingNewCustomer && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm text-muted-foreground">
                    Enter the new customer&apos;s details.
                  </p>
                  <button
                    type="button"
                    onClick={clearCustomer}
                    className="text-xs text-muted-foreground hover:text-foreground underline"
                  >
                    Pick existing instead
                  </button>
                </div>

                <FormField
                  control={form.control}
                  name="billing_name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Billing name *</FormLabel>
                      <FormControl>
                        <Input {...field} placeholder="Customer or company name" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="contact_no"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Contact</FormLabel>
                        <FormControl>
                          <Input {...field} placeholder="Phone number" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Email</FormLabel>
                        <FormControl>
                          <Input type="email" {...field} placeholder="Email address" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name="license_plate"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>License plate *</FormLabel>
                      <FormControl>
                        <Input
                          {...field}
                          className="font-mono uppercase max-w-xs"
                          placeholder="License plate"
                          onChange={(e) => field.onChange(e.target.value.toUpperCase())}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            )}
          </section>

          {/* ----------------------------------------------------------------
               Step 1b — Bill-to & vehicle summary (auto-filled from selection)
               These fields snapshot onto the invoice. Edit billing on the
               customer page; edit vehicle specs on the customer's vehicle.
          ---------------------------------------------------------------- */}
          {(selectedCustomer || selectedVehicle) && (
            <section className="rounded-md border bg-muted/30 p-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold uppercase text-muted-foreground">
                  Invoice snapshot
                </h2>
                <span className="text-xs text-muted-foreground">
                  Auto-filled from customer + vehicle. Edit on the source record.
                </span>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 text-xs font-medium text-muted-foreground">
                    Bill-to
                  </div>
                  <div className="whitespace-pre-line rounded-md border bg-background px-3 py-2 text-sm">
                    {form.watch("billing_address") || (
                      <span className="text-muted-foreground">No address on file.</span>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <ReadField label="Business phone" value={form.watch("business_phone")} />
                  <ReadField label="Other phone" value={form.watch("alt_phone")} />
                  <ReadField label="Unit no." value={form.watch("unit_no")} />
                  <ReadField label="Year" value={form.watch("vehicle_year")} />
                  <ReadField label="Make" value={form.watch("vehicle_make")} />
                  <ReadField label="Model" value={form.watch("vehicle_model")} />
                  <ReadField label="VIN" value={form.watch("vin")} mono />
                  <ReadField label="Engine size" value={form.watch("engine_size")} />
                </div>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                <FormField
                  control={form.control}
                  name="customer_order_no"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Customer order # (this job)</FormLabel>
                      <FormControl><Input {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            </section>
          )}

          {/* ----------------------------------------------------------------
               Step 2 — Job
          ---------------------------------------------------------------- */}
          <section className="rounded-md border p-4 space-y-4">
            <h2 className="text-sm font-semibold uppercase text-muted-foreground">
              Job
            </h2>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <FormField
                control={form.control}
                name="job_date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Date</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} disabled={!canEditJobDate} />
                    </FormControl>
                    {!canEditJobDate && (
                      <FormDescription>
                        Only a manager or admin can change the invoice date.
                      </FormDescription>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="location_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Location</FormLabel>
                    {locationOptions.length === 0 ? (
                      <EmptyDropdownHint
                        message="No shop locations have been added yet."
                        actionLabel="Add a location"
                        href="/settings/locations"
                      />
                    ) : (
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                        disabled={!!lockedLocationId}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {locationOptions.map((l) => (
                            <SelectItem key={l.id} value={l.id}>
                              {l.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="invoice_no"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1">
                      Invoice #
                      <InfoTip>
                        Whatever you write on the paper invoice. It has to be unique within this shop — you can&apos;t reuse an invoice number you&apos;ve used before at the same location. Leave blank to auto-generate (e.g. AYR202605250001 — location code + date + monthly counter).
                      </InfoTip>
                    </FormLabel>
                    <FormControl>
                      <Input {...field} placeholder="Auto-generated if blank" className="font-mono" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="bay_no"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Bay</FormLabel>
                    <FormControl>
                      <Input type="number" min="1" max="20" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <FormField
                control={form.control}
                name="service_type_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Service</FormLabel>
                    {serviceTypes.length === 0 ? (
                      <EmptyDropdownHint
                        message="No service types set up yet."
                        actionLabel="Add service types"
                        href="/settings/services"
                      />
                    ) : (
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select service" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {serviceTypes.map((s) => (
                            <SelectItem key={s.id} value={s.id}>
                              {s.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="advisor_name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Advisor</FormLabel>
                    <FormControl>
                      <CreatableCombobox
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        suggestions={locationTechSuggestions}
                        descriptionFor={technicianRoleFor}
                        placeholder="Pick advisor"
                        searchPlaceholder="Search by name or role…"
                        emptyLabel="No advisors at this location."
                        addLabel="Add"
                        allowClear
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="odometer"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Odometer</FormLabel>
                    <FormControl>
                      <Input type="number" min="0" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {isOilChange && (
              <div className="rounded-md bg-muted/40 border border-dashed p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">
                    Catalog auto-pricing
                  </p>
                  {lastAutoPrice && Number(form.getValues("sub_total")) === Number(lastAutoPrice) ? (
                    <span className="text-xs text-emerald-700">
                      Sub total auto-filled — edit to override.
                    </span>
                  ) : lastAutoPrice ? (
                    <span className="text-xs text-amber-700">Manually overridden.</span>
                  ) : null}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  <FormField
                    control={form.control}
                    name="engine_type_id"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Engine</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger><SelectValue placeholder="Select engine" /></SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {engineOptions.map((e) => (
                              <SelectItem key={e.id} value={e.id}>
                                {e.manufacturer} {e.model} ({e.oil_capacity_litres}L)
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {engineMakeFiltered && (
                          <p className="text-[10px] text-muted-foreground">
                            Filtered by engine size: {vehicleEngineSize}
                          </p>
                        )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  {filterOptions.length > 0 && (
                    <FormField
                      control={form.control}
                      name="engine_option_id"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Filter</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger><SelectValue placeholder="Select filter" /></SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {filterOptions.map((o) => (
                                <SelectItem key={o.id} value={o.id}>
                                  {o.label}
                                  {o.oil_capacity_litres != null && ` (${o.oil_capacity_litres}L)`}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {!field.value && (
                            <p className="text-[10px] text-muted-foreground">
                              This engine is priced by filter — pick one to fill the sub total.
                            </p>
                          )}
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  )}
                  <FormField
                    control={form.control}
                    name="oil_type_id"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Oil grade</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger><SelectValue placeholder="Select oil" /></SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            {oilTypes.map((o) => (
                              <SelectItem key={o.id} value={o.id}>
                                {oilLabel(o)}{" "}
                                <span className="text-muted-foreground">— {o.code}</span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="oil_container"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Container</FormLabel>
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger><SelectValue placeholder="Bulk or Gallon" /></SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="bulk">Bulk (per litre)</SelectItem>
                            <SelectItem value="gallon">Gallon (jug size set per oil)</SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <FormField
                control={form.control}
                name="upper_tech"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Upper tech</FormLabel>
                    <FormControl>
                      <CreatableCombobox
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        suggestions={locationTechSuggestions}
                        descriptionFor={technicianRoleFor}
                        placeholder="Pick technician"
                        searchPlaceholder="Search by name or role…"
                        emptyLabel="Roster empty."
                        addLabel="Add"
                        allowClear
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="lower_tech"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Lower tech</FormLabel>
                    <FormControl>
                      <CreatableCombobox
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        suggestions={locationTechSuggestions}
                        descriptionFor={technicianRoleFor}
                        placeholder="Pick technician"
                        searchPlaceholder="Search by name or role…"
                        emptyLabel="Roster empty."
                        addLabel="Add"
                        allowClear
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="start_time"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Start time</FormLabel>
                    <FormControl>
                      <TimeField12h
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="end_time"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>End time</FormLabel>
                    <FormControl>
                      <TimeField12h
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <JobDurationHint control={form.control} />

            <FormField
              control={form.control}
              name="comments"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Notes</FormLabel>
                  <FormControl>
                    <Textarea {...field} rows={2} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </section>

          {/* ----------------------------------------------------------------
               Step 2b — Line items / products
          ---------------------------------------------------------------- */}
          <section className="rounded-md border p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase text-muted-foreground">
                Line items
              </h2>
              {itemsHaveRows && (
                <span className="text-xs text-muted-foreground">
                  Sub total is calculated from items below.
                </span>
              )}
            </div>
            {ocAutoNote && lineItems.some((it) => ocAutoKeysRef.current.has(it.key)) && (
              <p className="text-xs text-muted-foreground">
                Added from the oil change: {ocAutoNote}. Change the engine or oil above to swap them.
              </p>
            )}
            <div onBlur={settleTypedQuantity}>
              <SalesLineItems
                items={lineItems}
                onChange={handleLineItemsChange}
                oilTypes={oilTypes}
                oilGroups={oilGroups}
                oilChangeOilTypeId={isOilChange ? oilTypeId : null}
                isOilChange={isOilChange}
              />
            </div>
            {waivedCharges.map((c) => (
              <p key={c.kind} className="text-xs text-muted-foreground">
                {AUTO_FEE_LABEL[c.kind]} (
                {formatMoney(c.amount)}) is set by hand on this job.{" "}
                <button
                  type="button"
                  className="underline hover:text-foreground"
                  onClick={() => restoreAutoCharge(c.kind)}
                >
                  Add it back automatically
                </button>
              </p>
            ))}
          </section>

          {/* ----------------------------------------------------------------
               Step 3 — Payment
          ---------------------------------------------------------------- */}
          <section className="rounded-md border p-4 space-y-4">
            <h2 className="text-sm font-semibold uppercase text-muted-foreground">
              Payment
            </h2>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <FormField
                control={form.control}
                name="sub_total"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Sub Total</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        readOnly={itemsHaveRows}
                        className={itemsHaveRows ? "bg-muted/50" : undefined}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="hst"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1">
                      HST ({(hstRate * 100).toFixed(0)}%)
                      <InfoTip>
                        Calculated automatically from the sub total. You can&apos;t edit this field directly — change the sub total and HST updates.
                      </InfoTip>
                    </FormLabel>
                    <FormControl>
                      <Input type="number" step="0.01" readOnly className="bg-muted/50" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="total"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Total</FormLabel>
                    <FormControl>
                      <Input type="number" step="0.01" readOnly className="bg-muted/50 font-semibold" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {mode === "edit" && (
                <FormField
                  control={form.control}
                  name="paid_amount"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Paid</FormLabel>
                      <FormControl>
                        <Input type="number" step="0.01" min="0" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </div>

            {Number(totalRaw) < -0.005 && !customerId && (
              <p className="text-sm text-destructive">
                Select a customer — store credit cannot be issued without one.
              </p>
            )}

            {Number(totalRaw) < -0.005 && customerId && (
              <div className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
                Net credit of{" "}
                <strong>{formatMoney(Math.abs(Number(totalRaw) || 0))}</strong> will be added to
                this customer&apos;s store credit when saved.
              </div>
            )}

            {customerId &&
              (storeCreditBalance > 0 || Number(creditAppliedRaw) > 0) &&
              Number(totalRaw) > 0.005 && (
              <div className="rounded-md border p-3 space-y-2 max-w-md">
                <div className="text-sm">
                  Store credit available:{" "}
                  <span className="font-semibold tabular-nums">{formatMoney(storeCreditBalance)}</span>
                </div>
                <FormField
                  control={form.control}
                  name="credit_applied"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Apply store credit</FormLabel>
                      <div className="flex gap-2">
                        <FormControl>
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            max={Math.min(
                              storeCreditBalance,
                              Math.max(0, Number(totalRaw) || 0),
                            )}
                            placeholder="0.00"
                            {...field}
                          />
                        </FormControl>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            const cap = Math.min(
                              storeCreditBalance,
                              Math.max(0, Number(totalRaw) || 0),
                            );
                            field.onChange(cap > 0 ? cap.toFixed(2) : "");
                          }}
                        >
                          Apply max
                        </Button>
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {Number(creditAppliedRaw) > 0 && (
                  <p className="text-xs text-muted-foreground tabular-nums">
                    Amount due after credit:{" "}
                    {formatMoney(
                      Math.max(0, (Number(totalRaw) || 0) - (Number(creditAppliedRaw) || 0)),
                    )}
                  </p>
                )}
              </div>
            )}

            {customerId && customerInvoices.length > 0 && (
              <FormField
                control={form.control}
                name="credited_from_job_id"
                render={({ field }) => (
                  <FormItem className="max-w-md">
                    <FormLabel className="flex items-center gap-1">
                      Credit against invoice
                      <InfoTip>Optional — link this return to an earlier invoice.</InfoTip>
                    </FormLabel>
                    <Select
                      onValueChange={(v) => field.onChange(v === "__none__" ? null : v)}
                      value={field.value ?? "__none__"}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="(None)" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="__none__">(None)</SelectItem>
                        {customerInvoices.map((inv) => (
                          <SelectItem key={inv.id} value={inv.id}>
                            {inv.invoice_no} · {formatDate(inv.job_date)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {mode === "edit" && (
              <FormField
                control={form.control}
                name="payment_mode"
                render={({ field }) => (
                  <FormItem className="max-w-xs">
                    <FormLabel>Payment mode</FormLabel>
                    <Select
                      onValueChange={(v) => field.onChange(v as PaymentMode | "")}
                      value={field.value || ""}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="(Outstanding if blank)" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {PAYMENT_MODES.map((m) => (
                          <SelectItem key={m.value} value={m.value}>
                            {m.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {/* Multi-payment ledger (create mode). Add one row per tender the
                customer used (e.g. $100 cash + $50 Visa). Each row becomes a
                sales_payments insert at save time. Leave the list empty to
                mark the job Outstanding; further payments are recorded later
                via the Add Payment dialog on the job detail page. */}
            {mode === "create" && Number(totalRaw) > 0.005 && (
              <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <FormLabel>Payments received</FormLabel>
                  <span className="text-xs text-muted-foreground">
                    Add a row for each tender (cash + card splits are fine).
                  </span>
                </div>

                {createPayments.length === 0 ? (
                  <div className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
                    No payment yet — this job will be marked Outstanding.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {createPayments.map((row, idx) => (
                      <div
                        key={row.id}
                        className="grid grid-cols-[minmax(0,160px)_1fr_auto] gap-2 items-end"
                      >
                        <div>
                          {idx === 0 && (
                            <div className="text-xs text-muted-foreground mb-1">Mode</div>
                          )}
                          <Select
                            value={row.mode}
                            onValueChange={(v) =>
                              setCreatePayments((prev) =>
                                prev.map((p) =>
                                  p.id === row.id ? { ...p, mode: v as PaymentMode } : p,
                                ),
                              )
                            }
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {PAYMENT_MODES.map((m) => (
                                <SelectItem key={m.value} value={m.value}>
                                  {m.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          {idx === 0 && (
                            <div className="text-xs text-muted-foreground mb-1">Amount</div>
                          )}
                          <Input
                            type="number"
                            step="0.01"
                            min="0.01"
                            placeholder="0.00"
                            value={row.amount}
                            onChange={(e) =>
                              setCreatePayments((prev) =>
                                prev.map((p) =>
                                  p.id === row.id ? { ...p, amount: e.target.value } : p,
                                ),
                              )
                            }
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            setCreatePayments((prev) => prev.filter((p) => p.id !== row.id))
                          }
                          aria-label="Remove payment"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const total = Number(form.getValues("total") || 0);
                      const credit = Number(form.getValues("credit_applied") || 0);
                      const paid = createPayments.reduce(
                        (a, p) => a + (Number(p.amount) || 0),
                        0,
                      );
                      const amountDue = Math.max(0, total - credit - paid);
                      setCreatePayments((prev) => [
                        ...prev,
                        {
                          id:
                            typeof crypto !== "undefined" && "randomUUID" in crypto
                              ? crypto.randomUUID()
                              : `pay-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                          mode: "cash",
                          amount: amountDue > 0 ? amountDue.toFixed(2) : "",
                        },
                      ]);
                    }}
                  >
                    <Plus className="size-4" /> Add payment
                  </Button>
                  {createPayments.length > 0 && (
                    <div className="text-right text-xs text-muted-foreground tabular-nums">
                      Total paid:{" "}
                      <span className="font-medium text-foreground">
                        $
                        {createPayments
                          .reduce((a, p) => a + (Number(p.amount) || 0), 0)
                          .toFixed(2)}
                      </span>
                      {(() => {
                        const paid = createPayments.reduce(
                          (a, p) => a + (Number(p.amount) || 0),
                          0,
                        );
                        const due =
                          Number(totalRaw || 0) - Number(creditAppliedRaw || 0);
                        const over = Math.round((paid - due) * 100) / 100;
                        if (over <= 0.01 || due <= 0) return null;
                        return (
                          <div className="mt-0.5 text-emerald-600">
                            {customerId
                              ? `$${over.toFixed(2)} over the amount due — saved as store credit on the customer's account.`
                              : `$${over.toFixed(2)} over the amount due — pick an existing customer to keep it as store credit.`}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              </div>
            )}

            {mode === "edit" && Number(paidRaw) === 0 && (
              <p className="text-xs text-amber-600">
                No payment recorded — this job will be marked Outstanding.
              </p>
            )}
          </section>

          <div className="flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={() => router.back()}>
              Cancel
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </Form>
      {/* Outside the form, so its keys (⌘/Ctrl+Enter saves) never reach it. */}
      <VehicleReviewDialog
        open={
          selectedVehicle != null &&
          reviewVehicleId === selectedVehicle.id &&
          (reviewNotes.length > 0 || reviewOffer != null)
        }
        plate={selectedVehicle?.license_plate ?? ""}
        notes={reviewNotes}
        offer={reviewOffer}
        onClose={() => setReviewVehicleId(null)}
        onAddFreeGrease={() => {
          setFreeGrease(true);
          setReviewVehicleId(null);
        }}
      />
    </>
  );
}

function ReadField({
  label,
  value,
  mono,
}: {
  label: string;
  value?: string | null;
  mono?: boolean;
}) {
  return (
    <div>
      <div className="mb-0.5 text-xs text-muted-foreground">{label}</div>
      <div
        className={`min-h-9 rounded-md border bg-background px-2 py-1.5 text-sm ${mono ? "font-mono" : ""}`}
      >
        {value && value.length > 0 ? (
          value
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </div>
    </div>
  );
}

function FreeGreaseBanner({
  offer,
  applied,
  overrideReason,
  greaseParts,
  greasePartId,
  onChangeApplied,
  onChangeGreasePart,
  onChangeReason,
}: {
  /** Null when the tick was saved on a job whose offer is no longer open. */
  offer: FreeGreaseOffer | null;
  applied: boolean;
  overrideReason: string;
  greaseParts: GreasePartOption[];
  greasePartId: string;
  onChangeApplied: (v: boolean) => void;
  onChangeGreasePart: (id: string) => void;
  onChangeReason: (v: string) => void;
}) {
  return (
    <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/30">
      <div className="flex items-start gap-3">
        <Checkbox
          id="free_grease_applied"
          checked={applied}
          onCheckedChange={(v) => onChangeApplied(Boolean(v))}
          className="mt-0.5"
        />
        <div className="flex-1">
          <label htmlFor="free_grease_applied" className="block cursor-pointer text-sm font-medium text-emerald-900 dark:text-emerald-200">
            {offer ? `Apply free grease (available until ${formatDate(offer.until)})` : "Free grease on this job"}
          </label>
          <p className="mt-1 text-xs text-emerald-800/80 dark:text-emerald-300/70">
            {offer ? `Oil change on ${formatDate(offer.oil_change_date)}: one free grease within 30 days. ` : ""}
            Tick to add the grease at $0; set the quantity on its line. It comes off inventory
            like any other part.
          </p>
          {greaseParts.length > 1 && (
            <div className="mt-2 max-w-sm">
              <Select value={greasePartId} onValueChange={onChangeGreasePart}>
                <SelectTrigger className="bg-background">
                  <SelectValue placeholder="Pick the grease" />
                </SelectTrigger>
                <SelectContent>
                  {greaseParts.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.brand} {g.part_number}
                      {g.description ? ` — ${g.description}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {!applied && (
            <Textarea
              rows={2}
              value={overrideReason}
              onChange={(e) => onChangeReason(e.target.value)}
              placeholder="Not giving it this visit? Optional reason (e.g. customer declined)"
              className="mt-2"
            />
          )}
        </div>
      </div>
    </div>
  );
}

// Live "Duration: 1h 23m" hint under the start/end inputs.
function JobDurationHint({ control }: { control: ReturnType<typeof useForm<FormValues>>["control"] }) {
  const start = useWatch({ control, name: "start_time" });
  const end = useWatch({ control, name: "end_time" });
  const minutes = diffMinutes(start, end);
  if (minutes == null) return null;
  if (minutes < 0) {
    return <p className="text-xs text-destructive">End time is before start time.</p>;
  }
  return (
    <p className="text-xs text-muted-foreground">
      Duration: {formatDuration(minutes)}
    </p>
  );
}

function diffMinutes(start: string | undefined, end: string | undefined): number | null {
  if (!start || !end) return null;
  const s = parseHHmm(start);
  const e = parseHHmm(end);
  if (s == null || e == null) return null;
  return e - s;
}

function parseHHmm(v: string): number | null {
  const m = /^(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function formatDuration(minutes: number): string {
  if (minutes === 0) return "0 min";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}
