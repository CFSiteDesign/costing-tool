import { createClient } from "jsr:@supabase/supabase-js@2";
// Room block request (B2B process, Hayley, Dec 2026). Sends the saved room block for a quote to Reservations (Adel):
// the rooms to block in Cloudbeds and the revenue forecast for the TA dashboard. The page saves first, so the email is
// exactly what was on screen. Reads go through the caller's own login (RLS: quoting roles only); the service role is
// used only for the email key and the recipient's first name. {preview:true} returns the email and sends nothing.

const APP = "https://madmonkeyhostels.com/experiencedashboard";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

interface Row { location: string; room: string; beds: string; rate_usd: number | null; basis: "bed" | "room"; check_in: string | null; check_out: string | null; note: string }
interface Forecast { beds: number; fnb: number; tours: number; untagged: number; total: number; bed_nights: number; revob: number | null; scale: number }

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const money = (n: number | null | undefined) => n == null ? "" : `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (iso: string | null) => iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "TBC";
const list = (v: unknown) => (Array.isArray(v) ? v : []).map((s) => String(s).trim()).filter(Boolean);

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const user = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let body: { quote_id?: string; to?: unknown; cc?: unknown; preview?: boolean } = {};
  try { body = await req.json(); } catch { /* empty */ }
  if (!body.quote_id) return json({ error: "quote_id required" }, 400);

  const { data: me } = await user.auth.getUser();
  if (!me?.user) return json({ error: "Sign in first" }, 401);

  const { data: rb, error: re } = await user.from("room_blocks").select("*").eq("quote_id", body.quote_id).maybeSingle();
  if (re) return json({ error: re.message }, 403);
  if (!rb) return json({ error: "Save the room block request first" }, 404);
  const { data: q, error: qe } = await user.from("quotes")
    .select("reference, title, pax_count, customers(company_name, contact_name)").eq("id", body.quote_id).single();
  if (qe || !q) return json({ error: qe?.message ?? "Quote not found" }, 403);

  const to = list(body.to), cc = list(body.cc).filter((e) => !to.includes(e));
  const bad = [...to, ...cc].filter((e) => !EMAIL.test(e));
  if (!to.length) return json({ error: "Add who it goes to" }, 400);
  if (bad.length) return json({ error: `Not an email address: ${bad.join(", ")}` }, 400);
  if (to.length > 5 || cc.length > 8) return json({ error: "Too many recipients" }, 400);

  const rows = (rb.rows ?? []) as Row[];
  const f = (rb.forecast ?? null) as Forecast | null;
  if (!rows.length) return json({ error: "There are no rooms on the request" }, 400);
  const cust = (q.customers ?? null) as { company_name: string | null; contact_name: string | null } | null;
  const partner = cust?.company_name || cust?.contact_name || "The partner";
  const { data: sender } = await user.from("profiles").select("full_name").eq("id", me.user.id).maybeSingle();
  const senderName = sender?.full_name || me.user.email || "the Experience Dashboard";
  const { data: rec } = await admin.from("profiles").select("full_name").ilike("email", to[0].replace(/[%_\\]/g, "\\$&")).limit(1).maybeSingle();
  const first = (rec?.full_name ?? "").trim().split(/\s+/)[0] || "";
  const link = `${APP}/quotes/${body.quote_id}/rooms`;
  const again = rb.send_count > 0 && rb.sent_at;

  const subject = `${again ? "Updated room" : "Room"} block request: ${partner}, ${q.title} (${q.reference})`;
  const rate = (r: Row) => r.rate_usd == null ? "" : `${money(r.rate_usd)} per ${r.basis}`;
  const th = 'style="text-align:left;padding:6px 10px;border-bottom:2px solid #222;font-size:12px;white-space:nowrap"';
  const td = 'style="padding:6px 10px;border-bottom:1px solid #ddd;font-size:13px;vertical-align:top"';
  const tdr = 'style="padding:6px 10px;border-bottom:1px solid #ddd;font-size:13px;text-align:right;white-space:nowrap"';
  const intro = `${esc(partner)} accepted <b>${esc(q.title)}</b> (${esc(q.reference)}) for ${q.pax_count} guests. Please block these rooms in Cloudbeds.`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:820px">
<p>Hi${first ? ` ${esc(first)}` : ""},</p>
<p>${again ? `This replaces the request sent on ${esc(date(String(rb.sent_at).slice(0, 10)))}. ` : ""}${intro}</p>
<h3 style="margin:20px 0 6px;font-size:15px">Room blocking</h3>
<table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%">
<tr><th ${th}>Hostel</th><th ${th}>Room type</th><th ${th}>Beds</th><th ${th}>Rate / night</th><th ${th}>Check in</th><th ${th}>Check out</th><th ${th}>Notes</th></tr>
${rows.map((r) => `<tr><td ${td}>${esc(r.location)}</td><td ${td}>${esc(r.room)}</td><td ${td}>${esc(r.beds)}</td><td ${tdr}>${esc(rate(r))}</td><td ${td}>${esc(date(r.check_in))}</td><td ${td}>${esc(date(r.check_out))}</td><td ${td}>${esc(r.note)}</td></tr>`).join("\n")}
</table>
${f ? `<h3 style="margin:24px 0 6px;font-size:15px">RevOB forecast (for the TA dashboard)</h3>
<table cellspacing="0" cellpadding="0" style="border-collapse:collapse">
<tr><th ${th}>Partner</th><th ${th}>Beds</th><th ${th}>F&amp;B</th><th ${th}>Tours + transfers</th><th ${th}>Bed nights</th><th ${th}>RevOB</th></tr>
<tr><td ${td}>${esc(partner)}</td><td ${tdr}>${money(f.beds)}</td><td ${tdr}>${money(f.fnb)}</td><td ${tdr}>${money(f.tours)}</td><td ${tdr}>${f.bed_nights}</td><td ${tdr}>${f.revob == null ? "" : money(f.revob)}</td></tr>
</table>
<p style="font-size:12px;color:#555">Total ${money(f.total)} in USD, from the accepted quote.${f.untagged > 0 ? ` ${money(f.untagged)} of custom items has no revenue line yet.` : ""}${f.scale !== 1 ? " The whole-quote discount is spread across the three lines." : ""} These move from forecast to actual when the trip is paid.</p>` : ""}
${rb.notes ? `<p><b>Notes:</b><br>${esc(rb.notes).replace(/\n/g, "<br>")}</p>` : ""}
<p><a href="${link}">Open the request in the Experience Dashboard</a></p>
<p style="font-size:12px;color:#555">Sent by ${esc(senderName)} from the Experience Dashboard.</p>
</div>`;

  const text = [
    `Hi${first ? ` ${first}` : ""},`,
    `${again ? `This replaces the request sent on ${date(String(rb.sent_at).slice(0, 10))}. ` : ""}${partner} accepted ${q.title} (${q.reference}) for ${q.pax_count} guests. Please block these rooms in Cloudbeds.`,
    "ROOM BLOCKING\n" + rows.map((r) => `- ${r.location}: ${r.room}, ${r.beds} beds, ${rate(r)}, ${date(r.check_in)} to ${date(r.check_out)}${r.note ? ` (${r.note})` : ""}`).join("\n"),
    f ? `REVOB FORECAST\nBeds ${money(f.beds)}, F&B ${money(f.fnb)}, Tours + transfers ${money(f.tours)}, bed nights ${f.bed_nights}, RevOB ${f.revob == null ? "n/a" : money(f.revob)}. Total ${money(f.total)} USD.` : "",
    rb.notes ? `NOTES\n${rb.notes}` : "",
    `Open it: ${link}`,
    `Sent by ${senderName} from the Experience Dashboard.`,
  ].filter(Boolean).join("\n\n");

  if (body.preview) return json({ subject, to, cc, html, text });

  const key = Deno.env.get("RESEND_API_KEY") ?? ((await admin.rpc("email_key")).data as string | null) ?? null;
  if (!key) return json({ error: "The email key isn't set (Settings > Email)" }, 400);
  const sender_ = Deno.env.get("RESEND_FROM") ?? "Mad Monkey Experiences <updates@experience.madmonkeyhostels.com>";
  const replyTo = me.user.email && EMAIL.test(me.user.email) ? [me.user.email] : undefined;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: sender_, to, cc: cc.length ? cc : undefined, reply_to: replyTo, subject, html, text }),
  });
  if (!res.ok) return json({ error: `Email failed: ${await res.text()}` }, 502);
  const { error: ue } = await user.from("room_blocks").update({
    sent_at: new Date().toISOString(), sent_to: to, sent_cc: cc, sent_by: me.user.id, send_count: (rb.send_count ?? 0) + 1,
  }).eq("id", rb.id);
  return json({ sent: true, to, cc, warning: ue?.message });
});
