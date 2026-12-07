import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { asset } from "@/lib/paths";
import { invokeErrorMessage } from "@/lib/aiErrors";
import { dayMonth, stayText, type GmBrief } from "@/lib/b2bConfirmed";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { CheckCircle2, MessageSquareWarning, Lock, ExternalLink } from "lucide-react";

/**
 * The GM's itinerary check (B2B process, Hayley, Dec 2026; drop 3). Public: the private link in the email is the only
 * key, so nothing here names a guest. The answer is only saved when the GM presses Send (mail scanners open links).
 */

type Answer = "ok" | "change";
interface View extends GmBrief {
  closed: string | null; answer: Answer | null; note: string | null; answered_by: string | null; answered_at: string | null;
}

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("b2b-confirmed", { body });
  if (error) throw new Error(await invokeErrorMessage(error));
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export default function GmCheck() {
  const { token } = useParams<{ token: string }>();
  const { data, isLoading, error } = useQuery({
    queryKey: ["gm-check", token],
    queryFn: () => call<View>({ action: "gm_view", token }),
    retry: false, refetchOnWindowFocus: false, staleTime: Infinity,
  });

  const [answer, setAnswer] = useState<Answer | null>(null);
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ answer: Answer; note: string | null; answered_by: string | null; answered_at: string } | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!data) return;
    if (data.answer && data.answered_at) setDone({ answer: data.answer, note: data.note, answered_by: data.answered_by, answered_at: data.answered_at });
    setName(data.answered_by ?? "");
  }, [data]);

  if (isLoading) return <Shell><p className="text-sm text-muted-foreground">Loading…</p></Shell>;
  if (error || !data) {
    return (
      <Shell>
        <div className="flex gap-2 text-sm"><Lock className="h-4 w-4 mt-0.5 shrink-0" />{(error as Error)?.message || "This link isn't valid."}</div>
      </Shell>
    );
  }

  const send = async () => {
    if (!answer) { toast.error("Pick an answer"); return; }
    if (answer === "change" && !note.trim()) { toast.error("Say what needs changing"); return; }
    setBusy(true);
    try {
      const r = await call<{ answer: Answer; note: string | null; answered_by: string | null; answered_at: string }>(
        { action: "gm_answer", token, answer, note: note.trim(), name: name.trim() },
      );
      setDone(r); setEditing(false); setAnswer(null); setNote("");
    } catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  };

  // the day by day, grouped by date
  const byDay: { date: string | null; rows: GmBrief["items"] }[] = [];
  for (const i of data.items) {
    const last = byDay[byDay.length - 1];
    if (last && last.date === i.date) last.rows.push(i); else byDay.push({ date: i.date, rows: [i] });
  }

  return (
    <Shell reference={data.reference}>
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{data.title} at {data.hostel}</h1>
        <p className="text-sm text-muted-foreground">
          A group from {data.partner} is booked with you. Please check your part of the trip below and tell us it looks right, or what needs changing.
        </p>
      </div>

      <dl className="grid sm:grid-cols-3 gap-4 text-sm">
        <Fact label="Group">{data.travellers} {data.travellers === 1 ? "traveller" : "travellers"}{data.free ? `, ${data.free} on free places` : ""}</Fact>
        <Fact label={data.stays.length > 1 ? "Dates (two stays)" : "Dates"}>{data.stays.map((s, i) => <div key={i}>{stayText(s)}</div>)}</Fact>
        <Fact label="Rooms">
          {data.rooms.length ? data.rooms.map((r, i) => <div key={i}>{r.room}: {r.beds}</div>) : <span className="text-muted-foreground">Reservations will confirm</span>}
        </Fact>
      </dl>

      <section className="space-y-3">
        <h2 className="font-semibold text-[15px] border-b pb-1.5">Day by day at {data.hostel}</h2>
        {byDay.length ? (
          <ul className="space-y-3 text-sm">
            {byDay.map((d) => (
              <li key={d.date ?? "none"} className="grid sm:grid-cols-[120px_1fr] gap-1 sm:gap-4">
                <div className="font-medium">{d.date ? dayMonth(d.date) : "Date to be set"}</div>
                <ul className="space-y-1">
                  {d.rows.map((r, i) => (
                    <li key={i} className="flex flex-wrap gap-x-2">
                      <span className="tabular-nums text-muted-foreground w-24 shrink-0">{r.time || "Time to be set"}</span>
                      <span>{r.title}</span>
                      {r.gm_arranges && <span className="text-xs rounded-full bg-amber-100 text-amber-900 px-2 py-0.5">You arrange</span>}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">Just the stay: no activities booked at your hostel.</p>}
        {data.itineraryUrl && (
          <a href={data.itineraryUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm underline">
            The full itinerary <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="font-semibold text-[15px] border-b pb-1.5">Your answer</h2>
        {data.closed ? (
          <div className="flex gap-2 text-sm"><Lock className="h-4 w-4 mt-0.5 shrink-0" />{data.closed} Nothing to check.</div>
        ) : done && !editing ? (
          <div className="space-y-3">
            {done.answer === "ok" ? (
              <div className="flex gap-2 text-sm text-emerald-800"><CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>Thanks{done.answered_by ? `, ${done.answered_by}` : ""}. You said it looks right ({when(done.answered_at)}).{done.note ? <span className="block text-foreground mt-1">{done.note}</span> : null}</span>
              </div>
            ) : (
              <div className="flex gap-2 text-sm text-amber-900"><MessageSquareWarning className="h-5 w-5 shrink-0" />
                <span>Thanks{done.answered_by ? `, ${done.answered_by}` : ""}. Head office has your change ({when(done.answered_at)}) and will come back to you.
                  <span className="block text-foreground mt-1 whitespace-pre-wrap">{done.note}</span></span>
              </div>
            )}
            <Button variant="outline" size="sm" onClick={() => { setEditing(true); setAnswer(done.answer); setNote(done.note ?? ""); }}>Change my answer</Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Your answer">
              <Choice on={answer === "ok"} onClick={() => setAnswer("ok")} icon={<CheckCircle2 className="h-5 w-5" />} title="Looks right" text="We're set for this group." />
              <Choice on={answer === "change"} onClick={() => setAnswer("change")} icon={<MessageSquareWarning className="h-5 w-5" />}
                title="Something needs changing" text="A clash, a time, a room, anything." />
            </div>
            <label className="block space-y-1.5">
              <span className="text-sm">{answer === "change" ? "What needs changing?" : "Anything to add? (optional)"}</span>
              <Textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 2000))} rows={4}
                placeholder={answer === "change" ? "e.g. Pub crawl doesn't run on Mondays, can we move it to Tuesday?" : ""} />
            </label>
            <label className="block space-y-1.5 max-w-xs">
              <span className="text-sm">Your name (optional)</span>
              <Input value={name} onChange={(e) => setName(e.target.value.slice(0, 80))} autoComplete="name" />
            </label>
            <div className="flex gap-2">
              <Button onClick={send} disabled={busy || !answer || (answer === "change" && !note.trim())}>{busy ? "Sending…" : "Send"}</Button>
              {editing && <Button variant="ghost" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>}
            </div>
          </div>
        )}
      </section>
    </Shell>
  );
}

function Choice({ on, onClick, icon, title, text }: { on: boolean; onClick: () => void; icon: React.ReactNode; title: string; text: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onClick}
      className={`text-left rounded-lg border p-3 flex gap-3 transition-colors ${on ? "border-foreground bg-secondary" : "hover:bg-secondary/60"}`}>
      <span className="mt-0.5">{icon}</span>
      <span><span className="block font-medium text-sm">{title}</span><span className="block text-xs text-muted-foreground">{text}</span></span>
    </button>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

function Shell({ children, reference }: { children: React.ReactNode; reference?: string }) {
  return (
    <div className="min-h-screen bg-secondary/40 py-6 sm:py-8 px-3 sm:px-4">
      <div className="max-w-3xl mx-auto bg-background border rounded-lg overflow-hidden shadow-sm">
        <div className="bg-[#1A1A18] text-white px-5 sm:px-8 py-5 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <img src={asset("mm-logo-white.png")} alt="Mad Monkey" className="h-8 w-auto" />
            <div className="text-xs text-white/70">Group trip itinerary check</div>
          </div>
          {reference && <div className="text-sm tabular-nums">{reference}</div>}
        </div>
        <div className="px-4 sm:px-8 py-6 space-y-6">{children}</div>
      </div>
    </div>
  );
}
