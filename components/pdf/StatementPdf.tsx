// React-PDF customer statement — imported dynamically by
// app/api/statements/[customerId]/pdf and lib/actions/statements.ts. Same
// letterhead as the invoice (InvoicePdf.tsx); then the amount owing by age and
// the unpaid invoices. Nothing else (client 2026-12-03).
import path from "path";
import React from "react";
import { Document, Image, Page, StyleSheet, Text, View } from "@react-pdf/renderer";

import type { CustomerMonthlyStatement } from "@/lib/actions/statements";
import { formatDate, formatDateTime } from "@/lib/utils/format";
import { AGE_BUCKETS } from "@/lib/utils/statement";

const LOGO_PATH = path.join(process.cwd(), "public", "logo.png");

const TEXT = "#000000";
const MUTED = "#555555";
const LINE = "#000000";
const SHADE = "#eaeaea";

const styles = StyleSheet.create({
  page: {
    fontSize: 9,
    fontFamily: "Helvetica",
    paddingTop: 28,
    paddingBottom: 44,
    paddingHorizontal: 28,
    color: TEXT,
  },

  // ----- Header (as on the invoice)
  header: { flexDirection: "row", justifyContent: "space-between", marginBottom: 10 },
  headerLeft: { flexDirection: "row", alignItems: "center" },
  logo: { width: 104, height: 80, objectFit: "contain", marginRight: 12 },
  shopName: { fontSize: 18, fontFamily: "Helvetica-Bold" },
  shopMeta: { fontSize: 8, color: MUTED, marginTop: 1 },
  shopMetaRow: { flexDirection: "row", marginTop: 1 },
  shopMetaCell: { fontSize: 8, color: MUTED, marginRight: 14 },
  headerRight: { alignItems: "flex-end" },
  title: { fontSize: 15, fontFamily: "Helvetica-Bold" },
  titleMonth: { fontSize: 11, fontFamily: "Helvetica-Bold", marginTop: 2 },
  metaRight: { fontSize: 8, marginTop: 2, color: MUTED },

  // ----- Bill-to + summary
  topRow: { flexDirection: "row", marginBottom: 10 },
  billTo: { flex: 1, borderWidth: 1, borderColor: LINE, padding: 8, marginRight: 8 },
  label: { fontSize: 7, color: MUTED, textTransform: "uppercase", marginBottom: 2 },
  billName: { fontSize: 11, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  summary: { flex: 1, borderWidth: 1, borderColor: LINE },
  summaryHeader: {
    backgroundColor: SHADE,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    padding: 4,
    textAlign: "center",
    fontSize: 10,
    fontFamily: "Helvetica-Bold",
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 2.5,
  },
  summaryTotal: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 5,
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    backgroundColor: SHADE,
    borderTopWidth: 1,
    borderTopColor: LINE,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
  },

  // ----- Tables
  sectionTitle: { fontSize: 10, fontFamily: "Helvetica-Bold", marginBottom: 3, marginTop: 4 },
  table: { borderWidth: 1, borderColor: LINE, marginBottom: 10 },
  headRow: { flexDirection: "row", backgroundColor: SHADE, borderBottomWidth: 1, borderBottomColor: LINE },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#999999" },
  rowLast: { flexDirection: "row" },
  footRow: { flexDirection: "row", borderTopWidth: 1, borderTopColor: LINE, backgroundColor: "#f5f5f5" },
  th: { padding: 3, fontSize: 8, fontFamily: "Helvetica-Bold" },
  td: { padding: 3, fontSize: 8.5 },
  tdBold: { padding: 3, fontSize: 8.5, fontFamily: "Helvetica-Bold" },
  empty: { padding: 6, fontSize: 8.5, color: MUTED },

  colDate: { width: 66 },
  colInv: { width: 62 },
  colPlate: { flex: 1 },
  colShop: { width: 110 },
  colDays: { width: 40, textAlign: "right" },
  colAmt: { width: 68, textAlign: "right" },

  // ----- Foot of every page
  foot: {
    position: "absolute",
    bottom: 18,
    left: 28,
    right: 28,
    flexDirection: "row",
    justifyContent: "space-between",
    fontSize: 7,
    color: MUTED,
    borderTopWidth: 0.5,
    borderTopColor: MUTED,
    paddingTop: 3,
  },
  note: { fontSize: 8, color: MUTED, marginTop: 2 },
});

function money(n: number): string {
  return new Intl.NumberFormat("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
}
function dollars(n: number): string {
  return n < 0 ? `-$${money(-n)}` : `$${money(n)}`;
}
const plateLabel = (plate: string | null, unit: string | null) =>
  [plate, unit ? `Unit ${unit}` : null].filter(Boolean).join(" · ");

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.summaryRow}>
      <Text>{label}</Text>
      <Text>{value}</Text>
    </View>
  );
}

export function buildStatementDoc(s: CustomerMonthlyStatement) {
  return (
    <Document title={`Statement ${formatDate(s.as_of)} — ${s.customer.name}`} author="Quick Truck Lube">
      <Page size="LETTER" style={styles.page}>
        {/* ---------------- Letterhead ---------------- */}
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf's Image takes no alt */}
            <Image src={LOGO_PATH} style={styles.logo} />
            <View>
              <Text style={styles.shopName}>{s.shop.name}</Text>
              {s.shop.address ? <Text style={styles.shopMeta}>{s.shop.address}</Text> : null}
              <View style={styles.shopMetaRow}>
                {s.shop.phone ? <Text style={styles.shopMetaCell}>{s.shop.phone}</Text> : null}
                {s.shop.gst ? <Text style={styles.shopMetaCell}>GST {s.shop.gst}</Text> : null}
              </View>
              {s.shop.email ? <Text style={styles.shopMeta}>{s.shop.email}</Text> : null}
            </View>
          </View>
          <View style={styles.headerRight}>
            <Text style={styles.title}>Statement</Text>
            <Text style={styles.titleMonth}>Outstanding invoices</Text>
            <Text style={styles.metaRight}>Statement date {formatDate(s.as_of)}</Text>
            {s.customer.code ? <Text style={styles.metaRight}>Account {s.customer.code}</Text> : null}
          </View>
        </View>

        {/* ---------------- Bill to | Amount owing by age ---------------- */}
        <View style={styles.topRow} wrap={false}>
          <View style={styles.billTo}>
            <Text style={styles.label}>Statement for</Text>
            <Text style={styles.billName}>{s.customer.name}</Text>
            {s.customer.address_lines.map((l, i) => (
              <Text key={i}>{l}</Text>
            ))}
            {s.customer.phone ? <Text style={{ marginTop: 3 }}>{s.customer.phone}</Text> : null}
            {s.customer.email ? <Text>{s.customer.email}</Text> : null}
          </View>
          <View style={styles.summary}>
            <Text style={styles.summaryHeader}>Amount owing</Text>
            {AGE_BUCKETS.map((b) => (
              <SummaryRow key={b.key} label={b.label} value={dollars(s.buckets[b.key])} />
            ))}
            <View style={styles.summaryTotal}>
              <Text>Total owing</Text>
              <Text>{dollars(s.total_owing)}</Text>
            </View>
          </View>
        </View>

        {/* ---------------- Unpaid invoices ---------------- */}
        <View style={styles.table}>
          <View style={styles.headRow} fixed>
            <Text style={[styles.th, styles.colDate]}>Date</Text>
            <Text style={[styles.th, styles.colInv]}>Invoice #</Text>
            <Text style={[styles.th, styles.colPlate]}>Plate / unit</Text>
            <Text style={[styles.th, styles.colShop]}>Location</Text>
            <Text style={[styles.th, styles.colDays]}>Days</Text>
            <Text style={[styles.th, styles.colAmt]}>Amount</Text>
            <Text style={[styles.th, styles.colAmt]}>Owing</Text>
          </View>
          {s.invoices.length === 0 ? (
            <Text style={styles.empty}>Nothing is owing.</Text>
          ) : (
            s.invoices.map((r, i) => (
              <View key={r.id} style={i === s.invoices.length - 1 ? styles.rowLast : styles.row} wrap={false}>
                <Text style={[styles.td, styles.colDate]}>{formatDate(r.job_date)}</Text>
                <Text style={[styles.td, styles.colInv]}>{r.invoice_no}</Text>
                <Text style={[styles.td, styles.colPlate]}>{plateLabel(r.plate, r.unit_no)}</Text>
                <Text style={[styles.td, styles.colShop]}>{r.location_name ?? ""}</Text>
                <Text style={[styles.td, styles.colDays]}>{r.age_days}</Text>
                <Text style={[styles.td, styles.colAmt]}>{money(r.total)}</Text>
                <Text style={[styles.tdBold, styles.colAmt]}>{money(r.owing)}</Text>
              </View>
            ))
          )}
          {s.invoices.length > 0 ? (
            <View style={styles.footRow} wrap={false}>
              <Text style={[styles.tdBold, styles.colDate]}>Total</Text>
              <Text style={[styles.td, styles.colInv]} />
              <Text style={[styles.td, styles.colPlate]} />
              <Text style={[styles.td, styles.colShop]} />
              <Text style={[styles.td, styles.colDays]} />
              <Text style={[styles.td, styles.colAmt]} />
              <Text style={[styles.tdBold, styles.colAmt]}>{money(s.total_owing)}</Text>
            </View>
          ) : null}
        </View>

        <Text style={styles.note}>
          Amounts in Canadian dollars, taxes included. Unpaid invoices dated up to{" "}
          {formatDate(s.through)}, as of {formatDate(s.as_of)}. Days are counted from the invoice date.
          {s.shop.phone ? ` Questions about this statement? Call ${s.shop.phone}.` : ""}
          {s.shops_only ? ` Covers invoices from ${s.shops_only.join(", ") || "this shop"} only.` : ""}
        </Text>

        <View style={styles.foot} fixed>
          <Text>
            {s.customer.name} · Statement {formatDate(s.as_of)} · Printed {formatDateTime(new Date())}
          </Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
