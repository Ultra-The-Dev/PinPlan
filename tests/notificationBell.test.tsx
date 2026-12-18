// @vitest-environment jsdom
// The header bell: loads once (not in a loop), shows the unread count, opens the deposit draft and marks it read.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const selects: number[] = [];
const updates: { values: unknown; ids: string[] }[] = [];
const pushed: string[] = [];
let role: "owner" | "tech" = "owner";
const rows = [
  { id: "n1", project_id: "job1", kind: "client_approved", ref: "p:x", params: { client: "Test Client", number: "Q-0012", total: 1300, currency: "USD", paymentMethod: "zelle", invoiceId: "deposit-q1" }, read_at: null, created_at: "2026-12-18T15:00:00.000Z" },
  { id: "n2", project_id: "job2", kind: "client_declined", ref: "d:y", params: { signer: "Sam" }, read_at: "2026-12-18T16:00:00.000Z", created_at: "2026-12-17T15:00:00.000Z" },
];

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: (h: string) => pushed.push(h) }) }));
vi.mock("@/lib/sync", () => ({ useSyncStatus: () => ({ signedIn: true, userId: "u1" }) }));
vi.mock("@/lib/team", () => ({ useRole: () => role }));
vi.mock("@/lib/toast", () => ({ toast: () => undefined }));
vi.mock("@/lib/supabase", () => ({
  getSupabase: () => ({
    from: () => ({
      select: () => ({
        order: () => ({
          limit: async () => {
            selects.push(Date.now());
            return { data: rows, error: null };
          },
        }),
      }),
      update: (values: unknown) => ({
        in: async (_c: string, ids: string[]) => {
          updates.push({ values, ids });
          return { error: null };
        },
      }),
    }),
  }),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  selects.length = 0;
  updates.length = 0;
  pushed.length = 0;
  role = "owner";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
};

describe("notification bell", () => {
  it("loads once, shows the unread count, and opens the deposit draft", async () => {
    const { default: NotificationBell } = await import("@/components/NotificationBell");
    act(() => root.render(<NotificationBell />));
    await settle();
    expect(selects).toHaveLength(1);
    const bell = host.querySelector("[data-testid=notification-bell]") as HTMLButtonElement;
    expect(bell.textContent).toBe("1");
    act(() => bell.click());
    expect(host.textContent).toContain("Test Client approved Q-0012");
    expect(host.textContent).toContain("Paying by Zelle");
    expect(host.textContent).toContain("Sam declined the quote");
    const first = host.querySelector("[role=menuitem]") as HTMLButtonElement;
    act(() => first.click());
    await settle();
    expect(pushed).toEqual(["/project?id=job1&tab=money&step=invoices&doc=deposit-q1"]);
    expect(updates.map((u) => u.ids)).toEqual([["n1"]]);
    expect(selects).toHaveLength(1);
  });

  it("isn't shown to technicians", async () => {
    role = "tech";
    const { default: NotificationBell } = await import("@/components/NotificationBell");
    act(() => root.render(<NotificationBell />));
    await settle();
    expect(selects).toHaveLength(0);
    expect(host.innerHTML).toBe("");
  });
});
