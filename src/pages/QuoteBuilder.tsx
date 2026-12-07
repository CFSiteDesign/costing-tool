import { useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/contexts/AuthContext";
import { computeTotals, lineTotal, REVENUE_LABEL, type PricedLine, type RevenueLine } from "@/pricing/engine";
import { usd, shortTime, timeAgo } from "@/lib/format";
import type { Location, Product, QuoteLine, RoomType, SeasonTier } from "@/lib/types";
import { CATEGORY_LABELS } from "@/lib/types";
import { clashes, timeSpan } from "@/lib/clash";
import { InlineText } from "@/components/app/InlineCell";
import { NoteArea } from "@/components/app/NoteArea";
import { Tip } from "@/components/app/Tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Plus, Trash2, Percent, Copy, ExternalLink, FileText, GripVertical, Clock, CopyPlus, LogOut, AlertTriangle, Sparkles, ClipboardList, Check, BedDouble, Users, FileSpreadsheet } from "lucide-react";
import { appUrl } from "@/lib/paths";
import { invokeErrorMessage } from "@/lib/aiErrors";

type Day = { id: string; day_no: number; date: string | null; location_id: string | null; notes: string | null };
type Version = { id: string; version_no: number; created_at: string; total_usd: number; per_person_usd: number; share_slug: string; sent_at: string | null };

/** 'YYYY-MM-DD' + n days, in local time (no UTC drift at midnight). */
const addDays = (iso: string, n: number) => {
  const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
/** ISO weekday 1=Mon..7=Sun for a 'YYYY-MM-DD' date. */
const isoWeekday = (iso: string) => ((new Date(iso + "T00:00:00").getDay() + 6) % 7) + 1;

/** Client wording: low / mid / high (our enum is lean / mid / high). */
const SEASON_LABEL: Record<string, string> = { lean: "Low", mid: "Mid", high: "High" };

const DEFAULT_TERMS = `Prices are quoted in USD and held for 14 days from the date of this agreement. A revised version will be issued for any change of dates, party size, or itinerary. Payment terms and cancellation policy to be confirmed at booking.`;

const asPriced = (l: QuoteLine): PricedLine => ({
  kind: l.kind, qty: Number(l.qty), unit_price_usd: Number(l.unit_price_usd),
  per_person: l.per_person, pax: l.pax, discount_pct: l.discount_pct == null ? null : Number(l.discount_pct),
  discount_amount_usd: l.discount_amount_usd == null ? null : Number(l.discount_amount_usd),
  is_comp: l.is_comp, room_type_id: l.room_type_id, revenue_line: l.revenue_line ?? null,
});

/** Statuses that come after the partner said yes: all of them need the accepted version (B2B process, Dec 2026). */
const OPEN_STATUSES = ["accepted", "confirmed", "paid"];
const STATUS_LABEL: Record<string, string> = { draft: "Draft", sent: "Sent", accepted: "Accepted", confirmed: "Confirmed", paid: "Paid", cancelled: "Cancelled" };

export default function QuoteBuilder() {
  const { id } = useParams<{ id: string }>();
  const auth = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [addOpen, setAddOpen] = useState<null | "accommodation" | "experience" | "transport" | "custom">(null);
  const [addDayId, setAddDayId] = useState<string | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const { data: quote } = useQuery({
    queryKey: ["quote", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("quotes")
        .select("*, customers(*)").eq("id", id!).single();
      if (error) throw error;
      return data;
    },
  });
  // the fuller booking request (Oct 2026) stays reachable for the quotes that already have one
  const { data: hasBookingRequest } = useQuery({
    queryKey: ["quote-booking-exists", id],
    queryFn: async () => {
      const { count } = await supabase.from("booking_requests").select("id", { count: "exact", head: true }).eq("quote_id", id!);
      return (count ?? 0) > 0;
    },
  });
  const { data: statusLog } = useQuery({
    queryKey: ["quote-status-log", id],
    queryFn: async () => {
      const { data } = await supabase.from("quote_status_events").select("to_status, changed_at, changed_by")
        .eq("quote_id", id!).order("changed_at", { ascending: false }).limit(4);
      const ids = [...new Set((data ?? []).map((e) => e.changed_by).filter(Boolean))] as string[];
      const { data: people } = ids.length ? await supabase.from("profiles").select("id, full_name").in("id", ids) : { data: [] };
      const name = (uid: string | null) => people?.find((p) => p.id === uid)?.full_name ?? "someone";
      return (data ?? []).map((e) => `${STATUS_LABEL[e.to_status] ?? e.to_status} ${new Date(e.changed_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} by ${name(e.changed_by)}`);
    },
  });
  const { data: days } = useQuery({
    queryKey: ["quote-days", id],
    queryFn: async () => {
      const { data } = await supabase.from("quote_days").select("*").eq("quote_id", id!).order("day_no");
      return (data ?? []) as Day[];
    },
  });
  const { data: lines } = useQuery({
    queryKey: ["quote-lines", id],
    queryFn: async () => {
      const { data } = await supabase.from("quote_lines").select("*").eq("quote_id", id!).order("sort_order").order("created_at");
      return (data ?? []) as QuoteLine[];
    },
  });
  const { data: roomTypes } = useQuery({
    queryKey: ["room-types"],
    queryFn: async () => (await supabase.from("room_types").select("*").order("sort_order")).data as RoomType[],
  });
  const { data: versions } = useQuery({
    queryKey: ["quote-versions", id],
    queryFn: async () => {
      const { data } = await supabase.from("quote_versions")
        .select("id, version_no, created_at, total_usd, per_person_usd, share_slug, sent_at")
        .eq("quote_id", id!).order("version_no", { ascending: false });
      return (data ?? []) as Version[];
    },
  });
  const sourceIds = useMemo(
    () => [...new Set((lines ?? []).map((l) => l.source_product_id).filter(Boolean))] as string[],
    [lines],
  );
  const { data: capacity } = useQuery({
    queryKey: ["capacity", sourceIds],
    enabled: sourceIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from("products")
        .select("id, min_guests, max_guests_per_day").in("id", sourceIds);
      return Object.fromEntries((data ?? []).map((p) => [p.id, p])) as
        Record<string, { min_guests: number | null; max_guests_per_day: number | null }>;
    },
  });
  /** Warning only — the brief and the client both say never block. */
  const capacityIssue = (l: QuoteLine): string | null => {
    const c = l.source_product_id ? capacity?.[l.source_product_id] : null;
    if (!c) return null;
    const pax = l.pax ?? quote?.pax_count ?? 1;
    if (c.max_guests_per_day && pax > c.max_guests_per_day) return `over capacity — max ${c.max_guests_per_day}`;
    if (c.min_guests && pax < c.min_guests) return `below minimum — min ${c.min_guests}`;
    return null;
  };

  const { data: rateMeta } = useQuery({
    queryKey: ["rate-meta"],
    queryFn: async () => {
      const { data } = await supabase.from("rate_sync_runs")
        .select("finished_at, status, source").in("status", ["success", "partial"])
        .order("finished_at", { ascending: false }).limit(1).maybeSingle();
      return data;
    },
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["quote-lines", id] });
    qc.invalidateQueries({ queryKey: ["quote-days", id] });
    qc.invalidateQueries({ queryKey: ["quote", id] });
  };

  const patchQuote = async (patch: Record<string, unknown>) => {
    const { error } = await supabase.from("quotes").update(patch).eq("id", id!);
    if (error) toast.error(error.message); else invalidate();
    return !error;
  };

  const patchDay = async (dayId: string, patch: Record<string, unknown>) => {
    const { error } = await supabase.from("quote_days").update(patch).eq("id", dayId);
    if (error) toast.error(error.message); else invalidate();
  };

  /** Draft / Sent / Accepted / Confirmed / Paid / Cancelled. Accepted needs a frozen version: the room block request
   *  is built from it, and Confirmed and Paid come after it. Every change is logged by a database trigger. */
  const setStatus = async (status: string, versionId?: string) => {
    const logChanged = () => qc.invalidateQueries({ queryKey: ["quote-status-log", id] });
    if (status === "accepted") {
      const v = versionId ?? quote?.accepted_version_id ?? versions?.[0]?.id;
      if (!v) { toast.error("Generate an agreement version first, then mark it accepted"); return; }
      await patchQuote({ status, accepted_version_id: v });
      logChanged();
      const n = versions?.find((x) => x.id === v)?.version_no;
      toast.success(`Accepted${n ? `: v${n}` : ""}. Next, send the room block request to Reservations.`,
        { action: { label: "Open it", onClick: () => nav(`/quotes/${id}/rooms`) } });
      return;
    }
    if ((status === "confirmed" || status === "paid") && !quote?.accepted_version_id) {
      toast.error("Mark the version the partner agreed to as accepted first (Versions > Mark accepted)"); return;
    }
    if (!(await patchQuote({ status }))) return;
    logChanged();
    if (status === "paid") {   // drop 4: Adel gets the actual revenue for the TA dashboard, once
      const { data, error } = await supabase.functions.invoke("b2b-confirmed", { body: { action: "paid_send", quote_id: id, auto: true } });
      const msg = error ? await invokeErrorMessage(error) : data?.error;
      if (msg) toast.error(`Marked Paid, but the actual revenue email to Adel didn't send: ${msg}`,
        { action: { label: "Open it", onClick: () => nav(`/quotes/${id}/confirm`) } });
      else toast.success(data?.skipped ? "Paid. Adel already has the actual revenue for this trip." : "Paid. Adel has the actual revenue for the TA dashboard.",
        { action: { label: "Open it", onClick: () => nav(`/quotes/${id}/confirm`) } });
      return;
    }
    if (status === "confirmed") {
      toast.success("Confirmed. Next, the GMs check the itinerary, then the booking form goes to Reservations.",
        { action: { label: "Open it", onClick: () => nav(`/quotes/${id}/confirm`) } });
    }
  };

  const addDay = async () => {
    const last = (days ?? [])[(days ?? []).length - 1];
    const { error } = await supabase.from("quote_days").insert({
      quote_id: id,
      day_no: (days?.length ?? 0) + 1,
      date: last?.date ? addDays(last.date, 1) : null,               // A4: next date
      location_id: last?.location_id ?? auth.currentLocation?.id ?? null,  // A4: same place
    });
    if (error) toast.error(error.message); else invalidate();
  };

  /** Delete a day and everything on it. Later days move up one and their dates shift back a day, so the trip stays continuous. */
  const deleteDay = async (d: Day) => {
    const all = days ?? [];
    const later = all.filter((x) => x.day_no > d.day_no).sort((a, b) => a.day_no - b.day_no);
    const { error: e1 } = await supabase.from("quote_lines").delete().eq("day_id", d.id);
    if (e1) { toast.error(e1.message); return; }
    const { error: e2 } = await supabase.from("quote_days").delete().eq("id", d.id);
    if (e2) { toast.error(e2.message); invalidate(); return; }
    for (const x of later) {   // ascending, so (quote_id, day_no) never collides on the way up
      const { error } = await supabase.from("quote_days").update({ day_no: x.day_no - 1, date: x.date ? addDays(x.date, -1) : null }).eq("id", x.id);
      if (error) { toast.error(error.message); break; }
    }
    invalidate();
    toast.success(later.length ? `Day ${d.day_no} deleted. Days ${d.day_no + 1} to ${all.length} moved up a day.` : `Day ${d.day_no} deleted.`);
  };

  /** A2: copy ONLY the stay + breakfast onto the next day (creating it if needed). */
  const copyDay = async (d: Day) => {
    const src = linesFor(d.id).filter((l) => l.kind === "accommodation" || l.kind === "breakfast");
    if (src.length === 0) { toast.error("Nothing to copy — this day has no stay"); return; }
    let next = (days ?? []).find((x) => x.day_no === d.day_no + 1);
    if (!next) {
      const { data, error } = await supabase.from("quote_days").insert({
        quote_id: id, day_no: d.day_no + 1,
        date: d.date ? addDays(d.date, 1) : null, location_id: d.location_id,
      }).select("*").single();
      if (error) { toast.error(error.message); return; }
      next = data as Day;
    } else if (linesFor(next.id).some((l) => l.kind === "accommodation")) {
      toast.error(`Day ${next.day_no} already has a stay (one per day)`); return;
    }
    const rows = src.map((l) => {
      const { id: _id, created_at: _c, ...rest } = l as QuoteLine & Record<string, unknown>;
      return { ...rest, day_id: next!.id };
    });
    const { error } = await supabase.from("quote_lines").insert(rows);
    if (error) toast.error(error.message);
    else { invalidate(); toast.success(`Stay and breakfast copied to day ${next.day_no}`); }
  };

  const patchLine = async (lineId: string, patch: Partial<QuoteLine>, isAdjustment = false) => {
    const current = (lines ?? []).find((l) => l.id === lineId);
    if (!current) return;
    const merged = { ...current, ...patch };
    const total = lineTotal(asPriced(merged as QuoteLine), quote?.pax_count ?? 1);
    const extra: Record<string, unknown> = { line_total_usd: total };
    if (isAdjustment) {
      const { data: me } = await supabase.auth.getUser();
      extra.adjusted_by = me.user?.id;
      extra.adjusted_at = new Date().toISOString();
    }
    const { error } = await supabase.from("quote_lines").update({ ...patch, ...extra }).eq("id", lineId);
    if (error) toast.error(error.message); else invalidate();
  };

  const removeLine = async (lineId: string) => {
    const { error } = await supabase.from("quote_lines").delete().eq("id", lineId);
    if (error) toast.error(error.message); else invalidate();
  };

  /** Drop `dragId` onto `targetId`: renumber that day's lines and persist. */
  const reorder = async (targetId: string) => {
    const src = dragId;
    setDragId(null); setOverId(null);
    if (!src || src === targetId || !lines) return;
    const dragged = lines.find((l) => l.id === src);
    const target = lines.find((l) => l.id === targetId);
    if (!dragged || !target || dragged.day_id !== target.day_id) return;

    const group = lines.filter((l) => l.day_id === dragged.day_id);
    const without = group.filter((l) => l.id !== src);
    const at = without.findIndex((l) => l.id === targetId);
    without.splice(at, 0, dragged);

    qc.setQueryData(["quote-lines", id], (prev: QuoteLine[] | undefined) => {
      if (!prev) return prev;
      const order = new Map(without.map((l, i) => [l.id, i]));
      return [...prev].map((l) => (order.has(l.id) ? { ...l, sort_order: order.get(l.id)! } : l))
        .sort((a, b) => (a.sort_order - b.sort_order) || a.created_at.localeCompare(b.created_at));
    });

    for (let i = 0; i < without.length; i++) {
      if (without[i].sort_order !== i) {
        await supabase.from("quote_lines").update({ sort_order: i }).eq("id", without[i].id);
      }
    }
    invalidate();
  };

  const generate = useMutation({
    mutationFn: async () => {
      const { data: q } = await supabase.from("quotes").select("terms_block").eq("id", id!).single();
      const { data, error } = await supabase.rpc("generate_quote_version", { p_quote_id: id, p_terms: q?.terms_block ?? null });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quote-versions", id] });
      qc.invalidateQueries({ queryKey: ["quotes"] });
      setVersionsOpen(true);
      toast.success("Version frozen — prices are locked to this agreement");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const totals = useMemo(
    () => computeTotals((lines ?? []).map(asPriced), quote?.pax_count ?? 1),
    [lines, quote?.pax_count],
  );

  if (!quote) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;

  // quote-level discount sits on top of any line-level ones (mirrors generate_quote_version)
  const afterLines = totals.total;
  const grandTotal = Math.max(0,
    Math.round((afterLines * (1 - (Number(quote.discount_pct) || 0) / 100)
      - (Number(quote.discount_amount_usd) || 0)) * 100) / 100);
  const quoteDiscount = Math.round((afterLines - grandTotal) * 100) / 100;
  const totalSaved = Math.round((totals.subtotal - grandTotal) * 100) / 100;

  const roomName = (rid: string) => roomTypes?.find((r) => r.id === rid)?.name ?? "Room";
  const rateStale = rateMeta?.finished_at
    ? Date.now() - new Date(rateMeta.finished_at).getTime() > 36 * 3600e3 : true;
  const usingSampleRates = rateMeta?.source === "sample_seed";

  const linesFor = (dayId: string | null) =>
    (lines ?? []).filter((l) => l.day_id === dayId);

  const LineRow = ({ l }: { l: QuoteLine }) => (
    <div
      draggable
      onDragStart={() => setDragId(l.id)}
      onDragEnd={() => { setDragId(null); setOverId(null); }}
      onDragOver={(e) => { e.preventDefault(); if (overId !== l.id) setOverId(l.id); }}
      onDrop={(e) => { e.preventDefault(); reorder(l.id); }}
      className={cn(
        "flex items-center gap-2 py-1.5 pl-1 pr-1 rounded hover:bg-secondary/50 group text-sm transition-colors",
        dragId === l.id && "opacity-40",
        overId === l.id && dragId && dragId !== l.id && "border-t-2 border-accent",
      )}
    >
      <Tip label="Drag to reorder within this day"><GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground/40 group-hover:text-muted-foreground cursor-grab active:cursor-grabbing" /></Tip>
      <span className="w-14 shrink-0 text-[11px] uppercase tracking-wide text-muted-foreground">{l.kind === "accommodation" ? "stay" : l.kind}</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-1 font-medium">
          <InlineText value={l.title} className="font-medium px-0.5"
            onCommit={(v) => { if (!v.trim()) return; patchLine(l.id, { title: v.trim() }); }} />
          {capacityIssue(l) && (
            <Tip label="This experience's capacity doesn't fit the group size. A warning only — a big group may split across two departures, or you can change the line's pax.">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[hsl(var(--st-pending))] whitespace-nowrap cursor-help">
                <AlertTriangle className="h-3 w-3" /> {capacityIssue(l)}
              </span>
            </Tip>
          )}
          {l.room_type_id && !l.title.includes(roomName(l.room_type_id)) && (
            <span className="text-muted-foreground font-normal text-xs whitespace-nowrap">
              {roomName(l.room_type_id)}{l.season ? ` · ${SEASON_LABEL[l.season] ?? l.season} season` : ""}
            </span>
          )}
        </div>
        <InlineText value={l.description ?? ""} placeholder="add client-facing description…"
          className="text-xs text-muted-foreground px-0.5"
          onCommit={(v) => patchLine(l.id, { description: v.trim() || null })} />
        <NoteArea value={l.notes} placeholder="add a note for the client…" label={`Note for ${l.title}`}
          className="text-xs italic text-foreground/80"
          onCommit={(v) => patchLine(l.id, { notes: v || null })} />
        <div className="text-[11px] text-muted-foreground px-0.5 flex items-center gap-1.5">
          <Popover>
            <PopoverTrigger asChild>
              <button title="Set a start and finish time — internal only, never shown on the client quote" className="inline-flex items-center gap-1 rounded px-1 -ml-1 hover:bg-secondary hover:text-foreground">
                <Clock className="h-3 w-3" />
                {l.starts_at
                  ? `${shortTime(l.starts_at)}${l.ends_at ? `–${shortTime(l.ends_at)}` : ""}`
                  : <span className="italic">add time</span>}
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-56 space-y-2" align="start">
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs">Start</Label>
                  <Input type="time" className="h-8" defaultValue={l.starts_at?.slice(0, 5) ?? ""}
                    onBlur={(e) => patchLine(l.id, { starts_at: e.target.value || null })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Finish</Label>
                  <Input type="time" className="h-8" defaultValue={l.ends_at?.slice(0, 5) ?? ""}
                    onBlur={(e) => patchLine(l.id, { ends_at: e.target.value || null })} />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">Internal only — timings are not shown on the client quote.</p>
            </PopoverContent>
          </Popover>
          {l.kind === "custom" && (
            <Select value={l.revenue_line ?? ""} onValueChange={(v) => patchLine(l.id, { revenue_line: v as RevenueLine })}>
              <SelectTrigger aria-label={`Revenue line for ${l.title}`}
                className={cn("h-5 w-auto gap-1 border-0 bg-transparent px-1 text-[11px] shadow-none hover:bg-secondary focus:ring-0",
                  !l.revenue_line && "text-[hsl(var(--st-pending))]")}>
                <SelectValue placeholder="pick a revenue line" />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(REVENUE_LABEL) as RevenueLine[]).map((k) => <SelectItem key={k} value={k} className="text-xs">{REVENUE_LABEL[k]}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {l.is_comp && <span className="text-[hsl(var(--st-active))]">comped</span>}
          {!l.is_comp && l.discount_pct ? <span>−{l.discount_pct}%</span> : null}
          {!l.is_comp && l.discount_amount_usd ? <span>−${l.discount_amount_usd}</span> : null}
        </div>
      </div>
      <div className="w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {l.kind === "accommodation" || l.kind === "breakfast"
          ? (Number(l.qty) > 1 ? `${l.qty} nights` : "1 night")   // A1: day = night, no editing
          : <InlineText numeric value={String(l.qty)} onCommit={(v) => {
              const n = Number(v); if (!isFinite(n) || n <= 0) return toast.error("Qty must be > 0");
              patchLine(l.id, { qty: n });
            }} />}
      </div>
      <span className="text-muted-foreground text-xs shrink-0">×</span>
      <div className="w-20 shrink-0">
        <InlineText numeric value={String(l.unit_price_usd)} onCommit={(v) => {
          const n = Number(v); if (!isFinite(n)) return toast.error("Price must be a number");
          patchLine(l.id, { unit_price_usd: n }, true);
        }} />
      </div>
      <span className="w-20 text-right tabular-nums shrink-0 font-medium">{usd(lineTotal(asPriced(l), quote.pax_count))}</span>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" title="Discount or comp this line — logged against your name" className="h-7 w-7 opacity-0 group-hover:opacity-100"><Percent className="h-3.5 w-3.5" /></Button>
        </PopoverTrigger>
        <PopoverContent className="w-56 space-y-2" align="end">
          <div className="space-y-1">
            <Label className="text-xs">Discount %</Label>
            <Input className="h-8" inputMode="decimal" defaultValue={l.discount_pct ?? ""} onBlur={(e) =>
              patchLine(l.id, { discount_pct: e.target.value === "" ? null : Number(e.target.value) }, true)} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Discount $ (after %)</Label>
            <Input className="h-8" inputMode="decimal" defaultValue={l.discount_amount_usd ?? ""} onBlur={(e) =>
              patchLine(l.id, { discount_amount_usd: e.target.value === "" ? null : Number(e.target.value) }, true)} />
          </div>
          <div className="flex items-center justify-between">
            <Label className="text-xs">Comp this line</Label>
            <Switch checked={l.is_comp} onCheckedChange={(v) => patchLine(l.id, { is_comp: v }, true)} />
          </div>
          <p className="text-[11px] text-muted-foreground">Logged against your name.</p>
        </PopoverContent>
      </Popover>
      <Button variant="ghost" size="icon" title="Remove this line" className="h-7 w-7 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive"
        onClick={() => removeLine(l.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
    </div>
  );

  const AddButtons = ({ dayId }: { dayId: string | null }) => {
    const hasStay = dayId != null && linesFor(dayId).some((l) => l.kind === "accommodation");
    return (
      <div className="flex gap-1.5 flex-wrap pt-1">
        {(["accommodation", "experience", "transport", "custom"] as const).map((k) => (
          <Button key={k} variant="outline" size="sm" className="h-7 text-xs gap-1"
            disabled={k === "accommodation" && hasStay}
            title={k === "accommodation" && hasStay ? "One stay per day — a day is a night"
              : k === "accommodation" ? "Add this night's bed: hostel, room type and season — the rate fills in from Hayley's sheet"
              : k === "experience" ? "Add a tour or event. The list is filtered to what runs at this hostel on this day"
              : k === "transport" ? "Add a transfer — picked from its departure time slots"
              : "Anything not in the database: extra meals, F&B packages, a one-off"}
            onClick={() => { setAddDayId(dayId); setAddOpen(k); }}>
            <Plus className="h-3 w-3" /> {k === "accommodation" ? "Stay" : k[0].toUpperCase() + k.slice(1)}
          </Button>
        ))}
      </div>
    );
  };

  return (
    <div className="p-4 grid grid-cols-[1fr_320px] gap-4 max-xl:grid-cols-1 items-start">
      <div className="space-y-4 min-w-0">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground tabular-nums">{quote.reference}</div>
            <div className="w-[28rem] max-w-full">
              <InlineText value={quote.title} className="text-xl font-semibold px-0"
                onCommit={(v) => patchQuote({ title: v || "Untitled trip" })} />
            </div>
            <div className="text-sm text-muted-foreground">
              {quote.customers ? `${quote.customers.contact_name}${quote.customers.company_name ? ` · ${quote.customers.company_name}` : ""}` : "No customer"}
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap justify-end">
            <Tip label={statusLog?.length
              ? `History: ${statusLog.join(" · ")}`
              : "Accepted needs a frozen version: the room block request for Reservations is built from it. Confirmed and Paid come after."}>
              <div>
                <Select value={quote.status} onValueChange={(v) => setStatus(v)}>
                  <SelectTrigger className="h-8 w-32 text-xs" aria-label="Quote status"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">Draft</SelectItem>
                    <SelectItem value="sent">Sent</SelectItem>
                    <SelectItem value="accepted">Accepted</SelectItem>
                    <SelectItem value="confirmed">Confirmed</SelectItem>
                    <SelectItem value="paid">Paid</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </Tip>
            <Tip label={OPEN_STATUSES.includes(quote.status) ? "The rooms for Reservations to block, plus the revenue forecast. Built from the accepted version." : "Mark the quote Accepted first."}>
              <span>
                <Button variant="outline" size="sm" className="gap-1.5" disabled={!OPEN_STATUSES.includes(quote.status)}
                  onClick={() => nav(`/quotes/${id}/rooms`)}>
                  <BedDouble className="h-3.5 w-3.5" /> Room block
                </Button>
              </span>
            </Tip>
            <Tip label={OPEN_STATUSES.includes(quote.status) ? "The partner's final numbers form: guest list, rooming, extras. Goes to the partner 37 days before departure." : "Mark the quote Accepted first."}>
              <span>
                <Button variant="outline" size="sm" className="gap-1.5" disabled={!OPEN_STATUSES.includes(quote.status)}
                  onClick={() => nav(`/quotes/${id}/numbers`)}>
                  <Users className="h-3.5 w-3.5" /> Final numbers
                </Button>
              </span>
            </Tip>
            <Tip label={OPEN_STATUSES.includes(quote.status) ? "At Confirmed: the GMs check the itinerary, then the booking form goes to Reservations. At Paid: Adel gets the actual revenue." : "Mark the quote Accepted first."}>
              <span>
                <Button variant="outline" size="sm" className="gap-1.5" disabled={!OPEN_STATUSES.includes(quote.status)}
                  onClick={() => nav(`/quotes/${id}/confirm`)}>
                  <FileSpreadsheet className="h-3.5 w-3.5" /> Booking form
                </Button>
              </span>
            </Tip>
            {hasBookingRequest && (
              <Tip label="The booking request made for this quote before the room block request replaced it.">
                <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" onClick={() => nav(`/quotes/${id}/booking`)}>
                  <ClipboardList className="h-3.5 w-3.5" /> Booking request
                </Button>
              </Tip>
            )}
            <div className="flex items-center gap-1.5 text-sm">
              <Tip label="Travellers on this quote — every per-person price multiplies by this number.">
                <Label className="text-muted-foreground cursor-help underline decoration-dotted underline-offset-4 decoration-muted-foreground/50">Pax</Label>
              </Tip>
              <div className="w-16">
                <InlineText numeric value={String(quote.pax_count)} onCommit={(v) => {
                  const n = Number(v); if (!isFinite(n) || n < 1) return toast.error("Pax must be ≥ 1");
                  patchQuote({ pax_count: n });
                }} />
              </div>
            </div>
            <Tip label="Frozen agreement versions. Each one keeps the prices from the moment it was generated — later edits never change a sent quote.">
              <Button variant="outline" size="sm" onClick={() => setVersionsOpen(true)} className="gap-1.5">
                <FileText className="h-3.5 w-3.5" /> Versions ({versions?.length ?? 0})
              </Button>
            </Tip>
            <Tip label="The client-facing day by day itinerary. Claude writes it from this quote, you edit it, then share the link or print the PDF.">
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => nav(`/quotes/${id}/itinerary`)}>
                <Sparkles className="h-3.5 w-3.5" /> Detailed itinerary
              </Button>
            </Tip>
            <Tip label="Everything is already saved as you go. This just takes you back to the list.">
              <Button variant="outline" size="sm" className="gap-1.5"
                onClick={() => { toast.success("Saved as draft"); nav("/quotes"); }}>
                <LogOut className="h-3.5 w-3.5" /> Save &amp; exit
              </Button>
            </Tip>
          </div>
        </div>

        {(usingSampleRates || rateStale) && (
          <div className="rounded-md border border-[hsl(var(--st-pending))]/40 bg-[hsl(var(--st-pending))]/10 px-3 py-2 text-sm">
            {usingSampleRates
              ? <><span className="font-medium">Sample accommodation rates.</span> Real rates arrive with the 2027 RATE OFFER TA sync — don’t send agreements built on these stays.</>
              : <><span className="font-medium">Rates may be stale</span> — last successful sync {timeAgo(rateMeta?.finished_at ?? null)}.</>}
          </div>
        )}

        {(() => {
          const n = (lines ?? []).filter((l) => capacityIssue(l)?.startsWith("over")).length;
          return n > 0 ? (
            <div className="rounded-md border border-[hsl(var(--st-pending))]/40 bg-[hsl(var(--st-pending))]/10 px-3 py-2 text-sm flex gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-[hsl(var(--st-pending))]" />
              <span><span className="font-medium">{n} experience{n === 1 ? "" : "s"} over capacity for {quote.pax_count} pax.</span> A group this size may need to split across departures. Warning only — nothing is blocked.</span>
            </div>
          ) : null;
        })()}

        <div className="border rounded-lg p-3 space-y-1">
          <div className="flex items-baseline justify-between gap-2 flex-wrap">
            <div className="font-medium text-[15px]">Booking notes</div>
            <span className="text-[11px] text-muted-foreground">Top of the client quote. Only shown when filled in.</span>
          </div>
          <NoteArea value={quote.booking_notes} label="Booking notes"
            placeholder="e.g. 1 x vegan guest. Please flag activities that include lunch."
            onCommit={(v) => patchQuote({ booking_notes: v || null })} />
        </div>

        {(days ?? []).map((d, i) => {
          const hasStay = linesFor(d.id).some((l) => l.kind === "accommodation");
          const isLast = i === (days ?? []).length - 1;
          return (
          <div key={d.id} className="border rounded-lg p-3 space-y-1">
            <div className="flex items-center justify-between">
              <div className="font-medium text-[15px]">Day {d.day_no}
                <span className="text-muted-foreground font-normal text-sm">
                  {" · "}{auth.allLocations.find((l) => l.id === d.location_id)?.name ?? "no location"}
                  {d.date ? ` · ${d.date}` : ""}
                </span>
                {!hasStay && !isLast && (days ?? []).length > 1 && (
                  <Tip label="Every day is a night. This day has no stay — add one, or copy from the day before.">
                    <span className="ml-2 inline-flex items-center gap-1 text-[11px] font-medium text-[hsl(var(--st-pending))]">
                      <AlertTriangle className="h-3 w-3" /> no stay
                    </span>
                  </Tip>
                )}
              </div>
              <div className="flex items-center gap-2">
                {hasStay && (
                  <Tip label="Copies only the stay and breakfast onto the next day (date +1, same location). Experiences and transport are not copied.">
                    <Button variant="ghost" size="sm" className="h-7 text-xs gap-1 text-muted-foreground" onClick={() => copyDay(d)}>
                      <CopyPlus className="h-3.5 w-3.5" /> Copy stay and breakfast to next day
                    </Button>
                  </Tip>
                )}
                <Input type="date" title="The date sets which weekday the experience picker opens on" className="h-7 w-36 text-xs" defaultValue={d.date ?? ""} onBlur={async (e) => {
                  await supabase.from("quote_days").update({ date: e.target.value || null }).eq("id", d.id); invalidate();
                }} />
                <Select value={d.location_id ?? ""} onValueChange={async (v) => {
                  await supabase.from("quote_days").update({ location_id: v }).eq("id", d.id); invalidate();
                }}>
                  <SelectTrigger className="h-7 w-40 text-xs"><SelectValue placeholder="Location" /></SelectTrigger>
                  <SelectContent>
                    {auth.allLocations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <AlertDialog>
                  <Tip label="Delete this day and everything on it. Later days move up a day.">
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" aria-label={`Delete day ${d.day_no}`}><Trash2 className="h-3.5 w-3.5" /></Button>
                    </AlertDialogTrigger>
                  </Tip>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete day {d.day_no}?</AlertDialogTitle>
                      <AlertDialogDescription>
                        {linesFor(d.id).length === 1 ? "The line on it goes too. " : linesFor(d.id).length ? `The ${linesFor(d.id).length} lines on it go too. ` : "Nothing is on it yet. "}
                        {isLast ? "It's the last day, so nothing else moves." : `Days ${d.day_no + 1} to ${(days ?? []).length} move up one and their dates shift back a day, so the trip stays continuous. Check the experiences on those days still run on their new weekday.`}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Keep it</AlertDialogCancel>
                      <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => deleteDay(d)}>Delete day {d.day_no}</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>
            <NoteArea value={d.notes} label={`Note for day ${d.day_no}`}
              placeholder="add a note for this day (shown on the client quote)…"
              className="text-xs text-muted-foreground"
              onCommit={(v) => patchDay(d.id, { notes: v || null })} />
            {linesFor(d.id).map((l) => <LineRow key={l.id} l={l} />)}
            <AddButtons dayId={d.id} />
          </div>
          );
        })}

        <Button variant="outline" onClick={addDay} className="gap-1.5"><Plus className="h-4 w-4" /> Add day</Button>

        {linesFor(null).length > 0 && (
          <div className="border rounded-lg p-3 space-y-1">
            <div className="font-medium text-[15px]">Trip-wide</div>
            {linesFor(null).map((l) => <LineRow key={l.id} l={l} />)}
          </div>
        )}
        {(days ?? []).length === 0 && <AddButtons dayId={null} />}
      </div>

      {/* totals panel */}
      <div className="border rounded-lg p-4 space-y-3 sticky top-4">
        <div className="text-sm font-medium">Totals · {quote.pax_count} pax</div>
        <div className="space-y-1 text-sm">
          {(["beds", "fnb", "tours"] as const).map((k) =>
            totals.byRevenue[k] > 0 && (
              <div key={k} className="flex justify-between text-muted-foreground">
                <span>{REVENUE_LABEL[k]}</span>
                <span className="tabular-nums">{usd(totals.byRevenue[k])}</span>
              </div>
            ))}
          {totals.byRevenue.untagged > 0 && (
            <div className="flex justify-between text-[hsl(var(--st-pending))]">
              <Tip label="Custom items with no revenue line yet. Pick one under each custom item's name.">
                <span className="cursor-help underline decoration-dotted underline-offset-4">Custom, no revenue line</span>
              </Tip>
              <span className="tabular-nums">{usd(totals.byRevenue.untagged)}</span>
            </div>
          )}
          {totals.discountTotal > 0 && (
            <div className="flex justify-between text-[hsl(var(--st-pending))]">
              <span>Discounts & comps</span><span className="tabular-nums">−{usd(totals.discountTotal)}</span>
            </div>
          )}
        </div>
        <div className="border-t pt-2 space-y-2">
          <Popover>
            <PopoverTrigger asChild>
              <button className="w-full flex justify-between text-sm rounded px-1 -mx-1 py-0.5 hover:bg-secondary">
                <span className="text-muted-foreground underline decoration-dotted underline-offset-4">Whole-quote discount</span>
                <span className="tabular-nums">
                  {quoteDiscount > 0 ? `−${usd(quoteDiscount)}` : <span className="text-muted-foreground">add</span>}
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-60 space-y-2" align="end">
              <div className="space-y-1">
                <Label className="text-xs">Discount %</Label>
                <Input className="h-8" inputMode="decimal" defaultValue={quote.discount_pct ?? ""}
                  onBlur={(e) => patchQuote({ discount_pct: e.target.value === "" ? null : Number(e.target.value) })} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Discount $ (after %)</Label>
                <Input className="h-8" inputMode="decimal" defaultValue={quote.discount_amount_usd ?? ""}
                  onBlur={(e) => patchQuote({ discount_amount_usd: e.target.value === "" ? null : Number(e.target.value) })} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Applied to the whole quote after any line discounts. The client agreement shows the total saved.
              </p>
            </PopoverContent>
          </Popover>
        </div>
        <div className="border-t pt-2 space-y-1">
          <div className="flex justify-between font-semibold text-lg">
            <span>Group total</span><span className="tabular-nums">{usd(grandTotal)}</span>
          </div>
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>Per person</span><span className="tabular-nums">{usd(grandTotal / Math.max(quote.pax_count, 1))}</span>
          </div>
          {totalSaved > 0 && (
            <div className="flex justify-between text-sm font-medium text-[hsl(var(--st-active))]">
              <span>Total saved</span><span className="tabular-nums">{usd(totalSaved)}</span>
            </div>
          )}
        </div>
        {Object.keys(totals.byRoomType).length > 0 && (
          <div className="border-t pt-2 space-y-1 text-sm">
            <div className="text-xs text-muted-foreground uppercase tracking-wide">By room type</div>
            {Object.entries(totals.byRoomType).map(([rid, v]) => (
              <div key={rid} className="flex justify-between text-muted-foreground">
                <span>{roomName(rid)}</span><span className="tabular-nums">{usd(v)}</span>
              </div>
            ))}
          </div>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground select-none">Agreement terms</summary>
          <textarea
            className="mt-2 w-full border rounded-md p-2 text-xs min-h-[90px] bg-background"
            defaultValue={quote.terms_block ?? DEFAULT_TERMS}
            onBlur={(e) => patchQuote({ terms_block: e.target.value })}
          />
        </details>
        <Tip label="Freezes every price and description into a numbered version with a share link for the client. Later edits to products never change it — change requests make a new version.">
          <Button className="w-full" disabled={(lines ?? []).length === 0 || generate.isPending}
            onClick={() => generate.mutate()}>
            {generate.isPending ? "Freezing…" : "Generate agreement version"}
          </Button>
        </Tip>
        <p className="text-[11px] text-muted-foreground">
          Freezes every price and description into an immutable version. Later edits to products never re-price it.
        </p>
      </div>

      <AddLineDialog
        kind={addOpen} dayId={addDayId} quoteId={id!} pax={quote.pax_count}
        defaultLocation={(days ?? []).find((d) => d.id === addDayId)?.location_id ?? auth.currentLocation?.id ?? null}
        dayDate={(days ?? []).find((d) => d.id === addDayId)?.date ?? null}
        existing={linesFor(addDayId)}
        onClose={() => setAddOpen(null)} onAdded={invalidate}
        roomTypes={roomTypes ?? []} locations={auth.allLocations}
      />

      <Dialog open={versionsOpen} onOpenChange={setVersionsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Agreement versions</DialogTitle></DialogHeader>
          {(versions ?? []).length === 0 && <p className="text-sm text-muted-foreground">None yet — generate one from the builder.</p>}
          <div className="space-y-2">
            {(versions ?? []).map((v) => {
              const url = appUrl(`/a/${v.share_slug}`);
              return (
                <div key={v.id} className="border rounded-md px-3 py-2 flex items-center justify-between gap-2 text-sm">
                  <div>
                    <div className="font-medium">v{v.version_no} · {usd(v.total_usd)} <span className="text-muted-foreground font-normal">({usd(v.per_person_usd)} pp)</span></div>
                    <div className="text-xs text-muted-foreground">{new Date(v.created_at).toLocaleString()}</div>
                  </div>
                  <div className="flex gap-1">
                    {quote.status === "accepted" && quote.accepted_version_id === v.id
                      ? <span className="h-8 px-2 inline-flex items-center gap-1 text-xs font-medium text-[hsl(var(--st-active))]"><Check className="h-3.5 w-3.5" /> Accepted</span>
                      : <Button variant="outline" size="sm" className="h-8 text-xs" title="The partner accepted this version: marks the quote Accepted and builds the room block request from it"
                          onClick={() => setStatus("accepted", v.id)}>Mark accepted</Button>}
                    <Button variant="outline" size="sm" className="h-8 gap-1" onClick={() => {
                      navigator.clipboard.writeText(url); toast.success("Share link copied");
                    }}><Copy className="h-3.5 w-3.5" /> Link</Button>
                    <a href={url} target="_blank" rel="noreferrer">
                      <Button variant="outline" size="sm" className="h-8"><ExternalLink className="h-3.5 w-3.5" /></Button>
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ── Add-line dialog: pickers per kind ─────────────────────────────── */
function AddLineDialog({
  kind, dayId, quoteId, pax, defaultLocation, dayDate, existing, onClose, onAdded, roomTypes, locations,
}: {
  kind: null | "accommodation" | "experience" | "transport" | "custom";
  dayId: string | null; quoteId: string; pax: number;
  defaultLocation: string | null;
  dayDate: string | null;
  existing: QuoteLine[];   // phase 2: what's already on this day, to block time clashes
  onClose: () => void; onAdded: () => void;
  roomTypes: RoomType[]; locations: Location[];
}) {
  const [locId, setLocId] = useState<string | null>(null);
  const [day, setDay] = useState<number | null>(dayDate ? isoWeekday(dayDate) : null);  // A3
  const [override, setOverride] = useState(false);
  const [search, setSearch] = useState("");
  // accommodation state
  const [roomId, setRoomId] = useState<string | null>(null);
  const [season, setSeason] = useState<SeasonTier>("mid");
  const [breakfast, setBreakfast] = useState(false);
  // custom state
  const [cTitle, setCTitle] = useState("");
  const [cPrice, setCPrice] = useState("");
  const [cPerPerson, setCPerPerson] = useState(true);
  const [cRevenue, setCRevenue] = useState<RevenueLine | "">("");
  type PickerProduct = Product & { transport_details?: { departure_times: string[] } | null };

  const effLoc = locId ?? defaultLocation;

  const { data: products } = useQuery({
    queryKey: ["picker", kind, effLoc, day, override, search],
    enabled: !!kind && (kind === "experience" || kind === "transport") && !!effLoc,
    queryFn: async () => {
      let q = supabase.from("products")
        .select(kind === "transport" ? "*, transport_details(departure_times)" : "*")
        .eq("location_id", effLoc!);
      if (kind === "transport") q = q.eq("category", "transport");
      else q = q.in("category", ["mm_tour", "nightly_event", "third_party_tour", "one_time_event"]);
      if (!override) {
        q = q.neq("status", "paused").eq("active_on_ground", true);
        if (day) q = q.contains("days_of_week", [day]);
      }
      if (search.trim()) q = q.ilike("title", `%${search.trim()}%`);
      const { data } = await q.order("title").limit(60);
      return (data ?? []) as unknown as PickerProduct[];
    },
  });

  const { data: accRate } = useQuery({
    queryKey: ["acc-rate", effLoc, roomId, season],
    enabled: kind === "accommodation" && !!effLoc && !!roomId,
    queryFn: async () => {
      const { data } = await supabase.from("accommodation_rates").select("rate_usd")
        .eq("location_id", effLoc!).eq("room_type_id", roomId!).eq("season", season).maybeSingle();
      return data?.rate_usd != null ? Number(data.rate_usd) : null;
    },
  });
  const { data: bfRate } = useQuery({
    queryKey: ["bf-rate", effLoc],
    enabled: kind === "accommodation" && !!effLoc,
    queryFn: async () => {
      const { data } = await supabase.from("breakfast_rates").select("rate_usd_pp").eq("location_id", effLoc!).maybeSingle();
      return data?.rate_usd_pp != null ? Number(data.rate_usd_pp) : null;
    },
  });

  const insert = async (rows: Record<string, unknown>[]) => {
    const withTotals = rows.map((r) => ({
      ...r,
      quote_id: quoteId,
      day_id: dayId,
      line_total_usd: lineTotal(
        {
          kind: r.kind as PricedLine["kind"], qty: Number(r.qty ?? 1),
          unit_price_usd: Number(r.unit_price_usd ?? 0),
          per_person: (r.per_person as boolean) ?? true, pax: null,
          discount_pct: null, discount_amount_usd: null, is_comp: false,
        },
        pax,
      ),
    }));
    const { error } = await supabase.from("quote_lines").insert(withTotals);
    if (error) { toast.error(error.message); return false; }
    onAdded(); onClose();
    return true;
  };

  const addProduct = async (p: Product, slot?: string) => {
    if (p.rate_usd == null) {
      toast.error(`“${p.title}” has no numeric rate yet — fix it in Experiences first (sheet said: ${p.rate_raw ?? "blank"})`);
      return;
    }
    await insert([{
      kind: kind === "transport" ? "transport" : "experience",
      source_product_id: p.id, title: p.title,
      description: p.brief_description, starts_at: slot ?? p.starts_at, ends_at: slot ? null : p.ends_at,
      duration_minutes: p.duration_minutes, qty: 1, unit_price_usd: p.rate_usd, per_person: true,
    }]);
  };

  const addAccommodation = async () => {
    if (!roomId || accRate == null) { toast.error("Pick a room type with a rate"); return; }
    const n = 1;   // A1: a day is a night
    const room = roomTypes.find((r) => r.id === roomId);
    const rows: Record<string, unknown>[] = [{
      kind: "accommodation",
      title: `${room?.name ?? "Room"} - ${SEASON_LABEL[season] ?? season} season`,
      room_type_id: roomId, season, qty: n, unit_price_usd: accRate, per_person: true,
    }];
    if (breakfast && bfRate != null) {
      rows.push({ kind: "breakfast", title: "Breakfast", qty: n, unit_price_usd: bfRate, per_person: true });
    }
    await insert(rows);
  };

  const addCustom = async () => {
    if (!cTitle.trim()) { toast.error("Description required"); return; }
    const price = Number(cPrice);
    if (!isFinite(price)) { toast.error("Price must be a number"); return; }
    if (!cRevenue) { toast.error("Pick its revenue line: beds, F&B or tours + transfers"); return; }
    await insert([{ kind: "custom", title: cTitle.trim(), qty: 1, unit_price_usd: price, per_person: cPerPerson, revenue_line: cRevenue }]);
  };

  if (!kind) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="capitalize">Add {kind === "accommodation" ? "stay" : kind}</DialogTitle>
        </DialogHeader>

        {(kind === "experience" || kind === "transport") && (
          <div className="space-y-3">
            <div className="flex gap-2 flex-wrap items-center">
              <Select value={effLoc ?? ""} onValueChange={setLocId}>
                <SelectTrigger className="w-44 h-9"><SelectValue placeholder="Location" /></SelectTrigger>
                <SelectContent>{locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}</SelectContent>
              </Select>
              {kind === "experience" && (
                <Select value={day == null ? "any" : String(day)} onValueChange={(v) => setDay(v === "any" ? null : Number(v))}>
                  <SelectTrigger className="w-36 h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any day</SelectItem>
                    {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map((d, i) => <SelectItem key={d} value={String(i + 1)}>Runs {d}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
              <Tip label="Force-add mode: ignores the day and availability filters and includes paused products. Use when you need something the filter hides.">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground ml-auto cursor-help">
                  <Switch checked={override} onCheckedChange={setOverride} />
                  Show everything
                </label>
              </Tip>
            </div>
            <Input placeholder="Search…" className="h-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="max-h-72 overflow-y-auto border rounded-md divide-y">
              {(products ?? []).length === 0 && <div className="p-4 text-sm text-muted-foreground text-center">Nothing matches the filter — try “Show everything”.</div>}
              {(products ?? []).map((p) => {
                const slots = kind === "transport" ? (p.transport_details?.departure_times ?? []) : [];
                if (slots.length > 0) {
                  // A5: transport is picked from its time slots, never free text
                  return (
                    <div key={p.id} className="px-3 py-2 text-sm space-y-1.5">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium truncate">{p.title}</span>
                        <span className="tabular-nums shrink-0">{p.rate_usd != null ? usd(p.rate_usd) : <span className="text-[hsl(var(--st-pending))] text-xs">no rate</span>}</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {slots.map((t) => (
                          <button key={t} onClick={() => addProduct(p, t)} title="Departure time — click to add this transfer at this slot"
                            className="rounded-full border px-2.5 py-0.5 text-xs tabular-nums hover:bg-primary hover:text-primary-foreground hover:border-primary">
                            {shortTime(t)}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                }
                // phase 2: two things can't run at the same time on the same day (Show everything overrides)
                const clash = override ? undefined : existing.find((l) => (l.kind === "experience" || l.kind === "transport") && clashes(l, p));
                return (
                <button key={p.id} className={cn("w-full text-left px-3 py-2 text-sm flex justify-between gap-2", clash ? "opacity-60 cursor-not-allowed" : "hover:bg-secondary")}
                  disabled={!!clash} title={clash ? `Runs at the same time as ${clash.title} (${timeSpan(clash)}). Remove that line first, or use Show everything.` : undefined}
                  onClick={() => addProduct(p)}>
                  <span className="min-w-0">
                    <span className="font-medium block truncate">{p.title}</span>
                    <span className="text-xs text-muted-foreground">
                      {CATEGORY_LABELS[p.category]}
                      {p.starts_at ? ` · ${timeSpan(p)}` : ""}
                      {p.duration_minutes && !p.ends_at ? ` · ${Math.round(p.duration_minutes / 60)}h` : ""}
                      {clash && <span className="text-[hsl(var(--st-remove))]"> · clashes with {clash.title}</span>}
                    </span>
                  </span>
                  <span className="tabular-nums shrink-0 self-center">
                    {p.rate_usd != null ? usd(p.rate_usd) : <span className="text-[hsl(var(--st-pending))] text-xs">no rate</span>}
                  </span>
                </button>
                );
              })}
            </div>
          </div>
        )}

        {kind === "accommodation" && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Location</Label>
                <Select value={effLoc ?? ""} onValueChange={setLocId}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Location" /></SelectTrigger>
                  <SelectContent>{locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Room type</Label>
                <Select value={roomId ?? ""} onValueChange={setRoomId}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Room" /></SelectTrigger>
                  <SelectContent>{roomTypes.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Tip label="Low / mid / high season sets the bed rate. Auto-create trip picks this from the date for you; here you choose."><Label className="cursor-help underline decoration-dotted underline-offset-4 decoration-muted-foreground/50">Season tier</Label></Tip>
                <Select value={season} onValueChange={(v) => setSeason(v as SeasonTier)}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="lean">Low season</SelectItem>
                    <SelectItem value="mid">Mid season</SelectItem>
                    <SelectItem value="high">High season</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex items-center justify-between border rounded-md px-3 py-2">
              <span className="text-sm">
                Rate: <span className="font-medium tabular-nums">{accRate != null ? `${usd(accRate)} pp/night` : "—"}</span>
              </span>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={breakfast} onCheckedChange={setBreakfast} />
                Breakfast {bfRate != null ? `(${usd(bfRate)} pp/night)` : ""}
              </label>
            </div>
            <Button className="w-full" onClick={addAccommodation}>Add stay</Button>
          </div>
        )}

        {kind === "custom" && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Input value={cTitle} onChange={(e) => setCTitle(e.target.value)} placeholder="e.g. Farewell dinner F&B package" />
            </div>
            <div className="flex items-end gap-3">
              <div className="space-y-1.5">
                <Label>Price (USD)</Label>
                <Input className="w-32" inputMode="decimal" value={cPrice} onChange={(e) => setCPrice(e.target.value)} />
              </div>
              <label className="flex items-center gap-2 text-sm pb-2">
                <Switch checked={cPerPerson} onCheckedChange={setCPerPerson} />
                Per person
              </label>
            </div>
            <div className="space-y-1.5">
              <Label>Revenue line</Label>
              <Select value={cRevenue} onValueChange={(v) => setCRevenue(v as RevenueLine)}>
                <SelectTrigger className="w-56" aria-label="Revenue line"><SelectValue placeholder="Pick one" /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(REVENUE_LABEL) as RevenueLine[]).map((k) => <SelectItem key={k} value={k}>{REVENUE_LABEL[k]}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">Where Reservations counts it in the TA dashboard.</p>
            </div>
            <Button className="w-full" onClick={addCustom}>Add line</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
