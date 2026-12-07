/**
 * DEV ONLY. Mock data and a fetch interceptor for the tour harness (/__dev/tour). Imported only behind
 * `import.meta.env.DEV`, so production builds never include it. While the harness is on, every request that is not
 * to the local dev server is answered here: nothing reaches the production database, and writes go nowhere.
 */
import { SIARGAO } from "../../tools/lineup/samples";
import type { Location, Product, Role } from "@/lib/types";
import { cleanGuests, cleanTrip, emptyGuest, emptyTrip, forPartner, partnerEmail, sendProblems, type Guest } from "@/lib/finalNumbers";
import { gmEmail, hostels, items, type CDay, type CLine, type GmBrief } from "@/lib/b2bConfirmed";
import { paidEmail, revenue, type PLine } from "@/lib/b2bPaid";

if (!import.meta.env.DEV) throw new Error("The tour harness is development-only.");

export type HarnessPersona = "gm" | "head_office" | "sales" | "admin";

export const PEOPLE: Record<HarnessPersona, { name: string; email: string; roles: Role[] }> = {
  gm: { name: "Sam Taylor", email: "sam@harness.local", roles: ["gm"] },
  head_office: { name: "Jo Rivers", email: "jo@harness.local", roles: ["head_office"] },
  sales: { name: "Alex Chen", email: "alex@harness.local", roles: ["sales"] },
  admin: { name: "Pat Morgan", email: "pat@harness.local", roles: ["admin"] },
};

export const LOCATIONS: Location[] = [
  { id: "a0000000-0000-4000-8000-000000000001", name: "Siem Reap", country: "Cambodia", timezone: "Asia/Phnom_Penh", currency: "USD" },
  { id: "a0000000-0000-4000-8000-000000000002", name: "Phuket", country: "Thailand", timezone: "Asia/Bangkok", currency: "THB" },
  { id: "a0000000-0000-4000-8000-000000000003", name: "Kuta Lombok", country: "Indonesia", timezone: "Asia/Makassar", currency: "IDR" },
];
const FX: Record<string, number> = { USD: 1, THB: 36.2, IDR: 16300, KHR: 4100 };

type Row = Record<string, unknown>;
const ALL = [1, 2, 3, 4, 5, 6, 7];
const SEED: [title: string, category: Product["category"], rate: number, days: number[], start: string | null, end: string | null, extra?: Partial<Product>][] = [
  ["Sunrise Temple Tour", "mm_tour", 18, ALL, "04:30", "12:00", { status: "signature", bookable_on_website: true }],
  ["Waterfall Day Trip", "mm_tour", 32, [1, 3, 5], "08:00", "15:00", { bookable_on_website: true }],
  ["Morning Yoga by the Pool", "mm_tour", 6, ALL, "07:00", "08:00"],
  ["Pub Crawl", "nightly_event", 10, [1, 3, 5], "20:00", "23:30", { status: "signature" }],
  ["Beer Pong Night", "nightly_event", 0, [2, 4], "21:00", "23:00"],
  ["Karaoke Night", "nightly_event", 0, [6], "20:00", "23:00"],
  ["Pool Party BBQ", "nightly_event", 8, [7], "15:00", "19:00"],
  ["Quiz Night", "nightly_event", 0, [2], "19:30", "21:30", { status: "pending_update" }],
  ["Quad Bike Sunset", "third_party_tour", 35, ALL, "16:30", "18:30"],
  ["Cooking Class", "third_party_tour", 25, [1, 3, 6], "10:00", "13:00"],
  ["Floating Village Boat Trip", "third_party_tour", 28, [2, 5], "13:00", "17:30", { status: "paused", active_on_ground: false }],
  ["Circus Night Out", "third_party_tour", 22, ALL, "19:30", "21:00"],
];
const TRANSPORT: [title: string, rate: number, vehicle: string, from: string, to: string, times: string[], mins: number][] = [
  ["Van to the capital", 12, "Van", "Hostel", "Capital bus park", ["08:00:00", "14:00:00"], 360],
  ["Bus to the coast", 15, "Bus", "Hostel", "Coast terminal", ["07:30:00"], 480],
  ["Airport transfer", 10, "Tuk-tuk", "Airport", "Hostel", [], 40],
];

const pid = (loc: number, i: number) => `b${loc}000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const today = new Date().toISOString().slice(0, 10);

function products(): Row[] {
  const rows: Row[] = [];
  LOCATIONS.forEach((l, li) => {
    const fx = FX[l.currency] ?? 1;
    const local = (usd: number) => (l.currency === "USD" ? null : Math.round(usd * fx));
    SEED.forEach(([title, category, rate, days, start, end, extra], i) => rows.push({
      id: pid(li + 1, i + 1), location_id: l.id, category, title, operator_id: null,
      rate_usd: rate, rate_raw: null, local_amount: local(rate), local_currency: l.currency === "USD" ? null : l.currency, fx_rate_used: fx, fx_as_of: today,
      gross_service_value: null, active_on_ground: true, bookable_on_website: false, status: "active", days_of_week: days, availability_raw: null,
      starts_at: start && `${start}:00`, ends_at: end && `${end}:00`, duration_minutes: null, min_guests: 1, max_guests_per_day: 20,
      brief_description: `${title} from the tour desk.`, long_description: null, meeting_point: "Reception", inclusions: null, exclusions: null,
      things_to_bring: null, cancellation_policy: null, itinerary: null, travel_insurance_required: false, photo_album_url: null, remarks: null,
      rezdy_reference: null, expires_on: null, last_verified_at: i % 3 === 0 ? null : `${today}T09:00:00Z`, updated_at: `${today}T09:00:00Z`,
      price_options: [],
      ...extra,
      // the first product shows two prices and the website status line (Oct 2026)
      ...(i === 0 ? { bookable_on_website: true, price_options: [
        { label: "Without transfer", local_amount: local(rate - 5), rate_usd: rate - 5 },
        { label: "With transfer", local_amount: local(rate), rate_usd: rate },
      ] } : {}),
    }));
    TRANSPORT.forEach(([title, rate, vehicle, from, to, times, mins], i) => rows.push({
      id: pid(li + 1, 100 + i), location_id: l.id, category: "transport", title, rate_usd: rate, rate_raw: null, local_amount: local(rate),
      local_currency: null, active_on_ground: true, bookable_on_website: false, status: "active", days_of_week: ALL, starts_at: times[0] ?? null,
      ends_at: null, duration_minutes: mins, expires_on: null, last_verified_at: null,
      transport_details: { vehicle_type: vehicle, route_raw: `${from} to ${to}`, origin: from, destination: to, pickup_point: from, dropoff_point: to, departure_times: times },
    }));
  });
  return rows;
}

const GLOBAL_EVENTS: Row[] = [
  { id: "c0000000-0000-4000-8000-000000000001", title: "Halloween Party", category: "one_time_event", event_date: "2026-10-31", expires_on: "2026-11-01",
    days_of_week: [], starts_at: "20:00:00", ends_at: "02:00:00", duration_minutes: null, rate_usd: 15, brief_description: "Costumes, bucket drinks and a scare or two.",
    long_description: null, inclusions: "Welcome shot", things_to_bring: "A costume", photo_album_url: null, bookable_on_website: true,
    notes: "Same night at every hostel, please.", asset_urls: [], notified_at: null, notify_result: { recipients: 23, sent: 0, wouldSend: 23, failed: 0, noResendKey: true },
    created_at: `${today}T08:00:00Z` },
  { id: "c0000000-0000-4000-8000-000000000002", title: "Oktoberfest Weekend", category: "one_time_event", event_date: "2026-10-03", expires_on: "2026-10-05",
    days_of_week: [], starts_at: "18:00:00", ends_at: "23:00:00", duration_minutes: null, rate_usd: 12, brief_description: "Steins, pretzels and a very loud oompah playlist.",
    long_description: null, inclusions: null, things_to_bring: null, photo_album_url: null, bookable_on_website: false, notes: null, asset_urls: [],
    notified_at: `${today}T08:00:00Z`, notify_result: null, created_at: "2026-09-20T08:00:00Z" },
];

function responses(persona: HarnessPersona): Row[] {
  return LOCATIONS.flatMap((l, i) => GLOBAL_EVENTS.map((e, j) => ({
    global_event_id: e.id, location_id: l.id, overrides: null,
    status: j === 0 ? (persona === "gm" || i > 0 ? "pending" : "accepted") : "accepted",
    responded_at: null, global_events: e,
  })));
}

const QUOTES: Row[] = [
  { id: "d0000000-0000-4000-8000-000000000001", reference: "Q-2026-031", title: "Cambodia loop, March", status: "sent", pax_count: 14, created_at: "2026-09-28T10:00:00Z",
    customers: { contact_name: "Dana Fox", company_name: "Wanderlust Tours", country: "Australia" }, quote_versions: [{ version_no: 1, total_usd: 8420 }, { version_no: 2, total_usd: 8105 }] },
  { id: "d0000000-0000-4000-8000-000000000002", reference: "Q-2026-030", title: "Island hop, April", status: "draft", pax_count: 8, created_at: "2026-09-25T10:00:00Z",
    customers: { contact_name: "Lee Park", company_name: null, country: "Korea" }, quote_versions: [] },
  { id: "d0000000-0000-4000-8000-000000000003", reference: "Q-2026-027", title: "Uni society trip", status: "accepted", pax_count: 22, created_at: "2026-09-12T10:00:00Z",
    accepted_version_id: "e0000000-0000-4000-8000-000000000001", customer_id: null, discount_pct: null, discount_amount_usd: null, booking_notes: null,
    customers: { contact_name: "Robin Hart", company_name: "Student Union", country: "UK", email: "partner@harness.local" }, quote_versions: [{ version_no: 1, total_usd: 11950 }] },
];

// B2B drop 1 (Dec 2026): the accepted uni trip has days, lines and a frozen version, for the room block request page.
const UNI = "d0000000-0000-4000-8000-000000000003";
const UNI_DAYS: Row[] = [
  { id: "f0000000-0000-4000-8000-000000000001", quote_id: UNI, day_no: 1, date: "2027-03-31", location_id: LOCATIONS[0].id, notes: null },
  { id: "f0000000-0000-4000-8000-000000000002", quote_id: UNI, day_no: 2, date: "2027-04-01", location_id: LOCATIONS[0].id, notes: null },
  { id: "f0000000-0000-4000-8000-000000000003", quote_id: UNI, day_no: 3, date: "2027-04-02", location_id: LOCATIONS[1].id, notes: null },
  { id: "f0000000-0000-4000-8000-000000000004", quote_id: UNI, day_no: 4, date: "2027-04-03", location_id: LOCATIONS[1].id, notes: null },
];
const uniLine = (n: number, day: number, o: Row): Row => ({
  id: `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`, quote_id: UNI, day_id: UNI_DAYS[day - 1].id, sort_order: n,
  source_product_id: null, description: null, notes: null, starts_at: null, ends_at: null, duration_minutes: null, room_type_id: null,
  season: null, qty: 1, per_person: true, pax: null, discount_pct: null, discount_amount_usd: null, is_comp: false,
  line_total_usd: 0, adjustment_note: null, revenue_line: null, created_at: "2026-09-12T10:00:00Z", ...o,
});
const UNI_LINES: Row[] = [
  uniLine(1, 1, { kind: "accommodation", title: "Dorm - High season", room_type_name: "Dorm", unit_price_usd: 12 }),
  uniLine(2, 1, { kind: "experience", title: "Sunrise Temple Tour", unit_price_usd: 18 }),
  uniLine(3, 2, { kind: "accommodation", title: "Dorm - High season", room_type_name: "Dorm", unit_price_usd: 12 }),
  uniLine(4, 2, { kind: "custom", title: "Welcome dinner package", unit_price_usd: 15 }),
  uniLine(5, 3, { kind: "transport", title: "Bus to Phuket", unit_price_usd: 400, per_person: false }),
  uniLine(6, 3, { kind: "accommodation", title: "Shared Dorm + Breakfast", room_type_name: "Dorm", unit_price_usd: 14 }),
  uniLine(7, 3, { kind: "accommodation", title: "Private - High season", room_type_name: "Private", unit_price_usd: 40, pax: 1, is_comp: true }),
  uniLine(8, 4, { kind: "accommodation", title: "Shared Dorm + Breakfast", room_type_name: "Dorm", unit_price_usd: 14 }),
  uniLine(9, 4, { kind: "custom", title: "Boat party drinks", unit_price_usd: 10, revenue_line: "fnb" }),
];
const UNI_VERSION: Row = {
  id: "e0000000-0000-4000-8000-000000000001", quote_id: UNI, version_no: 1, pax_count: 22, total_usd: 2490, per_person_usd: 113.18,
  created_at: "2026-09-20T10:00:00Z", sent_at: "2026-09-20T11:00:00Z", share_slug: "harness-uni-1",
  days: UNI_DAYS.map((d, i) => ({ ...d, location_name: LOCATIONS[i < 2 ? 0 : 1].name })), lines: UNI_LINES,
};

// B2B drop 2 (Dec 2026): the uni trip's final numbers, part filled in by the partner. Made-up people.
export const UNI_FORM_TOKEN = "a".repeat(64);
const UNI_FINAL: Row = {
  id: "e1000000-0000-4000-8000-000000000001", quote_id: UNI, token: UNI_FORM_TOKEN,
  trip: { ...emptyTrip(), travellers: 22, leader_travelling: true, leader_name: "Robin Hart", leader_phone: "+44 7700 900000", extra_private: true, notes: "Two vegetarians." },
  guests: [
    { ...emptyGuest("e2000000-0000-4000-8000-000000000001"), name: "Alex Sample", nationality: "British", dob: "2004-02-10", passport_no: "SAMPLE001", contact: "alex@example.com" },
    { ...emptyGuest("e2000000-0000-4000-8000-000000000002"), name: "Jamie Example", nationality: "Irish", dob: "1989-07-01", passport_no: "SAMPLE002", contact: "+353 85 000 0000", room: "private", share_with: "Alex Sample", notes: "Vegetarian" },
    { ...emptyGuest("e2000000-0000-4000-8000-000000000003"), name: "Sam Placeholder", nationality: "British", dob: "2003-11-30", contact: "sam@example.com" },
  ],
  staff: { guests: { "e2000000-0000-4000-8000-000000000002": { free_place: false, upgrade: "Twin private, Phuket", note: "" } }, note: "" },
  partner_saved_at: "2026-12-05T09:30:00Z", submitted_at: null, request_sent_at: "2026-12-01T01:00:00Z", request_sent_to: ["partner@harness.local"],
  reminder_sent_at: null, passports_deleted_at: null,
};

/** The final-numbers Edge Function, as the harness answers it. Writes are swallowed like everything else. */
function finalNumbersFn(body: Record<string, unknown>) {
  const now = new Date().toISOString();
  if (body.action === "form") {
    return {
      partner: "Student Union", title: "Uni society trip", reference: "Q-2026-027", pax: 22, departs: "2027-03-31", ends: "2027-04-04",
      hostels: [LOCATIONS[0].name, LOCATIONS[1].name], airport: false, due: "2027-03-01", locked: null,
      trip: UNI_FINAL.trip, guests: forPartner(UNI_FINAL.guests as Guest[]), submitted_at: null, saved_at: UNI_FINAL.partner_saved_at,
    };
  }
  if (body.action === "save") {
    const guests = cleanGuests(body.guests);
    if (body.submit === true) {
      const problems = sendProblems(cleanTrip(body.trip), guests, "2027-03-31");
      if (problems.length) return { error: "Some details are still missing.", problems };
    }
    return { ok: true, saved_at: now, submitted_at: body.submit === true ? now : null, guests: forPartner(guests) };
  }
  if (body.action === "plan") return { ok: true, auto: false, plan: [] };
  if (body.action === "preview") {
    return { ok: true, to: ["partner@harness.local"], cc: ["reservations@harness.local"],
      ...partnerEmail({ kind: "form", firstName: "Robin", title: "Uni society trip", reference: "Q-2026-027", departs: "2027-03-31", today: now.slice(0, 10), link: `${window.location.origin}/f/${UNI_FORM_TOKEN}` }) };
  }
  if (body.action === "send") return { ok: true, sent: true, to: ["partner@harness.local"], cc: ["reservations@harness.local"] };
  return { error: "Unknown action" };
}

// B2B drop 3 (Dec 2026): the GM check and the booking form. The uni trip is Accepted, so sending stays shut.
export const UNI_GM_TOKEN = "b".repeat(64);
function gmBrief(locationId: string): GmBrief | null {
  const days = UNI_VERSION.days as CDay[], lines = UNI_VERSION.lines as CLine[];
  const h = hostels(days, lines).find((x) => x.location_id === locationId);
  if (!h) return null;
  return {
    hostel: h.location, partner: "Student Union", title: "Uni society trip", reference: "Q-2026-027", stays: h.stays, travellers: 22, free: 0,
    rooms: [{ room: "Dorm", beds: "22" }],
    items: items(days, lines).filter((i) => i.location_id === locationId).map(({ date, time, title, gm_arranges }) => ({ date, time, title, gm_arranges })),
    itineraryUrl: null,
  };
}
const uniMoney = () => ({ pax_count: 22, total_usd: UNI_VERSION.total_usd as number, lines: UNI_VERSION.lines as PLine[] });
function b2bConfirmedFn(body: Record<string, unknown>) {
  const now = new Date().toISOString();
  const canSend = ["confirmed", "paid"].includes(String(QUOTES[2].status));
  if (body.action === "gm_view" || body.action === "gm_answer") {
    if (body.token !== UNI_GM_TOKEN) return { error: "This link isn't valid. Ask head office for a new one." };
    if (body.action === "gm_view") return { ...gmBrief(LOCATIONS[0].id)!, closed: null, answer: null, note: null, answered_by: null, answered_at: null };
    if (body.answer !== "ok" && body.answer !== "change") return { error: "Pick an answer" };
    return { ok: true, answer: body.answer, note: String(body.note ?? "") || null, answered_by: String(body.name ?? "") || null, answered_at: now };
  }
  if (body.action === "plan") {
    return {
      status: QUOTES[2].status, can_send: canSend, itinerary_url: null, team: 1,
      hostels: hostels(UNI_VERSION.days as CDay[], UNI_VERSION.lines as CLine[]).map((h, i) => ({
        ...h, gms: i === 0 ? ["gm@harness.local"] : [], check: null,
      })),
      form: { to: ["reservations@harness.local"], cc: [], sent: null },
      revenue: {
        can_send: QUOTES[2].status === "paid", to: ["reservations@harness.local"], cc: [], forecast: revenue(uniMoney()), forecast_saved: false,
        actual: revenue(uniMoney(), {}, { travellers: 22, free: 0 }), travellers: 22, free: 0, quote_pax: 22, from_final: true, sent: null,
      },
    };
  }
  if (body.action === "paid_preview") {
    return { ok: true, to: ["reservations@harness.local"], cc: [], ...paidEmail({
      title: "Uni society trip", reference: "Q-2026-027", partner: "Student Union", departs: "2027-03-31",
      forecast: revenue(uniMoney()), actual: revenue(uniMoney(), {}, { travellers: 22, free: 0 }),
      travellers: 22, free: 0, quotePax: 22, fromFinal: true, link: `${window.location.origin}/quotes/${UNI}/confirm`,
    }) };
  }
  if (body.action === "paid_send") {
    if (QUOTES[2].status !== "paid") return { error: "The actual revenue goes to Adel once the trip is marked Paid." };
    return { ok: true, sent: true, to: ["reservations@harness.local"], cc: [], sent_at: now };
  }
  if (body.action === "gm_preview") {
    const b = gmBrief(String(body.location_id));
    return b ? { ok: true, ...gmEmail(b, `${window.location.origin}/g/${UNI_GM_TOKEN}`) } : { error: "That hostel isn't on this trip" };
  }
  if (body.action === "gm_send") {
    if (!canSend) return { error: "The GMs check the itinerary once the trip is Confirmed." };
    const sends = (body.sends as { location_id: string }[]) ?? [];
    return { ok: true, results: sends.map((x) => ({ hostel: LOCATIONS.find((l) => l.id === x.location_id)?.name, sent: true })) };
  }
  if (body.action === "form_send") {
    if (!canSend) return { error: "The booking form goes to Reservations once the trip is Confirmed." };
    return { ok: true, sent: true, to: body.to, cc: body.cc, sent_at: now };
  }
  return { error: "Unknown action" };
}

function audit(): Row[] {
  return LOCATIONS.flatMap((l, li) => [
    { id: li * 10 + 1, table_name: "products", action: "UPDATE", changed_by: "harness-gm", changed_at: new Date(Date.now() - 12 * 60_000).toISOString(), location_id: l.id,
      changed_fields: ["rate_usd"], old_values: { title: "Pub Crawl", rate_usd: 8 }, new_values: { title: "Pub Crawl", rate_usd: 10 } },
    { id: li * 10 + 2, table_name: "products", action: "UPDATE", changed_by: "harness-gm", changed_at: new Date(Date.now() - 3 * 3600_000).toISOString(), location_id: l.id,
      changed_fields: ["starts_at", "ends_at"], old_values: { title: "Karaoke Night", starts_at: "19:00:00", ends_at: "22:00:00" }, new_values: { title: "Karaoke Night", starts_at: "20:00:00", ends_at: "23:00:00" } },
    { id: li * 10 + 3, table_name: "products", action: "INSERT", changed_by: "harness-gm", changed_at: new Date(Date.now() - 26 * 3600_000).toISOString(), location_id: l.id,
      changed_fields: [], old_values: null, new_values: { title: "Quiz Night" } },
    { id: li * 10 + 4, table_name: "products", action: "UPDATE", changed_by: "harness-ho", changed_at: new Date(Date.now() - 50 * 3600_000).toISOString(), location_id: l.id,
      changed_fields: ["status"], old_values: { title: "Floating Village Boat Trip", status: "active" }, new_values: { title: "Floating Village Boat Trip", status: "paused" } },
  ]);
}

function tables(persona: HarnessPersona): Record<string, Row[] | Row> {
  return {
    products: products(),
    transport_details: products().filter((p) => p.transport_details).map((p) => ({ product_id: p.id, ...(p.transport_details as Row) })),
    product_assets: [],
    import_exceptions: [],
    product_date_rules: [],
    product_key_days: LOCATIONS.flatMap((l, li) => [
      { product_id: pid(li + 1, 4), weekday: 1, location_id: l.id }, { product_id: pid(li + 1, 2), weekday: 3, location_id: l.id },
      { product_id: pid(li + 1, 6), weekday: 6, location_id: l.id },
    ]),
    global_events: GLOBAL_EVENTS,
    global_event_responses: responses(persona),
    quotes: QUOTES,
    quote_days: UNI_DAYS,
    quote_lines: UNI_LINES,
    quote_versions: [UNI_VERSION],
    quote_status_events: [{ quote_id: UNI, to_status: "accepted", changed_at: "2026-09-21T09:00:00Z", changed_by: "harness-ho" }],
    room_blocks: [],
    final_numbers: [UNI_FINAL],
    itinerary_checks: [],
    booking_forms: [],
    booking_requests: [],
    quote_itineraries: [],
    audit_log: audit(),
    profiles: [{ id: "harness-gm", full_name: "Sam Taylor", mimo_met_at: null }, { id: "harness-ho", full_name: "Jo Rivers", mimo_met_at: null }],
    fx_rates: Object.entries(FX).map(([code, units]) => ({ code, units_per_usd: units, manual_override: null, as_of: today, source: "api" })),
    rate_sync_runs: [{ id: 1, source: "sample_seed", triggered_by: "seed", status: "success", started_at: `${today}T01:00:00Z`, finished_at: `${today}T01:00:05Z` }],
    notification_settings: [{ id: 1, mode: "daily_digest", recipients: ["web@harness.local"], enabled: true }],
    notification_events: [   // Approvals > Website updates
      { id: 1, product_id: pid(1, 1), product_title: "Pub Crawl", location_id: LOCATIONS[0].id, field: "rate_usd", old_value: "8.00", new_value: "10.00",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 2 * 3600_000).toISOString() },
      { id: 2, product_id: pid(1, 1), product_title: "Pub Crawl", location_id: LOCATIONS[0].id, field: "brief_description", old_value: "Five bars, one wristband.",
        new_value: "Five bars, one wristband, free shot at every stop.", changed_by: "harness-gm", changed_at: new Date(Date.now() - 3600_000).toISOString() },
      { id: 3, product_id: pid(1, 9), product_title: "Monday Madness", location_id: LOCATIONS[0].id, field: "product_added", old_value: null, new_value: "Monday Madness",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 20 * 3600_000).toISOString() },
      { id: 4, product_id: pid(2, 3), product_title: "Sunset Cruise", location_id: LOCATIONS[1].id, field: "starts_at", old_value: "17:00:00", new_value: "16:30:00",
        changed_by: "harness-ho", changed_at: new Date(Date.now() - 5 * 3600_000).toISOString() },
      { id: 5, product_id: pid(1, 2), product_title: "Karaoke Night", location_id: LOCATIONS[0].id, field: "rate_usd", old_value: "5.00", new_value: "6.00",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 30 * 3600_000).toISOString(),
        website_done_at: new Date(Date.now() - 26 * 3600_000).toISOString(), website_done_by: "harness-ho" },
    ].map((e) => ({ website_done_at: null, website_done_by: null, ...e })),
    hostelworld_changes: [   // Approvals > Hostelworld (migration 038)
      { id: 1, product_id: pid(1, 4), product_title: "Pub Crawl", location_id: LOCATIONS[0].id, category: "nightly_event", field: "starts_at", old_value: "20:00:00", new_value: "20:30:00",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 3 * 3600_000).toISOString() },
      { id: 2, product_id: pid(1, 4), product_title: "Pub Crawl", location_id: LOCATIONS[0].id, category: "nightly_event", field: "days_of_week", old_value: "[1, 3, 5]", new_value: "[1, 3, 5, 6]",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 2 * 3600_000).toISOString() },
      { id: 3, product_id: pid(1, 9), product_title: "The Meet-Up", location_id: LOCATIONS[0].id, category: "mm_tour", field: "product_added", old_value: null, new_value: "The Meet-Up",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 20 * 3600_000).toISOString() },
      { id: 4, product_id: pid(2, 5), product_title: "Beer Pong Night", location_id: LOCATIONS[1].id, category: "nightly_event", field: "status", old_value: "active", new_value: "paused",
        changed_by: "harness-ho", changed_at: new Date(Date.now() - 5 * 3600_000).toISOString() },
      { id: 5, product_id: pid(1, 6), product_title: "Karaoke Night", location_id: LOCATIONS[0].id, category: "nightly_event", field: "rate_usd", old_value: "5", new_value: "0",
        changed_by: "harness-gm", changed_at: new Date(Date.now() - 30 * 3600_000).toISOString(),
        done_at: new Date(Date.now() - 26 * 3600_000).toISOString(), done_by: "harness-ho" },
    ].map((e) => ({ done_at: null, done_by: null, emailed_at: null, ...e })),
    sheet_sync_proposals: [],
    product_time_proposals: [],
    weekly_stories: [],
    room_types: [],
    season_calendar: [],
  };
}

// ---------------------------------------------------------------- a tiny PostgREST stand-in

function matches(row: Row, col: string, expr: string): boolean {
  if (!(col in row)) return true;   // filters on columns the mock doesn't model are ignored
  const v = row[col];
  const dot = expr.indexOf(".");
  const op = expr.slice(0, dot), arg = decodeURIComponent(expr.slice(dot + 1));
  const s = v == null ? "null" : String(v);
  switch (op) {
    case "eq": return s === arg;
    case "neq": return s !== arg;
    case "not": return !matches(row, col, arg);   // not.is.null
    case "is": return arg === "null" ? v == null : s === arg;
    case "in": return arg.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")).includes(s);
    case "gte": return v != null && s >= arg;
    case "lte": return v != null && s <= arg;
    case "ilike": return s.toLowerCase().includes(arg.replace(/%/g, "").toLowerCase());
    case "cs": { const want = arg.replace(/[{}]/g, "").split(",").filter(Boolean).map(Number); return Array.isArray(v) && want.every((w) => (v as number[]).includes(w)); }
    default: return true;
  }
}

const RESERVED = new Set(["select", "order", "limit", "offset", "or", "and", "on_conflict", "columns"]);
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status: 200, ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });

export function mockResponse(url: URL, method: string, headers: Headers, persona: HarnessPersona, body: string | null = null): Response {
  const path = url.pathname;
  if (path === "/rest/v1/rpc/list_quotes") return json(tables(persona).quotes);   // the Quotes list (migration 021)
  if (path === "/rest/v1/rpc/website_status") return json({ pending: 1, last_done_at: null, last_done_by: null });   // product page (024)
  if (path === "/rest/v1/rpc/lineup_week") return json(lineupBundle(persona, false));   // weekly lineup (035)
  if (path === "/rest/v1/rpc/lineup_set_key") return json({});
  if (path === "/rest/v1/rpc/b2b_defaults") return json({ to: "reservations@harness.local", cc: "" });   // room block request (042)
  if (path === "/functions/v1/lineup") return json({ ok: true, bundle: lineupBundle(persona, true) });
  if (path === "/functions/v1/final-numbers") {   // final numbers (043)
    const out = finalNumbersFn(body ? JSON.parse(body) : {}) as { problems?: string[] };
    return json(out, { status: out.problems ? 400 : 200 });
  }
  if (path === "/functions/v1/b2b-confirmed") {   // GM check + booking form (044)
    const out = b2bConfirmedFn(body ? JSON.parse(body) : {}) as { error?: string };
    return json(out, { status: out.error ? 400 : 200 });
  }
  if (path.startsWith("/rest/v1/rpc/")) return json(null);
  if (path.startsWith("/rest/v1/")) {
    const wantsObject = (headers.get("accept") ?? "").includes("vnd.pgrst.object");
    if (method !== "GET" && method !== "HEAD") {   // writes are swallowed: the harness never changes anything
      return wantsObject ? json({ id: "harness-new" }, { status: 201 }) : new Response(null, { status: 204 });
    }
    const source = tables(persona)[path.slice("/rest/v1/".length)];
    let rows = Array.isArray(source) ? source : source ? [source] : [];
    for (const [k, v] of url.searchParams) if (!RESERVED.has(k)) rows = rows.filter((r) => matches(r, k, v));
    const total = rows.length;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined;
    rows = rows.slice(offset, limit == null ? undefined : offset + limit);
    const range = { "content-range": rows.length ? `${offset}-${offset + rows.length - 1}/${total}` : `*/${total}` };
    if (method === "HEAD") return new Response(null, { status: 200, headers: range });
    if (wantsObject) return rows.length ? json(rows[0], { headers: range }) : json({ code: "PGRST116", message: "harness: no rows" }, { status: 406 });
    return json(rows, { headers: range });
  }
  if (path.startsWith("/functions/v1/")) {
    return json({ reply: "This is the dev harness, so there's no real Assistant behind me. Nothing changed.", kind: "answer", changes: [], log_id: null });
  }
  if (path.startsWith("/auth/v1/")) return json({ message: "harness: auth is mocked" }, { status: 401 });
  return json({ message: "blocked by the dev harness" }, { status: 503 });
}

let realFetch: typeof window.fetch | null = null;
let current: HarnessPersona = "gm";

/** Answer every non-local request from the mock while the harness is on. Idempotent. */
export function installMockFetch(persona: HarnessPersona) {
  current = persona;
  if (realFetch) return;
  realFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), window.location.href);
    if (url.origin === window.location.origin) return realFetch!(input, init);
    const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? req?.headers);
    await new Promise((r) => setTimeout(r, 120));   // a little latency, like hostel wifi on a good day
    return mockResponse(url, method, headers, current, typeof init?.body === "string" ? init.body : null);
  };
}

export function uninstallMockFetch() {
  if (realFetch) window.fetch = realFetch;
  realFetch = null;
}

/** Weekly lineup for the harness: the spec's Siargao sample week, as lineup_week() returns it. */
function lineupBundle(persona: HarnessPersona, approved: boolean) {
  const days = SIARGAO.days.map((d, i) => ({ ...d, iso: `2026-11-${23 + i}`, items: d.items.map((it, j) => ({ ...it, id: `harness-${i}-${j}` })) }));
  const file = "/lineup/all-in-sticker.png";
  return {
    week: { ...SIARGAO, hostel: LOCATIONS[0].name, everyDay: SIARGAO.everyDay.map((it, j) => ({ ...it, id: `harness-ed-${j}` })), days },
    hostel: { id: LOCATIONS[0].id, name: LOCATIONS[0].name, timezone: LOCATIONS[0].timezone, colourway: "orange-yellow" },
    row: {
      id: "harness-lineup", week_start: "2026-11-23", status: approved ? "approved" : "draft", colourway: "orange-yellow", key_picks: {},
      approved_at: approved ? new Date().toISOString() : null, approved_by: approved ? PEOPLE[persona].name : null, auto_approved: false,
      files: approved ? { post: file, post_print: file, story: file, colourway: "orange-yellow", rendered_at: new Date().toISOString() } : null,
      flags: null, notified_at: null,
    },
    can_edit: persona !== "sales",
  };
}
