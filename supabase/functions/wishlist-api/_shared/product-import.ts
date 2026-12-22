const MAX_REDIRECTS = 3;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

export type ProductDraft = {
  title: string;
  brand: string | null;
  description: string | null;
  priceExact: number | null;
  currency: string;
  currencyConfirmed: boolean;
  priceBasis: "regular" | "current" | "unknown";
  regularPriceConfirmed: boolean;
  currentPriceConfirmed: boolean;
  unitPriceConfirmed: boolean;
  priceNote: string | null;
  imageUrl: string | null;
  sourceUrl: string;
  variant: string | null;
  color?: string | null;
  warnings: string[];
};

/** The owner can still fill a card by hand when both WB sources are unavailable. */
export class WildberriesImportError extends Error {}

export async function safeFetchProduct(source: string): Promise<ProductDraft> {
  const original = validatePublicHttpsUrl(source);
  const wbId = wildberriesProductId(original);
  if (wbId !== null) {
    try { return await fetchWildberriesCard(original, wbId); }
    catch {
      // The CDN volume map can change. Keep the product page as a fallback.
      try { return await fetchProductPage(original); }
      catch { throw new WildberriesImportError("Wildberries не открыл данные товара"); }
    }
  }
  return fetchProductPage(original);
}

async function fetchProductPage(original: URL): Promise<ProductDraft> {
  let current = original;
  let response: Response | null = null;

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    response = await fetchWithTimeout(current);
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    if (redirect === MAX_REDIRECTS) throw new Error("Too many redirects");
    const location = response.headers.get("location");
    if (!location) throw new Error("Redirect is missing Location header");
    current = validatePublicHttpsUrl(new URL(location, current).toString());
  }

  if (!response || !response.ok) {
    throw new Error(`Source returned HTTP ${response?.status ?? "unknown"}`);
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/html") && !contentType.includes("json")) {
    throw new Error("Source is not an HTML or JSON product page");
  }
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) throw new Error("Source page is too large");

  const body = await readLimitedText(response, MAX_BODY_BYTES);
  const draft = extractProduct(body, original);
  if (!draft.title) throw new Error("Could not identify a product title");
  return draft;
}

function wildberriesProductId(url: URL): number | null {
  if (!["wildberries.ru", "www.wildberries.ru", "m.wildberries.ru"].includes(url.hostname.toLowerCase())) return null;
  const match = /^\/catalog\/([1-9]\d{0,12})\/detail\.aspx\/?$/iu.exec(url.pathname);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}

// WB's public CDN uses volume-based baskets. This bounded map is deliberately
// conservative: an unknown future volume falls back to the product page.
const WB_BASKET_VOLUME_CEILINGS = [
  143, 287, 431, 719, 1007, 1061, 1115, 1169, 1313, 1601, 1655,
  1919, 2045, 2189, 2405, 2621, 2837, 3053, 3269, 3484, 3701,
  3917, 4133, 4349, 4565, 4877, 5143, 5500, 5813, 6125, 6435,
  6749, 7061, 7373, 7685, 7997, 8309, 8740, 9173, 9603, 10373,
  11141, 11336,
] as const;

function wildberriesBasket(id: number): number | null {
  const volume = Math.floor(id / 100000);
  const index = WB_BASKET_VOLUME_CEILINGS.findIndex(ceiling => volume <= ceiling);
  return index < 0 ? null : index + 1;
}

async function fetchWildberriesCard(source: URL, id: number): Promise<ProductDraft> {
  const basket = wildberriesBasket(id);
  if (basket === null) throw new Error("Unknown Wildberries CDN volume");
  const volume = Math.floor(id / 100000);
  const part = Math.floor(id / 1000);
  const prefix = `https://basket-${String(basket).padStart(2, "0")}.wbbasket.ru/vol${volume}/part${part}/${id}/`;
  const response = await fetchWithTimeout(new URL(prefix + "info/ru/card.json"));
  if (!response.ok) throw new Error(`Wildberries CDN returned HTTP ${response.status}`);
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("json")) throw new Error("Wildberries CDN did not return JSON");
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) throw new Error("Wildberries card is too large");
  const raw = JSON.parse(await readLimitedText(response, MAX_BODY_BYTES)) as unknown;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid Wildberries card");
  const card = raw as Record<string, unknown>;
  if (card.nm_id !== id || typeof card.imt_name !== "string") throw new Error("Wildberries card does not match the product link");
  const title = cleanText(card.imt_name).slice(0, 240);
  if (!title) throw new Error("Wildberries card has no product title");
  const description = typeof card.description === "string" ? cleanText(card.description).slice(0, 2000) || null : null;
  const brand = cleanText(stringValue(firstObject(card.selling)?.brand_name) ?? "").slice(0, 160) || null;
  const options = objectList(card.options);
  const colorOption = options.find(option => cleanText(stringValue(option.name) ?? "").toLowerCase() === "цвет");
  const color = cleanText(stringValue(colorOption?.value) ?? "").slice(0, 160) || null;
  const media = firstObject(card.media);
  const hasPhoto = Number(media?.photo_count ?? 0) > 0;
  return {
    title, brand, description,
    priceExact: null, currency: "", currencyConfirmed: false,
    priceBasis: "unknown", regularPriceConfirmed: false,
    currentPriceConfirmed: false, unitPriceConfirmed: false, priceNote: null,
    imageUrl: hasPhoto ? prefix + "images/big/1.webp" : null,
    sourceUrl: source.toString(), variant: null, color,
    warnings: ["Проверьте размер и вариант перед публикацией", ...(!hasPhoto ? ["Изображение не найдено — добавьте его вручную"] : [])],
  };
}

export function validatePublicHttpsUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Некорректная ссылка");
  }
  if (url.protocol !== "https:") {
    throw new Error("Разрешены только HTTPS-ссылки");
  }
  if (url.username || url.password) {
    throw new Error("Ссылка не должна содержать учётные данные");
  }
  if (isBlockedHostname(url.hostname)) {
    throw new Error("Этот адрес недоступен для импорта");
  }
  return url;
}

function extractProduct(html: string, sourceUrl: URL): ProductDraft {
  const warnings: string[] = [];
  const selectedProduct = extractJsonLdProduct(html, sourceUrl);
  const jsonLd = selectedProduct.product;
  const brandValue = firstObject(jsonLd?.brand);
  const imageValue = Array.isArray(jsonLd?.image)
    ? jsonLd.image[0]
    : firstObject(jsonLd?.image)?.url ?? jsonLd?.image;
  const title =
    stringValue(jsonLd?.name) ??
    meta(html, "property", "og:title") ??
    meta(html, "name", "twitter:title") ??
    titleTag(html) ??
    "";
  const image =
    stringValue(imageValue) ??
    meta(html, "property", "og:image") ??
    meta(html, "name", "twitter:image");
  const price = selectedProduct.ambiguous ? unknownPrice("На странице несколько товаров: текущая цена выбранной позиции не подтверждена") : extractPrice(html, jsonLd, sourceUrl);

  if (!jsonLd) warnings.push("JSON-LD Product не найден; использованы метаданные страницы");
  if (price.value === null) {
    warnings.push("Цена не распознана — заполните её вручную");
  } else if (!price.currentPriceConfirmed) {
    warnings.push("Текущая цена не подтверждена — проверьте её вручную");
  }
  if (price.warning) warnings.push(price.warning);
  if (
    price.value !== null &&
    (!price.currencyConfirmed || price.currency !== "RUB")
  ) {
    warnings.push(
      price.currencyConfirmed
        ? `Цена указана в ${price.currency}; для списка нужна цена в RUB`
        : "Валюта цены не подтверждена как RUB — проверьте цену вручную",
    );
  }
  if (!image) warnings.push("Изображение не распознано — добавьте его вручную");

  return {
    title: cleanText(title),
    brand:
      cleanText(
        stringValue(brandValue?.name) ?? stringValue(jsonLd?.brand) ?? "",
      ) || null,
    description:
      cleanText(
        stringValue(jsonLd?.description) ??
          meta(html, "property", "og:description") ??
          meta(html, "name", "description") ??
          "",
      ) || null,
    priceExact: price.value,
    currency: price.currency,
    currencyConfirmed: price.currencyConfirmed,
    priceBasis: price.basis,
    regularPriceConfirmed: false,
    currentPriceConfirmed: price.currentPriceConfirmed,
    unitPriceConfirmed: price.unitPriceConfirmed,
    priceNote: price.note,
    imageUrl: image ? safeResolvedImage(image, sourceUrl) : null,
    sourceUrl: sourceUrl.toString(),
    variant: cleanText(stringValue(jsonLd?.sku) ?? "") || null,
    warnings,
  };
}

type ExtractedPrice = {
  value: number | null;
  currency: string;
  currencyConfirmed: boolean;
  basis: ProductDraft["priceBasis"];
  currentPriceConfirmed: boolean;
  unitPriceConfirmed: boolean;
  note: string | null;
  warning?: string;
};
type NoteResult = { note: string | null; ambiguous: boolean };
const conditionalWords = /пэй|\bpay\b|при\s+(?:авторизац|вход|оплат|заказ)|нов(?:ым|ых|ые)\s+клиент|перв(?:ый|ом|ого)\s+заказ|промокод|купон|для\s+участник|по\s+подписк|membership|member\s+price|new\s+customers?|first\s+order|sign[- ]?in|log(?:ged)?[- ]?in/iu;

function unknownPrice(warning?: string, currency = ""): ExtractedPrice {
  return { value: null, currency, currencyConfirmed: Boolean(currency), basis: "unknown", currentPriceConfirmed: false, unitPriceConfirmed: false, note: null, warning };
}
function noteText(values: unknown[]): NoteResult {
  const notes: string[] = [];
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return { note: null, ambiguous: true };
    const note = cleanText(value);
    if (!note || note.length > 240) return { note: null, ambiguous: true };
    if (!notes.includes(note)) notes.push(note);
  }
  const combined = notes.join("; ");
  return { note: combined || null, ambiguous: notes.length > 1 || combined.length > 240 };
}
function recordNotes(records: Array<Record<string, unknown> | null>): NoteResult {
  const values: unknown[] = [];
  for (const record of records) {
    if (!record) continue;
    for (const key of ["priceNote", "priceCondition", "discountCondition", "paymentCondition"]) {
      if (key in record) values.push(record[key]);
    }
    const description = stringValue(record.description);
    if (description && conditionalWords.test(description)) values.push(description);
  }
  return noteText(values);
}
function hasUnsupportedCondition(record: Record<string, unknown> | null): boolean {
  if (!record) return false;
  const keys = ["eligibleCustomerType", "eligibleQuantity", "eligibleTransactionVolume", "validForMemberTier", "memberTier", "membershipRequired", "requiresMembership", "requiresLogin", "requiresAuthentication", "couponCode", "discountCode", "eligiblePaymentMethod"];
  if (keys.some(key => record[key] !== undefined && record[key] !== null && record[key] !== false)) return true;
  return /member|loyalty|coupon|subscription|newcustomer|firstorder/iu.test(stringValue(record.priceType) ?? "");
}
function typeContains(record: Record<string, unknown>, type: string): boolean {
  return (Array.isArray(record["@type"]) ? record["@type"] : [record["@type"]]).some(value => String(value).toLowerCase().endsWith(type.toLowerCase()));
}
function selectOffer(product: Record<string, unknown> | null, source: URL): { offer: Record<string, unknown> | null; ambiguous: boolean } {
  const offers = objectList(product?.offers);
  if (offers.some(offer => typeContains(offer, "AggregateOffer"))) return { offer: null, ambiguous: true };
  if (offers.length < 2) return { offer: offers[0] ?? null, ambiguous: false };
  const exact = offers.filter(offer => {
    try { return typeof offer.url === "string" && new URL(offer.url, source).href === source.href; }
    catch { return false; }
  });
  return exact.length === 1 ? { offer: exact[0], ambiguous: false } : { offer: null, ambiguous: true };
}
function currentPrice(raw: unknown, currencyRaw: unknown, notes: NoteResult, hasUnattachedCondition: boolean): ExtractedPrice {
  const currency = normalizedCurrency(stringValue(currencyRaw));
  const value = parsePrice(raw);
  if (value === null) return unknownPrice("Текущая цена за одну позицию не найдена", currency);
  if (notes.ambiguous || (!notes.note && hasUnattachedCondition)) return unknownPrice("Условия цены не удалось надёжно определить — укажите цену и примечание вручную", currency);
  if (currency !== "RUB") return unknownPrice(currency ? "Валюта текущей цены не подтверждена как RUB" : "Валюта текущей цены не указана", currency);
  return { value, currency, currencyConfirmed: true, basis: "current", currentPriceConfirmed: true, unitPriceConfirmed: true, note: notes.note };
}
function extractPrice(html: string, product: Record<string, unknown> | null, source: URL): ExtractedPrice {
  const selected = selectOffer(product, source), offer = selected.offer;
  if (selected.ambiguous) return unknownPrice("Несколько предложений или диапазон цен: цена выбранной позиции не подтверждена");
  const specifications = [...objectList(product?.priceSpecification), ...objectList(offer?.priceSpecification)];
  if ([product, offer, ...specifications].some(hasUnsupportedCondition)) return unknownPrice("Условное или оптовое предложение требует ручной проверки цены");
  const offerNotes = recordNotes([offer, product]);
  const visible = cleanText(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " "));
  const anyMetaCondition = ["product:price:condition", "product:price:note", "product:sale_price:condition", "product:discount_price:condition", "product:current_price:condition"].some(key => Boolean(meta(html, "property", key) ?? meta(html, "name", key)));
  const hasUnattachedCondition = conditionalWords.test(visible) || anyMetaCondition;
  // These fields describe a current/sale price for the selected Product, never a cart total.
  for (const prefix of ["product:sale_price", "product:discount_price", "product:current_price"]) {
    const raw = meta(html, "property", prefix + ":amount") ?? meta(html, "name", prefix + ":amount");
    if (raw === null) continue;
    const currency = meta(html, "property", prefix + ":currency") ?? meta(html, "name", prefix + ":currency") ?? meta(html, "property", "product:price:currency");
    const notes = noteText([meta(html, "property", prefix + ":condition") ?? meta(html, "name", prefix + ":condition"), meta(html, "property", prefix + ":note") ?? meta(html, "name", prefix + ":note")]);
    return currentPrice(raw, currency, notes, hasUnattachedCondition);
  }
  const genericRaw = meta(html, "property", "product:price:amount") ?? meta(html, "name", "product:price:amount");
  const genericNotes = noteText([meta(html, "property", "product:price:condition") ?? meta(html, "name", "product:price:condition"), meta(html, "property", "product:price:note") ?? meta(html, "name", "product:price:note")]);
  if (genericRaw !== null && (genericNotes.note || genericNotes.ambiguous)) return currentPrice(genericRaw, meta(html, "property", "product:price:currency") ?? offer?.priceCurrency ?? product?.priceCurrency, genericNotes, hasUnattachedCondition);
  if (offer?.price !== undefined && !isRegularPriceType(stringValue(offer.priceType))) {
    return currentPrice(offer.price, offer.priceCurrency ?? product?.priceCurrency ?? meta(html, "property", "product:price:currency"), offerNotes, hasUnattachedCondition);
  }
  if (!offer && product?.price !== undefined && !isRegularPriceType(stringValue(product.priceType))) {
    return currentPrice(product.price, product.priceCurrency ?? meta(html, "property", "product:price:currency"), offerNotes, hasUnattachedCondition);
  }
  if (genericRaw !== null) {
    if (offer && isRegularPriceType(stringValue(offer.priceType)) && parsePrice(genericRaw) === parsePrice(offer.price)) return unknownPrice("В источнике найдена только обычная, а не подтверждённая текущая цена");
    return currentPrice(genericRaw, meta(html, "property", "product:price:currency") ?? offer?.priceCurrency ?? product?.priceCurrency, genericNotes, hasUnattachedCondition);
  }
  // MSRP/list/strikethrough, AggregateOffer.lowPrice/highPrice, basketSum and component
  // UnitPriceSpecification values are not a confirmed current price for one offer.
  return unknownPrice("Подтверждённая текущая цена за одну товарную позицию не найдена");
}

function objectList(value: unknown): Record<string, unknown>[] {
  const values = Array.isArray(value) ? value : [value];
  return values.filter(
    (candidate): candidate is Record<string, unknown> =>
      Boolean(candidate) && typeof candidate === "object",
  );
}

function isRegularPriceType(value: string | null): boolean {
  if (!value) return false;
  const normalized = value.toLowerCase().replace(/[^a-z]/gu, "");
  return [
    "listprice",
    "msrp",
    "originalprice",
    "regularprice",
    "srp",
    "strikethroughprice",
    "wasprice",
  ].some((type) => normalized.endsWith(type));
}

function normalizedCurrency(value: string | null): string {
  return value?.trim().toUpperCase() ?? "";
}

async function fetchWithTimeout(url: URL): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      redirect: "manual",
      signal: controller.signal,
      headers: {
        Accept: "text/html,application/ld+json,application/json;q=0.9",
        "User-Agent": "PrivateWishlistMetadataFetcher/1.0",
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function readLimitedText(response: Response, limit: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel();
      throw new Error("Source page is too large");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function extractJsonLdProduct(html: string, source: URL): { product: Record<string, unknown> | null; ambiguous: boolean } {
  const products: Record<string, unknown>[] = [];
  if (/^\s*[{[]/u.test(html)) {
    try { products.push(...findProducts(JSON.parse(html))); } catch { /* Not a raw Product document. */ }
  }
  const scriptPattern =
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/giu;
  for (const match of html.matchAll(scriptPattern)) {
    try {
      const parsed = JSON.parse(decodeEntities(match[1].trim()));
      products.push(...findProducts(parsed));
    } catch {
      // Invalid JSON-LD is ignored; Open Graph remains available as a fallback.
    }
  }
  const unique = products.filter((value, index) => products.findIndex(other => JSON.stringify(other) === JSON.stringify(value)) === index);
  const exact = unique.filter(product => {
    try { return typeof product.url === "string" && new URL(product.url, source).href === source.href; } catch { return false; }
  });
  if (exact.length === 1) return { product: exact[0], ambiguous: false };
  return { product: unique.length === 1 ? unique[0] : null, ambiguous: unique.length > 1 };
}

function findProducts(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(findProducts);
  if (!value || typeof value !== "object") return [];
  const object = value as Record<string, unknown>;
  const types = Array.isArray(object["@type"])
    ? object["@type"]
    : [object["@type"]];
  if (types.some((type) => String(type).toLowerCase() === "product")) {
    return [object];
  }
  return [...findProducts(object["@graph"]), ...findProducts(object.mainEntity)];
}

function meta(
  html: string,
  attribute: "property" | "name" | "itemprop",
  key: string,
): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const first = new RegExp(
    `<meta\\b[^>]*${attribute}=["']${escaped}["'][^>]*content=["']([^"']+)["'][^>]*>`,
    "iu",
  ).exec(html);
  const second = new RegExp(
    `<meta\\b[^>]*content=["']([^"']+)["'][^>]*${attribute}=["']${escaped}["'][^>]*>`,
    "iu",
  ).exec(html);
  return decodeEntities(first?.[1] ?? second?.[1] ?? "") || null;
}

function titleTag(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  return match ? decodeEntities(match[1]) : null;
}

function parsePrice(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[^\d,.\-]/gu, "")
    .replace(/,(?=\d{1,2}$)/u, ".")
    .replace(/,(?=\d{3}(?:\D|$))/gu, "");
  if (!/\d/u.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function safeResolvedImage(value: string, source: URL): string | null {
  try {
    const url = new URL(value, source);
    if (url.protocol !== "https:" || isBlockedHostname(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function firstObject(value: unknown): Record<string, unknown> | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && typeof candidate === "object"
    ? (candidate as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : null;
}

function cleanText(value: string): string {
  return decodeEntities(value)
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function decodeEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&nbsp;", " ");
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return true;
  }
  if (host.includes(":")) {
    return (
      host === "::" ||
      host === "::1" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      /^fe[89ab]/u.test(host)
    );
  }
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) return false;
  const octets = host.split(".").map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return true;
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}
