# QTL - Changelog from Client Voice Notes (Dec 8-21, 2026)

Four WhatsApp voice notes (Dec 8, 16, 17, 21), three more from Dec 15, and one sheet, **Litre VS Gallon Price.xlsx**. Transcribed on the PC with Whisper large-v3 (Hindi/Urdu). The automatic English translation was wrong, so the English below is read from the originals. Check the audio if a number matters.

**Status (21 Dec): everything below is built, pushed to `main`, applied on the live Supabase database and running on the VM (`qtl-app`).** Not yet clicked through in a running app; checked by type check, lint and tests with real numbers (see "How it was checked").

## What he asked and what we did

| # | Note | He said | What we did |
|---|------|---------|-------------|
| 1 | Dec 8, Dec 15 (3rd) | "Make all the logins work without email, accountant, owner, anyone." | Every role, **Owner and Accountant included**, can now log in with a username; email is optional. Existing logins are unchanged. To drop an email, open the user on Settings > Users, add a username and clear the email. Without an email, "Forgot password" can't work for that user: an admin resets it. |
| 2 | Dec 15 | "How far is the package price, tier price and oil combined price? Update me." | Built on Dec 4, now live: package + oil + tier is one line on the invoice and the saved job, and the job screen shows the combined figure. |
| 3 | Dec 16 + sheet | "After rounding to whole gallons, use that gallon price: we open the jug and the rest is useless. Don't divide into per-litre cost." | Gallon oil is now **whole jugs (rounded up) x jug price** everywhere. A job already did this. The **Oil-change grid, Oil detail, Print list and package costing** still used litres x per-litre rate; they now match the job. Delo 42 L = 12 jugs = $280.32 (per litre would be $259.56), exactly the sheet's "Gallon Cost" column. |
| 4 | Dec 17 (and Dec 15 "make the parts list visible") | "Parts, ASAP: view only, view + add, view + add + edit." | **Parts has three levels** on Settings > Users > Permissions: turn the Parts page on for View, tick **Add** for view + add, tick **Update** for view + add + edit (Update includes Add). The Parts page hides New part / Edit / Deactivate for anyone who can't use them. |
| 5 | Dec 3 (still open) | "Inventory should show oil gallons too." | **Inventory > Oil gallons** tab: whole jugs per oil per location, apart from litres. Buying gallons adds jugs; a gallon sale takes them off; a return puts them back. |
| 6 | Dec 21 | "A few small things are lying around, finish them this week." | Waiting for his list. |
| 7 | Dec 16 | "Also look at synthetic printing." | Unclear what he means. The Print list shares the gallon fix, so synthetics now round to jugs too. |

## How gallon stock works (new)

- Jugs are counted **separately** from bulk litres. Bulk, retail and oil inside a package still move litres exactly as before.
- An oil/location with **no jug count yet is "not counted"**: a sale never goes short on it and never touches it. Counting starts when someone types a starting count on Inventory > Oil gallons, or records a gallon purchase. Jugs never go below zero.
- Past gallon sales and purchases were already folded into litres and stay there. Re-count litres on the Oils tab if that figure needs correcting.
- **Stock transfers still move litres only.** The CSV export and count sheet don't include jugs yet.

## Migrations

| # | What | Live (Supabase) | VM |
|---|------|-----------------|----|
| 0168 | Parts permission (`private.has_page`, Update right on `parts`). It had never been applied on live. | applied 21 Dec | already there |
| 0171 | "MHSW when buying" per litre / per jug on Oil types | applied 21 Dec | applied 21 Dec |
| 0172 | Parts **Add** right (insert-only rule) | applied 21 Dec | applied 21 Dec |
| 0173 | Oil gallon (jug) stock + purchase/sale triggers | applied 21 Dec | applied 21 Dec |

Applied by running the SQL in the Supabase SQL editor (project QTL), then checking tables, functions and policies with a read-only query. Commits: `ba199da`, `fba783f`, `989adcd`.

## How it was checked

- Type check and lint clean on every change.
- Gallon maths reproduces the sheet's gallon and per-litre columns for both Delo (3.78 L @ 23.36) and Shell (5 L @ 26.59), including the "Loss" column.
- Permission levels: view only / add / edit, an Add right without the page does nothing, Admin passes.
- Gallon stock triggers, on the VM's copy of the data, rolled back: an uncounted oil is untouched; purchase +10; sale -3; edit; delete; return; bulk sale and bulk purchase leave jugs alone; oversell stops at 0; deleting a purchase never goes below 0.

## Things to know

- **The live app is down on quota, not on code.** Netlify answers 503 `usage_exceeded`, and the Supabase dashboard shows "Grace period is over / exceeding usage limits" for the QTL project. Both need a plan upgrade, or the cutover to the VM.
- **`qtl-sandy.vercel.app` is an old build** (same deployment id an hour after the push): it doesn't redeploy from `main`, so it shows none of the above until it is redeployed from Vercel.
- Before 5W40 jobs can be saved, a 5W40 **bulk price** must be set (Settings > Pricing > Oil groups).
- The VM keeps the previous app image as `qtl-app:previous` for a quick rollback.

## Questions for the client (kept to four)

1. Gallon price: does the **customer** also pay by whole jugs (42 L = 12 jugs of Delo), or only our cost? We built both.
2. "Synthetic printing" (Dec 16): what should we look at?
3. The selling price of each 5W30 and 5W40 brand, per litre and per jug.
4. The "small things" for this week: please list them.

Still open since November, only if he brings them up: free grease rule, with/without service.

## Message to send the client (WhatsApp)

> Hi, updates are done:
> 1. Logins without email: every role, Owner and Accountant too. Give each user a username; email is optional.
> 2. Package + oil + tier is one price on the invoice.
> 3. Gallon oil is charged and costed by whole gallons (rounded up), everywhere, same as your sheet.
> 4. Parts permission now has 3 levels: view only, view + add, view + add + edit (Settings > Users > Permissions).
> 5. Inventory has a new "Oil gallons" tab: enter the starting number of gallons per oil per location.
>
> 3 quick questions: (a) should customers also pay by whole gallons? (b) what exactly should I check about synthetic printing? (c) please send the selling price of each 5W30 / 5W40 brand per litre and per gallon, and your list of small things for this week.
