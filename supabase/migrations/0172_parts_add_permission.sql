-- 0172_parts_add_permission.sql
--
-- Parts get three permission levels (client voice note 2026-12-17: "view only,
-- view + add, view + add + edit"). 0168 already lets someone with the page
-- 'settings_pricing_parts' and the action 'settings_pricing_parts.update' write
-- parts (that is the top level: add, change, deactivate). This adds the middle
-- level: the page plus the new action 'settings_pricing_parts.add' may INSERT
-- parts, nothing else. Policies are permissive, so this sits beside parts_write.
--
-- Needs private.has_page (0168) and private.has_action (0165).

drop policy if exists parts_insert_add on public.parts;
create policy parts_insert_add on public.parts for insert to authenticated
  with check (
    private.has_page('settings_pricing_parts')
    and private.has_action('settings_pricing_parts.add')
  );
