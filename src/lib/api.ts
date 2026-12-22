import { apiBaseUrl, configurationError, publicSupabaseKey } from "./supabase";
import { isPrivatePreview } from "./assets";
import { clearImageUrlCache } from "./image-identity";
import { clearOwnerSession, getOwnerAuth, invalidateOwnerSession, saveOwnerSession } from "./owner-session";

const ACCESS_KEY = "riri-wishlist.guest-access.v1";
const GUEST_KEY = "riri-wishlist.guest-identity.v1";
function readStored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function writeStored(key: string, value: string): void {
  try { localStorage.setItem(key, value); }
  catch { throw new Error("Браузер не разрешает сохранить вход. Разрешите локальное хранилище для этого сайта."); }
}
export function clearGuestAccess(): void { clearImageUrlCache(); try { localStorage.removeItem(ACCESS_KEY); } catch { /* Already unavailable. */ } }

export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  if (!path.startsWith("/api/")) throw new Error("Некорректный путь API.");
  if (import.meta.env.DEV && isPrivatePreview()) return fetch(`/__private-preview__${path}`, { ...options, credentials: "omit", cache: "no-store" });
  if (configurationError) throw new Error(configurationError);
  const owner = getOwnerAuth();
  const loggingIn = path === "/api/owner/login";
  // An expired owner must not fall through to a remembered guest token and see surprises.
  if (!loggingIn && (owner.status === "locked" || (path.startsWith("/api/owner/") && owner.status !== "authenticated"))) {
    return Response.json({ code: "OWNER_REQUIRED", message: "Введите пароль владелицы, чтобы продолжить." }, { status: 403 });
  }
  const ownerToken = !loggingIn && owner.status === "authenticated" ? owner.token : null;
  const accessToken = loggingIn ? null : ownerToken || readStored(ACCESS_KEY);
  const identity = readStored(GUEST_KEY);
  const headers = new Headers(options.headers);
  headers.set("apikey", publicSupabaseKey);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  else headers.delete("Authorization");
  if (identity && !ownerToken && !loggingIn) headers.set("X-Wishlist-Guest", identity);
  else headers.delete("X-Wishlist-Guest");
  const response = await fetch(`${apiBaseUrl}${path}`, { ...options, headers, credentials: "omit", cache: "no-store" });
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

export async function signInOwner(password: string): Promise<void> {
  const response = await apiFetch("/api/owner/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
  const body = await response.json().catch(() => ({})) as { ownerToken?: string; expiresAt?: number; owner?: { displayName?: string } };
  if (!response.ok) throw new Error(response.status === 429 ? "Слишком много попыток. Подождите немного и попробуйте снова." : response.status === 401 ? "Пароль не подошёл. Попробуйте ещё раз." : response.status === 503 ? "Вход пока недоступен. Попробуйте позже." : "Не удалось войти. Проверьте соединение и повторите попытку.");
  if (!body.ownerToken || typeof body.expiresAt !== "number" || !body.owner) throw new Error("Сервер не подтвердил вход. Попробуйте ещё раз.");
  saveOwnerSession(body.ownerToken, body.expiresAt);
}

export async function signOutOwner(destination: "#/" | "#/studio" = "#/studio"): Promise<void> {
  clearOwnerSession();
  // A remembered guest token would expose reservation states to the owner.
  // An explicit switch to guest mode starts at the invitation-code screen.
  clearGuestAccess();
  window.location.hash = destination;
}
