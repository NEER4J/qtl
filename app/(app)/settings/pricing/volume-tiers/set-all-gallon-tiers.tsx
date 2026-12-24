"use client";

import { useState } from "react";
import { Layers } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { OilType } from "@/lib/db/types";

import { GallonTiersDialog } from "./gallon-tiers-dialog";

/** One set of gallon tiers for every engine oil, or the ones ticked. */
export function SetAllGallonTiers({ oils }: { oils: OilType[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Layers className="size-4" /> Gallon tiers for all oils
      </Button>
      <GallonTiersDialog open={open} onOpenChange={setOpen} oils={oils} tiers={[]} chooseOils />
    </>
  );
}
