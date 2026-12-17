"use client";
// /oauth/consent: Supabase Auth's OAuth server sends the person here when Claude asks to connect to their Northpin
// account (docs/mcp-connector.md). Shows who is asking and what it may do, and approves or denies the request.
// Northpin only connects to Claude: Approve is offered only when the redirect goes back to claude.ai / claude.com.
import { Loader2, LogOut, PlugZap, ShieldCheck } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { msg } from "@/lib/i18n/msg";
import { CONSENT_PATH, isClaudeRedirect, loginHref, redirectHost, validAuthorizationId } from "@/lib/oauthConsent";
import { PRODUCT_NAME } from "@/lib/plans";
import { getSupabase } from "@/lib/supabase";
import { AuthCard, AuthShell, AuthTitle, errText, FormError } from "./AuthShell";

interface Details {
  clientName: string;
  redirectUri: string;
  email: string;
  company: string | null;
  tech: boolean;
}

type State =
  | { kind: "loading" }
  /** `message`: English text (translated when shown), or `raw` text from Supabase. */
  | { kind: "error"; message: string; raw?: boolean }
  | { kind: "ask"; details: Details }
  | { kind: "leaving" }
  | { kind: "denied" };

export default function OAuthConsent() {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get("authorization_id");
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const here = `${CONSENT_PATH}?${new URLSearchParams(id ? { authorization_id: id } : {}).toString()}`;
    void (async () => {
      const sb = getSupabase();
      // Not signed in (or no accounts on this copy): sign in first, then come back here.
      const session = sb ? (await sb.auth.getSession()).data.session : null;
      if (!sb || !session) {
        if (live) router.replace(loginHref(here));
        return;
      }
      if (!validAuthorizationId(id)) {
        if (live) setState({ kind: "error", message: msg("This link is missing its connection request. Start again from Claude.") });
        return;
      }
      try {
        const { data, error } = await sb.auth.oauth.getAuthorizationDetails(id);
        if (!live) return;
        if (error || !data) {
          setState({ kind: "error", message: msg("This connection request has expired or was already used. Start again from Claude.") });
          return;
        }
        if (!("authorization_id" in data)) {
          // Approved before: straight back to Claude.
          if (isClaudeRedirect(data.redirect_url)) {
            setState({ kind: "leaving" });
            window.location.assign(data.redirect_url);
          } else setState({ kind: "error", message: msg("Northpin only connects to Claude.") });
          return;
        }
        const [company, role] = await Promise.all([
          sb.from("company_settings").select("business_name").limit(1).maybeSingle(),
          sb.from("team_members").select("role").eq("user_id", session.user.id).maybeSingle(),
        ]);
        if (!live) return;
        const name = (company.data as { business_name?: string | null } | null)?.business_name?.trim();
        setState({
          kind: "ask",
          details: {
            clientName: data.client?.name?.trim() || "",
            redirectUri: data.redirect_uri,
            email: data.user?.email || session.user.email || "",
            company: name || null,
            tech: (role.data as { role?: string } | null)?.role === "tech",
          },
        });
      } catch (e) {
        if (live) setState({ kind: "error", message: errText(e), raw: true });
      }
    })();
    return () => {
      live = false;
    };
  }, [id, router]);

  const decide = async (approve: boolean, redirectUri: string) => {
    const sb = getSupabase();
    if (!sb || !validAuthorizationId(id)) return;
    setBusy(approve ? "approve" : "deny");
    setActionError(null);
    try {
      const r = approve ? await sb.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true }) : await sb.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
      if (r.error || !r.data) throw new Error(r.error?.message ?? t("Something went wrong. Try again."));
      // Back to Claude only; a denied request from anything else just ends here.
      if (isClaudeRedirect(r.data.redirect_url) && isClaudeRedirect(redirectUri)) {
        setState({ kind: "leaving" });
        window.location.assign(r.data.redirect_url);
      } else setState({ kind: "denied" });
    } catch (e) {
      setActionError(errText(e));
      setBusy(null);
    }
  };

  const signOut = async () => {
    await getSupabase()?.auth.signOut();
    router.replace(loginHref(`${CONSENT_PATH}?${new URLSearchParams({ authorization_id: id ?? "" }).toString()}`));
  };

  if (state.kind === "loading" || state.kind === "leaving")
    return (
      <AuthShell>
        <p className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> {state.kind === "leaving" ? t("Going back to Claude…") : t("Loading…")}
        </p>
      </AuthShell>
    );

  if (state.kind === "error" || state.kind === "denied")
    return (
      <AuthShell>
        <AuthCard>
          <AuthTitle icon={<PlugZap />} title={t("Connect to Claude")} />
          {state.kind === "error" ? <FormError>{state.raw ? state.message : t(state.message)}</FormError> : <p className="text-sm text-slate-600">{t("Connection denied. You can close this page.")}</p>}
        </AuthCard>
      </AuthShell>
    );

  const d = { ...state.details, clientName: state.details.clientName || t("An app") };
  const allowed = isClaudeRedirect(d.redirectUri);
  return (
    <AuthShell>
      <AuthCard>
        <AuthTitle
          icon={<PlugZap />}
          title={t("Connect {app} to {product}?", { app: d.clientName, product: PRODUCT_NAME })}
          sub={t("{app} is asking to use your {product} account. It will return to {host}.", { app: d.clientName, product: PRODUCT_NAME, host: redirectHost(d.redirectUri) })}
        />
        <div className="space-y-4 text-sm text-slate-700">
          <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
            <p className="mb-1.5 flex items-center gap-1.5 font-medium text-slate-900">
              <ShieldCheck className="h-4 w-4 text-brand-600" /> {t("What it can do")}
            </p>
            <ul className="list-disc space-y-1 pl-5">
              <li>{t("See your jobs, plans and devices, tasks, photos, daily logs, forms, RFIs and schedule, and (office only) pricing, quotes, invoices and change orders.")}</li>
              <li>{t("Add, update and delete devices on your plans.")}</li>
              <li>{t("Add tasks and daily log notes, and change a job’s status (office only).")}</li>
              <li>{t("Change job pricing and create, edit and delete draft quotes for you to review (office only).")}</li>
              <li>{t("It can’t send or issue documents, change or delete ones already sent, record payments, or delete jobs or photos.")}</li>
            </ul>
          </div>
          {d.tech && <p className="rounded-lg bg-warn-50 px-3 py-2.5 text-warn-700 ring-1 ring-warn-200">{t("Prices, quotes and invoices aren’t available to technicians. You can still connect; Claude will see your jobs, plans, tasks and photos and can add devices, tasks and notes.")}</p>}
          <p className="text-slate-600">
            {d.company
              ? t("Signed in as {email} at {company}.", { email: d.email, company: d.company })
              : t("Signed in as {email}.", { email: d.email })}{" "}
            <button type="button" className="inline-flex items-center gap-1 font-medium text-slate-900 underline underline-offset-2" onClick={() => void signOut()}>
              <LogOut className="h-3.5 w-3.5" /> {t("Use another account")}
            </button>
          </p>
          {!allowed && <FormError>{t("{product} only connects to Claude. This request goes to {host}, so it can’t be approved.", { product: PRODUCT_NAME, host: redirectHost(d.redirectUri) })}</FormError>}
          {actionError && <FormError>{actionError}</FormError>}
          <p className="text-xs text-slate-500">{t("You can remove this connection at any time in Settings › Claude.")}</p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className="btn h-11" disabled={!!busy} onClick={() => void decide(false, d.redirectUri)}>
              {busy === "deny" && <Loader2 className="h-4 w-4 animate-spin" />} {t("Deny")}
            </button>
            {allowed && (
              <button type="button" className="btn btn-brand h-11" disabled={!!busy} onClick={() => void decide(true, d.redirectUri)}>
                {busy === "approve" && <Loader2 className="h-4 w-4 animate-spin" />} {t("Approve")}
              </button>
            )}
          </div>
        </div>
      </AuthCard>
    </AuthShell>
  );
}
