import { shouldRetryCatalog } from "./catalog-retry.ts";

export const CATALOG_PAGE_SIZE = 8;
export const MAX_CATALOG_ITEMS = 300;

export function checkCatalogSignal(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Catalog request cancelled.", "AbortError");
}

export type CatalogItemPage<T> = {
  items: T[];
  total: number;
  offset: number;
  ownerPrivacy: boolean;
};

export type CatalogProgress<T> = Pick<CatalogItemPage<T>, "items" | "ownerPrivacy" | "total">;

/** Snapshot is one authorised index without photos. Never accept a truncated list. */
export function isCatalogSnapshot<T extends { id: string }>(value: unknown): value is CatalogItemPage<T> {
  if (!value || typeof value !== "object") return false;
  const page = value as Partial<CatalogItemPage<T>>;
  return page.offset === 0 && typeof page.ownerPrivacy === "boolean" &&
    Array.isArray(page.items) && page.items.length === page.total && page.total <= MAX_CATALOG_ITEMS &&
    page.items.every(item => !!item && typeof item.id === "string" && !!item.id) &&
    new Set(page.items.map(item => item.id)).size === page.items.length;
}

export class CatalogIntegrityError extends Error {
  readonly part: number;
  readonly totalParts: number;
  constructor(part: number, totalParts: number) {
    super("incomplete catalog segment");
    this.part = part;
    this.totalParts = totalParts;
  }
}

/** Reject an invalid fast transport response before racing it against a valid one. */
export function isPlausibleCatalogPage<T extends { id: string }>(value: unknown, offset: number, pageSize = CATALOG_PAGE_SIZE): value is CatalogItemPage<T> {
  if (!value || typeof value !== "object" || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > CATALOG_PAGE_SIZE) return false;
  const page = value as Partial<CatalogItemPage<T>>;
  if (!Number.isSafeInteger(page.total) || page.total! < 0 || page.total! > MAX_CATALOG_ITEMS || page.offset !== offset || typeof page.ownerPrivacy !== "boolean") return false;
  if (offset > 0 && offset >= page.total!) return false;
  const expectedLength = Math.min(pageSize, page.total! - offset);
  if (!Array.isArray(page.items) || page.items.length !== expectedLength || page.items.some(item => !item || typeof item.id !== "string" || !item.id)) return false;
  return new Set(page.items.map(item => item.id)).size === page.items.length;
}

/** Keep phone connections usable and preserve result order even for slow pages. */
export async function inBatches<T>(count: number, concurrency: number, load: (index: number) => Promise<T>): Promise<T[]> {
  const results: T[] = new Array(count);
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const index = next++;
      try { results[index] = await load(index); }
      catch (error) { next = count; throw error; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(count, concurrency) }, worker));
  return results;
}

/** A stalled request gets smaller reads, not another identical request. */
export async function readAdaptivePage<T extends { id: string }>(
  offset: number, read: (offset: number, limit: number) => Promise<CatalogItemPage<T>>,
  signal: AbortSignal,
): Promise<CatalogItemPage<T>> {
  const checked = async (start: number, size: number) => {
    checkCatalogSignal(signal);
    const page = await read(start, size);
    checkCatalogSignal(signal);
    if (!isPlausibleCatalogPage<T>(page, start, size)) throw new CatalogIntegrityError(1, 1);
    return page;
  };
  try { return await checked(offset, CATALOG_PAGE_SIZE); }
  catch (error) {
    if (signal.aborted || !shouldRetryCatalog(error)) throw error;
  }
  const size = 2;
  const first = await checked(offset, size);
  const end = Math.min(first.total, offset + CATALOG_PAGE_SIZE);
  const items = [...first.items];
  for (let start = offset + size; start < end; start += size) {
    const next = await checked(start, size);
    if (next.total !== first.total || next.ownerPrivacy !== first.ownerPrivacy) throw new CatalogIntegrityError(1, 1);
    items.push(...next.items);
  }
  const result = { ...first, items };
  if (!isPlausibleCatalogPage<T>(result, offset)) throw new CatalogIntegrityError(1, 1);
  return result;
}

/** Initial visits may show verified pages early. Refreshes can still opt into atomic replacement. */
export async function collectCatalogPages<T extends { id: string }>(
  loadPage: (offset: number, part: number, totalParts: number | null) => Promise<CatalogItemPage<T>>,
  pageSize = CATALOG_PAGE_SIZE,
  onProgress?: (progress: CatalogProgress<T>) => void,
): Promise<{ items: T[]; ownerPrivacy: boolean }> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > CATALOG_PAGE_SIZE) throw new RangeError("invalid page size");
  const first = await loadPage(0, 1, null);
  if (!Number.isSafeInteger(first?.total) || first.total < 0 || first.total > MAX_CATALOG_ITEMS) throw new CatalogIntegrityError(1, 1);
  const totalParts = Math.max(1, Math.ceil(first.total / pageSize));
  const ownerPrivacy = first.ownerPrivacy;
  if (typeof ownerPrivacy !== "boolean") throw new CatalogIntegrityError(1, totalParts);

  const accepted = new Map<number, T[]>();
  const seen = new Set<string>();
  const verify = (page: CatalogItemPage<T>, part: number) => {
    const offset = (part - 1) * pageSize;
    const expectedLength = Math.min(pageSize, first.total - offset);
    if (!page || page.offset !== offset || page.total !== first.total || page.ownerPrivacy !== ownerPrivacy ||
        !Array.isArray(page.items) || page.items.length !== expectedLength ||
        page.items.some(item => !item || typeof item.id !== "string" || !item.id)) {
      throw new CatalogIntegrityError(part, totalParts);
    }
    const ids = page.items.map(item => item.id);
    if (new Set(ids).size !== ids.length || ids.some(id => seen.has(id))) {
      throw new CatalogIntegrityError(part, totalParts);
    }
    ids.forEach(id => seen.add(id));
    accepted.set(part, page.items);
    if (onProgress && accepted.size < totalParts) {
      const items = [...accepted.entries()].sort(([a], [b]) => a - b).flatMap(([, rows]) => rows);
      onProgress({ items, ownerPrivacy, total: first.total });
    }
  };

  verify(first, 1);
  await inBatches(totalParts - 1, 3, index => {
    const part = index + 2;
    return loadPage((part - 1) * pageSize, part, totalParts).then(page => verify(page, part));
  });
  const items = Array.from({ length: totalParts }, (_, index) => accepted.get(index + 1)!).flat();
  if (items.length !== first.total || new Set(items.map(item => item.id)).size !== items.length) {
    throw new CatalogIntegrityError(totalParts, totalParts);
  }
  return { items, ownerPrivacy };
}
