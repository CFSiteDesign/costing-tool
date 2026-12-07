-- B2B group bookings, drop 4 (Hayley's process doc, 7 Dec 2026): at Paid, Adel gets the actual revenue (beds, F&B,
-- tours + transfers, bed nights, RevOB) to swap in for the forecast in the TA dashboard. Sent once automatically when the
-- trip is marked Paid, again by hand from the trip's page. The b2b-confirmed Edge Function works it out and sends it.

create table if not exists public.revenue_actuals (
  quote_id   uuid primary key references public.quotes(id) on delete cascade,
  version_id uuid references public.quote_versions(id) on delete set null,
  forecast   jsonb,                 -- what was sent at Accepted (room_blocks.forecast), or worked out from the quote
  actual     jsonb not null,        -- { beds, fnb, tours, untagged, total, bed_nights, revob, scale }
  travellers integer,
  free_places integer,
  sent_to    text[],
  sent_cc    text[],
  sent_at    timestamptz,
  sent_by    uuid references auth.users(id) on delete set null,
  send_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.revenue_actuals enable row level security;
drop policy if exists "quoting roles read revenue actuals" on public.revenue_actuals;
create policy "quoting roles read revenue actuals" on public.revenue_actuals
  for select using (public.can_quote(auth.uid()));
drop trigger if exists revenue_actuals_updated on public.revenue_actuals;
create trigger revenue_actuals_updated before update on public.revenue_actuals
  for each row execute function public.set_updated_at();
