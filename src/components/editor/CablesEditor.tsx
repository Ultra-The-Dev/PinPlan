"use client";
import { Minus, Plus } from "lucide-react";
import { cableCounts, settingCable } from "@/lib/products";
import { tradeWireTypes } from "@/lib/trades";
import { useTrades } from "@/lib/useTrades";
import { useT } from "@/lib/i18n";
import { wireColor } from "@/lib/symbols";

/** The cables pulled to a device or carried by a home run: one row per type with a count, plus "Add cable". */
export default function CablesEditor({ cables, onChange, label, choices }: { cables: string[]; onChange: (list: string[]) => void; label?: string; choices?: string[] }) {
  const t = useT();
  const counts = cableCounts(cables);
  // The company's wire / pipe types (low voltage: the original cable list).
  const trades = useTrades();
  const unused = (choices ?? tradeWireTypes(trades)).filter((w) => !counts.some((c) => c.type === w));
  return (
    <div>
      <div className="label">{label ?? t("Cables")}</div>
      <div className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
        {counts.map((c) => (
          <div key={c.type} className="flex items-center gap-2 px-3 py-1.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: wireColor(c.type) }} />
            <span className="min-w-0 flex-1 truncate text-sm">{c.type}</span>
            <button className="btn btn-sm btn-icon btn-ghost" aria-label={t("One less {type}", { type: c.type })} onClick={() => onChange(settingCable(c.type, c.count - 1, cables))}>
              <Minus />
            </button>
            <span className="w-5 text-center text-sm font-medium tabular-nums">{c.count}</span>
            <button className="btn btn-sm btn-icon btn-ghost" aria-label={t("One more {type}", { type: c.type })} onClick={() => onChange(settingCable(c.type, c.count + 1, cables))}>
              <Plus />
            </button>
          </div>
        ))}
        {!counts.length && <p className="px-3 py-2 text-sm text-slate-400">{t("No cable")}</p>}
        {unused.length > 0 && (
          <select
            aria-label={t("Add cable")}
            className="w-full cursor-pointer rounded-b-xl bg-transparent px-3 py-2 text-sm font-medium text-brand-600 outline-none pointer-coarse:min-h-11 focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-inset"
            value=""
            onChange={(e) => e.target.value && onChange([...cables, e.target.value])}
          >
            <option value="">{t("+ Add cable…")}</option>
            {unused.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
