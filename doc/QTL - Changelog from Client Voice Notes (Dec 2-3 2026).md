# QTL - Changelog from Client Voice Notes (Dec 2-3, 2026)

Seven WhatsApp voice notes and one picture (a supplier invoice), 2 Dec 8:05 pm to 3 Dec 6:57 pm.

**Status (4 Dec): changes 1 to 5 are built, not yet committed or deployed. Change 6 is not started.** See "Built on 4 Dec" below; the causes under each change are as first written, with corrections there.

Notes were transcribed automatically (Whisper large-v3, Hindi/English) and translated. Check the audio where a number matters. Causes below come from reading the code; nothing was reproduced in the running app or checked in the live database.

## Change list (suggested order)

| # | Change | Type | From note | Why this order |
|---|--------|------|-----------|----------------|
| 1 | Customer statement: show only what is outstanding, by 30 / 60 days | Change (asked before, Nov 19) | 6 | Statements for the new month are going out now |
| 2 | 5W30 / 5W40 must not be charged the 15W40 base rate | Bug (pricing) | 2 | Wrong price on every such invoice |
| 3 | Package + oil + tier as one combined price | Bug / gap (asked Nov 24, 25) | 1, 5 | Raised again twice |
| 4 | Choosing Gallon moves the MHSW line above the package | Bug | 7 | Confuses staff |
| 5 | MHSW on gallon **purchases** | Small addition | 3 + picture | |
| 6 | Show gallon (jug) stock in Inventory | New feature, needs a database change | 4 | |

**Confirmed by the client:** MHSW looks like it is working (staff are testing it), and Gallon calculates correctly.

---

## Built on 4 Dec

| # | What was built | Notes |
|---|----------------|-------|
| 1 | Statement lists only unpaid invoices, with location, days, and totals for 0-30 / 31-60 / 61-90 / over 90. No payments or opening/closing balance. | The month picks which invoices are on it; amounts and age are as of today. Store credit shows on screen only. |
| 2 | An oil in a group with no price no longer takes the 15W40 rate. It shows "No price set" and the job can't save it at $0. | **Confirmed cause:** the 5W40 group has no bulk price because both 5W40 oils have a bulk cost of 0. The 5W30 group is priced (8.30) now. **Before this goes live, set a 5W40 bulk price.** Gear & Trans oils with a blank gallon price will also ask for one. |
| 3 | Package + oil + tier is one line on the print and the saved job, with or without a tier charge. New Job shows the combined figure under the lines. | **Confirmed cause:** of package jobs since 30 Nov, 100 had no tier line and so never combined. Lines of a different oil, retail and extra oil stay separate. |
| 4 | Changing to Gallon keeps the package first and the automatic charges at the bottom. | |
| 5 | Oil types has "MHSW when buying" (per litre, per jug), which fills the expense line. | Needs migration **0171**. Both start at 0. |

Checked with sample data, rendered PDFs, type check, lint and a production build. Not clicked through in the running app.

---

## 1. Customer statement: outstanding only

**Client:** "In the customer statement we have money received, but we should show just the outstanding, 30 days, 60 days. We talked about this the last couple of times. Please look at it, because it's a new month and we're sending statements now; otherwise it goes to next month."

**Today:** the monthly statement shows the opening balance, the month's invoices, **payments received**, earlier invoices still owing, store credit and closing balance.

**Change**
- List only invoices that still owe money.
- Remove payments received and settled invoices.
- Group by age: 30 and 60 days.
- Show the location of each invoice (Nov 19 call).

**Files:** `lib/utils/statement.ts`, `lib/actions/statements.ts`, `components/pdf/StatementPdf.tsx`, `app/(app)/reports/customer-statement/page.tsx`.

**To confirm:** a 90+ days group too (we proposed 30/60/90 on Nov 23)? Drop opening balance, closing balance and store credit completely?

## 2. Synthetic oil takes the 15W40 base rate

**Client:** on a new invoice 10W30 comes at 5.12, which is right, and 15W40 at 5.02. But 5W30 and 5W40 also come at 5.02. They should be priced by their own brand and grade.

**Likely cause:** `oilLineRate` (`components/sales/oil-picker-button.tsx`): when an oil has no group, or its group has no bulk price, it falls back to the base grade's rate. Migration 0133 created the "5W40 Synthetic" group with **no price**. It created "5W30 Synthetic" at 9.34, so if 5W30 shows 5.02 the live setup differs.

**Workaround to try now:** Settings > Pricing: put each synthetic oil in its synthetic group (Oil types) and give that group a bulk price (Oil groups). This gives one price per group, not per brand.

**Change**
- Price per brand and grade: the per-oil Bulk / Gallon / Retail price does this. It is built but not committed, and migration 0170 is not applied.
- Stop a synthetic oil silently falling back to the 15W40 rate (warn, or require a price).

**Check:** synthetic lines already billed at 5.02. For scale, the May 2026 Westpier bill has Rotella T6 5W-40 at about **$8.06 a litre** in jugs (a jug price, so bulk cost may differ).

## 3. Package + oil + tier not combined

**Client:** "The oil price, tier and package price are not combining."

**What the code does today**
- Only the **printed invoice** combines all three (`components/pdf/InvoicePdf.tsx`). The saved job screen combines oil + tier but keeps the package separate. The New Job line list combines neither with the other.
- It needs **exactly one tier premium line** and exactly one oil line (`foldOilTier` in `lib/utils/sales-display.ts`). A job with no tier premium prints the package and the oil **separately**.
- It also needs a package with no oil item of its own.

**Change**
- Combine package + oil even when there is no tier premium.
- If staff mean the screen, show the same combined line there.

**Needed from the client:** one invoice number or screenshot where it is not combined, and whether it is the print or the screen.

## 4. Gallon: MHSW line appears above the package

**Client:** with Gallon chosen, the MHSW line (gallon quantity) comes first, then the package and its filters. It should follow the same order as bulk.

**Cause:** `components/sales/sales-job-form.tsx` (about lines 801-828). A new job starts on Bulk and adds package, oil, then the automatic lines. Switching to Gallon removes the package and oil, keeps the automatic lines where they are, and adds the new package and oil **after** them. Changing the engine, filter or oil after the lines are added should do the same.

**Change:** keep automatic lines (tier, grease fee, MHSW) at the bottom, or put the new package and oil where the old ones were.

**Workaround to try now:** set Container to Gallon **before** picking the oil.

## 5. MHSW on gallon purchases

**Client:** "When we buy gallons we pay MHSW on that too." Sent right after the picture.

**Picture:** Westpier invoice 00547815, 6 May 2026, Napanee.

| Line | Qty | Price | Amount |
|------|-----|-------|--------|
| Rotella T4 15W-40, 3 x 5 L case (550045135) | 50 | 76.46 | 3,823.00 |
| Rotella T5 10W-30, 3 x 5 L case (550045018) | 25 | 95.41 | 2,385.25 |
| Rotella T6 5W-40, 3 x 5 L case (550045390) | 55 | 120.93 | 6,651.15 |
| **EHC Ontario - oil containers (EHC-ON)** | 1,950 | **0.22** | 429.00 |

Subtotal 13,288.40, HST 1,727.49, total 15,015.89. The 1,950 is the litres bought (130 cases x 15 L), so the fee is **$0.22 a litre: $1.10 per 5 L jug, $3.30 per case**. Highlighted: the 5W-40 part number and case price, and the whole fee line.

**Today:** each expense line already has an MHSW box, and the MHSW Summary counts it (needs migration 0166). On an oil line it starts at 0, so staff must type it.

**What they can do now:** enter the jugs on the expense and type 1.10 in the MHSW box (for 5 L jugs). Do not also enter the fee as its own line, or it is counted twice.

**Change:** a "Buy MHSW" per jug (and per litre, if they pay it on bulk) on Oil types that fills the box automatically.

## 6. Gallon stock in Inventory

**Client:** "Inventory has parts and oil; there should be oil gallon too. I haven't seen it yet; we need it if it isn't there."

**Today:** it isn't there. Oil stock is kept in **litres only**; gallon purchases and sales are converted into the same litres.

**Change:** a separate jug count per oil per location, moved by gallon purchases, sales and transfers, with a starting count. Showing litres divided by jug size would be wrong, because bulk and jugs are separate stock.

---

## Questions for the client

1. Statement: 30 / 60 only, or 90+ as well? No payments, opening or closing balance at all?
2. What is the selling price of each 5W30 and 5W40 brand, per litre and per jug?
3. Package + oil + tier: send one invoice number. Print or screen?
4. Is $0.22 a litre the fee from every oil supplier? Do you pay it on bulk too?
5. Count jugs separately from bulk oil?
6. Selling MHSW per jug: you said $1.50 on Nov 24. Still correct? (The new Gallon MHSW field starts at 0.)

## Before building

- This PC has uncommitted work from the Nov 30 call (Bulk / Gallon / Retail, migration 0170). Changes 2, 4, 5 and 6 touch the same area, so commit or finish it first.
- The Mac has newer work that has not been brought over to this PC. Merge it first to avoid conflicts.
- Still open from earlier: free grease rule, with / without service, Owner email.

---

## Appendix: the voice notes

Transcripts are lightly cleaned (spelling, numbers written as 5.12 / 15W40). Files are in Downloads: `WhatsApp Ptt 2026-12-0x at HH.MM.SS.ogg`.

### 1. Dec 2, 8:05 pm
> Okay, I will check those things. दूसरा I think वो price combining package, oil and tier की, वो लड़की बोल रही थी कि अभी नहीं है। बाकी MHSW आ गया है, लेकिन मैं चेक करता हूँ।

Okay, I will check those things. Second, the combined price for package, oil and tier: the girl was saying it isn't there yet. The rest, MHSW, has come, but I'll check.

### 2. Dec 2, 10:01 pm
> नीरज, oil में हमने base rate set कर रखा होता है, जैसे 15W40 में एक base rate है, वो 15W40 और 10W30 पे काम कर रहा है। जब हम new invoice create कर रहे हैं तो अगर हम 10W30 use कर रहे हैं तो उसमें 5.12 price आ रही है, वो ठीक है। 15W40 में 5.02 आ रही है। लेकिन जब हम 5W30 और 5W40 में जाते हैं, तब भी वहाँ पर 5.02 ही आ रही है। वहाँ पर वह apply नहीं होगा group highest base rate, वहाँ पर उनकी individual brand और grade की आएगी। जैसे 15W40 में और 10W30 में ठीक आ रही है... 10W30 में 5.12 आ रही है, वहाँ पे वो base rate apply नहीं हो रहा है। तो इसी तरह synthetic में होगा।

Neeraj, we have set a base rate on oil; for 15W40 there is one, and it is working on 15W40 and 10W30. On a new invoice, 10W30 comes at 5.12, which is right. 15W40 comes at 5.02. But 5W30 and 5W40 also come at 5.02. The group's base rate should not apply there; they should get their own brand and grade price. 10W30 comes right at 5.12 and does not take the base rate. Synthetic should work the same way.

### 3. Dec 2, 10:52 pm (right after the picture)
> नीरज, जब हम gallon buy करते हैं, उस पर भी MHSW pay करते हैं।

Neeraj, when we buy gallons we pay MHSW on that too.

### 4. Dec 2, 10:53 pm
> और plus inventory में भी फिर gallon show होगी? Parts है, oil है, और oil gallon भी होगी। I don't know, मेरे को अभी तक दिखाई नहीं दिया, लेकिन वो चाहिए अगर नहीं है तो, वरना मैं ढूंढ रहा हूँ। Thank you.

And will inventory show gallons too? There's parts, there's oil, and there should be oil gallon. I haven't seen it yet; we need it if it isn't there, otherwise I'm still looking. Thank you.

### 5. Dec 3, 6:52 pm
> Good morning Neeraj, I think MHSW वाला feature looks like काम कर रहा है। आज पूरा दिन लड़कियों को मैंने बोला है कि test करते रहें। लेकिन एक चीज़, जो oil price, tier and package price है, वो combine नहीं हो रहा। उसको भी देख लेना कि combine price हो जाए। Thank you.

Good morning Neeraj, the MHSW feature looks like it is working. I've told the girls to keep testing all day. But one thing: oil price, tier and package price are not combining. Please look at it so it becomes one combined price.

### 6. Dec 3, 6:52 pm
> एक जो customer की statement थी, हमने add की, उसमें जो received money यह था, लेकिन हम just outstanding 30 days, 60 days, वो ही दिखाना, हमने last couple time बात की थी। अगर वो देख लेना क्योंकि यह नया month है, हम अभी statement भेज रहे हैं, तो वो भी test हो जाएगी, वरना फिर next month तक चला जाएगा।

The customer statement we added has the money received on it, but we should show just the outstanding, 30 days, 60 days. We talked about it the last couple of times. Please look at it, because it is a new month and we are sending statements now, so it gets tested too; otherwise it goes to next month.

### 7. Dec 3, 6:57 pm
> नीरज, एक और बात, MHSW वाली में जब हम gallon choose करते हैं, वो calculate सब ठीक कर रही है, लेकिन MHSW की और gallon quantity की line package से पहले आ जाती है, तो थोड़ा confusion होता रहेगा। पहले package आता है, फिर package वाले filter, फिर नीचे बाकी lines। लेकिन gallon choose करते हैं तो reverse हो जाती है: सबसे पहले gallon environment, फिर package और उसके filter। Please देख लेना कि bulk oil वाली sequence में ही आए। Thank you.

Neeraj, one more thing about MHSW: when we choose gallon, it calculates everything correctly, but the MHSW and gallon quantity line comes before the package, which will keep causing confusion. Normally the package comes first, then its filters, then the other lines. With gallon it reverses: first the gallon environmental charge, then the package and its filters. Please make it the same order as bulk oil.
