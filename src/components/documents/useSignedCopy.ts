"use client";
// A client approved a quote (on its link or a proposal): file the signed PDF with the job (Field › Files), once, so the
// signed copy is kept with the job like any other document. Made on the office's device (PDFs are drawn in the
// browser), with a fixed id per quote: never a second copy, and never again after someone deletes it.
// Runs in MoneyTab (office only).
import { useEffect, useRef } from "react";
import { AUTO_DEPOSIT_SINCE, clientPayMethodOf } from "@/lib/clientApproval";
import { db, nowIso, saveImage } from "@/lib/db";
import { buildDocSnapshot } from "@/lib/documents";
import { useEditor } from "@/lib/store";
import type { DocumentSettings, JobDocument, SalesDoc } from "@/lib/types";

/** The fixed id of a quote's signed copy in the job's files. */
export const signedCopyId = (quoteId: string) => `signed-${quoteId}`;

/** The quote's client answer to file, or null (not signed by the client, no number yet, from before this). */
export function signedAnswer(q: SalesDoc): { name: string | null; image: string; at: string } | null {
  if (q.kind !== "quote" || q.deleted || q.status !== "accepted" || !q.number) return null;
  const a = q.options?.approval;
  const image = q.signature ?? a?.signature ?? null;
  const at = q.respondedAt ?? a?.respondedAt ?? null;
  if (!image || !at || at < AUTO_DEPOSIT_SINCE) return null;
  return { name: q.signerName ?? a?.signerName ?? null, image, at };
}

/** "Signed quote Q-0012 — Client — 2026-12-18.pdf" (no characters a file system refuses). */
export function signedCopyName(q: SalesDoc, at: string): string {
  const who = q.client?.company || q.client?.name || "";
  const parts = [`Signed quote ${q.number}`, who, at.slice(0, 10)].filter(Boolean);
  return `${parts.join(" — ").replace(/[\\/:*?"<>|]+/g, "-")}.pdf`;
}

export function useSignedCopy(docs: SalesDoc[] | null, ds: DocumentSettings) {
  const project = useEditor((s) => s.project);
  const business = useEditor((s) => s.settings?.business);
  const saveRow = useEditor((s) => s.saveRow);
  const tried = useRef(new Set<string>());
  useEffect(() => {
    if (!docs || !project || !business) return;
    for (const q of docs) {
      const answer = signedAnswer(q);
      if (!answer || q.projectId !== project.id || tried.current.has(q.id)) continue;
      tried.current.add(q.id);
      void (async () => {
        const id = signedCopyId(q.id);
        if (await db().documents.get(id)) return; // filed already (or deleted on purpose)
        const { renderDocPdf } = await import("./DocPdf");
        const snap = buildDocSnapshot(q, { settings: ds, business, origin: window.location.origin, now: q.updatedAt });
        const blob = await renderDocPdf({
          snap,
          live: { status: q.status, number: q.number, amountPaid: q.amountPaid, balanceDue: q.balanceDue, paidAt: q.paidAt },
          signature: { name: answer.name, image: answer.image, at: answer.at, paymentMethod: clientPayMethodOf(q) },
        });
        if (await db().documents.get(id)) return;
        const fileId = await saveImage(blob, 0, 0);
        const now = nowIso();
        const row: JobDocument = { id, projectId: project.id, name: signedCopyName(q, answer.at), mime: "application/pdf", size: blob.size, fileId, createdAt: now, updatedAt: now };
        await saveRow("documents", row);
      })().catch(() => tried.current.delete(q.id));
    }
  }, [docs, ds, project, business, saveRow]);
}
