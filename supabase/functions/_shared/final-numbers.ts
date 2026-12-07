// Final numbers (B2B group bookings, drop 2: Hayley's process doc, 7 Dec 2026).
// 37 days before departure the partner gets a private link to this form, due 30 days before departure, with a reminder
// on the due day if it's still outstanding. Hayley and Adel are cc'd on both. Passport number and date of birth are
// deleted the day after the trip ends (Charlie, 7 Dec 2026).
// Shared by the final-numbers Edge Function, the partner form (/f/:token), the staff page and the tests.
// Plain data in, plain data out: no database, no network.

export type Room = "dorm" | "private";

export interface Guest {
  id: string;
  name: string;            // full name as on passport
  nationality: string;
  dob: string | null;      // YYYY-MM-DD
  passport_no: string;     // on the partner form "" means keep the saved one
  passport_saved?: string; // partner form only: last 3 characters of the saved number, never the whole number
  contact: string;         // email or WhatsApp
  room: Room;              // dorm as standard, or a private upgrade request
  share_with: string;
  notes: string;           // dietary needs or anything else
  flight_in: string;       // only asked for when airport transfers are booked or wanted
  flight_out: string;
}

export interface Trip {
  travellers: number | null;
  leader_travelling: boolean; leader_name: string; leader_phone: string; leader_arrival: string;
  extra_airport: boolean; extra_private: boolean; extra_other: string;
  all_adults: boolean;     // the partner confirms every guest is 18 or over
  notes: string;
}

/** What Hayley and Adel add on top of the partner's form. Keyed by guest id so the partner's edits never touch it. */
export interface StaffGuest { free_place: boolean; upgrade: string; note: string }
export interface Staff { guests: Record<string, StaffGuest>; note: string }

export const MAX_GUESTS = 200;
export const FORM_DAYS = 37;     // form email goes out this many days before departure
export const DUE_DAYS = 30;      // final numbers due this many days before departure
export const REMIND_GAP = 3;     // a form sent late is not chased until this many days after it went

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isoDate = (v: unknown) =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null;
const ID = /^[A-Za-z0-9-]{8,64}$/;
const newId = () => globalThis.crypto.randomUUID();

export const emptyTrip = (): Trip => ({
  travellers: null, leader_travelling: false, leader_name: "", leader_phone: "", leader_arrival: "",
  extra_airport: false, extra_private: false, extra_other: "", all_adults: false, notes: "",
});

export const emptyGuest = (id: string = newId()): Guest => ({
  id, name: "", nationality: "", dob: null, passport_no: "", contact: "", room: "dorm", share_with: "", notes: "", flight_in: "", flight_out: "",
});

export const emptyStaff = (): Staff => ({ guests: {}, note: "" });

/** Whatever arrives from the form, as a Trip: known fields only, lengths capped. */
export function cleanTrip(x: unknown): Trip {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const n = typeof o.travellers === "number" ? o.travellers : typeof o.travellers === "string" && o.travellers.trim() ? Number(o.travellers) : NaN;
  return {
    travellers: Number.isFinite(n) ? Math.min(500, Math.max(0, Math.round(n))) : null,
    leader_travelling: o.leader_travelling === true,
    leader_name: text(o.leader_name, 120), leader_phone: text(o.leader_phone, 60), leader_arrival: text(o.leader_arrival, 500),
    extra_airport: o.extra_airport === true, extra_private: o.extra_private === true, extra_other: text(o.extra_other, 1000),
    all_adults: o.all_adults === true,
    notes: text(o.notes, 3000),
  };
}

export const isBlankGuest = (g: Guest) =>
  !g.name && !g.nationality && !g.dob && !g.passport_no && !g.contact && !g.share_with && !g.notes && !g.flight_in && !g.flight_out;

/** Whatever arrives from the form, as guests: known fields only, lengths capped, blank cards dropped, ids unique. */
export function cleanGuests(x: unknown): Guest[] {
  const out: Guest[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(x) ? x.slice(0, MAX_GUESTS) : []) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    let id = typeof o.id === "string" && ID.test(o.id) ? o.id : "";
    if (!id || seen.has(id)) id = newId();
    const g: Guest = {
      id,
      name: text(o.name, 120), nationality: text(o.nationality, 60), dob: isoDate(o.dob),
      passport_no: text(o.passport_no, 30).replace(/\s+/g, "").toUpperCase(),
      contact: text(o.contact, 120), room: o.room === "private" ? "private" : "dorm",
      share_with: text(o.share_with, 200), notes: text(o.notes, 1000),
      flight_in: text(o.flight_in, 200), flight_out: text(o.flight_out, 200),
    };
    if (isBlankGuest(g)) continue;
    seen.add(id);
    out.push(g);
  }
  return out;
}

/** The partner form never gets passport numbers back, so a guest sent without one keeps the number already saved. */
export const keepSavedPassports = (incoming: Guest[], saved: Guest[]): Guest[] => {
  const byId = new Map(saved.map((g) => [g.id, g.passport_no]));
  return incoming.map((g) => (g.passport_no ? g : { ...g, passport_no: byId.get(g.id) ?? "" }));
};

/** Guests as the partner form gets them: passport numbers hidden, last 3 characters shown so they know it's saved. */
export const forPartner = (guests: Guest[]): Guest[] =>
  guests.map(({ passport_no, ...g }) => ({ ...g, passport_no: "", ...(passport_no ? { passport_saved: passport_no.slice(-3) } : {}) }));

export function cleanStaff(x: unknown): Staff {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const guests: Record<string, StaffGuest> = {};
  const g = (o.guests && typeof o.guests === "object" ? o.guests : {}) as Record<string, unknown>;
  for (const [id, v] of Object.entries(g).slice(0, MAX_GUESTS)) {
    if (!ID.test(id)) continue;
    const s = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    const row = { free_place: s.free_place === true, upgrade: text(s.upgrade, 200), note: text(s.note, 1000) };
    if (row.free_place || row.upgrade || row.note) guests[id] = row;
  }
  return { guests, note: text(o.note, 3000) };
}

// Dates -----------------------------------------------------------------------------------------------------------

export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Today's date where the team works (the daily job runs at 08:00 Bangkok). */
export const todayIn = (tz = "Asia/Bangkok", now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** First night, last night and checkout from a frozen version's days. */
export function tripDates(days: { date: string | null }[]) {
  const dates = days.map((d) => d.date).filter((d): d is string => !!isoDate(d)).sort();
  if (!dates.length) return { departs: null, lastNight: null, ends: null, deleteOn: null };
  const lastNight = dates[dates.length - 1];
  const ends = addDays(lastNight, 1);
  return { departs: dates[0], lastNight, ends, deleteOn: addDays(ends, 1) };
}

export const schedule = (departs: string | null) =>
  departs ? { formEmail: addDays(departs, -FORM_DAYS), due: addDays(departs, -DUE_DAYS) } : null;

export function ageOn(dob: string | null, on: string | null): number | null {
  if (!isoDate(dob) || !isoDate(on)) return null;
  const [y, m, d] = dob!.split("-").map(Number);
  const [Y, M, D] = on!.split("-").map(Number);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
}

export type AgeFlag = "under_18" | "over_35" | null;
/** Age on the first day of the trip: under 18 can't come; over 35 is flagged for Hayley. */
export function ageFlag(dob: string | null, departs: string | null): AgeFlag {
  const a = ageOn(dob, departs);
  return a == null ? null : a < 18 ? "under_18" : a > 35 ? "over_35" : null;
}

// What happens when ---------------------------------------------------------------------------------------------

export interface Progress {
  today: string; departs: string | null; status: string; partnerEmail: boolean;
  requestSentAt: string | null; reminderSentAt: string | null; submittedAt: string | null;
}

/** Which email the daily job owes this trip today, if any. Only Accepted trips: Confirmed means the numbers are in. */
export function dueStep(p: Progress): "form" | "reminder" | null {
  const s = schedule(p.departs);
  if (p.status !== "accepted" || !s || !p.partnerEmail || p.today >= p.departs!) return null;
  if (!p.requestSentAt) return p.today >= s.formEmail ? "form" : null;
  if (p.submittedAt || p.reminderSentAt || p.today < s.due) return null;
  return addDays(p.requestSentAt.slice(0, 10), REMIND_GAP) <= p.today ? "reminder" : null;
}

/** Why the partner can no longer edit, or null while the form is open. */
export function lockReason(o: { status: string; today: string; departs: string | null; passportsDeletedAt: string | null }): string | null {
  if (o.passportsDeletedAt) return "The trip is over, so this form is closed.";
  if (o.status === "cancelled") return "This trip was cancelled, so this form is closed.";
  if (o.status === "confirmed" || o.status === "paid") return "We've confirmed the trip, so the form is locked. Reply to our email if anything changes.";
  if (o.departs && o.today >= o.departs) return "The trip has started, so this form is closed.";
  if (o.status !== "accepted") return "This form isn't open right now. Reply to our email if you need it.";
  return null;
}

/** What stops the partner pressing Send. Saving a draft is always allowed. */
export function sendProblems(trip: Trip, guests: Guest[], departs: string | null): string[] {
  const out: string[] = [];
  if (trip.travellers == null || trip.travellers < 1) out.push("Add the final number of travellers.");
  if (trip.leader_travelling && (!trip.leader_name || !trip.leader_phone)) out.push("Add the tour leader's name and contact number.");
  if (!guests.length) out.push("Add your guests.");
  guests.forEach((g, i) => {
    const missing = [
      !g.name && "full name", !g.nationality && "nationality", !g.dob && "date of birth",
      !g.passport_no && !g.passport_saved && "passport number", !g.contact && "email or WhatsApp",
    ].filter(Boolean) as string[];
    const who = `Guest ${i + 1}${g.name ? ` (${g.name})` : ""}`;
    if (missing.length) out.push(`${who}: add ${listOf(missing)}.`);
    if (ageFlag(g.dob, departs) === "under_18") out.push(`${who} is under 18 on the first day of the trip.`);
  });
  if (!trip.all_adults) out.push("Confirm every guest is 18 or over.");
  return out;
}

/** Shown, not blocking: the count and the list disagree. */
export function countWarning(trip: Trip, guests: Guest[]): string | null {
  if (trip.travellers == null || trip.travellers === guests.length) return null;
  return `${plural(trip.travellers, "traveller")} but ${plural(guests.length, "guest")} listed.`;
}

// Emails ----------------------------------------------------------------------------------------------------------

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
// spelled out by hand: Deno, Node and browsers don't agree on commas in toLocaleDateString
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const parts = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); return { dow: d.getUTCDay(), day: d.getUTCDate(), m: d.getUTCMonth(), y: d.getUTCFullYear() }; };
/** "Saturday 19 December 2026" */
export const longDate = (iso: string) => { const p = parts(iso); return `${DAY_NAMES[p.dow]} ${p.day} ${MONTHS[p.m]} ${p.y}`; };
/** "19 Dec" */
export const shortDate = (iso: string) => { const p = parts(iso); return `${p.day} ${MONTHS[p.m].slice(0, 3)}`; };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export interface Email { subject: string; html: string; text: string }

const wrap = (paras: string[], button?: { href: string; label: string }) => `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:600px;font-size:14px;line-height:1.5">
${paras.map((p, i) => (button && i === 2
    ? `<p style="margin:20px 0"><a href="${esc(button.href)}" style="background:#1A1A18;color:#fff;text-decoration:none;padding:10px 18px;border-radius:6px;display:inline-block;font-weight:bold">${esc(button.label)}</a></p>\n`
    : "") + `<p>${p}</p>`).join("\n")}
</div>`;

/** To the partner: the form (37 days out, or by hand) or the reminder (due day). */
export function partnerEmail(o: {
  kind: "form" | "reminder"; firstName: string; title: string; reference: string; departs: string; today: string; link: string;
}): Email {
  const due = addDays(o.departs, -DUE_DAYS);
  const hi = `Hi${o.firstName ? ` ${o.firstName}` : ""},`;
  const starts = `starts on ${longDate(o.departs)}`;
  if (o.kind === "form") {
    const by = o.today > due ? "as soon as you can" : `by ${longDate(due)}, 30 days before departure`;
    const subject = o.today > due ? `Final numbers for ${o.title}` : `Final numbers for ${o.title}, due ${shortDate(due)}`;
    const need = "We need the final number of travellers, the tour leader's details if one is travelling, any extras (airport transfers, private room upgrades, anything else), and for each guest: name as on their passport, nationality, date of birth, passport number, email or WhatsApp, room and any notes.";
    const lines = [
      hi,
      `${o.title} (${o.reference}) ${starts}. Please send us your final numbers ${by}.`,
      `You can save the form and come back to it, and keep editing until we confirm the trip. ${need}`,
      "Passport details are only seen by our bookings team and are deleted after the trip.",
      "Any questions, just reply to this email.",
      "Mad Monkey Hostels",
    ];
    return {
      subject,
      html: wrap(lines.map(esc), { href: o.link, label: "Fill in the final numbers" }),
      text: [...lines.slice(0, 2), `Fill them in here: ${o.link}`, ...lines.slice(2)].join("\n\n"),
    };
  }
  const today = o.today === due;
  const lines = [
    hi,
    `A reminder that the final numbers for ${o.title} (${o.reference}) are ${today ? "due today" : "now due"}. The trip ${starts}.`,
    "If you've started the form, everything you saved is still there.",
    "Any questions, just reply to this email.",
    "Mad Monkey Hostels",
  ];
  return {
    subject: `Reminder: final numbers for ${o.title} ${today ? "are due today" : "are due"}`,
    html: wrap(lines.map(esc), { href: o.link, label: "Fill in the final numbers" }),
    text: [...lines.slice(0, 2), `Fill them in here: ${o.link}`, ...lines.slice(2)].join("\n\n"),
  };
}

/** To Hayley and Adel when the partner presses Send. Counts and flags only: never passport details. */
export function staffEmail(o: {
  again: boolean; partner: string; title: string; reference: string; departs: string | null; quotePax: number;
  trip: Trip; guests: Guest[]; link: string;
}): Email {
  const flags = o.guests.map((g) => ageFlag(g.dob, o.departs));
  const over35 = flags.filter((f) => f === "over_35").length;
  const privates = o.guests.filter((g) => g.room === "private").length;
  const extras = [o.trip.extra_airport && "airport transfers", o.trip.extra_private && "private room upgrades", o.trip.extra_other && `other: ${o.trip.extra_other}`]
    .filter(Boolean) as string[];
  const facts = [
    `Travellers: ${o.trip.travellers ?? "not given"} (the quote has ${o.quotePax})`,
    `Guests listed: ${o.guests.length}`,
    `Private room requests: ${privates}`,
    `Extras asked for: ${extras.length ? listOf(extras) : "none"}`,
    `Tour leader travelling: ${o.trip.leader_travelling ? `yes, ${o.trip.leader_name || "name not given"}` : "no"}`,
    `Over 35 on the first day: ${over35}`,
  ];
  const warn = countWarning(o.trip, o.guests);
  const subject = `${o.again ? "Final numbers updated" : "Final numbers in"}: ${o.partner}, ${o.title} (${o.reference})`;
  const intro = `${o.partner} ${o.again ? "updated" : "sent"} the final numbers for ${o.title} (${o.reference})${o.departs ? `, departing ${longDate(o.departs)}` : ""}.`;
  const ask = "Check them and add free places, upgrades and notes:";
  const foot = "Passport details are on the page only, never in email.";
  return {
    subject,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:600px;font-size:14px;line-height:1.5">
<p>${esc(intro)}</p>
<ul>${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
${warn ? `<p><b>${esc(warn)}</b></p>` : ""}
<p>${esc(ask)} <a href="${esc(o.link)}">open the final numbers</a></p>
<p style="font-size:12px;color:#555">${esc(foot)}</p>
</div>`,
    text: [intro, facts.map((f) => `- ${f}`).join("\n"), warn ?? "", `${ask}\n${o.link}`, foot].filter(Boolean).join("\n\n"),
  };
}
