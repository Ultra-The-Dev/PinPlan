"use client";
// The bell in the header (office only): a client approved or declined a quote. The server writes the rows
// (src/lib/server/approvals.ts); this reads the signed-in person's own (row-level security), every minute and when the
// tab comes back, and marks them read. Online only: nothing here is synced to the device.
import { Bell } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtCurrency, fmtDate, fmtTime, useT } from "@/lib/i18n";
import { notificationDetail, notificationHref, notificationTitle, type AppNotification } from "@/lib/notifications";
import { getSupabase } from "@/lib/supabase";
import { useSyncStatus } from "@/lib/sync";
import { useRole } from "@/lib/team";
import { can } from "@/lib/teamLogic";
import { toast } from "@/lib/toast";

const POLL_MS = 60_000;
const SHOWN = 20;

export default function NotificationBell() {
  const { signedIn, userId } = useSyncStatus();
  const office = can(useRole(), "editCatalog");
  const t = useT();
  const router = useRouter();
  const [items, setItems] = useState<AppNotification[] | null>(null);
  const [open, setOpen] = useState(false);
  const seen = useRef<Set<string> | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const active = signedIn && office && !!userId;

  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb || !active) return;
    const { data, error } = await sb.from("notifications").select("id,project_id,kind,ref,params,read_at,created_at").order("created_at", { ascending: false }).limit(SHOWN);
    // The table isn't there yet (migration not run) or offline: no bell.
    if (error) return;
    const rows = (data ?? []) as AppNotification[];
    // A new one while the app is open: say so once.
    if (seen.current) {
      const fresh = rows.find((r) => !r.read_at && !seen.current!.has(r.id));
      if (fresh) toast(notificationTitle(fresh, t), "success");
    }
    seen.current = new Set(rows.map((r) => r.id));
    setItems(rows);
  }, [active, t]);

  useEffect(() => {
    if (!active) return;
    const first = window.setTimeout(() => void load(), 0);
    const every = window.setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
      window.removeEventListener("focus", onFocus);
    };
  }, [active, load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const markRead = async (ids: string[]) => {
    if (!ids.length) return;
    const now = new Date().toISOString();
    setItems((cur) => cur?.map((n) => (ids.includes(n.id) ? { ...n, read_at: n.read_at ?? now } : n)) ?? cur);
    await getSupabase()?.from("notifications").update({ read_at: now }).in("id", ids);
  };

  if (!active || !items) return null;
  const unread = items.filter((n) => !n.read_at);
  const money = (amount: number, currency: string) => fmtCurrency(amount, currency);
  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        className="tap relative flex h-9 w-9 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={unread.length ? t.tn("{n} new notification", "{n} new notifications", unread.length) : t("Notifications")}
        title={t("Notifications")}
        data-testid="notification-bell"
        onClick={() => setOpen((o) => !o)}
      >
        <Bell className="h-[18px] w-[18px]" />
        {unread.length > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-semibold text-white">
            {unread.length > 9 ? "9+" : unread.length}
          </span>
        )}
      </button>
      {open && (
        <div role="menu" className="card animate-in fixed inset-x-2 top-14 z-40 p-1 shadow-pop sm:absolute sm:inset-x-auto sm:top-auto sm:right-0 sm:mt-2 sm:w-[22rem]">
          <div className="flex items-center justify-between px-3 pt-2 pb-1.5">
            <span className="text-sm font-semibold text-slate-900">{t("Notifications")}</span>
            {unread.length > 0 && (
              <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => void markRead(unread.map((n) => n.id))}>
                {t("Mark all read")}
              </button>
            )}
          </div>
          {items.length === 0 ? (
            <p className="px-3 pt-1 pb-3 text-sm text-slate-500">{t("When a client approves or declines a quote, you'll see it here.")}</p>
          ) : (
            <ul className="max-h-[60vh] overflow-y-auto">
              {items.map((n) => {
                const href = notificationHref(n);
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      role="menuitem"
                      className={`flex w-full gap-2.5 rounded-lg px-3 py-2.5 text-left hover:bg-slate-50 ${n.read_at ? "" : "bg-brand-50/60"}`}
                      onClick={() => {
                        void markRead([n.id]);
                        setOpen(false);
                        if (href) router.push(href);
                      }}
                    >
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.read_at ? "bg-transparent" : n.kind === "client_declined" ? "bg-slate-400" : "bg-emerald-500"}`} aria-hidden />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-900">{notificationTitle(n, t)}</span>
                        <span className="block text-xs text-slate-600">{notificationDetail(n, t, money)}</span>
                        <span className="block text-[11px] text-slate-400">
                          {fmtDate(n.created_at)} · {fmtTime(n.created_at)}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
