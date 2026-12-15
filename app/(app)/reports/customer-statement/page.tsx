import Link from "next/link";
import { Download, UserRound } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHelp } from "@/components/help/page-help";
import { StatementActions } from "@/components/reports/statement-actions";
import { getCustomerMonthlyStatement } from "@/lib/actions/statements";
import { requirePage } from "@/lib/auth/require";
import { formatDate, formatMoney } from "@/lib/utils/format";
import { AGE_BUCKETS, MONTH_RE, monthLabel, previousMonth } from "@/lib/utils/statement";
import { todayISO } from "@/lib/utils/tz";
import { StatementPicker } from "./statement-picker";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The current month and the 23 before it, newest first. */
function recentMonths(today: string, include: string): { value: string; label: string }[] {
  const [y, m] = today.split("-").map(Number);
  const values: string[] = [];
  for (let i = 0; i < 24; i++) {
    values.push(new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
  }
  if (!values.includes(include)) values.push(include);
  return values.map((value) => ({ value, label: monthLabel(value) }));
}

export default async function CustomerStatementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requirePage("reports_customer_statement");
  const sp = await searchParams;
  const today = todayISO();
  // Default: the last full month — the statement you'd send out now.
  const month = sp.month && MONTH_RE.test(sp.month) ? sp.month : previousMonth(today);
  const customerId = sp.customer_id && UUID_RE.test(sp.customer_id) ? sp.customer_id : null;
  const statement = customerId ? await getCustomerMonthlyStatement(customerId, month) : null;
  const label = monthLabel(month);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Customer statement</h1>
        <p className="text-sm text-muted-foreground">
          What one customer still owes, by age and location. Print it, save the PDF or email it.
        </p>
      </div>

      <PageHelp id="reports-customer-statement">
        <p>The unpaid invoices of one customer.</p>
        <ul>
          <li>
            <strong>Only what is owing.</strong> Paid invoices and payments are not listed.
          </li>
          <li>
            <strong>Invoices up to end of</strong> — invoices dated up to the end of that month.
            The amounts are what is still owing <em>today</em>, so a payment received since is
            already taken off.
          </li>
          <li>
            <strong>Age</strong> — days from the invoice date: 0–30, 31–60, 61–90 and over 90.
          </li>
          <li>Store credit is not taken off or printed; it shows on this screen only.</li>
        </ul>
        <p>
          Email opens your own email app with the message written and a link to the PDF that works
          for 30 days — send it to the customer&apos;s address or type any other.
        </p>
      </PageHelp>

      <StatementPicker
        customerId={customerId}
        customerName={statement?.customer.name ?? null}
        month={month}
        months={recentMonths(today, month)}
      />

      {!customerId ? (
        <Card>
          <CardContent className="flex items-center gap-3 p-6 text-sm text-muted-foreground">
            <UserRound className="size-5" />
            Pick a customer to see what they owe on invoices up to {label}. Search by name, phone or plate.
          </CardContent>
        </Card>
      ) : !statement ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            That customer wasn&apos;t found.
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/customers/${statement.customer.id}`}
                  className="text-lg font-semibold hover:underline"
                >
                  {statement.customer.name}
                </Link>
                {statement.customer.code && (
                  <Badge variant="outline" className="font-mono">
                    {statement.customer.code}
                  </Badge>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                Invoices up to {formatDate(statement.through)} · owing as of{" "}
                {formatDate(statement.as_of)}
                {statement.customer.email ? ` · ${statement.customer.email}` : " · no email on file"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <StatementActions
                customerId={statement.customer.id}
                month={month}
                monthLabel={label}
                customerName={statement.customer.name}
                customerEmail={statement.customer.email}
                statementDate={statement.as_of}
                totalOwing={statement.total_owing}
                shopName={[statement.shop.business_name, statement.shop.name]
                  .filter(Boolean)
                  .join(" ")}
              />
              <Button asChild variant="ghost">
                <a
                  href={`/api/export/customer-statement?customer_id=${statement.customer.id}`}
                  download
                >
                  <Download className="size-4" /> All-time CSV
                </a>
              </Button>
            </div>
          </div>

          {statement.shops_only && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              This statement only covers invoices from{" "}
              <strong>{statement.shops_only.join(", ") || "your shop"}</strong> — the shops you have
              access to. If this customer also buys at another shop, those invoices aren&apos;t on it
              and the amount owing may be short. Ask an owner for the full statement.
            </p>
          )}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat
              label="Total owing"
              value={formatMoney(statement.total_owing)}
              highlight={statement.total_owing > 0}
              strong
            />
            {AGE_BUCKETS.map((b) => (
              <Stat key={b.key} label={b.label} value={formatMoney(statement.buckets[b.key])} />
            ))}
          </div>

          {(statement.later_owing > 0 || statement.store_credit_available !== 0) && (
            <p className="text-sm text-muted-foreground">
              {statement.later_owing > 0 &&
                `Not on this statement: ${formatMoney(statement.later_owing)} owing on invoices dated after ${formatDate(statement.through)}. `}
              {statement.store_credit_available !== 0 &&
                `Store credit on the account: ${formatMoney(statement.store_credit_available)} (not taken off the statement).`}
            </p>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Unpaid invoices ({statement.invoices.length})</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {statement.invoices.length === 0 ? (
                <div className="p-6 text-center text-sm text-muted-foreground">
                  Nothing is owing on invoices up to {formatDate(statement.through)}.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Plate / unit</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead className="text-right">Days</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead className="text-right">Owing</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {statement.invoices.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell>{formatDate(r.job_date)}</TableCell>
                        <TableCell>
                          <Link href={`/sales/${r.id}`} className="font-mono text-sm hover:underline">
                            #{r.invoice_no}
                          </Link>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {[r.plate, r.unit_no ? `Unit ${r.unit_no}` : null].filter(Boolean).join(" · ") || "—"}
                        </TableCell>
                        <TableCell>{r.location_name ?? "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.age_days}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(r.total)}</TableCell>
                        <TableCell className="text-right tabular-nums font-medium text-rose-600">
                          {formatMoney(r.owing)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell colSpan={6}>Total</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatMoney(statement.total_owing)}
                      </TableCell>
                    </TableRow>
                  </TableFooter>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  highlight,
  strong,
}: {
  label: string;
  value: string;
  highlight?: boolean;
  strong?: boolean;
}) {
  return (
    <div className={`rounded-lg border p-3 ${strong ? "bg-muted/40" : ""}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${highlight ? "text-rose-600" : ""}`}>
        {value}
      </div>
    </div>
  );
}
