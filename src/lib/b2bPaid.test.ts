import { describe, expect, it } from "vitest";
import { paidEmail, paidRows, revenue, usd, type PLine, type PVersion } from "@/lib/b2bPaid";
import { buildForecast, type BlockVersion } from "@/lib/roomBlock";

// 10 on the quote, a 10% whole-quote discount (750 of lines, 675 total)
const L = (id: string, o: Partial<PLine>): PLine => ({ id, kind: "experience", qty: 1, unit_price_usd: 0, per_person: true, pax: null, is_comp: false, ...o });
const V: PVersion = {
  pax_count: 10, total_usd: 675,
  lines: [
    L("a1", { kind: "accommodation", unit_price_usd: 10, qty: 2 }),                     // 200 beds, 20 bed nights
    L("b1", { kind: "breakfast", unit_price_usd: 5 }),                                  // 50 F&B
    L("e1", { unit_price_usd: 20 }),                                                    // 200 tours
    L("e2", { unit_price_usd: 30, pax: 4 }),                                            // 120 tours, part of the group
    L("t1", { kind: "transport", unit_price_usd: 100, per_person: false }),             // 100 tours, per booking
    L("c1", { kind: "custom", unit_price_usd: 8 }),                                     // 80, tagged F&B after freezing
    L("p1", { kind: "accommodation", unit_price_usd: 40, qty: 2, per_person: false, pax: 1, is_comp: true }), // comped room, 2 bed nights
  ],
};
const TAGS = { c1: "fnb" as const };

describe("revenue at Paid", () => {
  it("with no group is the forecast, the same as the room block request's", () => {
    const f = revenue(V, TAGS);
    expect(f).toEqual({ beds: 180, fnb: 117, tours: 378, untagged: 0, total: 675, bed_nights: 22, revob: 30.68, scale: 0.9 });
    expect(f).toEqual(buildForecast({ ...V, days: [] } as unknown as BlockVersion, TAGS));
  });

  it("charges the whole-group per-person lines for paying guests only; part-group and per-booking lines keep their value", () => {
    // 9 travellers, 1 free place: 8 paying. Beds 10x2x8=160, breakfast 40, tour 160, dive 120, bus 100, custom 64 = 644, x0.9
    expect(revenue(V, TAGS, { travellers: 9, free: 1 })).toEqual({
      beds: 144, fnb: 93.6, tours: 342, untagged: 0, total: 579.6,
      bed_nights: 20,          // the free place still sleeps in a bed: 9x2, plus the comped room's 2
      revob: 28.98, scale: 0.9,
    });
  });

  it("never charges for more free places than travellers", () => {
    expect(revenue(V, TAGS, { travellers: 2, free: 5 }).beds).toBe(0);
  });

  it("shows custom items with no revenue line on their own row", () => {
    expect(revenue(V).untagged).toBe(72);
    expect(paidRows({ forecast: revenue(V), actual: revenue(V) }).map((r) => r[0])).toContain("No revenue line");
    expect(paidRows({ forecast: revenue(V, TAGS), actual: revenue(V, TAGS) }).map((r) => r[0])).not.toContain("No revenue line");
  });

  it("writes money by hand", () => {
    expect(usd(1234567.5)).toBe("$1,234,567.50");
    expect(usd(0)).toBe("$0.00");
    expect(usd(-5)).toBe("-$5.00");
  });
});

describe("the Paid email to Adel", () => {
  const brief = {
    title: "Uni society trip", reference: "Q-2026-027", partner: "Student <Union>", departs: "2027-03-31",
    forecast: revenue(V, TAGS), actual: revenue(V, TAGS, { travellers: 9, free: 1 }),
    travellers: 9, free: 1, quotePax: 10, fromFinal: true, link: "https://x.test/quotes/1/confirm",
  };

  it("puts the actual next to the forecast, says what it's based on, and what it leaves out", () => {
    const e = paidEmail(brief);
    expect(e.subject).toBe("Paid: Uni society trip (Q-2026-027), actual revenue for the TA dashboard");
    expect(e.text).toContain("departing Wednesday 31 March 2027");
    expect(e.text).toContain("Beds: $144.00 (forecast $180.00)");
    expect(e.text).toContain("Total: $579.60 (forecast $675.00)");
    expect(e.text).toContain("RevOB: $28.98 (forecast $30.68)");
    expect(e.text).toContain("9 travellers, 1 of them on free places.");
    expect(e.text).toContain("If the invoice total was different, go by the invoice.");
    expect(e.html).toContain("Student &lt;Union&gt;");
    expect(e.text + e.html).not.toMatch(/—/);
  });

  it("says so when there are no final numbers", () => {
    const e = paidEmail({ ...brief, forecast: null, fromFinal: false, actual: revenue(V, TAGS) });
    expect(e.text).toContain("no final numbers on the tool, so this uses the quote's 10 travellers");
    expect(e.text).toContain("Beds: $180.00\n");
    expect(e.html).not.toContain("Forecast (Accepted)");
  });
});
