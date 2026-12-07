import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { appUrl } from "@/lib/paths";
import { invokeErrorMessage } from "@/lib/aiErrors";
import {
  ageFlag, ageOn, cleanStaff, cleanTrip, countWarning, emptyStaff, longDate, schedule, tripDates, type Guest, type Staff, type Trip,
} from "@/lib/finalNumbers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { ArrowLeft, Copy, Send, Eye, KeyRound, ShieldOff, Save, AlertTriangle } from "lucide-react";

/**
 * Final numbers, staff side (B2B process, Hayley, Dec 2026). What the partner sent on their form, for Hayley and Adel to
 * check and add free places, upgrades and notes. Head office, sales and admin only (passport numbers).
 */

const OPEN = ["accepted", "confirmed", "paid"];
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

interface Row {
  id: string; token: string; trip: unknown; guests: Guest[]; staff: unknown;
  partner_saved_at: string | null; submitted_at: string | null; request_sent_at: string | null; request_sent_to: string[] | null;
  reminder_sent_at: string | null; passports_deleted_at: string | null;
}

export default function FinalNumbers() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const qc = useQueryClient();
  const key = ["final-numbers", id];

  const { data, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data: q, error } = await supabase.from("quotes")
        .select("id, reference, title, status, pax_count, accepted_version_id, customers(company_name, contact_name, email)").eq("id", id!).single();
      if (error) throw error;
      const [{ data: v }, { data: row }, plan] = await Promise.all([
        q.accepted_version_id
          ? supabase.from("quote_versions").select("days").eq("id", q.accepted_version_id).single()
          : Promise.resolve({ data: null }),
        supabase.from("final_numbers").select("*").eq("quote_id", id!).maybeSingle(),
        supabase.functions.invoke("final-numbers", { body: { action: "plan" } }).then((r) => r.data as { auto?: boolean } | null),
      ]);
      return { q, days: (v?.days ?? []) as { date: string | null }[], row: row as Row | null, auto: plan?.auto ?? false };
    },
  });

  const [staff, setStaff] = useState<Staff | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ subject: string; text: string; to: string[]; cc: string[] } | null>(null);
  useEffect(() => { if (data && !staff) setStaff(data.row ? { ...emptyStaff(), ...cleanStaff(data.row.staff) } : emptyStaff()); }, [data, staff]);

  if (error) return <div className="p-6 text-sm text-destructive">{(error as Error).message}</div>;
  if (isLoading || !data || !staff) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  const { q, row } = data;
  if (!OPEN.includes(q.status) || !q.accepted_version_id) {
    return (
      <div className="p-6 space-y-3 max-w-lg">
        <h1 className="text-xl font-semibold">Final numbers</h1>
        <p className="text-sm text-muted-foreground">Mark the quote Accepted first. The form goes to the partner 37 days before departure.</p>
        <Button variant="outline" onClick={() => nav(`/quotes/${id}`)} className="gap-1.5"><ArrowLeft className="h-4 w-4" /> Back to the quote</Button>
      </div>
    );
  }

  const cust = q.customers as unknown as { company_name: string | null; contact_name: string | null; email: string | null } | null;
  const partner = cust?.company_name || cust?.contact_name || "No partner on the quote";
  const dates = tripDates(data.days);
  const s = schedule(dates.departs);
  const trip: Trip | null = row && row.trip && Object.keys(row.trip as object).length ? cleanTrip(row.trip) : null;
  const guests = (row?.guests ?? []) as Guest[];
  const link = row ? appUrl(`/f/${row.token}`) : null;
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const ensureRow = async (): Promise<Row | null> => {
    if (row) return row;
    const { data: made, error } = await supabase.from("final_numbers").insert({ quote_id: id }).select("*").single();
    if (error) { toast.error(error.message); return null; }
    refresh();
    return made as Row;
  };
  const copyLink = async () => {
    const r = await ensureRow();
    if (!r) return;
    await navigator.clipboard.writeText(appUrl(`/f/${r.token}`));
    toast.success("Link copied. Anyone with it can fill in the form, so send it only to the partner.");
  };
  const invoke = async (body: Record<string, unknown>) => {
    const { data: res, error } = await supabase.functions.invoke("final-numbers", { body });
    if (error) throw new Error(await invokeErrorMessage(error));
    if (res?.error) throw new Error(res.error);
    return res;
  };
  const showPreview = async () => {
    setBusy("preview");
    try { setPreview(await invoke({ action: "preview", quote_id: id })); } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const sendNow = async () => {
    setBusy("send");
    try {
      const res = await invoke({ action: "send", quote_id: id });
      toast.success(`Sent to ${res.to.join(", ")}${res.cc?.length ? ` (cc ${res.cc.join(", ")})` : ""}`);
      refresh();
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const resetLink = async () => {
    if (!row) return;
    const { error } = await supabase.from("final_numbers").update({ token: newToken() }).eq("id", row.id);
    if (error) toast.error(error.message); else { toast.success("New link made. The old one no longer works."); refresh(); }
  };
  const deletePassports = async () => {
    const { error } = await supabase.rpc("final_numbers_delete_passports", { p_quote_id: id });
    if (error) toast.error(error.message); else { toast.success("Passport numbers and dates of birth deleted"); refresh(); }
  };
  const saveStaff = async () => {
    if (!row) return;
    setBusy("staff");
    const { error } = await supabase.from("final_numbers").update({ staff: cleanStaff(staff) }).eq("id", row.id);
    setBusy(null);
    if (error) toast.error(error.message); else { toast.success("Saved"); refresh(); }
  };
  const setSg = (gid: string, patch: Partial<Staff["guests"][string]>) =>
    setStaff({ ...staff, guests: { ...staff.guests, [gid]: { free_place: false, upgrade: "", note: "", ...staff.guests[gid], ...patch } } });

  const partnerState = row?.submitted_at
    ? `Sent ${day(row.submitted_at)}${row.partner_saved_at && row.partner_saved_at > row.submitted_at ? `, edited ${day(row.partner_saved_at)}` : ""}`
    : row?.partner_saved_at ? `Started, saved ${day(row.partner_saved_at)}, not sent yet` : "Not started";
  const formLine = row?.request_sent_at
    ? `Emailed ${day(row.request_sent_at)} to ${(row.request_sent_to ?? []).join(", ")}`
    : s ? (data.auto ? `Goes automatically on ${day(s.formEmail)}` : `Due ${day(s.formEmail)}. Automatic emails are off for now, so send it by hand.`)
      : "The accepted quote has no dates, so send it by hand.";
  const reminderLine = row?.reminder_sent_at ? `Sent ${day(row.reminder_sent_at)}`
    : row?.submitted_at ? "Not needed" : s ? `${day(s.due)} if nothing has come in` : "No dates";
  const passportLine = row?.passports_deleted_at ? `Deleted ${day(row.passports_deleted_at)}`
    : dates.deleteOn ? `Deleted automatically on ${day(dates.deleteOn)}, the day after checkout` : "No dates, so delete them by hand after the trip";
  const warn = trip ? countWarning(trip, guests) : null;
  const canSend = q.status === "accepted";

  return (
    <div className="p-4 space-y-5 max-w-7xl">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => nav(`/quotes/${id}`)} aria-label="Back to the quote"><ArrowLeft className="h-4 w-4" /></Button>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">Final numbers</h1>
          <div className="text-sm text-muted-foreground truncate">
            {q.reference} · {q.title} · {partner}{dates.departs ? ` · departs ${longDate(dates.departs)}` : ""} · {q.pax_count} on the quote
          </div>
        </div>
      </div>

      <section className="rounded-lg border p-4 space-y-3">
        <dl className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
          <Fact label="Form email">{formLine}</Fact>
          <Fact label="Reminder">{reminderLine}</Fact>
          <Fact label="Partner">{partnerState}</Fact>
          <Fact label="Passport details">{passportLine}</Fact>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={copyLink}><Copy className="h-3.5 w-3.5" /> Copy the form link</Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={showPreview} disabled={!canSend || busy === "preview"}><Eye className="h-3.5 w-3.5" /> Preview the email</Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" className="gap-1.5" disabled={!canSend || !cust?.email || busy === "send"}>
                <Send className="h-3.5 w-3.5" /> {row?.request_sent_at ? "Email the form again" : "Email the form now"}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Email the form to {cust?.email}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {partner} gets the final numbers form link now, with Reservations copied in. Replies go to Reservations too.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={sendNow}>Send</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {row && (
            <AlertDialog>
              <AlertDialogTrigger asChild><Button variant="ghost" size="sm" className="gap-1.5"><KeyRound className="h-3.5 w-3.5" /> New link</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Make a new link?</AlertDialogTitle>
                  <AlertDialogDescription>The old link stops working at once. Use this if the link went to the wrong person. Nothing they saved is lost.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={resetLink}>Make a new link</AlertDialogAction></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
          {row && !row.passports_deleted_at && guests.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild><Button variant="ghost" size="sm" className="gap-1.5 text-destructive"><ShieldOff className="h-3.5 w-3.5" /> Delete passport details now</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete passport numbers and dates of birth?</AlertDialogTitle>
                  <AlertDialogDescription>For all {guests.length} guests on this trip. This can't be undone, and the partner's form closes.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={deletePassports}>Delete</AlertDialogAction></AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
        {!cust?.email && <p className="text-xs text-amber-800">The partner on this quote has no email address, so nothing can go automatically. Add it to the customer, or copy the link.</p>}
        {link && <p className="text-xs text-muted-foreground break-all">Form link: {link}</p>}
      </section>

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>{preview?.subject}</DialogTitle></DialogHeader>
          <div className="text-xs text-muted-foreground">To {preview?.to.join(", ")}{preview?.cc.length ? `, cc ${preview.cc.join(", ")}` : ""}</div>
          <pre className="whitespace-pre-wrap text-sm font-sans max-h-[60vh] overflow-auto">{preview?.text}</pre>
        </DialogContent>
      </Dialog>

      {!trip ? (
        <p className="text-sm text-muted-foreground">Nothing from the partner yet.</p>
      ) : (
        <>
          <section className="rounded-lg border p-4 space-y-2 text-sm">
            <h2 className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">The trip</h2>
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5">
              <Fact label="Travellers">{trip.travellers ?? "Not given"}{trip.travellers != null && trip.travellers !== q.pax_count ? ` (the quote has ${q.pax_count})` : ""}</Fact>
              <Fact label="Every guest 18 or over">{trip.all_adults ? "Confirmed" : "Not confirmed yet"}</Fact>
              <Fact label="Tour leader">{trip.leader_travelling ? [trip.leader_name, trip.leader_phone].filter(Boolean).join(", ") || "Travelling, no details yet" : "None travelling"}</Fact>
              <Fact label="Extras">{[trip.extra_airport && "Airport transfers", trip.extra_private && "Private room upgrades", trip.extra_other].filter(Boolean).join(", ") || "None"}</Fact>
              {trip.leader_arrival && <Fact label="Tour leader arrival">{trip.leader_arrival}</Fact>}
              {trip.notes && <Fact label="Booking notes"><span className="whitespace-pre-line">{trip.notes}</span></Fact>}
            </div>
            {warn && <p className="text-amber-800 flex gap-1.5 items-center pt-1"><AlertTriangle className="h-4 w-4" /> {warn}</p>}
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">Guests ({guests.length})</h2>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={saveStaff} disabled={busy === "staff"}><Save className="h-3.5 w-3.5" /> Save our additions</Button>
            </div>
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr className="border-b">
                    {["#", "Name", "Nationality", "Born", "Passport", "Email / WhatsApp", "Room", "Sharing with", "Notes", "Flights", "Free place", "Upgrade", "Our note"].map((h) => (
                      <th key={h} className="text-left font-medium p-2 whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {guests.map((g, i) => {
                    const flag = ageFlag(g.dob ?? null, dates.departs);
                    const sg = staff.guests[g.id] ?? { free_place: false, upgrade: "", note: "" };
                    return (
                      <tr key={g.id} className="border-b last:border-0 align-top">
                        <td className="p-2 tabular-nums text-muted-foreground">{i + 1}</td>
                        <td className="p-2 font-medium min-w-36">{g.name}</td>
                        <td className="p-2">{g.nationality}</td>
                        <td className="p-2 whitespace-nowrap">
                          {g.dob ? <>{day(g.dob)} <span className="text-muted-foreground">({ageOn(g.dob, dates.departs)})</span></> : row?.passports_deleted_at ? "Deleted" : ""}
                          {flag === "over_35" && <div className="text-xs text-amber-800">Over 35</div>}
                          {flag === "under_18" && <div className="text-xs text-destructive">Under 18</div>}
                        </td>
                        <td className="p-2 font-mono text-xs">{g.passport_no || (row?.passports_deleted_at ? "Deleted" : "")}</td>
                        <td className="p-2 min-w-48 break-words">{g.contact}</td>
                        <td className="p-2 whitespace-nowrap">{g.room === "private" ? "Private request" : "Dorm"}</td>
                        <td className="p-2">{g.share_with}</td>
                        <td className="p-2 min-w-40">{g.notes}</td>
                        <td className="p-2 min-w-40 text-xs">{[g.flight_in && `In: ${g.flight_in}`, g.flight_out && `Out: ${g.flight_out}`].filter(Boolean).join(" · ")}</td>
                        <td className="p-2 text-center"><Checkbox aria-label={`Free place for guest ${i + 1}`} checked={sg.free_place} onCheckedChange={(v) => setSg(g.id, { free_place: v === true })} /></td>
                        <td className="p-1.5"><Input aria-label={`Upgrade for guest ${i + 1}`} className="h-8 text-sm min-w-32" value={sg.upgrade} onChange={(e) => setSg(g.id, { upgrade: e.target.value })} /></td>
                        <td className="p-1.5"><Input aria-label={`Our note for guest ${i + 1}`} className="h-8 text-sm min-w-40" value={sg.note} onChange={(e) => setSg(g.id, { note: e.target.value })} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <label className="block space-y-1.5 max-w-3xl">
              <span className="text-sm">Our notes for the booking form</span>
              <Textarea rows={3} value={staff.note} onChange={(e) => setStaff({ ...staff, note: e.target.value })} placeholder="Anything not on the partner's form" />
            </label>
          </section>
        </>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
