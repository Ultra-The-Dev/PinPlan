"use client";
// Company setup: "Do you test cables and devices?" No = wired only (one install step, Wired). Settings › Install progress.
import { useT } from "@/lib/i18n";

export default function TestingChoice({ value, onChange }: { value: "full" | "wired"; onChange: (v: "full" | "wired") => void }) {
  const t = useT();
  return (
    <div>
      <span className="label">{t("Do you test cables and devices after they're run?")}</span>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("Install steps")}>
        {(
          [
            ["full", t("Yes, we test")],
            ["wired", t("No, wired only")],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className={`flex h-11 cursor-pointer items-center justify-center rounded-lg text-sm font-medium ring-1 ${value === k ? "bg-brand-50 text-brand-700 ring-brand-300" : "bg-white text-slate-600 ring-slate-200"}`}>
            <input type="radio" className="sr-only" name="testing-choice" checked={value === k} onChange={() => onChange(k)} />
            {label}
          </label>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-slate-500">{t("No testing: crews just check off each device and cable as wired. You can change it later in Settings.")}</p>
    </div>
  );
}
