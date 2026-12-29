import { apiBaseUrl, configurationError, publicSupabaseKey } from "./supabase";
import { isPrivatePreview } from "./assets";
import { clearImageUrlCache } from "./image-identity";
import { clearOwnerSession, getOwnerAuth, invalidateOwnerSession, saveOwnerSession } from "./owner-session";
import { getJsonViaXhr, type XhrJsonResult } from "./xhr-json";

const ACCESS_KEY = "riri-wishlist.guest-access.v1";
const GUEST_KEY = "riri-wishlist.guest-identity.v1";
export type CatalogSegment =
  | { segment: "snapshot" }
  | { segment: "items" | "index"; offset: number; limit: number }
  | { segment: "images"; ids: string[] }
  | { segment: "composition"; section: "beauty" | "inspiration" | "home"; viewport?: "desktop" | "mobile" };
export type CatalogAccessSnapshot = { ownerToken: string | null; accessToken: string | null };
function readStored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function writeStored(key: string, value: string): void {
  try { localStorage.setItem(key, value); }
  catch { throw new Error("Браузер не разрешает сохранить вход. Разрешите локальное хранилище для этого сайта."); }
}
export function clearGuestAccess(): void { clearImageUrlCache(); try { localStorage.removeItem(ACCESS_KEY); } catch { /* Already unavailable. */ } }

function requestAuth(path: string, extraHeaders?: HeadersInit) {
  const owner = getOwnerAuth();
  const loggingIn = path === "/api/owner/login";
  const locked = !loggingIn && (owner.status === "locked" || (path.startsWith("/api/owner/") && owner.status !== "authenticated"));
  const ownerToken = !loggingIn && owner.status === "authenticated" ? owner.token : null;
  const accessToken = loggingIn ? null : ownerToken || readStored(ACCESS_KEY);
  const identity = readStored(GUEST_KEY);
  const headers = new Headers(extraHeaders);
  headers.set("apikey", publicSupabaseKey);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  else headers.delete("Authorization");
  if (identity && !ownerToken && !loggingIn) headers.set("X-Wishlist-Guest", identity);
  else headers.delete("X-Wishlist-Guest");
  return { locked, loggingIn, ownerToken, accessToken, identity, headers };
}

export function catalogAccessSnapshot(): CatalogAccessSnapshot {
  const { ownerToken, accessToken } = requestAuth("/api/items");
  return { ownerToken, accessToken };
}

/** A single failed browser transport must never erase a still-valid session. */
export function invalidateConfirmedCatalogAccess(snapshot: CatalogAccessSnapshot): void {
  if (snapshot.ownerToken) invalidateOwnerSession(snapshot.ownerToken);
  else if (snapshot.accessToken && readStored(ACCESS_KEY) === snapshot.accessToken) clearGuestAccess();
}

/** Catalog reads use a simple CORS request: no preflight, credentials or tokens in the URL. */
export async function apiReadCatalog(signal: AbortSignal): Promise<Response> {
  if (import.meta.env.DEV && isPrivatePreview()) {
    return fetch("/__private-preview__/api/items", { signal, credentials: "omit" });
  }
  if (configurationError) throw new Error(configurationError);
  const { locked, ownerToken, accessToken, identity } = requestAuth("/api/items");
  if (locked) return Response.json({ code: "OWNER_REQUIRED" }, { status: 403 });
  const response = await fetch(`${apiBaseUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ accessToken, guestToken: ownerToken ? null : identity }),
    credentials: "omit",
    signal,
  });
  if (ownerToken && (response.status === 401 || response.status === 403)) invalidateOwnerSession(ownerToken);
  if (!ownerToken && response.status === 401) clearGuestAccess();
  return response;
}

/** Segment reads keep every private field behind the same access token as the full catalogue. */
export async function apiReadCatalogSegment(segment: CatalogSegment, signal: AbortSignal): Promise<Response> {
  if (configurationError) throw new Error(configurationError);
  const { locked, ownerToken, accessToken, identity } = requestAuth("/api/items");
  if (locked) return Response.json({ code: "OWNER_REQUIRED" }, { status: 403 });
  const response = await fetch(`${apiBaseUrl}/api/items`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ accessToken, guestToken: ownerToken ? null : identity, ...segment }),
    credentials: "omit",
    signal,
  });
  return response;
}

/** The invitation code also avoids a browser preflight; the server still verifies it. */
export async function apiUnlockGuest(code: string): Promise<Response> {
  if (import.meta.env.DEV && isPrivatePreview()) {
    return apiFetch("/api/access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
  }
  if (configurationError) throw new Error(configurationError);
  const { locked, identity } = requestAuth("/api/access");
  if (locked) return Response.json({ code: "OWNER_REQUIRED", message: "Введите пароль владелицы, чтобы продолжить." }, { status: 403 });
  const result = await getJsonViaXhr<{ accessToken?: string; guestToken?: string; message?: string; error?: string }>(
    `${apiBaseUrl}/api/access`,
    new Headers({ "Content-Type": "text/plain" }),
    new AbortController().signal,
    12_000,
    undefined,
    { method: "POST", body: JSON.stringify({ code, guestToken: identity }), timeoutMessage: "Проверка кода не завершилась за 12 секунд. Попробуйте ещё раз." },
  );
  if (result.status >= 200 && result.status < 300) {
    if (!result.payload?.accessToken || !result.payload.guestToken) throw new Error("Сервер не подтвердил безопасный вход.");
    writeStored(GUEST_KEY, result.payload.guestToken);
    writeStored(ACCESS_KEY, result.payload.accessToken);
  }
  return Response.json(result.payload ?? {}, { status: result.status });
}

export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  if (!path.startsWith("/api/")) throw new Error("Некорректный путь API.");
  if (import.meta.env.DEV && isPrivatePreview()) return fetch(`/__private-preview__${path}`, { ...options, credentials: "omit", cache: "no-store" });
  if (configurationError) throw new Error(configurationError);
  const { locked, loggingIn, ownerToken, headers } = requestAuth(path, options.headers);
  // An expired owner must not fall through to a remembered guest token and see surprises.
  if (locked) {
    return Response.json({ code: "OWNER_REQUIRED", message: "Введите пароль владелицы, чтобы продолжить." }, { status: 403 });
  }
  // The API already responds with private, no-store. Forcing a request-side
  // no-store directive can add a non-safelisted header and an extra CORS
  // preflight in some browsers, so leave cache policy to the server.
  const response = await fetch(`${apiBaseUrl}${path}`, { ...options, headers, credentials: "omit" });
  if (ownerToken && (response.status === 401 || response.status === 403)) {
    const body = await response.clone().json().catch(() => ({})) as { error?: string; code?: string };
    if (body.error === "OWNER_REQUIRED" || body.code === "OWNER_REQUIRED" || response.status === 401) invalidateOwnerSession(ownerToken);
  }
  if (path === "/api/access" && response.ok) {
    const body = await response.clone().json() as { accessToken?: string; guestToken?: string };
    if (!body.accessToken || !body.guestToken) throw new Error("Сервер не подтвердил безопасный вход.");
    writeStored(GUEST_KEY, body.guestToken);
    writeStored(ACCESS_KEY, body.accessToken);
  }
  if (!ownerToken && !loggingIn && response.status === 401 && path !== "/api/access") clearGuestAccess();
  return response;
}

/** Use only when the successful fetch response body stalls in the browser. */
export async function apiGetItemsViaXhr<T>(signal: AbortSignal, timeoutMs = 12_000): Promise<XhrJsonResult<T>> {
  if (import.meta.env.DEV && isPrivatePreview()) {
    return getJsonViaXhr<T>(`/__private-preview__/api/items?retry=${Date.now()}`, new Headers(), signal, timeoutMs);
  }
  if (configurationError) throw new Error(configurationError);
  const { locked, ownerToken, accessToken, identity } = requestAuth("/api/items");
  if (locked) return { status: 403, payload: null };
  const result = await getJsonViaXhr<T>(
    `${apiBaseUrl}/api/items`,
    new Headers({ "Content-Type": "text/plain" }),
    signal,
    timeoutMs,
    undefined,
    { method: "POST", body: JSON.stringify({ accessToken, guestToken: ownerToken ? null : identity }) },
  );
  if (ownerToken && (result.status === 401 || result.status === 403)) invalidateOwnerSession(ownerToken);
  if (!ownerToken && result.status === 401) clearGuestAccess();
  return result;
}

export async function apiGetCatalogSegmentViaXhr<T>(segment: CatalogSegment, signal: AbortSignal, timeoutMs = 8_000): Promise<XhrJsonResult<T>> {
  if (configurationError) throw new Error(configurationError);
  const { locked, ownerToken, accessToken, identity } = requestAuth("/api/items");
  if (locked) return { status: 403, payload: null };
  const result = await getJsonViaXhr<T>(
    `${apiBaseUrl}/api/items`,
    new Headers({ "Content-Type": "text/plain" }),
    signal,
    timeoutMs,
    undefined,
    { method: "POST", body: JSON.stringify({ accessToken, guestToken: ownerToken ? null : identity, ...segment }) },
  );
  return result;
}

export async function signInOwner(password: string): Promise<void> {
  const response = await apiFetch("/api/owner/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
  const body = await response.json().catch(() => ({})) as { ownerToken?: string; expiresAt?: number; owner?: { displayName?: string } };
  if (!response.ok) throw new Error(response.status === 429 ? "Слишком много попыток. Подождите немного и попробуйте снова." : response.status === 401 ? "Пароль не подошёл. Попробуйте ещё раз." : response.status === 503 ? "Вход пока недоступен. Попробуйте позже." : "Не удалось войти. Проверьте соединение и повторите попытку.");
  if (!body.ownerToken || typeof body.expiresAt !== "number" || !body.owner) throw new Error("Сервер не подтвердил вход. Попробуйте ещё раз.");
  saveOwnerSession(body.ownerToken, body.expiresAt);
}

export async function signOutOwner(destination: "#/" | "#/studio" = "#/studio"): Promise<void> {
  // A remembered guest token would expose reservation states to the owner.
  // An explicit switch to guest mode starts at the invitation-code screen.
  clearGuestAccess();
  clearOwnerSession();
  window.location.hash = destination;
}
