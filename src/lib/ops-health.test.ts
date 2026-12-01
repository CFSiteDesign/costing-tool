import { describe, expect, it } from "vitest";
import { buildEmail, problemsFor, revenueHubReport, unreachable, type SystemReport } from "../../supabase/functions/_shared/ops-health";

const allIn = (failed: string[], lost = 0): SystemReport => ({
  system: "ALL IN",
  checks: [
    { id: "lost_payments", level: "alert", label: "Paid in Stripe but no booking", count: lost, items: [] },
    { id: "balance_failed", level: "warn", label: "Balances that failed to charge", count: failed.length, items: failed },
  ],
});
const dash: SystemReport = { system: "Experience Dashboard", checks: [{ id: "allin_sync", level: "alert", label: "ALL IN sync", count: 0, items: [] }] };

describe("morning health check", () => {
  it("sends nothing on a normal day when everything passed", () => {
    const reports = [dash, allIn([])];
    expect(buildEmail(reports, problemsFor(reports, null, false), false)).toBeNull();
  });

  it("sends a Monday all-clear so silence can be trusted", () => {
    const reports = [dash, allIn([])];
    const email = buildEmail(reports, problemsFor(reports, null, true), true)!;
    expect(email.subject).toBe("Mad Monkey systems: all clear this week");
    expect(email.text).toContain("ALL IN: 2 of 2 checks");
  });

  it("always reports an alert, every day", () => {
    const reports = [dash, allIn([], 1)];
    const p1 = problemsFor(reports, null, false);
    const p2 = problemsFor(reports, reports, false);
    expect(p1).toHaveLength(1);
    expect(p2).toHaveLength(1);
    expect(buildEmail(reports, p2, false)!.text).toContain("(same as yesterday)");
  });

  it("reports a warning when it is new, then stays quiet until it changes or Monday", () => {
    const yesterday = [dash, allIn([])];
    const today = [dash, allIn(["SOL-CAM-004"])];
    const first = problemsFor(today, yesterday, false);
    expect(first.map((p) => p.check.id)).toEqual(["balance_failed"]);
    const email = buildEmail(today, first, false)!;
    expect(email.subject).toBe("Mad Monkey systems: 1 thing needs a look");
    expect(email.text).toContain("SOL-CAM-004");
    expect(problemsFor(today, today, false)).toHaveLength(0);
    expect(problemsFor(today, today, true)).toHaveLength(1);
    expect(problemsFor([dash, allIn(["SOL-CAM-004", "GRP-VIE-009"])], today, false)).toHaveLength(1);
  });

  it("puts alerts before warnings", () => {
    const reports = [dash, allIn(["X-1"], 2)];
    expect(problemsFor(reports, null, false).map((p) => p.check.level)).toEqual(["alert", "warn"]);
  });

  it("treats a system it can't reach as an alert", () => {
    const r = unreachable("ALL IN", "HTTP 404");
    expect(problemsFor([r], null, false)[0].check.label).toBe("Could not ask ALL IN how it is");
  });

  it("flags the revenue sheet after 3 hours without a sync", () => {
    const now = new Date("2026-12-01T00:00:00Z");
    expect(revenueHubReport("2026-11-30T22:30:00Z", now).checks[0].count).toBe(0);
    expect(revenueHubReport("2026-11-30T20:30:00Z", now).checks[0].count).toBe(1);
    expect(revenueHubReport(null, now).checks[0].count).toBe(1);
    expect(revenueHubReport("2026-11-30T23:30:00Z", now).note).toBe("sheet synced under an hour ago");
  });

  it("spots ALL IN creator commission that never reached the hub", () => {
    const now = new Date("2026-12-01T00:00:00Z");
    const stuck = revenueHubReport("2026-11-30T23:30:00Z", now, { lastPushAt: "2026-09-16T03:43:13Z", lastCreatorBookingAt: "2026-11-29T09:53:18Z" });
    expect(stuck.checks.find((c) => c.id === "allin_commission")!.count).toBe(1);
    const fine = revenueHubReport("2026-11-30T23:30:00Z", now, { lastPushAt: "2026-11-29T09:54:00Z", lastCreatorBookingAt: "2026-11-29T09:53:18Z" });
    expect(fine.checks.find((c) => c.id === "allin_commission")!.count).toBe(0);
    expect(revenueHubReport("2026-11-30T23:30:00Z", now, { lastPushAt: null, lastCreatorBookingAt: null }).checks[1].count).toBe(0);
    expect(revenueHubReport("2026-11-30T23:30:00Z", now).checks).toHaveLength(1);
  });

  it("never uses em dashes in the email", () => {
    const reports = [dash, allIn(["A"], 1), unreachable("Revenue Hub", "timeout")];
    const email = buildEmail(reports, problemsFor(reports, null, true), true)!;
    expect(email.subject + email.text).not.toMatch(/—/);
  });
});
