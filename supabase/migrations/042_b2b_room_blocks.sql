-- B2B group bookings, drop 1 (Hayley's process doc, 7 Dec 2026).
-- 1. A revenue line on every quote item: beds, F&B, or tours + transfers. Stays, breakfast, experiences and transport
--    get theirs from the line type; custom items carry one chosen by the person who adds them.
-- 2. Every status change is logged (who, when, from, to). Paid also stops the old booking request's payment reminder.
-- 3. Room block request: what Adel blocks in Cloudbeds at Accepted, plus the revenue forecast for the TA dashboard.

-- 1. Revenue line -------------------------------------------------------------------------------------------------
alter table public.quote_lines add column if not exists revenue_line text
  check (revenue_line in ('beds', 'fnb', 'tours'));
comment on column public.quote_lines.revenue_line is
  'Custom items only: beds / fnb / tours. Other line types take theirs from kind (stay = beds, breakfast = fnb, experience + transport = tours).';

-- Confirmed and Paid come after Accepted, so they need the accepted version too.
alter table public.quotes drop constraint if exists quotes_accepted_needs_version;
alter table public.quotes add constraint quotes_accepted_needs_version
  check (status::text not in ('accepted', 'confirmed', 'paid') or accepted_version_id is not null);

-- A copy keeps revenue lines and notes (notes were being dropped on copy too).
create or replace function public.duplicate_quote(p_quote_id uuid)
returns uuid language plpgsql security definer set search_path to 'public' as $function$
declare
  v_src quotes%rowtype; v_new uuid; v_day record; v_map jsonb := '{}'::jsonb;
begin
  if not can_quote(auth.uid()) then raise exception 'quotes are not available for this role'; end if;
  select * into v_src from quotes where id = p_quote_id;
  if not found then raise exception 'quote not found'; end if;
  insert into quotes (customer_id, title, status, owner_id, pax_count, notes, terms_block, discount_pct, discount_amount_usd, booking_notes)
  values (v_src.customer_id, v_src.title || ' (copy)', 'draft', auth.uid(), v_src.pax_count, v_src.notes, v_src.terms_block,
          v_src.discount_pct, v_src.discount_amount_usd, v_src.booking_notes)
  returning id into v_new;
  for v_day in select * from quote_days where quote_id = p_quote_id order by day_no loop
    insert into quote_days (quote_id, day_no, date, location_id, notes)
    values (v_new, v_day.day_no, v_day.date, v_day.location_id, v_day.notes)
    returning id into v_day.id;
    v_map := v_map || jsonb_build_object((select id from quote_days where quote_id = p_quote_id and day_no = v_day.day_no)::text, v_day.id::text);
  end loop;
  insert into quote_lines (quote_id, day_id, sort_order, kind, source_product_id, title, description, starts_at, ends_at,
                           duration_minutes, room_type_id, season, qty, unit_price_usd, per_person, pax, discount_pct,
                           discount_amount_usd, is_comp, line_total_usd, adjustment_note, notes, revenue_line)
  select v_new, case when day_id is null then null else (v_map->>(day_id::text))::uuid end, sort_order, kind, source_product_id,
         title, description, starts_at, ends_at, duration_minutes, room_type_id, season, qty, unit_price_usd, per_person, pax,
         discount_pct, discount_amount_usd, is_comp, line_total_usd, adjustment_note, notes, revenue_line
  from quote_lines where quote_id = p_quote_id;
  return v_new;
end $function$;

-- 2. Status log -----------------------------------------------------------------------------------------------------
create table if not exists public.quote_status_events (
  id          uuid primary key default gen_random_uuid(),
  quote_id    uuid not null references public.quotes(id) on delete cascade,
  from_status text,
  to_status   text not null,
  version_id  uuid,                 -- the accepted version at the time (no FK: see the 019 PGRST201 note)
  changed_by  uuid references auth.users(id) on delete set null,
  changed_at  timestamptz not null default now()
);
create index if not exists quote_status_events_quote on public.quote_status_events (quote_id, changed_at desc);
alter table public.quote_status_events enable row level security;
drop policy if exists "quoting roles read status events" on public.quote_status_events;
create policy "quoting roles read status events" on public.quote_status_events
  for select using (public.can_quote(auth.uid()));
-- no insert/update/delete policies: only the trigger below writes here

create or replace function public.log_quote_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into quote_status_events (quote_id, from_status, to_status, version_id, changed_by)
    values (new.id, old.status::text, new.status::text, new.accepted_version_id, auth.uid());
    -- Paid: the old booking request's payment reminder must not fire for a paid trip
    if new.status::text = 'paid' then
      update booking_requests set paid_at = coalesce(paid_at, now()) where quote_id = new.id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists quotes_status_log on public.quotes;
create trigger quotes_status_log after update of status on public.quotes
  for each row execute function public.log_quote_status();

-- 3. Room block requests --------------------------------------------------------------------------------------------
-- One per quote, built from the accepted version. Hayley checks the rows (adds privates she has noted), then sends it
-- to Adel. `rows` and `forecast` are stored exactly as sent, so the email and the page always agree.
create table if not exists public.room_blocks (
  id          uuid primary key default gen_random_uuid(),
  quote_id    uuid not null unique references public.quotes(id) on delete cascade,
  version_id  uuid,                 -- no FK on purpose (019 PGRST201 note)
  rows        jsonb not null default '[]'::jsonb,
  forecast    jsonb,
  notes       text,
  sent_at     timestamptz,
  sent_to     text[],
  sent_cc     text[],
  sent_by     uuid references auth.users(id) on delete set null,
  send_count  integer not null default 0,
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.room_blocks enable row level security;
drop policy if exists "quoting roles manage room blocks" on public.room_blocks;
create policy "quoting roles manage room blocks" on public.room_blocks
  for all using (public.can_quote(auth.uid())) with check (public.can_quote(auth.uid()));
drop trigger if exists room_blocks_updated on public.room_blocks;
create trigger room_blocks_updated before update on public.room_blocks
  for each row execute function public.set_updated_at();

-- Who the request goes to. Addresses live in sync_config (set by hand, never in this public repo):
-- b2b_room_block_to and b2b_room_block_cc, comma-separated.
create or replace function public.b2b_defaults()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not can_quote(auth.uid()) then raise exception 'quotes are not available for this role'; end if;
  return jsonb_build_object(
    'to', coalesce((select value from sync_config where key = 'b2b_room_block_to'), ''),
    'cc', coalesce((select value from sync_config where key = 'b2b_room_block_cc'), ''));
end $$;
revoke all on function public.b2b_defaults() from public, anon;
grant execute on function public.b2b_defaults() to authenticated;
