import type { Metadata } from "next";
import { Suspense } from "react";
import OAuthConsent from "@/components/auth/OAuthConsent";
import { T } from "@/lib/i18n/T";
import { PRODUCT_NAME } from "@/lib/plans";

// Where Supabase Auth's OAuth server sends someone connecting Claude to their account (docs/mcp-connector.md).
// Never in search results (robots.txt keeps crawlers out too).
export const metadata: Metadata = {
  title: `Connect to Claude — ${PRODUCT_NAME}`,
  robots: { index: false, follow: false },
};

export default function OAuthConsentPage() {
  return (
    <Suspense fallback={<p className="p-10 text-center text-slate-500"><T>Loading…</T></p>}>
      <OAuthConsent />
    </Suspense>
  );
}
