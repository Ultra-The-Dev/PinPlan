"use client";
// Settings → Install progress: whether the company tests (all steps) or only wires (one step, Wired: done once
// checked off), and which statuses need a proof photo before they can be set (saved with the settings form).
import { DEFAULT_PHOTO_REQUIRED, STATUS_COLORS, statusLabel, type InstallMode } from "@/lib/installProgress";
import { useT } from "@/lib/i18n";
import type { InstallStatus } from "@/lib/types";

const CHOICES: Record<InstallMode, InstallStatus[]> = { full: ["roughed", "installed", "tested", "verified", "issue"], wired: ["roughed", "verified", "issue"] };

export default function InstallSettings({
  value,
  onChange,
  steps,
  onStepsChange,
}: {
  value: InstallStatus[] | undefined;
  onChange: (v: InstallStatus[]) => void;
  steps: InstallMode;
  onStepsChange: (v: InstallMode) => void;
}) {
  const t = useT();
  const list = value ?? DEFAULT_PHOTO_REQUIRED;
  return (
    <section id="install" className="card scroll-mt-6 space-y-3 p-6" data-testid="install-settings">
      <div>
        <h2 className="text-lg font-semibold">{t("Install progress")}</h2>
        <p className="text-sm text-slate-500">{t("Do you test cables and devices after they're run?")}</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Install steps")}>
        {(
          [
            ["full", t("Yes, we test"), t("Pre-wired → Installed → Tested. Done when tested.")],
            ["wired", t("No, wired only"), t("One step: Wired. Done as soon as it's checked off.")],
          ] as const
        ).map(([k, title, hint]) => (
          <label key={k} className={`cursor-pointer rounded-lg p-3 ring-1 ${steps === k ? "bg-brand-50 ring-brand-300" : "bg-white ring-slate-200"}`}>
            <input type="radio" className="sr-only" name="install-steps" checked={steps === k} onChange={() => onStepsChange(k)} />
            <span className="block text-sm font-medium">{title}</span>
            <span className="block text-xs text-slate-500">{hint}</span>
          </label>
        ))}
      </div>
      <p className="text-sm text-slate-500">{t("Install photo required for: techs take a photo before they can mark a device with these statuses.")}</p>
      <div className="flex flex-wrap gap-2">
        {CHOICES[steps].map((st) => {
          const on = list.includes(st);
          return (
            <label key={st} className={`chip cursor-pointer px-3 py-1.5 text-sm ring-1 ${on ? "bg-brand-50 text-brand-700 ring-brand-200" : "bg-white text-slate-500 ring-slate-200"}`}>
              <input type="checkbox" className="sr-only" checked={on} onChange={() => onChange(on ? list.filter((x) => x !== st) : [...list, st])} />
              <span className="h-2 w-2 rounded-full" style={{ background: STATUS_COLORS[st] }} />
              {t(statusLabel(st, steps))}
            </label>
          );
        })}
      </div>
    </section>
  );
}
