import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL?.trim() ?? "";
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
function validUrl(value: string): boolean {
  try { const u = new URL(value); return u.protocol === "https:" || (import.meta.env.DEV && u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)); }
  catch { return false; }
}
export const configurationError = !validUrl(url) || !key ? "Сайт ещё не подключён к защищённой базе. Нужны публичные настройки Supabase перед публикацией." : "";
export const publicSupabaseKey = key;
export const apiBaseUrl = import.meta.env.VITE_WISHLIST_API_URL?.trim().replace(/\/+$/, "") || `${url.replace(/\/+$/, "")}/functions/v1/wishlist-api`;
export const supabase = configurationError ? null : createClient(url, key, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: "riri-wishlist.owner-auth.v1" },
});
export function ownerCallbackUrl(): string {
  const callback = new URL(window.location.href);
  callback.hash = "";
  callback.search = "?studio=1";
  return callback.toString();
}
