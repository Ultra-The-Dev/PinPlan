// Job videos (pre-wire on record), local-only like smoke.spec.ts: a short clip added on the Photos tab shows in the grid
// with a play badge and its length, opens in the viewer and plays; a clip over 2 minutes is refused with a clear message.
// Fixtures (made with ffmpeg; VP9 in MP4 so Playwright's Chromium, which has no H.264, can decode them):
//   e2e/fixtures/prewire-3s.mp4    3 s, 320×240
//   e2e/fixtures/too-long-130s.mp4 2 min 10 s, 64×48
import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIXTURES = path.join(__dirname, "fixtures");

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && !/Download the React DevTools/i.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

async function newJob(page: Page): Promise<string> {
  await page.goto("/offline");
  await page.evaluate(() => {
    localStorage.setItem("pinplan.demo", "true");
    localStorage.setItem("pinplan.lang", "en");
    localStorage.setItem("pinplan.photoLocation", "off");
    localStorage.setItem("pinplan.tour", JSON.stringify({ v: 1, tours: {}, tips: {}, tipsOff: true, offerAnswered: true }));
  });
  await page.goto("/jobs");
  await page.getByRole("button", { name: "New job" }).first().click();
  await page.getByLabel("Job address").fill("7 Pre-wire Lane");
  await page.getByRole("button", { name: /Create & upload plans/ }).click();
  await expect(page).toHaveURL(/\/project\?id=.+&tab=plan&manage=1/);
  return new URL(page.url()).searchParams.get("id")!;
}

test("a recorded clip shows in the photo grid with a play badge and plays in the viewer", async ({ page }) => {
  const errors = watchErrors(page);
  const id = await newJob(page);
  await page.goto(`/project?id=${id}&tab=photos`);
  await expect(page.getByRole("button", { name: "Record video" }).first()).toBeVisible();

  await page.getByTestId("photo-file-input").setInputFiles(path.join(FIXTURES, "prewire-3s.mp4"));
  await expect(page.getByText("1 video added. It uploads in the background.")).toBeVisible();

  const tile = page.locator('button[data-video="1"]');
  await expect(tile).toHaveCount(1);
  await expect(tile.getByTestId("video-duration")).toHaveText("0:03");
  await expect(tile).toHaveAccessibleName("Play video: 0:03");
  // The poster frame was made and shows in the tile.
  await expect(tile.locator("img")).toHaveAttribute("src", /^blob:/);

  await tile.click();
  const dialog = page.getByRole("dialog", { name: "Video" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("video-details")).toContainText("Video · 0:03");
  // A video has no mark-up.
  await expect(dialog.getByRole("button", { name: "Mark up" })).toHaveCount(0);
  const video = dialog.getByTestId("photo-video");
  await expect(video).toHaveAttribute("src", /^blob:/);
  await expect(video).toHaveAttribute("controls", "");
  const played = await video.evaluate(async (el) => {
    const v = el as HTMLVideoElement;
    v.muted = true;
    await v.play();
    await new Promise((r) => setTimeout(r, 1200));
    return { time: v.currentTime, duration: v.duration, error: v.error?.code ?? null };
  });
  expect(played.error).toBeNull();
  expect(played.time).toBeGreaterThan(0.3);
  expect(Math.round(played.duration)).toBe(3);

  // Tag it like a photo (Pre-wire): it filters with the photos.
  await dialog.getByLabel("New tag").fill("Pre-wire");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Remove tag Pre-wire" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).first().click();
  await expect(tile).toContainText("Pre-wire");

  // It stays after a reload (stored on this device, works offline).
  await page.reload();
  await expect(page.locator('button[data-video="1"]').getByTestId("video-duration")).toHaveText("0:03");
  expect(errors).toEqual([]);
});

test("a clip over 2 minutes or 50 MB is refused with a clear message", async ({ page }, testInfo) => {
  const errors = watchErrors(page);
  const id = await newJob(page);
  await page.goto(`/project?id=${id}&tab=photos`);
  await page.getByTestId("photo-file-input").setInputFiles(path.join(FIXTURES, "too-long-130s.mp4"));
  await expect(page.getByText(/too-long-130s\.mp4: Videos can be at most 2 minutes long/)).toBeVisible();
  const huge = testInfo.outputPath("huge.mp4");
  writeFileSync(huge, Buffer.alloc(51 * 1024 * 1024));
  await page.getByTestId("photo-file-input").setInputFiles(huge);
  await expect(page.getByText(/huge\.mp4: Videos can be at most 50 MB/)).toBeVisible();
  await expect(page.locator('button[data-video="1"]')).toHaveCount(0);
  await expect(page.getByText("No photos yet")).toBeVisible();
  expect(errors).toEqual([]);
});
