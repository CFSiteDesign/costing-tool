// B2B group bookings, drop 3 (Hayley's process doc, 7 Dec 2026): at Confirmed, the GM of every hostel on the route checks
// the itinerary for their hostel, then the booking form goes to Reservations (Adel + Reden).
// Shared by the b2b-confirmed Edge Function, the staff page (/quotes/:id/confirm), the GM page (/g/:token), the booking
// form and the tests. Plain data in, plain data out: no database, no network.

import { addDays, listOf, plural, type Email } from "./final-numbers.ts";

export type LineKind = "accommodation" | "breakfast" | "experience" | "transport" | "custom";

/** A day of the accepted (frozen) version. */
export interface CDay { id: string; day_no: number; date: string | null; location_id?: string | null; location_name: string | null }

/** A line of the accepted (frozen) version. */
export interface CLine {
  id: string; day_id: string | null; kind: LineKind; title: string; sort_order?: number | null;
  qty: number | string; unit_price_usd: number | string; per_person: boolean; pax: number | null; is_comp: boolean;
  starts_at?: string | null; ends_at?: string | null; source_product_id?: string | null;
  revenue_line?: string | null; room_type_name?: string | null;
}

/** A run of consecutive days at one hostel. Checkout is the morning after the last night. */
export interface Stay { location_id: string | null; location: string; check_in: string | null; check_out: string | null; nights: number }

/** A hostel on the route, once, with every stay there (a route can come back to the same hostel). */
export interface Hostel { location_id: string | null; location: string; stays: Stay[] }

/** Anything on the trip that isn't a bed: an activity, a meal or a transfer. */
export interface Item {
  line_id: string; location_id: string | null; location: string; date: string | null; day_no: number;
  time: string;                       // "08:00-17:00", "23:00", or "" when the quote has no time
  title: string;
  table: "activity" | "transport";    // which table of the hostel's booking form tab it goes in
  category: string | null;            // the Experience Database category, when it came from there
  custom: boolean;                    // typed in by hand on the quote, not from the Experience Database
  gm_arranges: boolean;               // hostel-run (nightly or one-time event, breakfast): the GM arranges it
  per_person: boolean; unit_price_usd: number; qty: number; pax: number | null; is_comp: boolean;
}

const NO_HOSTEL = "No hostel set";
const clean = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();
const hhmm = (t: string | null | undefined) => (t ? String(t).slice(0, 5) : "");
export const timeRange = (s?: string | null, e?: string | null) => (s ? (e ? `${hhmm(s)}-${hhmm(e)}` : hhmm(s)) : "");

const sortDays = (days: CDay[]) => [...days].sort((a, b) => a.day_no - b.day_no);
const sameHostel = (s: { location_id: string | null; location: string }, d: CDay) =>
  s.location_id === (d.location_id ?? null) && s.location === (d.location_name ?? NO_HOSTEL);

/** The route as stays, in order. A night is a day with a bed on it; a day with no bed (leaving day) still belongs to the stay. */
export function stays(days: CDay[], lines: CLine[]): Stay[] {
  const out: (Stay & { lastNightEnd: string | null; lastDate: string | null })[] = [];
  for (const d of sortDays(days)) {
    const beds = lines.filter((l) => l.day_id === d.id && l.kind === "accommodation");
    const nights = beds.length ? Math.max(...beds.map((l) => Math.max(1, Number(l.qty) || 1))) : 0;
    let s = out[out.length - 1];
    if (!s || !sameHostel(s, d)) {
      s = { location_id: d.location_id ?? null, location: d.location_name ?? NO_HOSTEL, check_in: d.date, check_out: null, nights: 0, lastNightEnd: null, lastDate: null };
      out.push(s);
    }
    if (!s.check_in && d.date) s.check_in = d.date;
    if (nights) { s.nights += nights; s.lastNightEnd = d.date ? addDays(d.date, nights) : s.lastNightEnd; }
    if (d.date) s.lastDate = d.date;
  }
  return out.map(({ lastNightEnd, lastDate, ...s }) => ({ ...s, check_out: lastNightEnd ?? lastDate }));
}

/** Each hostel once, in the order the group first gets there. */
export function hostels(days: CDay[], lines: CLine[]): Hostel[] {
  const out: Hostel[] = [];
  for (const s of stays(days, lines)) {
    const h = out.find((x) => x.location_id === s.location_id && x.location === s.location);
    if (h) h.stays.push(s); else out.push({ location_id: s.location_id, location: s.location, stays: [s] });
  }
  return out;
}

const TRANSPORT = /\b(bus|ferry|transfers?|taxi|car|van|minivan|train|flights?|speedboat|shuttle|tuk[- ]?tuk|sleeper|pick[- ]?up|drop[- ]?off)\b/i;
const HOSTEL_RUN = new Set(["nightly_event", "one_time_event"]);

/** Everything that isn't a bed, in route order: by day, then by start time. `categories` = Experience Database category by product id. */
export function items(days: CDay[], lines: CLine[], categories: Record<string, string> = {}): Item[] {
  const byId = new Map(days.map((d) => [d.id, d]));
  const out: (Item & { _sort: string })[] = [];
  for (const l of lines) {
    if (l.kind === "accommodation") continue;
    const d = l.day_id ? byId.get(l.day_id) : undefined;
    if (!d) continue;
    const category = l.source_product_id ? categories[l.source_product_id] ?? null : null;
    const title = clean(l.title);
    const transport = l.kind === "transport" || category === "transport"
      || (l.kind === "custom" && l.revenue_line !== "fnb" && l.revenue_line !== "beds" && TRANSPORT.test(title));
    out.push({
      line_id: l.id, location_id: d.location_id ?? null, location: d.location_name ?? NO_HOSTEL, date: d.date, day_no: d.day_no,
      time: timeRange(l.starts_at, l.ends_at), title,
      table: transport ? "transport" : "activity",
      category, custom: l.kind === "custom",
      gm_arranges: l.kind === "breakfast" || (!!category && HOSTEL_RUN.has(category)),
      per_person: l.per_person, unit_price_usd: Number(l.unit_price_usd) || 0, qty: Math.max(1, Number(l.qty) || 1),
      pax: l.pax ?? null, is_comp: l.is_comp,
      _sort: `${String(d.day_no).padStart(4, "0")}|${hhmm(l.starts_at) || "99:99"}|${String(l.sort_order ?? 0).padStart(6, "0")}`,
    });
  }
  return out.sort((a, b) => a._sort.localeCompare(b._sort)).map(({ _sort, ...i }) => i);
}

/** Who is on each booking: the final travellers split into paying guests and free places. A line priced for part of the
 *  group (pax set below the quote's) keeps its own count and has no free places. */
export function split(i: Pick<Item, "pax">, quotePax: number, travellers: number, free: number) {
  if (i.pax != null && i.pax < quotePax) return { paying: i.pax, free: 0 };
  const f = Math.max(0, Math.min(free, travellers));
  return { paying: Math.max(0, travellers - f), free: f };
}

// Dates in words, by hand: Deno, Node and browsers don't agree on toLocaleDateString ----------------------------

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Wed 31 Mar" */
export const dayMonth = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
/** "Wed 31 Mar to Fri 2 Apr (2 nights)" */
export const stayText = (s: Stay) =>
  `${s.check_in ? dayMonth(s.check_in) : "Dates to be set"}${s.check_out ? ` to ${dayMonth(s.check_out)}` : ""}${s.nights ? ` (${plural(s.nights, "night")})` : ""}`;

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Emails ----------------------------------------------------------------------------------------------------------

/** What a GM sees: their hostel's part of the trip. Counts only, never guest details. */
export interface GmBrief {
  hostel: string; partner: string; title: string; reference: string;
  stays: Stay[]; travellers: number; free: number;
  rooms: { room: string; beds: string }[];
  items: Pick<Item, "date" | "time" | "title" | "gm_arranges">[];
  itineraryUrl: string | null;
}

export const itemLine = (i: Pick<Item, "date" | "time" | "title" | "gm_arranges">) =>
  `${i.date ? dayMonth(i.date) : "Date to be set"}, ${i.time || "time to be set"}: ${i.title}${i.gm_arranges ? " (you arrange)" : ""}`;

const block = (style: string, inner: string) => `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:600px;font-size:14px;line-height:1.5${style}">${inner}</div>`;

/** To the GMs of one hostel at Confirmed: please check your part of the itinerary. */
export function gmEmail(b: GmBrief, link: string): Email {
  const first = b.stays.find((s) => s.check_in)?.check_in;
  const subject = `Please check: ${b.title} at ${b.hostel}${first ? `, from ${dayMonth(first)}` : ""}`;
  const intro = `${b.partner}'s group trip ${b.title} (${b.reference}) is confirmed and stays with you. Please check the plan for ${b.hostel}.`;
  const group = `Group: ${plural(b.travellers, "traveller")}${b.free ? `, ${b.free} of them on free places` : ""}.`;
  const dates = `Dates: ${b.stays.map(stayText).join("; ")}.`;
  const rooms = b.rooms.map((r) => `${r.room}: ${r.beds}`);
  const days = b.items.map(itemLine);
  const ask = "Are the times right, and can everything run for a group this size? Tell us on this page:";
  const full = b.itineraryUrl ? `The whole trip, day by day: ${b.itineraryUrl}` : "";
  const text = [
    "Hi,", intro, `${group}\n${dates}`,
    rooms.length ? `Rooms:\n${rooms.map((r) => `- ${r}`).join("\n")}` : "",
    `At ${b.hostel}:\n${days.length ? days.map((d) => `- ${d}`).join("\n") : "- Nothing booked here apart from the beds."}`,
    `${ask}\n${link}`, full, "Thanks,\nMad Monkey Experiences",
  ].filter(Boolean).join("\n\n");
  const ul = (xs: string[]) => `<ul style="margin:4px 0 12px;padding-left:20px">${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  const html = block("", [
    "<p>Hi,</p>", `<p>${esc(intro)}</p>`, `<p>${esc(group)}<br>${esc(dates)}</p>`,
    rooms.length ? `<p style="margin-bottom:0"><b>Rooms</b></p>${ul(rooms)}` : "",
    `<p style="margin-bottom:0"><b>At ${esc(b.hostel)}</b></p>${days.length ? ul(days) : "<p>Nothing booked here apart from the beds.</p>"}`,
    `<p>${esc(ask)}</p>`,
    `<p style="margin:20px 0"><a href="${esc(link)}" style="background:#1A1A18;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;display:inline-block;font-weight:bold">Check the itinerary</a></p>`,
    b.itineraryUrl ? `<p>The whole trip, day by day: <a href="${esc(b.itineraryUrl)}">${esc(b.itineraryUrl)}</a></p>` : "",
    "<p>Thanks,<br>Mad Monkey Experiences</p>",
  ].join("\n"));
  return { subject, text, html };
}

/** To Hayley and Adel when a GM asks for a change. */
export function changeEmail(o: { hostel: string; title: string; reference: string; by: string | null; note: string; link: string }): Email {
  const who = o.by ? `${o.by} (${o.hostel})` : `The GM at ${o.hostel}`;
  const intro = `${who} checked the itinerary for ${o.title} (${o.reference}) and asked for a change:`;
  const after = "Change the quote or the itinerary, then send it to them again from the trip's booking form page:";
  return {
    subject: `GM check: ${o.hostel} asked for a change on ${o.title} (${o.reference})`,
    text: [intro, o.note, `${after}\n${o.link}`].join("\n\n"),
    html: block("", `<p>${esc(intro)}</p><blockquote style="margin:0 0 12px;padding:8px 12px;border-left:3px solid #1A1A18;background:#f6f6f4;white-space:pre-wrap">${esc(o.note)}</blockquote><p>${esc(after)} <a href="${esc(o.link)}">open it</a></p>`),
  };
}

/** To Hayley and Adel when every hostel on the trip has said the itinerary looks right. */
export function allCheckedEmail(o: { title: string; reference: string; hostels: string[]; link: string }): Email {
  const intro = `Every hostel on ${o.title} (${o.reference}) has checked the itinerary and said it looks right: ${listOf(o.hostels)}.`;
  const next = "Next, the booking form for Reservations:";
  return {
    subject: `GM check done: ${o.title} (${o.reference})`,
    text: [intro, `${next}\n${o.link}`].join("\n\n"),
    html: block("", `<p>${esc(intro)}</p><p>${esc(next)} <a href="${esc(o.link)}">open it</a></p>`),
  };
}

/** The email the booking form goes out with. */
export function bookingFormEmail(o: { title: string; reference: string; partner: string; departs: string | null; fileName: string; link: string }): Email {
  const intro = `The booking form for ${o.partner}, ${o.title} (${o.reference})${o.departs ? `, departing ${dayMonth(o.departs)}` : ""}, is attached (${o.fileName}).`;
  const what = "Guest Info has the guests and the rooms; each hostel has its own tab for activities and transport, with free places on their own rows; then Payment, and a blank Endorsement tab. Fill in the status, reservation and Rezdy IDs as you book.";
  const foot = "Passport numbers and dates of birth are not in the file. They're on the trip's final numbers page if you need them.";
  return {
    subject: `Booking form: ${o.title} (${o.reference}), ${o.partner}`,
    text: [intro, what, `The trip: ${o.link}`, foot].join("\n\n"),
    html: block("", `<p>${esc(intro)}</p><p>${esc(what)}</p><p>The trip: <a href="${esc(o.link)}">open it</a></p><p style="font-size:12px;color:#555">${esc(foot)}</p>`),
  };
}
