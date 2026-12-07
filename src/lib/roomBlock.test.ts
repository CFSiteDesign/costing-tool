import { describe, it, expect } from "vitest";
import { buildRows, buildForecast, untaggedCustom, breakfastInsideStays, type BlockVersion, type VLine } from "./roomBlock";
import { computeTotals, revenueLineOf } from "@/pricing/engine";

const day = (n: number, date: string | null, loc: string) => ({ id: `d${n}`, day_no: n, date, location_name: loc });
let seq = 0;
const line = (o: Partial<VLine>): VLine => ({
  id: `l${++seq}`, day_id: null, kind: "experience", title: "x", qty: 1, unit_price_usd: 10, per_person: true, pax: null,
  discount_pct: null, discount_amount_usd: null, is_comp: false, ...o,
});
const stay = (dayId: string, o: Partial<VLine> = {}) =>
  line({ day_id: dayId, kind: "accommodation", title: "Dorm - High season", room_type_name: "Dorm", unit_price_usd: 12, ...o });

describe("revenue lines", () => {
  it("map from the line type, custom from the pick", () => {
    expect(revenueLineOf({ kind: "accommodation" })).toBe("beds");
    expect(revenueLineOf({ kind: "breakfast" })).toBe("fnb");
    expect(revenueLineOf({ kind: "experience" })).toBe("tours");
    expect(revenueLineOf({ kind: "transport" })).toBe("tours");
    expect(revenueLineOf({ kind: "custom" })).toBeNull();
    expect(revenueLineOf({ kind: "custom", revenue_line: "fnb" })).toBe("fnb");
  });
  it("computeTotals splits by revenue line", () => {
    const t = computeTotals([
      { kind: "accommodation", qty: 1, unit_price_usd: 10, per_person: true, pax: null, discount_pct: null, discount_amount_usd: null, is_comp: false },
      { kind: "breakfast", qty: 1, unit_price_usd: 3, per_person: true, pax: null, discount_pct: null, discount_amount_usd: null, is_comp: false },
      { kind: "custom", qty: 1, unit_price_usd: 50, per_person: false, pax: null, discount_pct: null, discount_amount_usd: null, is_comp: false },
      { kind: "custom", qty: 1, unit_price_usd: 7, per_person: true, pax: null, discount_pct: null, discount_amount_usd: null, is_comp: false, revenue_line: "tours" },
    ], 2);
    expect(t.byRevenue).toEqual({ beds: 20, fnb: 6, tours: 14, untagged: 50 });
  });
});

describe("buildRows", () => {
  it("joins consecutive nights at one hostel into one row, dorm beds = group size", () => {
    const v: BlockVersion = {
      pax_count: 20, total_usd: 0,
      days: [day(1, "2027-03-31", "Hanoi"), day(2, "2027-04-01", "Hanoi"), day(3, "2027-04-02", "Hoi An")],
      lines: [stay("d1"), stay("d2"), stay("d3", { unit_price_usd: 9 })],
    };
    const rows = buildRows(v);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ location: "Hanoi", room: "Dorm", beds: "20", rate_usd: 12, check_in: "2027-03-31", check_out: "2027-04-02" });
    expect(rows[1]).toMatchObject({ location: "Hoi An", check_in: "2027-04-02", check_out: "2027-04-03" });
  });
  it("a rate change mid-stay starts a new row", () => {
    const v: BlockVersion = {
      pax_count: 4, total_usd: 0,
      days: [day(1, "2027-01-01", "Bangkok"), day(2, "2027-01-02", "Bangkok")],
      lines: [stay("d1"), stay("d2", { unit_price_usd: 15 })],
    };
    expect(buildRows(v).map((r) => r.rate_usd)).toEqual([12, 15]);
  });
  it("privates show guests, not the group size", () => {
    const v: BlockVersion = {
      pax_count: 20, total_usd: 0, days: [day(1, "2027-01-01", "Bangkok")],
      lines: [stay("d1", { title: "Private - High season", room_type_name: "Private", pax: 2 })],
    };
    expect(buildRows(v)[0]).toMatchObject({ room: "Private", beds: "2 guests", basis: "bed" });
  });
  it("a gap in the dates splits the stay", () => {
    const v: BlockVersion = {
      pax_count: 2, total_usd: 0,
      days: [day(1, "2027-01-01", "Bangkok"), day(2, "2027-01-02", "Chiang Mai"), day(3, "2027-01-03", "Bangkok")],
      lines: [stay("d1"), stay("d2"), stay("d3")],
    };
    expect(buildRows(v).map((r) => r.location)).toEqual(["Bangkok", "Chiang Mai", "Bangkok"]);
  });
  it("undated days still join by day number", () => {
    const v: BlockVersion = {
      pax_count: 3, total_usd: 0, days: [day(1, null, "Pai"), day(2, null, "Pai")], lines: [stay("d1"), stay("d2")],
    };
    const rows = buildRows(v);
    expect(rows).toHaveLength(1);
    expect(rows[0].check_in).toBeNull();
  });
});

describe("buildForecast", () => {
  const base = (): BlockVersion => ({
    pax_count: 10, total_usd: 0,
    days: [day(1, "2027-01-01", "Hanoi"), day(2, "2027-01-02", "Hanoi")],
    lines: [
      stay("d1", { unit_price_usd: 10 }), stay("d2", { unit_price_usd: 10 }),
      line({ day_id: "d1", kind: "breakfast", unit_price_usd: 2 }),
      line({ day_id: "d1", kind: "experience", unit_price_usd: 30 }),
      line({ day_id: "d2", kind: "transport", unit_price_usd: 100, per_person: false }),
      line({ id: "c1", day_id: "d2", kind: "custom", unit_price_usd: 5 }),
    ],
  });
  it("splits revenue, counts bed nights and works out RevOB", () => {
    const v = { ...base(), total_usd: 670 };
    const f = buildForecast(v, { c1: "fnb" });
    expect(f).toMatchObject({ beds: 200, fnb: 70, tours: 400, untagged: 0, total: 670, bed_nights: 20, scale: 1 });
    expect(f.revob).toBe(33.5);
  });
  it("untagged custom items are counted apart until picked", () => {
    const f = buildForecast({ ...base(), total_usd: 670 });
    expect(f.untagged).toBe(50);
    expect(untaggedCustom(base()).map((l) => l.id)).toEqual(["c1"]);
    expect(untaggedCustom(base(), { c1: "tours" })).toHaveLength(0);
  });
  it("spreads a whole-quote discount pro rata", () => {
    const f = buildForecast({ ...base(), total_usd: 335 }, { c1: "fnb" });   // 50% off the whole quote
    expect(f).toMatchObject({ beds: 100, fnb: 35, tours: 200, scale: 0.5 });
  });
  it("comped stays still use beds but earn nothing", () => {
    const v: BlockVersion = { pax_count: 2, total_usd: 20, days: [day(1, "2027-01-01", "Pai")],
      lines: [stay("d1", { unit_price_usd: 10 }), stay("d1", { unit_price_usd: 10, pax: 1, is_comp: true })] };
    expect(buildForecast(v)).toMatchObject({ beds: 20, bed_nights: 3 });
  });
});

describe("breakfastInsideStays", () => {
  it("flags a stay named with breakfast when the day has no breakfast line", () => {
    const v: BlockVersion = { pax_count: 2, total_usd: 0,
      days: [day(1, "2027-01-01", "Hanoi"), day(2, "2027-01-02", "Hanoi")],
      lines: [stay("d1", { title: "Shared Dorm + Breakfast" }), stay("d2", { title: "Shared Dorm + Breakfast" }),
              line({ day_id: "d2", kind: "breakfast" })] };
    expect(breakfastInsideStays(v)).toEqual([{ location: "Hanoi", title: "Shared Dorm + Breakfast" }]);
  });
});
