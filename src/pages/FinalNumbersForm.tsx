import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { asset } from "@/lib/paths";
import { invokeErrorMessage } from "@/lib/aiErrors";
import {
  ageFlag, countWarning, emptyGuest, emptyTrip, longDate, sendProblems, type Guest, type Trip,
} from "@/lib/finalNumbers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, Trash2, Lock, CheckCircle2, AlertTriangle } from "lucide-react";

/**
 * Final numbers form for the partner (B2B process, Hayley, Dec 2026). Public: the private link in the 37-day email is
 * the only key. Everything goes through the final-numbers Edge Function; passport numbers are never sent back here.
 */

interface FormData {
  partner: string; title: string; reference: string; pax: number; departs: string | null; ends: string | null;
  hostels: string[]; airport: boolean; due: string | null; locked: string | null;
  trip: Trip | null; guests: Guest[]; submitted_at: string | null; saved_at: string | null;
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("final-numbers", { body });
  if (error) {
    // a 400 with a list of what's missing comes back as an error; read the list out of it
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.clone === "function") {
      const j = await ctx.clone().json().catch(() => null) as { error?: string; problems?: string[] } | null;
      if (j?.problems) throw Object.assign(new Error(j.error ?? "Some details are still missing."), { problems: j.problems });
      if (j?.error) throw new Error(j.error);
    }
    throw new Error(await invokeErrorMessage(error));
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export default function FinalNumbersForm() {
  const { token } = useParams<{ token: string }>();
  const { data, isLoading, error } = useQuery({
    queryKey: ["final-numbers-form", token],
    queryFn: () => call<FormData>({ action: "form", token }),
    retry: false, refetchOnWindowFocus: false, staleTime: Infinity,
  });

  const [trip, setTrip] = useState<Trip | null>(null);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [busy, setBusy] = useState<null | "save" | "send">(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<string | null>(null);

  useEffect(() => {
    if (!data || trip) return;
    setTrip(data.trip ?? { ...emptyTrip(), travellers: data.pax });
    setGuests(data.guests.length
      ? data.guests.map((g) => ({ ...emptyGuest(g.id), ...g, dob: g.dob ?? null }))
      : Array.from({ length: Math.min(Math.max(data.pax, 1), 30) }, () => emptyGuest()));
    setSavedAt(data.saved_at);
    setSentAt(data.submitted_at);
  }, [data, trip]);

  const flights = !!(data?.airport || trip?.extra_airport);
  const warn = useMemo(() => (trip ? countWarning(trip, guests.filter((g) => g.name || g.passport_no || g.passport_saved)) : null), [trip, guests]);

  if (isLoading) return <Shell><p className="text-muted-foreground text-sm">Loading…</p></Shell>;
  if (error || !data) return <Shell><p className="text-sm">{(error as Error)?.message ?? "This link isn't valid."}</p></Shell>;
  if (!trip) return <Shell><p className="text-muted-foreground text-sm">Loading…</p></Shell>;

  const locked = data.locked;
  const setT = (patch: Partial<Trip>) => setTrip({ ...trip, ...patch });
  const setG = (i: number, patch: Partial<Guest>) => setGuests(guests.map((g, j) => (j === i ? { ...g, ...patch } : g)));

  const save = async (submit: boolean) => {
    const listed = guests.filter((g) => !isEmpty(g));
    if (submit) {
      const p = sendProblems(trip, listed, data.departs);
      setProblems(p);
      if (p.length) { toast.error("A few details are still missing"); return; }
    }
    setBusy(submit ? "send" : "save");
    try {
      const res = await call<{ saved_at: string; submitted_at: string | null; guests: Guest[] }>({ action: "save", token, trip, guests: listed, submit });
      setGuests(res.guests.length ? res.guests.map((g) => ({ ...emptyGuest(g.id), ...g })) : [emptyGuest()]);
      setSavedAt(res.saved_at);
      setSentAt(res.submitted_at);
      setProblems([]);
      toast.success(submit ? "Sent. Thank you!" : "Saved. You can come back to this link any time.");
    } catch (e) {
      const p = (e as { problems?: string[] }).problems;
      if (p) setProblems(p);
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Shell reference={data.reference}>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Final numbers: {data.title}</h1>
        <p className="text-sm text-muted-foreground">
          {data.partner}
          {data.departs && <> · {longDate(data.departs)}{data.ends ? ` to ${longDate(data.ends)}` : ""}</>}
          {data.hostels.length > 0 && <> · {data.hostels.join(", ")}</>}
        </p>
      </div>

      {locked ? (
        <Note icon={<Lock className="h-4 w-4" />}>{locked}</Note>
      ) : sentAt ? (
        <Note icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}>
          Sent on {when(sentAt)}. You can still make changes until we confirm the trip; press Send again when you do.
        </Note>
      ) : (
        <p className="text-sm">
          {data.due ? <>Please send these by <b>{longDate(data.due)}</b>. </> : null}
          You can save and come back to this link any time. Passport details are only seen by our bookings team and are deleted after the trip.
        </p>
      )}

      <fieldset disabled={!!locked || !!busy} className="space-y-6 min-w-0">
        <Section title="The trip">
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Final number of travellers">
              <Input type="number" inputMode="numeric" min={1} max={500} value={trip.travellers ?? ""}
                onChange={(e) => setT({ travellers: e.target.value === "" ? null : Number(e.target.value) })} className="max-w-32" />
            </Field>
          </div>
          <Tick checked={trip.leader_travelling} onChange={(v) => setT({ leader_travelling: v })}>A tour leader is travelling with the group</Tick>
          {trip.leader_travelling && (
            <div className="grid sm:grid-cols-2 gap-4 pl-6">
              <Field label="Tour leader's name"><Input value={trip.leader_name} onChange={(e) => setT({ leader_name: e.target.value })} /></Field>
              <Field label="Contact number"><Input value={trip.leader_phone} onChange={(e) => setT({ leader_phone: e.target.value })} placeholder="With country code" /></Field>
              <Field label="Arrival details" className="sm:col-span-2">
                <Textarea rows={2} value={trip.leader_arrival} onChange={(e) => setT({ leader_arrival: e.target.value })} placeholder="When and how they arrive" />
              </Field>
            </div>
          )}
          <div className="space-y-2">
            <div className="text-sm font-medium">Optional extras</div>
            <Tick checked={trip.extra_airport} onChange={(v) => setT({ extra_airport: v })}>Airport transfers</Tick>
            <Tick checked={trip.extra_private} onChange={(v) => setT({ extra_private: v })}>Private room upgrades (say who on each guest below)</Tick>
            <Input value={trip.extra_other} onChange={(e) => setT({ extra_other: e.target.value })} placeholder="Anything else" />
          </div>
          <Field label="Booking notes">
            <Textarea rows={3} value={trip.notes} onChange={(e) => setT({ notes: e.target.value })} placeholder="Anything else we should know about the group or the booking" />
          </Field>
        </Section>

        <Section title={`Guests (${guests.filter((g) => !isEmpty(g)).length})`}>
          {flights && <p className="text-sm text-muted-foreground">Airport transfers are on this trip, so add flight details where you have them.</p>}
          <div className="space-y-3">
            {guests.map((g, i) => {
              const flag = ageFlag(g.dob, data.departs);
              return (
                <div key={g.id} className="rounded-lg border p-3 sm:p-4 space-y-3 bg-background">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">Guest {i + 1}</span>
                    {flag === "under_18" && <span className="text-xs rounded px-1.5 py-0.5 bg-destructive/10 text-destructive">Under 18 on the first day</span>}
                    {flag === "over_35" && <span className="text-xs rounded px-1.5 py-0.5 bg-amber-100 text-amber-900">Over 35 on the first day</span>}
                    <Button type="button" variant="ghost" size="icon" className="ml-auto h-8 w-8" aria-label={`Remove guest ${i + 1}`}
                      onClick={() => setGuests(guests.length > 1 ? guests.filter((_, j) => j !== i) : [emptyGuest()])}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <Field label="Full name as on passport"><Input value={g.name} onChange={(e) => setG(i, { name: e.target.value })} autoComplete="off" /></Field>
                    <Field label="Nationality"><Input value={g.nationality} onChange={(e) => setG(i, { nationality: e.target.value })} autoComplete="off" /></Field>
                    <Field label="Date of birth"><Input type="date" value={g.dob ?? ""} onChange={(e) => setG(i, { dob: e.target.value || null })} /></Field>
                    <Field label="Passport number">
                      <Input value={g.passport_no} onChange={(e) => setG(i, { passport_no: e.target.value })} autoComplete="off"
                        placeholder={g.passport_saved ? `Saved, ends ${g.passport_saved}. Type to replace` : ""} />
                    </Field>
                    <Field label="Email or WhatsApp"><Input value={g.contact} onChange={(e) => setG(i, { contact: e.target.value })} autoComplete="off" /></Field>
                    <Field label="Room">
                      <Select value={g.room} onValueChange={(v) => setG(i, { room: v as Guest["room"] })}>
                        <SelectTrigger aria-label={`Guest ${i + 1} room`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="dorm">Dorm (standard)</SelectItem>
                          <SelectItem value="private">Private room upgrade request</SelectItem>
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Sharing with" className="sm:col-span-2 lg:col-span-1">
                      <Input value={g.share_with} onChange={(e) => setG(i, { share_with: e.target.value })} placeholder="If known or requested" />
                    </Field>
                    <Field label="Notes" className="sm:col-span-2">
                      <Input value={g.notes} onChange={(e) => setG(i, { notes: e.target.value })} placeholder="Dietary needs or anything else we should know" />
                    </Field>
                    {flights && <>
                      <Field label="Arrival flight"><Input value={g.flight_in} onChange={(e) => setG(i, { flight_in: e.target.value })} placeholder="e.g. VN123, 18 Jan, lands 14:05" /></Field>
                      <Field label="Departure flight"><Input value={g.flight_out} onChange={(e) => setG(i, { flight_out: e.target.value })} placeholder="e.g. VN124, 27 Jan, 10:30" /></Field>
                    </>}
                  </div>
                </div>
              );
            })}
          </div>
          <Button type="button" variant="outline" className="gap-1.5" onClick={() => setGuests([...guests, emptyGuest()])}>
            <Plus className="h-4 w-4" /> Add a guest
          </Button>
        </Section>

        <Section title="Before you send">
          <Tick checked={trip.all_adults} onChange={(v) => setT({ all_adults: v })}>Every guest is 18 or over on the first day of the trip</Tick>
          {warn && <p className="text-sm text-amber-800 flex gap-1.5 items-center"><AlertTriangle className="h-4 w-4" /> {warn}</p>}
          {problems.length > 0 && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm space-y-1" role="alert">
              <div className="font-medium">Before you can send:</div>
              <ul className="list-disc pl-5 space-y-0.5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => save(true)} className="gap-1.5">{busy === "send" ? "Sending…" : sentAt ? "Send the changes" : "Send final numbers"}</Button>
            <Button type="button" variant="outline" onClick={() => save(false)}>{busy === "save" ? "Saving…" : "Save and finish later"}</Button>
            <span className="text-xs text-muted-foreground">{savedAt ? `Last saved ${when(savedAt)}` : "Not saved yet"}</span>
          </div>
        </Section>
      </fieldset>
    </Shell>
  );
}

const isEmpty = (g: Guest) =>
  !g.name && !g.nationality && !g.dob && !g.passport_no && !g.passport_saved && !g.contact && !g.share_with && !g.notes && !g.flight_in && !g.flight_out;

function Shell({ children, reference }: { children: React.ReactNode; reference?: string }) {
  return (
    <div className="min-h-screen bg-secondary/40 py-6 sm:py-8 px-3 sm:px-4">
      <div className="max-w-4xl mx-auto bg-background border rounded-lg overflow-hidden shadow-sm">
        <div className="bg-[#1A1A18] text-white px-5 sm:px-8 py-5 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <img src={asset("mm-logo-white.png")} alt="Mad Monkey" className="h-8 w-auto" />
            <div className="text-xs text-white/70">Group trip final numbers</div>
          </div>
          {reference && <div className="text-sm tabular-nums">{reference}</div>}
        </div>
        <div className="px-4 sm:px-8 py-6 space-y-6">{children}</div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="font-semibold text-[15px] border-b pb-1.5">{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={`block space-y-1.5 ${className}`}><span className="text-sm">{label}</span>{children}</label>;
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <Label className="flex items-start gap-2 font-normal text-sm cursor-pointer">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <span>{children}</span>
    </Label>
  );
}

function Note({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return <div className="rounded-md border bg-secondary/50 px-4 py-3 text-sm flex gap-2 items-start">{icon}<span>{children}</span></div>;
}
