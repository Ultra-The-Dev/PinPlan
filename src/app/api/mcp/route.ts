// The Claude connector (docs/mcp-connector.md): Model Context Protocol over stateless Streamable HTTP. POST carries
// JSON-RPC and gets JSON back; there is no event stream to GET. Auth: a Supabase OAuth access token the person approved
// on /oauth/consent; all data is read and written with it (row-level security), never with the service role.
import { siteUrl } from "@/lib/legal";
import { handleMcpPost, methodNotAllowed } from "@/lib/server/mcp/http";
import { anonKey, supabaseUrl } from "@/lib/server/supabaseAdmin";

export async function POST(req: Request) {
  return handleMcpPost(req, { supabaseUrl: supabaseUrl(), anonKey: anonKey(), site: siteUrl() });
}

export async function GET() {
  return methodNotAllowed();
}

export async function DELETE() {
  return methodNotAllowed();
}

export async function PUT() {
  return methodNotAllowed();
}
