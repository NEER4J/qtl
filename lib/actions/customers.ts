"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireProfile } from "@/lib/auth/require";
import { fetchAllRowsParallel } from "@/lib/supabase/fetch-all";
import { daysFromTodayISO } from "@/lib/utils/tz";
import { wrapAction } from "@/lib/actions/_utils";
import {
  CreateCustomerInput,
  ListCustomersInput,
  MergeCustomersInput,
  MoveCustomerVehiclesInput,
  RenameCustomerInput,
  SearchCustomersInput,
  UpdateCustomerInput,
} from "@/lib/schemas/customers";
import type { Customer, SalesJob, Vehicle } from "@/lib/db/types";
import { getCustomerCreditBalance } from "@/lib/actions/customer-credit-ledger";
import { getCustomerVehicles } from "@/lib/actions/vehicles";
import { digitsOnly } from "@/lib/utils/phone";
import { orFilterValue } from "@/lib/utils/parts-search";
import {
  FREE_GREASE_DAYS,
  freeGreaseOffers,
  isFreeGreaseItem,
  type FreeGreaseJob,
  type FreeGreaseOffer,
} from "@/lib/utils/free-grease";
import { ISO_DATE_RE, addDaysISO, todayISO } from "@/lib/utils/tz";

// Live "this name already exists" check for the customer form. Matches on
// billing_name OR last_or_company (contains, case-insensitive).
export async function checkCustomerNameExists(input: {
  name: string;
  excludeId?: string | null;
}): Promise<{ matches: { id: string; billing_name: string | null; active: boolean }[] }> {
  const name = input.name.trim();
  if (name.length < 3) return { matches: [] };

  const supabase = await createClient();
  const term = `%${name.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  let query = supabase
    .from("customers")
    .select("id, billing_name, active")
    .or(`billing_name.ilike.${term},last_or_company.ilike.${term}`)
    .order("billing_name")
    .limit(5);
  if (input.excludeId) query = query.neq("id", input.excludeId);

  const { data, error } = await query;
  if (error) throw error;
  return {
    matches: (data ?? []) as { id: string; billing_name: string | null; active: boolean }[],
  };
}

// Pull only the fields we want to write — the rest come from defaults / triggers.
function customerWritablePayload(input: z.infer<typeof CreateCustomerInput>) {
  const billing_name = input.billing_name ?? input.last_or_company ?? null;

  return {
    code: input.code ?? null,
    salutation: input.salutation,
    last_or_company: input.last_or_company,
    billing_name,
    address_1: input.address_1,
    address_2: input.address_2,
    city: input.city,
    province: input.province,
    country: input.country,
    postal_code: input.postal_code,
    contact_no: input.contact_no,
    phone_home: input.phone_home,
    phone_cell: input.phone_cell,
    phone_business: input.phone_business,
    phone_business_ext: input.phone_business_ext,
    phone_fax: input.phone_fax,
    phone_alt_1: input.phone_alt_1,
    phone_alt_2: input.phone_alt_2,
    phone_notes: input.phone_notes ?? {},
    email: input.email,
    other_contact: input.other_contact,
    comments: input.comments,
    contact_method: input.contact_method,
    customer_type: input.customer_type,
    card_number: input.card_number,
    // The form always sent these, but they were never written (client
    // 2026-10-20: card expiry shows with card payments in Sales). The CVV is
    // deliberately still not stored — card rules forbid keeping it.
    card_expiry: input.card_expiry,
    mailing_address_1: input.mailing_address_1,
    mailing_address_2: input.mailing_address_2,
    mailing_city: input.mailing_city,
    mailing_province: input.mailing_province,
    mailing_country: input.mailing_country,
    mailing_postal_code: input.mailing_postal_code,
    default_pay_method: input.default_pay_method ?? null,
    cod_required: input.cod_required,
    labour_discount_pct: input.labour_discount_pct,
    parts_discount_pct: input.parts_discount_pct,
    late_payment_pct: input.late_payment_pct,
    late_payment_days: input.late_payment_days,
    calc_interest_from: input.calc_interest_from,
    special_hst_rate_pct: input.special_hst_rate_pct ?? null,
    pays_hst: input.pays_hst,
    free_oil_change_until: input.free_oil_change_until,
    notes: input.notes,
  };
}

// Item #29 — owner/manager grants a 30-day free oil-change offer.
export const grantFreeOilChange = wrapAction({
  schema: z.object({ customer_id: z.string().uuid() }),
  page: "customers",
  roles: ["owner", "co_owner", "manager"],
  handler: async (input, profile): Promise<Customer> => {
    const supabase = await createClient();
    const untilISO = daysFromTodayISO(30);

    const { data, error } = await supabase
      .from("customers")
      .update({ free_oil_change_until: untilISO, updated_by: profile.id })
      .eq("id", input.customer_id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePath("/customers");
    revalidatePath(`/customers/${input.customer_id}`);
    return data as Customer;
  },
});

// ----------------------------------------------------------------------------
// List — used by /customers page
// ----------------------------------------------------------------------------
/** A customer plus the plates actually on file for them. */
export interface CustomerListRow extends Customer {
  /**
   * Union of vehicles.license_plate and the legacy customers.license_plates
   * array. Neither is a superset of the other — see 0121 — so showing either
   * one alone would hide plates that are genuinely on file.
   */
  plates: string[];
  /** Plate -> vehicle id, for the plates that are vehicle rows (not legacy-only). */
  plateVehicleIds: Record<string, string>;
}

export interface ListCustomersResult {
  rows: CustomerListRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Cap on how many plate matches feed the customer lookup. These ids travel in
 * the query string, so an unbounded list would eventually produce a URL the
 * server rejects. 500 is far beyond any real plate search — a partial plate is
 * a specific thing to type — and the fallback if it were ever hit is that the
 * least-relevant plate matches are omitted, not that the search breaks.
 */
const PLATE_MATCH_CAP = 500;

type SupabaseServer = Awaited<ReturnType<typeof createClient>>;

type JoinedRow = Customer & {
  vehicles: { id: string; license_plate: string | null }[] | null;
};

// Plate search has to go through vehicles: that is where plates added from
// the vehicles page live, and they are absent from customers.license_plates.
// The other direction is covered by plates_text in the customer-query OR.
async function plateMatchIds(supabase: SupabaseServer, q: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("vehicles")
    .select("customer_id")
    // A VIN finds its customer too (client 2026-10-20). Quoted: a comma or
    // bracket in the search ("Smith, J.") would break the filter.
    .or(`license_plate.ilike.${orFilterValue(q)},vin.ilike.${orFilterValue(q)}`)
    .is("deactivated_at", null)
    .limit(PLATE_MATCH_CAP);
  if (error) throw error;
  return Array.from(
    new Set(
      ((data ?? []) as { customer_id: string | null }[])
        .map((r) => r.customer_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );
}

function buildCustomersQuery(
  supabase: SupabaseServer,
  opts: {
    q?: string;
    plateCustomerIds: string[];
    includePlatesText: boolean;
    from: number;
    to: number;
  },
) {
  let query = supabase
    .from("customers")
    // Embedding vehicles here rather than issuing a second round trip for
    // the page's plates — the database is far enough away that the extra hop
    // is worth avoiding. No `!inner`, so customers with no vehicles are
    // kept; the deactivated_at filter prunes the embedded rows only.
    .select("*, vehicles(id, license_plate)", { count: "exact" })
    .is("vehicles.deactivated_at", null)
    .order("billing_name")
    .range(opts.from, opts.to);

  if (opts.q) {
    const term = orFilterValue(opts.q);
    const ors = [
      `billing_name.ilike.${term}`,
      `last_or_company.ilike.${term}`,
      `email.ilike.${term}`,
    ];
    if (opts.includePlatesText) ors.push(`plates_text.ilike.${term}`);
    const phoneDigits = digitsOnly(opts.q);
    if (phoneDigits.length >= 3) ors.push(`phone_search.like.${orFilterValue(phoneDigits)}`);
    if (opts.plateCustomerIds.length > 0) ors.push(`id.in.(${opts.plateCustomerIds.join(",")})`);
    query = query.or(ors.join(","));
  }
  return query;
}

function mergePlates(data: unknown): CustomerListRow[] {
  return ((data ?? []) as JoinedRow[]).map((r) => {
    const { vehicles, ...rest } = r;
    const fromVehicles = (vehicles ?? [])
      .map((v) => v.license_plate)
      .filter((p): p is string => Boolean(p));
    const plates = Array.from(
      new Set([...fromVehicles, ...(rest.license_plates ?? [])]),
    ).sort();
    const plateVehicleIds: Record<string, string> = {};
    for (const v of vehicles ?? []) {
      if (v.license_plate && !plateVehicleIds[v.license_plate]) plateVehicleIds[v.license_plate] = v.id;
    }
    return { ...(rest as Customer), plates, plateVehicleIds };
  });
}

/**
 * Paged, server-side-filtered customer list.
 *
 * Replaces an unpaginated `select("*")` that shipped the whole table to the
 * browser and filtered it there. That was slow, and it was also silently
 * wrong: PostgREST caps a response at 1000 rows, so past customer number 1000
 * (alphabetically) a customer simply could not be found.
 *
 * Search covers the same fields the old in-browser filter did — name, email,
 * phone, plate — but against the whole table rather than the loaded page.
 */
export async function listCustomersPaged(
  raw: Partial<Record<string, string | number>> = {},
): Promise<ListCustomersResult> {
  const input = ListCustomersInput.parse(raw);
  const supabase = await createClient();

  const from = (input.page - 1) * input.pageSize;
  const to = from + input.pageSize - 1;

  const plateCustomerIds = input.q ? await plateMatchIds(supabase, input.q) : [];

  // plates_text is added by migration 0121. Code and migrations deploy
  // independently, so for the short window where the new build is live and the
  // migration has not landed yet, fall back to a query without it rather than
  // 500-ing the whole page. Plate search still works in that window via the
  // vehicles lookup above; only legacy array-only plates are missed.
  let { data, error, count } = await buildCustomersQuery(supabase, {
    q: input.q, plateCustomerIds, includePlatesText: true, from, to,
  });
  // 42703 = undefined_column.
  if (error?.code === "42703") {
    console.warn("[listCustomersPaged] plates_text missing — has migration 0121 run?");
    ({ data, error, count } = await buildCustomersQuery(supabase, {
      q: input.q, plateCustomerIds, includePlatesText: false, from, to,
    }));
  }
  if (error) throw error;

  return { rows: mergePlates(data), total: count ?? 0, page: input.page, pageSize: input.pageSize };
}

/**
 * Every customer matching the (optional) search, for CSV export. PostgREST
 * caps a single response at 1000 rows, so this pages through the table in
 * chunks — a plain select("*") would silently truncate the export.
 */
export async function listCustomersForExport(rawQ?: string): Promise<CustomerListRow[]> {
  const { q } = ListCustomersInput.parse({ q: rawQ || undefined });
  const supabase = await createClient();

  const plateCustomerIds = q ? await plateMatchIds(supabase, q) : [];

  const CHUNK = 1000;
  const all: CustomerListRow[] = [];
  let includePlatesText = true;
  for (let from = 0; ; from += CHUNK) {
    const opts = { q, plateCustomerIds, from, to: from + CHUNK - 1 };
    let { data, error } = await buildCustomersQuery(supabase, { ...opts, includePlatesText });
    if (error?.code === "42703") {
      console.warn("[listCustomersForExport] plates_text missing — has migration 0121 run?");
      includePlatesText = false;
      ({ data, error } = await buildCustomersQuery(supabase, { ...opts, includePlatesText }));
    }
    if (error) throw error;

    const rows = mergePlates(data);
    all.push(...rows);
    if (rows.length < CHUNK) break;
  }
  return all;
}

// ----------------------------------------------------------------------------
// Merge duplicates — see migration 0123 for exactly what moves vs is dropped.
// ----------------------------------------------------------------------------
export const mergeCustomers = wrapAction({
  schema: MergeCustomersInput,
  page: "customers",
  roles: ["owner", "co_owner"],
  handler: async ({ target_id, source_ids }): Promise<{ merged: number }> => {
    const supabase = await createClient();
    for (const source of source_ids) {
      const { error } = await supabase.rpc("merge_customers", {
        p_target: target_id,
        p_source: source,
      });
      if (error) throw error;
    }
    revalidatePath("/customers");
    return { merged: source_ids.length };
  },
});

// ----------------------------------------------------------------------------
// Deactivate / Reactivate
// ----------------------------------------------------------------------------
export const toggleCustomerActive = wrapAction({
  schema: z.object({ id: z.string().uuid(), active: z.boolean() }),
  page: "customers",
  roles: ["owner", "co_owner", "manager"],
  handler: async (input, profile): Promise<Customer> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("customers")
      .update({ active: input.active, updated_by: profile.id })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePath("/customers");
    return data as Customer;
  },
});

// ----------------------------------------------------------------------------
// Search — used by the customer combobox on sales/new
// Item #8: also matches against customers.phone_search (digits-only).
// ----------------------------------------------------------------------------
export const searchCustomers = wrapAction({
  schema: SearchCustomersInput,
  handler: async (input): Promise<Customer[]> => {
    const supabase = await createClient();

    // No query → just the first N customers by name (the open-the-combobox case).
    if (!input.q) {
      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .eq("active", true)
        .order("billing_name")
        .limit(input.limit);
      if (error) throw error;
      return (data ?? []) as Customer[];
    }

    const term = `%${input.q.replace(/[%_]/g, (m) => `\\${m}`)}%`;
    const phoneDigits = digitsOnly(input.q);

    // 1) Customer-side search: name + phone_search (denormalised digits-only
    //    column populated by trigger across every phone field).
    const customerOrs = [
      `billing_name.ilike.${term}`,
      `last_or_company.ilike.${term}`,
    ];
    if (phoneDigits.length >= 3) {
      customerOrs.push(`phone_search.like.%${phoneDigits}%`);
    }

    // 2) Vehicle-side plate lookup. Plates live on the vehicles table now; the
    //    legacy customers.license_plates array isn't the source of truth, so a
    //    partial plate match has to go through vehicles.
    const [customerRes, vehicleRes] = await Promise.all([
      supabase
        .from("customers")
        .select("*")
        .eq("active", true)
        .or(customerOrs.join(","))
        .order("billing_name")
        .limit(input.limit),
      supabase
        .from("vehicles")
        .select("customer_id")
        .or(`license_plate.ilike.${term},vin.ilike.${term}`)
        .is("deactivated_at", null)
        .limit(input.limit),
    ]);
    if (customerRes.error) throw customerRes.error;
    if (vehicleRes.error) throw vehicleRes.error;

    const out = new Map<string, Customer>();
    for (const c of (customerRes.data ?? []) as Customer[]) out.set(c.id, c);

    const plateCustomerIds = Array.from(
      new Set(
        ((vehicleRes.data ?? []) as { customer_id: string }[])
          .map((r) => r.customer_id)
          .filter((id) => id && !out.has(id)),
      ),
    );
    if (plateCustomerIds.length > 0) {
      const { data: extra, error: extraErr } = await supabase
        .from("customers")
        .select("*")
        .eq("active", true)
        .in("id", plateCustomerIds);
      if (extraErr) throw extraErr;
      for (const c of (extra ?? []) as Customer[]) out.set(c.id, c);
    }

    return Array.from(out.values())
      .sort((a, b) => (a.billing_name ?? "").localeCompare(b.billing_name ?? ""))
      .slice(0, input.limit);
  },
});

// ----------------------------------------------------------------------------
// Create
// ----------------------------------------------------------------------------
export const createCustomer = wrapAction({
  schema: CreateCustomerInput,
  page: ["customers", "sales"],
  roles: ["owner", "co_owner", "manager", "staff"],
  handler: async (input, profile): Promise<Customer> => {
    const supabase = await createClient();

    const plates = Array.from(
      new Set(
        input.license_plates
          .map((p) => p.trim().toUpperCase())
          .filter((p) => p.length > 0),
      ),
    );

    const payload = customerWritablePayload(input);

    // Item #25 — dedup on billing_name + any phone match before inserting.
    // If a candidate exists, return it instead of creating a duplicate row.
    // Match is case-insensitive on the name and digits-only on phones.
    const candidateName = (payload.billing_name ?? payload.last_or_company ?? "").trim();
    const phonesToMatch = [
      payload.contact_no,
      payload.phone_cell,
      payload.phone_home,
      payload.phone_business,
    ].filter((p): p is string => !!p && p.length === 10);

    if (candidateName && phonesToMatch.length > 0) {
      const { data: matches } = await supabase
        .from("customers")
        .select("*")
        .ilike("billing_name", candidateName)
        .eq("active", true);
      const hit = (matches as Customer[] | null ?? []).find((c) =>
        phonesToMatch.some(
          (p) =>
            p === c.contact_no ||
            p === c.phone_cell ||
            p === c.phone_home ||
            p === c.phone_business,
        ),
      );
      if (hit) {
        // Merge in any new license plates the caller passed.
        const merged = Array.from(new Set([...hit.license_plates, ...plates]));
        if (merged.length > hit.license_plates.length) {
          await supabase
            .from("customers")
            .update({ license_plates: merged, updated_by: profile.id })
            .eq("id", hit.id);
          hit.license_plates = merged;
        }
        revalidatePath("/customers");
        return hit;
      }
    }

    const { data, error } = await supabase
      .from("customers")
      .insert({
        ...payload,
        license_plates: plates,
        created_by: profile.id,
        updated_by: profile.id,
      })
      .select("*");
    if (error) throw error;
    // Avoid .single() on the insert read-back: if a policy/trigger ever hides
    // the just-inserted row, .single() throws the cryptic PGRST116 "cannot
    // coerce the result to a single JSON object" even though the row WAS
    // written. Take the first row and give a clear message otherwise.
    const row = (data ?? [])[0] as Customer | undefined;
    if (!row) {
      throw new Error(
        "The customer was saved, but the app could not read it back. Please refresh the page to confirm — do not re-enter them.",
      );
    }
    revalidatePath("/customers");
    return row;
  },
});

// ----------------------------------------------------------------------------
// Update
// ----------------------------------------------------------------------------
export const updateCustomer = wrapAction({
  schema: UpdateCustomerInput,
  page: "customers",
  roles: ["owner", "co_owner", "manager", "staff"],
  handler: async (input, profile): Promise<Customer> => {
    const supabase = await createClient();
    const plates = Array.from(
      new Set(
        input.license_plates
          .map((p) => p.trim().toUpperCase())
          .filter((p) => p.length > 0),
      ),
    );

    // The form never sends the free oil-change date — only grantFreeOilChange
    // sets it — so writing the parsed value (null) wiped the grant on save.
    const { free_oil_change_until: _foc, ...payload } = customerWritablePayload(input);
    void _foc;

    const { data, error } = await supabase
      .from("customers")
      .update({
        ...payload,
        license_plates: plates,
        updated_by: profile.id,
      })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidatePath("/customers");
    revalidatePath(`/customers/${input.id}`);
    return data as Customer;
  },
});

// ----------------------------------------------------------------------------
// Rename — a new customer record, linked to the old (0155)
//
// Old invoices, sales and history keep the name they were made with; the new
// record carries the new name from the next job on. rename_customer copies
// the customer, moves the chosen vehicles (and store credit) and retires the
// old record in one transaction; then the form's other edits land on the new
// record, so the old one stays exactly as it was.
// ----------------------------------------------------------------------------
export const renameCustomer = wrapAction({
  schema: RenameCustomerInput,
  page: "customers",
  roles: ["owner", "co_owner", "manager", "staff"],
  handler: async (input, profile): Promise<Customer> => {
    const supabase = await createClient();
    const newName = (input.billing_name ?? input.last_or_company ?? "").trim();

    const { data: newId, error: rpcErr } = await supabase.rpc("rename_customer", {
      p_customer: input.id,
      p_name: newName,
      p_vehicle_ids: input.vehicle_ids,
      p_move_credit: input.move_credit,
    });
    if (rpcErr) {
      if (rpcErr.code === "PGRST202" || rpcErr.code === "42883") {
        throw new Error("Renaming needs database migration 0155 — ask your admin to apply it.");
      }
      if (rpcErr.code === "23505") {
        throw new Error(`Another active customer is already called ${newName}. Merge or rename that one first.`);
      }
      throw rpcErr;
    }

    const plates = Array.from(
      new Set(input.license_plates.map((p) => p.trim().toUpperCase()).filter((p) => p.length > 0)),
    );
    // Same fields an edit writes, minus the code (the new record has its own)
    // and the free oil-change date (copied across by the rename).
    const { code: _code, free_oil_change_until: _foc, ...payload } = customerWritablePayload(input);
    void _code; void _foc;
    const { data, error } = await supabase
      .from("customers")
      .update({ ...payload, license_plates: plates, updated_by: profile.id })
      .eq("id", newId as string)
      .select("*")
      .single();
    if (error) throw error;

    revalidatePath("/customers");
    revalidatePath(`/customers/${input.id}`);
    revalidatePath(`/customers/${newId}`);
    return data as Customer;
  },
});

// Vehicles left on the old record after a rename can follow later.
export const moveCustomerVehicles = wrapAction({
  schema: MoveCustomerVehiclesInput,
  page: "customers",
  roles: ["owner", "co_owner", "manager", "staff"],
  handler: async (input, profile): Promise<{ moved: number }> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("vehicles")
      .update({ customer_id: input.to_customer_id, updated_by: profile.id })
      .eq("customer_id", input.from_customer_id)
      .in("id", input.vehicle_ids)
      .select("id");
    if (error) throw error;
    revalidatePath(`/customers/${input.from_customer_id}`);
    revalidatePath(`/customers/${input.to_customer_id}`);
    return { moved: data?.length ?? 0 };
  },
});

export interface CustomerRenameLinks {
  /** The record this customer replaced (its old name). */
  renamedFrom: { id: string; name: string } | null;
  /** The record that replaced this customer (its new name). */
  renamedTo: { id: string; name: string } | null;
}

/** Both ends of a rename, for the customer page. */
export async function getCustomerRenameLinks(customer: Customer): Promise<CustomerRenameLinks> {
  const supabase = await createClient();
  type Row = { id: string; billing_name: string | null; last_or_company: string | null };
  const nameOf = (c: Row) => c.billing_name ?? c.last_or_company ?? "(no name)";
  const [from, to] = await Promise.all([
    customer.renamed_from_id
      ? supabase
          .from("customers")
          .select("id, billing_name, last_or_company")
          .eq("id", customer.renamed_from_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("customers")
      .select("id, billing_name, last_or_company")
      .eq("renamed_from_id", customer.id)
      .limit(1)
      .maybeSingle(),
  ]);
  // Before 0155 there is no renamed_from_id column: no links, not an error.
  const fromRow = from.error ? null : (from.data as Row | null);
  const toRow = to.error ? null : (to.data as Row | null);
  return {
    renamedFrom: fromRow ? { id: fromRow.id, name: nameOf(fromRow) } : null,
    renamedTo: toRow ? { id: toRow.id, name: nameOf(toRow) } : null,
  };
}

// ----------------------------------------------------------------------------
// Outstanding for a given customer (used by the previous-pending alert
// on sales/new). Sums outstanding across all their active jobs.
// ----------------------------------------------------------------------------
export interface CustomerOutstanding {
  customer_id: string;
  invoice_count: number;
  outstanding_total: number;
  recent: Array<{
    id: string;
    invoice_no: string;
    job_date: string;
    total: number;
    outstanding: number;
  }>;
}

export async function getCustomerOutstanding(
  customerId: string,
): Promise<CustomerOutstanding> {
  const supabase = await createClient();
  // Every open invoice, not just the five listed: the count and total are
  // shown as the customer's whole balance. Shop-wide there are ~140 open.
  const { data, error } = await supabase
    .from("sales_jobs")
    .select("id, invoice_no, job_date, total, outstanding, payment_status")
    .eq("customer_id", customerId)
    .in("payment_status", ["outstanding", "partial"])
    .is("deactivated_at", null)
    .order("job_date", { ascending: false });
  if (error) throw error;

  const rows = (data ?? []) as Array<{
    id: string;
    invoice_no: string;
    job_date: string;
    total: number;
    outstanding: number;
  }>;

  return {
    customer_id: customerId,
    invoice_count: rows.length,
    outstanding_total: rows.reduce((sum, r) => sum + Number(r.outstanding ?? 0), 0),
    recent: rows.slice(0, 5),
  };
}

// ----------------------------------------------------------------------------
// Everything the sales form loads for a picked customer, in one action.
// Server actions run one at a time per tab, so the four separate calls it used
// to make (vehicles, credit balance, invoice refs, outstanding) queued behind
// each other, about one round trip each, and held up any picker opened next.
// ----------------------------------------------------------------------------
export interface CustomerSaleContext {
  customer: Customer | null;
  vehicles: Vehicle[];
  creditBalance: number;
  invoiceRefs: Pick<SalesJob, "id" | "invoice_no" | "job_date">[];
  outstanding: CustomerOutstanding;
  /** Open free grease by vehicle id (lib/utils/free-grease.ts). */
  freeGreaseOffers: Record<string, FreeGreaseOffer>;
}

export async function getCustomerSaleContext(
  customerId: string,
  /** The job being edited: its own ledger rows don't count as credit. */
  excludeJobId?: string,
  /** That job's date: its offers are the ones open on that day. */
  asOf?: string,
): Promise<CustomerSaleContext> {
  const supabase = await createClient();
  const vehiclesPromise = getCustomerVehicles(customerId);
  const [customer, vehicles, creditBalance, invoiceRefs, outstanding, freeGreaseOffers] =
    await Promise.all([
      getCustomer(customerId),
      vehiclesPromise,
      getCustomerCreditBalance(supabase, customerId, excludeJobId),
      listCustomerInvoiceRefs(customerId, 30),
      getCustomerOutstanding(customerId),
      vehiclesPromise.then((vs) => listFreeGreaseOffers(vs.map((v) => v.id), excludeJobId, asOf)),
    ]);
  return { customer, vehicles, creditBalance, invoiceRefs, outstanding, freeGreaseOffers };
}

const FREE_GREASE_ID_BATCH = 150;

/**
 * The open free grease of each of these vehicles: an oil change in the last 30
 * days with no free grease given since (lib/utils/free-grease.ts). By vehicle,
 * not customer, so a truck moved to a renamed customer keeps its history. The
 * job being edited doesn't count, and `asOf` (its date) replaces today.
 *
 * Read past row security: an oil change or a free grease at another shop still
 * counts, and a shop's staff can't see that shop's jobs. Only the vehicle ids
 * and the two dates leave here.
 */
export async function listFreeGreaseOffers(
  vehicleIds: string[],
  excludeJobId?: string,
  asOf?: string,
): Promise<Record<string, FreeGreaseOffer>> {
  if (vehicleIds.length === 0) return {};
  await requireProfile();
  const day = asOf && ISO_DATE_RE.test(asOf) ? asOf : todayISO();
  const admin = createAdminClient();

  type JobRow = {
    vehicle_id: string;
    job_date: string;
    service_types: { code: string } | { code: string }[] | null;
    sales_job_items: { description: string | null; package_label: string | null }[] | null;
  };
  const batches: string[][] = [];
  // Batches keep the id list inside the URL for a large fleet.
  for (let i = 0; i < vehicleIds.length; i += FREE_GREASE_ID_BATCH) {
    batches.push(vehicleIds.slice(i, i + FREE_GREASE_ID_BATCH));
  }
  const results = await Promise.all(
    batches.map((ids) => {
      let query = admin
        .from("sales_jobs")
        .select(
          "vehicle_id, job_date, service_types:service_type_id(code), sales_job_items(description, package_label)",
        )
        .in("vehicle_id", ids)
        .gte("job_date", addDaysISO(day, -FREE_GREASE_DAYS))
        .is("deactivated_at", null);
      if (excludeJobId) query = query.neq("id", excludeJobId);
      return query;
    }),
  );
  const jobs: FreeGreaseJob[] = [];
  for (const { data, error } of results) {
    if (error) throw error;
    for (const r of (data ?? []) as unknown as JobRow[]) {
      const code = (Array.isArray(r.service_types) ? r.service_types[0] : r.service_types)?.code;
      jobs.push({
        vehicle_id: r.vehicle_id,
        job_date: r.job_date,
        is_oil_change: code === "OC",
        gave_free_grease: code === "FG" || (r.sales_job_items ?? []).some(isFreeGreaseItem),
      });
    }
  }
  return freeGreaseOffers(jobs, day);
}

// ----------------------------------------------------------------------------
// Single customer fetch (for /customers/[id])
// ----------------------------------------------------------------------------
export async function getCustomer(id: string): Promise<Customer | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("customers")
    .select("*")
    .eq("id", id)
    .single();
  if (error) return null;
  return data as Customer;
}

// Sales history for a given customer
export async function getCustomerSalesHistory(
  customerId: string,
  limit = 50,
): Promise<SalesJob[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sales_jobs")
    .select("*")
    .eq("customer_id", customerId)
    .is("deactivated_at", null)
    .order("job_date", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as SalesJob[];
}

/**
 * Lifetime totals for the customer page tiles, over EVERY job — they were
 * summed from the 50-row history above, so a fleet's "Total spent" and
 * "Outstanding" stopped at its last 50 invoices (client 2026-10-20). Paged:
 * PostgREST has no aggregates enabled here and caps a read at 1,000 rows.
 * Outstanding counts what is owed only; a return's negative balance is store
 * credit, shown in its own tile.
 */
export async function getCustomerJobTotals(
  customerId: string,
): Promise<{ job_count: number; total_spent: number; outstanding: number }> {
  const supabase = await createClient();
  const rows = await fetchAllRowsParallel<{ total: number; outstanding: number }>((from, to, count) =>
    supabase
      .from("sales_jobs")
      .select("id, total, outstanding", { count })
      .eq("customer_id", customerId)
      .is("deactivated_at", null)
      .order("id")
      .range(from, to),
  );
  let spent = 0;
  let owing = 0;
  for (const r of rows) {
    spent += Math.round(Number(r.total) * 100);
    if (Number(r.outstanding) > 0) owing += Math.round(Number(r.outstanding) * 100);
  }
  return { job_count: rows.length, total_spent: spent / 100, outstanding: owing / 100 };
}

/** Slim invoice references for the sales form's "credit from invoice" list —
 *  the three columns it shows, instead of every column of 30 jobs. */
export async function listCustomerInvoiceRefs(
  customerId: string,
  limit = 30,
): Promise<Pick<SalesJob, "id" | "invoice_no" | "job_date">[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sales_jobs")
    .select("id, invoice_no, job_date")
    .eq("customer_id", customerId)
    .is("deactivated_at", null)
    .order("job_date", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as Pick<SalesJob, "id" | "invoice_no" | "job_date">[];
}

// Free-grease eligibility helper has moved to lib/utils/free-grease.ts so it
// can be imported by client components (this file is "use server").
// Re-export removed deliberately — import from "@/lib/utils/free-grease".
