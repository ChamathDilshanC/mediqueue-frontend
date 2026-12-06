import { expect, test, type Page } from "@playwright/test";

// Regression tests: a payment choice is sent only for a booking whose selected
// services have a price. The API answers 409 "The hospital has not added a
// quotation yet" to a payment choice without one, which used to leave a
// successfully booked patient looking at an error.
const center = {
  id: "colombo",
  tenant_id: "hospital",
  name: "Central Hospital · Colombo",
  hospital: "Central Hospital",
  branch: "Colombo",
  address: "10 Hospital Road, Colombo",
  timezone: "Asia/Colombo",
};

async function openBooking(
  page: Page,
  quotation: { name: string; amount: number }[],
) {
  const calls: { path: string; body: unknown }[] = [];
  let booked = false;
  await page.context().addCookies([
    {
      name: "mq_access",
      value: "fixture-access",
      url: "http://127.0.0.1:3100",
    },
    { name: "mq_language", value: "en", url: "http://127.0.0.1:3100" },
  ]);
  await page.route("**/api/backend/patient/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method === "POST")
      calls.push({ path, body: route.request().postDataJSON() });
    if (path.endsWith("/centers")) return route.fulfill({ json: [center] });
    if (path.endsWith("/overview"))
      return route.fulfill({
        json: {
          profiles: [
            {
              id: "patient",
              name: "Nimal Perera",
              tenant_id: "hospital",
              mrn: "MRN-101",
            },
          ],
          appointments: booked
            ? [
                {
                  id: "booking",
                  status: "PENDING",
                  doctor: "Dr. Perera",
                  starts_at: "2027-01-10T04:00:00Z",
                  center: center.name,
                  timezone: "Asia/Colombo",
                },
              ]
            : [],
          records: [],
          ward_stays: [],
        },
      });
    if (path.endsWith("/schedules/colombo"))
      return route.fulfill({
        json: [
          {
            id: "session",
            doctor: "Dr. Perera",
            specialty: "General medicine",
            starts_at: "2027-01-10T04:00:00Z",
            capacity: 10,
            remaining: booked ? 9 : 10,
            already_booked: booked,
            quotation_template: quotation,
          },
        ],
      });
    if (path.endsWith("/appointments") && method === "POST") {
      booked = true;
      return route.fulfill({
        status: 201,
        json: { id: "booking", status: "PENDING" },
      });
    }
    if (path.endsWith("/appointments/booking/payment")) {
      const priced = quotation.length > 0;
      return priced
        ? route.fulfill({
            json: { status: "PAY_AT_HOSPITAL", checkout_url: null },
          })
        : route.fulfill({
            status: 409,
            json: { detail: "The hospital has not added a quotation yet" },
          });
    }
    if (
      path.includes("/doctors/") ||
      path.includes("/schedules/") ||
      path.includes("/queue") ||
      path.endsWith("/tickets")
    )
      return route.fulfill({ json: [] });
    return route.fulfill({
      status: 404,
      json: { detail: "Unexpected fixture request" },
    });
  });
  await page.goto("/patient");
  await page.getByLabel("Hospital / medical center").selectOption("colombo");
  await page.getByRole("button", { name: "Book session", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("Dr. Perera");
  return calls;
}

test("booking without a priced service sends no payment choice and confirms the request", async ({
  page,
}) => {
  const calls = await openBooking(page, []);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Payment method")).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Confirm booking", exact: true })
    .click();
  await expect(
    page.getByText(
      "Appointment requested. The hospital will review it. Track the status under My appointments.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(calls.map((call) => call.path.replace(/.*\/patient\//, ""))).toEqual([
    "appointments",
  ]);
  expect(calls[0].body).toEqual({
    schedule_id: "session",
    quotation_items: [],
  });
});

test("booking with priced services records pay-at-hospital", async ({
  page,
}) => {
  const calls = await openBooking(page, [
    { name: "Consultation", amount: 2500 },
    { name: "ECG", amount: 1500 },
  ]);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Payment method")).toBeVisible();
  await dialog.getByLabel("Pay at the hospital").check();
  await dialog
    .getByRole("button", { name: "Confirm booking", exact: true })
    .click();
  await expect(
    page.getByText("Appointment requested. You can pay at the hospital."),
  ).toBeVisible();
  expect(calls.map((call) => call.path.replace(/.*\/patient\//, ""))).toEqual([
    "appointments",
    "appointments/booking/payment",
  ]);
  expect(calls[0].body).toEqual({
    schedule_id: "session",
    quotation_items: ["Consultation", "ECG"],
  });
  expect(calls[1].body).toEqual({ method: "PAY_AT_HOSPITAL" });
});

test("unselecting every priced service turns the booking into a plain request", async ({
  page,
}) => {
  const calls = await openBooking(page, [
    { name: "Consultation", amount: 2500 },
  ]);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Payment method")).toBeVisible();
  await dialog.getByRole("checkbox", { name: /Consultation/ }).uncheck();
  await expect(dialog.getByText("Payment method")).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Confirm booking", exact: true })
    .click();
  await expect(
    page.getByText(
      "Appointment requested. The hospital will review it. Track the status under My appointments.",
    ),
  ).toBeVisible();
  expect(calls.map((call) => call.path.replace(/.*\/patient\//, ""))).toEqual([
    "appointments",
  ]);
  expect(calls[0].body).toEqual({
    schedule_id: "session",
    quotation_items: [],
  });
});
