"use client";
// The employee log (/w?t=…): what the install crew sees from the link the office sends. The job's plans with every
// device's letter, the cable it needs and where it goes, and a box to tick when the cable is run, per device or per
// room. Each tick is saved on the server with the name typed on this phone and the time. No login, no prices.
// Team-facing, so it follows the language picked here (English / Russian); notes and room names stay as typed.
import { AlertTriangle, Check, Minus, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { SEED } from "@/lib/catalog";
import { crewRooms, type CrewDevice, type CrewView } from "@/lib/crewLink";
import { symbolPathD } from "@/lib/symbols";
import { fmtDateTime, setLocale, useLocale, useT } from "@/lib/i18n";

const NAME_KEY = "pinplan.crew.name";
const SEED_NAMES = new Map(SEED.map((s) => [s.id, s.name]));
type Filter = "all" | "left" | "new";

function storedName(): string {
  try {
    return typeof localStorage === "undefined" ? "" : (localStorage.getItem(NAME_KEY) ?? "");
  } catch {
    return "";
  }
}

export default function CrewLog() {
  const t = useT();
  const locale = useLocale();
  const token = useSearchParams().get("t") ?? "";
  const [view, setView] = useState<CrewView | null | undefined>(undefined);
  const [problem, setProblem] = useState<"missing" | "setup" | "error" | null>(null);
  const [name, setName] = useState(storedName);
  const [draftName, setDraftName] = useState("");
  const [editingName, setEditingName] = useState(false);
  const [sheetId, setSheetId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(`/api/crew?t=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (r) => {
        if (cancelled) return;
        if (r.ok) return setView((await r.json()) as CrewView);
        setProblem(r.status === 404 ? "missing" : r.status === 501 ? "setup" : "error");
        setView(null);
      })
      .catch(() => {
        if (cancelled) return;
        setProblem("error");
        setView(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const sheet = view?.sheets.find((s) => s.id === sheetId) ?? view?.sheets[0] ?? null;
  const devices = useMemo(() => (view && sheet ? view.devices.filter((d) => d.sheetId === sheet.id) : []), [view, sheet]);
  const groups = useMemo(() => (view && sheet ? crewRooms(view).filter((g) => g.sheetId === sheet.id) : []), [view, sheet]);
  const newCount = view?.devices.filter((d) => d.isNew).length ?? 0;
  const ranCount = view?.devices.filter((d) => d.ran).length ?? 0;
  const total = view?.devices.length ?? 0;
  const sel = view?.devices.find((d) => d.id === selected) ?? null;

  const typeName = (d: CrewDevice) => {
    const seed = SEED_NAMES.get(d.typeId);
    return seed && seed === d.typeName ? t(seed) : d.typeName || t("Device");
  };
  const shown = (d: CrewDevice) => filter === "all" || (filter === "left" ? !d.ran : d.isNew);

  if (!token || problem === "missing") return <Notice title={t("This link isn't available")} body={t("Ask the office for a new employee log link.")} />;
  if (problem === "setup") return <Notice title={t("Employee log isn't set up")} body={t("Ask the office: this needs cloud sync.")} />;
  if (problem === "error") return <Notice title={t("Couldn't load the job")} body={t("Check your connection and reload the page.")} />;
  if (view === undefined) return <p className="p-10 text-center text-slate-500" role="status">{t("Loading…")}</p>;
  if (!view) return null;

  async function tick(ids: string[], checked: boolean) {
    if (!name.trim()) {
      setEditingName(true);
      return;
    }
    const want = ids.filter((id) => !busy.has(id));
    if (!want.length) return;
    setErr(null);
    setBusy((b) => new Set([...b, ...want]));
    // Show it right away; the server's answer replaces it.
    setView((v) => v && { ...v, devices: v.devices.map((d) => (want.includes(d.id) ? { ...d, ran: checked, isNew: checked ? false : d.isNew, by: name, at: new Date().toISOString() } : d)) });
    try {
      const r = await fetch("/api/crew", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: token, name, ids: want, checked }) });
      const out = (await r.json().catch(() => ({}))) as { view?: CrewView; code?: string };
      if (out.view) setView(out.view);
      if (!r.ok) {
        setErr(out.code === "read_only" ? t("This job can't be updated right now. Ask the office.") : out.code === "rate_limited" ? t("Too many tries. Wait a few minutes and try again.") : t("Couldn't save. Check your connection and try again."));
        if (!out.view) void reload();
      }
    } catch {
      setErr(t("Couldn't save. Check your connection and try again."));
      void reload();
    } finally {
      setBusy((b) => new Set([...b].filter((id) => !want.includes(id))));
    }
  }

  async function reload() {
    const r = await fetch(`/api/crew?t=${encodeURIComponent(token)}`, { cache: "no-store" }).catch(() => null);
    if (r?.ok) setView((await r.json()) as CrewView);
  }

  function saveName() {
    const n = draftName.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!n) return;
    setName(n);
    setEditingName(false);
    try {
      localStorage.setItem(NAME_KEY, n);
    } catch {
      /* private mode: kept for this visit */
    }
  }

  const askName = !name.trim() || editingName;

  return (
    <div className="mx-auto max-w-3xl px-3 pb-28 pt-4 sm:px-5 lg:max-w-6xl">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t("Employee log")}</p>
          <h1 className="truncate text-xl font-semibold">{view.address || t("Job")}</h1>
          <p className="text-sm text-slate-600">{t("{ran} of {total} run", { ran: String(ranCount), total: String(total) })}</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-lg border border-slate-300" role="group" aria-label={t("Language")}>
          {(["en", "ru"] as const).map((l) => (
            <button key={l} className={`px-3 py-1.5 text-sm font-semibold ${locale === l ? "bg-slate-800 text-white" : "bg-white text-slate-700"}`} onClick={() => setLocale(l, { remember: true })} aria-pressed={locale === l}>
              {l === "en" ? "EN" : "RU"}
            </button>
          ))}
        </div>
      </header>

      {askName ? (
        <form
          className="card mt-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveName();
          }}
        >
          <label className="label" htmlFor="crew-name">
            {t("Your name")}
          </label>
          <p className="mb-2 text-sm text-slate-600">{t("Every check is saved with your name and the time.")}</p>
          <div className="flex gap-2">
            <input id="crew-name" className="input flex-1" autoComplete="name" maxLength={60} value={draftName} onChange={(e) => setDraftName(e.target.value)} autoFocus />
            <button className="btn btn-primary" type="submit" disabled={!draftName.trim()}>
              {t("Continue")}
            </button>
          </div>
        </form>
      ) : (
        <p className="mt-2 text-sm text-slate-600">
          {t("Checking as {name}", { name })}{" "}
          <button
            className="font-semibold text-blue-700 underline"
            onClick={() => {
              setDraftName(name);
              setEditingName(true);
            }}
          >
            {t("Change")}
          </button>
        </p>
      )}

      {newCount > 0 && (
        <button className="mt-4 flex w-full items-center gap-2 rounded-lg bg-red-600 px-4 py-3 text-left font-semibold text-white" onClick={() => setFilter("new")}>
          <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden />
          {t.tn("{n} new pin added since this link was sent", "{n} new pins added since this link was sent", newCount)}
        </button>
      )}
      {err && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
          {err}
        </p>
      )}

      {view.sheets.length > 1 && (
        <nav className="mt-4 flex gap-1 overflow-x-auto" aria-label={t("Floors")}>
          {view.sheets.map((s) => {
            const list = view.devices.filter((d) => d.sheetId === s.id);
            const left = list.filter((d) => !d.ran).length;
            return (
              <button key={s.id} className={`tab whitespace-nowrap ${sheet?.id === s.id ? "tab-active" : ""}`} onClick={() => { setSheetId(s.id); setSelected(null); }}>
                {s.name} <span className="text-xs text-slate-500">{left ? `· ${left}` : "✓"}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Wide screens: the floor's list on the left, the plan beside it. Phones: the plan, then the list. */}
      <div className="lg:grid lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)] lg:items-start lg:gap-5">
      {sheet && (
        <section className="mt-3 lg:sticky lg:top-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex gap-1" role="group" aria-label={t("Show")}>
              {(["all", "left", "new"] as const).map((f) => (
                <button key={f} className={`btn btn-sm ${filter === f ? "btn-primary" : ""}`} onClick={() => setFilter(f)}>
                  {f === "all" ? t("All") : f === "left" ? t("Left to do") : t("New")}
                </button>
              ))}
            </div>
            <div className="flex gap-1">
              <button className="btn btn-sm" aria-label={t("Zoom out")} onClick={() => setZoom((z) => Math.max(1, z / 1.5))} disabled={zoom <= 1}>
                <Minus className="h-4 w-4" />
              </button>
              <button className="btn btn-sm" aria-label={t("Zoom in")} onClick={() => setZoom((z) => Math.min(6, z * 1.5))} disabled={zoom >= 6}>
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>
          <PlanView sheet={sheet} zoom={zoom} devices={devices.filter(shown)} selected={selected} onSelect={setSelected} />
        </section>
      )}

      <section className="mt-5 space-y-3 lg:order-first lg:mt-3 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto lg:pr-1">
        {groups.map((g) => {
          const list = g.devices.filter(shown);
          if (!list.length) return null;
          const all = g.ran === g.total;
          return (
            <div key={`${g.sheetId}:${g.room}`} className="card overflow-hidden">
              <label className="flex cursor-pointer items-center gap-3 bg-slate-50 px-4 py-3">
                <input type="checkbox" className="h-5 w-5" checked={all} onChange={() => void tick(g.devices.filter((d) => d.ran === all).map((d) => d.id), !all)} />
                <span className="flex-1 font-semibold">{g.room || t("No room")}</span>
                <span className="text-sm text-slate-600">
                  {g.ran}/{g.total}
                </span>
              </label>
              <ul className="divide-y divide-slate-100">
                {list.map((d) => (
                  <DeviceRow key={d.id} d={d} name={typeName(d)} busy={busy.has(d.id)} active={selected === d.id} onSelect={() => setSelected(d.id)} onTick={(c) => void tick([d.id], c)} />
                ))}
              </ul>
            </div>
          );
        })}
        {!devices.length && <p className="text-center text-slate-500">{t("No devices on this floor.")}</p>}
      </section>
      </div>

      {sel && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white p-4 shadow-2xl">
          <div className="mx-auto flex max-w-3xl items-start gap-3">
            <Pin d={sel} size={36} />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {sel.label} · {typeName(sel)}
                {sel.count > 1 && ` ×${sel.count}`}
              </p>
              <Details d={sel} />
            </div>
            <div className="flex flex-col items-end gap-2">
              <label className="flex items-center gap-2 font-semibold">
                <input type="checkbox" className="h-6 w-6" checked={sel.ran} disabled={busy.has(sel.id)} onChange={(e) => void tick([sel.id], e.target.checked)} />
                {t("Ran")}
              </label>
              <button className="btn btn-sm" onClick={() => setSelected(null)}>
                {t("Close")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <main className="mx-auto max-w-md px-5 py-20">
      <div className="card p-6">
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="mt-2 text-slate-600">{body}</p>
      </div>
    </main>
  );
}

/** The device's symbol as on the plan in the app: its shape and colour, white outline, its letters. A pin added
 * after the link was sent gets a red outline; a run one a green check. */
function Pin({ d, size = 22 }: { d: CrewDevice; size?: number }) {
  const r = size / 2;
  // Stars and triangles reach 1.2r; leave room for the outline.
  const half = r * 1.45;
  const text = d.code;
  const font = r * (text.length > 2 ? 0.62 : text.length > 1 ? 0.8 : 1.0);
  const path = symbolPathD(d.shape, r);
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg
        viewBox={`${-half} ${-half} ${half * 2} ${half * 2}`}
        width={half * 2}
        height={half * 2}
        className="absolute overflow-visible"
        style={{ left: r - half, top: r - half }}
        aria-hidden
      >
        {d.isNew && <path d={path} fill="none" stroke="#dc2626" strokeWidth={r * 0.55} strokeLinejoin="round" />}
        <path d={path} fill={d.color} stroke="#fff" strokeWidth={r * 0.16} strokeLinejoin="round" />
        <text
          x={0}
          y={d.shape === "triangle" ? r * 0.22 : 0}
          fill="#fff"
          fontSize={font}
          fontWeight={700}
          fontFamily="system-ui, sans-serif"
          textAnchor="middle"
          dominantBaseline="central"
        >
          {text}
        </text>
      </svg>
      {d.ran && (
        <span className="absolute -bottom-1.5 -right-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-green-600 ring-2 ring-white">
          <Check className="h-2.5 w-2.5" strokeWidth={4} />
        </span>
      )}
    </span>
  );
}

function Details({ d }: { d: CrewDevice }) {
  const t = useT();
  return (
    <div className="mt-0.5 space-y-0.5 text-sm text-slate-600">
      {d.cables.length > 0 && <p>{t("Cable: {cables}", { cables: d.cables.join(", ") })}</p>}
      {d.loopFrom && <p>{t("Loops from {pin}: no cable of its own", { pin: d.loopFrom.label })}</p>}
      {d.closet && <p>{t("Runs to: {closet}", { closet: d.closet })}</p>}
      {d.notes && <p className="whitespace-pre-line text-slate-800">{d.notes}</p>}
      {d.ran && d.by && d.at && <p className="text-green-700">{t("Ran by {name}, {when}", { name: d.by, when: fmtDateTime(d.at) })}</p>}
      {d.isNew && <p className="font-semibold text-red-600">{t("New")}</p>}
    </div>
  );
}

function DeviceRow({ d, name, busy, active, onSelect, onTick }: { d: CrewDevice; name: string; busy: boolean; active: boolean; onSelect: () => void; onTick: (checked: boolean) => void }) {
  return (
    <li className={`flex items-start gap-3 px-4 py-3 ${active ? "bg-blue-50" : ""}`}>
      <input type="checkbox" className="mt-0.5 h-6 w-6 shrink-0" checked={d.ran} disabled={busy} onChange={(e) => onTick(e.target.checked)} aria-label={d.label || name} />
      <button className="flex min-w-0 flex-1 items-start gap-2 text-left" onClick={onSelect}>
        <Pin d={d} />
        <span className="min-w-0">
          <span className="block font-medium">
            {d.label} · {name}
            {d.count > 1 && ` ×${d.count}`}
          </span>
          <Details d={d} />
        </span>
      </button>
    </li>
  );
}

/** LED loops: a dotted line from the spot whose cable feeds a looped spot to the spot (as on the plan in the app). */
function LoopLines({ devices }: { devices: CrewDevice[] }) {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const lines = devices.flatMap((d) => {
    const src = d.loopFrom ? byId.get(d.loopFrom.id) : undefined;
    return src ? [{ id: d.id, x1: src.x, y1: src.y, x2: d.x, y2: d.y, color: d.color }] : [];
  });
  if (!lines.length) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
      {lines.map((l) => (
        <line key={l.id} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={l.color} strokeWidth={3} strokeDasharray="2 5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

/** The floor plan with the devices on it. Zoom with the buttons (or the phone's pinch zoom); scroll to move around. */
function PlanView({ sheet, zoom, devices, selected, onSelect }: { sheet: CrewView["sheets"][number]; zoom: number; devices: CrewDevice[]; selected: string | null; onSelect: (id: string) => void }) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  // Keep the selected device in view when zooming or picking it from the list.
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-pin="${selected}"]`);
    el?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [selected, zoom]);
  if (!sheet.url) return <p className="card p-6 text-center text-slate-500">{t("This floor's plan hasn't finished uploading yet.")}</p>;
  const ratio = sheet.width && sheet.height ? sheet.height / sheet.width : 0.75;
  const pin = Math.round(22 * Math.min(1.6, Math.sqrt(zoom)));
  return (
    <div ref={box} className="card relative max-h-[70vh] overflow-auto bg-white">
      <div className="relative" style={{ width: `${zoom * 100}%`, paddingBottom: `${ratio * 100}%` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={sheet.url} alt={sheet.name} className="absolute inset-0 h-full w-full select-none" draggable={false} />
        <LoopLines devices={devices} />
        {devices.map((d) => (
          <button
            key={d.id}
            data-pin={d.id}
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full ${selected === d.id ? "z-10 scale-125 ring-4 ring-blue-500" : ""}`}
            style={{ left: `${d.x * 100}%`, top: `${d.y * 100}%` }}
            onClick={() => onSelect(d.id)}
            aria-label={d.label}
          >
            <Pin d={d} size={pin} />
          </button>
        ))}
      </div>
    </div>
  );
}
