// Organising an invoice into sections in the document editor (local-only): add and rename sections, move a line to
// another section, move a whole section, "Group by category" for typed lines, and a subtotal per section — in the
// editor and the preview, on a desktop and a phone (390 px).
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.SHOTS_DIR;

async function addSection(page: Page, title: string) {
  await page.getByRole("button", { name: "Add section", exact: true }).click();
  await page.getByLabel("Section heading", { exact: true }).last().fill(title);
}
async function addItem(page: Page, desc: string, price: string) {
  await page.getByRole("button", { name: "Add item", exact: true }).click();
  await page.getByLabel("Description", { exact: true }).last().fill(desc);
  await page.getByLabel(`Unit price: ${desc}`).fill(price);
}
const headingValues = (page: Page) => page.getByLabel("Section heading", { exact: true }).evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));

async function newInvoice(page: Page, address: string) {
  await page.goto("/jobs");
  await page.getByRole("button", { name: "New job" }).first().click();
  await page.getByLabel("Job address").fill(address);
  await page.getByLabel("Client name").fill("E2E Sections Client");
  await page.getByRole("button", { name: /Create & upload plans/ }).click();
  await expect(page).toHaveURL(/\/project\?id=.+/);
  const id = new URL(page.url()).searchParams.get("id")!;
  await page.goto(`/project?id=${encodeURIComponent(id)}&tab=money&step=invoices`);
  await page.getByRole("button", { name: "Blank invoice" }).first().click();
  await expect(page.getByRole("button", { name: "Add section", exact: true })).toBeVisible();
}

test("invoice sections: rename, move a line and a section, a subtotal per section (desktop and phone)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await newInvoice(page, "200 Example Ave");
  // New documents show each section's subtotal.
  await expect(page.getByLabel("Show each section's subtotal")).toBeChecked();

  await addSection(page, "Security");
  await addItem(page, "Door contact", "45");
  await addSection(page, "Network");
  await addItem(page, "Wi-Fi access point", "199");
  await addItem(page, "Outdoor camera", "249.99");
  await addSection(page, "Surveillance");

  // Rename a heading by typing in it, and move the camera (put under Network by mistake) to Surveillance.
  await page.getByLabel("Section heading", { exact: true }).nth(1).fill("Networking");
  await page.getByLabel("Move to section: Outdoor camera").selectOption({ label: "Surveillance" });

  const subtotal = (label: string) => page.getByText(label, { exact: true }).first();
  for (const s of ["Security subtotal", "Networking subtotal", "Surveillance subtotal"]) await expect(subtotal(s)).toBeVisible();
  const editorRow = (label: string) => page.locator("div").filter({ has: page.getByText(label, { exact: true }) }).last();
  await expect(editorRow("Networking subtotal")).toContainText("$199.00");
  await expect(editorRow("Surveillance subtotal")).toContainText("$249.99");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-desktop.png`, fullPage: true });

  // Turned off: no subtotal rows.
  await page.getByLabel("Show each section's subtotal").uncheck();
  await expect(page.getByText("Security subtotal", { exact: true })).toHaveCount(0);
  await page.getByLabel("Show each section's subtotal").check();
  await expect(subtotal("Security subtotal")).toBeVisible();

  // Phone: the same rows; "Move to section" is on every line; a heading moves with its lines.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(subtotal("Surveillance subtotal")).toBeVisible();
  await expect(page.getByLabel("Move to section: Door contact")).toBeVisible();
  await page.getByRole("button", { name: "Move up: Surveillance" }).click();
  expect(await headingValues(page)).toEqual(["Security", "Surveillance", "Networking"]);
  await page.getByLabel("Section heading", { exact: true }).nth(1).scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-phone.png` });
  expect(errors).toEqual([]);
});

test("Group by category sorts typed lines into Security, Surveillance, Network… Pre-wire & cabling, Labor (phone)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await newInvoice(page, "300 Example Ave");
  await addItem(page, "Outdoor camera", "249.99");
  await addItem(page, "Labor — install", "500");
  await addItem(page, "Wi-Fi access point", "199");
  await addItem(page, "Door contact", "45");
  await addItem(page, "Cat6 home runs", "300");
  await page.getByRole("button", { name: "Group by category" }).click();
  expect(await headingValues(page)).toEqual(["Security", "Surveillance", "Network", "Pre-wire & cabling", "Labor"]);
  await expect(page.getByText("Pre-wire & cabling subtotal", { exact: true }).first()).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/editor-grouped-phone.png`, fullPage: true });
  // Undo puts the lines back as they were.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Section heading", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
