# QTL - Changelog from Client Voice Notes (Dec 22-23, 2026)

Thirteen WhatsApp voice notes, two photos and five typed messages (folder `vo` on the Desktop). Transcribed on the PC with Whisper large-v3 (Hindi/Urdu); the English below is read from the originals.

**Status (24 Dec): live** on Vercel and on our own server, both databases migrated. Two fixes from the live test go out after it. See "Release".

## What he asked and what we did

| # | When | He said | What we did |
|---|------|---------|-------------|
| 1 | Dec 23 01:04 (typed) | "Trailer with and without service is still pending." | A package can have a **without service** price: Settings > Packages > *Extra without service*. Adding such a package to a job asks **With Service / Without Service**, with the usual one filled in: With on an oil change, Without on any other job. The five trailer greases start at **+$5**, from his own price plan ("Without Service = With Service + $5"). |
| 2 | Dec 22 20:59, Dec 23 01:05-01:06 (typed) | "Free grease shows for a new customer and vehicle, not for an existing one. The concept: when a unit has had an oil change within 30 days, it should pop up automatically." | Free grease now follows the **oil change**: one per vehicle, within 30 days of its last oil change at any shop. It pops up when the vehicle is picked. A brand-new vehicle with no oil change no longer gets it. |
| 3 | Dec 23 01:09-01:11 (typed) | "Anything typed in the comment box of the vehicle must pop up during invoice generation, and must be closed before moving forward." | Picking a vehicle on a new job opens a pop-up with the vehicle's comments, internal notes, printed comments and the customer's comments. It can't be clicked away; staff must press OK. The notes stay on the job in a yellow box. |
| 4 | Dec 23 19:52 + photo, 20:29 | "The tier went by litres; now we use gallons and it is missing. 1-5 gallons this much, 6-10, 11-15. It applies to every oil, 15W40, 10W30, 5W40, because gallons are poured by hand; bulk has a pump." | **Gallon tiers** by whole gallons, per oil: Settings > Volume tiers. *Gallon tiers for all oils* saves one set on every oil. Used on the job, the Oil-change grid, Oil detail and the Print list. |
| 5 | Dec 22 19:01 | "Inventory of oil gallons doesn't take min and max." | Inventory > Oil gallons has **Min and Max** per oil and shop, with the same low-stock warning as the rest. |
| 6 | Dec 23 21:38 + photo | "Bottom left of the app screen: remove '& Oil Limited', only Quick Truck Lube." | Changed on the login page, and in the customer portal footer to match. |
| 7 | Dec 23 21:39 | "The three locations have different legal names; where is that set for the pay stub?" | New: Settings > Locations > Edit > **Legal company name on pay stubs**, one per shop. Blank prints "Quick Truck Lube" as today. **The three names still have to be typed in.** |
| 8 | Dec 23 21:40 | "The employer contribution at the bottom of the pay stub must not show, only what we pay and the deductions." | Removed from the pay stub PDF. The payroll register and CSV still have it. |
| 9 | Dec 22 21:02, then Dec 23 00:45 | First: show the combined price on the package row. Then: "Disregard the previous message. Separate in the work order and together on the print is even better." | Line prices are **separate on the job screen** again, and **one line on the print**. |
| 10 | Dec 22 18:56 | Answer to our question: the customer also pays by whole gallons. | Already works that way. |
| 11 | Dec 22 20:01, 20:04 | Password reset without email, then: "Sorry, it is working fine." | No change. |
| 12 | Dec 23 20:27 | "No, it's OK now." | No change. |

The login page photo also shows a paper note on the monitor about CL-4 oil labels for January 2027. No voice note mentions it, so it is not treated as a request.

## Amounts we chose (all editable)

He drew the gallon brackets with a "?" where the amount goes, so they start from prices he already uses:

| Oils | 1-5 gal | 6-10 gal | 11+ gal | Where it comes from |
|------|---------|----------|---------|---------------------|
| 5W30 and 5W40 synthetics | $30 | $50 | $60 | their litre tiers (8 / 21 / 39 L) |
| 10W30 (Delo, Shell, Mobil, Petro) | $15 | $25 | $30 | their litre tiers |
| Total 10W30 | $10 | $15 | $20 | its litre tiers |
| **15W40, every brand** | **$10** | **$15** | **$20** | their litre tiers are $0, so this is his original price sheet |

- **15W40 by the gallon now costs the customer $10-20 more** than before. That is the missing tier he asked for.
- **Shell comes in 5 L jugs, so some jobs drop.** A 40 L Shell T6 oil change is 8 jugs: $50 now, $60 before (39 L tier). Raise the 6-10 bracket on the Shell oils if that is not wanted.
- **Trailer grease on a job with no oil change is $5 more** when staff pick Without Service.

## Rules worth knowing

- The gallon tier applies only to an oil change poured from gallons. Gallons sold over the counter, or taken along with a bulk oil change, are priced as before.
- The tier is never higher than what the engine takes: extra gallons don't move it.
- Jobs already saved keep their price when edited, until the engine, oil or container is changed.
- An oil with no gallon tiers uses its litre tiers.

## Migrations

| # | What | Live (Supabase) | VM |
|---|------|-----------------|----|
| 0174 | Min / max for oil gallons | 24 Dec | 24 Dec |
| 0175 | Gallon tiers with starting amounts; `oil_change_price` counts gallon oil by whole jugs (it multiplied the jug price by litres) | 24 Dec | 24 Dec |
| 0176 | Package *without service* extra (+$5 on trailer greases); location legal name | 24 Dec | 24 Dec |

## How it was checked

- Type check, lint and a full production build.
- Rule tests: gallon tiers 28, free grease 16, with / without service 10, all passing.
- The three migrations, run twice in a row on the VM's copy of the data and rolled back: staff can read gallon tiers but not change them, the owner can. `oil_change_price` matched a hand calculation on all 1,120 engine, oil and container combinations.
- A sample pay stub PDF with a legal name: right employer, no employer contributions.
- Clicked through on the live site as Admin, nothing saved: notes pop-up with and without a free grease, a vehicle that already used its free grease (no offer), trailer grease with and without service, an oil change by the gallon (8 gal, $15 tier), gallon tier settings, Oil detail by the gallon, gallon min / max, package and location settings, pay stub PDF.

## Found in the live test and fixed

1. **Oil printed inside the wrong package.** With a Trailer Grease or Free Grease added before the oil change, the oil and tier were added into the grease line on the saved job and the invoice, not into the engine's package. The total was always right. The oil now always joins the engine's package, whatever the order, and never a grease or fuel filter package. An oil top-up sold with only a grease prints on its own line. Older invoices print this way too when reprinted.
2. **Trailer grease came out $1.58 short.** Adding it next to an oil change or a free grease asked "already on this job", and *Merge* took the grease off its price ($18.41 instead of $19.99). The truck's, the trailer's and the free grease no longer count as duplicates of each other. Two of the same kind still ask.

## Release

- `e788644`: GitHub, Vercel and our server, 24 Dec. Migrations 0174-0176 on both databases, 24 Dec.
- The two fixes above need no migration.
