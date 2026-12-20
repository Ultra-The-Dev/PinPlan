import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The company invoicing settings (src/lib/docSettings.ts) against a stand-in Supabase client: which copy wins when
// this device and the company's copy differ.
const cloud = vi.hoisted(() => ({
  row: null as null | { config: Record<string, unknown>; updated_at: string },
  upserts: [] as Record<string, unknown>[],
}));
vi.mock("@/lib/supabase", () => {
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u1" } } } }) },
    rpc: async (name: string) => (name === "my_billing_owner" ? { data: "u1", error: null } : { data: null, error: { message: "no" } }),
    from: () => ({
      select: () => ({ maybeSingle: async () => ({ data: cloud.row, error: null }) }),
      upsert: async (row: Record<string, unknown>) => {
        cloud.upserts.push(row);
        cloud.row = { config: row.config as Record<string, unknown>, updated_at: row.updated_at as string };
        return { error: null };
      },
    }),
  };
  return { supabaseConfigured: true, getSupabase: () => client };
});

import { db, saveDocumentSettings } from "@/lib/db";
import { getDocSettings, pullDocSettings } from "@/lib/docSettings";
import { normalizeDocSettings } from "@/lib/documents";

const at = (iso: string, depositPct: number) => ({ ...normalizeDocSettings(null), depositPct, updatedAt: iso });

beforeEach(async () => {
  cloud.row = null;
  cloud.upserts = [];
  await db().settings.clear();
});

describe("pullDocSettings", () => {
  it("sends this device's newer saved settings that never reached the company copy, keeping their date", async () => {
    await saveDocumentSettings(at("2026-12-20T10:00:00.000Z", 10));
    cloud.row = { config: at("2026-12-01T00:00:00.000Z", 50), updated_at: "2026-12-01T00:00:00.000Z" };
    await pullDocSettings();
    expect(cloud.upserts).toHaveLength(1);
    expect((cloud.upserts[0].config as { depositPct: number }).depositPct).toBe(10);
    expect(cloud.upserts[0].updated_at).toBe("2026-12-20T10:00:00.000Z");
    expect((await getDocSettings()).depositPct).toBe(10);
  });

  it("takes the company copy when it is newer, and sends nothing", async () => {
    await saveDocumentSettings(at("2026-12-01T00:00:00.000Z", 50));
    cloud.row = { config: at("2026-12-20T10:00:00.000Z", 10), updated_at: "2026-12-20T10:00:00.000Z" };
    await pullDocSettings();
    expect(cloud.upserts).toHaveLength(0);
    expect((await getDocSettings()).depositPct).toBe(10);
  });

  it("the same date both sides: nothing to do", async () => {
    await saveDocumentSettings(at("2026-12-20T10:00:00.000Z", 10));
    cloud.row = { config: at("2026-12-20T10:00:00.000Z", 10), updated_at: "2026-12-20T10:00:00.000Z" };
    await pullDocSettings();
    expect(cloud.upserts).toHaveLength(0);
  });
});
