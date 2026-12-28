export function sharedWildberriesBasketUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (url.hostname !== "www.wildberries.ru" && url.hostname !== "wildberries.ru") return null;
    if (url.pathname !== "/basket" || !url.searchParams.get("shareId")) return null;
    return url.toString();
  } catch {
    return null;
  }
}
