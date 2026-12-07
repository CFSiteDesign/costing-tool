-- B2B group bookings, drop 3 (Hayley's process doc, 7 Dec 2026): at Confirmed.
-- 1. The GMs of every hostel on the route check the itinerary for their hostel: one private link per hostel (no login),
--    answered "looks right" or "something needs changing" with a note. Hayley and Adel hear about changes, and when
--    every hostel has said yes.
-- 2. The booking form (an .xlsx made in the browser from the quote, the room block and the final numbers, in the layout
--    Cai sends for creator trips) is emailed to Reservations: Adel (b2b_room_block_to) + Reden (b2b_booking_form_to).
-- The b2b-confirmed Edge Function does the sending and is the only way in for GMs.

create table if not exists public.itinerary_checks (
  id            uuid primary key default gen_random_uuid(),
  quote_id      uuid not null references public.quotes(id) on delete cascade,
  location_id   uuid not null references public.locations(id) on delete cascade,
  location_name text not null,
  -- 244 random bits: the GMs' private link is /g/<token>
  token         text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  sent_to       text[],
  sent_at       timestamptz,
  sent_by       uuid references auth.users(id) on delete set null,
  send_count    integer not null default 0,
  answer        text check (answer in ('ok', 'change')),
  note          text,
  answered_by   text,                                   -- the name the GM typed, if any
  answered_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (quote_id, location_id)
);
alter table public.itinerary_checks enable row level security;
drop policy if exists "quoting roles manage itinerary checks" on public.itinerary_checks;
create policy "quoting roles manage itinerary checks" on public.itinerary_checks
  for all using (public.can_quote(auth.uid())) with check (public.can_quote(auth.uid()));
drop trigger if exists itinerary_checks_updated on public.itinerary_checks;
create trigger itinerary_checks_updated before update on public.itinerary_checks
  for each row execute function public.set_updated_at();

-- When the booking form went to Reservations. The file itself isn't kept: it's made fresh from the quote each time.
create table if not exists public.booking_forms (
  quote_id   uuid primary key references public.quotes(id) on delete cascade,
  version_id uuid references public.quote_versions(id) on delete set null,
  file_name  text,
  sent_to    text[],
  sent_cc    text[],
  sent_at    timestamptz,
  sent_by    uuid references auth.users(id) on delete set null,
  send_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.booking_forms enable row level security;
drop policy if exists "quoting roles manage booking forms" on public.booking_forms;
create policy "quoting roles manage booking forms" on public.booking_forms
  for all using (public.can_quote(auth.uid())) with check (public.can_quote(auth.uid()));
drop trigger if exists booking_forms_updated on public.booking_forms;
create trigger booking_forms_updated before update on public.booking_forms
  for each row execute function public.set_updated_at();

-- Reden gets the booking form with Adel. Copied from the Hostelworld alerts setting (Reden's) so no address lives in
-- this public repo; change it in sync_config.
insert into public.sync_config (key, value)
select 'b2b_booking_form_to', value from public.sync_config where key = 'hostelworld_alerts_all'
on conflict (key) do nothing;
