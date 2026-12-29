/** A renewed Storage signature is not a new picture or a new collage layout. */
export function imageLayoutIdentity(value?: string | null): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.pathname.startsWith("/storage/v1/object/sign/")) {
      url.searchParams.delete("token");
      return url.toString();
    }
  } catch { /* Relative preview images have stable URLs already. */ }
  return value;
}

/** Expiry is a cache freshness hint only. Storage still checks the signature. */
export function hasFreshImageToken(url: URL, now: number): boolean {
  try {
    const payload = (url.searchParams.get("token") ?? "").split(".")[1];
    if (!payload) return false;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as { exp?: unknown };
    return typeof decoded.exp === "number" && Number.isFinite(decoded.exp) && decoded.exp > now / 1000 + 300;
  } catch { return false; }
}

/** Keep an already-loaded signed image until it needs renewal, avoiding a download on each poll. */
export function reusableSignedImageUrl(current?: string | null, incoming?: string | null, now = Date.now()): string | null | undefined {
  if (!current || !incoming || imageLayoutIdentity(current) !== imageLayoutIdentity(incoming)) return incoming;
  try {
    const url = new URL(current);
    if (url.pathname.startsWith("/storage/v1/object/sign/") && hasFreshImageToken(url, now)) return current;
  } catch { /* An unknown URL is renewed instead of guessed. */ }
  return incoming;
}

const IMAGE_CACHE_KEY = "riri-wishlist.image-urls.v1";
type ImageUrlStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
function imageUrlStorage(): ImageUrlStorage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; }
  catch { return null; }
}

export function clearImageUrlCache(storage = imageUrlStorage()): void {
  try { storage?.removeItem(IMAGE_CACHE_KEY); } catch { /* Optional performance cache. */ }
}

/** Read without replacing the cache while signed links are still loading. */
export function readImageUrlCache(storage: Pick<Storage, "getItem"> | null = imageUrlStorage()): ReadonlyMap<string, string> {
  const cached = new Map<string, string>();
  try {
    const raw = storage?.getItem(IMAGE_CACHE_KEY);
    const rows: unknown = raw && raw.length < 500_000 ? JSON.parse(raw) : [];
    if (Array.isArray(rows) && rows.length <= 500) for (const row of rows) {
      if (row && typeof row.id === "string" && typeof row.imageUrl === "string") cached.set(row.id, row.imageUrl);
    }
  } catch { /* A missing/corrupt cache must not block the catalog. */ }
  return cached;
}

/** Use only after a successful authorised catalog response. Never cache items or reservation state. */
export function rememberSignedImageUrls<T extends { id: string; imageUrl?: string | null }>(items: T[], storage = imageUrlStorage(), now = Date.now()): T[] {
  const cached = readImageUrlCache(storage);
  const result = items.map(item => ({ ...item, imageUrl: reusableSignedImageUrl(cached.get(item.id), item.imageUrl, now) }));
  try {
    storage?.setItem(IMAGE_CACHE_KEY, JSON.stringify(result.filter(item => {
      try { return new URL(item.imageUrl ?? "").pathname.startsWith("/storage/v1/object/sign/"); }
      catch { return false; }
    }).map(({ id, imageUrl }) => ({ id, imageUrl }))));
  } catch { /* Browsers without session storage simply download the new URL. */ }
  return result;
}
