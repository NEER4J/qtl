-- 1) Trailer grease "with service / without service" (client 2026-12-23: "trailer
--    with and without service is still pending"). With service = the package
--    price, as today (done together with an oil change). Without service = that
--    price plus this amount. Empty = the package has one price and the job form
--    doesn't ask. The client's price plan: without service = with service + $5.
alter table public.part_packages
  add column if not exists without_service_extra numeric(10,2)
    check (without_service_extra is null or without_service_extra >= 0);

comment on column public.part_packages.without_service_extra is
  'Added to the package price when it is sold without an oil change (0176). Null = one price, no question on the job form.';

update public.part_packages
   set without_service_extra = 5
 where without_service_extra is null
   and active
   and name ilike 'trailer grease%';

-- 2) Pay stubs print each shop's LEGAL company name (client 2026-12-23: "the
--    three locations have different legal names; that is what must be on the pay
--    stub"). Empty = the business name used on invoices, as before.
alter table public.locations
  add column if not exists legal_name text;

comment on column public.locations.legal_name is
  'Legal company name of this shop, printed as the employer on pay stubs (0176). Null = invoice_name.';
