/**
 * Customer statement — the arithmetic. Pure, so the server action and the PDF
 * agree.
 *
 * A statement lists ONLY what is still owing (client 2026-11-19 and
 * 2026-12-03: "just outstanding, 30 days, 60 days"): no payments, no settled
 * invoices, no opening or closing balance.
 *
 * Per invoice (non-deactivated sales_jobs row):
 *   due    = total − store credit applied, never below 0. A return invoice
 *            (negative total) owes nothing; its value is store credit.
 *   paid   = its sales_payments rows (legacy jobs: paid_amount on the job
 *            date — lib/utils/job-tenders.ts), capped at `due`.
 *   owing  = due − paid. Listed only when above 0.
 *
 * The month picks which invoices are on it: those dated up to the end of that
 * month. What is owing, and the age in days, are as of TODAY — so a statement
 * for November sent in December never asks for an invoice paid since.
 */
import { jobTenders, type PaymentRowLike } from "@/lib/utils/job-tenders";

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Age groups, in days since the invoice date. Same boundaries as the
 *  Outstanding Invoices report. */
export const AGE_BUCKETS = [
  { key: "d0_30", label: "0–30 days", max: 30 },
  { key: "d31_60", label: "31–60 days", max: 60 },
  { key: "d61_90", label: "61–90 days", max: 90 },
  { key: "d90_plus", label: "Over 90 days", max: Infinity },
] as const;

export type AgeBucket = (typeof AGE_BUCKETS)[number]["key"];

export interface StatementJobInput {
  id: string;
  job_date: string;
  invoice_no: string;
  total: number | string;
  credit_applied: number | string | null;
  paid_amount: number | string;
  payment_mode: string | null;
  license_plate: string | null;
  unit_no: string | null;
  location_id: string | null;
  /** The shop the invoice is from. */
  location_name: string | null;
  payments: PaymentRowLike[] | null;
}

export interface StatementInvoiceLine {
  id: string;
  job_date: string;
  invoice_no: string;
  plate: string | null;
  unit_no: string | null;
  location_name: string | null;
  total: number;
  owing: number;
  /** Days from the invoice date to today. */
  age_days: number;
  bucket: AgeBucket;
}

export interface StatementFigures {
  month: string;
  /** Invoices dated up to this day are on the statement: the month's last day,
   *  or today for the current month. */
  through: string;
  /** The day the amounts and ages are worked out (today). */
  as_of: string;
  invoices: StatementInvoiceLine[];
  total_owing: number;
  buckets: Record<AgeBucket, number>;
  /** Owing on invoices dated after `through` — not on the statement. */
  later_owing: number;
}

const cents = (v: number | string | null | undefined) => Math.round(Number(v ?? 0) * 100);
const dollars = (c: number) => c / 100;

export function monthBounds(month: string): { start: string; next: string; end: string } {
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const nextDate = new Date(Date.UTC(y, m, 1));
  const next = nextDate.toISOString().slice(0, 10);
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { start, next, end };
}

/** "September 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "long", year: "numeric" }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
}

/** The last full month before `today` (YYYY-MM-DD), as YYYY-MM. */
export function previousMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/** Whole days between two YYYY-MM-DD dates, never negative. */
function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 86_400_000)) : 0;
}

export function ageBucket(days: number): AgeBucket {
  return AGE_BUCKETS.find((b) => days <= b.max)!.key;
}

export function buildStatementFigures(input: {
  month: string;
  /** Today in Ontario, YYYY-MM-DD. */
  today: string;
  jobs: readonly StatementJobInput[];
}): StatementFigures {
  const { month, today } = input;
  const { end } = monthBounds(month);
  const through = end < today ? end : today;

  const invoices: StatementInvoiceLine[] = [];
  const buckets: Record<AgeBucket, number> = { d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  let total = 0;
  let later = 0;

  for (const job of input.jobs) {
    const due = Math.max(0, cents(job.total) - cents(job.credit_applied));
    const paid = jobTenders(
      { job_date: job.job_date, paid_amount: job.paid_amount, payment_mode: job.payment_mode },
      job.payments,
    ).reduce((sum, t) => sum + cents(t.amount), 0);
    const owing = due - Math.min(paid, due);
    if (owing <= 0) continue;
    // An invoice dated ahead of today is still part of the current month's.
    if (job.job_date > end) {
      later += owing;
      continue;
    }

    const age = daysBetween(job.job_date, today);
    const bucket = ageBucket(age);
    buckets[bucket] += owing;
    total += owing;
    invoices.push({
      id: job.id,
      job_date: job.job_date,
      invoice_no: job.invoice_no,
      plate: job.license_plate,
      unit_no: job.unit_no,
      location_name: job.location_name,
      total: dollars(cents(job.total)),
      owing: dollars(owing),
      age_days: age,
      bucket,
    });
  }

  return {
    month,
    through,
    as_of: today,
    // Oldest first: the ones to chase lead the page.
    invoices: invoices.sort(
      (a, b) => a.job_date.localeCompare(b.job_date) || a.invoice_no.localeCompare(b.invoice_no),
    ),
    total_owing: dollars(total),
    buckets: {
      d0_30: dollars(buckets.d0_30),
      d31_60: dollars(buckets.d31_60),
      d61_90: dollars(buckets.d61_90),
      d90_plus: dollars(buckets.d90_plus),
    },
    later_owing: dollars(later),
  };
}
