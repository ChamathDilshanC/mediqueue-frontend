import { messageForStatus } from "./error-messages";

/**
 * Normalize API failures without leaking HTML, SQL or parser diagnostics.
 *
 * - A client error (4xx) shows the API's own string `detail` when it has one,
 *   otherwise the explained status message ("Some information is invalid...").
 * - A server error (5xx) or an unreadable body shows `fallback`: the caller's
 *   own, translated message for what failed ("Healthcare data is temporarily
 *   unavailable..."). Raw server details are shown only when the proxy marks
 *   them safe with `X-Expose-Backend-Error: true`.
 */
export async function apiJson(
  response: Response,
  fallback: string,
): Promise<any> {
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const detail = typeof data?.detail === "string" ? data.detail : "";
    const exposed = response.headers.get("x-expose-backend-error") === "true";
    if (detail && (response.status < 500 || exposed)) throw new Error(detail);
    if (response.status >= 400 && response.status < 500)
      throw new Error(messageForStatus(response.status, fallback));
    throw new Error(fallback);
  }
  return data;
}
