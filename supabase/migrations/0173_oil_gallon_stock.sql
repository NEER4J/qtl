-- 0173_oil_gallon_stock.sql
--
-- Gallon (jug) stock, counted apart from bulk oil (client voice note
-- 2026-12-03: "Inventory has parts and oil; there should be oil gallon too").
-- Gallon and bulk are two part numbers with separate inventory (call 2026-11-19),
-- so jugs are NOT litres divided by jug size.
--
--   * oil_location_jugs: one row per (oil, location), qty = jugs on the shelf.
--     Same view / edit rules as oil_location_stock (0098).
--   * A gallon line on an expense (buying jugs) ADDS jugs; a standalone gallon
--     line on a sales job REMOVES jugs. Before this both were converted to
--     litres (0132 / 0149) and landed in the bulk balance.
--   * Bulk and retail lines, and oil inside a package (its quantity is litres),
--     still move oil_location_stock exactly as before.
--
-- Rolling out safely: an oil with NO jug row at a location is "not counted yet".
-- A sale never creates the row and never goes short on it; counting starts when
-- someone enters a starting count (Inventory > Oil gallons) or records a gallon
-- purchase. Jugs never go below zero.
--
-- Past gallon purchases and sales were already folded into litres; they stay
-- there. Re-count litres on the Oils tab if that figure needs correcting.
--
-- Stock transfers (0167) still move litres only.

create table if not exists public.oil_location_jugs (
  oil_type_id uuid not null references public.oil_types(id)  on delete cascade,
  location_id uuid not null references public.locations(id)  on delete cascade,
  qty         numeric(12,2) not null default 0 check (qty >= 0),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id),
  primary key (oil_type_id, location_id)
);

create index if not exists oil_location_jugs_location_idx
  on public.oil_location_jugs (location_id);

alter table public.oil_location_jugs enable row level security;

drop policy if exists oil_location_jugs_select on public.oil_location_jugs;
create policy oil_location_jugs_select on public.oil_location_jugs
  for select to authenticated
  using (true);

drop policy if exists oil_location_jugs_write on public.oil_location_jugs;
create policy oil_location_jugs_write on public.oil_location_jugs
  for all to authenticated
  using (private.can_edit_inventory())
  with check (private.can_edit_inventory());

drop trigger if exists trg_touch_oil_location_jugs on public.oil_location_jugs;
create trigger trg_touch_oil_location_jugs
  before update on public.oil_location_jugs
  for each row execute function public.set_updated_at();

drop trigger if exists trg_oil_location_jugs_audit on public.oil_location_jugs;
create trigger trg_oil_location_jugs_audit
  after insert or update or delete on public.oil_location_jugs
  for each row execute function public.audit_row();

-- ============================================================================
-- Expenses: a gallon oil line adds JUGS (was: litres = jugs x jug size, 0132)
-- ============================================================================
create or replace function public.sync_expense_item_stock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_loc   uuid;
  v_delta integer;
  v_oil_delta numeric(12,2);
begin
  -- Reverse the OLD line's stock (DELETE or UPDATE).
  if tg_op in ('DELETE', 'UPDATE') then
    if old.part_id is not null then
      select location_id into v_loc from public.expenses where id = old.expense_id;
      v_delta := round(coalesce(old.quantity, 0))::integer;
      if v_loc is not null and v_delta <> 0 then
        update public.part_location_stock
           set qty = greatest(0, qty - v_delta)
         where part_id = old.part_id and location_id = v_loc;
      end if;
    elsif old.oil_type_id is not null then
      select location_id into v_loc from public.expenses where id = old.expense_id;
      v_oil_delta := coalesce(old.quantity, 0);
      if v_loc is not null and v_oil_delta <> 0 then
        if old.oil_container = 'gallon' then
          update public.oil_location_jugs
             set qty = greatest(0, qty - v_oil_delta)
           where oil_type_id = old.oil_type_id and location_id = v_loc;
        else
          update public.oil_location_stock
             set qty = greatest(0, qty - v_oil_delta)
           where oil_type_id = old.oil_type_id and location_id = v_loc;
        end if;
      end if;
    end if;
  end if;

  -- Apply the NEW line's stock (INSERT or UPDATE).
  if tg_op in ('INSERT', 'UPDATE') then
    if new.part_id is not null then
      select location_id into v_loc from public.expenses where id = new.expense_id;
      v_delta := round(coalesce(new.quantity, 0))::integer;
      if v_loc is not null and v_delta <> 0 then
        insert into public.part_location_stock (part_id, location_id, qty)
        values (new.part_id, v_loc, v_delta)
        on conflict (part_id, location_id)
        do update set qty = greatest(0, public.part_location_stock.qty + v_delta);
      end if;
    elsif new.oil_type_id is not null then
      select location_id into v_loc from public.expenses where id = new.expense_id;
      v_oil_delta := coalesce(new.quantity, 0);
      if v_loc is not null and v_oil_delta <> 0 then
        if new.oil_container = 'gallon' then
          insert into public.oil_location_jugs (oil_type_id, location_id, qty)
          values (new.oil_type_id, v_loc, greatest(0, v_oil_delta))
          on conflict (oil_type_id, location_id)
          do update set qty = greatest(0, public.oil_location_jugs.qty + v_oil_delta);
        else
          insert into public.oil_location_stock (oil_type_id, location_id, qty)
          values (new.oil_type_id, v_loc, greatest(0, v_oil_delta))
          on conflict (oil_type_id, location_id)
          do update set qty = greatest(0, public.oil_location_stock.qty + v_oil_delta);
        end if;
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.sync_expense_item_stock() from public;

drop trigger if exists trg_sync_expense_item_stock on public.expense_items;
create trigger trg_sync_expense_item_stock
  after insert or update or delete on public.expense_items
  for each row execute function public.sync_expense_item_stock();

-- ============================================================================
-- Sales: a standalone gallon oil line removes JUGS (was: jugs x jug size in
-- litres, 0149). A return (negative price) puts jugs back. Parts, bulk, retail
-- and package oil are exactly as in 0149.
-- ============================================================================
create or replace function public.sync_sales_job_item_stock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_loc       uuid;
  v_job_id    uuid;
  v_override  boolean := false;
  v_delta     integer;
  v_oil_delta numeric(12,2);
begin
  v_job_id := coalesce(new.sales_job_id, old.sales_job_id);
  select sj.location_id, coalesce(sj.stock_override, false)
    into v_loc, v_override
    from public.sales_jobs sj
   where sj.id = v_job_id;

  -- Reverse the OLD line (DELETE or UPDATE).
  if tg_op in ('DELETE', 'UPDATE') and not coalesce(old.is_customer_supplied, false) then
    if old.part_id is not null then
      v_delta := round(coalesce(old.quantity, 0))::integer;      -- undo a sale = add qty back
      if coalesce(old.unit_price, 0) < 0 then v_delta := -v_delta; end if; -- undo a return = remove
      if v_loc is not null and v_delta <> 0 then
        if v_override then
          insert into public.part_location_stock (part_id, location_id, qty)
          values (old.part_id, v_loc, v_delta)
          on conflict (part_id, location_id)
          do update set qty = public.part_location_stock.qty + v_delta;
        else
          insert into public.part_location_stock (part_id, location_id, qty)
          values (old.part_id, v_loc, greatest(0, v_delta))
          on conflict (part_id, location_id)
          do update set qty = greatest(0, public.part_location_stock.qty + v_delta);
        end if;
      end if;
    elsif old.oil_type_id is not null then
      v_oil_delta := coalesce(old.quantity, 0);
      if coalesce(old.unit_price, 0) < 0 then v_oil_delta := -v_oil_delta; end if;
      if v_loc is not null and v_oil_delta <> 0 then
        if old.oil_container = 'gallon' and old.package_group is null then
          -- Jugs: only where they are being counted (a row exists).
          update public.oil_location_jugs
             set qty = greatest(0, qty + v_oil_delta)
           where oil_type_id = old.oil_type_id and location_id = v_loc;
        elsif v_override then
          insert into public.oil_location_stock (oil_type_id, location_id, qty)
          values (old.oil_type_id, v_loc, v_oil_delta)
          on conflict (oil_type_id, location_id)
          do update set qty = public.oil_location_stock.qty + v_oil_delta;
        else
          insert into public.oil_location_stock (oil_type_id, location_id, qty)
          values (old.oil_type_id, v_loc, greatest(0, v_oil_delta))
          on conflict (oil_type_id, location_id)
          do update set qty = greatest(0, public.oil_location_stock.qty + v_oil_delta);
        end if;
      end if;
    end if;
  end if;

  -- Apply the NEW line (INSERT or UPDATE).
  if tg_op in ('INSERT', 'UPDATE') and not coalesce(new.is_customer_supplied, false) then
    if new.part_id is not null then
      v_delta := round(coalesce(new.quantity, 0))::integer;      -- a sale removes qty
      if coalesce(new.unit_price, 0) >= 0 then v_delta := -v_delta; end if; -- return keeps +qty
      if v_loc is not null and v_delta <> 0 then
        if v_override then
          insert into public.part_location_stock (part_id, location_id, qty)
          values (new.part_id, v_loc, v_delta)
          on conflict (part_id, location_id)
          do update set qty = public.part_location_stock.qty + v_delta;
        else
          insert into public.part_location_stock (part_id, location_id, qty)
          values (new.part_id, v_loc, greatest(0, v_delta))
          on conflict (part_id, location_id)
          do update set qty = greatest(0, public.part_location_stock.qty + v_delta);
        end if;
      end if;
    elsif new.oil_type_id is not null then
      v_oil_delta := coalesce(new.quantity, 0);                  -- a sale removes
      if coalesce(new.unit_price, 0) >= 0 then v_oil_delta := -v_oil_delta; end if;
      if v_loc is not null and v_oil_delta <> 0 then
        if new.oil_container = 'gallon' and new.package_group is null then
          update public.oil_location_jugs
             set qty = greatest(0, qty + v_oil_delta)
           where oil_type_id = new.oil_type_id and location_id = v_loc;
        elsif v_override then
          insert into public.oil_location_stock (oil_type_id, location_id, qty)
          values (new.oil_type_id, v_loc, v_oil_delta)
          on conflict (oil_type_id, location_id)
          do update set qty = public.oil_location_stock.qty + v_oil_delta;
        else
          insert into public.oil_location_stock (oil_type_id, location_id, qty)
          values (new.oil_type_id, v_loc, greatest(0, v_oil_delta))
          on conflict (oil_type_id, location_id)
          do update set qty = greatest(0, public.oil_location_stock.qty + v_oil_delta);
        end if;
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.sync_sales_job_item_stock() from public;

drop trigger if exists trg_sync_sales_job_item_stock on public.sales_job_items;
create trigger trg_sync_sales_job_item_stock
  after insert or update or delete on public.sales_job_items
  for each row execute function public.sync_sales_job_item_stock();
