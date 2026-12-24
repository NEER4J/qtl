// Which lines already on a job can be the SAME work as a package being added.
//
// Adding a package warns "already on this job" when a line shares a part
// category with it, and its Merge button takes that part off the package
// price. Grease is in nearly every package, but the truck's grease, the
// trailer's and the free one are three different services: a Trailer Grease
// added next to an oil change came out at $18.41 instead of $19.99 because the
// truck's grease was taken for the trailer's.

import { isFreeGreaseItem } from "./free-grease";

type Unit = "free" | "trailer" | "truck";

function unitOf(it: { description?: string | null; package_label?: string | null }): Unit {
  if (isFreeGreaseItem(it)) return "free";
  return /^\s*trailer\b/i.test(it.package_label ?? "") ? "trailer" : "truck";
}

/**
 * True when `line` may duplicate something in the package `packageName`.
 * A line inside a package only counts against a package for the same unit; a
 * loose paid line (no package) could belong to either, so it still warns.
 */
export function mayOverlap(
  packageName: string,
  line: { description?: string | null; package_label?: string | null },
): boolean {
  const pkg = unitOf({ package_label: packageName });
  const own = unitOf(line);
  if (pkg === "free" || own === "free") return pkg === own;
  return !line.package_label || pkg === own;
}
