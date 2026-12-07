// B2B group bookings, drop 4 (Hayley's process doc, 7 Dec 2026): when the trip is marked Paid, Adel gets the actual
// revenue (beds, F&B, tours + transfers, bed nights, RevOB) to swap in for the forecast he logged in the TA dashboard at
// Accepted. Worked out with the quote's own pricing engine, so the forecast and the actual use the same maths.
// Shared by the b2b-confirmed Edge Function, the staff page (/quotes/:id/confirm) and the tests. No database, no network.

import { lineTotal, revenueLineOf, type PricedLine, type RevenueLine } from "./pricing.ts";
import { longDate, plural, type Email } from "./final-numbers.ts";

/** A line of the accepted (frozen) version, as the pricing engine needs it. */
export interface PLine {
  id: string; kind: PricedLine["kind"]; qty: number | string; unit_price_usd: number | string; per_person: boolean; pax: number | null;
  discount_pct?: number | string | null; discount_amount_usd?: number | string | null; is_comp: boolean; revenue_line?: RevenueLine | null;
}
export interface PVersion { pax_count: number; total_usd: number | string; lines: PLine[] }

/** Same shape as the room block forecast (room_blocks.forecast), so the two sit side by side. */
export interface Revenue {
  beds: number; fnb: number; tours: number; untagged: number;
  total: number; bed_nights: number; revob: number | null;
  scale: number;           // the whole-quote discount, spread pro rata (1 = none)
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: number | string | null | undefined) => (v == null || v === "" ? null : Number(v));

const priced = (l: PLine, tag: RevenueLine | null | undefined): PricedLine => ({
  kind: l.kind, qty: Number(l.qty), unit_price_usd: Number(l.unit_price_usd), per_person: l.per_person, pax: l.pax,
  discount_pct: num(l.discount_pct), discount_amount_usd: num(l.discount_amount_usd), is_comp: l.is_comp,
  revenue_line: tag !== undefined ? tag : (l.revenue_line ?? null),
});

/**
 * Revenue by line. With no `group` it is the forecast: the quote as accepted. With the final numbers it is the actual:
 * per-person lines for the whole group are charged for the paying guests only (free places pay nothing, but still sleep
 * in a bed), lines priced for part of the group or per booking keep their quoted value. `tags` = live revenue lines for
 * custom items by line id (they can be picked after the version was frozen).
 */
export function revenue(v: PVersion, tags: Record<string, RevenueLine | null> = {}, group?: { travellers: number; free: number }): Revenue {
  const pax = v.pax_count;
  const travellers = Math.max(0, group?.travellers ?? pax);
  const paying = Math.max(0, travellers - Math.max(0, Math.min(group?.free ?? 0, travellers)));
  const raw = { beds: 0, fnb: 0, tours: 0, untagged: 0 };
  let atQuote = 0, bedNights = 0;
  for (const l of v.lines) {
    const p = priced(l, l.id in tags ? tags[l.id] : undefined);
    const whole = l.pax == null || l.pax === pax;
    atQuote += lineTotal(p, pax);
    const value = group && whole && l.per_person ? lineTotal({ ...p, pax: paying }, pax) : lineTotal(p, pax);
    raw[revenueLineOf(p) ?? "untagged"] += value;
    if (l.kind === "accommodation") bedNights += (whole ? travellers : (l.pax ?? pax)) * Math.max(1, Number(l.qty) || 1);
  }
  const scale = atQuote > 0 ? Number(v.total_usd) / atQuote : 1;
  const sum = raw.beds + raw.fnb + raw.tours + raw.untagged;
  const total = group ? r2(sum * scale) : r2(Number(v.total_usd));
  return {
    beds: r2(raw.beds * scale), fnb: r2(raw.fnb * scale), tours: r2(raw.tours * scale), untagged: r2(raw.untagged * scale),
    total, bed_nights: bedNights, revob: bedNights > 0 ? r2(total / bedNights) : null,
    scale: Math.round(scale * 10000) / 10000,
  };
}

/** "$12,345.60", by hand so Deno, Node and browsers agree. */
export const usd = (n: number) => {
  const [i, d] = Math.abs(n).toFixed(2).split(".");
  return `${n < 0 ? "-" : ""}$${i.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${d}`;
};

export interface PaidBrief {
  title: string; reference: string; partner: string; departs: string | null;
  forecast: Revenue | null; actual: Revenue;
  travellers: number; free: number; quotePax: number; fromFinal: boolean;
  link: string;
}

/** The table, as rows of [label, forecast, actual]. */
export function paidRows(b: Pick<PaidBrief, "forecast" | "actual">): [string, string, string][] {
  const f = b.forecast, a = b.actual;
  const rows: [string, string, string][] = [
    ["Beds", f ? usd(f.beds) : "", usd(a.beds)],
    ["F&B", f ? usd(f.fnb) : "", usd(a.fnb)],
    ["Tours + transfers", f ? usd(f.tours) : "", usd(a.tours)],
  ];
  if (a.untagged > 0 || (f?.untagged ?? 0) > 0) rows.push(["No revenue line", f ? usd(f.untagged) : "", usd(a.untagged)]);
  rows.push(
    ["Total", f ? usd(f.total) : "", usd(a.total)],
    ["Bed nights", f ? String(f.bed_nights) : "", String(a.bed_nights)],
    ["RevOB", f?.revob != null ? usd(f.revob) : "", a.revob != null ? usd(a.revob) : ""],
  );
  return rows;
}

/** What the figures are based on, in a sentence. */
export const paidBasis = (b: Pick<PaidBrief, "travellers" | "free" | "quotePax" | "fromFinal">) =>
  b.fromFinal
    ? `Worked out from the accepted quote with the final numbers: ${plural(b.travellers, "traveller")}${b.free ? `, ${b.free} of them on free places` : ""}.`
    : `There are no final numbers on the tool, so this uses the quote's ${plural(b.quotePax, "traveller")}.`;

export const PAID_CAVEAT = "Upgrades or extras charged on the final invoice are not included. If the invoice total was different, go by the invoice.";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

/** To Adel (cc Hayley) when the trip is marked Paid. */
export function paidEmail(b: PaidBrief): Email {
  const intro = `${b.partner} has paid for ${b.title} (${b.reference})${b.departs ? `, departing ${longDate(b.departs)}` : ""}. Here is the actual revenue to swap in for the forecast in the TA dashboard.`;
  const rows = paidRows(b);
  const basis = paidBasis(b);
  const text = [
    intro,
    rows.map(([l, f, a]) => `${l}: ${a}${b.forecast && f ? ` (forecast ${f})` : ""}`).join("\n"),
    basis, PAID_CAVEAT, `The trip: ${b.link}`,
  ].join("\n\n");
  const th = (s: string, right = false) => `<th style="text-align:${right ? "right" : "left"};padding:6px 10px;border-bottom:2px solid #1A1A18;font-size:12px">${esc(s)}</th>`;
  const td = (s: string, right = false, bold = false) =>
    `<td style="text-align:${right ? "right" : "left"};padding:6px 10px;border-bottom:1px solid #ddd;${bold ? "font-weight:bold;" : ""}white-space:nowrap">${esc(s)}</td>`;
  const table = `<table style="border-collapse:collapse;margin:8px 0 16px">
<tr>${th("")}${b.forecast ? th("Forecast (Accepted)", true) : ""}${th("Actual (Paid)", true)}</tr>
${rows.map(([l, f, a]) => `<tr>${td(l, false, l === "Total")}${b.forecast ? td(f, true) : ""}${td(a, true, l === "Total")}</tr>`).join("\n")}
</table>`;
  return {
    subject: `Paid: ${b.title} (${b.reference}), actual revenue for the TA dashboard`,
    text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:600px;font-size:14px;line-height:1.5">
<p>${esc(intro)}</p>
${table}
<p>${esc(basis)}</p>
<p style="font-size:12px;color:#555">${esc(PAID_CAVEAT)}</p>
<p>The trip: <a href="${esc(b.link)}">open it</a></p>
</div>`,
  };
}
