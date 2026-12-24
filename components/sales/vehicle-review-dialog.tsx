"use client";

import { Gift, StickyNote } from "lucide-react";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { Customer, Vehicle } from "@/lib/db/types";
import type { FreeGreaseOffer } from "@/lib/utils/free-grease";
import { formatDate } from "@/lib/utils/format";

export interface VehicleNote {
  label: string;
  text: string;
}

/** Everything typed about this unit (and its customer) that whoever makes the
 *  invoice has to read, the unit's own comments first. */
export function vehicleNotes(
  vehicle: Pick<Vehicle, "comments" | "vehicle_comments" | "printed_comments"> | null,
  customer: Pick<Customer, "comments"> | null,
): VehicleNote[] {
  const notes = [
    { label: "Vehicle comments", text: vehicle?.comments },
    { label: "Internal notes", text: vehicle?.vehicle_comments },
    { label: "Prints on the invoice", text: vehicle?.printed_comments },
    { label: "Customer comments", text: customer?.comments },
  ];
  return notes.flatMap((n) => (n.text?.trim() ? [{ label: n.label, text: n.text.trim() }] : []));
}

export function VehicleNoteList({ notes }: { notes: VehicleNote[] }) {
  return (
    <dl className="space-y-2">
      {notes.map((n) => (
        <div key={n.label}>
          <dt className="text-xs font-medium uppercase opacity-70">{n.label}</dt>
          <dd className="whitespace-pre-wrap break-words text-sm font-medium">{n.text}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Pops up as soon as a vehicle is picked on a job when there is something to
 * read or a free grease to give (client 2026-12-23: "must close the popup
 * before moving forward with the invoice"). An alert dialog on purpose: a click
 * outside doesn't close it, and nothing behind it can be used until it is.
 */
export function VehicleReviewDialog({
  open,
  plate,
  notes,
  offer,
  onClose,
  onAddFreeGrease,
}: {
  open: boolean;
  plate: string;
  notes: VehicleNote[];
  /** The unit's open free grease, when it hasn't been added to this job yet. */
  offer: FreeGreaseOffer | null;
  onClose: () => void;
  onAddFreeGrease: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && onClose()}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Read before you continue: <span className="font-mono">{plate}</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {notes.length > 0
              ? "There are notes on this unit."
              : "This unit has a free grease to use."}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {notes.length > 0 && (
          <div className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-100">
            <StickyNote className="mt-0.5 size-4 shrink-0" />
            <VehicleNoteList notes={notes} />
          </div>
        )}

        {offer && (
          <div className="flex gap-3 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-950 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-100">
            <Gift className="mt-0.5 size-4 shrink-0" />
            <p>
              <strong>Free grease available until {formatDate(offer.until)}.</strong> This unit had
              an oil change on {formatDate(offer.oil_change_date)} and hasn&apos;t used its free
              grease yet.
            </p>
          </div>
        )}

        <AlertDialogFooter>
          <Button type="button" variant={offer ? "outline" : "default"} onClick={onClose}>
            {offer ? "OK, no free grease now" : "OK, I've read it"}
          </Button>
          {offer && (
            <Button type="button" onClick={onAddFreeGrease}>
              OK, add free grease
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
