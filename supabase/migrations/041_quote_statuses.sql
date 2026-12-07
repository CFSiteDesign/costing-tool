-- B2B group bookings, drop 1 (Hayley's process doc, 7 Dec 2026): Accepted -> Confirmed -> Paid.
-- Enum values go in their own migration: a new value can't be used in the same transaction that adds it.
alter type public.quote_status add value if not exists 'confirmed' after 'accepted';
alter type public.quote_status add value if not exists 'paid' after 'confirmed';
