import { describe, expect, it } from "vitest";
import { buildBookingForm, sheetNames, type CellV, type FormInput, type RowV } from "@/lib/bookingForm";
import { toXlsx } from "@/lib/bookingFormXlsx";
import { buildRows } from "@/lib/roomBlock";
import { emptyGuest, emptyTrip, type Guest } from "@/lib/finalNumbers";
import { CATS, DAYS, LINES } from "@/lib/b2bFixtures";

const g = (id: string, o: Partial<Guest>): Guest => ({ ...emptyGuest(id), ...o });
const GUESTS = [
  g("guest-0001", { name: "Alex Sample", contact: "alex@example.com", flight_in: "VN123 31 Mar 14:05", room: "dorm", notes: "Vegetarian", passport_no: "SAMPLE001", dob: "2004-02-10" }),
  g("guest-0002", { name: "Jamie Example", contact: "+353 85 000 0000", room: "private", share_with: "Alex Sample", passport_no: "SAMPLE002", dob: "1989-07-01" }),
  g("guest-0003", { name: "Sam Placeholder", contact: "sam@example.com" }),
];
const VERSION = { version_no: 2, total_usd: 2490, per_person_usd: 113.18, pax_count: 22, days: DAYS, lines: LINES };

const input = (o: Partial<FormInput> = {}): FormInput => ({
  quote: { title: "Uni society trip", reference: "Q-2026-027", partner: "Student Union", pax_count: 22 },
  version: VERSION,
  categories: CATS,
  rooms: buildRows(VERSION as never),
  final: {
    trip: { ...emptyTrip(), travellers: 20, leader_travelling: true, leader_name: "Robin Hart", leader_phone: "+44 7700 900000", leader_arrival: "Lands 31 Mar 09:00", extra_airport: true, notes: "Two vegetarians." },
    guests: GUESTS,
    staff: { guests: { "guest-0003": { free_place: true, upgrade: "", note: "Tour company staff" }, "guest-0002": { free_place: false, upgrade: "Twin room", note: "" } }, note: "Invoice to the union, not Robin." },
    submitted_at: "2026-12-05T10:00:00Z",
  },
  paidAt: null,
  today: "2026-12-07",
  ...o,
});

const text = (r: RowV) => r.map((x) => (x?.v instanceof Date ? x.v.toISOString().slice(0, 10) : x?.v ?? "")).join("|");
const sheet = (f: ReturnType<typeof buildBookingForm>, name: string) => f.sheets.find((s) => s.name === name)!;

describe("booking form", () => {
  const f = buildBookingForm(input());

  it("has Guest Info, one tab per hostel in route order, Payment and a blank Endorsement", () => {
    expect(f.sheets.map((s) => s.name)).toEqual(["Guest Info", "Siem Reap", "Phuket", "Payment", "Endorsement"]);
    expect(f.fileName).toBe("booking-form-q-2026-027-uni-society-trip.xlsx");
    expect(sheet(f, "Endorsement").rows.map(text).join("\n")).toBe("Endorsement|||||\nAdded by Adel.|||||\n");
  });

  it("lists the tour leader and the guests with contact split into email and phone, and never a passport number or birth date", () => {
    const rows = sheet(f, "Guest Info").rows.map(text);
    expect(rows[2].startsWith("#|Guest name|Email|Phone|Arrival info|Departure info|Room req|Notes|Free place|Status||Location|Check in")).toBe(true);
    expect(rows[3]).toMatch(/^TL\|Robin Hart \(tour leader\)\|\|\+44 7700 900000\|Lands 31 Mar 09:00/);
    expect(rows[4]).toMatch(/^1\|Alex Sample\|alex@example.com\|\|VN123 31 Mar 14:05\|\|Dorm\|Vegetarian\|\|/);
    expect(rows[5]).toMatch(/^2\|Jamie Example\|\|\+353 85 000 0000\|\|\|Private \(requested\), sharing with Alex Sample\. Upgrade: Twin room\|\|\|/);
    expect(rows[6]).toMatch(/^3\|Sam Placeholder\|sam@example.com\|\|\|\|Dorm\|Our note: Tour company staff\|Yes\|/);
    const all = f.sheets.flatMap((s) => s.rows.map(text)).join("\n");
    expect(all).not.toMatch(/SAMPLE00|2004-02-10|1989-07-01/);
  });

  it("puts the rooms beside the guests, from the room block, with Status and Reservation ID blank", () => {
    const rows = sheet(f, "Guest Info").rows.map(text);
    expect(rows[3].split("|").slice(11)).toEqual(["Siem Reap", "2027-03-31", "2027-04-02", "22", "Dorm", "12", "Rate per bed per night", "", ""]);
    expect(rows[4].split("|").slice(11)).toEqual(["Phuket", "2027-04-02", "2027-04-04", "22", "Dorm", "14", "Rate per bed per night", "", ""]);
  });

  it("totals the guests and carries the notes and extras", () => {
    const rows = sheet(f, "Guest Info").rows.map(text);
    expect(rows).toContain("|Travellers|20");
    expect(rows).toContain("|Paying guests|19");
    expect(rows).toContain("|Free places|1");
    expect(rows).toContain("|Guests named|3");
    expect(rows.some((r) => r.startsWith("|Partner's booking notes|Two vegetarians."))).toBe(true);
    expect(rows.some((r) => r.startsWith("|Extras asked for|Airport transfers"))).toBe(true);
    expect(rows.some((r) => r.startsWith("|Our notes|Invoice to the union, not Robin."))).toBe(true);
  });

  it("gives each hostel its activities with free places on their own row, then transport", () => {
    const rows = sheet(f, "Siem Reap").rows.map(text);
    expect(rows[0]).toBe("Siem Reap: Wed 31 Mar to Fri 2 Apr (2 nights)|||||||");
    expect(rows[2]).toBe("Activity|Date|Time|Capacity|Status|Unit PP $|Rezdy booking ID|Remarks");
    expect(rows[3]).toBe("Sunrise Temple Tour|2027-03-31|05:00-09:00|19||18||Paying guests");
    expect(rows[4]).toBe("Sunrise Temple Tour|2027-03-31|05:00-09:00|1||0||Free place");
    expect(rows[5]).toBe("Pub Crawl|2027-03-31|23:00-03:00|19||8.5||Paying guests. GM arranges");
    expect(rows[6]).toBe("Pub Crawl|2027-03-31|23:00-03:00|1||0||Free place. GM arranges");
    expect(rows[7]).toBe("Breakfast|2027-04-01||19||4||Paying guests. GM arranges");
    // the airport transfers the partner asked for, which aren't on the quote, land on the first hostel
    const t = rows.indexOf("Transport|Date|Time|Capacity|Status|Unit PP $|Rezdy booking ID|Remarks");
    expect(rows[t + 1]).toBe("Airport transfers (asked for on the final numbers form)|2027-03-31||20||||Not on the quote: price it and add it to the invoice. Flights are on Guest Info.");
  });

  it("prices whole-group lines per booking, keeps part-group counts, and shows comps at zero", () => {
    const rows = sheet(f, "Phuket").rows.map(text);
    expect(rows).toContain("Dive day|2027-04-03|08:00|5||90||Paying guests");
    expect(rows).toContain("Boat party drinks|2027-04-03||19||10||Paying guests. Added by hand on the quote");
    expect(rows).toContain("Bus to Phuket|2027-04-02||20||400||Whole group. Price per booking, 2 needed. Added by hand on the quote");
    expect(rows).toContain("Pier transfer|2027-04-04|10:00|20||0||Whole group. Price per booking. Comped on the quote");
    expect(f.summary).toMatchObject({ travellers: 20, named: 3, free: 1, paying: 19, hostels: 2 });
  });

  it("shows the invoice total, the due date 15 days out, and flags a changed head count", () => {
    const rows = sheet(f, "Payment").rows.map(text);
    expect(rows).toContain("Invoice total (USD)|2490");
    expect(rows).toContain("Final invoice due (15 days before departure)|2027-03-16");
    expect(rows).toContain("Paid|Not paid yet");
    expect(rows).toContain("Check|The total is the accepted quote for 22 travellers. The final numbers say 20: check the invoice.");
    expect(f.summary.warnings).toContain("The final numbers say 20 travellers; the quote was for 22.");
    const paid = buildBookingForm(input({ paidAt: "2027-02-01T03:00:00Z" }));
    expect(sheet(paid, "Payment").rows.map(text)).toContain("Paid|Paid, marked on Monday 1 February 2027");
  });

  it("still makes a form before the final numbers are in", () => {
    const early = buildBookingForm(input({ final: null, roomsFromQuote: true }));
    expect(early.summary).toMatchObject({ travellers: 22, named: 0, free: 0, paying: 22 });
    expect(early.summary.warnings).toEqual([
      "No guests on the final numbers yet, so Guest Info has no names.",
      "No room block was saved, so the rooms come straight from the quote.",
    ]);
    expect(sheet(early, "Guest Info").rows.map(text)[3]).toMatch(/^No guests on the final numbers yet/);
  });

  it("makes sheet names Excel accepts", () => {
    expect(sheetNames(["Payment", "payment", "A/B: [x]", "x".repeat(40)])).toEqual(["Payment", "payment (2)", "A B x", "x".repeat(31)]);
  });

  it("writes a real .xlsx", async () => {
    const { default: writeXlsxFile } = await import("write-excel-file/node");
    const { data, options } = toXlsx(f);
    const buf = (await writeXlsxFile(data as never, { ...options, buffer: true } as never)) as unknown as Buffer;
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    if (process.env.BOOKING_FORM_OUT) (await import("node:fs")).writeFileSync(process.env.BOOKING_FORM_OUT, buf);
    // every spanned cell is followed by the right number of placeholders
    for (const s of f.sheets) for (const r of s.rows) r.forEach((x: CellV | null, i) => {
      if (x?.span) expect(r.slice(i + 1, i + x.span).every((y) => y === null)).toBe(true);
    });
  });
});
