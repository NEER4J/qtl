-- 0170_oil_sell_options.sql
--
-- Each oil (and coolant) is sold three ways — Bulk, Gallon, Retail — and each
-- way has its own part number, price and MHSW (client call 2026-11-30: "bulk
-- and gallon part numbers are different", "gallon MHSW is different from
-- bulk", "a customer taking an extra one or two litres pays a different
-- price"). The sales job asks which one is sold.
--
-- oil_types gets, per option:
--   *_part_number   printed on the job / invoice line. Bulk starts as the oil's
--                   code, the others start empty.
--   *_price         this oil's own sell price. NULL = not set: the oil group's
--                   price is used, exactly as before (bulk per litre, gallon per
--                   jug, retail per litre — retail falls back to the group's
--                   retail price from 0157).
--   mhsw_*          MHSW charged on the job's automatic "MHSW — oil" line:
--                   bulk and retail per litre, gallon per jug. Bulk and retail
--                   start at the 0169 per-litre rate (app_settings
--                   .mhsw_oil_per_litre, $0.06) so no oil line charges less MHSW
--                   than today; gallon starts at 0 for the client to set.
--
-- sales_job_items.oil_container may now be 'retail' (litres, like bulk — the
-- stock trigger only scales 'gallon'). An oil change's own container
-- (sales_jobs.oil_container) stays bulk or gallon; litres past the engine's
-- capacity go on a retail line.
--
-- The 0169 setting app_settings.mhsw_oil_per_litre stays as the fallback for an
-- oil with no bulk MHSW of its own.

alter table public.oil_types
  add column if not exists bulk_part_number   text,
  add column if not exists gallon_part_number text,
  add column if not exists retail_part_number text,
  add column if not exists bulk_price_per_litre   numeric(10,4),
  add column if not exists gallon_price_per_jug   numeric(10,2),
  add column if not exists retail_price_per_litre numeric(10,4),
  add column if not exists mhsw_bulk_per_litre    numeric(10,4) not null default 0,
  add column if not exists mhsw_gallon_per_jug    numeric(10,2) not null default 0,
  add column if not exists mhsw_retail_per_litre  numeric(10,4) not null default 0;

alter table public.oil_types
  drop constraint if exists oil_types_sell_options_check;
alter table public.oil_types
  add constraint oil_types_sell_options_check check (
    coalesce(bulk_price_per_litre, 0) >= 0
    and coalesce(gallon_price_per_jug, 0) >= 0
    and coalesce(retail_price_per_litre, 0) >= 0
    and mhsw_bulk_per_litre >= 0
    and mhsw_gallon_per_jug >= 0
    and mhsw_retail_per_litre >= 0
  );

-- Starting values (only rows never set — safe to re-run).
update public.oil_types
   set bulk_part_number = code
 where bulk_part_number is null;

do $$
declare
  v_rate numeric(10,4) := 0.06;
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'app_settings' and column_name = 'mhsw_oil_per_litre'
  ) then
    select coalesce(mhsw_oil_per_litre, 0.06) into v_rate from public.app_settings where id = 1;
  end if;
  update public.oil_types
     set mhsw_bulk_per_litre = v_rate,
         mhsw_retail_per_litre = v_rate
   where mhsw_bulk_per_litre = 0 and mhsw_retail_per_litre = 0 and mhsw_gallon_per_jug = 0;
end $$;

comment on column public.oil_types.bulk_part_number is 'Part number printed on a bulk line of this oil (0170).';
comment on column public.oil_types.gallon_part_number is 'Part number printed on a gallon (jug) line of this oil (0170).';
comment on column public.oil_types.retail_part_number is 'Part number printed on a retail line of this oil (0170).';
comment on column public.oil_types.bulk_price_per_litre is 'This oil''s own bulk price per litre. NULL = the oil group''s price (0170).';
comment on column public.oil_types.gallon_price_per_jug is 'This oil''s own price per jug. NULL = the oil group''s price (0170).';
comment on column public.oil_types.retail_price_per_litre is 'This oil''s own retail price per litre. NULL = the oil group''s retail price (0170).';
comment on column public.oil_types.mhsw_bulk_per_litre is 'MHSW per litre on a bulk line (0170).';
comment on column public.oil_types.mhsw_gallon_per_jug is 'MHSW per jug on a gallon line (0170).';
comment on column public.oil_types.mhsw_retail_per_litre is 'MHSW per litre on a retail line (0170).';

-- Job lines may be retail.
alter table public.sales_job_items
  drop constraint if exists sales_job_items_oil_container_check;
alter table public.sales_job_items
  add constraint sales_job_items_oil_container_check
  check (oil_container is null or oil_container in ('bulk', 'gallon', 'retail'));

comment on column public.sales_job_items.oil_container is
  'bulk (qty in litres), gallon (qty in jugs) or retail (qty in litres, 0170) for an oil line. NULL = legacy row, treated as litres (0149).';
