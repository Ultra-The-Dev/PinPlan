import { describe, expect, it } from "vitest";
import { ownBytes } from "@/lib/db";

describe("ownBytes", () => {
  it("turns a picked file into a plain Blob with the same bytes and type", async () => {
    const f = new File([new Uint8Array([37, 80, 68, 70])], "plan.pdf", { type: "application/pdf" });
    const b = await ownBytes(f);
    expect(b).not.toBeInstanceOf(File);
    expect(b.type).toBe("application/pdf");
    expect([...new Uint8Array(await b.arrayBuffer())]).toEqual([37, 80, 68, 70]);
  });
  it("leaves a plain Blob as it is", async () => {
    const b = new Blob(["x"], { type: "image/jpeg" });
    expect(await ownBytes(b)).toBe(b);
  });
});
