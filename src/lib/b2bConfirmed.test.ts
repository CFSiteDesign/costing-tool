import { describe, expect, it } from "vitest";
import { allCheckedEmail, bookingFormEmail, changeEmail, dayMonth, gmEmail, hostels, items, split, stays, type CDay } from "@/lib/b2bConfirmed";
import { CATS, DAYS, LINES, line } from "@/lib/b2bFixtures";

describe("route", () => {
  it("joins consecutive days at a hostel; checkout is the morning after the last night, a leaving day counts toward the stay", () => {
    expect(stays(DAYS, LINES)).toEqual([
      { location_id: "L1", location: "Siem Reap", check_in: "2027-03-31", check_out: "2027-04-02", nights: 2 },
      { location_id: "L2", location: "Phuket", check_in: "2027-04-02", check_out: "2027-04-04", nights: 2 },
    ]);
  });

  it("lists each hostel once even when the route comes back", () => {
    const back: CDay[] = [...DAYS, { id: "d6", day_no: 6, date: "2027-04-05", location_id: "L1", location_name: "Siem Reap" }];
    const h = hostels(back, [...LINES, line("a6", "d6", { kind: "accommodation", title: "Dorm" })]);
    expect(h.map((x) => [x.location, x.stays.length])).toEqual([["Siem Reap", 2], ["Phuket", 1]]);
  });

  it("puts activities and transport in day and time order, and knows who arranges what", () => {
    const it = items(DAYS, LINES, CATS);
    expect(it.map((i) => [i.title, i.time, i.table])).toEqual([
      ["Sunrise Temple Tour", "05:00-09:00", "activity"],
      ["Pub Crawl", "23:00-03:00", "activity"],
      ["Breakfast", "", "activity"],
      ["Bus to Phuket", "", "transport"],          // a custom line, but it reads as transport
      ["Dive day", "08:00", "activity"],
      ["Boat party drinks", "", "activity"],        // F&B, never transport
      ["Pier transfer", "10:00", "transport"],
    ]);
    const by = Object.fromEntries(it.map((i) => [i.title, i]));
    expect(by["Pub Crawl"].gm_arranges).toBe(true);           // nightly event
    expect(by["Breakfast"].gm_arranges).toBe(true);
    expect(by["Sunrise Temple Tour"].gm_arranges).toBe(false); // third party: Reden books it
    expect(by["Bus to Phuket"].custom).toBe(true);
  });

  it("splits the final travellers into paying guests and free places, except on lines for part of the group", () => {
    expect(split({ pax: null }, 22, 20, 2)).toEqual({ paying: 18, free: 2 });
    expect(split({ pax: 5 }, 22, 20, 2)).toEqual({ paying: 5, free: 0 });
    expect(split({ pax: 22 }, 22, 20, 30)).toEqual({ paying: 0, free: 20 });
  });
});

describe("emails", () => {
  const brief = {
    hostel: "Siem Reap", partner: "Student Union", title: "Uni society trip", reference: "Q-2026-027",
    stays: stays(DAYS, LINES).slice(0, 1), travellers: 20, free: 2, rooms: [{ room: "Dorm", beds: "22" }],
    items: items(DAYS, LINES, CATS).filter((i) => i.location === "Siem Reap"), itineraryUrl: "https://x.test/it/abc",
  };

  it("gives the GM their hostel's part: dates, group size, rooms, day by day, and the link", () => {
    const e = gmEmail(brief, "https://x.test/g/TOKEN");
    expect(e.subject).toBe("Please check: Uni society trip at Siem Reap, from Wed 31 Mar");
    expect(e.text).toContain("Group: 20 travellers, 2 of them on free places.");
    expect(e.text).toContain("Dates: Wed 31 Mar to Fri 2 Apr (2 nights).");
    expect(e.text).toContain("- Dorm: 22");
    expect(e.text).toContain("- Wed 31 Mar, 05:00-09:00: Sunrise Temple Tour");
    expect(e.text).toContain("- Wed 31 Mar, 23:00-03:00: Pub Crawl (you arrange)");
    expect(e.text).toContain("- Thu 1 Apr, time to be set: Breakfast (you arrange)");
    expect(e.text).toContain("https://x.test/g/TOKEN");
    expect(e.html).toContain('href="https://x.test/g/TOKEN"');
    expect(e.text + e.html).not.toMatch(/—/);
  });

  it("escapes what a GM or a quote can type", () => {
    const e = changeEmail({ hostel: "Phuket", title: "T", reference: "R", by: "<b>Sam</b>", note: "Pub crawl <script>", link: "https://x.test/q" });
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;b&gt;Sam&lt;/b&gt;");
    expect(e.subject).toBe("GM check: Phuket asked for a change on T (R)");
  });

  it("says when every hostel is happy, and sends the booking form with what's in it", () => {
    expect(allCheckedEmail({ title: "T", reference: "R", hostels: ["Siem Reap", "Phuket"], link: "l" }).text)
      .toContain("said it looks right: Siem Reap and Phuket.");
    const b = bookingFormEmail({ title: "T", reference: "R", partner: "P", departs: "2027-03-31", fileName: "f.xlsx", link: "l" });
    expect(b.subject).toBe("Booking form: T (R), P");
    expect(b.text).toContain("departing Wed 31 Mar, is attached (f.xlsx)");
    expect(b.text).toContain("Passport numbers and dates of birth are not in the file.");
  });

  it("writes dates by hand", () => {
    expect(dayMonth("2026-12-12")).toBe("Sat 12 Dec");
  });
});
