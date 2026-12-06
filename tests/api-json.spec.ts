import { expect, test } from "@playwright/test";
import { apiJson } from "../src/lib/api-json";

// Regression tests for apiJson's error precedence. A server error must show
// the caller's own (translated, context-specific) message, not the generic
// English status text, and must never leak raw diagnostics.
const fallback =
  "Healthcare data is temporarily unavailable. Please try again.";
const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const messageOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: Error) => error.message,
  );

test("apiJson returns the parsed body of a successful response", async () => {
  expect(await apiJson(json(200, { items: [1] }), fallback)).toEqual({
    items: [1],
  });
});

test("apiJson shows the caller's message for server errors and hides diagnostics", async () => {
  const plain = new Response("Internal Server Error private SQL diagnostics", {
    status: 500,
    headers: { "Content-Type": "text/plain" },
  });
  expect(await messageOf(apiJson(plain, fallback))).toBe(fallback);
  expect(
    await messageOf(
      apiJson(json(500, { detail: "psycopg error at line 3" }), fallback),
    ),
  ).toBe(fallback);
  expect(
    await messageOf(apiJson(json(503, { detail: "upstream down" }), fallback)),
  ).toBe(fallback);
  const sinhala = "සෞඛ්‍ය සේවා දත්ත දැනට ලබාගත නොහැක. නැවත උත්සාහ කරන්න.";
  expect(await messageOf(apiJson(json(502, {}), sinhala))).toBe(sinhala);
});

test("apiJson shows a server detail only when the proxy marks it safe", async () => {
  const exposed = json(
    502,
    { detail: "Card payment could not be started." },
    { "X-Expose-Backend-Error": "true" },
  );
  expect(await messageOf(apiJson(exposed, fallback))).toBe(
    "Card payment could not be started.",
  );
});

test("apiJson explains client errors with the API detail or the status message", async () => {
  expect(
    await messageOf(
      apiJson(json(409, { detail: "Session is full" }), fallback),
    ),
  ).toBe("Session is full");
  expect(
    await messageOf(apiJson(json(422, { detail: [{ msg: "bad" }] }), fallback)),
  ).toBe("Some information is invalid. Check the highlighted fields.");
  expect(await messageOf(apiJson(json(418, {}), fallback))).toBe(fallback);
});

test("apiJson treats an unreadable successful body as unavailable data", async () => {
  const html = new Response("<html>gateway</html>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  });
  expect(await messageOf(apiJson(html, fallback))).toBe(fallback);
});
