import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { usd } from "@/lib/format";
import { invokeErrorMessage } from "@/lib/aiErrors";
import { REVENUE_LABEL, type RevenueLine } from "@/pricing/engine";
import { buildRows, buildForecast, untaggedCustom, breakfastInsideStays, type BlockRow, type BlockVersion } from "@/lib/roomBlock";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Tip } from "@/components/app/Tip";
import { toast } from "sonner";
import { ArrowLeft, Plus, Trash2, Save, Send, RotateCcw, AlertTriangle } from "lucide-react";

/**
 * Room block request (B2B process, Hayley, Dec 2026). At Accepted: the rooms Adel blocks in Cloudbeds plus the RevOB
 * forecast for the TA dashboard, built from the accepted version. Hayley checks the rows (adds privates she has noted),
 * then sends it. Replaces the fuller booking request at this stage; the booking form comes at Confirmed.
 */

type Version = BlockVersion & { id: string; version_no: number };
const OPEN = ["accepted", "confirmed", "paid"];
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const emails = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
const blankRow = (location = ""): BlockRow => ({ location, room: "", beds: "", rate_usd: null, basis: "room", check_in: null, check_out: null, note: "" });

export default function RoomBlock() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const qc = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ["room-block", id],
    queryFn: async () => {
      const { data: q, error } = await supabase.from("quotes")
        .select("id, reference, title, status, pax_count, accepted_version_id, customers(company_name, contact_name)").eq("id", id!).single();
      if (error) throw error;
      const [{ data: v }, { data: custom }, { data: saved }, { data: defaults }] = await Promise.all([
        q.accepted_version_id
          ? supabase.from("quote_versions").select("id, version_no, pax_count, total_usd, days, lines").eq("id", q.accepted_version_id).single()
          : Promise.resolve({ data: null }),
        supabase.from("quote_lines").select("id, revenue_line").eq("quote_id", id!).eq("kind", "custom"),
        supabase.from("room_blocks").select("*").eq("quote_id", id!).maybeSingle(),
        supabase.rpc("b2b_defaults"),
      ]);
      const sentBy = saved?.sent_by
        ? (await supabase.from("profiles").select("full_name, email").eq("id", saved.sent_by).maybeSingle()).data
        : null;
      return {
        q, v: v as Version | null, saved, sentBy,
        tags: Object.fromEntries((custom ?? []).map((l) => [l.id, (l.revenue_line ?? null) as RevenueLine | null])),
        defaults: (defaults ?? { to: "", cc: "" }) as { to: string; cc: string },
      };
    },
  });

  const [rows, setRows] = useState<BlockRow[] | null>(null);
  const [notes, setNotes] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [tags, setTags] = useState<Record<string, RevenueLine | null>>({});
  const [busy, setBusy] = useState<null | "save" | "send">(null);

  useEffect(() => {
    if (!data?.v || rows) return;
    const s = data.saved;
    setRows(s && Array.isArray(s.rows) && s.rows.length ? (s.rows as BlockRow[]) : buildRows(data.v));
    setNotes(s?.notes ?? "");
    setTo(s?.sent_to?.length ? s.sent_to.join(", ") : data.defaults.to);
    setCc(s?.sent_cc?.length ? s.sent_cc.join(", ") : data.defaults.cc);
    setTags(data.tags);
  }, [data, rows]);

  const forecast = useMemo(() => (data?.v ? buildForecast(data.v, tags) : null), [data?.v, tags]);
  const untagged = useMemo(() => (data?.v ? untaggedCustom(data.v, tags) : []), [data?.v, tags]);
  const breakfast = useMemo(() => (data?.v ? breakfastInsideStays(data.v) : []), [data?.v]);

  if (error) return <div className="p-6 text-sm text-destructive">{(error as Error).message}</div>;
  if (isLoading || !data) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  const { q, v, saved, sentBy } = data;
  if (!OPEN.includes(q.status) || !v) {
    return (
      <div className="p-6 space-y-3 max-w-lg">
        <h1 className="text-xl font-semibold">Room block request</h1>
        <p className="text-sm text-muted-foreground">Mark the quote Accepted first. In the quote, open Versions and press "Mark accepted" on the version the partner agreed to.</p>
        <Button variant="outline" onClick={() => nav(`/quotes/${id}`)} className="gap-1.5"><ArrowLeft className="h-4 w-4" /> Back to the quote</Button>
      </div>
    );
  }
  if (!rows || !forecast) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;

  const cust = q.customers as unknown as { company_name: string | null; contact_name: string | null } | null;
  const partner = cust?.company_name || cust?.contact_name || "No partner on the quote";
  const stale = !!(saved?.version_id && saved.version_id !== v.id);
  const setRow = (i: number, patch: Partial<BlockRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const pickTag = async (lineId: string, t: RevenueLine) => {
    setTags({ ...tags, [lineId]: t });
    const { error } = await supabase.from("quote_lines").update({ revenue_line: t }).eq("id", lineId);
    if (error) toast.error(error.message);
  };

  const save = async (quiet = false) => {
    const bad = rows.findIndex((r) => !r.location.trim() || !r.room.trim());
    if (bad >= 0) { toast.error(`Row ${bad + 1} needs a hostel and a room type`); return false; }
    setBusy("save");
    const { error } = await supabase.from("room_blocks").upsert({
      quote_id: id, version_id: v.id, rows, forecast, notes: notes.trim() || null,
    }, { onConflict: "quote_id" });
    setBusy(null);
    if (error) { toast.error(error.message); return false; }
    qc.invalidateQueries({ queryKey: ["room-block", id] });
    if (!quiet) toast.success("Room block request saved");
    return true;
  };

  const send = async () => {
    const toList = emails(to), ccList = emails(cc);
    if (!toList.length) { toast.error("Add who it goes to"); return; }
    if (!(await save(true))) return;
    setBusy("send");
    const { data: res, error } = await supabase.functions.invoke("room-block-send", { body: { quote_id: id, to: toList, cc: ccList } });
    setBusy(null);
    if (error) { toast.error(await invokeErrorMessage(error)); return; }
    if (res?.error) { toast.error(res.error); return; }
    qc.invalidateQueries({ queryKey: ["room-block", id] });
    toast.success(`Sent to ${toList.join(", ")}`);
  };

  const sentLine = saved?.sent_at
    ? `Sent to ${(saved.sent_to ?? []).join(", ")}${saved.sent_cc?.length ? ` (cc ${saved.sent_cc.join(", ")})` : ""} on ${longDate(saved.sent_at)}${sentBy ? ` by ${sentBy.full_name || sentBy.email}` : ""}${saved.send_count > 1 ? `, ${saved.send_count} times in all` : ""}.`
    : "Not sent yet.";

  return (
    <div className="p-4 space-y-5 max-w-6xl">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => nav(`/quotes/${id}`)} aria-label="Back to the quote"><ArrowLeft className="h-4 w-4" /></Button>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">Room block request</h1>
          <div className="text-xs text-muted-foreground truncate">{q.reference} · {q.title} · {partner} · from v{v.version_no} · {v.pax_count} guests</div>
        </div>
      </div>
      <p className="text-sm text-muted-foreground max-w-3xl">
        What Reservations blocks in Cloudbeds, and the revenue forecast for the TA dashboard. Filled from the accepted quote:
        dorm beds for the full group, privates as they are priced. Add any private room you've noted, then send it.
      </p>

      {stale && (
        <div className="flex items-center gap-3 rounded-md border border-[hsl(var(--st-pending))]/40 bg-[hsl(var(--st-pending))]/5 p-3 text-sm">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[hsl(var(--st-pending))]" />
          <span className="flex-1">A different version was accepted after this was saved. Rebuild the rooms from v{v.version_no}?</span>
          <Button size="sm" variant="outline" onClick={() => setRows(buildRows(v))}>Rebuild</Button>
        </div>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Room blocking</h2>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm" className="h-7 text-xs gap-1 text-muted-foreground"><RotateCcw className="h-3 w-3" /> Rebuild from the quote</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Rebuild the rooms?</AlertDialogTitle>
                <AlertDialogDescription>The rows go back to what the accepted quote says. Rooms you added or changed here are lost (until you save, nothing is changed).</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep my rows</AlertDialogCancel>
                <AlertDialogAction onClick={() => setRows(buildRows(v))}>Rebuild</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        <div className="border rounded-lg overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr className="border-b">
                <th className="text-left font-medium p-2">Hostel</th>
                <th className="text-left font-medium p-2">Room type</th>
                <th className="text-left font-medium p-2 w-24">Beds</th>
                <th className="text-left font-medium p-2 w-44">Rate / night (USD)</th>
                <th className="text-left font-medium p-2 w-36">Check in</th>
                <th className="text-left font-medium p-2 w-36">Check out</th>
                <th className="text-left font-medium p-2">Notes</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-b last:border-0 align-top">
                  <td className="p-1.5"><Input aria-label={`Row ${i + 1} hostel`} className="h-8 text-sm min-w-28" value={r.location} onChange={(e) => setRow(i, { location: e.target.value })} /></td>
                  <td className="p-1.5"><Input aria-label={`Row ${i + 1} room type`} className="h-8 text-sm min-w-28" placeholder="e.g. Twin private" value={r.room} onChange={(e) => setRow(i, { room: e.target.value })} /></td>
                  <td className="p-1.5"><Input aria-label={`Row ${i + 1} beds`} className="h-8 text-sm min-w-20" placeholder="1 room" value={r.beds} onChange={(e) => setRow(i, { beds: e.target.value })} /></td>
                  <td className="p-1.5">
                    <div className="flex gap-1">
                      <Input aria-label={`Row ${i + 1} rate`} className="h-8 text-sm w-20 shrink-0" inputMode="decimal" value={r.rate_usd ?? ""}
                        onChange={(e) => setRow(i, { rate_usd: e.target.value === "" ? null : Number(e.target.value) })} />
                      <Select value={r.basis} onValueChange={(b) => setRow(i, { basis: b as BlockRow["basis"] })}>
                        <SelectTrigger className="h-8 text-xs w-24 shrink-0" aria-label={`Row ${i + 1} rate is per`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="bed">per bed</SelectItem>
                          <SelectItem value="room">per room</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </td>
                  <td className="p-1.5"><Input aria-label={`Row ${i + 1} check in`} type="date" className="h-8 text-sm min-w-36" value={r.check_in ?? ""} onChange={(e) => setRow(i, { check_in: e.target.value || null })} /></td>
                  <td className="p-1.5"><Input aria-label={`Row ${i + 1} check out`} type="date" className="h-8 text-sm min-w-36" value={r.check_out ?? ""} onChange={(e) => setRow(i, { check_out: e.target.value || null })} /></td>
                  <td className="p-1.5"><Input aria-label={`Row ${i + 1} notes`} className="h-8 text-sm min-w-32" value={r.note} onChange={(e) => setRow(i, { note: e.target.value })} /></td>
                  <td className="p-1.5">
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-destructive" aria-label={`Remove row ${i + 1}`}
                      onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={8} className="p-3 text-sm text-muted-foreground">No stays on the accepted quote. Add the rooms by hand.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <Tip label="For a private room you've noted, like a twin for the tour leader. It goes on the request only, not the quote.">
          <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setRows([...rows, blankRow(rows[rows.length - 1]?.location ?? "")])}>
            <Plus className="h-3 w-3" /> Add a room
          </Button>
        </Tip>
      </section>

      <section className="space-y-2">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">RevOB forecast</h2>
        <div className="grid grid-cols-6 gap-2 max-md:grid-cols-3">
          {([
            ["Beds", usd(forecast.beds)], ["F&B", usd(forecast.fnb)], ["Tours + transfers", usd(forecast.tours)],
            ["Bed nights", String(forecast.bed_nights)], ["RevOB", forecast.revob == null ? "n/a" : usd(forecast.revob)], ["Total", usd(forecast.total)],
          ] as const).map(([k, val]) => (
            <div key={k} className="border rounded-md p-2.5">
              <div className="text-[11px] text-muted-foreground">{k}</div>
              <div className="text-base font-semibold tabular-nums">{val}</div>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          From the accepted quote, in USD. RevOB is the total divided by bed nights.
          {forecast.scale !== 1 && " The whole-quote discount is spread across the three lines."}
          {" "}Adel moves these from forecast to actual when the trip is paid.
        </p>

        {untagged.length > 0 && (
          <div className="rounded-md border border-[hsl(var(--st-pending))]/40 p-3 space-y-2">
            <div className="text-sm font-medium flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-[hsl(var(--st-pending))]" />
              {untagged.length === 1 ? "1 custom item needs" : `${untagged.length} custom items need`} a revenue line ({usd(forecast.untagged)} not counted yet)
            </div>
            {untagged.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 min-w-0 truncate">{l.title}</span>
                <Select onValueChange={(t) => pickTag(l.id, t as RevenueLine)}>
                  <SelectTrigger className="h-8 w-44 text-xs" aria-label={`Revenue line for ${l.title}`}><SelectValue placeholder="Pick a revenue line" /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(REVENUE_LABEL) as RevenueLine[]).map((k) => <SelectItem key={k} value={k}>{REVENUE_LABEL[k]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ))}
            <p className="text-[11px] text-muted-foreground">Saved on the quote item too, so the quote's totals pick it up.</p>
          </div>
        )}
        {breakfast.length > 0 && (
          <p className="text-[11px] text-muted-foreground">
            Breakfast sits inside the bed rate for {breakfast.map((b) => `${b.title} (${b.location})`).join(", ")}, so it counts as Beds.
            Add breakfast as its own line on the quote to count it as F&B.
          </p>
        )}
      </section>

      <section className="space-y-1 max-w-3xl">
        <Label htmlFor="rb-notes" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Notes for Reservations</Label>
        <Textarea id="rb-notes" rows={3} className="text-sm" value={notes} onChange={(e) => setNotes(e.target.value)}
          placeholder="Anything Adel should know, e.g. hold the twin for the tour leader" />
      </section>

      <section className="space-y-2 max-w-3xl">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Send</h2>
        <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
          <div className="space-y-1">
            <Label htmlFor="rb-to" className="text-xs">To</Label>
            <Input id="rb-to" className="h-8 text-sm" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Reservations email" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="rb-cc" className="text-xs">CC</Label>
            <Input id="rb-cc" className="h-8 text-sm" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Separate addresses with commas" />
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">{sentLine} Replies come back to whoever is signed in.</p>
        <div className="flex gap-2">
          <Button variant="outline" className="gap-1.5" disabled={!!busy} onClick={() => save()}><Save className="h-4 w-4" /> Save</Button>
          <Tip label="Saves, then emails the rooms and the forecast. Sending again sends the latest version, marked as an update.">
            <Button className="gap-1.5" disabled={!!busy} onClick={send}>
              <Send className="h-4 w-4" /> {busy === "send" ? "Sending…" : saved?.sent_at ? "Send the update" : "Send to Reservations"}
            </Button>
          </Tip>
        </div>
      </section>
    </div>
  );
}
