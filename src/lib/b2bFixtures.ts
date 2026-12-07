import type { CDay, CLine } from "@/lib/b2bConfirmed";

/** A made-up two-hostel trip for the drop 3 tests: Siem Reap two nights, Phuket two nights, then a leaving day. */
export const DAYS: CDay[] = [
  { id: "d1", day_no: 1, date: "2027-03-31", location_id: "L1", location_name: "Siem Reap" },
  { id: "d2", day_no: 2, date: "2027-04-01", location_id: "L1", location_name: "Siem Reap" },
  { id: "d3", day_no: 3, date: "2027-04-02", location_id: "L2", location_name: "Phuket" },
  { id: "d4", day_no: 4, date: "2027-04-03", location_id: "L2", location_name: "Phuket" },
  { id: "d5", day_no: 5, date: "2027-04-04", location_id: "L2", location_name: "Phuket" },   // leaving day, no bed
];

export const line = (id: string, day_id: string, o: Partial<CLine>): CLine => ({
  id, day_id, kind: "experience", title: "x", qty: 1, unit_price_usd: 10, per_person: true, pax: null, is_comp: false, ...o,
});

export const LINES: CLine[] = [
  line("a1", "d1", { kind: "accommodation", title: "Dorm", unit_price_usd: 12 }),
  line("a2", "d2", { kind: "accommodation", title: "Dorm", unit_price_usd: 12 }),
  line("a3", "d3", { kind: "accommodation", title: "Dorm", unit_price_usd: 14 }),
  line("a4", "d4", { kind: "accommodation", title: "Dorm", unit_price_usd: 14 }),
  line("e1", "d1", { title: "Pub Crawl", starts_at: "23:00:00", ends_at: "03:00:00", source_product_id: "p-pub", unit_price_usd: 8.5 }),
  line("e2", "d1", { title: "Sunrise  Temple\nTour", starts_at: "05:00:00", ends_at: "09:00:00", source_product_id: "p-tour", unit_price_usd: 18 }),
  line("b1", "d2", { kind: "breakfast", title: "Breakfast", unit_price_usd: 4 }),
  line("c1", "d3", { kind: "custom", title: "Bus to Phuket", per_person: false, unit_price_usd: 400, qty: 2, revenue_line: "tours" }),
  line("c2", "d4", { kind: "custom", title: "Boat party drinks", revenue_line: "fnb", unit_price_usd: 10 }),
  line("e3", "d4", { title: "Dive day", pax: 5, unit_price_usd: 90, starts_at: "08:00:00" }),
  line("t1", "d5", { kind: "transport", title: "Pier transfer", starts_at: "10:00:00", per_person: false, unit_price_usd: 60, is_comp: true }),
];

export const CATS = { "p-pub": "nightly_event", "p-tour": "third_party_tour" };
