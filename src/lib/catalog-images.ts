import { hasFreshImageToken, readImageUrlCache } from "./image-identity.ts";
import { CatalogAccessError } from "./catalog-retry.ts";
import { checkCatalogSignal, inBatches } from "./catalog-segments.ts";
import { CatalogTransportHttpError } from "./catalog-transport.ts";

export type CatalogImage = { id: string; imageRef: string; imageUrl: string | null };
type ImageItem = { id: string; imageRef?: string | null; imageUrl?: string | null };

export function validImageBatch(images: unknown, ids: string[]): images is CatalogImage[] {
  return Array.isArray(images) && images.length <= ids.length &&
    images.every(image => image && ids.includes(image.id) && typeof image.imageRef === "string" &&
      typeof image.imageUrl === "string" && image.imageUrl.length > 0) &&
    new Set(images.map(image => image.id)).size === images.length;
}

/** Photos have their own failure boundary. Never resend a booking or replace a catalogue here. */
export async function loadMissingImages(
  items: ImageItem[], ownerPrivacy: boolean, signal: AbortSignal,
  read: (ids: string[]) => Promise<{ images?: CatalogImage[]; ownerPrivacy?: boolean }>,
  publish: (images: CatalogImage[]) => void,
): Promise<void> {
  const pending = new Map(items.filter(item => item.imageRef && !item.imageUrl).map(item => [item.id, item.imageRef]));
  for (const size of [6, 2]) {
    const remaining = Array.from(pending.keys());
    if (!remaining.length) return;
    let networkFailure = false;
    await inBatches(Math.ceil(remaining.length / size), 2, async index => {
      checkCatalogSignal(signal);
      const ids = remaining.slice(index * size, (index + 1) * size);
      let response;
      try { response = await read(ids); }
      catch (error) {
        if (signal.aborted || error instanceof CatalogAccessError) throw error;
        if (error instanceof AggregateError && error.errors.every(failure => !(failure instanceof CatalogTransportHttpError))) {
          networkFailure = true;
        }
        return;
      }
      checkCatalogSignal(signal);
      if (response.ownerPrivacy !== ownerPrivacy || !validImageBatch(response.images, ids)) return;
      const matched = response.images.filter(image => image.imageRef === pending.get(image.id));
      if (matched.length) {
        for (const image of matched) pending.delete(image.id);
        publish(matched);
      }
    });
    // Avoid flooding a completely unavailable Storage service. The next refresh retries.
    if (!networkFailure && pending.size === remaining.length) return;
  }
}

function storagePrefix(supabaseUrl: string): string | null {
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin + "/storage/v1/object/sign/wishlist-images/";
  } catch { return null; }
}

function signedImage(prefix: string, ref: string, value: string): URL | null {
  // Match validImagePath in the API. Compare the raw path before URL normalisation
  // so encoded slashes, dot segments, credentials and alternate buckets cannot match.
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,500}$/.test(ref) ||
      ref.split("/").some(part => !part || part === "." || part === "..")) return null;
  if (!value.startsWith(prefix + ref + "?token=")) return null;
  try {
    const url = new URL(value);
    if (url.hash || [...url.searchParams].length !== 1 || !url.searchParams.get("token")) return null;
    return url;
  } catch { return null; }
}

/** Call only after a fresh authorised index; the cache supplies no catalogue data. */
export function hydrateCatalogImages<T extends ImageItem>(
  items: T[], supabaseUrl: string, storage?: Pick<Storage, "getItem"> | null, now = Date.now(),
): T[] {
  const prefix = storagePrefix(supabaseUrl);
  if (!prefix) return items;
  const cached = readImageUrlCache(storage);
  return items.map(item => {
    if (!item.imageRef || item.imageUrl) return item;
    const imageUrl = cached.get(item.id);
    if (!imageUrl) return item;
    const url = signedImage(prefix, item.imageRef, imageUrl);
    if (!url || !hasFreshImageToken(url, now)) return item;
    return { ...item, imageUrl };
  });
}

/** A late batch must never replace a newer photo or a booking state. */
export function mergeCatalogImages<T extends ImageItem>(
  items: T[], images: CatalogImage[], supabaseUrl: string,
): T[] {
  const prefix = storagePrefix(supabaseUrl);
  if (!prefix) return items;
  const byId = new Map(images.map(image => [image.id, image]));
  return items.map(item => {
    const image = byId.get(item.id);
    if (!item.imageRef || image?.imageRef !== item.imageRef || !image.imageUrl ||
        !signedImage(prefix, item.imageRef, image.imageUrl)) return item;
    return { ...item, imageUrl: image.imageUrl };
  });
}
