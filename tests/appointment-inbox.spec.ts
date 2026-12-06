import { test, expect, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";

const base = "http://127.0.0.1:3100";
// Status groups and paging exactly as GET /v1/appointment-inbox implements
// them in mediqueue-backend (backend/entities.py): ACTIVE and INVALID are
// groups, any other value is one status, and limit/offset page the result.
const GROUPS: Record<string, string[]> = {
  ACTIVE: ["PENDING", "BOOKED", "CHECKED_IN"],
  INVALID: ["REJECTED", "CANCELLED", "NO_SHOW"],
};
const PAGE_SIZE = 6;

const activeTab = (page: Page) =>
  page.getByRole("tab", { name: /Active appointments/ });
const invalidTab = (page: Page) =>
  page.getByRole("tab", { name: /Invalid appointments/ });

test("staff reviews requests, records attendance, searches and reaches later pages", async ({
  page,
  context,
}) => {
  await context.addCookies([
    { name: "mq_access", value: "fixture-access", url: base },
    { name: "mq_language", value: "en", url: base },
  ]);
  const rows = Array.from({ length: 22 }, (_, i) => ({
    id: `appointment-${i}`,
    patient_name: i === 0 ? "Chamath Patient" : `Patient ${i}`,
    patient_ref: `MRN-${i}`,
    doctor: "Dr Perera",
    room: "Consultation 1",
    starts_at: "2026-12-01T04:30:00Z",
    timezone: "Asia/Colombo",
    status: i < 2 ? "PENDING" : "BOOKED",
    source: "PATIENT",
    review_reason: "",
    reviewed_at: null as string | null,
  }));
  const requestedLimits = new Set<number>();
  await page.route("**/api/backend/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/appointment-inbox")) {
      const q = url.searchParams.get("q") || "",
        status = url.searchParams.get("status") || "";
      const accepted = GROUPS[status] ?? (status ? [status] : null);
      const filtered = rows.filter(
        (r) =>
          (!q || r.patient_name.toLowerCase().includes(q.toLowerCase())) &&
          (!accepted || accepted.includes(r.status)),
      );
      const counts: Record<string, number> = {};
      rows.forEach((r) => (counts[r.status] = (counts[r.status] || 0) + 1));
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || 20);
      requestedLimits.add(limit);
      return route.fulfill({
        json: {
          items: filtered.slice(offset, offset + limit),
          total: filtered.length,
          counts,
        },
      });
    }
    if (route.request().method() === "PATCH") {
      const row = rows.find((r) => url.pathname.endsWith(`/${r.id}`))!;
      const payload = route.request().postDataJSON();
      row.status = payload.status;
      row.review_reason = payload.reason;
      row.reviewed_at = "2026-10-05T10:00:00Z";
      return route.fulfill({ json: row });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/dashboard?resource=appointments");

  // The Active tab count and the list agree: 22 active requests, first page of 6.
  await expect(activeTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(activeTab(page)).toContainText("22");
  await expect(page.locator(".appointment-row")).toHaveCount(PAGE_SIZE);
  await expect(page.locator(".appointment-pagination")).toContainText(
    "Total appointments: 22 · Page 1",
  );
  await expect(
    page.locator(".appointment-inbox").getByText("No appointments found"),
  ).toHaveCount(0);
  expect([...requestedLimits]).toContain(PAGE_SIZE);

  const row = page
    .locator(".appointment-row")
    .filter({ hasText: "Chamath Patient" });
  for (const action of ["Approve", "Mark arrived", "Complete"]) {
    await row.getByRole("button", { name: action, exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: action, exact: true })
      .click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
  }
  // A completed visit leaves the active list and the active count.
  await expect(row).toHaveCount(0);
  await expect(activeTab(page)).toContainText("21");

  const rejected = page.locator(".appointment-row").filter({
    has: page.getByRole("heading", { name: "Patient 1", exact: true }),
  });
  await rejected.getByRole("button", { name: "Reject", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Reject", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByLabel("Rejection reason")
    .fill("Please select a later session");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(rejected).toHaveCount(0);
  await expect(activeTab(page)).toContainText("20");
  await expect(invalidTab(page)).toContainText("1");

  // The rejection and its reason are listed under Invalid appointments.
  await invalidTab(page).click();
  await expect(page.locator(".appointment-row")).toHaveCount(1);
  await expect(rejected).toContainText("Rejected");
  await expect(rejected).toContainText("Please select a later session");

  // The completed visit is still reachable through its own status.
  await page
    .getByLabel("Appointment status", { exact: true })
    .selectOption("COMPLETED");
  await expect(page.locator(".appointment-row")).toHaveCount(1);
  await expect(row).toContainText("Completed");

  // 20 active appointments page as 6 + 6 + 6 + 2.
  await page
    .getByLabel("Appointment status", { exact: true })
    .selectOption("ACTIVE");
  await expect(page.locator(".appointment-row")).toHaveCount(PAGE_SIZE);
  const next = page.getByRole("button", { name: "Next appointments page" });
  for (let i = 0; i < 3; i += 1) {
    await expect(next).toBeEnabled();
    await next.click();
  }
  await expect(page.locator(".appointment-row")).toHaveCount(2);
  await expect(page.locator(".appointment-list")).toContainText("Patient 21");
  await expect(page.locator(".appointment-pagination")).toContainText(
    "Total appointments: 20 · Page 4",
  );
  await expect(next).toBeDisabled();

  // Search returns to the first page of matches.
  const search = page.getByRole("textbox", { name: "Search appointments" });
  await search.fill("Patient 21");
  await expect(page.locator(".appointment-row")).toHaveCount(1);
  await expect(page.locator(".appointment-pagination")).toContainText("Page 1");
  await search.fill("Chamath");
  await expect(page.locator(".appointment-row")).toHaveCount(0);
  await expect(
    page.locator(".appointment-inbox").getByText("No appointments found"),
  ).toBeVisible();

  await mkdir("artifacts/ui", { recursive: true });
  await search.fill("");
  await expect(page.locator(".appointment-row")).toHaveCount(PAGE_SIZE);
  await page.screenshot({
    path: "artifacts/ui/appointments-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
  await page.screenshot({
    path: "artifacts/ui/appointments-mobile.png",
    fullPage: true,
  });
});
