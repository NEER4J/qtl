// Hand-rolled placeholder. Replace with:
//   supabase gen types typescript --local > lib/db/types.ts
// once `supabase start` has applied the migrations.

import type { CostBucket } from "@/lib/utils/cost-bucket";

export type UserRole = 'owner' | 'co_owner' | 'manager' | 'supervisor' | 'accountant' | 'staff' | 'technician' | 'employee' | 'portal_customer';

export type PaymentMode =
  | 'visa'
  | 'mastercard'
  | 'debit'
  | 'cash'
  | 'cheque'
  | 'etransfer'
  | 'oc'
  | 'credit_card';

export type PaymentStatus = 'paid' | 'partial' | 'outstanding';
export type ServiceCode = 'OC' | 'PG' | 'FG' | 'MISC';
export type AuditAction =
  | 'insert'
  | 'update'
  | 'delete'
  | 'deactivate'
  | 'reactivate'
  | 'login'
  | 'export';

export interface Location {
  id: string;
  code: string;
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  /** Business name printed on this location's invoices. Falls back to `name`. */
  invoice_name: string | null;
  /** Legal company name, printed as the employer on pay stubs (0176). Falls
   *  back to `invoice_name`. Missing before that migration. */
  legal_name?: string | null;
  /** Fax number printed on this location's invoices. */
  fax: string | null;
  /** HST/GST registration number printed on this location's invoices. */
  hst_number: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Profile {
  id: string;
  email: string;
  username: string | null;
  full_name: string;
  role: UserRole;
  location_id: string | null;
  can_enter_expenses: boolean;
  active: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  /** NULL = use the role's default page allowlist (see lib/permissions/registry.ts). */
  allowed_pages: string[] | null;
  /** Map of pageKey -> list of columnKeys the user should NOT see. Missing pageKey = show all columns for that page. */
  hidden_columns: Record<string, string[]>;
  /** NULL = use the role's default action allowlist (see ACTION_REGISTRY in lib/permissions/registry.ts). */
  allowed_actions: string[] | null;
  /** When true, this manager/staff/employee can act on rows at any location (like owner/accountant). */
  cross_location: boolean;
  /**
   * Explicit multi-location grant (migration 0137). NULL = not in "Multiple"
   * mode. Read it through lib/auth/locations.ts rather than directly — the
   * three modes (all / single / multiple) are derived from cross_location +
   * location_ids + location_id together.
   */
  location_ids: string[] | null;
}

export interface ServiceType {
  id: string;
  code: ServiceCode;
  name: string;
  sort_order: number;
  active: boolean;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  sort_order: number;
  active: boolean;
}

export interface ExpenseSubcategory {
  id: string;
  category_id: string;
  name: string;
  sort_order: number;
  active: boolean;
}

export type CustomerStatus = 'new' | 'regular' | 'old';
export type ContactMethod = 'mail' | 'email' | 'phone' | 'sms';

export interface Customer {
  id: string;
  code: string | null;
  // legacy single field — derivable from first_name + last_or_company
  billing_name: string | null;
  // CARS-style name parts
  salutation: string | null;
  first_name: string | null;
  last_or_company: string | null;
  // billing address
  address_1: string | null;
  address_2: string | null;
  city: string | null;
  province: string | null;
  country: string;
  postal_code: string | null;
  // mailing address (separate column; UI offers "same as billing" copy)
  mailing_address_1: string | null;
  mailing_address_2: string | null;
  mailing_city: string | null;
  mailing_province: string | null;
  mailing_country: string;
  mailing_postal_code: string | null;
  // phones
  contact_no: string | null;
  phone_home: string | null;
  phone_cell: string | null;
  phone_business: string | null;
  phone_business_ext: string | null;
  phone_fax: string | null;
  phone_alt_1: string | null;
  phone_alt_2: string | null;
  phone_notes: Record<string, string>;
  phone_search: string;
  // contact / classification
  email: string | null;
  other_contact: string | null;
  comments: string | null;
  contact_method: ContactMethod | null;
  /** 'fleet' | 'single' | null. Free-text in earlier versions; constrained by CHECK in migration 0061. */
  customer_type: "fleet" | "single" | null;
  status: CustomerStatus;
  // item #23 — carrier/customer-level card details
  card_number: string | null;
  card_expiry: string | null;
  /** WARNING: PCI-DSS prohibits CVV storage; kept by explicit client request (2026-05-22). */
  card_cvv: string | null;
  // billing options
  default_pay_method: PaymentMode | null;
  cod_required: boolean;
  labour_discount_pct: number;
  parts_discount_pct: number;
  late_payment_pct: number;
  late_payment_days: number;
  calc_interest_from: string | null;
  special_hst_rate_pct: number | null;
  pays_hst: boolean;
  // free grease
  free_grease_until: string | null;
  free_grease_overridden_at: string | null;
  free_grease_override_note: string | null;
  // item #29 — 30-day free oil-change offer (same pattern as free grease)
  free_oil_change_until: string | null;
  // legacy / context
  license_plates: string[];
  home_location_id: string | null;
  notes: string | null;
  active: boolean;
  /** The record this one replaced when the customer was renamed (0155). */
  renamed_from_id?: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface Vehicle {
  id: string;
  customer_id: string;
  license_plate: string;
  vin: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
  engine_size: string | null;
  engine_serial: string | null;
  unit_number: string | null;
  /** Dump trucks get a flat surcharge on sales jobs (app_settings.dump_truck_surcharge). */
  is_dump_truck: boolean;
  cab_card_number: string | null;
  drive_clean_date: string | null;
  colour: string | null;
  expiry_date: string | null;
  license_renewal_date: string | null;
  follow_up_date: string | null;
  mileage: number | null;
  last_contacted_at: string | null;
  carrier_name: string | null;
  comments: string | null;
  printed_comments: string | null;
  vehicle_comments: string | null;
  deactivated_at: string | null;
  deactivated_by: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface VendorLocation {
  id: string;
  vendor_id: string;
  location_id: string;
  account_no: string | null;
  account_type: string | null;
  contact_no: string | null;
  email: string | null;
  sales_rep_name: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

/** One of possibly several accounts a vendor has at a given location. */
export interface VendorLocationAccount {
  id: string;
  vendor_id: string;
  location_id: string;
  label: string | null;
  account_no: string | null;
  account_type: string | null;
  is_default: boolean;
  deactivated_at: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface Vendor {
  id: string;
  code: string | null;
  name: string;
  contact_no: string | null;
  email: string | null;
  account_no: string | null;
  account_type: string | null;
  category_id: string | null;
  notes: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

// Item #24a — vendor ↔ part many-to-many with per-vendor cost.
export interface VendorPart {
  id: string;
  vendor_id: string;
  part_id: string;
  vendor_part_number: string | null;
  cost: number;
  is_preferred: boolean;
  notes: string | null;
  deactivated_at: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface VendorPartRow extends VendorPart {
  part: Pick<Part, "id" | "brand" | "part_number" | "description" | "cost" | "list_price"> | null;
  vendor: Pick<Vendor, "id" | "name" | "code"> | null;
}

// Item #24c — vendor purchase invoices.
export interface VendorInvoice {
  id: string;
  vendor_id: string;
  location_id: string;
  invoice_no: string | null;
  invoice_date: string;
  sub_total: number;
  hst: number;
  total: number;
  paid_amount: number;
  balance: number;
  payment_status: PaymentStatus;
  notes: string | null;
  deactivated_at: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface VendorInvoiceItem {
  id: string;
  invoice_id: string;
  vendor_part_id: string | null;
  description: string | null;
  quantity: number;
  unit_cost: number;
  line_total: number;
  position: number;
  created_at: string;
}

/** Curated roster of names that appear in the Upper tech / Lower tech /
 *  Advisor dropdowns on a sales job. These are NOT login users — see
 *  migration 0065. */
export interface Technician {
  id: string;
  name: string;
  role: string | null;
  /** Home location FK. NULL = show in every location's advisor picker. */
  location_id: string | null;
  /** Joined location name (filled by the action layer where needed). */
  location_name?: string | null;
  active: boolean;
  deactivated_at: string | null;
  deactivated_by: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface SalesJob {
  id: string;
  location_id: string;
  job_date: string;
  bay_no: number | null;
  upper_tech: string | null;
  lower_tech: string | null;
  invoice_no: string;
  customer_id: string | null;
  billing_name: string;
  billing_address: string | null;
  business_phone: string | null;
  alt_phone: string | null;
  customer_order_no: string | null;
  unit_no: string | null;
  vehicle_year: number | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vin: string | null;
  engine_size: string | null;
  license_plate: string | null;
  contact_no: string | null;
  email: string | null;
  odometer: number | null;
  service_type_id: string;
  carrier_name: string | null;
  // Time-of-day (HH:mm:ss) — 0054 reverted these from timestamptz back to
  // an explicit two-field model. duration_minutes is generated from the pair.
  start_time: string | null;
  end_time: string | null;
  duration_minutes: number | null;
  vehicle_id: string | null;
  advisor_name: string | null;
  free_grease_applied: boolean;
  free_grease_override_reason: string | null;
  /** Dump-truck surcharge was applied; the $ amount is baked into sub_total. */
  is_dump_truck: boolean;
  /** Snapshot of the surcharge baked into sub_total (0 when not applied). */
  dump_truck_surcharge: number;
  /** Staff took over the automatic volume tier premium / grease-only fee
   *  (edited or removed it), so the form no longer manages it (0149).
   *  Absent before that migration. */
  oil_tier_premium_waived?: boolean;
  grease_only_fee_waived?: boolean;
  mhsw_parts_waived?: boolean;
  mhsw_oil_waived?: boolean;
  comments: string | null;
  sub_total: number;
  hst: number;
  total: number;
  paid_amount: number;
  /** Store credit from the customer account applied to this invoice. */
  credit_applied: number;
  /** Optional link to the original invoice when this job includes a return. */
  credited_from_job_id: string | null;
  outstanding: number;
  payment_mode: PaymentMode | null;
  payment_status: PaymentStatus;
  engine_type_id: string | null;
  /** Filter option the oil change was sold with; absent before migration 0150. */
  engine_option_id?: string | null;
  oil_type_id: string | null;
  oil_container: 'bulk' | 'gallon' | null;
  auto_priced_at: string | null;
  /** True when stock was knowingly sold past on-hand; inventory may go negative. */
  stock_override: boolean;
  batch_id: string | null;
  deactivated_at: string | null;
  deactivated_by: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface SalesJobItem {
  id: string;
  sales_job_id: string;
  part_id: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  /** Per-unit Sell MHSW for the linked part, already included in unit_price.
   *  Snapshot at insert time so historical invoices stay stable. 0 for
   *  non-part / labour / package-collapsed lines. */
  mhsw_unit: number;
  /** Whether this line contributes to the HST taxable subtotal. Snapshot at
   *  insert time so historical invoices stay stable when a part's taxability
   *  is later toggled. */
  is_taxable: boolean;
  position: number;
  /** Snapshot of the package name this line was expanded from. */
  package_label: string | null;
  /** Groups all lines expanded from one package instance so they collapse to a
   *  single display line. NULL for standalone lines and pre-0068 rows. */
  package_group: string | null;
  /** Oil type this line came from (package oil item) — for overlap detection. */
  oil_type_id: string | null;
  /** Trans & Diff service this line came from — for overlap detection. */
  transmission_service_id: string | null;
  /** When set, this is a merged duplicate billed at $0; value is the waived unit price. */
  merged_unit_price: number | null;
  /** True when the customer brought the part themselves; line_total forced to 0. */
  is_customer_supplied: boolean;
  /** bulk / retail (qty in litres, retail from 0170) or gallon (qty in jugs)
   *  for a standalone oil line. NULL = saved before 0149, treated as litres. */
  oil_container?: OilSellOption | null;
  /** A line the sales form adds itself (0149). */
  auto_fee?: "oil_tier_premium" | "grease_only_fee" | "mhsw_parts" | "mhsw_oil" | null;
  /** Oil beyond the engine's capacity, at the retail rate (0157). */
  is_extra_oil?: boolean;
  created_at: string;
  created_by: string | null;
}

export interface Expense {
  id: string;
  location_id: string;
  expense_date: string;
  category_id: string;
  subcategory_id: string | null;
  vendor_id: string | null;
  vendor_name_snapshot: string | null;
  invoice_no: string | null;
  account_type: string | null;
  account_number: string | null;
  contact_no: string | null;
  email: string | null;
  sub_total: number;
  hst: number;
  total: number;
  paid_amount: number;
  balance: number;
  payment_date: string | null;
  payment_mode: PaymentMode | null;
  transaction_id: string | null;
  payment_status: PaymentStatus;
  notes: string | null;
  batch_id: string | null;
  deactivated_at: string | null;
  deactivated_by: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

// Item #24 — parts billed on a given expense.
export interface ExpenseItem {
  id: string;
  expense_id: string;
  part_id: string | null;
  vendor_part_id: string | null;
  /** Set when this line is an oil purchase — mutually exclusive with part_id. */
  oil_type_id: string | null;
  oil_container: 'bulk' | 'gallon' | null;
  description: string;
  quantity: number;
  unit_cost: number;
  line_total: number;
  /** MHSW the vendor charged per unit on this line (0166) — kept apart from
   *  unit_cost, like HST. Absent before migration 0166. */
  mhsw_unit?: number | null;
  position: number;
  /** Snapshot of the part's last buying price at the moment this row was
   *  picked from the catalog. Null when the part had no prior history or the
   *  row predates the snapshot column (0056). */
  last_buying_price_snapshot: number | null;
  created_at: string;
  created_by: string | null;
}

export interface AppSettings {
  id: 1;
  company_name: string;
  hst_rate: number;
  fiscal_year_start_month: number;
  pay_week_start: number;
  currency: string;
  invoice_format: 'manual' | 'auto';
  min_margin_alert_pct: number;
  /** Flat $ added to "With service" filter price to produce the "Over counter" sell price. */
  counter_premium: number;
  /** Flat $ charged when the customer brings their own filter — labour only. */
  customer_supplies_labour: number;
  /** Fraction of gross wages accrued as vacation pay (e.g. 0.04 = 4%). */
  vacation_pay_rate: number;
  /** WSIB premium rate applied against insurable earnings (employer only). */
  wsib_rate: number;
  /** Effective date shown on the Print List header. */
  price_list_effective_date: string | null;
  /** Flat $ added to a sales job's sub total when the vehicle is a dump truck. */
  dump_truck_surcharge: number;
  /** Extra charge on a grease-only sales job; 0 = off (0149, absent before it). */
  grease_only_fee?: number;
  /** MHSW per litre of bulk oil on a sales job (0169). */
  mhsw_oil_per_litre?: number;
  /** Master switch for the IP lock (Settings → IP Access). */
  ip_lock_enabled: boolean;
  updated_at: string;
}

/**
 * One approved network for the IP lock. `network` is a Postgres `cidr`, so a
 * single machine is stored as /32 (or /128 for IPv6) and a whole office as
 * e.g. 203.0.113.0/24.
 */
export interface IpAllowlistEntry {
  id: string;
  label: string;
  network: string;
  location_id: string | null;
  note: string | null;
  active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface IpAllowlistEntryWithLocation extends IpAllowlistEntry {
  location: { name: string } | null;
}

// ============================================================================
// Phase 2 — Payroll
// ============================================================================

export type PayrollType = 'employee' | 'management';
export type PayrollWeekStatus = 'draft' | 'approved' | 'paid';
export type StatutoryRateType =
  | 'ei_employee'
  | 'ei_employer_multiplier'
  | 'cpp_employee'
  | 'cpp2_employee';

export interface Employee {
  id: string;
  code: string | null;
  full_name: string;
  sin_last4: string | null;
  hire_date: string | null;
  termination_date: string | null;
  payroll_type: PayrollType;
  default_hourly_rate: number;
  location_id: string | null;
  profile_id: string | null;
  notes: string | null;
  // Payroll defaults (0135) — seed the switches on a NEW payroll entry. Turning
  // one off here does not change entries already saved.
  apply_ei: boolean;
  apply_cpp: boolean;
  apply_cpp2: boolean;
  apply_income_tax: boolean;
  apply_vacation: boolean;
  apply_wsib: boolean;
  // Vacation override + pay defaults (0158, client 2026-10-20). Absent until
  // that migration runs; null = no default. vacation_pay_rate is a fraction
  // (0.06 = 6%), null = the shop rate in app_settings.
  vacation_pay_rate?: number | null;
  default_hours?: number | null;
  default_overtime_hours?: number | null;
  default_bonus?: number | null;
  default_phone_allowance?: number | null;
  default_misc_extra?: number | null;
  default_income_tax?: number | null;
  default_benefit_employee_deduction?: number | null;
  default_benefit_employer_contribution?: number | null;
  active: boolean;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface StatutoryRate {
  id: string;
  year: number;
  type: StatutoryRateType;
  rate: number;
  annual_max_insurable: number | null;
  annual_max_pensionable: number | null;
  annual_max_pensionable2: number | null;
  basic_exemption: number | null;
  created_at: string;
  updated_at: string;
}

export interface Promotion {
  id: string;
  name: string;
  discount_type: "percent" | "fixed";
  discount_value: number;
  /** When false (default) the discount line is HST-exempt (applies after tax). */
  is_taxable: boolean;
  active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface PayrollWeek {
  id: string;
  location_id: string;
  week_start: string;
  week_end: string;
  /** 1 = weekly (Sun–Sat), 2 = bi-weekly. */
  period_weeks: number;
  status: PayrollWeekStatus;
  /** Default pay date for everyone on the week (0158); an entry's own
   *  pay_date wins. Absent before that migration. */
  pay_date?: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface PayrollEntry {
  id: string;
  payroll_week_id: string;
  employee_id: string;
  hours: number;
  rate: number;
  gross_wages: number;
  // Overtime — separate so OT cost can be analysed on its own.
  overtime_hours: number;
  overtime_rate: number;
  overtime_wages: number;
  // Stat holiday + vacation accrual. holiday_pay is DERIVED (0136):
  // holiday_hours × holiday_rate, computed on save like gross/overtime wages.
  holiday_hours: number;
  holiday_rate: number;
  holiday_pay: number;
  vacation_pay: number;
  /** Vacation rate (fraction) vacation_pay was worked out at (0158). Null on
   *  older entries; absent before that migration. */
  vacation_rate?: number | null;
  bonus: number;
  misc_extra: number;
  /** Phone allowance (0158) — taxable and insurable, counts in gross and net
   *  but not the vacation base. Absent before that migration: read as 0. */
  phone_allowance?: number;
  insurable_earnings: number;
  // Employee statutory deductions
  ei_employee: number;
  cpp_employee: number;
  cpp_employee2: number;
  income_tax: number;
  // Employer statutory remittances
  ei_employer: number;
  cpp_employer: number;
  cpp_employer2: number;
  wsib_employer: number;
  benefit_employee_deduction: number;
  benefit_employer_contribution: number;
  // Which statutory items apply to THIS pay period (0135). A false flag zeroes
  // both the employee and the matching employer amount above.
  apply_ei: boolean;
  apply_cpp: boolean;
  apply_cpp2: boolean;
  apply_income_tax: boolean;
  apply_vacation: boolean;
  apply_wsib: boolean;
  cheque_amount: number;
  /** Cheque number and date paid (0152). Absent before that migration. */
  cheque_no?: string | null;
  pay_date?: string | null;
  cash_total: number;
  net_pay: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface PayrollCashDaily {
  id: string;
  payroll_entry_id: string;
  day: string;
  amount: number;
  notes: string | null;
  created_at: string;
  created_by: string | null;
}

export interface PayrollPayment {
  id: string;
  payroll_week_id: string;
  employee_id: string;
  paid_on: string;
  amount: number;
  mode: PaymentMode;
  transaction_id: string | null;
  notes: string | null;
  created_at: string;
  created_by: string | null;
  /** Edit tracking (0158). Absent before that migration. */
  updated_at?: string;
  updated_by?: string | null;
}

// ============================================================================
// Phase 2 — Audit log (for UI)
// ============================================================================

export interface AuditLogRow {
  id: number;
  actor_id: string | null;
  actor_role: string | null;
  location_id: string | null;
  table_name: string;
  record_id: string;
  action: AuditAction;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  diff: Record<string, unknown> | null;
  ip_address: string | null;
  user_agent: string | null;
  at: string;
}

// ============================================================================
// Phase 4 — Customer portal
// ============================================================================

/** Signed store-credit movement — positive = issued, negative = applied. */
export interface CustomerCreditLedgerEntry {
  id: string;
  customer_id: string;
  sales_job_id: string | null;
  amount: number;
  notes: string | null;
  created_at: string;
  created_by: string | null;
}

export interface CustomerPortalAccess {
  id: string;
  profile_id: string;
  customer_id: string;
  created_at: string;
  created_by: string | null;
}

// ============================================================================
// Phase 4 — Recurring expenses
// ============================================================================

export type RecurringFrequency = 'monthly' | 'weekly' | 'annual';

export interface RecurringExpense {
  id: string;
  location_id: string;
  category_id: string;
  subcategory_id: string | null;
  vendor_id: string | null;
  description: string | null;
  amount: number;
  hst_rate: number;
  frequency: RecurringFrequency;
  day_of_month: number | null;
  day_of_week: number | null;
  start_date: string;
  end_date: string | null;
  active: boolean;
  last_generated_on: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

// ============================================================================
// Phase 4 — Product & Pricing
// ============================================================================

/**
 * A named base price shared by several oil grades (migration 0133).
 *
 * Replaces the single `is_base` grade for the purpose of pricing an oil line:
 * every oil in a group is charged the group's rate. A NULL rate means "not
 * set" and falls back to the old single-base behaviour — see oilLineRate.
 */
export type OilGroupPricingMode = "manual" | "highest_cost";

export interface OilGroup {
  id: string;
  name: string;
  /** Charged per LITRE for a bulk line. NULL = not set, fall back. */
  bulk_price_per_litre: number | null;
  /** Charged per CONTAINER for a gallon line. NULL = not set, fall back.
   *  Manual mode only — ignored while pricing_mode is 'highest_cost'. */
  gallon_price_per_container: number | null;
  /** 'highest_cost' derives the prices from the group's most expensive active
   *  oil (migration 0145); absent before that migration = 'manual'. */
  pricing_mode?: OilGroupPricingMode;
  /** highest_cost mode: highest member gallon cost PER LITRE. A gallon line
   *  charges this × the oil's own litres_per_gallon. NULL = not set, fall back. */
  gallon_price_per_litre?: number | null;
  /** Price per litre for oil sold beyond an engine's capacity (0157). NULL =
   *  not set: extra oil stays at the group rate. Absent before 0157. */
  retail_price_per_litre?: number | null;
  active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface OilType {
  id: string;
  code: string;
  name: string;
  is_base: boolean;
  /** Oil group whose base price this grade is charged at on sales lines.
   *  NULL (or absent, before migration 0133) = fall back to the is_base grade. */
  oil_group_id: string | null;
  bulk_cost_per_litre: number;
  gallon_cost_per_litre: number;
  /** Litres per gallon container for this specific oil. Imperial = 4.546,
   *  US = 3.785, metric = 4.000. */
  litres_per_gallon: number;
  /** Item #21 — gallon oil sales attract HST when true. */
  is_taxable: boolean;
  /** When true, this grade is an engine oil and shows in the Oil-change grid.
   *  Coolants / trans / diff fluids are false. */
  is_engine_oil: boolean;
  /**
   * The three ways the oil is sold (0170): each has its own part number,
   * price and MHSW. A NULL price falls back to the oil group's. All absent
   * before 0170.
   */
  bulk_part_number?: string | null;
  gallon_part_number?: string | null;
  retail_part_number?: string | null;
  bulk_price_per_litre?: number | null;
  gallon_price_per_jug?: number | null;
  retail_price_per_litre?: number | null;
  mhsw_bulk_per_litre?: number;
  mhsw_gallon_per_jug?: number;
  mhsw_retail_per_litre?: number;
  /** MHSW we pay when buying it (0171): fills the expense line's MHSW box. */
  mhsw_buy_per_litre?: number;
  mhsw_buy_per_jug?: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

/** How an oil line is sold (0170): bulk and retail in litres, gallon in jugs. */
export type OilSellOption = "bulk" | "gallon" | "retail";

export type UnitOfMeasure = 'ltr' | 'gallon' | 'kg' | 'pcs' | 'hours' | 'each';

export interface EngineType {
  id: string;
  manufacturer: string;
  model: string;
  display_name: string;
  oil_capacity_litres: number;
  sort_order: number;
  active: boolean;
  /**
   * Package whose labor charge is this engine's oil-change labour (the
   * oil-detail Labour column). Optional because migration 0130 may not be
   * applied yet — undefined then, null when applied but unlinked.
   */
  labour_package_id?: string | null;
  /**
   * The filter brands this engine is sold with (migration 0150). Only on reads
   * that join them; empty for an engine sold one way, which uses
   * `labour_package_id` instead.
   */
  filter_options?: EngineFilterOption[];
  created_at: string;
  updated_at: string;
}

/** One way an engine is sold: a package, named by its filter brand. */
export interface EngineFilterOption {
  id: string;
  engine_type_id: string;
  package_id: string;
  /** Shown after the engine name: "With Cat Filter". */
  label: string;
  /** Only when this filter changes the fill; null = the engine's capacity. */
  oil_capacity_litres: number | null;
  sort_order: number;
}

export interface VolumeTier {
  id: string;
  oil_type_id: string;
  min_litres: number;
  premium: number;
}

/** The premium on an oil change poured from gallons, by whole jugs (0175). */
export interface GallonTier {
  id: string;
  oil_type_id: string;
  min_jugs: number;
  premium: number;
}

export interface ServiceCost {
  id: string;
  code: string;
  name: string;
  cost: number;
  active: boolean;
  updated_at: string;
}

export type PartMarginType = 'fixed' | 'percent';

export interface Part {
  id: string;
  part_number: string;
  brand: string;
  /** FK to part_categories. */
  category_id: string;
  /** Joined display name of the category (filled by the action layer). */
  category: string;
  /** Joined unit of measure from the category (filled by the action layer). */
  unit_of_measure: UnitOfMeasure;
  description: string | null;
  cost: number;
  list_price: number;
  /** Signed delta applied to an existing same-category line when this part is added via a package. Positive = upcharge, negative = credit. */
  extra_price: number;
  /** Sell-side MHSW — added into list_price (existing behaviour). */
  mhsw_fee: number;
  /** Buy/cost-side MHSW. Reference-only — not added to list_price or sell math (client 2026-06). */
  mhsw_buy: number;
  margin_type: PartMarginType;
  margin_value: number;
  service_cost_id: string | null;
  is_taxable: boolean;
  /** Per-part counter premium. NULL = fall back to app_settings.counter_premium. */
  counter_premium: number | null;
  /** Per-part customer-supplies labour. NULL = fall back to app_settings.customer_supplies_labour. */
  customer_supplies_labour: number | null;
  /** Optional LIST of customer-supplies labour prices. Empty/NULL = use the single value above. */
  customer_supplies_labour_options: number[] | null;
  /** Per-part sell-price overrides for the "All Filter Sell Price" view. NULL = fall back to cost-up. */
  without_service_price: number | null;
  with_service_price: number | null;
  over_counter_price: number | null;
  /** When true the part is bundled in a package — adding it to a sales job on its own
   *  charges With Service at $0 (computePartSellTiers, bundledWithServiceIsFree). */
  in_package: boolean;
  /** When true, this part's unit price is rounded up to the next .99 when added to a sales job. */
  round_off: boolean;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface EngineFilter {
  id: string;
  engine_type_id: string;
  /** Set when the filter belongs to one filter option of the engine (0150). */
  engine_option_id?: string | null;
  part_id: string;
  quantity: number;
}

export interface PartCategory {
  id: string;
  name: string;
  unit_of_measure: UnitOfMeasure;
  /** Which oil-change cost column its parts count toward (migration 0147).
   *  Absent before that migration — read it through costBucketFor(). */
  cost_bucket?: CostBucket;
  sort_order: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PartBrand {
  id: string;
  name: string;
  sort_order: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PartPackage {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  /** Labor charge added on top of the package parts. Billed as its own line when expanded onto a job. */
  labor_selling_price: number;
  /** Optional description for the labor line; defaults to "Labor". */
  labor_description: string | null;
  /** Added when the package is sold without an oil change ("Without service",
   *  0176). Null / missing = one price, and the job form doesn't ask. */
  without_service_extra?: number | null;
  /** When set and >= today, package uses locked_unit_price snapshots. */
  lock_until: string | null;
  /** Snapshot of labor_selling_price at lock time; null when unlocked. */
  labor_locked_selling_price: number | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface PartPackageItem {
  id: string;
  package_id: string;
  /** When `oil_type_id` is set, this is null (item #18 link). */
  part_id: string | null;
  quantity: number;
  /** Override; null means use parts.list_price (or oil_types rate × litres) at expansion. */
  unit_price: number | null;
  /** Snapshot of effective unit_price at the moment the package was locked. */
  locked_unit_price: number | null;
  position: number;
  created_at: string;
  // Item #18 — alternative pricing source: link straight to oil_types so
  // package pricing matches the oil-change grid for oil items.
  oil_type_id: string | null;
  litres: number | null;
  oil_container: "bulk" | "gallon" | null;
  // Third pricing source: a Trans & Diff service. When set, part_id and
  // oil_type_id are null and unit_price comes from sell_price + labour.
  transmission_service_id: string | null;
}

export interface PartPackageItemRow extends PartPackageItem {
  part:
    | (Pick<
        Part,
        | "id"
        | "brand"
        | "part_number"
        | "description"
        | "list_price"
        | "extra_price"
        | "category_id"
        | "cost"
        | "mhsw_fee"
        | "category"
        | "unit_of_measure"
        | "is_taxable"
      > & {
        /** Precomputed per-part charge for a package = COST basis only
         *  (cost + Sell MHSW). NO service/labour markup — a package's labour is
         *  a single separate line (the package's own "Labor charge"). */
        package_unit_price: number;
      })
    | null;
  oil_type:
    | Pick<OilType, "id" | "code" | "name" | "bulk_cost_per_litre" | "gallon_cost_per_litre" | "litres_per_gallon" | "is_taxable">
    | null;
  /** Joined Trans & Diff service when transmission_service_id is set. */
  transmission_service:
    | {
        id: string;
        name: string;
        service_kind: string;
        is_synthetic: boolean;
        sell_price: number;
        /** Second oil's sell price — BOTH oils are charged when both are set. */
        sell_price_2: number | null;
        labour: number | null;
        litres: number | null;
        oil_type_name: string | null;
      }
    | null;
}

export interface PartPackageWithItems extends PartPackage {
  items: PartPackageItemRow[];
}
