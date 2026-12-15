// The Model Context Protocol over JSON-RPC 2.0 for the Claude connector (server-only, pure: no HTTP, no globals).
// Stateless Streamable HTTP: every POST carries one message (or a batch) and gets plain JSON back; no sessions, no
// server-sent events, nothing kept between requests (Cloudflare Workers). The route (src/app/api/mcp/route.ts) does
// HTTP, auth and limits; this file does the protocol: initialize, ping, tools/list, tools/call.

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export const LATEST_PROTOCOL_VERSION = PROTOCOL_VERSIONS[0];

export const SERVER_INFO = { name: "northpin", title: "Northpin", version: "1.0.0" };

export const SERVER_INSTRUCTIONS =
  "Northpin is a floor-plan takeoff and estimating app for low-voltage and electrical contractors. Device counts come only from devices (pins) placed on the job's plans (one plan sheet per floor). " +
  "These tools read jobs, plans, the catalog, the priced estimate and quotes; add pins and update existing ones (never delete them); choose the job's product per device type; and create draft quotes. " +
  "Walking a job: list_floors → get_floor_plan (look at the image, pick x/y as fractions of its width and height from the top-left corner) → add_pins (or leave out x/y: the pins go in a staging row along the top edge for the person to drag into place) → update_pins → set_job_product → get_job_estimate → create_draft_quote. " +
  "Use list_device_types for the company's device types (letter codes such as C, W) and the products available for each. LED strips are drawn as runs in the app, not pins. " +
  "Drafts have no number and are not sent: the office reviews, finalizes and sends them in the Northpin app.";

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
export const toolOk = (data: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data });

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
