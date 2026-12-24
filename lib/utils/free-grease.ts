// Free grease offer (client 2026-12-23): a unit that had an OIL CHANGE in the
// last 30 days gets one free grease. It is per vehicle, at any shop, and one
// per oil change — the next oil change earns the next one. Before this the
// offer hung on the day the vehicle was added, so it only ever showed for new
// customers.
//
// Pure functions (callable from client + server). Live outside `lib/actions/*`
// because actions modules are `"use server"` and can only export async fns.

import { addDaysISO } from "./tz";

/** Days after an oil change that the unit's free grease stays open. */
export const FREE_GREASE_DAYS = 30;

/** One past job of a vehicle, as far as the offer is concerned. */
export interface FreeGreaseJob {
  vehicle_id: string;
  /** YYYY-MM-DD */
  job_date: string;
  is_oil_change: boolean;
  /** The free grease was given on this job (see gaveFreeGrease). */
  gave_free_grease: boolean;
}

export interface FreeGreaseOffer {
  /** The oil change that earned it, YYYY-MM-DD. */
  oil_change_date: string;
  /** Last day it can be used, YYYY-MM-DD; the whole day counts. */
  until: string;
}

/** Name of the "Free Grease" package and start of the offer's own line. */
export const FREE_GREASE_NAME = "Free Grease";

/**
 * Staff give free grease two ways: the offer on the job form (a "Free Grease
 * (offer)" line) or the "Free Grease" package. Both use up the offer. The
 * job's tick alone doesn't: old jobs carry it with no grease on them.
 */
export function isFreeGreaseItem(it: {
  description?: string | null;
  package_label?: string | null;
}): boolean {
  const starts = (s: string | null | undefined) =>
    (s ?? "").trim().toLowerCase().startsWith(FREE_GREASE_NAME.toLowerCase());
  return starts(it.package_label) || starts(it.description);
}

/**
 * The open offer of each vehicle on `asOf` (YYYY-MM-DD): its latest oil change
 * is within FREE_GREASE_DAYS and no free grease was given on or after it.
 * Dates compare as Ontario YYYY-MM-DD strings.
 */
export function freeGreaseOffers(
  jobs: readonly FreeGreaseJob[],
  asOf: string,
): Record<string, FreeGreaseOffer> {
  const latest = new Map<string, string>();
  for (const j of jobs) {
    if (!j.is_oil_change || j.job_date > asOf) continue;
    if (asOf > addDaysISO(j.job_date, FREE_GREASE_DAYS)) continue;
    const seen = latest.get(j.vehicle_id);
    if (!seen || j.job_date > seen) latest.set(j.vehicle_id, j.job_date);
  }
  for (const j of jobs) {
    const oc = latest.get(j.vehicle_id);
    if (oc && j.gave_free_grease && j.job_date >= oc) latest.delete(j.vehicle_id);
  }
  const out: Record<string, FreeGreaseOffer> = {};
  for (const [id, oc] of latest) {
    out[id] = { oil_change_date: oc, until: addDaysISO(oc, FREE_GREASE_DAYS) };
  }
  return out;
}
