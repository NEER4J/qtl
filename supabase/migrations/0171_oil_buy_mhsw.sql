-- 0171_oil_buy_mhsw.sql
--
-- MHSW we PAY when buying oil (client 2026-12-02: "when we buy gallons we pay
-- MHSW on that too"; Westpier bill 00547815 charges EHC Ontario at $0.22 a
-- litre). Parts already have a Buy MHSW; oils had none, so staff typed it on
-- every expense line.
--
-- An expense oil line now starts with this in its MHSW box (still editable):
-- per jug for gallon, per litre for bulk. Both start at 0 — the client sets
-- them on Settings → Pricing → Oil types.

alter table public.oil_types
  add column if not exists mhsw_buy_per_litre numeric(10,4) not null default 0,
  add column if not exists mhsw_buy_per_jug   numeric(10,2) not null default 0;

alter table public.oil_types
  drop constraint if exists oil_types_mhsw_buy_check;
alter table public.oil_types
  add constraint oil_types_mhsw_buy_check check (mhsw_buy_per_litre >= 0 and mhsw_buy_per_jug >= 0);

comment on column public.oil_types.mhsw_buy_per_litre is 'MHSW the vendor bills per litre of this oil bought in bulk (0171).';
comment on column public.oil_types.mhsw_buy_per_jug is 'MHSW the vendor bills per jug of this oil (0171).';
