import { apiBaseUrl, configurationError, publicSupabaseKey, supabase } from "./supabase";
import { isPrivatePreview } from "./assets";

const ACCESS_KEY = "riri-wishlist.guest-access.v1";
const GUEST_KEY = "riri-wishlist.guest-identity.v1";
function readStored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function writeStored(key: string, value: string): void {
  try { localStorage.setItem(key, value); }
  catch { throw new Error("Браузер не разрешает сохранить вход. Разрешите локальное хранилище для этого сайта."); }
}
export function clearGuestAccess(): void { try { localStorage.removeItem(ACCESS_KEY); } catch { /* Already unavailable. */ } }

export async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  if (!path.startsWith("/api/")) throw new Error("Некорректный путь API.");
  if (import.meta.env.DEV && isPrivatePreview()) return fetch(`/__private-preview__${path}`, { ...options, credentials: "omit", cache: "no-store" });
  if (configurationError || !supabase) throw new Error(configurationError || "Не настроено подключение к базе.");
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error("Не удалось проверить сеанс. Обновите страницу и войдите снова.");
  const ownerToken = data.session?.access_token;
  const accessToken = ownerToken || readStored(ACCESS_KEY);
  const identity = readStored(GUEST_KEY);
  const headers = new Headers(options.headers);
  headers.set("apikey", publicSupabaseKey);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  if (identity) headers.set("X-Wishlist-Guest", identity);
  const response = await fetch(`${apiBaseUrl}${path}`, { ...options, headers, credentials: "omit", cache: "no-store" });
  if (path === "/api/access" && response.ok) {
    const body = await response.clone().json() as { accessToken?: string; guestToken?: string };
    if (!body.accessToken || !body.guestToken) throw new Error("Сервер не подтвердил безопасный вход.");
    writeStored(GUEST_KEY, body.guestToken);
    writeStored(ACCESS_KEY, body.accessToken);
  }
  if (!ownerToken && response.status === 401 && path !== "/api/access") clearGuestAccess();
  return response;
}
export async function signOutOwner(): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) throw new Error("Не удалось выйти из Studio. Повторите попытку.");
  window.location.hash = "#/studio";
}
