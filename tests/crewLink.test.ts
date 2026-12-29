// Employee log: the crew's view (no prices, no client), ticks with who and when, and the /api/crew route.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crewLog, crewRooms, crewTick, crewView } from "@/lib/crewLink";
import { resetState } from "@/lib/installProgress";
import type { InstallState, Marker } from "@/lib/types";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const T0 = "2026-12-01T10:00:00.000Z";
const SENT = "2026-12-02T09:00:00.000Z";

const mk = (id: string, over: Partial<Marker> = {}): Marker => ({
  id, projectId: "p1", sheetId: "s1", deviceTypeId: "cam-indoor", x: 0.5, y: 0.5, label: id, room: "Hall", mount: "ceiling",
  wireType: "Cat6", tentative: false, notes: "", createdAt: T0, updatedAt: T0, ...over,
});

describe("crewView", () => {
  const view = () =>
    crewView({
      address: "1 Test St",
      sentAt: SENT,
      sheets: [{ id: "s1", name: "1st floor", url: "u", width: 100, height: 80 }],
      markers: [
        mk("a", { wires: ["HDMI", "Cat6"], closetId: "c1", notes: "Mark it A1" }),
        mk("b", { createdAt: "2026-12-03T00:00:00.000Z" }),
        mk("c", { tentative: true }),
        mk("d", { deleted: true }),
        mk("e", { sheetId: "gone" }),
        mk("f", { createdAt: "2026-12-03T00:00:00.000Z", install: { status: "roughed", by: "Ivan", at: SENT } }),
      ],
      types: [{ id: "cam-indoor", name: "Indoor camera", symbol: "C", shape: "star", color: "#dc2626", kind: "device" }],
      closets: [{ id: "c1", name: "Basement rack" }],
    });

  it("a looped spot names the pin it loops from, so the page draws the line; a hidden source draws none", () => {
    const v = crewView({
      address: "",
      sentAt: SENT,
      sheets: [{ id: "s1", name: "1st floor", url: "u", width: 100, height: 80 }],
      markers: [mk("s14", { label: "S14" }), mk("s15", { loopFrom: "s14", wireType: "None" }), mk("x", { loopFrom: "c" }), mk("c", { tentative: true })],
      types: [{ id: "cam-indoor", name: "Indoor camera", symbol: "C", shape: "star", color: "#dc2626", kind: "device" }],
      closets: [],
    });
    const by = (id: string) => v.devices.find((d) => d.id === id)!;
    expect(by("s15")).toMatchObject({ loopFrom: { id: "s14", label: "S14" }, cables: [] });
    expect(by("s14").loopFrom).toBeNull();
    expect(by("x").loopFrom).toBeNull();
  });

  it("shows placed devices only, with their cables and closet, and nothing about money or the client", () => {
    const v = view();
    expect(v.devices.map((d) => d.id)).toEqual(["a", "b", "f"]);
    const a = v.devices[0];
    expect(a).toMatchObject({ code: "C", shape: "star", typeName: "Indoor camera", cables: ["HDMI", "Cat6"], closet: "Basement rack", notes: "Mark it A1", ran: false, isNew: false });
    const text = JSON.stringify(v);
    for (const word of ["price", "Price", "total", "client", "email", "phone"]) expect(text).not.toContain(word);
  });

  it("flags devices added after the link was sent until they are run", () => {
    const v = view();
    expect(v.devices.find((d) => d.id === "b")!.isNew).toBe(true);
    expect(v.devices.find((d) => d.id === "f")!.isNew).toBe(false);
  });

  it("groups by floor and room", () => {
    const g = crewRooms(view());
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ room: "Hall", ran: 1, total: 3 });
  });
});

describe("crewTick", () => {
  it("marks run with the name and time, and keeps the history", () => {
    const s = crewTick(null, true, "  Ivan   P ", SENT)!;
    expect(s).toMatchObject({ status: "roughed", by: "Ivan P", at: SENT });
    expect(s.history).toEqual([{ status: "roughed", by: "Ivan P", at: SENT, note: "Employee log" }]);
    expect(crewTick(s, true, "Ivan", SENT)).toBeNull();
  });

  it("never moves a device the office has taken further, and unticks only a tick made through a link", () => {
    const installed: InstallState = { status: "installed", by: "Office", at: T0, history: [{ status: "installed", by: "Office", at: T0 }] };
    expect(crewTick(installed, true, "Ivan", SENT)).toBeNull();
    expect(crewTick(installed, false, "Ivan", SENT)).toBeNull();
    const byApp: InstallState = { status: "roughed", by: "Tech", at: T0, history: [{ status: "roughed", by: "Tech", at: T0 }] };
    expect(crewTick(byApp, false, "Ivan", SENT)).toBeNull();
    const ticked = crewTick(null, true, "Ivan", T0)!;
    const undone = crewTick(ticked, false, "Ivan", SENT)!;
    expect(undone.status).toBe("planned");
    expect(undone.history!.at(-1)).toMatchObject({ note: "Employee log: unchecked", by: "Ivan" });
  });

  it("an empty name is written as Crew", () => {
    expect(crewTick(null, true, "   ", SENT)!.by).toBe("Crew");
  });
});

describe("crewLog", () => {
  it("lists the crew's ticks by day, newest first, without the app's own changes", () => {
    const a = crewTick(null, true, "Ivan", "2026-12-05T15:00:00.000Z")!;
    const b = crewTick(crewTick(null, true, "Oleg", "2026-12-04T15:00:00.000Z")!, false, "Oleg", "2026-12-05T16:00:00.000Z")!;
    const c: InstallState = { status: "installed", history: [{ status: "installed", by: "Office", at: "2026-12-05T17:00:00.000Z" }] };
    const log = crewLog([mk("a", { install: a }), mk("b", { install: b }), mk("c", { install: c })], (iso) => iso.slice(0, 10));
    expect(log.map((d) => d.day)).toEqual(["2026-12-05", "2026-12-04"]);
    expect(log[0].entries.map((e) => [e.markerId, e.by, e.checked])).toEqual([["b", "Oleg", false], ["a", "Ivan", true]]);
  });
});

describe("resetState", () => {
  it("leaves one Reset entry saying who and when", () => {
    expect(resetState("Olga", SENT)).toEqual({ status: "planned", by: "Olga", at: SENT, photoIds: [], test: null, history: [{ status: "planned", by: "Olga", at: SENT, note: "Reset" }] });
  });
});

// ---------------------------------------------------------------- the route

const SB = "https://sb.example.co";
const TOKEN = "crewlinktoken0000000001";

describe("/api/crew", () => {
  let markers: Record<string, unknown>[];
  let patches: { path: string; body: Record<string, unknown> }[];
  let signed: string[][];
  let canWrite: boolean;
  let linkStatus: string;

  beforeEach(() => {
    vi.resetModules();
    patches = [];
    signed = [];
    canWrite = true;
    linkStatus = "active";
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SB);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    markers = [
      { id: "m1", project_id: "p1", sheet_id: "s1", device_type_id: "cam-indoor", x: 0.2, y: 0.3, label: "CAM-1", room: "Hall", mount: "ceiling", wire_type: "Cat6", tentative: false, notes: "", deleted: false, created_at: T0, updated_at: T0 },
      { id: "m2", project_id: "p1", sheet_id: "s1", device_type_id: "cam-indoor", x: 0.4, y: 0.3, label: "CAM-2", room: "Hall", mount: "ceiling", wire_type: "Cat6", tentative: true, notes: "", deleted: false, created_at: T0, updated_at: T0 },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(input instanceof Request ? input.url : input));
        const method = init?.method ?? "GET";
        if (u.pathname === "/rest/v1/crew_links" && method === "GET")
          return Response.json(linkStatus === "active" && u.searchParams.get("id") === `eq.${TOKEN}` ? [{ id: TOKEN, project_id: "p1", created_at: SENT }] : []);
        if (u.pathname === "/rest/v1/crew_links") {
          patches.push({ path: u.pathname + u.search, body: JSON.parse(String(init!.body)) });
          return new Response(null, { status: 204 });
        }
        if (u.pathname === "/rest/v1/projects") return Response.json([{ id: "p1", address: "1 Test St", client_name: "Secret Client", client_email: "x@y.z" }]);
        if (u.pathname === "/rest/v1/rpc/billing_owner") return Response.json("owner-1");
        if (u.pathname === "/rest/v1/rpc/team_can_write") return Response.json(canWrite);
        if (u.pathname === "/rest/v1/sheets") return Response.json([{ id: "s1", project_id: "p1", name: "1st floor", image_id: "img1", image_path: "p2/other", width: 100, height: 80, deleted: false, updated_at: T0 }]);
        if (u.pathname === "/rest/v1/closets") return Response.json([]);
        if (u.pathname === "/rest/v1/device_types") return Response.json([{ id: "cam-indoor", owner_id: "owner-1", name: "Cam", symbol: "C", color: "#f00", unit_price: 999, category: "security", kind: "device", updated_at: T0 }]);
        if (u.pathname === "/rest/v1/markers" && method === "PATCH") {
          const id = u.searchParams.get("id")!.slice(3);
          const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
          patches.push({ path: u.pathname + u.search, body });
          const m = markers.find((x) => x.id === id)!;
          if (u.searchParams.get("updated_at") !== `eq.${m.updated_at}`) return Response.json([]);
          Object.assign(m, body);
          return Response.json([m]);
        }
        if (u.pathname === "/rest/v1/markers") {
          const id = u.searchParams.get("id");
          return Response.json(id ? markers.filter((m) => `eq.${m.id}` === id) : markers);
        }
        if (u.pathname === "/storage/v1/object/sign/plans") {
          const { paths } = JSON.parse(String(init!.body)) as { paths: string[] };
          signed.push(paths);
          return Response.json(paths.map((p) => ({ path: p, signedURL: `/object/sign/plans/${p}?token=sig` })));
        }
        if (u.pathname === "/rest/v1/rpc/answer_rate_hit") return Response.json(true);
        return new Response("not found", { status: 404 });
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const ip = { "cf-connecting-ip": "203.0.113.7" };
  const post = (body: unknown) => new Request("http://localhost/api/crew", { method: "POST", headers: { ...ip, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("shows the job without prices or client details, signs only this job's plan, and stamps the open", async () => {
    const { GET } = await import("@/app/api/crew/route");
    const r = await GET(new Request(`http://localhost/api/crew?t=${TOKEN}`, { headers: ip }));
    expect(r.status).toBe(200);
    const v = await r.json();
    expect(v.address).toBe("1 Test St");
    expect(v.devices.map((d: { id: string }) => d.id)).toEqual(["m1"]);
    expect(signed).toEqual([["p1/img1"]]);
    const text = JSON.stringify(v);
    for (const word of ["Secret Client", "x@y.z", "999", "unit_price"]) expect(text).not.toContain(word);
    expect(patches.map((p) => Object.keys(p.body)[0])).toEqual(["last_opened_at", "opened_at"]);
  });

  it("answers 404 for unknown or stopped links", async () => {
    const { GET } = await import("@/app/api/crew/route");
    expect((await GET(new Request(`http://localhost/api/crew?t=nope`, { headers: ip }))).status).toBe(404);
    linkStatus = "revoked";
    expect((await GET(new Request(`http://localhost/api/crew?t=${TOKEN}`, { headers: ip }))).status).toBe(404);
  });

  it("ticks with the name and the server's time, skips optional devices, and retries over a change made meanwhile", async () => {
    const { POST } = await import("@/app/api/crew/route");
    // Someone saved m1 between the read and the write: the first write misses, the second lands.
    let first = true;
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(input instanceof Request ? input.url : input));
        if (u.pathname === "/rest/v1/markers" && init?.method === "PATCH" && first) {
          first = false;
          markers[0].updated_at = "2026-12-01T11:00:00.000Z";
        }
        return realFetch(input, init);
      }),
    );
    const r = await POST(post({ t: TOKEN, name: "Ivan", ids: ["m1", "m2", "zz"], checked: true }));
    expect(r.status).toBe(200);
    const out = await r.json();
    expect(out.changed).toBe(1);
    const install = markers[0].install as InstallState;
    expect(install).toMatchObject({ status: "roughed", by: "Ivan" });
    expect(install.history![0].note).toBe("Employee log");
    expect(markers[1].install).toBeUndefined();
    expect(out.view.devices[0].ran).toBe(true);
  });

  it("needs a name, and refuses a company that can't write", async () => {
    const { POST } = await import("@/app/api/crew/route");
    expect((await POST(post({ t: TOKEN, name: " ", ids: ["m1"], checked: true }))).status).toBe(400);
    canWrite = false;
    expect((await POST(post({ t: TOKEN, name: "Ivan", ids: ["m1"], checked: true }))).status).toBe(403);
    expect(markers[0].install).toBeUndefined();
  });
});
