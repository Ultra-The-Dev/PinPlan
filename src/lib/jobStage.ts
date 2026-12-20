// A job's stage on screen: Quoting › Approved › Installed › Complete. "Complete" isn't stored (no new job status, so
// older apps and the database are unchanged): it is an installed job whose billing is finished, worked out from its
// quotes and invoices. Pure; iOS has the same rule in PinPlanCore/JobStage.swift.
import type { ProjectStatus, SalesDoc } from "./types";

export type JobStage = ProjectStatus | "complete";

type Doc = Pick<SalesDoc, "id" | "kind" | "status" | "deleted" | "total" | "balanceDue" | "convertedFrom">;

const CENT = 0.005;

/**
 * Billing is finished: at least one invoice, none still a draft, every one paid in full, and every approved quote
 * billed to its total (the final invoice is out and paid).
 */
export function jobFullyPaid(docs: readonly Doc[]): boolean {
  const live = docs.filter((d) => !d.deleted && d.status !== "void");
  const invoices = live.filter((d) => d.kind === "invoice");
  if (!invoices.length) return false;
  if (invoices.some((d) => d.status === "draft" || (d.balanceDue ?? 0) > CENT)) return false;
  return live
    .filter((d) => d.kind === "quote" && d.status === "accepted")
    .every((q) => invoices.filter((i) => i.convertedFrom === q.id).reduce((n, i) => n + (i.total ?? 0), 0) >= (q.total ?? 0) - CENT);
}

/** The stage to show: Complete once an installed job is fully paid, else its stored status. */
export function jobStage(status: ProjectStatus, docs: readonly Doc[]): JobStage {
  return status === "installed" && jobFullyPaid(docs) ? "complete" : status;
}
