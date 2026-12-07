-- B2B group bookings, drop 2 (Hayley's process doc, 7 Dec 2026): final numbers.
-- 37 days before departure the partner gets a private link to a form (no login), due 30 days before departure, with a
-- reminder on the due day if it's still outstanding; Hayley and Adel are cc'd on both. The answers land here for them
-- to check and add free places, upgrades and notes. Passport number and date of birth are deleted the day after the
-- trip ends, or once the quote is cancelled (Charlie, 7 Dec 2026).
-- The partner never touches this table: the final-numbers Edge Function reads and writes it by token.

create table if not exists public.final_numbers (
  id                   uuid primary key default gen_random_uuid(),
  quote_id             uuid not null unique references public.quotes(id) on delete cascade,
  -- 244 random bits: the partner's private link is /f/<token>
  token                text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  trip                 jsonb not null default '{}'::jsonb,     -- final travellers, tour leader, extras, 18+ confirmation, notes
  guests               jsonb not null default '[]'::jsonb,     -- one object per guest (see _shared/final-numbers.ts)
  staff                jsonb not null default '{}'::jsonb,     -- Hayley + Adel's additions: free places, upgrades, notes
  partner_saved_at     timestamptz,
  submitted_at         timestamptz,                            -- the partner pressed Send
  staff_notified_at    timestamptz,
  request_sent_at      timestamptz,                            -- the form email (37 days out, or sent by hand)
  request_sent_to      text[],
  reminder_sent_at     timestamptz,
  passports_deleted_at timestamptz,
  created_by           uuid references auth.users(id) on delete set null default auth.uid(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
alter table public.final_numbers enable row level security;
-- head office, sales and admin only (passport numbers); GMs and viewers never see it
drop policy if exists "quoting roles manage final numbers" on public.final_numbers;
create policy "quoting roles manage final numbers" on public.final_numbers
  for all using (public.can_quote(auth.uid())) with check (public.can_quote(auth.uid()));
drop trigger if exists final_numbers_updated on public.final_numbers;
create trigger final_numbers_updated before update on public.final_numbers
  for each row execute function public.set_updated_at();

-- Passport deletion ---------------------------------------------------------------------------------------------------
-- Checkout day of the accepted version: the day after its last dated night.
create or replace function public.final_numbers_trip_end(p_quote_id uuid)
returns date language sql stable security definer set search_path = public as $$
  select max((d->>'date')::date) + 1
  from quotes q
  join quote_versions v on v.id = q.accepted_version_id
  cross join lateral jsonb_array_elements(v.days) d
  where q.id = p_quote_id and coalesce(d->>'date', '') <> ''
$$;
revoke all on function public.final_numbers_trip_end(uuid) from public, anon;
grant execute on function public.final_numbers_trip_end(uuid) to authenticated;

create or replace function public.final_numbers_strip(p_guests jsonb)
returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(g - 'passport_no' - 'dob' order by i), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_guests, '[]'::jsonb)) with ordinality as t(g, i)
$$;

-- Daily from pg_cron: the day after checkout, or as soon as the quote is cancelled.
create or replace function public.final_numbers_purge_due()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update final_numbers f
     set guests = final_numbers_strip(f.guests), passports_deleted_at = now()
   where f.passports_deleted_at is null
     and (exists (select 1 from quotes q where q.id = f.quote_id and q.status::text = 'cancelled')
          or final_numbers_trip_end(f.quote_id) < current_date);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.final_numbers_purge_due() from public, anon, authenticated;

-- The "Delete passport details now" button on the staff page.
create or replace function public.final_numbers_delete_passports(p_quote_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not can_quote(auth.uid()) then raise exception 'final numbers are not available for this role'; end if;
  update final_numbers set guests = final_numbers_strip(guests), passports_deleted_at = now() where quote_id = p_quote_id;
end $$;
revoke all on function public.final_numbers_delete_passports(uuid) from public, anon;
grant execute on function public.final_numbers_delete_passports(uuid) to authenticated;

-- Daily jobs ------------------------------------------------------------------------------------------------------------
-- 01:00 UTC = 08:00 Bangkok. The emails only go while sync_config b2b_final_numbers_auto is 'on' (off until Charlie
-- says go). verify_jwt is off on final-numbers: the cron step only sends what is due that day, once.
insert into public.sync_config (key, value) values ('b2b_final_numbers_auto', 'off') on conflict (key) do nothing;

select cron.unschedule('final-numbers-daily') where exists (select 1 from cron.job where jobname = 'final-numbers-daily');
select cron.schedule('final-numbers-daily', '0 1 * * *', $cron$
  select net.http_post(
    url := 'https://avftyexxqyykppzmrjxn.supabase.co/functions/v1/final-numbers',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body := jsonb_build_object('action', 'cron'),
    timeout_milliseconds := 60000)
$cron$);

select cron.unschedule('final-numbers-purge-daily') where exists (select 1 from cron.job where jobname = 'final-numbers-purge-daily');
select cron.schedule('final-numbers-purge-daily', '30 1 * * *', $cron$ select public.final_numbers_purge_due() $cron$);
