-- v12.11: Supabase sneller en opgeruimd (geen gedragswijziging). Stap 1 en 2 uitgevoerd op 20-12-2026.
-- 1) RLS-regels: auth.uid() één keer per query uitrekenen i.p.v. per rij ((select auth.uid())).
do $$
declare p record; q text; w text; s text;
begin
  for p in select tablename, policyname, qual, with_check from pg_policies
           where schemaname='public' and (qual like '%auth.uid()%' or with_check like '%auth.uid()%')
  loop
    q := replace(replace(p.qual, '(select auth.uid())', 'auth.uid()'), 'auth.uid()', '(select auth.uid())');
    w := replace(replace(p.with_check, '(select auth.uid())', 'auth.uid()'), 'auth.uid()', '(select auth.uid())');
    s := format('alter policy %I on public.%I', p.policyname, p.tablename);
    if q is not null then s := s || format(' using (%s)', q); end if;
    if w is not null then s := s || format(' with check (%s)', w); end if;
    execute s;
  end loop;
end $$;

-- 2) Indexen op koppelingen (foreign keys) van payouts en adjustments.
create index if not exists adjustments_user_id_idx on public.adjustments (user_id);
create index if not exists adjustments_account_id_idx on public.adjustments (account_id);
create index if not exists payouts_user_id_idx on public.payouts (user_id);
create index if not exists payouts_account_id_idx on public.payouts (account_id);

-- 3) (Pas uitvoeren na akkoord van Floris; alle 52 rijen staan ook in trades.) Oude back-uptabel van 13-12-2026 (kopie van trades van vóór een herstel) opruimen.
drop table if exists public.backup_trades_20261213;
