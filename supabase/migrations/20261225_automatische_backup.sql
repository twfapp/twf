-- Automatische back-up van TWF.
-- Elke zondagnacht (pg_cron) maakt de database per gebruiker één kopie van trades, geldstromen, rekeningen en alles uit bt_items
-- (dagboek, doelen, plan, forwardtest, sessies, Orion-chats, instellingen). Je ziet alleen je eigen back-ups en kunt ze niet wijzigen.
-- Terugzetten verwijdert nooit iets en maakt eerst zelf een kopie van de stand van dat moment.
-- Niet in de back-up: foto's (alleen de verwijzing ernaar), koersdata, nieuws en de aangemelde apparaten (jpush) en sync-stand (jsync).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists public.backups (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  reason text not null default 'auto' check (reason in ('auto','manual','restore')),
  counts jsonb not null default '{}'::jsonb,
  bytes integer not null default 0,
  data jsonb not null
);
create index if not exists backups_user_idx on public.backups (user_id, created_at desc);
alter table public.backups enable row level security;
revoke all on public.backups from anon, authenticated;
grant select, delete on public.backups to authenticated;
drop policy if exists "Eigen back-ups lezen" on public.backups;
create policy "Eigen back-ups lezen" on public.backups for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "Eigen back-ups verwijderen" on public.backups;
create policy "Eigen back-ups verwijderen" on public.backups for delete to authenticated using ((select auth.uid()) = user_id);

-- Alles van één gebruiker als JSON.
create or replace function private.backup_collect(p_uid uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('v', 1,
    'live_accounts', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.live_accounts x where x.user_id = p_uid),
    'settings',      (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.settings x where x.user_id = p_uid),
    'trades',        (select coalesce(jsonb_agg(to_jsonb(x) order by x.date), '[]'::jsonb) from public.trades x where x.user_id = p_uid),
    'payouts',       (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.payouts x where x.user_id = p_uid),
    'adjustments',   (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.adjustments x where x.user_id = p_uid),
    'bt_items',      (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.bt_items x where x.user_id = p_uid and x.kind not in ('jpush','jsync')))
$$;

-- Eén back-up maken en oude opruimen. Bewaard blijven: de laatste 8 weken, plus van elke maand de laatste (12 maanden),
-- de laatste 5 die je zelf maakte en de laatste 5 van vlak vóór het terugzetten.
create or replace function private.backup_make(p_uid uuid, p_reason text) returns bigint
language plpgsql set search_path = '' as $$
declare d jsonb := private.backup_collect(p_uid); c jsonb; new_id bigint;
begin
  select jsonb_object_agg(k, n) into c from (
    select e.key as k, case when jsonb_typeof(e.value) = 'array' then jsonb_array_length(e.value) else 0 end as n from jsonb_each(d) e where e.key <> 'bt_items'
    union all
    select i->>'kind', count(*)::int from jsonb_array_elements(d->'bt_items') i group by 1) s where n > 0;
  if c is null then return null; end if;
  insert into public.backups (user_id, reason, counts, bytes, data)
    values (p_uid, p_reason, c, octet_length(d::text), d) returning id into new_id;
  delete from public.backups b using (
    select id, reason, created_at,
      row_number() over (partition by reason order by created_at desc, id desc) as rn,
      row_number() over (partition by reason, date_trunc('month', created_at) order by created_at desc, id desc) as rm
    from public.backups where user_id = p_uid) r
  where b.id = r.id and case when r.reason = 'auto'
    then r.rn > 8 and (r.rm > 1 or r.created_at < now() - interval '12 months')
    else r.rn > 5 end;
  return new_id;
end $$;

-- Wekelijkse ronde. Gaat het bij één gebruiker mis, dan gaan de anderen gewoon door.
create or replace function private.backup_weekly() returns integer
language plpgsql set search_path = '' as $$
declare u record; n integer := 0;
begin
  for u in select id from auth.users loop
    begin
      if private.backup_make(u.id, 'auto') is not null then n := n + 1; end if;
    exception when others then raise warning 'back-up mislukt voor %: %', u.id, sqlerrm;
    end;
  end loop;
  return n;
end $$;

-- Vergelijken (p_write = false) of terugzetten (p_write = true).
-- p_over = false: alleen wat nu ontbreekt. p_over = true: ook wat sindsdien veranderd is krijgt de inhoud uit de back-up.
-- Rekeningen en instellingen van de MT5-koppeling worden nooit overschreven, alleen aangevuld als ze weg zijn.
create or replace function private.backup_apply(p_uid uuid, p_data jsonb, p_over boolean, p_write boolean) returns jsonb
language plpgsql set search_path = '' as $$
declare mis jsonb := '{}'::jsonb; chg jsonb := '{}'::jsonb; n integer; r record; new_acc uuid[];
begin
  if p_data is null or jsonb_typeof(p_data->'bt_items') is distinct from 'array' or jsonb_typeof(p_data->'trades') is distinct from 'array' then
    raise exception 'Dit is geen geldige TWF-back-up';
  end if;

  -- rekeningen
  select coalesce(array_agg(b.id), '{}') into new_acc from jsonb_populate_recordset(null::public.live_accounts, coalesce(p_data->'live_accounts','[]'::jsonb)) b
    where b.id is not null and not exists (select 1 from public.live_accounts t where t.id = b.id);
  if cardinality(new_acc) > 0 then mis := mis || jsonb_build_object('live_accounts', cardinality(new_acc)); end if;
  if p_write then
    insert into public.live_accounts
      select x.* from jsonb_populate_recordset(null::public.live_accounts, coalesce(p_data->'live_accounts','[]'::jsonb)) b,
        lateral jsonb_populate_record(b, jsonb_build_object('user_id', p_uid, 'api_key', coalesce(b.api_key, gen_random_uuid()), 'created_at', coalesce(b.created_at, now()))) x
      where b.id = any(new_acc)
      on conflict do nothing;
  end if;

  -- instellingen van het journal
  if jsonb_array_length(coalesce(p_data->'settings','[]'::jsonb)) > 0 and not exists (select 1 from public.settings where user_id = p_uid) then
    mis := mis || jsonb_build_object('settings', 1);
    if p_write then
      insert into public.settings
        select x.* from jsonb_populate_recordset(null::public.settings, p_data->'settings') b,
          lateral jsonb_populate_record(b, jsonb_build_object('user_id', p_uid, 'api_key', coalesce(b.api_key, gen_random_uuid()), 'lock_pin', coalesce(b.lock_pin, '0000'))) x
        limit 1
        on conflict do nothing;
    end if;
  end if;

  -- trades; dezelfde trade kan na een nieuwe MT5-sync een ander id hebben (trades_no_duplicates)
  select count(*) into n from jsonb_populate_recordset(null::public.trades, p_data->'trades') b
    where not exists (select 1 from public.trades t where t.id = b.id)
      and not exists (select 1 from public.trades t where t.user_id = p_uid and t.pair = b.pair and t.dir = b.dir and t.pnl = b.pnl and t.date = b.date);
  if n > 0 then mis := mis || jsonb_build_object('trades', n); end if;
  select count(*) into n from jsonb_populate_recordset(null::public.trades, p_data->'trades') b join public.trades t on t.id = b.id and t.user_id = p_uid
    where to_jsonb(t) - 'user_id' - 'created_at' - 'account_id' is distinct from to_jsonb(b) - 'user_id' - 'created_at' - 'account_id';
  if n > 0 then chg := chg || jsonb_build_object('trades', n); end if;
  if p_write then
    if p_over then
      for r in select b.* from jsonb_populate_recordset(null::public.trades, p_data->'trades') b join public.trades t on t.id = b.id and t.user_id = p_uid
          where to_jsonb(t) - 'user_id' - 'created_at' - 'account_id' is distinct from to_jsonb(b) - 'user_id' - 'created_at' - 'account_id'
      loop
        begin
          update public.trades t set date = r.date, open_time = r.open_time, pair = r.pair, dir = r.dir, lots = r.lots, entry = r.entry, exit_price = r.exit_price,
            sl = r.sl, tp = r.tp, pnl = r.pnl, rr = r.rr, setup = r.setup, note = r.note, photo_url = r.photo_url, had_plan = r.had_plan, raw = r.raw
            where t.id = r.id and t.user_id = p_uid;
        exception when unique_violation then null; -- dezelfde trade staat er al onder een ander id
        end;
      end loop;
    end if;
    insert into public.trades
      select x.* from jsonb_populate_recordset(null::public.trades, p_data->'trades') b,
        lateral jsonb_populate_record(b, jsonb_build_object('user_id', p_uid, 'created_at', coalesce(b.created_at, now()),
          'account_id', (select a.id from public.live_accounts a where a.id = b.account_id and a.user_id = p_uid))) x
      on conflict do nothing;
    -- hoort een trade bij een rekening die net is teruggezet, dan ook die koppeling herstellen
    update public.trades t set account_id = b.account_id from jsonb_populate_recordset(null::public.trades, p_data->'trades') b
      where t.id = b.id and t.user_id = p_uid and t.account_id is null and b.account_id = any(new_acc)
        and exists (select 1 from public.live_accounts a where a.id = b.account_id and a.user_id = p_uid);
  end if;

  -- opnames
  select count(*) into n from jsonb_populate_recordset(null::public.payouts, coalesce(p_data->'payouts','[]'::jsonb)) b where not exists (select 1 from public.payouts t where t.id = b.id);
  if n > 0 then mis := mis || jsonb_build_object('payouts', n); end if;
  select count(*) into n from jsonb_populate_recordset(null::public.payouts, coalesce(p_data->'payouts','[]'::jsonb)) b join public.payouts t on t.id = b.id and t.user_id = p_uid
    where (t.amount, t.date, t.note) is distinct from (b.amount, b.date, b.note);
  if n > 0 then chg := chg || jsonb_build_object('payouts', n); end if;
  if p_write then
    if p_over then
      update public.payouts t set amount = b.amount, date = b.date, note = b.note from jsonb_populate_recordset(null::public.payouts, coalesce(p_data->'payouts','[]'::jsonb)) b
        where t.id = b.id and t.user_id = p_uid;
    end if;
    insert into public.payouts
      select x.* from jsonb_populate_recordset(null::public.payouts, coalesce(p_data->'payouts','[]'::jsonb)) b,
        lateral jsonb_populate_record(b, jsonb_build_object('user_id', p_uid, 'created_at', coalesce(b.created_at, now()),
          'account_id', (select a.id from public.live_accounts a where a.id = b.account_id and a.user_id = p_uid))) x
      on conflict do nothing;
    update public.payouts t set account_id = b.account_id from jsonb_populate_recordset(null::public.payouts, coalesce(p_data->'payouts','[]'::jsonb)) b
      where t.id = b.id and t.user_id = p_uid and t.account_id is null and b.account_id = any(new_acc)
        and exists (select 1 from public.live_accounts a where a.id = b.account_id and a.user_id = p_uid);
  end if;

  -- stortingen en correcties
  select count(*) into n from jsonb_populate_recordset(null::public.adjustments, coalesce(p_data->'adjustments','[]'::jsonb)) b where not exists (select 1 from public.adjustments t where t.id = b.id);
  if n > 0 then mis := mis || jsonb_build_object('adjustments', n); end if;
  select count(*) into n from jsonb_populate_recordset(null::public.adjustments, coalesce(p_data->'adjustments','[]'::jsonb)) b join public.adjustments t on t.id = b.id and t.user_id = p_uid
    where (t.kind, t.amount, t.date, t.note) is distinct from (b.kind, b.amount, b.date, b.note);
  if n > 0 then chg := chg || jsonb_build_object('adjustments', n); end if;
  if p_write then
    if p_over then
      update public.adjustments t set kind = b.kind, amount = b.amount, date = b.date, note = b.note from jsonb_populate_recordset(null::public.adjustments, coalesce(p_data->'adjustments','[]'::jsonb)) b
        where t.id = b.id and t.user_id = p_uid;
    end if;
    insert into public.adjustments
      select x.* from jsonb_populate_recordset(null::public.adjustments, coalesce(p_data->'adjustments','[]'::jsonb)) b,
        lateral jsonb_populate_record(b, jsonb_build_object('user_id', p_uid, 'created_at', coalesce(b.created_at, now()),
          'account_id', (select a.id from public.live_accounts a where a.id = b.account_id and a.user_id = p_uid))) x
      on conflict do nothing;
    update public.adjustments t set account_id = b.account_id from jsonb_populate_recordset(null::public.adjustments, coalesce(p_data->'adjustments','[]'::jsonb)) b
      where t.id = b.id and t.user_id = p_uid and t.account_id is null and b.account_id = any(new_acc)
        and exists (select 1 from public.live_accounts a where a.id = b.account_id and a.user_id = p_uid);
  end if;

  -- dagboek, doelen, plan, sessies, chats enz.
  select mis || coalesce(jsonb_object_agg(kind, c), '{}'::jsonb) into mis from (
    select b.kind, count(*) c from jsonb_populate_recordset(null::public.bt_items, p_data->'bt_items') b
      where b.kind not in ('jpush','jsync') and not exists (select 1 from public.bt_items t where t.user_id = p_uid and t.kind = b.kind and t.id = b.id) group by 1) s;
  select chg || coalesce(jsonb_object_agg(kind, c), '{}'::jsonb) into chg from (
    select b.kind, count(*) c from jsonb_populate_recordset(null::public.bt_items, p_data->'bt_items') b
      join public.bt_items t on t.user_id = p_uid and t.kind = b.kind and t.id = b.id
      where b.kind not in ('jpush','jsync') and case when b.kind = 'jgoals' then t.data - 'pub' is distinct from b.data - 'pub' else t.data is distinct from b.data end group by 1) s;
  if p_write then
    if p_over then
      -- een doel dat nu privé is voor Orion wordt nooit vanzelf weer openbaar
      update public.bt_items t set data = case when b.kind = 'jgoals' and t.data->'pub' is distinct from 'true'::jsonb then b.data || '{"pub":false}'::jsonb else b.data end, updated_at = now() from jsonb_populate_recordset(null::public.bt_items, p_data->'bt_items') b
        where t.user_id = p_uid and t.kind = b.kind and t.id = b.id and b.kind not in ('jpush','jsync') and case when b.kind = 'jgoals' then t.data - 'pub' is distinct from b.data - 'pub' else t.data is distinct from b.data end;
    end if;
    insert into public.bt_items (user_id, kind, id, data, updated_at)
      select p_uid, b.kind, b.id, b.data, coalesce(b.updated_at, now()) from jsonb_populate_recordset(null::public.bt_items, p_data->'bt_items') b
      where b.kind not in ('jpush','jsync') on conflict do nothing;
  end if;

  return jsonb_build_object('missing', mis, 'changed', chg);
end $$;

-- ---------- wat de app mag aanroepen (altijd alleen voor de ingelogde gebruiker) ----------
create or replace function public.backup_now() returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Niet ingelogd'; end if;
  return private.backup_make(auth.uid(), 'manual');
end $$;

create or replace function public.backup_check(p_id bigint default null, p_data jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := p_data;
begin
  if auth.uid() is null then raise exception 'Niet ingelogd'; end if;
  if p_id is not null then select data into d from public.backups where id = p_id and user_id = auth.uid(); end if;
  return private.backup_apply(auth.uid(), d, false, false);
end $$;

create or replace function public.backup_restore(p_id bigint default null, p_data jsonb default null, p_over boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := p_data;
begin
  if auth.uid() is null then raise exception 'Niet ingelogd'; end if;
  if p_id is not null then select data into d from public.backups where id = p_id and user_id = auth.uid(); end if;
  if d is null then raise exception 'Back-up niet gevonden'; end if;
  perform private.backup_make(auth.uid(), 'restore');
  return private.backup_apply(auth.uid(), d, coalesce(p_over, false), true);
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.backup_now(), public.backup_check(bigint, jsonb), public.backup_restore(bigint, jsonb, boolean) from public, anon;
grant execute on function public.backup_now(), public.backup_check(bigint, jsonb), public.backup_restore(bigint, jsonb, boolean) to authenticated;

-- Elke zondag 02:30 UTC (03:30 of 04:30 in Nederland): de markt is dan dicht.
select cron.schedule('twf-backup', '30 2 * * 0', 'select private.backup_weekly()');
