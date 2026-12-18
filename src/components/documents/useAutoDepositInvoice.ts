"use client";
// Accept and sign: when a client approves a quote with a deposit (on its link, or on a proposal that became the
// approved quote), draft the deposit invoice right away, with how they said they'd pay. Only a draft: the office checks
// and sends it. Once per quote (a fixed id, and never again after someone deletes it or bills the quote another way).
// Runs in MoneyTab (office only).
import { useEffect, useRef } from "react";
import { autoDepositFor } from "@/lib/autoDeposit";
import { db, nowIso } from "@/lib/db";
import { saveDoc } from "@/lib/docActions";
import { today } from "@/lib/documents";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import type { DocumentSettings, SalesDoc } from "@/lib/types";

export { autoDepositFor };

export function useAutoDepositInvoice(docs: SalesDoc[] | null, ds: DocumentSettings) {
  const tried = useRef(new Set<string>());
  useEffect(() => {
    if (!docs) return;
    for (const q of docs) {
      if (tried.current.has(q.id)) continue;
      const draft = autoDepositFor(q, docs, { now: nowIso(), day: today(), settings: ds });
      if (!draft) continue;
      tried.current.add(q.id);
      void (async () => {
        // Drafted before on this device (even if deleted since): never again.
        if (await db().salesDocs.get(draft.id)) return;
        await saveDoc(draft);
        toast(t("The client approved — a deposit invoice is drafted for you to check and send"), "success");
      })().catch(() => tried.current.delete(q.id));
    }
  }, [docs, ds]);
}
