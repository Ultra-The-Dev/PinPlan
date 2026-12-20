"use client";
import { PROJECT_STATUS_LABEL, projectStatusLabel, statusChip } from "@/lib/statusStyle";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useJobDocs } from "@/lib/docActions";
import { useT } from "@/lib/i18n";
import { jobStage } from "@/lib/jobStage";
import { loginHref } from "@/lib/oauthConsent";
import { useEditor } from "@/lib/store";
import { useSyncStatus } from "@/lib/sync";
import { useRole, useTeam } from "@/lib/team";
import { can } from "@/lib/teamLogic";
import { JOB_TABS, OFFICE_ONLY_TABS, phoneTabs, resolveJobTab, withParam } from "@/lib/tabRoutes";
import type { ProjectStatus } from "@/lib/types";
import { Check, ChevronLeft, FileText } from "lucide-react";
import AppHeader, { Logo } from "./AppHeader";
import SyncBadge from "./SyncBadge";
import { JobTabBar, JobTabStrip } from "./nav/JobTabs";
import { useJobNav } from "./nav/useJobNav";
import { tourAnchor } from "@/lib/tour/anchors";

// Konva needs the browser. The plan is the heavy tab; every other tab loads only when it's opened.
const PlanEditor = dynamic(() => import("./editor/PlanEditor"), { ssr: false, loading: () => <div className="p-6 text-slate-500">Loading plan…</div> });
const loading = () => <div className="p-6 text-slate-500">Loading…</div>;
const ProjectInfo = dynamic(() => import("./ProjectInfo"), { loading });
const TakeoffTab = dynamic(() => import("./TakeoffTab"), { loading });
const MoneyTab = dynamic(() => import("./money/MoneyTab"), { loading });
const FieldTab = dynamic(() => import("./field/FieldTab"), { loading });
const PhotosTab = dynamic(() => import("./photos/PhotosTab"), { loading });
const TasksTab = dynamic(() => import("./tasks/TasksTab"), { loading });
const ManageSheetsDrawer = dynamic(() => import("./SheetsTab").then((m) => m.ManageSheetsDrawer), { loading: () => null });

const STATUS_STYLE: Record<ProjectStatus, string> = { estimate: statusChip("estimate"), approved: statusChip("approved"), installed: statusChip("installed") };

export default function ProjectView() {
  const params = useSearchParams();
  const router = useRouter();
  const { setTab, openManageSheets, closeManageSheets } = useJobNav();
  const id = params.get("id") ?? "";
  const office = can(useRole(), "prices");
  const t = useT();
  // Old tab ids (?tab=sheets, billing, crew, field&section=tasks, …) and technicians asking for Money resolve to a tab; the
  // URL is then rewritten so the sub-view (Money step, Field section, …) reads its own param.
  // Old `?tab=billing&doc=…` links (bookmarks, older emails) have no step: stay on Invoices & payments when that's where you were.
  const [lastMoneyStep, setLastMoneyStep] = useState<string | null>(null);
  let search = params.toString();
  if (params.get("tab") === "billing" && !params.has("step") && lastMoneyStep === "invoices") search = withParam(search, "step", "invoices");
  const resolved = resolveJobTab(search, office);
  const tab = resolved.tab;
  // Sub-views read the resolved params, so an old link shows the right step/view on its first render (no flash of
  // another step, and an open document isn't unmounted while the URL is rewritten).
  const view = new URLSearchParams(resolved.query);
  const moneyStep = tab === "money" ? view.get("step") : null;
  // Remembered while rendering (React's "adjust state on prop change" pattern), not in an effect.
  if (moneyStep && moneyStep !== lastMoneyStep) setLastMoneyStep(moneyStep);
  const tabs = office ? JOB_TABS : JOB_TABS.filter((t) => !OFFICE_ONLY_TABS.includes(t));
  const phone = phoneTabs(office);
  // With no tab asked for, the default depends on the role: wait until it's known so a technician on a fresh device
  // isn't sent to Overview for good before their role loads.
  const teamReady = useTeam((s) => s.ready);
  const sync = useSyncStatus();
  const configured = sync.configured;
  const roleKnown = teamReady || !configured;
  const mayRedirect = params.has("tab") || roleKnown;
  useEffect(() => {
    if (id && resolved.redirect && mayRedirect) router.replace(`/project?${resolved.query}`);
  }, [id, resolved.redirect, resolved.query, mayRedirect, router]);
  const { loaded, project, load, updateProject, sheets } = useEditor();
  // Complete: installed and fully paid (jobStage.ts), shown beside the stored status.
  const { docs: jobDocs } = useJobDocs(project?.id);

  useEffect(() => {
    if (!id) return;
    load(id);
    const onSync = () => load(id);
    window.addEventListener("pinplan:synced", onSync);
    return () => window.removeEventListener("pinplan:synced", onSync);
  }, [id, load]);

  if (!loaded || project?.id !== id) {
    // Not on this device yet: signed out (a link opened in another browser) → sign in and come back; the first sync
    // still running → wait for it (the page reloads the job when a sync lands); otherwise the job really isn't here.
    if (loaded && !project && sync.configured && sync.authReady && !sync.signedIn)
      return (
        <>
          <AppHeader />
          <div className="p-6">
            {t("Sign in to see this job.")}{" "}
            <Link className="underline" href={loginHref(`/project?${params.toString()}`)}>
              {t("Sign in")}
            </Link>
          </div>
        </>
      );
    if (loaded && !project && !(sync.configured && (!sync.authReady || (!sync.lastSyncAt && !sync.error))))
      return (
        <>
          <AppHeader />
          <div className="p-6">
            {t("Job not found.")} <Link className="underline" href="/jobs">{t("Back to jobs")}</Link>
          </div>
        </>
      );
    return (
      <>
        <AppHeader />
        <div className="p-6 text-slate-500">{t("Loading…")}</div>
      </>
    );
  }

  const manage = tab === "plan" && view.get("manage") === "1";
  const stage = jobStage(project.status, jobDocs ?? []);

  return (
    <>
      <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-slate-200/80 bg-white/90 px-2 backdrop-blur sm:gap-3 sm:px-4 sm:max-lg:h-auto sm:max-lg:flex-wrap sm:max-lg:gap-y-2 sm:max-lg:py-2 lg:h-auto lg:min-h-14 lg:flex-wrap lg:gap-y-1.5 lg:py-1.5">
        <Link href="/jobs" className="tap flex h-9 shrink-0 items-center gap-0.5 rounded-lg px-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 max-sm:-ml-1 max-sm:w-9 max-sm:justify-center max-sm:px-0" aria-label={t("Back to jobs")}>
          <ChevronLeft className="h-4 w-4 max-sm:h-5 max-sm:w-5" />
          <span className="max-sm:hidden">{t("Jobs")}</span>
        </Link>
        <span className="max-xl:hidden">
          <Logo compact />
        </span>
        {/* Desktop: the name takes the room the tabs leave (at least 12rem); when there isn't that much (narrow
            windows, long languages) the tabs wrap onto a second row instead of pushing the page sideways. */}
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:basis-48">
          {/* Phones: the job name comes first and may take two lines; the client and the status share the small line under it. */}
          <div className="min-w-0">
            <div className="text-sm leading-tight font-semibold break-words text-slate-900 max-sm:line-clamp-2 sm:truncate" title={project.address || undefined} data-testid="job-name">
              {project.address || t("Untitled job")}
            </div>
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500 max-sm:text-[11px] max-sm:leading-tight">
              <span className="truncate">{project.clientName || t("No client")}</span>
              {/* Phones: a plain chip (the next step on Overview changes the status); a picker from sm up. */}
              <span className={`chip shrink-0 px-1 py-0 text-[10px] leading-4 ring-1 sm:hidden ${statusChip(stage)}`}>{t(projectStatusLabel(stage))}</span>
            </div>
          </div>
          <select
            className={`hidden h-6 shrink-0 cursor-pointer appearance-none rounded-md px-2 text-xs font-medium ring-1 outline-none pointer-coarse:h-11 pointer-coarse:rounded-lg pointer-coarse:px-2.5 sm:block ${STATUS_STYLE[project.status]}`}
            value={project.status}
            onChange={(e) => updateProject({ status: e.target.value as ProjectStatus })}
            aria-label={t("Job status")}
          >
            {/* Only stored statuses: Complete follows from the invoices being paid. */}
            {(["estimate", "approved", "installed"] as const satisfies readonly ProjectStatus[]).map((st) => (
              <option key={st} value={st}>
                {t(PROJECT_STATUS_LABEL[st])}
              </option>
            ))}
          </select>
          {stage === "complete" && (
            <span className={`chip hidden shrink-0 sm:inline-flex ${statusChip("complete")}`} title={t("Installed and fully paid")}>
              <Check className="h-3 w-3" /> {t("Complete")}
            </span>
          )}
        </div>
        {/* Tablets in portrait: the tabs get their own row, so the job name keeps its room. Desktop: the tabs, Manage
            sheets and the sync badge stay together (one group that moves to the second row as a whole). */}
        <div className="contents lg:flex lg:shrink-0 lg:items-center lg:gap-3">
          <JobTabStrip tabs={tabs} active={tab} onSelect={(id) => setTab(id)} className="sm:max-lg:order-last sm:max-lg:w-full sm:max-lg:justify-center" />
          {tab === "plan" && sheets.length > 0 && (
            <button type="button" className="btn btn-sm shrink-0" onClick={openManageSheets} data-testid="manage-sheets-open" {...tourAnchor("plan-sheets")}>
              <FileText />
              <span className="max-xl:hidden">{t("Manage sheets")}</span>
              <span className="max-sm:sr-only xl:hidden">{t("Sheets")}</span>
            </button>
          )}
          <SyncBadge />
        </div>
      </header>
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {tab === "plan" &&
          (sheets.length ? (
            <PlanEditor />
          ) : (
            <div className="flex h-full items-center justify-center p-6">
              <div className="card max-w-md p-8 text-center">
                <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                  <FileText className="h-6 w-6" />
                </div>
                <p className="text-lg font-semibold">{t("No plan sheets yet")}</p>
                <p className="mt-1 text-sm text-slate-500">{t("Upload the plan set (PDF or phone photos) to start placing devices.")}</p>
                <button className="btn btn-brand mt-5" onClick={openManageSheets} {...tourAnchor("plan-upload")}>
                  {t("Upload plans")}
                </button>
              </div>
            </div>
          ))}
        {manage && <ManageSheetsDrawer onClose={closeManageSheets} onOpenSheet={closeManageSheets} />}
        {tab === "overview" && <ProjectInfo />}
        {tab === "takeoff" && <TakeoffTab view={view.get("view")} />}
        {tab === "money" && office && <MoneyTab step={moneyStep} />}
        {tab === "tasks" && <TasksTab />}
        {tab === "photos" && <PhotosTab />}
        {tab === "field" && <FieldTab />}
      </main>
      <JobTabBar tabs={phone.bar} more={phone.more} active={tab} onSelect={(id) => setTab(id)} />
    </>
  );
}
