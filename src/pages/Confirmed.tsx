import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { invokeErrorMessage } from "@/lib/aiErrors";
import { cleanStaff, cleanTrip, longDate, type Guest } from "@/lib/finalNumbers";
import { stayText, type CLine, type Stay } from "@/lib/b2bConfirmed";
import { PAID_CAVEAT, paidBasis, paidRows, type Revenue } from "@/lib/b2bPaid";
import { buildRows, type BlockRow } from "@/lib/roomBlock";
import { buildBookingForm } from "@/lib/bookingForm";
import { bookingFormBlob, download, toBase64 } from "@/lib/bookingFormXlsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { ArrowLeft, Send, Eye, Download, AlertTriangle, CheckCircle2, MessageSquareWarning, Clock, FileSpreadsheet, Banknote } from "lucide-react";

/**
 * At Confirmed (B2B process, Hayley, Dec 2026; drop 3). First the GMs of every hostel on the route check their part of
 * the itinerary (a private link each, no login, no guest details), then the booking form goes to Reservations (Adel +
 * Reden) as an .xlsx in the layout Cai sends for creator trips. Head office, sales and admin only.
 */

const OPEN = ["accepted", "confirmed", "paid"];
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const list = (s: string) => [...new Set(s.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
const MM = /@madmonkeyhostels\.com$/i;

interface Check {
  location_id: string; sent_to: string[] | null; sent_at: string | null; send_count: number;
  answer: "ok" | "change" | null; note: string | null; answered_by: string | null; answered_at: string | null;
}
interface Plan {
  status: string; can_send: boolean; itinerary_url: string | null; team: number;
  hostels: { location_id: string | null; location: string; stays: Stay[]; gms: string[]; check: Check | null }[];
  form: { to: string[]; cc: string[]; sent: { sent_to: string[]; sent_cc: string[] | null; sent_at: string; send_count: number; file_name: string } | null };
  revenue: {
    can_send: boolean; to: string[]; cc: string[]; forecast: Revenue; forecast_saved: boolean; actual: Revenue;
    travellers: number; free: number; quote_pax: number; from_final: boolean;
    sent: { sent_to: string[]; sent_cc: string[] | null; sent_at: string; send_count: number } | null;
  };
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("b2b-confirmed", { body });
  if (error) throw new Error(await invokeErrorMessage(error));
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export default function Confirmed() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const qc = useQueryClient();
  const key = ["confirmed", id];

  const { data, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data: q, error } = await supabase.from("quotes")
        .select("id, reference, title, status, pax_count, accepted_version_id, customers(company_name, contact_name)").eq("id", id!).single();
      if (error) throw error;
      if (!q.accepted_version_id || !OPEN.includes(q.status)) return { q, v: null };
      const [{ data: v }, { data: custom }, { data: fn }, { data: rb }, { data: paid }, plan] = await Promise.all([
        supabase.from("quote_versions").select("id, version_no, pax_count, total_usd, per_person_usd, days, lines").eq("id", q.accepted_version_id).single(),
        supabase.from("quote_lines").select("id, revenue_line").eq("quote_id", id!).eq("kind", "custom"),
        supabase.from("final_numbers").select("trip, guests, staff, submitted_at").eq("quote_id", id!).maybeSingle(),
        supabase.from("room_blocks").select("rows").eq("quote_id", id!).maybeSingle(),
        supabase.from("quote_status_events").select("changed_at").eq("quote_id", id!).eq("to_status", "paid").order("changed_at", { ascending: false }).limit(1),
        call<Plan>({ action: "plan", quote_id: id }),
      ]);
      // custom lines can get their revenue line after the version was frozen
      const tags = new Map((custom ?? []).map((l) => [l.id as string, l.revenue_line as string | null]));
      const lines = ((v?.lines ?? []) as CLine[]).map((l) => (tags.has(l.id) ? { ...l, revenue_line: tags.get(l.id) ?? l.revenue_line } : l));
      const ids = [...new Set(lines.map((l) => l.source_product_id).filter((x): x is string => !!x))];
      const { data: prods } = ids.length ? await supabase.from("products").select("id, category").in("id", ids) : { data: [] };
      return {
        q, v: v ? { ...v, lines } : null, fn, plan,
        rooms: (Array.isArray(rb?.rows) && rb.rows.length ? rb.rows : null) as BlockRow[] | null,
        paidAt: (paid?.[0]?.changed_at as string | undefined) ?? null,
        categories: Object.fromEntries((prods ?? []).map((p) => [p.id as string, String(p.category)])),
      };
    },
  });

  const [gmTo, setGmTo] = useState<Record<string, string> | null>(null);
  const [formTo, setFormTo] = useState("");
  const [formCc, setFormCc] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ subject: string; text: string } | null>(null);

  useEffect(() => {
    if (!data || !("plan" in data) || !data.plan || gmTo) return;
    setGmTo(Object.fromEntries(data.plan.hostels.filter((h) => h.location_id).map((h) => [h.location_id!, (h.check?.sent_to?.length ? h.check.sent_to : h.gms).join(", ")])));
    setFormTo((data.plan.form.sent?.sent_to ?? data.plan.form.to).join(", "));
    setFormCc((data.plan.form.sent?.sent_cc ?? data.plan.form.cc).join(", "));
  }, [data, gmTo]);

  const form = useMemo(() => {
    if (!data || !("plan" in data) || !data.v) return null;
    const cust = data.q.customers as unknown as { company_name: string | null; contact_name: string | null } | null;
    const v = data.v;
    return buildBookingForm({
      quote: { title: data.q.title, reference: data.q.reference, partner: cust?.company_name || cust?.contact_name || "Partner", pax_count: data.q.pax_count },
      version: { version_no: v.version_no, total_usd: v.total_usd, per_person_usd: v.per_person_usd, pax_count: v.pax_count, days: v.days, lines: v.lines },
      categories: data.categories,
      rooms: data.rooms ?? buildRows(v as never),
      roomsFromQuote: !data.rooms,
      final: data.fn ? {
        trip: data.fn.trip && Object.keys(data.fn.trip as object).length ? cleanTrip(data.fn.trip) : null,
        guests: (data.fn.guests ?? []) as Guest[], staff: cleanStaff(data.fn.staff), submitted_at: data.fn.submitted_at,
      } : null,
      paidAt: data.paidAt,
      today: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }),
    });
  }, [data]);

  if (error) return <div className="p-6 text-sm text-destructive">{(error as Error).message}</div>;
  if (isLoading || !data) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  const { q } = data;
  if (!("plan" in data) || !data.v || !form || !gmTo) {
    if (data.v === null) {
      return (
        <div className="p-6 space-y-3 max-w-lg">
          <h1 className="text-xl font-semibold">Booking form</h1>
          <p className="text-sm text-muted-foreground">Mark the quote Accepted, then Confirmed once the final numbers are checked. Then the GMs check the itinerary and the booking form goes to Reservations.</p>
          <Button variant="outline" onClick={() => nav(`/quotes/${id}`)} className="gap-1.5"><ArrowLeft className="h-4 w-4" /> Back to the quote</Button>
        </div>
      );
    }
    return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  }
  const plan = data.plan;
  const cust = q.customers as unknown as { company_name: string | null; contact_name: string | null } | null;
  const partner = cust?.company_name || cust?.contact_name || "No partner on the quote";
  const departs = plan.hostels.flatMap((h) => h.stays).map((s) => s.check_in).filter(Boolean).sort()[0] as string | undefined;
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const sendable = plan.hostels.filter((h) => h.location_id && list(gmTo[h.location_id] ?? "").length);
  const answered = plan.hostels.filter((h) => h.check?.answer === "ok").length;

  const showPreview = async (locationId: string) => {
    setBusy(`preview-${locationId}`);
    try { setPreview(await call({ action: "gm_preview", quote_id: id, location_id: locationId })); } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const sendGms = async (only?: string) => {
    const rows = (only ? sendable.filter((h) => h.location_id === only) : sendable).map((h) => ({ location_id: h.location_id, to: list(gmTo[h.location_id!]) }));
    if (!rows.length) { toast.error("Add the GM email addresses first"); return; }
    setBusy(only ? `send-${only}` : "send-all");
    try {
      const res = await call<{ results: { hostel?: string; sent?: boolean; error?: string }[] }>({ action: "gm_send", quote_id: id, sends: rows });
      const ok = res.results.filter((r) => r.sent), bad = res.results.filter((r) => r.error);
      if (ok.length) toast.success(`Sent to the GMs at ${ok.map((r) => r.hostel).join(", ")}`);
      bad.forEach((r) => toast.error(`${r.hostel ?? "A hostel"}: ${r.error}`));
      refresh();
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const downloadForm = async () => {
    setBusy("download");
    try { download(await bookingFormBlob(form), form.fileName); } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const to = list(formTo), cc = list(formCc).filter((x) => !to.includes(x));
  const outside = [...to, ...cc].filter((x) => !MM.test(x));
  const sendForm = async () => {
    setBusy("form");
    try {
      const file_base64 = await toBase64(await bookingFormBlob(form));
      await call({ action: "form_send", quote_id: id, file_name: form.fileName, file_base64, to, cc });
      toast.success(`Booking form sent to ${to.join(", ")}`);
      refresh();
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const sent = plan.form.sent;
  const rev = plan.revenue;
  const showPaidPreview = async () => {
    setBusy("paid-preview");
    try { setPreview(await call({ action: "paid_preview", quote_id: id })); } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };
  const sendPaid = async () => {
    setBusy("paid");
    try {
      await call({ action: "paid_send", quote_id: id });
      toast.success(`Actual revenue sent to ${rev.to.join(", ")}`);
      refresh();
    } catch (e) { toast.error((e as Error).message); }
    setBusy(null);
  };

  return (
    <div className="p-4 space-y-5 max-w-6xl">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={() => nav(`/quotes/${id}`)} aria-label="Back to the quote"><ArrowLeft className="h-4 w-4" /></Button>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">GM check, booking form and revenue</h1>
          <div className="text-sm text-muted-foreground truncate">
            {q.reference} · {q.title} · {partner}{departs ? ` · departs ${longDate(departs)}` : ""}
          </div>
        </div>
      </div>

      {!plan.can_send && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 flex gap-2">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>This trip is Accepted, not Confirmed yet. Mark it Confirmed once the final numbers are checked; then the GM emails and the booking form email open up. You can download a draft booking form now.</span>
        </div>
      )}

      {/* 1. GM check ------------------------------------------------------------------------------------------------ */}
      <section className="rounded-lg border p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-3xl">
            <h2 className="font-semibold">1. The GMs check the itinerary</h2>
            <p className="text-sm text-muted-foreground">
              Each hostel's GMs get their part of the trip (dates, group size, rooms, day by day) and a link to say it looks right or what needs changing.
              No guest details. You and Reservations hear about any change, and when every hostel has said yes.
            </p>
            <p className="text-xs text-muted-foreground">
              {plan.itinerary_url
                ? <>The email links the detailed itinerary too: <a className="underline" href={plan.itinerary_url} target="_blank" rel="noreferrer">{plan.itinerary_url}</a></>
                : <>No detailed itinerary is shared yet, so the GMs get the day by day from the quote. <button className="underline" onClick={() => nav(`/quotes/${id}/itinerary`)}>Make one</button></>}
            </p>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" className="gap-1.5" disabled={!plan.can_send || !sendable.length || !!busy}>
                <Send className="h-3.5 w-3.5" /> Email every hostel's GMs
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Email the GMs at {sendable.length} {sendable.length === 1 ? "hostel" : "hostels"}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {sendable.map((h) => h.location).join(", ")}. Each gets their part of the itinerary and a link to answer. Sending again asks them again.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => sendGms()}>Send</AlertDialogAction></AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground border-b">
                <th className="py-2 pr-3 font-medium">Hostel</th>
                <th className="py-2 pr-3 font-medium">Dates</th>
                <th className="py-2 pr-3 font-medium min-w-64">GMs</th>
                <th className="py-2 pr-3 font-medium min-w-56">Answer</th>
                <th className="py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {plan.hostels.map((h) => {
                const c = h.check;
                return (
                  <tr key={`${h.location_id}-${h.location}`} className="border-b last:border-0 align-top">
                    <td className="py-2.5 pr-3 font-medium">{h.location}</td>
                    <td className="py-2.5 pr-3 text-muted-foreground whitespace-nowrap">{h.stays.map((s, i) => <div key={i}>{stayText(s)}</div>)}</td>
                    <td className="py-2 pr-3">
                      {h.location_id ? (
                        <>
                          <Input value={gmTo[h.location_id] ?? ""} onChange={(e) => setGmTo({ ...gmTo, [h.location_id!]: e.target.value })}
                            placeholder="gm@madmonkeyhostels.com" aria-label={`GM emails for ${h.location}`} className="h-8 text-sm" />
                          {!h.gms.length && <p className="text-xs text-amber-800 mt-1">No GM login for this hostel. Type their email.</p>}
                        </>
                      ) : <span className="text-xs text-muted-foreground">No hostel set on these days</span>}
                    </td>
                    <td className="py-2.5 pr-3">
                      {!c?.sent_at ? <span className="text-muted-foreground">Not sent</span>
                        : c.answer === "ok" ? (
                          <span className="inline-flex items-start gap-1.5 text-emerald-700"><CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>Looks right{c.answered_by ? `, ${c.answered_by}` : ""}, {day(c.answered_at!)}{c.note ? <span className="block text-muted-foreground">{c.note}</span> : null}</span>
                          </span>
                        ) : c.answer === "change" ? (
                          <span className="inline-flex items-start gap-1.5 text-amber-800"><MessageSquareWarning className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>Change asked{c.answered_by ? ` by ${c.answered_by}` : ""}, {day(c.answered_at!)}<span className="block text-foreground whitespace-pre-wrap">{c.note}</span></span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Clock className="h-4 w-4" /> Sent {day(c.sent_at)}, waiting</span>
                        )}
                    </td>
                    <td className="py-2 whitespace-nowrap text-right">
                      {h.location_id && (
                        <>
                          <Button variant="ghost" size="sm" className="gap-1.5" disabled={!!busy} onClick={() => showPreview(h.location_id!)}><Eye className="h-3.5 w-3.5" /> Preview</Button>
                          <Button variant="ghost" size="sm" className="gap-1.5" disabled={!plan.can_send || !list(gmTo[h.location_id] ?? "").length || !!busy}
                            onClick={() => sendGms(h.location_id!)}><Send className="h-3.5 w-3.5" /> {c?.sent_at ? "Again" : "Send"}</Button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {plan.hostels.some((h) => h.check?.sent_at) && (
          <p className="text-xs text-muted-foreground">{answered} of {plan.hostels.filter((h) => h.location_id).length} hostels have said it looks right.</p>
        )}
      </section>

      {/* 2. Booking form --------------------------------------------------------------------------------------------- */}
      <section className="rounded-lg border p-4 space-y-4">
        <div className="space-y-1 max-w-3xl">
          <h2 className="font-semibold">2. The booking form for Reservations</h2>
          <p className="text-sm text-muted-foreground">
            A spreadsheet in the layout Cai sends for creator trips, made from the accepted quote, the room block and the final numbers:
            Guest Info (guests and rooms), a tab per hostel (activities and transport, free places on their own rows), Payment, and a blank
            Endorsement tab for Adel. Status, reservation and Rezdy ID columns are left for Reservations. Passport numbers and dates of birth stay out.
          </p>
        </div>

        <dl className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-sm">
          <Fact label="Travellers">{form.summary.travellers}</Fact>
          <Fact label="Paying">{form.summary.paying}</Fact>
          <Fact label="Free places">{form.summary.free}</Fact>
          <Fact label="Guests named">{form.summary.named}</Fact>
          <Fact label="Hostels">{form.summary.hostels}</Fact>
          <Fact label="Activity rows">{form.summary.activities}</Fact>
          <Fact label="Transport rows">{form.summary.transport}</Fact>
        </dl>
        {form.summary.warnings.length > 0 && (
          <ul className="text-sm text-amber-900 space-y-1">
            {form.summary.warnings.map((w) => <li key={w} className="flex gap-2"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{w}</li>)}
          </ul>
        )}

        <div className="grid sm:grid-cols-2 gap-3 max-w-3xl">
          <div className="space-y-1.5"><Label htmlFor="form-to">To</Label><Input id="form-to" value={formTo} onChange={(e) => setFormTo(e.target.value)} placeholder="Adel and Reden" /></div>
          <div className="space-y-1.5"><Label htmlFor="form-cc">Cc</Label><Input id="form-cc" value={formCc} onChange={(e) => setFormCc(e.target.value)} placeholder="Hayley" /></div>
        </div>
        {outside.length > 0 && <p className="text-xs text-destructive">The booking form has guest details, so it only goes to Mad Monkey addresses. Remove {outside.join(", ")}.</p>}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadForm} disabled={!!busy}>
            <Download className="h-3.5 w-3.5" /> Download{plan.can_send ? "" : " a draft"} (.xlsx)
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" className="gap-1.5" disabled={!plan.can_send || !to.length || outside.length > 0 || !!busy}>
                <FileSpreadsheet className="h-3.5 w-3.5" /> {sent ? "Email it again" : "Email it to Reservations"}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Email the booking form to {to.join(", ")}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {cc.length ? `Cc ${cc.join(", ")}. ` : ""}The spreadsheet goes as an attachment with the guests' names and contact details. Replies come to you.
                  {plan.hostels.some((h) => h.check?.answer === "change") ? " A GM has asked for a change that may not be in the quote yet." : ""}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={sendForm}>Send</AlertDialogAction></AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <span className="text-xs text-muted-foreground">
            {sent ? `Sent ${day(sent.sent_at)} to ${sent.sent_to.join(", ")}${sent.send_count > 1 ? `, ${sent.send_count} times in all` : ""}.` : "Not sent yet."}
          </span>
        </div>
      </section>

      {/* 3. Paid: actual revenue -------------------------------------------------------------------------------------- */}
      <section className="rounded-lg border p-4 space-y-4">
        <div className="space-y-1 max-w-3xl">
          <h2 className="font-semibold">3. Paid: the actual revenue for the TA dashboard</h2>
          <p className="text-sm text-muted-foreground">
            When the trip is marked Paid, Adel gets the actual beds, F&B and tours + transfers revenue to swap in for the forecast he logged at Accepted.
            It goes once, automatically. {paidBasis({ travellers: rev.travellers, free: rev.free, quotePax: rev.quote_pax, fromFinal: rev.from_final })}
          </p>
        </div>
        <table className="text-sm">
          <thead>
            <tr className="text-[11px] uppercase tracking-wide text-muted-foreground border-b">
              <th className="py-2 pr-8 text-left font-medium" />
              <th className="py-2 pr-8 text-right font-medium">Forecast{rev.forecast_saved ? " (sent at Accepted)" : ""}</th>
              <th className="py-2 text-right font-medium">Actual</th>
            </tr>
          </thead>
          <tbody>
            {paidRows({ forecast: rev.forecast, actual: rev.actual }).map(([label, f, a]) => (
              <tr key={label} className={`border-b last:border-0 ${label === "Total" ? "font-medium" : ""}`}>
                <td className="py-1.5 pr-8">{label}</td>
                <td className="py-1.5 pr-8 text-right tabular-nums text-muted-foreground">{f}</td>
                <td className="py-1.5 text-right tabular-nums">{a}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-muted-foreground">{PAID_CAVEAT}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={showPaidPreview} disabled={!!busy}><Eye className="h-3.5 w-3.5" /> Preview the email</Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" className="gap-1.5" disabled={!rev.can_send || !rev.to.length || !!busy}>
                <Banknote className="h-3.5 w-3.5" /> {rev.sent ? "Send it again" : "Send it to Adel"}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Email the actual revenue to {rev.to.join(", ")}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {rev.cc.length ? `Cc ${rev.cc.join(", ")}. ` : ""}Total {paidRows({ forecast: rev.forecast, actual: rev.actual }).find((r) => r[0] === "Total")?.[2]}. Replies come to you.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={sendPaid}>Send</AlertDialogAction></AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <span className="text-xs text-muted-foreground">
            {rev.sent ? `Sent ${day(rev.sent.sent_at)} to ${rev.sent.sent_to.join(", ")}${rev.sent.send_count > 1 ? `, ${rev.sent.send_count} times in all` : ""}.`
              : rev.can_send ? "Not sent yet." : "Goes when the trip is marked Paid."}
          </span>
        </div>
      </section>

      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>{preview?.subject}</DialogTitle></DialogHeader>
          <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm font-sans max-h-[60vh] overflow-auto">{preview?.text}</pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}
