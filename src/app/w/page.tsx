import type { Metadata } from "next";
import { Suspense } from "react";
import CrewLog from "@/components/crew/CrewLog";

export const metadata: Metadata = { title: "Employee log", robots: { index: false, follow: false } };

export default function EmployeeLogPage() {
  return (
    <div className="flex-1">
      <Suspense fallback={<p className="p-10 text-center text-slate-500">Loading…</p>}>
        <CrewLog />
      </Suspense>
    </div>
  );
}
