"use client";
// Settings → Claude: how to connect Claude to this account (docs/mcp-connector.md) and the apps already given access
// through Supabase Auth's OAuth server, each with Remove (revokes the grant and signs that app out). Personal: every
// signed-in person sees their own. Hidden when this server has no accounts or the OAuth server is off.
import { Bot, Copy, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { fmtDate, useT } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";
import { toast } from "@/lib/toast";

interface Grant {
  clientId: string;
  name: string;
  grantedAt: string;
}

export default function OAuthGrantsPanel() {
  const t = useT();
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState("");

  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb || !(await sb.auth.getSession()).data.session) {
      setAvailable(false);
      return;
    }
    try {
      const { data, error } = await sb.auth.oauth.listGrants();
      // OAuth server off (or an older Auth): nothing to show.
      if (error) {
        setAvailable(false);
        return;
      }
      setGrants((data ?? []).map((g) => ({ clientId: g.client.id, name: g.client.name || "", grantedAt: g.granted_at })));
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setUrl(`${window.location.origin}/api/mcp`);
      void load();
    }, 0);
    const sub = getSupabase()?.auth.onAuthStateChange(() => void load());
    return () => {
      window.clearTimeout(timer);
      sub?.data.subscription.unsubscribe();
    };
  }, [load]);

  if (!available) return null;

  const remove = async (g: Grant) => {
    const sb = getSupabase();
    if (!sb) return;
    setBusy(g.clientId);
    try {
      const { error } = await sb.auth.oauth.revokeGrant({ clientId: g.clientId });
      if (error) throw error;
      toast(t("Access removed."), "success");
      await load();
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast(t("Copied."), "success");
    } catch {
      /* the address is on screen to copy by hand */
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 pb-8 sm:px-6 md:grid md:grid-cols-[180px_1fr] md:gap-8">
      <div className="hidden md:block" />
      <section id="claude" className="card min-w-0 scroll-mt-6 space-y-4 p-6">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Bot className="h-5 w-5 text-slate-400" /> {t("Claude")}
          </h2>
          <p className="text-sm text-slate-500">
            {t("Ask Claude about your jobs, tasks, photos, schedule, pricing, quotes and invoices, have it place, update and delete devices on your plans as you walk a job, add tasks and daily log notes, adjust job pricing, and draft and edit quotes for you to review. In Claude, open Settings › Connectors, choose Add custom connector and paste this address:")}
          </p>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200">{url}</code>
          <button type="button" className="btn h-9 shrink-0" onClick={() => void copy()} aria-label={t("Copy address")}>
            <Copy className="h-4 w-4" />
          </button>
        </div>
        <div>
          <h3 className="mb-1 text-sm font-medium text-slate-900">{t("Apps with access to your account")}</h3>
          {grants && !grants.length && <p className="text-sm text-slate-500">{t("None yet.")}</p>}
          <ul className="divide-y divide-slate-100">
            {(grants ?? []).map((g) => (
              <li key={g.clientId} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{g.name || t("An app")}</p>
                  <p className="text-xs text-slate-500">{t("Allowed {date}", { date: fmtDate(g.grantedAt, { dateStyle: "medium" }) })}</p>
                </div>
                <button type="button" className="btn h-9" disabled={busy === g.clientId} onClick={() => void remove(g)}>
                  {busy === g.clientId && <Loader2 className="h-4 w-4 animate-spin" />} {t("Remove access")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
