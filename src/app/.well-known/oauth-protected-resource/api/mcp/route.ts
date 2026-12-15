// OAuth protected resource metadata (RFC 9728) at the path-specific location for /api/mcp (docs/mcp-connector.md).
import { connection } from "next/server";
import { siteUrl } from "@/lib/legal";
import { resourceMetadataResponse } from "@/lib/server/mcp/http";
import { supabaseUrl } from "@/lib/server/supabaseAdmin";

export async function GET() {
  await connection();
  return resourceMetadataResponse({ supabaseUrl: supabaseUrl(), site: siteUrl() });
}
