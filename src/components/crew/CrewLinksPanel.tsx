"use client";
// Office: the job's employee log links (docs/crew-links.md). Make a link for the crew, send it by text, see when it
// was opened, stop it; and what the crew ticked, day by day. Ticks land on the devices' install progress like any
// other change, so the plan's Progress layer and the counts above show them too.
import { Copy, Share2, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { crewLog } from "@/lib/crewLink";
import { explainCloudError } from "@/lib/cloudCheck";
import { fmtDate, fmtDateTime, fmtTime, useT } from "@/lib/i18n";
import { markable } from "@/lib/installProgress";
import { newToken } from "@/lib/proposal";
import { useEditor } from "@/lib/store";
import { getSupabase } from "@/lib/supabase";
import { SYNCED_EVENT, useSyncStatus } from "@/lib/sync";
import { toast } from "@/lib/toast";

interface LinkRow {
  id: string;
  label: string;
  status: "active" | "revoked";
  opened_at: string | null;
  last_opened_at: string | null;
  created_at: string;
}

export const crewUrl = (origin: string, token: string) => `${origin.replace(/\/$/, "")}/w?t=${encodeURIComponent(token)}`;

/** Local calendar day of an ISO time (YYYY-MM-DD), for grouping. */
const localDay = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export default function CrewLinksPanel() {
  const t = useT();
  const { project, markers } = useEditor();
  const { signedIn } = useSyncStatus();
  const [rows, setRows] = useState<LinkRow[] | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const projectId = project?.id ?? null;

  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb || !projectId) return;
    const { data, error } = await sb.from("crew_links").select("id,label,status,opened_at,last_opened_at,created_at").eq("project_id", projectId).order("created_at", { ascending: false });
    // Before the database has the table (an older server), say nothing: the panel stays empty.
    if (!error) setRows((data ?? []) as LinkRow[]);
  }, [projectId]);

  useEffect(() => {
    if (!signedIn) return;
    const first = window.setTimeout(() => void load(), 0);
    const on = () => void load();
    window.addEventListener(SYNCED_EVENT, on);
    return () => {
      window.clearTimeout(first);
      window.removeEventListener(SYNCED_EVENT, on);
    };
  }, [signedIn, load]);

  const placed = useMemo(() => markers.filter(markable), [markers]);
  const log = useMemo(() => crewLog(placed, localDay), [placed]);
  if (!project) return null;

  async function create() {
    const sb = getSupabase();
    if (!sb) return toast(t("Cloud sync isn't set up — see Settings → Account."), "error");
    setBusy(true);
    try {
      const id = newToken();
      const { error } = await sb.from("crew_links").insert({ id, project_id: project!.id, label: label.trim().slice(0, 80) });
      if (error) throw new Error(error.message);
      setLabel("");
      await load();
      await share(id);
    } catch (e) {
      toast(explainCloudError((e as Error).message), "error");
    } finally {
      setBusy(false);
    }
  }

  async function stop(id: string) {
    if (!confirm(t("Stop this link? The crew won't be able to open it any more."))) return;
    const sb = getSupabase();
    if (!sb) return;
    const { error } = await sb.from("crew_links").update({ status: "revoked", updated_at: new Date().toISOString() }).eq("id", id);
    if (error) return toast(explainCloudError(error.message), "error");
    await load();
  }

  async function share(id: string) {
    const url = crewUrl(window.location.origin, id);
    // The address only: the crew's text never names the client.
    const text = project!.address ? t("Employee log for {address}: tick each cable when it's run.", { address: project!.address }) : t("Employee log: tick each cable when it's run.");
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: t("Employee log"), text, url });
        return;
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast(t("Link copied — paste it into a text to the crew"), "success");
    } catch {
      window.prompt(t("Copy this link:"), url);
    }
  }

  const byId = new Map(placed.map((m) => [m.id, m]));
  const ran = placed.filter((m) => m.install && m.install.status !== "planned" && m.install.status !== "issue").length;

  return (
    <section className="card p-4 sm:p-5" aria-labelledby="crew-links-h">
      <div className="flex items-center gap-2">
        <Users className="h-5 w-5 text-slate-500" aria-hidden />
        <h2 id="crew-links-h" className="text-lg font-semibold">
          {t("Employee log")}
        </h2>
        <span className="ml-auto text-sm text-slate-600">{t("{ran} of {total} run", { ran: String(ran), total: String(placed.length) })}</span>
      </div>
      <p className="mt-1 text-sm text-slate-600">{t("Send the crew a link: they see the plan and each device's cable (no prices) and tick what they've run. Every tick is saved with their name and the time.")}</p>

      {!signedIn ? (
        <p className="mt-3 text-sm text-slate-500">{t("Sign in to cloud sync to send employee log links.")}</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <input className="input min-w-0 flex-1" placeholder={t("Who it's for (optional)")} maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
            <button className="btn btn-primary" onClick={() => void create()} disabled={busy}>
              <Share2 className="h-4 w-4" aria-hidden /> {t("New link")}
            </button>
          </div>
          {rows && rows.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {rows.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{r.label || t("Crew link")}</span>{" "}
                    <span className="text-slate-500">
                      {r.status === "revoked"
                        ? t("Stopped")
                        : r.last_opened_at
                          ? t("Last opened {when}", { when: fmtDateTime(r.last_opened_at) })
                          : t("Sent {when}, not opened yet", { when: fmtDate(r.created_at) })}
                    </span>
                  </span>
                  {r.status === "active" && (
                    <>
                      <button className="btn btn-sm" onClick={() => void share(r.id)}>
                        <Copy className="h-4 w-4" aria-hidden /> {t("Send again")}
                      </button>
                      <button className="btn btn-sm btn-ghost text-red-700" onClick={() => void stop(r.id)}>
                        {t("Stop")}
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <h3 className="mt-5 font-semibold">{t("What the crew checked")}</h3>
      {log.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">{t("Nothing checked yet.")}</p>
      ) : (
        <div className="mt-2 space-y-3">
          {log.slice(0, 30).map((d) => (
            <details key={d.day} open={d === log[0]} className="rounded-lg border border-slate-200">
              <summary className="cursor-pointer px-3 py-2 font-medium">
                {fmtDate(`${d.day}T12:00:00`, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}{" "}
                <span className="text-sm font-normal text-slate-500">{t.tn("{n} check", "{n} checks", d.entries.filter((e) => e.checked).length)}</span>
              </summary>
              <ul className="divide-y divide-slate-100 text-sm">
                {d.entries.map((e, i) => {
                  const m = byId.get(e.markerId);
                  return (
                    <li key={`${e.markerId}-${i}`} className="flex gap-2 px-3 py-1.5">
                      <span className="w-16 shrink-0 tabular-nums text-slate-500">{fmtTime(e.at)}</span>
                      <span className="min-w-0 flex-1">
                        {e.checked ? "✓" : "↺"} {e.label}
                        {m?.room ? <span className="text-slate-500"> · {m.room}</span> : null}
                      </span>
                      <span className="shrink-0 text-slate-600">{e.checked ? e.by : t("{name} unchecked", { name: e.by })}</span>
                    </li>
                  );
                })}
              </ul>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
