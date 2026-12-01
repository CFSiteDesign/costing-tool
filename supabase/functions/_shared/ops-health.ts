// Shared by the ops-health Edge Function and its tests (src/lib/ops-health.test.ts).
// Plain data in, plain text out: no database, no network.

export type Level = "alert" | "warn";
export interface Check { id: string; level: Level; label: string; count: number; items?: string[] }
export interface SystemReport { system: string; checks: Check[]; note?: string; facts?: Record<string, string | null> }
export interface Problem { system: string; check: Check; isNew: boolean }

const key = (system: string, id: string) => `${system}|${id}`;
const sig = (c: Check) => `${c.count}|${(c.items ?? []).join(",")}`;

/**
 * What needs a person today. Alerts always count. A warning (a known, slower-moving item such as a balance customer
 * service is chasing) counts only when it is new or changed since the last run, or on the weekly all-clear day, so a
 * chase that is already in hand doesn't email someone every morning.
 */
export function problemsFor(reports: SystemReport[], previous: SystemReport[] | null, weeklyDay: boolean): Problem[] {
  const before = new Map<string, string>();
  for (const r of previous ?? []) for (const c of r.checks) before.set(key(r.system, c.id), sig(c));
  const out: Problem[] = [];
  for (const r of reports) {
    for (const c of r.checks) {
      if (!(c.count > 0)) continue;
      const isNew = before.get(key(r.system, c.id)) !== sig(c);
      if (c.level === "alert" || isNew || weeklyDay) out.push({ system: r.system, check: c, isNew });
    }
  }
  // Alerts first, then warnings; systems in the order they were asked.
  return out.sort((a, b) => (a.check.level === b.check.level ? 0 : a.check.level === "alert" ? -1 : 1));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The email, or null when nothing should be sent today. */
export function buildEmail(reports: SystemReport[], problems: Problem[], weeklyDay: boolean): { subject: string; text: string } | null {
  if (!problems.length && !weeklyDay) return null;
  const lines: string[] = [];
  const subject = problems.length
    ? `Mad Monkey systems: ${plural(problems.length, "thing needs", "things need")} a look`
    : "Mad Monkey systems: all clear this week";
  lines.push(problems.length
    ? `Good morning. The daily check found ${plural(problems.length, "thing")} that ${problems.length === 1 ? "needs" : "need"} a person.`
    : "Good morning. Every check passed. This is the weekly all-clear, so you know the check itself is running.");
  for (const system of [...new Set(problems.map((p) => p.system))]) {
    lines.push("", system.toUpperCase());
    for (const p of problems.filter((x) => x.system === system)) {
      const tag = p.check.level === "alert" ? "!" : "-";
      lines.push(`  ${tag} ${p.check.label}: ${p.check.count}${p.isNew ? "" : " (same as yesterday)"}`);
      const items = (p.check.items ?? []).filter(Boolean);
      if (items.length) lines.push(`    ${items.slice(0, 12).join(", ")}${items.length > 12 ? `, and ${items.length - 12} more` : ""}`);
    }
  }
  lines.push("", problems.length ? "Everything else passed:" : "Checked:");
  for (const r of reports) {
    const bad = new Set(problems.filter((p) => p.system === r.system).map((p) => p.check.id));
    const passed = r.checks.filter((c) => !bad.has(c.id)).length;
    lines.push(`  ${r.system}: ${passed} of ${plural(r.checks.length, "check")}${r.note ? ` (${r.note})` : ""}`);
  }
  lines.push("", "This email only comes when something needs a person, plus a short all-clear on Mondays.");
  return { subject, text: lines.join("\n") };
}

/** A system that couldn't be asked is itself a problem. */
export function unreachable(system: string, error: string): SystemReport {
  return { system, checks: [{ id: "unreachable", level: "alert", label: `Could not ask ${system} how it is`, count: 1, items: [error.slice(0, 200)] }] };
}

/**
 * The Revenue Hub checks. The revenue sheet pushes every hour, so 3 hours of silence means the sync is broken.
 * ALL IN pushes creator commission after each creator-code booking and nightly, so a creator booking more than
 * a day older than the hub's last ALL IN update means the push is failing (it silently stopped on 16 Sep 2026).
 */
export function revenueHubReport(lastSyncedAt: string | null, now: Date, allin?: { lastPushAt: string | null; lastCreatorBookingAt: string | null }): SystemReport {
  const hours = lastSyncedAt ? (now.getTime() - Date.parse(lastSyncedAt)) / 3_600_000 : Infinity;
  const stale = !(hours <= 3);
  return {
    system: "Revenue Hub",
    note: lastSyncedAt ? `sheet synced ${hours < 1 ? "under an hour" : plural(Math.floor(hours), "hour")} ago` : undefined,
    checks: [{
      id: "sheet_sync", level: "alert", count: stale ? 1 : 0,
      label: "The revenue sheet has not synced for over 3 hours (creators see old earnings)",
      items: [lastSyncedAt ? `last sync ${lastSyncedAt}` : "never synced"],
    }, ...(allin ? [allinCommissionCheck(allin.lastPushAt, allin.lastCreatorBookingAt)] : [])],
  };
}

function allinCommissionCheck(lastPushAt: string | null, lastCreatorBookingAt: string | null): Check {
  const booked = lastCreatorBookingAt ? Date.parse(lastCreatorBookingAt) : NaN;
  const pushed = lastPushAt ? Date.parse(lastPushAt) : 0;
  const behind = Number.isFinite(booked) && booked - pushed > 24 * 3_600_000;
  return {
    id: "allin_commission", level: "alert", count: behind ? 1 : 0,
    label: "ALL IN creator commission is not reaching the Revenue Hub (creators don't see their ALL IN earnings)",
    items: [`last creator booking ${lastCreatorBookingAt ?? "none"}, last update in the hub ${lastPushAt ?? "never"}`],
  };
}
