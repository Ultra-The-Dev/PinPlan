// The Model Context Protocol over JSON-RPC 2.0 for the Claude connector (server-only, pure: no HTTP, no globals).
// Stateless Streamable HTTP: every POST carries one message (or a batch) and gets plain JSON back; no sessions, no
// server-sent events, nothing kept between requests (Cloudflare Workers). The route (src/app/api/mcp/route.ts) does
// HTTP, auth and limits; this file does the protocol: initialize, ping, tools/list, tools/call.

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const LATEST_PROTOCOL_VERSION = PROTOCOL_VERSIONS[0];

export const SERVER_INFO = { name: "northpin", title: "Northpin", version: "1.0.0" };

export const SERVER_INSTRUCTIONS =
  "Northpin is a floor-plan takeoff, estimating and field app for low-voltage and electrical contractors. A job has plans (one sheet per floor) with devices (pins) placed on them; counts come only from those pins. " +
  "Finding things: search (jobs by client, address, email, phone or label; tasks; RFIs; for the office quotes, invoices and change orders by number or client) or list_jobs, then get_job (client contact, status, products, closets, job health with the next step, takeoff per floor). " +
  "Plans and devices: list_floors, get_floor_plan (the plan image and its pins), list_pins (every device with room, product, cables, closet, install status; filter by floor, type or room), get_wiring (home runs per closet, cable feet, LED runs), get_install_progress, list_device_types. " +
  "Field: list_tasks / get_task, list_photos / get_photo (get_photo shows the picture), list_checklists / get_checklist, list_daily_logs / get_daily_log, list_forms / get_form, list_rfis / get_rfi, get_schedule (look-ahead), list_files. " +
  "Office only (owner and admins): get_job_estimate, list_quotes / get_quote, list_invoices / get_invoice, list_documents, get_job_billing, list_change_orders / get_change_order, list_price_list; get_company is for everyone (invoicing settings for the office). " +
  "Changes: add_pins (x/y as fractions of the plan image from the top-left, or none for a staging row), update_pins, delete_pins, set_job_product, add_task, add_job_note (a new daily log entry), set_job_status (office), and for the office set_estimate_prices (the job's Money › Pricing step: change a line's price, quantity or text, include optional lines, remove any line or reset it, add charges), create_draft_quote, update_draft_quote (edit, add, delete and move a draft's lines; title, notes, discount) and delete_draft_quote. Writes that add take a request_id so a retry doesn't make a second copy. " +
  "delete_pins, update_draft_quote, delete_draft_quote and set_estimate_prices take preview: true, which returns exactly what would change (before and after) and saves nothing. Show the person the preview and get their OK before applying; the owner asked to confirm every change. " +
  "Walking a job: list_floors → get_floor_plan → add_pins → update_pins → set_job_product → get_job_estimate → create_draft_quote. LED strips are drawn as runs in the app, not pins. " +
  "Lists page with limit/offset: answers carry total and, when there is more, next_offset. Absent fields mean none. Every record has a link into the Northpin app. What can be deleted: pins, draft quotes and lines on a draft quote (and lines on a job's pricing). Never from here: issuing, sending or emailing a document, changing or deleting a finalized or sent one, payments, jobs or photos.";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface JsonSchema {
  type: "object" | "string" | "integer" | "number" | "boolean" | "array";
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  enum?: string[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: JsonSchema;
  maxItems?: number;
  default?: Json;
}

export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface Tool<C> {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema & { type: "object" };
  annotations: { title?: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  run(args: Record<string, unknown>, ctx: C): Promise<ToolResult>;
}

export const toolError = (text: string): ToolResult => ({ isError: true, content: [{ type: "text", text }] });
/** `v` without null / undefined object fields (nested too): answers stay small, and absent means "none". */
export function compact<T>(v: T): T {
  if (Array.isArray(v)) return v.map(compact) as T;
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = compact(x);
  return out as T;
}

/** A tool's answer: compact JSON text (no indentation) and the same object as structured content. */
export const toolOk = (data: Record<string, unknown>): ToolResult => {
  const c = compact(data);
  return { content: [{ type: "text", text: JSON.stringify(c) }], structuredContent: c };
};

// ---------------------------------------------------------------- argument checking (the subset of JSON Schema used here)

/** Problems with `value` against `schema` (empty when it fits). Only the keywords the tools use are understood. */
export function validate(schema: JsonSchema, value: unknown, path = "arguments"): string[] {
  const errs: string[] = [];
  const t = schema.type;
  if (t === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path} must be an object`];
    const o = value as Record<string, unknown>;
    for (const r of schema.required ?? []) if (o[r] === undefined || o[r] === null) errs.push(`${path}.${r} is required`);
    for (const [k, v] of Object.entries(o)) {
      const sub = schema.properties?.[k];
      if (!sub) {
        if (schema.additionalProperties === false) errs.push(`${path}.${k} is not a known field`);
        continue;
      }
      if (v === undefined || v === null) continue;
      errs.push(...validate(sub, v, `${path}.${k}`));
    }
    return errs;
  }
  if (t === "array") {
    if (!Array.isArray(value)) return [`${path} must be a list`];
    if (schema.maxItems != null && value.length > schema.maxItems) errs.push(`${path} has more than ${schema.maxItems} items`);
    if (schema.items) value.slice(0, 200).forEach((v, i) => errs.push(...validate(schema.items!, v, `${path}[${i}]`)));
    return errs;
  }
  if (t === "string") {
    if (typeof value !== "string") return [`${path} must be text`];
    if (schema.minLength != null && value.trim().length < schema.minLength) errs.push(`${path} is too short`);
    if (schema.maxLength != null && value.length > schema.maxLength) errs.push(`${path} is longer than ${schema.maxLength} characters`);
    if (schema.enum && !schema.enum.includes(value)) errs.push(`${path} must be one of: ${schema.enum.join(", ")}`);
    return errs;
  }
  if (t === "integer" || t === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return [`${path} must be a number`];
    if (t === "integer" && !Number.isInteger(value)) errs.push(`${path} must be a whole number`);
    if (schema.minimum != null && value < schema.minimum) errs.push(`${path} must be at least ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) errs.push(`${path} must be at most ${schema.maximum}`);
    return errs;
  }
  if (t === "boolean" && typeof value !== "boolean") return [`${path} must be true or false`];
  return errs;
}

// ---------------------------------------------------------------- JSON-RPC

export const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

export interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const rpcError = (id: string | number | null, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

/** The version to answer `initialize` with: the client's when we speak it, otherwise our newest. */
export function negotiateVersion(requested: unknown): string {
  return typeof requested === "string" && (PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
}

const validId = (id: unknown): id is string | number => (typeof id === "string" && id.length <= 200) || (typeof id === "number" && Number.isFinite(id));

/**
 * Handle one JSON-RPC message. Returns the response, or null for a notification (or a response the client sent us),
 * which the route answers with 202 Accepted.
 */
export async function handleMessage<C>(msg: unknown, tools: Tool<C>[], ctx: C, log: (e: unknown) => void = () => undefined): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return rpcError(null, RPC.invalidRequest, "Invalid request");
  const m = msg as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
  if (m.jsonrpc !== "2.0") return rpcError(validId(m.id) ? m.id : null, RPC.invalidRequest, "Invalid request: jsonrpc must be \"2.0\"");
  // A response from the client (we never ask it anything): nothing to do.
  if (m.method === undefined && ("result" in m || "error" in m)) return null;
  if (typeof m.method !== "string") return rpcError(validId(m.id) ? m.id : null, RPC.invalidRequest, "Invalid request: no method");
  const isNotification = m.id === undefined;
  if (!isNotification && !validId(m.id)) return rpcError(null, RPC.invalidRequest, "Invalid request: bad id");
  const id = isNotification ? null : (m.id as string | number);
  const params = m.params && typeof m.params === "object" && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};

  if (isNotification) return null; // notifications/initialized, notifications/cancelled, …: nothing to keep (stateless)

  switch (m.method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiateVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        },
      };
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) },
      };
    case "tools/call": {
      const name = params.name;
      const tool = typeof name === "string" ? tools.find((t) => t.name === name) : undefined;
      if (!tool) return rpcError(id, RPC.invalidParams, `Unknown tool: ${typeof name === "string" ? name.slice(0, 100) : "(none)"}`);
      const args = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
      const problems = validate(tool.inputSchema, args);
      // Bad arguments come back as a tool error, so the model can see what to fix and try again.
      if (problems.length) return { jsonrpc: "2.0", id, result: toolError(`Invalid arguments: ${problems.slice(0, 10).join("; ")}.`) };
      try {
        return { jsonrpc: "2.0", id, result: await tool.run(args as Record<string, unknown>, ctx) };
      } catch (e) {
        log(e);
        const text = e instanceof Error && (e as { code?: unknown }).code !== undefined ? e.message : "Something went wrong on Northpin's side. Try again.";
        return { jsonrpc: "2.0", id, result: toolError(text) };
      }
    }
    default:
      return rpcError(id, RPC.methodNotFound, `Method not found: ${m.method.slice(0, 100)}`);
  }
}
