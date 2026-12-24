import { describe, expect, it } from "vitest";
import { symbolPathD } from "../src/lib/symbols";

describe("symbolPathD", () => {
  it("gives each shape its own outline", () => {
    const d = (s: Parameters<typeof symbolPathD>[0]) => symbolPathD(s, 10);
    expect(d("circle")).toBe("M-10 0a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z");
    expect(d("square")).toBe("M-8.8 -8.8L8.8 -8.8L8.8 8.8L-8.8 8.8Z");
    expect(d("star").match(/[ML]/g)).toHaveLength(10);
    expect(d("diamond").match(/[ML]/g)).toHaveLength(4);
    expect(d("triangle").match(/[ML]/g)).toHaveLength(3);
    expect(d("hexagon").match(/[ML]/g)).toHaveLength(6);
  });
});
