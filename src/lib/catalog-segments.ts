export const CATALOG_PAGE_SIZE = 8;
export const MAX_CATALOG_ITEMS = 300;

export type CatalogItemPage<T> = {
  items: T[];
  total: number;
  offset: number;
  ownerPrivacy: boolean;
};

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

/** A new catalogue replaces the visible one only after every page is checked. */
export async function collectCatalogPages<T extends { id: string }>(
  loadPage: (offset: number, part: number, totalParts: number | null) => Promise<CatalogItemPage<T>>,
  pageSize = CATALOG_PAGE_SIZE,
): Promise<{ items: T[]; ownerPrivacy: boolean }> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > CATALOG_PAGE_SIZE) throw new RangeError("invalid page size");
  const first = await loadPage(0, 1, null);
  if (!Number.isSafeInteger(first?.total) || first.total < 0 || first.total > MAX_CATALOG_ITEMS) throw new CatalogIntegrityError(1, 1);
  const totalParts = Math.max(1, Math.ceil(first.total / pageSize));
  const ownerPrivacy = first.ownerPrivacy;
  if (typeof ownerPrivacy !== "boolean") throw new CatalogIntegrityError(1, totalParts);

  const verify = (page: CatalogItemPage<T>, part: number) => {
    const offset = (part - 1) * pageSize;
    const expectedLength = Math.min(pageSize, first.total - offset);
    if (!page || page.offset !== offset || page.total !== first.total || page.ownerPrivacy !== ownerPrivacy ||
        !Array.isArray(page.items) || page.items.length !== expectedLength ||
        page.items.some(item => !item || typeof item.id !== "string" || !item.id)) {
      throw new CatalogIntegrityError(part, totalParts);
    }
    return page.items;
  };

  const firstItems = verify(first, 1);
  const rest = await Promise.all(Array.from({ length: totalParts - 1 }, (_, index) => {
    const part = index + 2;
    return loadPage((part - 1) * pageSize, part, totalParts).then(page => verify(page, part));
  }));
  const items = [firstItems, ...rest].flat();
  if (items.length !== first.total || new Set(items.map(item => item.id)).size !== items.length) {
    throw new CatalogIntegrityError(totalParts, totalParts);
  }
  return { items, ownerPrivacy };
}
