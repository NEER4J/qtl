import { z } from "zod";

import { COST_BUCKETS } from "@/lib/utils/cost-bucket";

import { todayISO } from "@/lib/utils/tz";

/**
 * A catalogue code (oil types, service costs). Vendor SKUs in this trade carry
 * dashes — "FF5588-NN", "259118-980" — so the character set allows them.
 *
 * Accepts either case and uppercases here rather than trusting each form to do
 * it: the oil-type dialog uppercases as you type, the service-cost one does
 * not, and a lowercase code used to be rejected there with a message that
 * didn't explain why.
 */
const code = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Code is required")
    .max(max, `Code must be ${max} characters or fewer`)
    .regex(
      /^[A-Za-z0-9_-]+$/,
      "Code can use letters, digits, dashes and underscores — no spaces or punctuation",
    )
    .transform((v) => v.toUpperCase());

// ============================================================================
// unit_of_measure — pg enum, kept in sync with migration 0030.
// ============================================================================
export const UNIT_OF_MEASURE_VALUES = [
  "ltr",
  "gallon",
  "kg",
  "pcs",
  "hours",
  "each",
] as const;
export type UnitOfMeasureValue = (typeof UNIT_OF_MEASURE_VALUES)[number];
export const unitOfMeasureSchema = z.enum(UNIT_OF_MEASURE_VALUES);
export const UNIT_OF_MEASURE_OPTIONS: { value: UnitOfMeasureValue; label: string }[] = [
  { value: "ltr", label: "Litres (ltr)" },
  { value: "gallon", label: "Gallons" },
  { value: "kg", label: "Kilograms (kg)" },
  { value: "pcs", label: "Pieces (pcs)" },
  { value: "hours", label: "Hours" },
  { value: "each", label: "Each" },
];

// ============================================================================
// oil_groups — a named base price shared by several grades (mig 0133)
// ============================================================================
/** Empty string -> null, so clearing a rate field means "not set, fall back"
 *  rather than a real $0 price. */
const optionalRate = z
  .union([z.literal(""), z.coerce.number().min(0, "Must be ≥ 0")])
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .default(null);

const optionalPartNumber = z
  .string()
  .trim()
  .max(40, "Part number is too long")
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

/** manual = typed prices; highest_cost = derived from the dearest oil (mig 0145). */
export const oilGroupPricingModeSchema = z.enum(["manual", "highest_cost"]);

export const CreateOilGroupInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  bulk_price_per_litre: optionalRate,
  gallon_price_per_container: optionalRate,
  // Extra oil beyond an engine's capacity is a retail sale at this price (0157).
  retail_price_per_litre: optionalRate,
  pricing_mode: oilGroupPricingModeSchema.default("manual"),
  sort_order: z.coerce.number().int().min(0).default(100),
  active: z.coerce.boolean().default(true),
});
export type CreateOilGroupInput = z.infer<typeof CreateOilGroupInput>;

export const UpdateOilGroupInput = CreateOilGroupInput.extend({
  id: z.string().uuid(),
  // No default on update: updateOilGroup writes every field it's given, so a
  // default here would flip an auto-priced group back to manual whenever a
  // save left the field out (e.g. a tab opened before this shipped).
  pricing_mode: oilGroupPricingModeSchema.optional(),
});
export type UpdateOilGroupInput = z.infer<typeof UpdateOilGroupInput>;

/** The exact set of grades priced by a group. Anything already in the group and
 *  missing from the list is removed from it. */
export const SetOilGroupMembersInput = z.object({
  group_id: z.string().uuid(),
  oil_type_ids: z.array(z.string().uuid()).default([]),
});
export type SetOilGroupMembersInput = z.infer<typeof SetOilGroupMembersInput>;

// ============================================================================
// oil_types
// ============================================================================
export const CreateOilTypeInput = z.object({
  code: code(30),
  name: z.string().trim().min(1, "Name is required").max(120),
  is_base: z.coerce.boolean().default(false),
  oil_group_id: z
    .union([z.literal(""), z.string().uuid()])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .default(null),
  bulk_cost_per_litre: z.coerce.number().min(0, "Must be ≥ 0"),
  gallon_cost_per_litre: z.coerce.number().min(0, "Must be ≥ 0"),
  litres_per_gallon: z.coerce
    .number()
    .positive("Litres per gallon must be greater than 0")
    .max(20, "That doesn't look like a gallon")
    .default(4.546),
  is_taxable: z.coerce.boolean().default(true),
  is_engine_oil: z.coerce.boolean().default(true),
  active: z.coerce.boolean().default(true),
  // The three ways the oil is sold (0170). Optional so a save from a form
  // without them leaves them alone. Price "" / null = use the oil group's.
  bulk_part_number: optionalPartNumber,
  gallon_part_number: optionalPartNumber,
  retail_part_number: optionalPartNumber,
  bulk_price_per_litre: optionalRate.optional(),
  gallon_price_per_jug: optionalRate.optional(),
  retail_price_per_litre: optionalRate.optional(),
  mhsw_bulk_per_litre: z.coerce.number().min(0, "Must be ≥ 0").max(99).optional(),
  mhsw_gallon_per_jug: z.coerce.number().min(0, "Must be ≥ 0").max(99).optional(),
  mhsw_retail_per_litre: z.coerce.number().min(0, "Must be ≥ 0").max(99).optional(),
  // MHSW paid when buying (0171).
  mhsw_buy_per_litre: z.coerce.number().min(0, "Must be ≥ 0").max(99).optional(),
  mhsw_buy_per_jug: z.coerce.number().min(0, "Must be ≥ 0").max(99).optional(),
});
export type CreateOilTypeInput = z.infer<typeof CreateOilTypeInput>;

/** The 0171 columns, for saving to a database without them. */
export const OIL_BUY_MHSW_FIELDS = ["mhsw_buy_per_litre", "mhsw_buy_per_jug"] as const;

/** The 0170 columns, for saving to a database without them. */
export const OIL_SELL_OPTION_FIELDS = [
  "bulk_part_number",
  "gallon_part_number",
  "retail_part_number",
  "bulk_price_per_litre",
  "gallon_price_per_jug",
  "retail_price_per_litre",
  "mhsw_bulk_per_litre",
  "mhsw_gallon_per_jug",
  "mhsw_retail_per_litre",
] as const;

export const UpdateOilTypeInput = CreateOilTypeInput.extend({
  id: z.string().uuid(),
});
export type UpdateOilTypeInput = z.infer<typeof UpdateOilTypeInput>;

// ============================================================================
// engine_types
// ============================================================================
export const CreateEngineTypeInput = z.object({
  manufacturer: z.string().trim().min(1, "Manufacturer is required").max(80),
  model: z.string().trim().min(1, "Model is required").max(80),
  oil_capacity_litres: z.coerce
    .number()
    .positive("Oil capacity must be greater than 0"),
  sort_order: z.coerce.number().int().min(0).default(100),
  active: z.coerce.boolean().default(true),
});
export type CreateEngineTypeInput = z.infer<typeof CreateEngineTypeInput>;

export const UpdateEngineTypeInput = CreateEngineTypeInput.extend({
  id: z.string().uuid(),
});
export type UpdateEngineTypeInput = z.infer<typeof UpdateEngineTypeInput>;

export const SetEngineLabourPackageInput = z.object({
  id: z.string().uuid(),
  /** null unlinks — the engine falls back to name match / part service-costs. */
  labour_package_id: z.string().uuid().nullable(),
});
export type SetEngineLabourPackageInput = z.infer<typeof SetEngineLabourPackageInput>;

export const ApplyEngineLabourPackagesInput = z.object({
  links: z
    .array(
      z.object({
        engine_id: z.string().uuid(),
        package_id: z.string().uuid(),
      }),
    )
    .min(1, "Nothing selected")
    .max(500),
});
export type ApplyEngineLabourPackagesInput = z.infer<typeof ApplyEngineLabourPackagesInput>;

export const DeleteEngineTypeInput = z.object({
  id: z.string().uuid(),
});
export type DeleteEngineTypeInput = z.infer<typeof DeleteEngineTypeInput>;

/** Fold a duplicate engine (source) into the one it duplicates (target). */
export const MergeEngineTypesInput = z
  .object({
    target_id: z.string().uuid("Pick the engine to keep"),
    source_id: z.string().uuid(),
  })
  .refine((v) => v.target_id !== v.source_id, {
    message: "Pick a different engine to keep",
    path: ["target_id"],
  });
export type MergeEngineTypesInput = z.infer<typeof MergeEngineTypesInput>;

// ============================================================================
// engine_filter_options — the filter brands an engine is sold with (0150)
// ============================================================================
/** Blank means "same as the engine", so it must not coerce to 0. */
const optionCapacity = z
  .union([z.literal(""), z.null(), z.coerce.number().positive("Oil capacity must be greater than 0")])
  .optional()
  .transform((v) => (v === "" || v == null ? null : v));

export const AddEngineFilterOptionInput = z.object({
  engine_type_id: z.string().uuid(),
  package_id: z.string().uuid("Pick a package"),
  label: z.string().trim().min(1, "Name the option, e.g. With Cat Filter").max(80),
  oil_capacity_litres: optionCapacity,
});
export type AddEngineFilterOptionInput = z.input<typeof AddEngineFilterOptionInput>;

export const UpdateEngineFilterOptionInput = z.object({
  id: z.string().uuid(),
  package_id: z.string().uuid("Pick a package"),
  label: z.string().trim().min(1, "Name the option, e.g. With Cat Filter").max(80),
  oil_capacity_litres: optionCapacity,
});
export type UpdateEngineFilterOptionInput = z.input<typeof UpdateEngineFilterOptionInput>;

export const RemoveEngineFilterOptionInput = z.object({
  id: z.string().uuid(),
});

// ============================================================================
// parts
// ============================================================================
const trimmedOrNull = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v) => (v == null || v === "" ? null : v));

/** A money field that is allowed to be absent: blank/undefined -> NULL. */
/**
 * A money field that is allowed to be absent: blank/undefined -> NULL.
 *
 * `z.literal("")` MUST come first. A union tries its members in order, and
 * `z.coerce.number()` happily turns "" into 0 — so with the other order an
 * empty box became a fixed $0 price, which then WINS over the cost/margin
 * formula and sells the part for nothing. The parts dialog maps blanks to null
 * before submitting, so the app never hit this, but nothing in the type says it
 * has to and the failure is silent and expensive. Same rule as `optionalRate`
 * above.
 */
const optionalMoney = z
  .union([z.literal(""), z.coerce.number().min(0, "Must be ≥ 0").max(9999999)])
  .optional()
  .nullable()
  .transform((v) => (v == null || v === "" ? null : Number(v)));

export const CreatePartInput = z.object({
  part_number: z.string().trim().min(1, "Part number is required").max(80),
  brand: z.string().trim().min(1, "Brand is required").max(60),
  category_id: z.string().uuid("Pick a category"),
  description: trimmedOrNull,
  cost: z.coerce.number().min(0, "Must be ≥ 0"),
  // Sell-side MHSW (added into list_price).
  mhsw_fee: z.coerce.number().min(0, "Must be ≥ 0").default(0),
  // Buy/cost-side MHSW — reference-only, no formula change.
  mhsw_buy: z.coerce.number().min(0, "Must be ≥ 0").default(0),
  // Per-part overrides. Empty = NULL = fall back to the global app_settings value.
  // Service charge — may be negative (discounts the With Service price).
  counter_premium: z
    .union([z.coerce.number().min(-9999999).max(9999999), z.literal("")])
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : Number(v))),
  customer_supplies_labour: z
    .union([z.coerce.number().min(0, "Must be ≥ 0").max(9999999), z.literal("")])
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : Number(v))),
  // Optional LIST of customer-supplies labour prices (blank entries dropped).
  customer_supplies_labour_options: z
    .array(z.coerce.number().min(0, "Must be ≥ 0").max(9999999))
    .optional()
    .default([]),
  // Fixed sell-price overrides, seeded from the May 2026 Excel "All Filter Sell
  // Price" tab (supabase/seed/may2026_filter_sell_prices.sql). When set, the
  // value WINS over the cost/margin/service-charge formula — see
  // computePartSellTiers. Blank = NULL = price is derived from the formula.
  // These are editable from the part dialog because a stale override otherwise
  // silently freezes the price: the owner edits cost/margin and nothing moves.
  // (client 2026-08-31 — "parts price is not updating".)
  without_service_price: optionalMoney,
  with_service_price: optionalMoney,
  over_counter_price: optionalMoney,
  margin_type: z.enum(["fixed", "percent"]).default("fixed"),
  margin_value: z.coerce.number().min(0, "Must be ≥ 0").default(0),
  // Signed delta applied to an existing same-category line when this part is added via a package.
  // Positive = upcharge (e.g. premium variant), negative = credit. Empty = 0.
  extra_price: z
    .union([z.coerce.number().min(-9999999).max(9999999), z.literal("")])
    .optional()
    .transform((v) => (v == null || v === "" ? 0 : Number(v))),
  service_cost_id: z
    .string()
    .uuid()
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => (v == null || v === "" ? null : v)),
  is_taxable: z.coerce.boolean().default(true),
  // Marks the part as bundled in a package — on the sales job tier dialog the
  // With Service price is $0 (the package already charged for it). The part
  // editor and the All-filter-sell-price list show that $0 with the calculated
  // With Service price alongside.
  in_package: z.coerce.boolean().default(false),
  // When true, the part's price is rounded up to the next .99 as it's added to a sales job.
  round_off: z.coerce.boolean().default(false),
  active: z.coerce.boolean().default(true),
});
export type CreatePartInput = z.infer<typeof CreatePartInput>;

export const UpdatePartInput = CreatePartInput.extend({
  id: z.string().uuid(),
});
export type UpdatePartInput = z.infer<typeof UpdatePartInput>;

// ============================================================================
// service_costs
// ============================================================================
export const CreateServiceCostInput = z.object({
  code: code(40),
  name: z.string().trim().min(1, "Name is required").max(120),
  cost: z.coerce.number().min(0, "Must be ≥ 0"),
  active: z.coerce.boolean().default(true),
});
export type CreateServiceCostInput = z.infer<typeof CreateServiceCostInput>;

export const UpdateServiceCostInput = CreateServiceCostInput.extend({
  id: z.string().uuid(),
});
export type UpdateServiceCostInput = z.infer<typeof UpdateServiceCostInput>;

// ============================================================================
// volume_tiers
// ============================================================================
export const CreateVolumeTierInput = z.object({
  oil_type_id: z.string().uuid("Pick an oil type"),
  min_litres: z.coerce.number().min(0, "Must be ≥ 0"),
  premium: z.coerce.number().min(0, "Must be ≥ 0"),
});
export type CreateVolumeTierInput = z.infer<typeof CreateVolumeTierInput>;

export const UpdateVolumeTierInput = CreateVolumeTierInput.extend({
  id: z.string().uuid(),
});
export type UpdateVolumeTierInput = z.infer<typeof UpdateVolumeTierInput>;

export const DeleteVolumeTierInput = z.object({
  id: z.string().uuid(),
});

/** Gallon tiers (0175) are saved as a whole set, for one oil or several. */
export const SetGallonTiersInput = z.object({
  oil_type_ids: z.array(z.string().uuid()).min(1, "Pick at least one oil").max(200),
  tiers: z
    .array(
      z.object({
        min_jugs: z.coerce.number().int("Whole gallons only").min(1, "Must be ≥ 1").max(999),
        premium: z.coerce.number().min(0, "Must be ≥ 0").max(99999),
      }),
    )
    .max(20)
    .refine((rows) => new Set(rows.map((r) => r.min_jugs)).size === rows.length, {
      message: "Two brackets start at the same number of gallons.",
    }),
});
export type SetGallonTiersInput = z.infer<typeof SetGallonTiersInput>;

// ============================================================================
// engine_filters
// ============================================================================
export const UpsertEngineFilterInput = z.object({
  engine_type_id: z.string().uuid(),
  /** The filter option this filter belongs to, on an engine that has them. */
  engine_option_id: z.string().uuid().nullable().optional(),
  part_id: z.string().uuid("Pick a part"),
  quantity: z.coerce.number().int().min(1, "Quantity must be at least 1"),
});
export type UpsertEngineFilterInput = z.infer<typeof UpsertEngineFilterInput>;

export const DeleteEngineFilterInput = z.object({
  id: z.string().uuid(),
});

// ============================================================================
// part_categories / part_brands (reference lookup tables)
// ============================================================================
export const CreatePartCategoryInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  unit_of_measure: unitOfMeasureSchema.default("pcs"),
  // Optional with NO default — updatePartCategory writes every field it's
  // given, so a default would reset a saved bucket whenever a save left it out.
  // Left out on create, the database default ('other') applies.
  cost_bucket: z.enum(COST_BUCKETS).optional(),
  sort_order: z.coerce.number().int().min(0).default(100),
  active: z.coerce.boolean().default(true),
});
export type CreatePartCategoryInput = z.infer<typeof CreatePartCategoryInput>;

export const UpdatePartCategoryInput = CreatePartCategoryInput.extend({
  id: z.string().uuid(),
});
export type UpdatePartCategoryInput = z.infer<typeof UpdatePartCategoryInput>;

export const CreatePartBrandInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  sort_order: z.coerce.number().int().min(0).default(100),
  active: z.coerce.boolean().default(true),
});
export type CreatePartBrandInput = z.infer<typeof CreatePartBrandInput>;

export const UpdatePartBrandInput = CreatePartBrandInput.extend({
  id: z.string().uuid(),
});
export type UpdatePartBrandInput = z.infer<typeof UpdatePartBrandInput>;

// ============================================================================
// Shared toggle-active schema
// ============================================================================
export const ToggleActiveInput = z.object({
  id: z.string().uuid(),
  active: z.boolean(),
});

// ============================================================================
// transmission_services — Trans & Diff catalogue (create / update / toggle)
// ============================================================================
export const TransmissionServiceKindEnum = z.enum([
  "allison_trans",
  "trans",
  "diff",
  "combined",
  "specialty_trans",
  "coolant_flush",
]);

export const CreateTransmissionServiceInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  service_kind: TransmissionServiceKindEnum,
  is_synthetic: z.coerce.boolean().default(false),
  oil_type_id: z
    .string()
    .uuid()
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => (v == null || v === "" ? null : v)),
  // Capacity in litres — optional, must be > 0 when present (DB: litres > 0).
  litres: z
    .union([z.coerce.number().positive("Must be > 0").max(9999), z.literal("")])
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : Number(v))),
  // Sell price (DB: sell_price > 0). Form auto-fills it from oil cost × litres.
  sell_price: z.coerce.number().positive("Sell price must be greater than 0"),
  // --- Optional SECOND oil (services that use two fluids) ---
  oil_type_id_2: z
    .string()
    .uuid()
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => (v == null || v === "" ? null : v)),
  litres_2: z
    .union([z.coerce.number().positive("Must be > 0").max(9999), z.literal("")])
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : Number(v))),
  sell_price_2: z
    .union([z.coerce.number().min(0, "Must be ≥ 0").max(9999999), z.literal("")])
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : Number(v))),
  // Which oil's price is used on a job: 1 (default) or 2.
  default_oil: z.coerce.number().int().min(1).max(2).default(1),
  // Packaging — bulk / gallon / pail (or none).
  container: z
    .enum(["bulk", "gallon", "pail"])
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => (v == null || v === "" ? null : v)),
  // Fixed labour (e.g. coolant flush) — optional, ≥ 0.
  labour: z
    .union([z.coerce.number().min(0, "Must be ≥ 0").max(9999999), z.literal("")])
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : Number(v))),
  notes: trimmedOrNull,
  sort_order: z.coerce.number().int().min(0).default(100),
  active: z.coerce.boolean().default(true),
});
export type CreateTransmissionServiceInput = z.infer<typeof CreateTransmissionServiceInput>;

export const UpdateTransmissionServiceInput = CreateTransmissionServiceInput.extend({
  id: z.string().uuid(),
});
export type UpdateTransmissionServiceInput = z.infer<typeof UpdateTransmissionServiceInput>;

// ============================================================================
// part_packages — pre-defined bundles of parts with default qty
// ============================================================================
export const PartPackageItemInput = z
  .object({
    // Exactly one source: a catalogue part OR a Trans & Diff service.
    // (Oil-typed package items are seeded/managed outside this form and are
    // preserved on edit rather than sent through here.)
    part_id: z.string().uuid().nullable().optional(),
    transmission_service_id: z.string().uuid().nullable().optional(),
    quantity: z.coerce.number().positive("Qty must be > 0").max(99999),
    // Optional override; null/undefined → use the catalogue price at expansion.
    unit_price: z
      .union([z.coerce.number().min(0).max(9999999), z.null()])
      .optional()
      .nullable(),
  })
  .superRefine((it, ctx) => {
    const sources = [it.part_id, it.transmission_service_id].filter(Boolean).length;
    if (sources !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["part_id"],
        message: "Each item must be either a part or a Trans & Diff service.",
      });
    }
  });
export type PartPackageItemInput = z.infer<typeof PartPackageItemInput>;

export const CreatePartPackageInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  description: z.string().trim().max(500).optional().nullable(),
  active: z.coerce.boolean().default(true),
  labor_selling_price: z.coerce.number().min(0, "Must be ≥ 0").default(0),
  labor_description: z
    .string()
    .trim()
    .max(200)
    .optional()
    .nullable()
    .transform((v) => (v == null || v === "" ? null : v)),
  // Added when sold without an oil change (0176); null = one price.
  without_service_extra: z
    .union([z.coerce.number().min(0, "Must be ≥ 0").max(99999), z.null()])
    .optional(),
  items: z
    .array(PartPackageItemInput)
    .min(1, "Add at least one item")
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach((it, i) => {
        const key = it.part_id
          ? `part:${it.part_id}`
          : it.transmission_service_id
          ? `trans:${it.transmission_service_id}`
          : `?:${i}`;
        if (seen.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [i, "part_id"],
            message: "Each item can only appear once in a package.",
          });
        }
        seen.add(key);
      });
    }),
});
export type CreatePartPackageInput = z.infer<typeof CreatePartPackageInput>;

export const UpdatePartPackageInput = CreatePartPackageInput.extend({
  id: z.string().uuid(),
});
export type UpdatePartPackageInput = z.infer<typeof UpdatePartPackageInput>;

// ============================================================================
// part_packages — price lock / merge
// ============================================================================
export const LockPartPackageInput = z.object({
  id: z.string().uuid(),
  // ISO date (YYYY-MM-DD). Must be today or in the future.
  lock_until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date")
    .refine(
      // Compared as plain YYYY-MM-DD strings against Ontario's today. Using
      // Date objects here meant the server (UTC) rolled to tomorrow at 8 PM
      // local and rejected the shop's actual current date.
      (s) => s >= todayISO(),
      { message: "Lock date must be today or later" },
    ),
});
export type LockPartPackageInput = z.infer<typeof LockPartPackageInput>;

export const UnlockPartPackageInput = z.object({ id: z.string().uuid() });
export type UnlockPartPackageInput = z.infer<typeof UnlockPartPackageInput>;

// ============================================================================
// oil_price_locks — price lock for one oil-detail page (oil type + container).
// Same shape as the package lock above.
// ============================================================================
const LockUntilDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date")
  .refine(
    // See the note on LockPartPackageInput — Ontario's today, not the server's.
    (s) => s >= todayISO(),
    { message: "Lock date must be today or later" },
  );

export const LockOilPricesInput = z.object({
  oil_type_id: z.string().uuid(),
  container: z.enum(["bulk", "gallon"]),
  lock_until: LockUntilDate,
});
export type LockOilPricesInput = z.infer<typeof LockOilPricesInput>;

export const UnlockOilPricesInput = z.object({
  oil_type_id: z.string().uuid(),
  container: z.enum(["bulk", "gallon"]),
});
export type UnlockOilPricesInput = z.infer<typeof UnlockOilPricesInput>;

export const MergePartPackagePricesInput = z.object({
  id: z.string().uuid(),
  labor_selling_price: z.coerce.number().min(0, "Must be ≥ 0"),
  items: z.array(
    z.object({
      item_id: z.string().uuid(),
      new_unit_price: z.coerce.number().min(0, "Must be ≥ 0"),
    }),
  ),
});
export type MergePartPackagePricesInput = z.infer<typeof MergePartPackagePricesInput>;
