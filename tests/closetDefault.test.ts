import { describe, expect, it } from "vitest";
import { defaultCloset } from "@/lib/closetDefault";
import type { Closet } from "@/lib/types";

const closet = (id: string, sheetId: string, kind = "equipment") => ({ id, projectId: "p", sheetId, kind, x: 0.5, y: 0.5, name: id }) as unknown as Closet;
const pin = (sheetId: string, deviceTypeId: string, closetId: string | null) => ({ sheetId, deviceTypeId, closetId });

describe("defaultCloset", () => {
  // Ids sort so that the second closet comes first, as on the job where it went wrong.
  const basement = closet("R-basement", "b");
  const laundry = closet("8-laundry", "f2");
  const closets = [laundry, basement];

  it("follows where the same kind of device runs on that floor, then on the job", () => {
    const pins = [pin("f1", "led", "R-basement"), pin("f2", "led", "8-laundry"), pin("f2", "led", "8-laundry"), pin("f2", "led", "8-laundry")];
    expect(defaultCloset(closets, "f1", "led", pins)?.id).toBe("R-basement");
    expect(defaultCloset(closets, "f2", "led", pins)?.id).toBe("8-laundry");
    // No LED on the attic yet: most LEDs on the job run to the laundry room.
    expect(defaultCloset(closets, "attic", "led", pins)?.id).toBe("8-laundry");
  });

  it("a camera on the laundry floor still goes where the job's cameras run", () => {
    const pins = [pin("f1", "cam", "R-basement"), pin("f2", "led", "8-laundry")];
    expect(defaultCloset(closets, "f2", "cam", pins)?.id).toBe("R-basement");
  });

  it("a new kind of device follows its category, then the job's main closet, not the floor's busiest", () => {
    // As on the job: upper-floor LEDs to the laundry room (most pins on that floor), everything else to the basement.
    const cats: Record<string, string> = { led: "lighting", strip: "lighting", cam: "security", motion: "security", wap: "network", new: "smarthome" };
    const pins = [
      ...Array.from({ length: 19 }, () => pin("f2", "led", "8-laundry")),
      pin("f2", "cam", "R-basement"),
      pin("f2", "wap", "R-basement"),
      ...Array.from({ length: 40 }, () => pin("f1", "cam", "R-basement")),
    ];
    const cat = (id: string) => cats[id];
    expect(defaultCloset(closets, "f2", "strip", pins, cat)?.id).toBe("8-laundry");
    expect(defaultCloset(closets, "f2", "motion", pins, cat)?.id).toBe("R-basement");
    expect(defaultCloset(closets, "f2", "new", pins, cat)?.id).toBe("R-basement");
  });

  it("then an equipment closet (this floor first), then any", () => {
    expect(defaultCloset(closets, "b", "tv", [])?.id).toBe("R-basement");
    expect(defaultCloset(closets, "x", "tv", [])?.id).toBe("8-laundry");
    expect(defaultCloset([closet("r", "x", "rack")], "y", "tv", [])?.id).toBe("r");
    expect(defaultCloset([], "y", "tv", [])).toBeUndefined();
  });

  it("ignores deleted closets and pins", () => {
    const gone = { ...basement, deleted: true } as Closet;
    expect(defaultCloset([laundry, gone], "f1", "led", [pin("f1", "led", "R-basement")])?.id).toBe("8-laundry");
  });
});
