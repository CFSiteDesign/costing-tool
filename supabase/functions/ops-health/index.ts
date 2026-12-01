import { createClient } from "jsr:@supabase/supabase-js@2";
import { buildEmail, problemsFor, revenueHubReport, unreachable, type SystemReport } from "../_shared/ops-health.ts";

// Morning health check (1 Dec 2026, migration 040). Asks every system "is anything stuck?" and emails a person only
// when something needs one, plus a short all-clear on Mondays so silence can be trusted.
//   POST {action:"cron"}                hourly from pg_cron; acts once a day after ops_health_hour (ops_health_tz)
//   POST {action:"preview", secret}     the report and the email that would go out now; nothing sent or recorded
//   POST {action:"send", secret}        run and email now, whatever the day (for testing the recipients)
// verify_jwt is off: the cron step only acts in its own slot and the others need sync_config's ops_health_secret.
// Asks ALL IN with the allin-sync signing key (no shared password) and the Revenue Hub with its public read key.

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const ALLIN_HEALTH = "https://bilhhkzcmicygufsdfxi.supabase.co/functions/v1/ops-health";
const SIGN_ALG = { name: "ECDSA", hash: "SHA-256" } as const;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function config(): Promise<Record<string, string>> {
  const { data } = await admin.from("sync_config").select("key,value").or("key.like.ops_health_*,key.eq.allin_sync_keypair");
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}

function localNow(tz: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false, weekday: "short" })
    .formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) % 24, dow };
}

async function experienceDb(): Promise<SystemReport> {
  const { data, error } = await admin.rpc("ops_health_local");
  if (error) return unreachable("Experience Dashboard", error.message);
  return data as SystemReport;
}

async function allIn(cfg: Record<string, string>): Promise<SystemReport> {
  try {
    if (!cfg.allin_sync_keypair) throw new Error("no allin_sync_keypair yet");
    const key = await crypto.subtle.importKey("jwk", JSON.parse(cfg.allin_sync_keypair).private, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const payload = JSON.stringify({ action: "report" });
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = b64url(await crypto.subtle.sign(SIGN_ALG, key, new TextEncoder().encode(`${ts}.${payload}`)));
    const res = await fetch(ALLIN_HEALTH, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-mmx-timestamp": ts, "x-mmx-signature": signature },
      body: payload,
      signal: AbortSignal.timeout(20_000),
    });
    const out = await res.json().catch(() => ({})) as { report?: SystemReport; error?: string };
    if (!res.ok || !out.report) throw new Error(`HTTP ${res.status}${out.error ? `: ${out.error}` : ""}`);
    return out.report;
  } catch (e) {
    return unreachable("ALL IN", (e as Error).message);
  }
}

async function revenueHub(cfg: Record<string, string>, allIn: SystemReport): Promise<SystemReport | null> {
  if (!cfg.ops_health_rev_key || !cfg.ops_health_rev_url) return null;   // not connected yet: left out, not an alert
  try {
    const latest = async (col: string) => {
      const res = await fetch(`${cfg.ops_health_rev_url}/rest/v1/creator_revenue?select=${col}&order=${col}.desc.nullslast&limit=1`, {
        headers: { apikey: cfg.ops_health_rev_key, Authorization: `Bearer ${cfg.ops_health_rev_key}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = await res.json() as Record<string, string | null>[];
      return rows[0]?.[col] ?? null;
    };
    const lastCreatorBookingAt = allIn.facts?.last_creator_booking_at ?? null;
    return revenueHubReport(await latest("synced_at"), new Date(),
      allIn.facts ? { lastPushAt: await latest("allin_synced_at"), lastCreatorBookingAt } : undefined);
  } catch (e) {
    return unreachable("Revenue Hub", (e as Error).message);
  }
}

async function run(cfg: Record<string, string>, weeklyDay: boolean) {
  const allInReport = await allIn(cfg);
  const reports = [await experienceDb(), allInReport, await revenueHub(cfg, allInReport)].filter((r): r is SystemReport => !!r);
  const { data: last } = await admin.from("ops_health_runs").select("report").order("ran_at", { ascending: false }).limit(1).maybeSingle();
  const previous = (last?.report as { reports?: SystemReport[] } | null)?.reports ?? null;
  const problems = problemsFor(reports, previous, weeklyDay);
  return { reports, problems, email: buildEmail(reports, problems, weeklyDay) };
}

async function send(cfg: Record<string, string>, email: { subject: string; text: string }) {
  const to = (cfg.ops_health_recipients ?? "").split(/[,\s]+/).filter((e) => e.includes("@"));
  if (!to.length) throw new Error("ops_health_recipients is empty");
  const key = Deno.env.get("RESEND_API_KEY") ?? ((await admin.rpc("email_key")).data as string | null);
  if (!key) throw new Error("no email key");
  const from = Deno.env.get("RESEND_FROM") ?? "Mad Monkey Experiences <updates@experience.madmonkeyhostels.com>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject: email.subject, text: email.text }),
  });
  if (!r.ok) throw new Error(`email: HTTP ${r.status} ${await r.text()}`);
  return to.length;
}

async function record(result: Awaited<ReturnType<typeof run>>, emailed: boolean) {
  await admin.from("ops_health_runs").insert({ problems: result.problems.length, emailed, report: { reports: result.reports } });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: Record<string, string> = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const cfg = await config();

  try {
    if (body.action === "preview" || body.action === "send") {
      if (!cfg.ops_health_secret || body.secret !== cfg.ops_health_secret) return json({ error: "Not allowed" }, 403);
      const now = localNow(cfg.ops_health_tz || "Australia/Brisbane");
      const weeklyDay = now.dow === Number(cfg.ops_health_allclear_dow ?? 1);
      const result = await run(cfg, body.action === "send" ? true : weeklyDay);
      if (body.action === "preview") return json({ ok: true, enabled: cfg.ops_health_enabled === "true", problems: result.problems.length, email: result.email, reports: result.reports });
      const sentTo = result.email ? await send(cfg, result.email) : 0;
      return json({ ok: true, problems: result.problems.length, sentTo });
    }

    if (body.action === "cron") {
      if (cfg.ops_health_enabled !== "true") return json({ skipped: "ops_health_enabled is not true" });
      const now = localNow(cfg.ops_health_tz || "Australia/Brisbane");
      if (now.hour < Number(cfg.ops_health_hour ?? 7)) return json({ skipped: "before the send hour" });
      if (cfg.ops_health_last_run === now.date) return json({ skipped: "already ran today" });

      const result = await run(cfg, now.dow === Number(cfg.ops_health_allclear_dow ?? 1));
      if (result.email) await send(cfg, result.email);   // a failed send throws: nothing marked, retried next hour
      await record(result, !!result.email);
      await admin.from("sync_config").upsert({ key: "ops_health_last_run", value: now.date });
      console.log(JSON.stringify({ ops_health: now.date, problems: result.problems.length, emailed: !!result.email }));
      return json({ ok: true, problems: result.problems.length, emailed: !!result.email });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message || "Something went wrong" }, 500);
  }
});
