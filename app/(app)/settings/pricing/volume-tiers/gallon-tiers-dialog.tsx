"use client";

import { useEffect, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setGallonTiers } from "@/lib/actions/pricing";
import type { GallonTier, OilType } from "@/lib/db/types";
import { oilLabel } from "@/lib/utils/oil-labels";

import { bracketLabel } from "./gallon-brackets";

type Row = { key: number; min_jugs: string; premium: string };

/** The brackets the client drew: 1-5, 6-10, 11 and up. */
const STARTING_BRACKETS = [1, 6, 11];

/**
 * The gallon tiers of one oil, or one set for several oils at once (the same
 * hand-pouring work whichever oil it is). Saving replaces what those oils had.
 */
export function GallonTiersDialog({
  open,
  onOpenChange,
  oils,
  tiers,
  chooseOils = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  oils: OilType[];
  /** What the rows start from. */
  tiers: GallonTier[];
  /** Show the oil list, to save the same tiers on several. */
  chooseOils?: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [rows, setRows] = useState<Row[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    const start = tiers.length
      ? [...tiers]
          .sort((a, b) => a.min_jugs - b.min_jugs)
          .map((t) => ({ min_jugs: String(t.min_jugs), premium: String(Number(t.premium)) }))
      : STARTING_BRACKETS.map((n) => ({ min_jugs: String(n), premium: "" }));
    setRows(start.map((r, i) => ({ key: i, ...r })));
    setPicked(new Set(oils.map((o) => o.id)));
    // Only when the dialog opens: a refresh behind it mustn't wipe typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const setRow = (key: number, patch: Partial<Row>) =>
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const mins = rows.map((r) => Number(r.min_jugs)).filter((n) => n > 0);

  const save = () => {
    if (rows.some((r) => !(Number(r.min_jugs) >= 1) || r.premium.trim() === "")) {
      toast.error("Fill in the gallons and the premium on every row, or remove the row.");
      return;
    }
    startTransition(async () => {
      const res = await setGallonTiers({
        oil_type_ids: [...picked],
        tiers: rows.map((r) => ({ min_jugs: Number(r.min_jugs), premium: Number(r.premium) })),
      });
      if (!res.ok) {
        toast.error(Object.values(res.fieldErrors ?? {})[0]?.[0] ?? res.error);
        return;
      }
      toast.success(
        res.data.oils === 1 ? "Gallon tiers saved" : `Gallon tiers saved for ${res.data.oils} oils`,
      );
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {chooseOils ? "Gallon tiers for several oils" : `Gallon tiers: ${oils[0] ? oilLabel(oils[0]) : ""}`}
          </DialogTitle>
          <DialogDescription>
            Added to an oil change poured from gallons, by how many gallons it takes.
            {chooseOils ? " Saving replaces the gallon tiers of the oils ticked below." : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_1fr_5rem_2.25rem] items-center gap-2 text-xs text-muted-foreground">
            <span>From (gallons)</span>
            <span>Premium ($)</span>
            <span>Covers</span>
            <span />
          </div>
          {rows.map((r) => (
            <div key={r.key} className="grid grid-cols-[1fr_1fr_5rem_2.25rem] items-center gap-2">
              <Input
                type="number"
                min="1"
                step="1"
                aria-label="From (gallons)"
                value={r.min_jugs}
                onChange={(e) => setRow(r.key, { min_jugs: e.target.value })}
              />
              <Input
                type="number"
                min="0"
                step="0.01"
                aria-label="Premium"
                value={r.premium}
                onChange={(e) => setRow(r.key, { premium: e.target.value })}
              />
              <span className="text-xs tabular-nums text-muted-foreground">
                {Number(r.min_jugs) > 0 ? bracketLabel(Number(r.min_jugs), mins) : "—"}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove bracket"
                onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))}
              >
                <Trash2 className="size-4 text-destructive" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setRows((prev) => [
                ...prev,
                {
                  key: Math.max(-1, ...prev.map((r) => r.key)) + 1,
                  min_jugs: String(mins.length ? Math.max(...mins) + 5 : 1),
                  premium: "",
                },
              ])
            }
          >
            <Plus className="size-4" /> Add bracket
          </Button>
          {rows.length === 0 && (
            <p className="text-xs text-muted-foreground">
              No brackets: a gallon oil change uses the litre tiers.
            </p>
          )}
        </div>

        {chooseOils && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium">Oils</p>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() =>
                  setPicked(picked.size === oils.length ? new Set() : new Set(oils.map((o) => o.id)))
                }
              >
                {picked.size === oils.length ? "Untick all" : "Tick all"}
              </Button>
            </div>
            <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-md border p-3">
              {oils.map((o) => (
                <Label key={o.id} className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                  <Checkbox
                    checked={picked.has(o.id)}
                    onCheckedChange={(v) =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (v === true) next.add(o.id);
                        else next.delete(o.id);
                        return next;
                      })
                    }
                  />
                  {oilLabel(o)}
                </Label>
              ))}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            Cancel
          </Button>
          <Button type="button" onClick={save} disabled={isPending || picked.size === 0}>
            {isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
