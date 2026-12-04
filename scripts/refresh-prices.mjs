import { pathToFileURL } from "node:url";

// One source per request keeps a blocked shop within the Edge request budget.
// Requests are never retried automatically: their database writes may have run
// even if the client lost the response.
export async function refreshPrices({ apiBase, token, fetchImpl = fetch }) {
  if (!apiBase || !token?.trim()) throw new Error("Monthly refresh configuration is incomplete.");
  let endpoint;
  try {
    const base = new URL(apiBase);
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new Error();
    endpoint = new URL(`${base.toString().replace(/\/$/u, "")}/api/maintenance/refresh-prices`);
  } catch { throw new Error("Monthly refresh API address must be an HTTPS URL without credentials, query or fragment."); }

  let offset = 0;
  const totals = { pages: 0, checked: 0, updated: 0, failed: 0 };
  while (totals.pages < 10001) {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(90_000),
        headers: { "Content-Type": "application/json", "X-Wishlist-Maintenance": token },
        body: JSON.stringify({ limit: 1, offset }),
      });
    } catch { throw new Error("Monthly refresh request failed. Its outcome is uncertain; no automatic retry was made."); }
    if (!response.ok) throw new Error(`Monthly refresh API returned HTTP ${response.status}. No response body or credentials were logged.`);
    let page;
    try { page = await response.json(); }
    catch { throw new Error("Monthly refresh returned invalid aggregate data."); }
    if (!page || typeof page !== "object" || !["checked", "updated", "failed"].every(key => Number.isInteger(page[key]) && page[key] >= 0 && page[key] <= 1) || page.updated + page.failed > page.checked) {
      throw new Error("Monthly refresh returned invalid aggregate counts.");
    }
    const next = page.nextOffset;
    if (next !== null && (!Number.isInteger(next) || next > 10000 || page.checked === 0 || next !== offset + page.checked)) {
      throw new Error("Monthly refresh returned invalid pagination; processing stopped.");
    }
    totals.pages += 1;
    for (const key of ["checked", "updated", "failed"]) totals[key] += page[key];
    if (next === null) return totals;
    offset = next;
  }
  throw new Error("Monthly refresh exceeded its bounded pagination limit.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiBase = process.env.VITE_WISHLIST_API_URL?.trim() || (process.env.VITE_SUPABASE_URL?.trim() ? `${process.env.VITE_SUPABASE_URL.trim().replace(/\/$/u, "")}/functions/v1/wishlist-api` : "");
  try {
    const totals = await refreshPrices({ apiBase, token: process.env.WISHLIST_MAINTENANCE_TOKEN });
    // Whitelist aggregate numbers only: never print responses, product IDs,
    // shop URLs, emails, environment values or request headers.
    console.log(`Monthly price refresh completed: checked=${totals.checked}, updated=${totals.updated}, preserved=${totals.failed}, pages=${totals.pages}.`);
    if (totals.failed > 0) console.log("Some source prices could not be confirmed; their existing prices and check dates were preserved.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Monthly refresh failed.");
    process.exitCode = 1;
  }
}
