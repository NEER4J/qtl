"use server";

import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { wrapAction } from "@/lib/actions/_utils";
import { REFERENCE_TAGS, revalidateReference } from "@/lib/cache/reference";
import {
  CreateLocationInput,
  ToggleLocationActive,
  UpdateLocationInput,
} from "@/lib/schemas/locations";
import type { Location } from "@/lib/db/types";

export async function listLocations(): Promise<Location[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("locations")
    .select("*")
    .order("name");
  if (error) throw error;
  return (data ?? []) as Location[];
}

/** Write a location with its legal name (0176), or without it on a database
 *  that doesn't have the column yet. */
async function writeWithLegalName<R extends { error: { code?: string; message?: string } | null }>(
  legalName: string | null | undefined,
  write: (extra: { legal_name?: string | null }) => PromiseLike<R>,
): Promise<R> {
  const res = await write({ legal_name: legalName || null });
  const missing =
    (res.error?.code === "PGRST204" || res.error?.code === "42703") &&
    (res.error.message ?? "").includes("legal_name");
  if (!missing) return res;
  if (legalName) {
    throw new Error(
      "The legal name needs migration 0176_without_service_and_legal_name.sql — apply it to the database, then try again.",
    );
  }
  return write({});
}

export const createLocation = wrapAction({
  schema: CreateLocationInput,
  page: "settings_locations",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<Location> => {
    const supabase = await createClient();
    const { data, error } = await writeWithLegalName(input.legal_name, (extra) =>
      supabase
        .from("locations")
        .insert({
          code: input.code.toUpperCase(),
          name: input.name,
          address: input.address || null,
          phone: input.phone || null,
          email: input.email || null,
          invoice_name: input.invoice_name || null,
          fax: input.fax || null,
          hst_number: input.hst_number || null,
          active: input.active,
          ...extra,
        })
        .select("*")
        .single(),
    );
    if (error) throw error;
    revalidateReference(REFERENCE_TAGS.locations);
    revalidatePath("/settings/locations");
    return data as Location;
  },
});

export const updateLocation = wrapAction({
  schema: UpdateLocationInput,
  page: "settings_locations",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<Location> => {
    const supabase = await createClient();
    const { data, error } = await writeWithLegalName(input.legal_name, (extra) =>
      supabase
        .from("locations")
        .update({
          code: input.code.toUpperCase(),
          name: input.name,
          address: input.address || null,
          phone: input.phone || null,
          email: input.email || null,
          invoice_name: input.invoice_name || null,
          fax: input.fax || null,
          hst_number: input.hst_number || null,
          active: input.active,
          ...extra,
        })
        .eq("id", input.id)
        .select("*")
        .single(),
    );
    if (error) throw error;
    revalidateReference(REFERENCE_TAGS.locations);
    revalidatePath("/settings/locations");
    return data as Location;
  },
});

export const toggleLocationActive = wrapAction({
  schema: ToggleLocationActive,
  page: "settings_locations",
  roles: ["owner", "co_owner"],
  handler: async (input): Promise<Location> => {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("locations")
      .update({ active: input.active })
      .eq("id", input.id)
      .select("*")
      .single();
    if (error) throw error;
    revalidateReference(REFERENCE_TAGS.locations);
    revalidatePath("/settings/locations");
    return data as Location;
  },
});
