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

/** Keep an already-loaded signed image until it needs renewal, avoiding a download on each poll. */
export function reusableSignedImageUrl(current?: string | null, incoming?: string | null, now = Date.now()): string | null | undefined {
  if (!current || !incoming || imageLayoutIdentity(current) !== imageLayoutIdentity(incoming)) return incoming;
  try {
    const url = new URL(current);
    if (!url.pathname.startsWith("/storage/v1/object/sign/")) return incoming;
    const payload = (url.searchParams.get("token") ?? "").split(".")[1];
    if (!payload) return incoming;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as { exp?: unknown };
    if (typeof decoded.exp === "number" && Number.isFinite(decoded.exp) && decoded.exp > now / 1000 + 300) return current;
  } catch { /* An unknown token format is renewed instead of guessed. */ }
  return incoming;
}
