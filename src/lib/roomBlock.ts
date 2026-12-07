/**
 * Room block request (B2B process, Hayley, Dec 2026): built from the ACCEPTED version of a quote.
 * Rooms: one row per room type per hostel stay, for Adel to block in Cloudbeds.
 * Forecast: beds / F&B / tours + transfers revenue, bed nights and RevOB, for the TA dashboard.
 * Pure functions, no I/O.
 */
import { lineTotal, revenueLineOf, type PricedLine, type RevenueLine } from "@/pricing/engine";

export interface VDay { id: string; day_no: number; date: string | null; location_name: string | null }
export interface VLine {
  id: string; day_id: string | null; kind: PricedLine["kind"]; title: string; sort_order?: number;
  qty: number | string; unit_price_usd: number | string; per_person: boolean; pax: number | null;
  discount_pct: number | string | null; discount_amount_usd: number | string | null; is_comp: boolean;
  room_type_name?: string | null; revenue_line?: RevenueLine | null;
}
export interface BlockVersion { pax_count: number; total_usd: number | string; days: VDay[]; lines: VLine[] }

export interface BlockRow {
  location: string;
  room: string;            // "Dorm", "Private", or whatever Hayley types ("Twin private")
  beds: string;            // "22", "1 room": free text, Adel reads it
  rate_usd: number | null; // per bed or per room per night, from the quote
  basis: "bed" | "room";
  check_in: string | null; // YYYY-MM-DD
  check_out: string | null;
  note: string;
}

export interface Forecast {
  beds: number; fnb: number; tours: number; untagged: number;
  total: number;           // the accepted version's total, after every discount
  bed_nights: number;
  revob: number | null;    // total / bed nights
  scale: number;           // 1 unless there is a whole-quote discount, which is spread pro rata
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: number | string | null | undefined) => (v == null || v === "" ? null : Number(v));
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export const priced = (l: VLine, tag?: RevenueLine | null): PricedLine => ({
  kind: l.kind, qty: Number(l.qty), unit_price_usd: Number(l.unit_price_usd), per_person: l.per_person, pax: l.pax,
  discount_pct: num(l.discount_pct), discount_amount_usd: num(l.discount_amount_usd), is_comp: l.is_comp,
  revenue_line: tag !== undefined ? tag : (l.revenue_line ?? null),
});

const isDorm = (l: VLine) => /dorm/i.test(l.room_type_name || l.title);
const roomLabel = (l: VLine) => (l.room_type_name || l.title).trim();

/** One row per room type per stay. Consecutive nights at the same hostel, room and rate join into one row. */
export function buildRows(v: BlockVersion): BlockRow[] {
  const days = [...v.days].sort((a, b) => a.day_no - b.day_no);
  const rows: BlockRow[] = [];
  // the row each key is still extending, and the day it would need to continue on
  const open = new Map<string, { row: BlockRow; nextDate: string | null; nextDayNo: number }>();
  for (const d of days) {
    const stays = v.lines
      .filter((l) => l.day_id === d.id && l.kind === "accommodation")
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    for (const l of stays) {
      const nights = Math.max(1, Number(l.qty) || 1);
      const people = l.pax ?? v.pax_count;
      const basis: BlockRow["basis"] = l.per_person ? "bed" : "room";
      // Dorm beds for the maximum group size as standard; privates as priced, Hayley edits the count
      const beds = isDorm(l) ? String(v.pax_count) : l.per_person ? `${people} guest${people === 1 ? "" : "s"}` : "1 room";
      const rate = Number(l.unit_price_usd);
      const location = d.location_name ?? "No hostel set";
      const key = [location, roomLabel(l), rate, basis, beds, l.is_comp].join("|");
      const o = open.get(key);
      const continues = o && (d.date ? o.nextDate === d.date : o.nextDayNo === d.day_no);
      if (o && continues) {
        if (d.date) o.row.check_out = addDays(d.date, nights);
        o.nextDate = d.date ? addDays(d.date, nights) : null;
        o.nextDayNo = d.day_no + nights;
        continue;
      }
      const row: BlockRow = {
        location, room: roomLabel(l), beds, rate_usd: rate, basis,
        check_in: d.date, check_out: d.date ? addDays(d.date, nights) : null,
        note: l.is_comp ? "Free place (comped on the quote)" : "",
      };
      rows.push(row);
      open.set(key, { row, nextDate: d.date ? addDays(d.date, nights) : null, nextDayNo: d.day_no + nights });
    }
  }
  return rows;
}

/** Revenue split for the TA dashboard. `tags` = live revenue lines for custom items, by line id (they can be picked after accepting). */
export function buildForecast(v: BlockVersion, tags: Record<string, RevenueLine | null> = {}): Forecast {
  const pax = v.pax_count;
  const raw = { beds: 0, fnb: 0, tours: 0, untagged: 0 };
  let afterLines = 0, bedNights = 0;
  for (const l of v.lines) {
    const p = priced(l, l.id in tags ? tags[l.id] : undefined);
    const final = lineTotal(p, pax);
    afterLines += final;
    raw[revenueLineOf(p) ?? "untagged"] += final;
    if (l.kind === "accommodation") bedNights += (l.pax ?? pax) * Math.max(1, Number(l.qty) || 1);
  }
  const total = Number(v.total_usd);
  const scale = afterLines > 0 ? total / afterLines : 1;
  return {
    beds: r2(raw.beds * scale), fnb: r2(raw.fnb * scale), tours: r2(raw.tours * scale), untagged: r2(raw.untagged * scale),
    total: r2(total), bed_nights: bedNights, revob: bedNights > 0 ? r2(total / bedNights) : null,
    scale: Math.round(scale * 10000) / 10000,
  };
}

/** Custom items on the version that still need a revenue line. */
export const untaggedCustom = (v: BlockVersion, tags: Record<string, RevenueLine | null> = {}) =>
  v.lines.filter((l) => l.kind === "custom" && !(l.id in tags ? tags[l.id] : l.revenue_line));

/** Stays whose name says breakfast but have no breakfast line that day: the breakfast sits inside the bed rate. */
export function breakfastInsideStays(v: BlockVersion): { location: string; title: string }[] {
  const seen = new Set<string>(); const out: { location: string; title: string }[] = [];
  for (const d of v.days) {
    const ls = v.lines.filter((l) => l.day_id === d.id);
    if (ls.some((l) => l.kind === "breakfast")) continue;
    for (const l of ls) {
      if (l.kind !== "accommodation" || !/breakfast/i.test(l.title)) continue;
      const k = `${d.location_name}|${l.title}`;
      if (!seen.has(k)) { seen.add(k); out.push({ location: d.location_name ?? "", title: l.title }); }
    }
  }
  return out;
}
