import { describe, it, expect } from "vitest";
import {
  ageFlag, ageOn, cleanGuests, cleanStaff, cleanTrip, countWarning, dueStep, emptyTrip, forPartner, keepSavedPassports,
  lockReason, partnerEmail, schedule, sendProblems, staffEmail, todayIn, tripDates, type Guest, type Progress,
} from "./finalNumbers";

const guest = (o: Partial<Guest> = {}): Guest => ({
  id: "g-0000001", name: "Sam Lee", nationality: "Australian", dob: "2000-05-01", passport_no: "PA1234567", contact: "sam@example.com",
  room: "dorm", share_with: "", notes: "", flight_in: "", flight_out: "", ...o,
});

describe("schedule", () => {
  it("form email 37 days out, due 30 days out", () => {
    // Reight Escapes departs 18 Jan 2027: form on Sat 12 Dec, due Sat 19 Dec
    expect(schedule("2027-01-18")).toEqual({ formEmail: "2026-12-12", due: "2026-12-19" });
    expect(schedule(null)).toBeNull();
  });
  it("trip dates: checkout is the day after the last night, deletion the day after that", () => {
    expect(tripDates([{ date: "2027-01-20" }, { date: null }, { date: "2027-01-18" }, { date: "2027-01-26" }]))
      .toEqual({ departs: "2027-01-18", lastNight: "2027-01-26", ends: "2027-01-27", deleteOn: "2027-01-28" });
    expect(tripDates([{ date: null }]).departs).toBeNull();
  });
  it("today in Bangkok", () => {
    expect(todayIn("Asia/Bangkok", new Date("2026-12-11T18:00:00Z"))).toBe("2026-12-12");
  });
});

describe("dueStep", () => {
  const base: Progress = { today: "2026-12-12", departs: "2027-01-18", status: "accepted", partnerEmail: true, requestSentAt: null, reminderSentAt: null, submittedAt: null };
  it("sends the form on day 37, not before", () => {
    expect(dueStep(base)).toBe("form");
    expect(dueStep({ ...base, today: "2026-12-11" })).toBeNull();
  });
  it("a trip accepted late gets the form at once", () => {
    expect(dueStep({ ...base, today: "2027-01-02" })).toBe("form");
  });
  it("reminds on the due day only if nothing has come in", () => {
    const sent = { ...base, requestSentAt: "2026-12-12T01:00:00Z" };
    expect(dueStep({ ...sent, today: "2026-12-18" })).toBeNull();
    expect(dueStep({ ...sent, today: "2026-12-19" })).toBe("reminder");
    expect(dueStep({ ...sent, today: "2026-12-19", submittedAt: "2026-12-15T00:00:00Z" })).toBeNull();
    expect(dueStep({ ...sent, today: "2026-12-20", reminderSentAt: "2026-12-19T01:00:00Z" })).toBeNull();
  });
  it("a form sent late isn't chased the next day", () => {
    const late = { ...base, today: "2027-01-03", requestSentAt: "2027-01-02T01:00:00Z" };
    expect(dueStep(late)).toBeNull();
    expect(dueStep({ ...late, today: "2027-01-05" })).toBe("reminder");
  });
  it("nothing for confirmed trips, trips with no dates or email, or trips that have started", () => {
    expect(dueStep({ ...base, status: "confirmed" })).toBeNull();
    expect(dueStep({ ...base, departs: null })).toBeNull();
    expect(dueStep({ ...base, partnerEmail: false })).toBeNull();
    expect(dueStep({ ...base, today: "2027-01-18" })).toBeNull();
  });
});

describe("ages", () => {
  it("age on the first day of the trip", () => {
    expect(ageOn("2000-01-18", "2027-01-18")).toBe(27);
    expect(ageOn("2000-01-19", "2027-01-18")).toBe(26);
  });
  it("flags under 18 and over 35", () => {
    expect(ageFlag("2009-01-19", "2027-01-18")).toBe("under_18");
    expect(ageFlag("2009-01-18", "2027-01-18")).toBeNull();
    expect(ageFlag("1991-01-18", "2027-01-18")).toBe("over_35"); // turns 36 that day
    expect(ageFlag("1991-01-19", "2027-01-18")).toBeNull();      // still 35
    expect(ageFlag("1990-06-01", "2027-01-18")).toBe("over_35");
    expect(ageFlag(null, "2027-01-18")).toBeNull();
  });
});

describe("cleaning what the partner sends", () => {
  it("keeps known fields, caps lengths, drops blank cards and junk", () => {
    const out = cleanGuests([
      { id: "g-0000001", name: "  Sam Lee ", passport_no: "pa 123 4567", room: "suite", dob: "2000-13-45", evil: "<script>" },
      { id: "g-0000002" },
      "nonsense",
      { name: "x".repeat(500) },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: "g-0000001", name: "Sam Lee", passport_no: "PA1234567", room: "dorm", dob: null });
    expect(out[0]).not.toHaveProperty("evil");
    expect(out[1].name).toHaveLength(120);
    expect(out[1].id).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("duplicate ids get new ones", () => {
    const out = cleanGuests([{ id: "g-0000001", name: "A" }, { id: "g-0000001", name: "B" }]);
    expect(new Set(out.map((g) => g.id)).size).toBe(2);
  });
  it("trip: numbers from strings, booleans only when true", () => {
    expect(cleanTrip({ travellers: "8", all_adults: "yes", extra_airport: true })).toMatchObject({ travellers: 8, all_adults: false, extra_airport: true });
    expect(cleanTrip({ travellers: "" }).travellers).toBeNull();
    expect(cleanTrip(null)).toEqual(emptyTrip());
  });
  it("staff additions: only real ids, empty rows dropped", () => {
    expect(cleanStaff({ guests: { "g-0000001": { free_place: true }, "g-0000002": {}, "bad id!": { note: "x" } }, note: " hi " }))
      .toEqual({ guests: { "g-0000001": { free_place: true, upgrade: "", note: "" } }, note: "hi" });
  });
});

describe("passport numbers", () => {
  it("the partner form never gets them back", () => {
    const [g] = forPartner([guest()]);
    expect(g.passport_no).toBe("");
    expect(g.passport_saved).toBe("567");
    expect(forPartner([guest({ passport_no: "" })])[0]).not.toHaveProperty("passport_saved");
  });
  it("a guest saved without one keeps the number on file; a new one replaces it", () => {
    const saved = [guest()];
    expect(keepSavedPassports([guest({ passport_no: "" })], saved)[0].passport_no).toBe("PA1234567");
    expect(keepSavedPassports([guest({ passport_no: "NEW999" })], saved)[0].passport_no).toBe("NEW999");
    expect(keepSavedPassports([guest({ id: "g-0000009", passport_no: "" })], saved)[0].passport_no).toBe("");
  });
});

describe("sending", () => {
  const trip = { ...emptyTrip(), travellers: 1, all_adults: true };
  it("a complete form can be sent", () => {
    expect(sendProblems(trip, [guest()], "2027-01-18")).toEqual([]);
  });
  it("a saved passport counts", () => {
    expect(sendProblems(trip, forPartner([guest()]), "2027-01-18")).toEqual([]);
  });
  it("says what's missing, guest by guest", () => {
    const p = sendProblems({ ...emptyTrip(), leader_travelling: true }, [guest({ nationality: "", passport_no: "" }), guest({ id: "g-0000002", name: "", dob: "2010-01-01" })], "2027-01-18");
    expect(p).toEqual([
      "Add the final number of travellers.",
      "Add the tour leader's name and contact number.",
      "Guest 1 (Sam Lee): add nationality and passport number.",
      "Guest 2: add full name.",
      "Guest 2 is under 18 on the first day of the trip.",
      "Confirm every guest is 18 or over.",
    ]);
  });
  it("warns, without blocking, when the count and the list disagree", () => {
    expect(countWarning({ ...trip, travellers: 3 }, [guest()])).toBe("3 travellers but 1 guest listed.");
    expect(countWarning(trip, [guest()])).toBeNull();
  });
  it("lock reasons", () => {
    const o = { status: "accepted", today: "2026-12-12", departs: "2027-01-18", passportsDeletedAt: null };
    expect(lockReason(o)).toBeNull();
    expect(lockReason({ ...o, status: "confirmed" })).toMatch(/locked/);
    expect(lockReason({ ...o, today: "2027-01-18" })).toMatch(/started/);
    expect(lockReason({ ...o, passportsDeletedAt: "2027-01-28T00:00:00Z" })).toMatch(/over/);
    expect(lockReason({ ...o, status: "sent" })).toMatch(/isn't open/);
  });
});

describe("emails", () => {
  const base = { firstName: "Mel", title: "Thailand <Escape>", reference: "MMQ-1", departs: "2027-01-18", today: "2026-12-12", link: "https://x.test/f/abc" };
  it("form email: due date, link, escaped", () => {
    const e = partnerEmail({ ...base, kind: "form" });
    expect(e.subject).toBe("Final numbers for Thailand <Escape>, due 19 Dec");
    expect(e.text).toContain("by Saturday 19 December 2026, 30 days before departure");
    expect(e.text).toContain("Fill them in here: https://x.test/f/abc");
    expect(e.html).toContain("Thailand &lt;Escape&gt;");
    expect(e.html).not.toContain("<Escape>");
    expect(e.text).not.toMatch(/—/);
  });
  it("form email sent after the due date asks for them as soon as possible", () => {
    expect(partnerEmail({ ...base, kind: "form", today: "2027-01-02" }).text).toContain("as soon as you can");
  });
  it("reminder on the due day", () => {
    expect(partnerEmail({ ...base, kind: "reminder", today: "2026-12-19" }).subject).toBe("Reminder: final numbers for Thailand <Escape> are due today");
  });
  it("staff email never carries passport details", () => {
    const e = staffEmail({ again: false, partner: "Reight", title: "T", reference: "R", departs: "2027-01-18", quotePax: 2,
      trip: { ...emptyTrip(), travellers: 2, extra_airport: true }, guests: [guest(), guest({ id: "g-0000002", dob: "1980-01-01", room: "private" })], link: "L" });
    expect(e.subject).toBe("Final numbers in: Reight, T (R)");
    expect(e.text).toContain("Over 35 on the first day: 1");
    expect(e.text).toContain("Private room requests: 1");
    expect(e.text).toContain("Extras asked for: airport transfers");
    expect(e.text + e.html).not.toContain("PA1234567");
    expect(e.text + e.html).not.toContain("2000-05-01");
  });
});
