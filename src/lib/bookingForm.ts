/**
 * Booking form (B2B process, Hayley, Dec 2026; drop 3): made at Confirmed for Reservations (Adel + Reden), in the layout
 * Cai sends for creator trips (the Reece takeover form). Built from the accepted version, the room block and the
 * partner's final numbers plus our own additions (free places, upgrades, notes).
 *   Guest Info   guests (left) and rooms (right); Status and Reservation ID left blank for Adel
 *   one per hostel  activities, then transport; free places on their own rows (they go on a separate Rezdy booking);
 *                   Status and Rezdy booking ID left blank for Reden
 *   Payment      the partner invoice total and whether it's paid
 *   Endorsement  blank: Adel adds it
 * Passport numbers and dates of birth never go in. Pure: returns a description of the sheets; bookingFormXlsx.ts writes it.
 */
import { addDays, longDate, plural, type Guest, type Staff, type Trip } from "@/lib/finalNumbers";
import { hostels as routeHostels, items as tripItems, split, stayText, type CDay, type CLine, type Item } from "@/lib/b2bConfirmed";
import type { BlockRow } from "@/lib/roomBlock";

export interface CellV {
  v: string | number | Date | null;
  bold?: boolean; color?: string; bg?: string; format?: string; span?: number; size?: number; wrap?: boolean; height?: number;
}
export type RowV = (CellV | null)[];
export interface SheetModel { name: string; widths: number[]; rows: RowV[] }

export interface FormInput {
  quote: { title: string; reference: string; partner: string; pax_count: number };
  version: { version_no: number; total_usd: number | string; per_person_usd?: number | string | null; pax_count: number; days: CDay[]; lines: CLine[] };
  categories?: Record<string, string>;      // Experience Database category by product id
  rooms: BlockRow[];                        // the saved room block, or buildRows(version) when none was saved
  roomsFromQuote?: boolean;
  final: { trip: Trip | null; guests: Guest[]; staff: Staff; submitted_at: string | null } | null;
  paidAt: string | null;
  today: string;                            // YYYY-MM-DD
}

export interface BookingForm {
  fileName: string;
  sheets: SheetModel[];
  summary: {
    travellers: number; named: number; free: number; paying: number; hostels: number; activities: number; transport: number;
    warnings: string[];
  };
}

// Reece form colours
const HEAD = "#356854", ALT = "#F6F8F9", MUTED = "#6C6C6C", BLACK = "#000000", WHITE = "#FFFFFF", RED = "#C73232";
const MONEY = "$#,##0.00", DATE = "dd/mm/yyyy";

const c = (v: CellV["v"], o: Omit<CellV, "v"> = {}): CellV => ({ v, ...o });
const date = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`) : null);
const spanned = (cell: CellV, n: number): RowV => [{ ...cell, span: n }, ...Array<null>(n - 1).fill(null)];
const header = (labels: string[]): RowV => labels.map((l, i) => c(l, { bold: true, color: WHITE, bg: HEAD, wrap: true, ...(i === 0 ? { height: 30 } : {}) }));
const shade = (row: RowV): RowV => row.map((x) => (x ? { ...x, bg: x.bg ?? ALT } : c(null, { bg: ALT })));
const join = (xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(". ");

/** Excel's rules: 31 characters, none of []:*?/\, unique ignoring case. */
export function sheetNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    const base = (n.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim() || "Sheet").slice(0, 31);
    let name = base, k = 2;
    while (seen.has(name.toLowerCase())) name = `${base.slice(0, 31 - ` (${k})`.length)} (${k++})`;
    seen.add(name.toLowerCase());
    return name;
  });
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
const capacity = (beds: string) => (/^\d+$/.test(beds.trim()) ? Number(beds) : beds);
const contactCells = (contact: string) => (/@/.test(contact) ? [contact, ""] : ["", contact]);

export function buildBookingForm(input: FormInput): BookingForm {
  const { quote, version, final } = input;
  const trip = final?.trip ?? null;
  const staff = final?.staff ?? { guests: {}, note: "" };
  const guests = final?.guests ?? [];
  const quotePax = version.pax_count || quote.pax_count;
  const travellers = trip?.travellers ?? quotePax;
  const free = Math.min(travellers, guests.filter((g) => staff.guests[g.id]?.free_place).length);
  const paying = Math.max(0, travellers - free);
  const route = routeHostels(version.days, version.lines);
  const all = tripItems(version.days, version.lines, input.categories ?? {});
  const departs = route.flatMap((h) => h.stays).map((s) => s.check_in).filter((d): d is string => !!d).sort()[0] ?? null;
  const total = Number(version.total_usd) || 0;
  const perPerson = version.per_person_usd != null ? Number(version.per_person_usd) : quotePax ? Math.round((total / quotePax) * 100) / 100 : 0;
  const madeFrom = `Made ${longDate(input.today)} from the accepted quote (version ${version.version_no})${final?.guests.length ? " and the partner's final numbers" : ""}.`;

  // Guest Info ----------------------------------------------------------------------------------------------------
  const G = ["#", "Guest name", "Email", "Phone", "Arrival info", "Departure info", "Room req", "Notes", "Free place", "Status"];
  const R = ["Location", "Check in", "Check out", "Capacity", "Room category", "Rate per night (USD)", "Remarks", "Status", "Reservation ID"];
  const guestRows: RowV[] = [];
  if (trip?.leader_travelling) {
    const [email, phone] = contactCells(trip.leader_phone);
    guestRows.push(["TL", `${trip.leader_name || "Name not given"} (tour leader)`, email, phone, trip.leader_arrival, "", "", "", "", ""].map((v) => c(v)));
  }
  guests.forEach((g, i) => {
    const s = staff.guests[g.id];
    const [email, phone] = contactCells(g.contact);
    const room = `${g.room === "private" ? "Private (requested)" : "Dorm"}${g.share_with ? `, sharing with ${g.share_with}` : ""}${s?.upgrade ? `. Upgrade: ${s.upgrade}` : ""}`;
    guestRows.push([
      c(i + 1), c(g.name), c(email), c(phone), c(g.flight_in), c(g.flight_out), c(room),
      c(join([g.notes, s?.note && `Our note: ${s.note}`])), c(s?.free_place ? "Yes" : ""), c(""),
    ]);
  });
  const roomRows: RowV[] = input.rooms.map((r) => [
    c(r.location), c(date(r.check_in), { format: DATE }), c(date(r.check_out), { format: DATE }), c(capacity(r.beds)), c(r.room),
    c(r.rate_usd, { format: MONEY }), c(join([r.note, r.basis === "room" ? "Rate per room per night" : "Rate per bed per night"])), c(""), c(""),
  ]);
  const guestInfo: RowV[] = [
    spanned(c(`${quote.title} (${quote.reference}), ${quote.partner}`, { bold: true, size: 13 }), 10),
    spanned(c(`${madeFrom} Fill in Status and Reservation ID as you book.`, { color: MUTED }), 10),
    [...header(G), null, ...header(R)],
  ];
  for (let i = 0; i < Math.max(guestRows.length, roomRows.length, 1); i++) {
    const g = guestRows[i] ?? (i === 0 ? spanned(c("No guests on the final numbers yet", { color: MUTED }), G.length) : G.map(() => null));
    const row = [...(i % 2 ? shade(g) : g), null, ...(roomRows[i] ?? R.map(() => null))];
    guestInfo.push(row);
  }
  const label = (s: string) => c(s, { bold: true, color: WHITE, bg: BLACK });
  guestInfo.push([], ...[
    ["Travellers", travellers], ["Paying guests", paying], ["Free places", free], ["Guests named", guests.length],
  ].map(([k, v]) => [null, label(String(k)), c(v as number, { bold: true })]));
  const extras = [trip?.extra_airport && "Airport transfers", trip?.extra_private && "Private room upgrades", trip?.extra_other].filter(Boolean) as string[];
  const notes: [string, string][] = [
    ["Partner's booking notes", trip?.notes ?? ""],
    ["Extras asked for", extras.join(", ")],
    ["Our notes", staff.note],
  ];
  const someNotes = notes.filter(([, v]) => v);
  if (someNotes.length) guestInfo.push([], ...someNotes.map(([k, v]) => [null, label(k), ...spanned(c(v, { wrap: true }), 8)]));

  // One tab per hostel ---------------------------------------------------------------------------------------------
  const T = ["Activity", "Date", "Time", "Capacity", "Status", "Unit PP $", "Rezdy booking ID", "Remarks"];
  const wantsAirport = !!trip?.extra_airport && !all.some((i) => /airport/i.test(i.title));
  let activityRows = 0, transportRows = 0;
  const bookingRows = (i: Item): RowV[] => {
    const sp = split(i, quotePax, travellers, free);
    const price = i.is_comp ? 0 : i.unit_price_usd;
    const base = (n: number, remarks: string, p: number | null) =>
      [c(i.title, { bold: true }), c(date(i.date), { format: DATE }), c(i.time), c(n), c(""), c(p, { format: MONEY }), c(""), c(remarks)];
    const how = join([i.gm_arranges && "GM arranges", i.custom && "Added by hand on the quote", i.is_comp && "Comped on the quote"]);
    if (!i.per_person) {
      return [base(sp.paying + sp.free, join(["Whole group", `Price per booking${i.qty > 1 ? `, ${i.qty} needed` : ""}`, how]), price)];
    }
    const rows = [base(sp.paying, join(["Paying guests", how]), price)];
    if (sp.free) rows.push(shade(base(sp.free, join(["Free place", i.gm_arranges && "GM arranges"]), 0)));
    return rows;
  };
  const hostelSheets: SheetModel[] = route.map((h, hi) => {
    const mine = all.filter((i) => i.location_id === h.location_id && i.location === h.location);
    const acts = mine.filter((i) => i.table === "activity").flatMap(bookingRows);
    const moves = mine.filter((i) => i.table === "transport").flatMap(bookingRows);
    if (hi === 0 && wantsAirport) {
      moves.unshift([
        c("Airport transfers (asked for on the final numbers form)", { bold: true }), c(date(h.stays[0]?.check_in ?? null), { format: DATE }), c(""),
        c(travellers), c(""), c(null), c(""), c("Not on the quote: price it and add it to the invoice. Flights are on Guest Info."),
      ]);
    }
    activityRows += acts.length; transportRows += moves.length;
    const none = (s: string) => [spanned(c(s, { color: MUTED }), T.length)];
    return {
      name: h.location,
      widths: [52, 13, 13, 10, 12, 12, 18, 40],
      rows: [
        spanned(c(`${h.location}: ${h.stays.map(stayText).join("; ")}`, { bold: true, size: 13 }), T.length),
        spanned(c(`${plural(paying, "paying guest")}, ${plural(free, "free place")}. Fill in Status and Rezdy booking ID as you book.`, { color: MUTED }), T.length),
        header(T),
        ...(acts.length ? acts : none("Nothing booked at this hostel on the quote, apart from the beds")),
        [], [],
        header(["Transport", ...T.slice(1)]),
        ...(moves.length ? moves : none("No transport from this hostel on the quote")),
      ],
    };
  });

  // Payment ----------------------------------------------------------------------------------------------------------
  const invoiceDue = departs ? addDays(departs, -15) : null;
  const pay: [string, CellV][] = [
    ["Partner", c(quote.partner)],
    ["Trip", c(`${quote.title} (${quote.reference})`)],
    ["Accepted quote", c(`Version ${version.version_no}`)],
    ["Invoice total (USD)", c(total, { format: MONEY, bold: true })],
    ["Per person (USD)", c(perPerson, { format: MONEY })],
    ["Travellers on the quote", c(quotePax)],
    ["Travellers on the final numbers", trip?.travellers != null ? c(trip.travellers) : c("Not in yet")],
    ["Free places", c(free)],
    ["Paying travellers", c(paying)],
    ["Departs", c(date(departs), { format: DATE })],
    ["Final invoice due (15 days before departure)", c(date(invoiceDue), { format: DATE })],
    ["Paid", c(input.paidAt ? `Paid, marked on ${longDate(input.paidAt.slice(0, 10))}` : "Not paid yet")],
    ["Invoice number", c("")],
    ["Currency", c("USD, as quoted")],
  ];
  if (trip?.travellers != null && trip.travellers !== quotePax) {
    pay.push(["Check", c(`The total is the accepted quote for ${quotePax} travellers. The final numbers say ${trip.travellers}: check the invoice.`, { color: RED, bold: true, wrap: true })]);
  }
  const payment: SheetModel = {
    name: "Payment", widths: [44, 60],
    rows: [
      spanned(c("Payment", { bold: true, size: 13 }), 2),
      spanned(c("The partner invoice. Adel sends the final invoice; payment is due 15 days before departure.", { color: MUTED }), 2),
      header(["Item", "Value"]),
      ...pay.map(([k, v], i) => (i % 2 ? shade([c(k, { bold: true }), v]) : [c(k, { bold: true }), v])),
    ],
  };

  const endorsement: SheetModel = {
    name: "Endorsement", widths: [34, 20, 20, 20, 20, 34],
    rows: [spanned(c("Endorsement", { bold: true, size: 13 }), 6), spanned(c("Added by Adel.", { color: MUTED }), 6), []],
  };

  const sheets = [{ name: "Guest Info", widths: [6, 28, 30, 18, 26, 26, 28, 36, 10, 12, 3, 22, 12, 12, 10, 24, 12, 32, 12, 16], rows: guestInfo }, ...hostelSheets, payment, endorsement];
  sheetNames(sheets.map((s) => s.name)).forEach((n, i) => (sheets[i].name = n));

  const warnings = [
    !guests.length && "No guests on the final numbers yet, so Guest Info has no names.",
    final && guests.length > 0 && !final.submitted_at && "The partner hasn't pressed Send on the final numbers, so the guest list may still change.",
    input.roomsFromQuote && "No room block was saved, so the rooms come straight from the quote.",
    trip?.travellers != null && trip.travellers !== quotePax && `The final numbers say ${trip.travellers} travellers; the quote was for ${quotePax}.`,
    route.some((h) => !h.location_id) && "Some days on the quote have no hostel set.",
  ].filter(Boolean) as string[];

  return {
    fileName: `booking-form-${slug(quote.reference)}-${slug(quote.title) || "trip"}.xlsx`,
    sheets,
    summary: { travellers, named: guests.length, free, paying, hostels: route.length, activities: activityRows, transport: transportRows, warnings },
  };
}
