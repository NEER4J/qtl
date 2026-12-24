-- 0174_oil_jug_limits.sql
--
-- Min / max for gallon (jug) stock, per location (client voice note 2026-12-22:
-- "bulk oil lets us enter min and max, the gallons don't").
--
-- Same shape and rules as oil_location_limits (0151), in jugs instead of
-- litres: its own table because managers may edit jug counts but thresholds are
-- policy (owner / co_owner only). NULL = no threshold on that side.

create table if not exists public.oil_location_jug_limits (
  oil_type_id uuid not null references public.oil_types(id)  on delete cascade,
  location_id uuid not null references public.locations(id) on delete cascade,
  min_jugs    integer check (min_jugs >= 0),
  max_jugs    integer check (max_jugs >= 0),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id),
  primary key (oil_type_id, location_id),
  constraint oil_location_jug_limits_min_le_max
    check (min_jugs is null or max_jugs is null or min_jugs <= max_jugs)
);

create index if not exists oil_location_jug_limits_location_idx
  on public.oil_location_jug_limits (location_id);

drop trigger if exists trg_oil_location_jug_limits_updated_at on public.oil_location_jug_limits;
create trigger trg_oil_location_jug_limits_updated_at
  before update on public.oil_location_jug_limits
  for each row execute function public.set_updated_at();

alter table public.oil_location_jug_limits enable row level security;

drop policy if exists oil_location_jug_limits_select on public.oil_location_jug_limits;
create policy oil_location_jug_limits_select on public.oil_location_jug_limits
  for select to authenticated using (true);

drop policy if exists oil_location_jug_limits_write on public.oil_location_jug_limits;
create policy oil_location_jug_limits_write on public.oil_location_jug_limits
  for all to authenticated
  using (private.is_owner())
  with check (private.is_owner());
