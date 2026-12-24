import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SalesJobForm } from "@/components/sales/sales-job-form";
import { requireProfile } from "@/lib/auth/require";
import { getSalesJob } from "@/lib/actions/sales";
import {
  getAppSettings,
  listActiveLocations,
  listActiveServiceTypes,
} from "@/lib/actions/reference";
import {
  listEngineTypes,
  listGreaseParts,
  listOilGroups,
  listOilTypes,
  listPartCategories,
  listGallonTiers,
  listVolumeTiers,
} from "@/lib/actions/pricing";
import { listActiveTechnicians } from "@/lib/actions/technicians";
import { formatDate } from "@/lib/utils/format";
import { canAccessLocation } from "@/lib/auth/locations";
import { canUpdatePage } from "@/lib/permissions/check";

export const dynamic = "force-dynamic";

export default async function EditSalesJobPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const profile = await requireProfile();
  const { id } = await params;
  // The job and every list the form needs in one go — the lists used to wait
  // for the job to load first (perf, 2026-10-20).
  const [
    job,
    locations,
    serviceTypes,
    settings,
    engineTypes,
    oilTypes,
    oilGroups,
    technicians,
    volumeTiers,
    gallonTiers,
    partCategories,
    greaseParts,
  ] = await Promise.all([
    getSalesJob(id),
    listActiveLocations(),
    listActiveServiceTypes(),
    getAppSettings(),
    listEngineTypes(),
    listOilTypes(),
    listOilGroups(),
    listActiveTechnicians(),
    // For the automatic tier premium and grease-only fee on the job.
    listVolumeTiers(),
    listGallonTiers(),
    listPartCategories(),
    // What the free-grease offer gives, so it comes off inventory.
    listGreaseParts(),
  ]);
  if (!job) notFound();

  // Owner / co_owner edit anything; manager / supervisor / staff / technician
  // edit jobs at their own location (RLS enforces the write either way).
  const canEdit =
    (profile.role === "owner" ||
    profile.role === "co_owner" ||
    (["manager", "supervisor", "staff", "technician"].includes(profile.role) &&
      canAccessLocation(profile, job.location_id))) &&
    canUpdatePage(profile, "sales");
  if (!canEdit) redirect(`/sales/${id}`);
  if (job.deactivated_at) redirect(`/sales/${id}`);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-3">
          <Link href={`/sales/${job.id}`}>
            <ChevronLeft className="size-4" /> Back to job
          </Link>
        </Button>
        <h1 className="text-2xl font-semibold tracking-tight mt-2">
          Edit #{job.invoice_no}
        </h1>
        <p className="text-sm text-muted-foreground">
          Created {formatDate(job.created_at)}
        </p>
      </div>

      <SalesJobForm
        mode="edit"
        locations={locations}
        serviceTypes={serviceTypes}
        engineTypes={engineTypes}
        oilTypes={oilTypes}
        oilGroups={oilGroups}
        technicians={technicians}
        hstRate={Number(settings.hst_rate)}
        dumpTruckSurcharge={Number(settings.dump_truck_surcharge ?? 0)}
        volumeTiers={volumeTiers}
        gallonTiers={gallonTiers ?? undefined}
        greaseOnlyFee={Number(settings.grease_only_fee ?? 0)}
        mhswOilPerLitre={Number(settings.mhsw_oil_per_litre ?? 0)}
        mhswLines={settings.mhsw_oil_per_litre !== undefined}
        partCategories={partCategories}
        greaseParts={greaseParts}
        currentUserRole={profile.role}
        initialItems={job.items.map((it) => ({
          key: it.id,
          part_id: it.part_id,
          description: it.description,
          quantity: Number(it.quantity),
          unit_price: Number(it.unit_price),
          mhsw_unit: Number(it.mhsw_unit) || 0,
          is_taxable: it.is_taxable,
          unit_of_measure: it.unit_of_measure,
          package_label: it.package_label ?? null,
          package_group: it.package_group ?? null,
          oil_type_id: it.oil_type_id ?? null,
          // NULL on lines saved before 0149 — they stay "litres", as saved.
          oil_container: it.oil_container ?? null,
          transmission_service_id: it.transmission_service_id ?? null,
          merged_unit_price: it.merged_unit_price ?? null,
          is_customer_supplied: it.is_customer_supplied ?? false,
          part_category_id: it.part_category_id ?? null,
          auto_fee: it.auto_fee ?? null,
          is_extra_oil: it.is_extra_oil ?? false,
        }))}
        initial={{
          id: job.id,
          location_id: job.location_id,
          job_date: job.job_date,
          bay_no: job.bay_no?.toString() ?? "",
          upper_tech: job.upper_tech ?? "",
          lower_tech: job.lower_tech ?? "",
          invoice_no: job.invoice_no,
          customer_id: job.customer_id,
          vehicle_id: job.vehicle_id ?? null,
          billing_name: job.billing_name,
          billing_address: job.billing_address ?? "",
          business_phone: job.business_phone ?? "",
          alt_phone: job.alt_phone ?? "",
          customer_order_no: job.customer_order_no ?? "",
          unit_no: job.unit_no ?? "",
          vehicle_year: job.vehicle_year?.toString() ?? "",
          vehicle_make: job.vehicle_make ?? "",
          vehicle_model: job.vehicle_model ?? "",
          vin: job.vin ?? "",
          engine_size: job.engine_size ?? "",
          license_plate: job.license_plate ?? "",
          contact_no: job.contact_no ?? "",
          email: job.email ?? "",
          odometer: job.odometer?.toString() ?? "",
          service_type_id: job.service_type_id,
          advisor_name: job.advisor_name ?? "",
          start_time: job.start_time?.slice(0, 5) ?? "",
          end_time: job.end_time?.slice(0, 5) ?? "",
          is_dump_truck: job.is_dump_truck ?? false,
          dump_truck_surcharge: Number(job.dump_truck_surcharge ?? 0),
          oil_tier_premium_waived: job.oil_tier_premium_waived ?? false,
          grease_only_fee_waived: job.grease_only_fee_waived ?? false,
          // Undefined until 0169: the form then treats the job as an old one.
          mhsw_parts_waived: job.mhsw_parts_waived,
          mhsw_oil_waived: job.mhsw_oil_waived,
          free_grease_applied: job.free_grease_applied ?? false,
          free_grease_override_reason: job.free_grease_override_reason ?? "",
          comments: job.comments ?? "",
          sub_total: job.sub_total.toString(),
          hst: job.hst.toString(),
          total: job.total.toString(),
          paid_amount: job.paid_amount.toString(),
          payment_mode: job.payment_mode ?? "",
          credit_applied: job.credit_applied?.toString() ?? "0",
          credited_from_job_id: job.credited_from_job_id ?? null,
          engine_type_id: job.engine_type_id ?? "",
          engine_option_id: job.engine_option_id ?? "",
          oil_type_id: job.oil_type_id ?? "",
          oil_container: job.oil_container ?? "",
          auto_priced_at: job.auto_priced_at,
        }}
      />
    </div>
  );
}

