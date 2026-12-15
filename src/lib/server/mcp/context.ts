// What every Claude connector tool shares (server-only): the call's context, the caller's team role (asked once per
// request), the office-only rule, looking up a job, and ids derived from a request_id so retries find what they made.
import type { Project } from "@/lib/types";
import { McpData, ToolError } from "./data";
import type { McpUser } from "./token";

export interface McpContext {
  user: McpUser;
  data: McpData;
  /** The app's origin, for links back into it. */
  site: string;
  now?: () => Date;
}

export const OFFICE_ONLY = "Prices, estimates and quotes are handled by the office in Northpin, and your role on the team is technician. Ask the owner or an admin.";

/** The role is asked once per request; a technician gets a plain refusal for anything with prices. */
const roles = new WeakMap<McpContext, Promise<"owner" | "admin" | "tech" | null>>();
export function roleOf(ctx: McpContext) {
  let r = roles.get(ctx);
  if (!r) {
    r = ctx.data.role(ctx.user.id);
    roles.set(ctx, r);
  }
  return r;
}
export async function requireOffice(ctx: McpContext, message = OFFICE_ONLY) {
  if ((await roleOf(ctx)) === "tech") throw new ToolError(message, "office_only");
}

export async function jobOrFail(ctx: McpContext, jobId: string): Promise<Project> {
  const p = await ctx.data.project(jobId);
  if (!p) throw new ToolError(`No job with id "${jobId}" that you can see. Use list_jobs to find the id.`, "not_found");
  return p;
}

/** The company whose catalog the caller uses, or a plain refusal. */
export async function companyOf(ctx: McpContext): Promise<string> {
  const owner = await ctx.data.billingOwner();
  if (!owner) throw new ToolError("Your account isn't part of a company yet. Finish setting up Northpin in the app first.", "no_access");
  return owner;
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `mcp-` + 20 base64url characters of SHA-256 over the parts: the same for the same inputs, so a retry finds its rows. */
export async function stableId(...parts: string[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\n")));
  return `mcp-${b64url(new Uint8Array(digest)).slice(0, 20)}`;
}

/** Bytes as base64 (no Buffer: the route also runs on Workers). */
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(out);
}
