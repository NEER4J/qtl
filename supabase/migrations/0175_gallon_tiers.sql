-- Gallon tiers (client 2026-12-23): "the tier used to go by litres; we moved to
-- gallons and it is missing there. One to five gallons this much, six to ten
-- this much... On gallons it applies to EVERY oil, 15W40, 10W30, 5W40, because
-- gallons are poured by hand; bulk has a pump."
--
-- volume_tiers stays for bulk (by litres). gallon_tiers is the same idea by
-- whole gallons (jugs): the highest min_jugs at or below the jugs the oil change
-- uses. An oil with no gallon tiers keeps using its litre tiers.

create table if not exists public.gallon_tiers (
  id uuid primary key default gen_random_uuid(),
  oil_type_id uuid not null references public.oil_types(id) on delete cascade,
  min_jugs integer not null check (min_jugs >= 1),
  premium numeric(10,2) not null default 0 check (premium >= 0),
  unique (oil_type_id, min_jugs)
);

comment on table public.gallon_tiers is
  'Flat premium on an oil change poured from gallons, by whole jugs, per oil (0175). Falls back to volume_tiers when an oil has none.';

alter table public.gallon_tiers enable row level security;

drop policy if exists gallon_tiers_select on public.gallon_tiers;
create policy gallon_tiers_select on public.gallon_tiers for select to authenticated using (true);
drop policy if exists gallon_tiers_write on public.gallon_tiers;
create policy gallon_tiers_write on public.gallon_tiers for all to authenticated
  using ((select private.is_owner()))
  with check ((select private.is_owner()));

-- Starting amounts, in the brackets the client drew (1-5, 6-10, 11-15): each
-- engine oil's own litre tiers (8 L, 21 L, 39 L). An oil whose litre tiers are
-- all $0 or missing (the 15W40s) starts from the client's original price sheet:
-- $10 / $15 / $20. Editable in Settings > Volume tiers. Only when the table is
-- empty, so running this again never undoes an edit.
insert into public.gallon_tiers (oil_type_id, min_jugs, premium)
select o.id,
       b.min_jugs,
       case
         when exists (select 1 from public.volume_tiers v where v.oil_type_id = o.id and v.premium > 0)
         then coalesce((select v.premium from public.volume_tiers v
                         where v.oil_type_id = o.id and v.min_litres <= b.litres
                         order by v.min_litres desc limit 1), 0)
         else b.sheet_premium
       end
  from public.oil_types o
 cross join (values (1, 8, 10), (6, 21, 15), (11, 39, 20)) as b(min_jugs, litres, sheet_premium)
 where o.active and o.is_engine_oil
   and not exists (select 1 from public.gallon_tiers);

-- oil_change_price: gallon oil is whole jugs x the price of a jug (it multiplied
-- the jug price by LITRES), with the gallon tier. Bulk is unchanged from 0169.
create or replace function public.oil_change_price(
  p_engine_id   uuid,
  p_oil_type_id uuid,
  p_container   text default 'bulk',
  p_option_id   uuid default null
)
returns numeric
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  v_option   uuid;
  v_option_capacity numeric(6,2);
  v_locked   numeric(10,2);
  v_override numeric(10,2);
  v_oil_capacity   numeric(6,2);
  v_unit_cost      numeric(10,4);
  v_jug_litres     numeric(8,4);
  v_jugs           integer;
  v_oil_cost       numeric(12,2);
  v_filter_cost    numeric(12,2) := 0;
  v_service_cost   numeric(12,2) := 0;
  v_tier_premium   numeric(10,2) := 0;
  v_sell numeric(12,2);
begin
  -- An option only counts on its own engine.
  if p_option_id is not null then
    select o.id, o.oil_capacity_litres into v_option, v_option_capacity
      from public.engine_filter_options o
     where o.id = p_option_id and o.engine_type_id = p_engine_id;
  end if;
  if v_option is null and exists (
    select 1 from public.engine_filter_options o where o.engine_type_id = p_engine_id
  ) then
    return null;
  end if;

  -- 0) A live price lock wins over everything.
  select li.locked_price into v_locked
    from public.oil_price_lock_items li
    join public.oil_price_locks l on l.id = li.lock_id
   where l.oil_type_id = p_oil_type_id
     and l.container   = p_container
     and l.lock_until >= (now() at time zone 'America/Toronto')::date
     and li.engine_type_id = p_engine_id
     and li.engine_option_id is not distinct from v_option;
  if v_locked is not null then
    return v_locked;
  end if;

  -- 1) Manual override.
  select sell_price into v_override
    from public.engine_sell_prices
   where engine_type_id = p_engine_id
     and oil_type_id    = p_oil_type_id
     and container      = p_container
     and engine_option_id is not distinct from v_option;
  if v_override is not null then
    return v_override;
  end if;

  -- 2) Cost-up fallback.
  select coalesce(v_option_capacity, oil_capacity_litres) into v_oil_capacity
    from public.engine_types where id = p_engine_id;
  if v_oil_capacity is null or v_oil_capacity <= 0 then return null; end if;

  -- gallon_cost_per_litre holds the cost of one JUG, not of a litre.
  select case when p_container = 'gallon' then gallon_cost_per_litre else bulk_cost_per_litre end,
         litres_per_gallon
    into v_unit_cost, v_jug_litres
    from public.oil_types where id = p_oil_type_id;
  if v_unit_cost is null or v_unit_cost <= 0 then return null; end if;

  if p_container = 'gallon' and v_jug_litres > 0 then
    v_jugs := ceil(v_oil_capacity / v_jug_litres - 0.000001)::integer;
    v_oil_cost := v_unit_cost * v_jugs;
  else
    v_oil_cost := v_unit_cost * v_oil_capacity;
  end if;

  -- Filters at cost; MHSW is charged on its own job line (0169).
  select coalesce(sum(p.cost * ef.quantity), 0),
         coalesce(sum(coalesce(sc.cost, 0) * ef.quantity), 0)
    into v_filter_cost, v_service_cost
    from public.engine_filters ef
    join public.parts p on p.id = ef.part_id
    left join public.service_costs sc on sc.id = p.service_cost_id
   where ef.engine_type_id = p_engine_id
     and ef.engine_option_id is not distinct from v_option;

  if v_jugs is not null
     and exists (select 1 from public.gallon_tiers g where g.oil_type_id = p_oil_type_id) then
    select premium into v_tier_premium
      from public.gallon_tiers
     where oil_type_id = p_oil_type_id
       and min_jugs <= v_jugs
     order by min_jugs desc
     limit 1;
  else
    select premium into v_tier_premium
      from public.volume_tiers
     where oil_type_id = p_oil_type_id
       and min_litres <= v_oil_capacity
     order by min_litres desc
     limit 1;
  end if;

  v_sell := v_oil_cost + v_filter_cost + v_service_cost + coalesce(v_tier_premium, 0);

  -- Guard the .99 trick so we never return -$0.01 for empty cost data.
  if v_sell is null or v_sell <= 0 then return null; end if;

  return ceil(v_sell)::numeric - 0.01;
end;
$$;
