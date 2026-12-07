import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  cleanGuests, cleanTrip, dueStep, forPartner, keepSavedPassports, lockReason, partnerEmail, schedule, sendProblems,
  staffEmail, todayIn, tripDates, type Guest,
} from "../_shared/final-numbers.ts";

// Final numbers (B2B group bookings, drop 2: Hayley's process doc, 7 Dec 2026; migration 043).
// Partner (no login, by the private token in their link):
//   {action:"form", token}                         the form: trip facts + what they saved (passport numbers hidden)
//   {action:"save", token, trip, guests, submit}   save a draft, or Send (checked, then Hayley + Adel are emailed)
// Daily from pg_cron, 08:00 Bangkok:
//   {action:"cron"}     form email 37 days out, reminder on the due day (30 days out); only while
//                       sync_config b2b_final_numbers_auto = 'on'; each email at most once
// Staff (head office / sales / admin, by their login):
//   {action:"plan"}                     every accepted trip: when its emails go, and what today's run would send
//   {action:"preview", quote_id, kind}  the email, nothing sent
//   {action:"send", quote_id, to?}      email the form now
// verify_jwt is off: partners have no login, cron sends no key; the staff actions check the caller themselves.
// Hayley + Adel = sync_config b2b_room_block_to + b2b_room_block_cc (addresses never live in this public repo).

const APP = "https://madmonkeyhostels.com/experiencedashboard";
const PARTNER_FROM = Deno.env.get("RESEND_PARTNER_FROM") ?? "Mad Monkey Hostels <updates@experience.madmonkeyhostels.com>";
const TEAM_FROM = Deno.env.get("RESEND_FROM") ?? "Mad Monkey Experiences <updates@experience.madmonkeyhostels.com>";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const TOKEN = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f-]{36}$/;
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const emails = (v: unknown) =>
  (typeof v === "string" ? v.split(/[,;\s]+/) : Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter((e) => EMAIL.test(e));

type Row = {
  id: string; quote_id: string; token: string; trip: unknown; guests: unknown; staff: unknown;
  partner_saved_at: string | null; submitted_at: string | null; staff_notified_at: string | null;
  request_sent_at: string | null; reminder_sent_at: string | null; passports_deleted_at: string | null;
};

async function team() {
  const { data } = await admin.from("sync_config").select("key, value").like("key", "b2b_%");
  const m = Object.fromEntries((data ?? []).map((r) => [r.key, r.value ?? ""]));
  return { auto: m.b2b_final_numbers_auto === "on", team: [...new Set([...emails(m.b2b_room_block_to), ...emails(m.b2b_room_block_cc)])] };
}

/** The quote as the form needs it, from its accepted (frozen) version. */
async function quoteCtx(quoteId: string) {
  const { data: q } = await admin.from("quotes")
    .select("id, reference, title, status, pax_count, accepted_version_id, customers(company_name, contact_name, email)")
    .eq("id", quoteId).maybeSingle();
  if (!q) return null;
  const { data: v } = q.accepted_version_id
    ? await admin.from("quote_versions").select("days, lines").eq("id", q.accepted_version_id).maybeSingle()
    : { data: null };
  const days = ((v?.days ?? []) as { day_no: number; date: string | null; location_name: string | null }[]).sort((a, b) => a.day_no - b.day_no);
  const lines = (v?.lines ?? []) as { kind: string; title: string }[];
  const c = q.customers as unknown as { company_name: string | null; contact_name: string | null; email: string | null } | null;
  const hostels: string[] = [];
  for (const d of days) if (d.location_name && hostels[hostels.length - 1] !== d.location_name) hostels.push(d.location_name);
  const mail = (c?.email ?? "").trim();
  return {
    q: q as { id: string; reference: string; title: string; status: string; pax_count: number; accepted_version_id: string | null },
    partner: c?.company_name || c?.contact_name || "Your group",
    firstName: (c?.contact_name ?? "").trim().split(/\s+/)[0] || "",
    partnerEmail: EMAIL.test(mail) ? mail : null,
    hostels,
    airport: lines.some((l) => l.kind === "transport" && /airport/i.test(l.title ?? "")),
    ...tripDates(days),
  };
}
type Ctx = NonNullable<Awaited<ReturnType<typeof quoteCtx>>>;

async function byToken(token: unknown): Promise<Row | null> {
  if (typeof token !== "string" || !TOKEN.test(token)) return null;
  const { data } = await admin.from("final_numbers").select("*").eq("token", token).maybeSingle();
  return (data as Row | null) ?? null;
}

async function ensureRow(quoteId: string, by: string | null): Promise<Row> {
  const { data: row } = await admin.from("final_numbers").select("*").eq("quote_id", quoteId).maybeSingle();
  if (row) return row as Row;
  const { data, error } = await admin.from("final_numbers").insert({ quote_id: quoteId, created_by: by }).select("*").single();
  if (data) return data as Row;
  const { data: again } = await admin.from("final_numbers").select("*").eq("quote_id", quoteId).maybeSingle();   // lost a race
  if (again) return again as Row;
  throw new Error(error?.message ?? "Couldn't make the form");
}

async function sendEmail(o: { from: string; to: string[]; cc?: string[]; replyTo?: string[]; subject: string; html: string; text: string }) {
  const key = Deno.env.get("RESEND_API_KEY") ?? ((await admin.rpc("email_key")).data as string | null) ?? null;
  if (!key) throw new Error("The email key isn't set (Settings > Email)");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: o.from, to: o.to, cc: o.cc?.length ? o.cc : undefined, reply_to: o.replyTo?.length ? o.replyTo : undefined,
      subject: o.subject, html: o.html, text: o.text,
    }),
  });
  if (!res.ok) throw new Error(`Email failed: ${await res.text()}`);
}

function buildPartnerEmail(kind: "form" | "reminder", ctx: Ctx, token: string, today: string, to: string[]) {
  if (!ctx.departs) throw new Error("The accepted quote has no dates, so there's no departure date for the email");
  // the contact's first name only when it goes to the contact
  const firstName = to[0] === ctx.partnerEmail ? ctx.firstName : "";
  return partnerEmail({ kind, firstName, title: ctx.q.title, reference: ctx.q.reference, departs: ctx.departs, today, link: `${APP}/f/${token}` });
}

async function sendPartner(kind: "form" | "reminder", ctx: Ctx, row: Row, today: string, teamList: string[], to: string[], replyFallback?: string | null) {
  if (!to.length) throw new Error("The partner on this quote has no email address");
  const e = buildPartnerEmail(kind, ctx, row.token, today, to);
  const cc = teamList.filter((x) => !to.includes(x));
  const replyTo = teamList.length ? teamList : replyFallback ? [replyFallback] : undefined;
  await sendEmail({ from: PARTNER_FROM, to, cc, replyTo, ...e });
  const now = new Date().toISOString();
  await admin.from("final_numbers").update(kind === "form" ? { request_sent_at: now, request_sent_to: to } : { reminder_sent_at: now }).eq("id", row.id);
  return { to, cc, subject: e.subject };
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }
  const today = todayIn();

  try {
    // Partner ---------------------------------------------------------------------------------------------------------
    if (body.action === "form" || body.action === "save") {
      const row = await byToken(body.token);
      const ctx = row ? await quoteCtx(row.quote_id) : null;
      if (!row || !ctx) return json({ error: "This link isn't valid. Ask your Mad Monkey contact for a new one." }, 404);
      const locked = lockReason({ status: ctx.q.status, today, departs: ctx.departs, passportsDeletedAt: row.passports_deleted_at });
      const saved = (Array.isArray(row.guests) ? row.guests : []) as Guest[];

      if (body.action === "form") {
        return json({
          partner: ctx.partner, title: ctx.q.title, reference: ctx.q.reference, pax: ctx.q.pax_count,
          departs: ctx.departs, ends: ctx.ends, hostels: ctx.hostels, airport: ctx.airport, due: schedule(ctx.departs)?.due ?? null,
          locked, trip: row.trip && Object.keys(row.trip as object).length ? cleanTrip(row.trip) : null,
          guests: forPartner(saved), submitted_at: row.submitted_at, saved_at: row.partner_saved_at,
        });
      }

      if (locked) return json({ error: locked }, 409);
      const trip = cleanTrip(body.trip);
      const guests = keepSavedPassports(cleanGuests(body.guests), saved);
      const submit = body.submit === true;
      if (submit) {
        const problems = sendProblems(trip, guests, ctx.departs);
        if (problems.length) return json({ error: "Some details are still missing.", problems }, 400);
      }
      const now = new Date().toISOString();
      const { error } = await admin.from("final_numbers")
        .update({ trip, guests, partner_saved_at: now, ...(submit ? { submitted_at: now } : {}) }).eq("id", row.id);
      if (error) throw new Error(error.message);

      if (submit) {
        // Hayley + Adel hear about it; a resend within 10 minutes (fixing a typo) doesn't email them again
        const { team: teamList } = await team();
        const recent = row.staff_notified_at && Date.now() - Date.parse(row.staff_notified_at) < 10 * 60_000;
        if (teamList.length && !recent) {
          try {
            const e = staffEmail({
              again: !!row.submitted_at, partner: ctx.partner, title: ctx.q.title, reference: ctx.q.reference, departs: ctx.departs,
              quotePax: ctx.q.pax_count, trip, guests, link: `${APP}/quotes/${row.quote_id}/numbers`,
            });
            await sendEmail({ from: TEAM_FROM, to: teamList, ...e });
            await admin.from("final_numbers").update({ staff_notified_at: now }).eq("id", row.id);
          } catch (e) { console.error("staff email", (e as Error).message); }   // saved either way; the page shows it
        }
      }
      return json({ ok: true, saved_at: now, submitted_at: submit ? now : row.submitted_at, guests: forPartner(guests) });
    }

    // Daily job ---------------------------------------------------------------------------------------------------------
    if (body.action === "cron" || body.action === "plan") {
      const who = body.action === "plan" ? await staffUser(req) : null;
      if (body.action === "plan" && !who) return json({ error: "Sign in first" }, 401);
      const cfg = await team();
      const { data: qs } = await admin.from("quotes").select("id").eq("status", "accepted").not("accepted_version_id", "is", null);
      const ids = (qs ?? []).map((q) => q.id as string);
      const { data: rows } = ids.length ? await admin.from("final_numbers").select("*").in("quote_id", ids) : { data: [] };
      const rowOf = new Map(((rows ?? []) as Row[]).map((r) => [r.quote_id, r]));
      const plan: Record<string, unknown>[] = [];
      const results: Record<string, unknown>[] = [];
      for (const id of ids) {
        const ctx = await quoteCtx(id);
        if (!ctx) continue;
        const row = rowOf.get(id) ?? null;
        const step = dueStep({
          today, departs: ctx.departs, status: ctx.q.status, partnerEmail: !!ctx.partnerEmail,
          requestSentAt: row?.request_sent_at ?? null, reminderSentAt: row?.reminder_sent_at ?? null, submittedAt: row?.submitted_at ?? null,
        });
        const s = schedule(ctx.departs);
        plan.push({
          quote_id: id, reference: ctx.q.reference, title: ctx.q.title, partner: ctx.partner, departs: ctx.departs,
          form_email: s?.formEmail ?? null, due: s?.due ?? null, partner_email: !!ctx.partnerEmail, today: step,
          request_sent_at: row?.request_sent_at ?? null, reminder_sent_at: row?.reminder_sent_at ?? null, submitted_at: row?.submitted_at ?? null,
        });
        if (body.action !== "cron" || !cfg.auto || !step) continue;
        try {
          const r = row ?? await ensureRow(id, null);
          const sent = await sendPartner(step, ctx, r, today, cfg.team, [ctx.partnerEmail!]);
          results.push({ reference: ctx.q.reference, step, sent: true, cc: sent.cc.length });
        } catch (e) {
          results.push({ reference: ctx.q.reference, step, error: (e as Error).message });
        }
      }
      if (body.action === "plan") return json({ ok: true, auto: cfg.auto, team: cfg.team.length, today, plan });
      console.log(JSON.stringify({ final_numbers: today, auto: cfg.auto, due: plan.filter((p) => p.today).length, results }));
      // the cron call is unauthenticated: counts only, no names
      return json({ ok: true, auto: cfg.auto, checked: ids.length, sent: results.filter((r) => r.sent).length, failed: results.filter((r) => r.error).length });
    }

    // Staff ---------------------------------------------------------------------------------------------------------
    if (body.action === "preview" || body.action === "send") {
      const who = await staffUser(req);
      if (!who) return json({ error: "Sign in first" }, 401);
      if (typeof body.quote_id !== "string" || !UUID.test(body.quote_id)) return json({ error: "quote_id required" }, 400);
      const ctx = await quoteCtx(body.quote_id);
      if (!ctx) return json({ error: "Quote not found" }, 404);
      if (ctx.q.status !== "accepted") return json({ error: "The form goes out while a quote is Accepted; it closes at Confirmed." }, 400);
      const { team: teamList } = await team();
      const to = body.to !== undefined ? emails(body.to) : ctx.partnerEmail ? [ctx.partnerEmail] : [];
      if (!to.length) return json({ error: "Add the partner's email address" }, 400);
      if (to.length > 3) return json({ error: "Too many recipients" }, 400);

      if (body.action === "preview") {
        const kind = body.kind === "reminder" ? "reminder" : "form";
        const { data: row } = await admin.from("final_numbers").select("token").eq("quote_id", ctx.q.id).maybeSingle();
        const e = buildPartnerEmail(kind, ctx, row?.token ?? "LINK-MADE-WHEN-SENT", today, to);
        return json({ ok: true, to, cc: teamList.filter((x) => !to.includes(x)), ...e });
      }
      const row = await ensureRow(ctx.q.id, who.id);
      const sent = await sendPartner("form", ctx, row, today, teamList, to, who.email);
      return json({ ok: true, sent: true, ...sent });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message || "Something went wrong" }, 500);
  }
});
