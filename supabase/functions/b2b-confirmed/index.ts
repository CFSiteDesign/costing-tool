import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  allCheckedEmail, bookingFormEmail, changeEmail, gmEmail, hostels, items, type CDay, type CLine, type GmBrief,
} from "../_shared/b2b-confirmed.ts";
import { cleanStaff, cleanTrip } from "../_shared/final-numbers.ts";
import { paidEmail, revenue, type PaidBrief, type PLine, type Revenue } from "../_shared/b2b-paid.ts";
import type { RevenueLine } from "../_shared/pricing.ts";

// At Confirmed (B2B group bookings, drop 3: Hayley's process doc, 7 Dec 2026; migration 044).
// Staff (head office / sales / admin, by their login):
//   {action:"plan", quote_id}                          each hostel on the route, its GMs and their answer; who gets the booking form
//   {action:"gm_preview", quote_id, location_id}       the GM email, nothing sent
//   {action:"gm_send", quote_id, sends:[{location_id, to}]}   email the GMs (Confirmed or Paid only)
//   {action:"form_send", quote_id, file_name, file_base64, to, cc}   the booking form to Reservations (Confirmed or Paid)
//   {action:"paid_preview", quote_id}                  the actual revenue email to Adel, nothing sent (drop 4, migration 045)
//   {action:"paid_send", quote_id, auto?}              send it (Paid only); auto = the builder's status change, sends once
// GMs (no login, by the private token in their link):
//   {action:"gm_view", token}                          their hostel's part of the trip, counts only
//   {action:"gm_answer", token, answer, note, name}    "ok" or "change" (a change needs a note)
// verify_jwt is off for the GMs; the staff actions check the caller themselves.
// Hayley + Adel = sync_config b2b_room_block_to + b2b_room_block_cc; Reden = b2b_booking_form_to (never in this public repo).

const APP = "https://madmonkeyhostels.com/experiencedashboard";
const FROM = Deno.env.get("RESEND_FROM") ?? "Mad Monkey Experiences <updates@experience.madmonkeyhostels.com>";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const TOKEN = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f-]{36}$/;
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const MM = /@madmonkeyhostels\.com$/i;               // the booking form has guest contact details: Mad Monkey addresses only
const FILE = /^[A-Za-z0-9._-]{1,120}\.xlsx$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const SENDABLE = ["confirmed", "paid"];
const emails = (v: unknown) =>
  [...new Set((typeof v === "string" ? v.split(/[,;\s]+/) : Array.isArray(v) ? v : []).map((x) => String(x).trim().toLowerCase()).filter((e) => EMAIL.test(e)))];

async function config() {
  const { data } = await admin.from("sync_config").select("key, value").like("key", "b2b_%");
  const m = Object.fromEntries((data ?? []).map((r) => [r.key, r.value ?? ""]));
  const to = emails(m.b2b_room_block_to), cc = emails(m.b2b_room_block_cc);
  return {
    team: [...new Set([...to, ...cc])], blockTo: to, blockCc: cc.filter((x) => !to.includes(x)),
    formTo: [...new Set([...to, ...emails(m.b2b_booking_form_to)])], formCc: cc.filter((x) => !to.includes(x)),
  };
}

/** The confirmed trip as the GM emails and the plan need it, from its accepted (frozen) version. */
async function tripCtx(quoteId: string) {
  const { data: q } = await admin.from("quotes")
    .select("id, reference, title, status, pax_count, accepted_version_id, customers(company_name, contact_name)")
    .eq("id", quoteId).maybeSingle();
  if (!q || !q.accepted_version_id) return null;
  const [{ data: v }, { data: fn }, { data: rb }, { data: it }, { data: custom }] = await Promise.all([
    admin.from("quote_versions").select("id, version_no, pax_count, total_usd, days, lines").eq("id", q.accepted_version_id).maybeSingle(),
    admin.from("final_numbers").select("trip, staff").eq("quote_id", quoteId).maybeSingle(),
    admin.from("room_blocks").select("rows, forecast").eq("quote_id", quoteId).maybeSingle(),
    admin.from("quote_itineraries").select("share_slug").eq("quote_id", quoteId).maybeSingle(),
    admin.from("quote_lines").select("id, revenue_line").eq("quote_id", quoteId).eq("kind", "custom"),
  ]);
  const days = (v?.days ?? []) as CDay[];
  const lines = (v?.lines ?? []) as CLine[];
  const ids = [...new Set(lines.map((l) => l.source_product_id).filter((x): x is string => !!x))];
  const { data: prods } = ids.length ? await admin.from("products").select("id, category").in("id", ids) : { data: [] };
  const cats = Object.fromEntries((prods ?? []).map((p) => [p.id, String(p.category)]));
  const c = q.customers as unknown as { company_name: string | null; contact_name: string | null } | null;
  const trip = fn?.trip && Object.keys(fn.trip as object).length ? cleanTrip(fn.trip) : null;
  const staff = cleanStaff(fn?.staff);
  return {
    q: q as { id: string; reference: string; title: string; status: string; pax_count: number },
    versionId: v?.id as string | undefined,
    partner: c?.company_name || c?.contact_name || "A partner",
    travellers: trip?.travellers ?? q.pax_count,
    free: Object.values(staff.guests).filter((g) => g.free_place).length,
    rooms: ((rb?.rows ?? []) as { location: string; room: string; beds: string }[]),
    // drop 4: the money side
    version: { pax_count: Number(v?.pax_count ?? q.pax_count), total_usd: v?.total_usd ?? 0, lines: (v?.lines ?? []) as PLine[] },
    tags: Object.fromEntries((custom ?? []).map((l) => [l.id as string, (l.revenue_line ?? null) as RevenueLine | null])),
    forecastSaved: (rb?.forecast ?? null) as Revenue | null,
    fromFinal: !!trip?.travellers,
    itineraryUrl: it?.share_slug ? `${APP}/it/${it.share_slug}` : null,
    route: hostels(days, lines),
    things: items(days, lines, cats),
    departs: days.map((d) => d.date).filter((d): d is string => !!d).sort()[0] ?? null,
  };
}
type Ctx = NonNullable<Awaited<ReturnType<typeof tripCtx>>>;

function brief(ctx: Ctx, locationId: string): GmBrief | null {
  const h = ctx.route.find((x) => x.location_id === locationId);
  if (!h) return null;
  return {
    hostel: h.location, partner: ctx.partner, title: ctx.q.title, reference: ctx.q.reference, stays: h.stays,
    travellers: ctx.travellers, free: Math.min(ctx.free, ctx.travellers),
    rooms: ctx.rooms.filter((r) => r.location === h.location).map((r) => ({ room: r.room, beds: r.beds })),
    items: ctx.things.filter((i) => i.location_id === locationId).map(({ date, time, title, gm_arranges }) => ({ date, time, title, gm_arranges })),
    itineraryUrl: ctx.itineraryUrl,
  };
}

/** Actual revenue at Paid, next to the forecast Adel logged at Accepted (the saved one, else worked out the same way). */
function paidBrief(ctx: Ctx): PaidBrief {
  const quotePax = ctx.version.pax_count;
  const free = Math.min(ctx.free, ctx.travellers);
  return {
    title: ctx.q.title, reference: ctx.q.reference, partner: ctx.partner, departs: ctx.departs,
    forecast: ctx.forecastSaved ?? revenue(ctx.version, ctx.tags),
    actual: ctx.fromFinal ? revenue(ctx.version, ctx.tags, { travellers: ctx.travellers, free }) : revenue(ctx.version, ctx.tags),
    travellers: ctx.travellers, free, quotePax, fromFinal: ctx.fromFinal,
    link: `${APP}/quotes/${ctx.q.id}/confirm`,
  };
}

async function sendEmail(o: { to: string[]; cc?: string[]; replyTo?: string[]; subject: string; html: string; text: string; attachments?: { filename: string; content: string }[] }) {
  const key = Deno.env.get("RESEND_API_KEY") ?? ((await admin.rpc("email_key")).data as string | null) ?? null;
  if (!key) throw new Error("The email key isn't set (Settings > Email)");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM, to: o.to, cc: o.cc?.length ? o.cc : undefined, reply_to: o.replyTo?.length ? o.replyTo : undefined,
      subject: o.subject, html: o.html, text: o.text, attachments: o.attachments,
    }),
  });
  if (!res.ok) throw new Error(`Email failed: ${await res.text()}`);
}

/** The signed-in caller, if they can quote (head office, sales, admin). */
async function staffUser(req: Request) {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data } = await admin.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: ok } = await admin.rpc("can_quote", { _user: data.user.id });
  return ok ? { id: data.user.id, email: data.user.email ?? null } : null;
}

const gmsOf = async (locationId: string) =>
  ((await admin.rpc("lineup_gm_emails", { p_location: locationId })).data as string[] | null) ?? [];

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }

  try {
    // GMs -----------------------------------------------------------------------------------------------------------
    if (body.action === "gm_view" || body.action === "gm_answer") {
      if (typeof body.token !== "string" || !TOKEN.test(body.token)) return json({ error: "This link isn't valid." }, 404);
      const { data: row } = await admin.from("itinerary_checks").select("*").eq("token", body.token).maybeSingle();
      const ctx = row ? await tripCtx(row.quote_id) : null;
      const b = ctx && row ? brief(ctx, row.location_id) : null;
      if (!row || !ctx || !b) return json({ error: "This link isn't valid. Ask head office for a new one." }, 404);
      const closed = ctx.q.status === "cancelled" ? "This trip was cancelled." : null;

      if (body.action === "gm_view") {
        return json({ ...b, closed, answer: row.answer, note: row.note, answered_by: row.answered_by, answered_at: row.answered_at });
      }
      if (closed) return json({ error: closed }, 409);
      const answer = body.answer === "ok" || body.answer === "change" ? body.answer : null;
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) : "";
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
      if (!answer) return json({ error: "Pick an answer" }, 400);
      if (answer === "change" && !note) return json({ error: "Say what needs changing" }, 400);
      const now = new Date().toISOString();
      const { error } = await admin.from("itinerary_checks")
        .update({ answer, note: note || null, answered_by: name || null, answered_at: now }).eq("id", row.id);
      if (error) throw new Error(error.message);

      // Hayley + Adel (and whoever sent it) hear about a change, and about the last yes
      try {
        const cfg = await config();
        const sender = row.sent_by ? (await admin.from("profiles").select("email").eq("id", row.sent_by).maybeSingle()).data?.email : null;
        const to = [...new Set([...cfg.team, ...(sender ? [String(sender).toLowerCase()] : [])])];
        const link = `${APP}/quotes/${row.quote_id}/confirm`;
        if (to.length && answer === "change") {
          await sendEmail({ to, ...changeEmail({ hostel: b.hostel, title: ctx.q.title, reference: ctx.q.reference, by: name || null, note, link }) });
        } else if (to.length && row.answer !== "ok") {   // only the yes that completes the set, not a repeat
          const { data: all } = await admin.from("itinerary_checks").select("location_name, answer, sent_at").eq("quote_id", row.quote_id);
          const sent = (all ?? []).filter((x) => x.sent_at);
          const routeIds = ctx.route.filter((h) => h.location_id).length;
          if (sent.length >= routeIds && sent.every((x) => x.answer === "ok")) {
            await sendEmail({ to, ...allCheckedEmail({ title: ctx.q.title, reference: ctx.q.reference, hostels: sent.map((x) => x.location_name), link }) });
          }
        }
      } catch (e) { console.error("gm answer email", (e as Error).message); }   // the answer is saved either way
      return json({ ok: true, answer, note: note || null, answered_by: name || null, answered_at: now });
    }

    // Staff ---------------------------------------------------------------------------------------------------------
    const who = await staffUser(req);
    if (!who) return json({ error: "Sign in first" }, 401);
    if (typeof body.quote_id !== "string" || !UUID.test(body.quote_id)) return json({ error: "quote_id required" }, 400);
    const ctx = await tripCtx(body.quote_id);
    if (!ctx) return json({ error: "This quote has no accepted version yet" }, 404);
    const canSend = SENDABLE.includes(ctx.q.status);

    if (body.action === "plan") {
      const cfg = await config();
      const [{ data: checks }, { data: form }, { data: paid }] = await Promise.all([
        admin.from("itinerary_checks").select("location_id, token, sent_to, sent_at, send_count, answer, note, answered_by, answered_at").eq("quote_id", ctx.q.id),
        admin.from("booking_forms").select("sent_to, sent_cc, sent_at, send_count, file_name").eq("quote_id", ctx.q.id).maybeSingle(),
        admin.from("revenue_actuals").select("sent_to, sent_cc, sent_at, send_count").eq("quote_id", ctx.q.id).maybeSingle(),
      ]);
      const pb = paidBrief(ctx);
      const hostelsOut = await Promise.all(ctx.route.map(async (h) => ({
        location_id: h.location_id, location: h.location, stays: h.stays,
        gms: h.location_id ? await gmsOf(h.location_id) : [],
        check: (checks ?? []).find((c) => c.location_id === h.location_id) ?? null,
      })));
      return json({
        ok: true, status: ctx.q.status, can_send: canSend, itinerary_url: ctx.itineraryUrl, team: cfg.team.length,
        hostels: hostelsOut, form: { to: cfg.formTo, cc: cfg.formCc, sent: form ?? null },
        revenue: {
          can_send: ctx.q.status === "paid", to: cfg.blockTo, cc: cfg.blockCc, forecast: pb.forecast, forecast_saved: !!ctx.forecastSaved,
          actual: pb.actual, travellers: pb.travellers, free: pb.free, quote_pax: pb.quotePax, from_final: pb.fromFinal, sent: paid ?? null,
        },
      });
    }

    if (body.action === "gm_preview") {
      const loc = typeof body.location_id === "string" ? body.location_id : "";
      const b = brief(ctx, loc);
      if (!b) return json({ error: "That hostel isn't on this trip" }, 400);
      const { data: row } = await admin.from("itinerary_checks").select("token").eq("quote_id", ctx.q.id).eq("location_id", loc).maybeSingle();
      return json({ ok: true, ...gmEmail(b, `${APP}/g/${row?.token ?? "LINK-MADE-WHEN-SENT"}`) });
    }

    if (body.action === "gm_send") {
      if (!canSend) return json({ error: "The GMs check the itinerary once the trip is Confirmed." }, 400);
      const sends = Array.isArray(body.sends) ? body.sends.slice(0, 40) : [];
      if (!sends.length) return json({ error: "Nothing to send" }, 400);
      const cfg = await config();
      const replyTo = [...new Set([...cfg.team, ...(who.email ? [who.email.toLowerCase()] : [])])];
      const results: Record<string, unknown>[] = [];
      for (const s of sends as { location_id?: unknown; to?: unknown }[]) {
        const loc = typeof s.location_id === "string" ? s.location_id : "";
        const b = brief(ctx, loc);
        const to = emails(s.to).slice(0, 10);
        if (!b) { results.push({ location_id: loc, error: "That hostel isn't on this trip" }); continue; }
        if (!to.length) { results.push({ location_id: loc, hostel: b.hostel, error: "No GM email address" }); continue; }
        try {
          await admin.from("itinerary_checks").upsert({ quote_id: ctx.q.id, location_id: loc, location_name: b.hostel }, { onConflict: "quote_id,location_id", ignoreDuplicates: true });
          const { data: row } = await admin.from("itinerary_checks").select("id, token, send_count").eq("quote_id", ctx.q.id).eq("location_id", loc).single();
          if (!row) throw new Error("Couldn't make the link");
          await sendEmail({ to, replyTo, ...gmEmail(b, `${APP}/g/${row.token}`) });
          await admin.from("itinerary_checks").update({
            location_name: b.hostel, sent_to: to, sent_at: new Date().toISOString(), sent_by: who.id, send_count: (row.send_count ?? 0) + 1,
            answer: null, note: null, answered_by: null, answered_at: null,   // a new email asks again
          }).eq("id", row.id);
          results.push({ location_id: loc, hostel: b.hostel, sent: true, to });
        } catch (e) {
          results.push({ location_id: loc, hostel: b.hostel, error: (e as Error).message });
        }
      }
      return json({ ok: true, results });
    }

    if (body.action === "form_send") {
      if (!canSend) return json({ error: "The booking form goes to Reservations once the trip is Confirmed." }, 400);
      const fileName = typeof body.file_name === "string" ? body.file_name : "";
      const content = typeof body.file_base64 === "string" ? body.file_base64 : "";
      if (!FILE.test(fileName)) return json({ error: "Bad file name" }, 400);
      if (!content || content.length > 4_000_000 || !B64.test(content)) return json({ error: "The file is missing or too big" }, 400);
      const to = emails(body.to), cc = emails(body.cc).filter((x) => !to.includes(x));
      if (!to.length) return json({ error: "Add who it goes to" }, 400);
      const outside = [...to, ...cc].filter((x) => !MM.test(x));
      if (outside.length) return json({ error: `The booking form has guest details, so it only goes to Mad Monkey addresses (not ${outside.join(", ")})` }, 400);
      if (to.length + cc.length > 10) return json({ error: "Too many recipients" }, 400);
      const e = bookingFormEmail({ title: ctx.q.title, reference: ctx.q.reference, partner: ctx.partner, departs: ctx.departs, fileName, link: `${APP}/quotes/${ctx.q.id}/confirm` });
      await sendEmail({ to, cc, replyTo: who.email ? [who.email] : undefined, ...e, attachments: [{ filename: fileName, content }] });
      const { data: prev } = await admin.from("booking_forms").select("send_count").eq("quote_id", ctx.q.id).maybeSingle();
      const now = new Date().toISOString();
      await admin.from("booking_forms").upsert({
        quote_id: ctx.q.id, version_id: ctx.versionId ?? null, file_name: fileName, sent_to: to, sent_cc: cc, sent_at: now, sent_by: who.id,
        send_count: (prev?.send_count ?? 0) + 1,
      }, { onConflict: "quote_id" });
      return json({ ok: true, sent: true, to, cc, sent_at: now });
    }

    if (body.action === "paid_preview") {
      const cfg = await config();
      return json({ ok: true, to: cfg.blockTo, cc: cfg.blockCc, ...paidEmail(paidBrief(ctx)) });
    }

    if (body.action === "paid_send") {
      if (ctx.q.status !== "paid") return json({ error: "The actual revenue goes to Adel once the trip is marked Paid." }, 400);
      const { data: prev } = await admin.from("revenue_actuals").select("send_count").eq("quote_id", ctx.q.id).maybeSingle();
      if (body.auto === true && (prev?.send_count ?? 0) > 0) return json({ ok: true, skipped: true });   // each status change sends once
      const cfg = await config();
      if (!cfg.blockTo.length) return json({ error: "No Reservations address is set for B2B emails" }, 400);
      const b = paidBrief(ctx);
      await sendEmail({ to: cfg.blockTo, cc: cfg.blockCc, replyTo: who.email ? [who.email] : undefined, ...paidEmail(b) });
      const now = new Date().toISOString();
      await admin.from("revenue_actuals").upsert({
        quote_id: ctx.q.id, version_id: ctx.versionId ?? null, forecast: b.forecast, actual: b.actual, travellers: b.travellers, free_places: b.free,
        sent_to: cfg.blockTo, sent_cc: cfg.blockCc, sent_at: now, sent_by: who.id, send_count: (prev?.send_count ?? 0) + 1,
      }, { onConflict: "quote_id" });
      return json({ ok: true, sent: true, to: cfg.blockTo, cc: cfg.blockCc, sent_at: now });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message || "Something went wrong" }, 500);
  }
});
