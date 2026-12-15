// A copy of Supabase Auth's OAuth server metadata on our own host, for MCP clients that look for it here rather than
// following the protected resource metadata to Supabase (docs/mcp-connector.md). 404 while the OAuth server is off.
import { connection } from "next/server";
import { authServerMetadataResponse } from "@/lib/server/mcp/http";
import { supabaseUrl } from "@/lib/server/supabaseAdmin";

export async function GET() {
  await connection();
  return authServerMetadataResponse({ supabaseUrl: supabaseUrl() });
}
