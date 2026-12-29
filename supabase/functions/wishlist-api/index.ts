import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { safeFetchProduct, validatePublicHttpsUrl, WildberriesImportError } from "./_shared/product-import.ts";
import { constantTimeEqual, createStoredAccessCode, encryptEmail, randomToken, sha256, signToken, verifyAccessCode, verifyToken } from "./_shared/security.ts";
import { CompositionValidationError, emptyComposition, validateComposition, type CompositionDocument } from "./_shared/composition.ts";

declare const Deno: { env: { get(key: string): string | undefined }; serve(handler: (request: Request) => Promise<Response>): unknown };
export type RuntimeEnv = Record<string, string | undefined>;
type Db = SupabaseClient;
type Row = Record<string, unknown>;
type Context = { owner: { email: string; displayName: string } | null; access: boolean; guestId: string | null };
const ACCESS_SECONDS = 30 * 24 * 3600;
const OWNER_SECONDS = 7 * 24 * 3600;
const GUEST_SECONDS = 365 * 24 * 3600;
const AUDIENCE = "private-wishlist";
const TABLES = { items: "wishlist_items", settings: "wishlist_settings", events: "wishlist_events" };
const COMPOSITION_KEY = "composition_v1";
const OWNER_PASSWORD_KEY = "owner_password_v1";
const MAX_OWNER_IMAGE_BYTES = 5 * 1024 * 1024;
type CompositionEnvelope = { revision: string | null; composition: CompositionDocument };
type OwnerPasswordSetting = { present: boolean; value: { raw: string; generation: string } | null };

class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
function required(env: RuntimeEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new ApiError(503, "NOT_CONFIGURED", "Сервис ещё не настроен");
  return value;
}
function cors(request: Request, env: RuntimeEnv): Headers {
  const origin = request.headers.get("Origin");
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean);
  if (origin && !allowed.includes(origin)) throw new ApiError(403, "ORIGIN_FORBIDDEN", "Этот адрес сайта не разрешён");
  const headers = new Headers({
    "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow, noarchive", Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, apikey, X-Wishlist-Guest, X-Wishlist-Maintenance, Content-Type, Cache-Control, Pragma",
    "Access-Control-Max-Age": "600",
  });
  if (origin) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}
function json(value: unknown, headers: Headers, status = 200): Response {
  const result = new Headers(headers);
  result.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), { status, headers: result });
}
async function body(request: Request, maximum = 65536): Promise<Row> {
  if (Number(request.headers.get("Content-Length") ?? 0) > maximum) throw new ApiError(413, "BODY_TOO_LARGE", "Слишком большой запрос");
  if (!request.body) return {};
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maximum) { await reader.cancel(); throw new ApiError(413, "BODY_TOO_LARGE", "Слишком большой запрос"); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Row;
  } catch { throw new ApiError(400, "INVALID_JSON", "Некорректный запрос"); }
}
async function uploadOwnerImage(request: Request, db: Db): Promise<Row> {
  if (request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() !== "image/png") {
    throw new ApiError(415, "INVALID_IMAGE", "Загрузите изображение PNG с прозрачным фоном");
  }
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_OWNER_IMAGE_BYTES) {
    throw new ApiError(413, "IMAGE_TOO_LARGE", "Изображение должно быть не больше 5 МБ");
  }
  if (!request.body) throw new ApiError(400, "INVALID_IMAGE", "Выберите изображение PNG");
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > MAX_OWNER_IMAGE_BYTES) { await reader.cancel(); throw new ApiError(413, "IMAGE_TOO_LARGE", "Изображение должно быть не больше 5 МБ"); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33 || signature.some((value, index) => bytes[index] !== value) ||
      bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) {
    throw new ApiError(400, "INVALID_IMAGE", "Файл не является изображением PNG");
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = header.getUint32(16), height = header.getUint32(20);
  if (width < 64 || height < 64 || width > 4096 || height > 4096 || bytes[25] !== 6) {
    throw new ApiError(400, "INVALID_IMAGE", "Нужен PNG с прозрачностью размером от 64 до 4096 пикселей");
  }
  const path = `catalog/${crypto.randomUUID()}.png`;
  const bucket = db.storage.from("wishlist-images");
  const { error } = await bucket.upload(path, bytes, { contentType: "image/png", cacheControl: "3600", upsert: false });
  if (error) throw new ApiError(503, "IMAGE_UPLOAD_FAILED", "Не удалось сохранить изображение. Попробуйте ещё раз");
  const signed = await bucket.createSignedUrl(path, 3600);
  return { imageSource: `storage://${path}`, imageUrl: signed.error ? null : signed.data?.signedUrl ?? null };
}
function string(value: unknown, maximum: number, mandatory = false): string | null {
  if (value === null || value === undefined || value === "") {
    if (mandatory) throw new ApiError(400, "INVALID_INPUT", "Заполните обязательные поля");
    return null;
  }
  if (typeof value !== "string" || !value.trim() || value.length > maximum) throw new ApiError(400, "INVALID_INPUT", "Некорректное значение поля");
  return value.trim();
}
function integer(value: unknown, minimum: number, maximum: number, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) throw new ApiError(400, "INVALID_INPUT", "Некорректное количество");
  return number;
}
function price(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100_000_000) throw new ApiError(400, "INVALID_INPUT", "Некорректная цена");
  return number;
}
function publicUrl(source: string): string {
  try { return validatePublicHttpsUrl(source).toString(); }
  catch { throw new ApiError(400, "INVALID_URL", "Нужна корректная HTTPS-ссылка на общедоступную страницу"); }
}
function validImagePath(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,500}$/u.test(value) || value.split("/").some(part => !part || part === "." || part === "..")) throw new ApiError(400, "INVALID_IMAGE", "Некорректное изображение");
  return value;
}
function imageSource(value: unknown): { image_url: string | null; image_storage_path: string | null } {
  const source = string(value, 2000);
  if (!source) return { image_url: null, image_storage_path: null };
  if (source.startsWith("storage://")) return { image_url: null, image_storage_path: validImagePath(source.slice(10)) };
  return { image_url: publicUrl(source), image_storage_path: null };
}
function imageCrop(value: unknown): { x: number; y: number; width: number; height: number } | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "INVALID_IMAGE_CROP", "Некорректная область изображения");
  const { x, y, width, height } = value as Row;
  if (
    typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 1 ||
    typeof y !== "number" || !Number.isFinite(y) || y < 0 || y > 1 ||
    typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 1 ||
    typeof height !== "number" || !Number.isFinite(height) || height <= 0 || height > 1 ||
    x + width > 1.00001 || y + height > 1.00001
  ) throw new ApiError(400, "INVALID_IMAGE_CROP", "Некорректная область изображения");
  return { x, y, width, height };
}
function imagePresentation(data: Row, create: boolean): Row {
  const result: Row = {};
  if (create || "imageStyle" in data) {
    const style = data.imageStyle ?? "organic";
    if (style !== "cutout" && style !== "organic") throw new ApiError(400, "INVALID_IMAGE_STYLE", "Некорректный стиль изображения");
    result.image_style = style;
  }
  if (create || "imageZoom" in data) {
    const zoom = data.imageZoom == null ? 1.45 : Number(data.imageZoom);
    if (!Number.isFinite(zoom) || zoom < 1.3 || zoom > 1.5) throw new ApiError(400, "INVALID_IMAGE_ZOOM", "Масштаб изображения должен быть от 1,3 до 1,5");
    result.image_zoom = zoom;
  }
  if (create || "imagePosition" in data) {
    const position = data.imagePosition == null ? "50% 50%" : string(data.imagePosition, 24, true)!.replace(/\s+/gu, " ");
    if (!/^(100|[0-9]{1,2})% (100|[0-9]{1,2})%$/u.test(position)) throw new ApiError(400, "INVALID_IMAGE_POSITION", "Положение изображения задаётся двумя процентами от 0 до 100");
    result.image_position = position;
  }
  if (create || "imageCrop" in data) result.image_crop = imageCrop(data.imageCrop);
  return result;
}
function itemInput(data: Row, create: boolean, id: string): Row {
  const result: Row = { id };
  Object.assign(result, imagePresentation(data, create));
  const strings = { title: 240, brand: 160, description: 2000, category: 100, size: 160, color: 160, variant: 500 };
  for (const [key, maximum] of Object.entries(strings)) if (create || key in data) result[key] = string(data[key], maximum, key === "title" || key === "category");
  if (create || "sourceUrl" in data) result.source_url = publicUrl(string(data.sourceUrl, 2000, true)!);
  if (create || "imageSource" in data || "imageUrl" in data) Object.assign(result, imageSource(data.imageSource ?? data.imageUrl));
  if (create || "priceExact" in data) result.price_exact = price(data.priceExact);
  if (create || "priceNote" in data) result.price_note = string(data.priceNote, 240);
  if (data.currency && data.currency !== "RUB") throw new ApiError(400, "INVALID_CURRENCY", "Цены списка указываются в рублях");
  if (create || "desiredQuantity" in data) result.desired_quantity = integer(data.desiredQuantity, 1, 100, 1);
  if (create || "priority" in data) result.priority = integer(data.priority, 0, 5, 0);
  if (create || "sortOrder" in data) result.sort_order = integer(data.sortOrder, 0, Number.MAX_SAFE_INTEGER, Date.now());
  if (create || "allowAlternatives" in data) result.allow_alternatives = data.allowAlternatives === true;
  if (create || "cardSize" in data) {
    const size = data.cardSize ?? "standard";
    if (!["standard", "feature", "postcard"].includes(String(size))) throw new ApiError(400, "INVALID_INPUT", "Некорректный размер карточки");
    result.card_size = size;
  }
  if (create) result.price_checked_at = result.price_exact === null ? null : now();
  return result;
}
function now(): number { return Math.floor(Date.now() / 1000); }
async function setting(db: Db, key: string): Promise<string | null> {
  const { data, error } = await db.from(TABLES.settings).select("value").eq("key", key).maybeSingle();
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось обратиться к базе");
  return data?.value == null ? null : String(data.value);
}
function encodedBytes(value: unknown, minimum: number, maximum: number): boolean {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value) || value.length > Math.ceil(maximum * 4 / 3)) return false;
  try {
    const normal = value.replaceAll("-", "+").replaceAll("_", "/");
    const decoded = atob(normal.padEnd(Math.ceil(normal.length / 4) * 4, "="));
    return decoded.length >= minimum && decoded.length <= maximum && btoa(decoded).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "") === value;
  } catch { return false; }
}
async function ownerPasswordSetting(db: Db): Promise<OwnerPasswordSetting> {
  const { data, error } = await db.from(TABLES.settings).select("value").eq("key", OWNER_PASSWORD_KEY).maybeSingle();
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось проверить доступ");
  if (!data) return { present: false, value: null };
  // An existing but damaged setting must never re-enable the legacy email login.
  const invalid = { present: true, value: null };
  if (typeof data.value !== "string" || data.value.length > 4096) return invalid;
  try {
    const stored: unknown = JSON.parse(data.value);
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return invalid;
    const value = stored as Row;
    if (value.version !== 1 || !encodedBytes(value.salt, 16, 64) || !encodedBytes(value.hash, 32, 32) ||
      typeof value.iterations !== "number" || !Number.isSafeInteger(value.iterations) || value.iterations < 100000 || value.iterations > 1000000 ||
      typeof value.generation !== "string" || !/^[A-Za-z0-9_-]{1,100}$/u.test(value.generation)) return invalid;
    return { present: true, value: { raw: data.value, generation: value.generation } };
  } catch { return invalid; }
}
function guestComposition(document: CompositionDocument, items: Row[]): CompositionDocument {
  const activeIds = new Set(items.filter(item => item.lifecycle === "active").map(item => String(item.id)));
  return guestCompositionForIds(document, activeIds);
}
function guestCompositionForIds(document: CompositionDocument, activeIds: ReadonlySet<string>): CompositionDocument {
  return {
    version: 1,
    sections: Object.fromEntries(Object.entries(document.sections).map(([section, layouts]) => [
      section,
      Object.fromEntries(Object.entries(layouts).map(([view, layout]) => [
        view,
        { ...layout, items: Object.fromEntries(Object.entries(layout.items).filter(([id]) => activeIds.has(id))) },
      ])),
    ])),
  };
}
async function readComposition(db: Db): Promise<{ updatedAt: number | null; envelope: CompositionEnvelope }> {
  const { data, error } = await db.from(TABLES.settings).select("value,updated_at").eq("key", COMPOSITION_KEY).maybeSingle();
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось прочитать компоновку");
  if (!data) return { updatedAt: null, envelope: { revision: null, composition: emptyComposition() } };
  try {
    const updatedAt = Number(data.updated_at);
    if (data.updated_at == null || !Number.isSafeInteger(updatedAt) || updatedAt < 0 || updatedAt >= Number.MAX_SAFE_INTEGER || typeof data.value !== "string") throw new Error();
    const stored = JSON.parse(data.value);
    if (!stored || typeof stored !== "object" || Array.isArray(stored) || Object.keys(stored).length !== 2 || typeof stored.revision !== "string" || !/^[A-Za-z0-9_-]{1,100}$/u.test(stored.revision)) throw new Error();
    return { updatedAt, envelope: { revision: stored.revision, composition: validateComposition(stored.composition) } };
  } catch { throw new ApiError(503, "COMPOSITION_UNAVAILABLE", "Не удалось прочитать сохранённую компоновку"); }
}
async function saveComposition(request: Request, db: Db): Promise<CompositionEnvelope> {
  // Up to six desktop/mobile canvases can exceed the normal 64 KiB API limit.
  // The larger bound applies only to this owner-only document endpoint.
  const input = await body(request, 256 * 1024);
  if (Object.keys(input).some(key => key !== "revision" && key !== "composition") || !("revision" in input) || (input.revision !== null && (typeof input.revision !== "string" || !/^[A-Za-z0-9_-]{1,100}$/u.test(input.revision)))) throw new ApiError(400, "INVALID_COMPOSITION", "Некорректная версия компоновки");
  let composition: CompositionDocument;
  try { composition = validateComposition(input.composition); }
  catch (error) {
    if (error instanceof CompositionValidationError) throw new ApiError(400, "INVALID_COMPOSITION", error.message);
    throw error;
  }
  const previous = await readComposition(db);
  const conflict = () => new ApiError(409, "COMPOSITION_CONFLICT", "Компоновка изменилась в другой вкладке. Загрузите актуальную версию перед сохранением");
  if (input.revision !== previous.envelope.revision) throw conflict();
  const envelope: CompositionEnvelope = { revision: crypto.randomUUID(), composition };
  const value = JSON.stringify(envelope);
  // This settings key uses a monotonic timestamp as the SQL CAS token. A save
  // always advances it, including multiple writes in the same wall-clock second.
  // Filtering on the complete JSON value would exceed proxy URL limits.
  const updatedAt = previous.updatedAt === null ? now() : Math.max(now(), previous.updatedAt + 1);
  const query = previous.updatedAt === null
    ? db.from(TABLES.settings).insert({ key: COMPOSITION_KEY, value, updated_at: updatedAt })
    : db.from(TABLES.settings).update({ value, updated_at: updatedAt }).eq("key", COMPOSITION_KEY).eq("updated_at", previous.updatedAt);
  const { data, error } = await query.select("value").maybeSingle();
  if (error?.code === "23505") throw conflict();
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось сохранить компоновку");
  if (!data) {
    if (previous.updatedAt !== null) throw conflict();
    throw new ApiError(503, "DATABASE_ERROR", "Не удалось подтвердить сохранение компоновки");
  }
  if (data.value !== value) throw new ApiError(503, "DATABASE_ERROR", "Не удалось подтвердить сохранение компоновки");
  return envelope;
}
async function rpc(db: Db, name: string, args: Row = {}): Promise<Row> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось сохранить изменение");
  return data as Row;
}
function resultError(result: Row): void {
  if (result.ok !== false) return;
  const code = String(result.code ?? "INVALID_INPUT");
  if (code === "RESERVATION_CONFLICT") throw new ApiError(409, code, "Эта позиция забронирована. Продолжить действие?");
  if (code === "NOT_FOUND") throw new ApiError(404, code, "Позиция или бронь не найдена");
  if (code === "ITEM_CHANGED") throw new ApiError(409, code, "Позиция уже изменилась. Обновите страницу");
  throw new ApiError(400, code, "Некорректные данные");
}
async function identity(token: string | null, env: RuntimeEnv): Promise<string | null> {
  const payload = await verifyToken(token ?? "", required(env, "WISHLIST_SESSION_SECRET"));
  if (payload?.v !== 1 || payload.purpose !== "guest" || payload.aud !== AUDIENCE || typeof payload.guestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(payload.guestId)) return null;
  return payload.guestId;
}
async function context(request: Request, env: RuntimeEnv, db: Db, credentials?: { accessToken: string; guestToken: string | null }): Promise<Context> {
  const bearer = credentials ? credentials.accessToken : request.headers.get("Authorization")?.replace(/^Bearer\s+/iu, "") ?? "";
  const guestId = await identity(credentials ? credentials.guestToken : request.headers.get("X-Wishlist-Guest"), env);
  if (!bearer || bearer.length > 16384) return { owner: null, access: false, guestId };
  const ownToken = await verifyToken(bearer, required(env, "WISHLIST_SESSION_SECRET"));
  if (ownToken?.v === 1 && ownToken.purpose === "access" && ownToken.aud === AUDIENCE) {
    const generation = await setting(db, "guest_access_generation") ?? "1";
    return { owner: null, access: ownToken.generation === generation, guestId };
  }
  const ownerPassword = await ownerPasswordSetting(db);
  if (ownerPassword.present) {
    const issued = ownToken?.iat, expires = ownToken?.exp;
    const valid = ownerPassword.value && ownToken?.v === 1 && ownToken.purpose === "owner" && ownToken.aud === AUDIENCE &&
      ownToken.generation === ownerPassword.value.generation && typeof issued === "number" && Number.isSafeInteger(issued) && issued >= 0 && issued <= now() + 60 &&
      typeof expires === "number" && expires > issued && expires - issued <= OWNER_SECONDS;
    return { owner: valid ? { email: "", displayName: "Riri" } : null, access: Boolean(valid), guestId };
  }
  // Project capabilities cannot be substituted for an Auth JWT during migration.
  if (ownToken || bearer.split(".").length === 2) return { owner: null, access: false, guestId };
  // Only the Auth server's verified result is trusted, never browser identity headers.
  const { data, error } = await db.auth.getUser(bearer);
  const user = error ? null : data.user;
  if (user?.email_confirmed_at && user.email?.trim().toLowerCase() === required(env, "OWNER_EMAIL").toLowerCase()) return { owner: { email: user.email, displayName: String(user.user_metadata?.full_name || user.email) }, access: true, guestId };
  return { owner: null, access: false, guestId };
}
function mustAccess(ctx: Context): void { if (!ctx.access) throw new ApiError(401, "ACCESS_REQUIRED", "Введите код доступа"); }
function mustOwner(ctx: Context): void { if (!ctx.owner) throw new ApiError(403, "OWNER_REQUIRED", "Доступ только для владелицы"); }
function mustGuest(ctx: Context): string {
  if (ctx.owner) throw new ApiError(403, "OWNER_PRIVACY", "В режиме владелицы брони скрыты");
  mustAccess(ctx);
  if (!ctx.guestId) throw new ApiError(401, "IDENTITY_REQUIRED", "Введите код ещё раз, чтобы восстановить гостевой сеанс");
  return ctx.guestId;
}
function imageRef(row: Row): string | null {
  return row.image_storage_path ? validImagePath(String(row.image_storage_path)) : null;
}
function availability(row: Row, neutral: boolean) {
  const desired = Number(row.desired_quantity), reserved = neutral ? 0 : Number(row.reserved_quantity ?? 0), purchased = neutral ? 0 : Number(row.purchased_quantity ?? 0), mine = neutral ? 0 : Number(row.mine_quantity ?? 0), mineRank = neutral ? 0 : Number(row.mine_status_rank ?? 0);
  return { desired, reserved, purchased, remaining: Math.max(0, desired - reserved), state: purchased >= desired ? "purchased" : reserved >= desired ? "reserved" : reserved > 0 ? "partial" : "available", isMine: mine > 0, mineStatus: mineRank === 2 ? "purchased" : mineRank === 1 ? "reserved" : null };
}
function cardFields(row: Row) {
  return {
    id: row.id, title: row.title, brand: row.brand, category: row.category, sourceUrl: row.source_url,
    imageStyle: row.image_style ?? "organic", imageZoom: Number(row.image_zoom ?? 1.45), imagePosition: row.image_position ?? "50% 50%", imageCrop: imageCrop(row.image_crop),
    size: row.size, color: row.color, variant: row.variant, desiredQuantity: Number(row.desired_quantity),
    priority: Number(row.priority), allowAlternatives: row.allow_alternatives, updatedAt: row.updated_at,
  };
}
// A card index never waits for Storage. Only the server can turn a reference
// into a URL, after checking access and active item membership again.
function indexView(row: Row, neutral: boolean) {
  const ref = imageRef(row);
  return {
    ...cardFields(row), availability: availability(row, neutral),
    imageRef: ref, imageUrl: !ref && row.image_url ? String(row.image_url) : null,
  };
}
async function itemView(row: Row, db: Db, owner: boolean, neutral = false, signedImages?: ReadonlyMap<string, string | null>): Promise<Row> {
  const storagePath = imageRef(row);
  let imageUrl = row.image_url ? String(row.image_url) : null;
  if (storagePath) {
    if (signedImages) imageUrl = signedImages.get(storagePath) ?? null;
    else {
      const { data, error } = await db.storage.from("wishlist-images").createSignedUrl(storagePath, 3600);
      imageUrl = error ? null : data.signedUrl;
    }
  }
  const exact = row.price_exact == null ? null : Number(row.price_exact);
  const value: Row = {
    ...cardFields(row), description: row.description, imageUrl,
    priceExact: exact, approximatePrice: exact === null ? null : Math.round(exact / 100) * 100,
    priceNote: row.price_note ?? null, currency: "RUB", lifecycle: row.lifecycle,
    cardSize: row.card_size, sortOrder: Number(row.sort_order), priceCheckedAt: row.price_checked_at,
    createdAt: row.created_at,
  };
  if (owner) value.imageSource = storagePath ? `storage://${storagePath}` : row.image_url ?? null;
  else value.availability = availability(row, neutral);
  return value;
}
async function signedImageUrls(db: Db, refs: string[], failOnBatchError = false) {
  const paths = [...new Set(refs)];
  const images = new Map<string, string | null>(paths.map(path => [path, null]));
  if (paths.length) {
    // One Storage round trip per catalogue, after access verification. A failed
    // object stays unavailable without hiding the other wishes or exposing it.
    const { data, error } = await db.storage.from("wishlist-images").createSignedUrls(paths, 3600);
    if (error && failOnBatchError) throw new ApiError(503, "IMAGES_UNAVAILABLE", "Не удалось получить изображения");
    if (!error) for (const image of data ?? []) {
      if (image.path && images.has(image.path) && !image.error && image.signedUrl) images.set(image.path, image.signedUrl);
    }
  }
  return images;
}
async function itemViews(rows: Row[], db: Db, owner: boolean, neutral = false): Promise<Row[]> {
  const images = await signedImageUrls(db, rows.flatMap(row => imageRef(row) ?? []));
  return Promise.all(rows.map(row => itemView(row, db, owner, neutral, images)));
}
async function listItemRows(db: Db, ctx: Context, ownerList = false): Promise<Row[]> {
  if (ownerList || ctx.owner) {
    let query = db.from(TABLES.items).select("*").order("sort_order").order("id");
    if (!ownerList) query = query.eq("lifecycle", "active");
    const { data, error } = await query;
    if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось загрузить желания");
    return (data ?? []) as Row[];
  }
  const { data, error } = await db.rpc("wishlist_public_items", { p_guest_id: ctx.guestId ?? "" });
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось загрузить желания");
  return (data ?? []) as Row[];
}
async function listItems(db: Db, ctx: Context, ownerList = false): Promise<Row[]> {
  return itemViews(await listItemRows(db, ctx, ownerList), db, ownerList, Boolean(ctx.owner) || ownerList);
}
async function activeItemIds(db: Db): Promise<Set<string>> {
  const { data, error } = await db.from(TABLES.items).select("id").eq("lifecycle", "active");
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось загрузить желания");
  return new Set((data ?? []).map(row => String(row.id)));
}
function catalogIndex(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) throw new ApiError(400, "INVALID_INPUT", "Некорректная часть коллекции");
  return value;
}
async function catalogImages(db: Db, ctx: Context, ids: unknown) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 8 ||
      ids.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/u.test(id)) || new Set(ids).size !== ids.length) {
    throw new ApiError(400, "INVALID_INPUT", "Некорректный список желаний");
  }
  const active = new Map((await listItemRows(db, ctx)).filter(row => row.lifecycle === "active").map(row => [row.id, row]));
  const requested = ids.flatMap((id: string) => {
    const row = active.get(id), ref = row && imageRef(row);
    return ref ? [{ id, imageRef: ref }] : [];
  });
  const urls = await signedImageUrls(db, requested.map(image => image.imageRef), true);
  return requested.flatMap(image => {
    const imageUrl = urls.get(image.imageRef);
    return imageUrl ? [{ ...image, imageUrl }] : [];
  });
}
async function access(request: Request, env: RuntimeEnv, db: Db): Promise<Row> {
  const input = await body(request), code = string(input.code, 160, true)!;
  const incomingGuestToken = input.guestToken === undefined ? request.headers.get("X-Wishlist-Guest") : string(input.guestToken, 16384);
  const window = Math.floor(now() / 900) * 900;
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
  const [attempt, globalAttempt] = await Promise.all([
    db.rpc("wishlist_access_attempt", { p_bucket: `${await sha256(ip)}:${window}`, p_window: window }),
    db.rpc("wishlist_access_attempt", { p_bucket: `global:${window}`, p_window: window }),
  ]);
  if (attempt.error || globalAttempt.error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось проверить доступ");
  if (Number(attempt.data) > 10 || Number(globalAttempt.data) > 250) throw new ApiError(429, "RATE_LIMITED", "Слишком много попыток. Попробуйте позже");
  if (!await verifyAccessCode(code, await setting(db, "guest_access_code"), required(env, "GUEST_ACCESS_CODE"))) throw new ApiError(401, "WRONG_CODE", "Код не подошёл");
  const generation = await setting(db, "guest_access_generation") ?? "1", guestId = await identity(incomingGuestToken, env) ?? crypto.randomUUID();
  const secret = required(env, "WISHLIST_SESSION_SECRET"), expiresAt = now() + ACCESS_SECONDS;
  const [accessToken, guestToken] = await Promise.all([
    signToken({ v: 1, purpose: "access", aud: AUDIENCE, generation, iat: now(), exp: expiresAt }, secret),
    signToken({ v: 1, purpose: "guest", aud: AUDIENCE, guestId, iat: now(), exp: now() + GUEST_SECONDS }, secret),
  ]);
  return { ok: true, accessToken, guestToken, expiresAt };
}
async function ownerLogin(request: Request, env: RuntimeEnv, db: Db): Promise<Row> {
  const input = await body(request), password = input.password;
  // A password is exact input; spaces must not silently change its meaning.
  if (typeof password !== "string" || password.length === 0 || password.length > 1024) throw new ApiError(400, "INVALID_INPUT", "Введите пароль");
  const window = Math.floor(now() / 900) * 900;
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
  const bucket = await sha256(ip);
  const [attempt, globalAttempt] = await Promise.all([
    db.rpc("wishlist_access_attempt", { p_bucket: `owner:${bucket}:${window}`, p_window: window }),
    db.rpc("wishlist_access_attempt", { p_bucket: `owner:global:${window}`, p_window: window }),
  ]);
  if (attempt.error || globalAttempt.error || !Number.isSafeInteger(attempt.data) || attempt.data < 1 || !Number.isSafeInteger(globalAttempt.data) || globalAttempt.data < 1) throw new ApiError(503, "DATABASE_ERROR", "Не удалось проверить доступ");
  if (attempt.data > 8 || globalAttempt.data > 80) throw new ApiError(429, "RATE_LIMITED", "Слишком много попыток. Попробуйте позже");
  const configured = await ownerPasswordSetting(db);
  if (!configured.value) throw new ApiError(503, "OWNER_LOGIN_UNAVAILABLE", "Вход владелицы пока недоступен");
  if (!await verifyAccessCode(password, configured.value.raw, "")) throw new ApiError(401, "OWNER_PASSWORD_INVALID", "Пароль не подошёл");
  const issued = now(), expiresAt = issued + OWNER_SECONDS;
  const ownerToken = await signToken({ v: 1, purpose: "owner", aud: AUDIENCE, generation: configured.value.generation, iat: issued, exp: expiresAt }, required(env, "WISHLIST_SESSION_SECRET"));
  return { ownerToken, expiresAt, owner: { displayName: "Riri" } };
}
async function cancellationEmail(env: RuntimeEnv, to: string | null, cancelUrl: string, title: string): Promise<string> {
  if (!to || !env.RESEND_API_KEY || !env.MAIL_FROM) return "not_configured";
  const escaped = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  try {
    const response = await fetch("https://api.resend.com/emails", { method: "POST", signal: AbortSignal.timeout(10000), headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.RESEND_API_KEY}` }, body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject: "Ссылка для управления бронью", html: `<p>Вы выбрали подарок «${escaped(title)}».</p><p><a href="${escaped(cancelUrl)}">Управлять бронью</a></p><p>Открытие ссылки само по себе ничего не отменяет.</p>` }) });
    return response.ok ? "sent" : "failed";
  } catch { return "failed"; }
}
function cancelUrl(env: RuntimeEnv, token: string): string {
  const url = new URL(required(env, "PUBLIC_SITE_URL"));
  if (!(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) throw new ApiError(503, "NOT_CONFIGURED", "Адрес сайта не настроен");
  url.search = ""; url.hash = `/cancel/${token}`;
  return url.toString();
}
async function reservation(request: Request, env: RuntimeEnv, db: Db, ctx: Context): Promise<Row> {
  if (ctx.owner) mustGuest(ctx);
  const input = await body(request);
  if (request.method === "DELETE") {
    const token = string(input.token, 200), guestId = token ? null : mustGuest(ctx);
    const result = await rpc(db, "wishlist_cancel", { p_item_id: token ? null : string(input.itemId, 100, true), p_guest_id: guestId, p_token_hash: token ? await sha256(token) : null });
    resultError(result); return { ok: true };
  }
  const guestId = mustGuest(ctx), itemId = string(input.itemId, 100, true)!;
  if (request.method === "PATCH") {
    if (input.action !== "purchased") throw new ApiError(400, "INVALID_INPUT", "Неизвестное действие");
    const result = await rpc(db, "wishlist_purchase", { p_item_id: itemId, p_guest_id: guestId });
    resultError(result); return { reservation: result.reservation };
  }
  if (request.method !== "POST") throw new ApiError(405, "METHOD_NOT_ALLOWED", "Метод не поддерживается");
  const quantity = integer(input.quantity, 1, 100, 1), email = string(input.email, 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) throw new ApiError(400, "INVALID_EMAIL", "Проверьте email");
  const encrypted = email ? await encryptEmail(email, required(env, "PII_ENCRYPTION_KEY")) : null, token = randomToken(32);
  const url = cancelUrl(env, token); // Validate before committing a reservation.
  const result = await rpc(db, "wishlist_reserve", { p_item_id: itemId, p_guest_id: guestId, p_quantity: quantity, p_cancel_token_hash: await sha256(token), p_email_cipher: encrypted?.cipher ?? null, p_email_iv: encrypted?.iv ?? null });
  resultError(result);
  return { reservation: result.reservation, cancelUrl: url, emailDelivery: await cancellationEmail(env, email, url, String(result.title ?? "подарок")) };
}
async function refreshPrices(request: Request, env: RuntimeEnv, db: Db): Promise<Row> {
  const candidate = request.headers.get("X-Wishlist-Maintenance") ?? "";
  if (!candidate || !constantTimeEqual(candidate, required(env, "WISHLIST_MAINTENANCE_TOKEN"))) throw new ApiError(403, "MAINTENANCE_REQUIRED", "Недостаточно прав");
  const input = await body(request), limit = integer(input.limit, 1, 25, 5), offset = integer(input.offset, 0, 10000, 0);
  const { data, error, count } = await db.from(TABLES.items).select("id,source_url", { count: "exact" }).eq("lifecycle", "active").order("id").range(offset, offset + limit - 1);
  if (error) throw new ApiError(503, "DATABASE_ERROR", "Не удалось загрузить желания");
  let updated = 0, failed = 0;
  for (const row of data ?? []) {
    try {
      const draft = await safeFetchProduct(String(row.source_url));
      if (draft.priceExact === null || !draft.currentPriceConfirmed || !draft.unitPriceConfirmed || draft.priceBasis !== "current" || !draft.currencyConfirmed || draft.currency !== "RUB") throw new Error("Current single-offer RUB price was not confirmed");
      const result = await rpc(db, "wishlist_update_price", { p_item_id: row.id, p_price: draft.priceExact, p_checked_at: now(), p_price_note: draft.priceNote });
      if (result.ok === true) updated += 1;
    } catch {
      failed += 1;
      const { error: journalError } = await db.from(TABLES.events).insert({ event_type: "price_check_failed", item_id: row.id, actor_type: "system", metadata: { reason: "source_unavailable_or_unconfirmed_current_unit_rub" } });
      if (journalError) throw new ApiError(503, "DATABASE_ERROR", "Не удалось записать результат проверки цены");
    }
  }
  return { checked: data?.length ?? 0, updated, failed, nextOffset: offset + (data?.length ?? 0) < (count ?? 0) ? offset + (data?.length ?? 0) : null };
}
export async function handleRequest(request: Request, env: RuntimeEnv, injectedDb?: Db): Promise<Response> {
  let headers = new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", Vary: "Origin" });
  try {
    headers = cors(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const path = new URL(request.url).pathname, apiAt = path.indexOf("/api/"), route = apiAt < 0 ? path : path.slice(apiAt).replace(/\/$/u, "");
    const db = injectedDb ?? createClient(required(env, "SUPABASE_URL"), required(env, "SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    if (route === "/api/access" && request.method === "POST") return json(await access(request, env, db), headers);
    if (route === "/api/owner/login" && request.method === "POST") return json(await ownerLogin(request, env, db), headers);
    if (route === "/api/maintenance/refresh-prices" && request.method === "POST") return json(await refreshPrices(request, env, db), headers);
    let credentials: { accessToken: string; guestToken: string | null } | undefined;
    let catalogInput: Row | null = null;
    if (route === "/api/items" && request.method === "POST") {
      if (request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() !== "text/plain") throw new ApiError(415, "INVALID_CONTENT_TYPE", "Ожидается текстовый запрос");
      const input = await body(request, 32 * 1024);
      const segment = input.segment;
      const allowed = segment === undefined ? ["accessToken", "guestToken"]
        : segment === "snapshot" ? ["accessToken", "guestToken", "segment"]
        : segment === "items" || segment === "index" ? ["accessToken", "guestToken", "segment", "offset", "limit"]
        : segment === "images" ? ["accessToken", "guestToken", "segment", "ids"]
        : segment === "composition" ? ["accessToken", "guestToken", "segment", "section", "viewport"] : null;
      if (!allowed || Object.keys(input).some(key => !allowed.includes(key))) throw new ApiError(400, "INVALID_INPUT", "Некорректный запрос");
      catalogInput = input;
      credentials = { accessToken: string(input.accessToken, 16384) ?? "", guestToken: string(input.guestToken, 16384) };
    }
    const ctx = await context(request, env, db, credentials);
    if (route === "/api/items" && (request.method === "GET" || request.method === "POST")) {
      mustAccess(ctx);
      if (catalogInput?.segment === "snapshot") {
        const rows = (await listItemRows(db, ctx)).filter(row => row.lifecycle === "active");
        if (rows.length > 300) throw new ApiError(413, "CATALOG_TOO_LARGE", "В коллекции больше 300 желаний");
        const items = rows.map(row => indexView(row, Boolean(ctx.owner)));
        return json({ items, total: rows.length, offset: 0, ownerPrivacy: Boolean(ctx.owner) }, headers);
      }
      if (catalogInput?.segment === "index") {
        const offset = catalogIndex(catalogInput.offset, 0, 10000), limit = catalogIndex(catalogInput.limit, 1, 16);
        const rows = (await listItemRows(db, ctx)).filter(row => row.lifecycle === "active");
        const items = rows.slice(offset, offset + limit).map(row => indexView(row, Boolean(ctx.owner)));
        return json({ items, total: rows.length, offset, ownerPrivacy: Boolean(ctx.owner) }, headers);
      }
      if (catalogInput?.segment === "images") {
        const images = await catalogImages(db, ctx, catalogInput.ids);
        return json({ images, ownerPrivacy: Boolean(ctx.owner) }, headers);
      }
      if (catalogInput?.segment === "items") {
        const offset = catalogIndex(catalogInput.offset, 0, 10000), limit = catalogIndex(catalogInput.limit, 1, 8);
        const rows = await listItemRows(db, ctx);
        const items = await itemViews(rows.slice(offset, offset + limit), db, false, Boolean(ctx.owner));
        return json({ items, total: rows.length, offset, ownerPrivacy: Boolean(ctx.owner) }, headers);
      }
      if (catalogInput?.segment === "composition") {
        const section = catalogInput.section;
        if (section !== "beauty" && section !== "inspiration" && section !== "home") throw new ApiError(400, "INVALID_INPUT", "Некорректный раздел коллекции");
        const viewport = catalogInput.viewport;
        if (viewport !== undefined && viewport !== "desktop" && viewport !== "mobile") throw new ApiError(400, "INVALID_INPUT", "Некорректный экран коллекции");
        const saved = await readComposition(db);
        const layouts = saved.envelope.composition.sections[section];
        const selectedLayouts = layouts && viewport ? (layouts[viewport] ? { [viewport]: layouts[viewport] } : {}) : layouts;
        const selected: CompositionDocument = { version: 1, sections: selectedLayouts ? { [section]: selectedLayouts } : {} };
        const composition = ctx.owner ? selected : guestCompositionForIds(selected, await activeItemIds(db));
        return json({ composition, ownerPrivacy: Boolean(ctx.owner) }, headers);
      }
      const [items, saved] = await Promise.all([listItems(db, ctx), readComposition(db)]);
      const composition = ctx.owner ? saved.envelope.composition : guestComposition(saved.envelope.composition, items);
      return json({ items, ownerPrivacy: Boolean(ctx.owner), composition }, headers);
    }
    if (route === "/api/reservations") return json(await reservation(request, env, db, ctx), headers);
    if (!route.startsWith("/api/owner/")) throw new ApiError(404, "NOT_FOUND", "Страница не найдена");
    mustOwner(ctx);
    if (route === "/api/owner/composition" && request.method === "GET") return json((await readComposition(db)).envelope, headers);
    if (route === "/api/owner/composition" && request.method === "POST") return json(await saveComposition(request, db), headers);
    if (route === "/api/owner/images" && request.method === "POST") return json(await uploadOwnerImage(request, db), headers, 201);
    if (route === "/api/owner/session" && request.method === "GET") return json({ owner: ctx.owner }, headers);
    if (route === "/api/owner/stats" && request.method === "GET") return json(await rpc(db, "wishlist_stats"), headers);
    if (route === "/api/owner/items" && request.method === "GET") return json({ items: await listItems(db, ctx, true) }, headers);
    if (route === "/api/owner/import" && request.method === "POST") {
      const input = await body(request);
      try { return json({ draft: await safeFetchProduct(string(input.url, 2000, true)!) }, headers); }
      catch (error) {
        if (error instanceof WildberriesImportError) throw new ApiError(400, "IMPORT_FAILED", "Wildberries не открыл данные товара. Заполните карточку вручную");
        throw new ApiError(400, "IMPORT_FAILED", "Не удалось прочитать страницу. Заполните карточку вручную");
      }
    }
    if (route === "/api/owner/access-code" && request.method === "POST") {
      const code = string((await body(request)).code, 160, true)!;
      if (code.length < 8) throw new ApiError(400, "INVALID_INPUT", "Код должен содержать от 8 символов");
      const result = await rpc(db, "wishlist_set_access_code", { p_hash: JSON.stringify(await createStoredAccessCode(code)) });
      resultError(result); return json({ ok: true }, headers);
    }
    if (route === "/api/owner/items" && request.method === "POST") {
      const result = await rpc(db, "wishlist_save_item", { p_item: itemInput(await body(request), true, `wish-${crypto.randomUUID()}`), p_create: true });
      resultError(result); return json({ item: await itemView(result.item as Row, db, true) }, headers, 201);
    }
    const match = /^\/api\/owner\/items\/([^/]+)$/u.exec(route);
    if (match && ["PATCH", "DELETE"].includes(request.method)) {
      const id = decodeURIComponent(match[1]);
      if (!/^[A-Za-z0-9_-]{1,100}$/u.test(id)) throw new ApiError(400, "INVALID_INPUT", "Некорректная позиция");
      const input = await body(request), action = request.method === "DELETE" ? "changed_mind" : input.action;
      const result = action ? await rpc(db, "wishlist_lifecycle", { p_item_id: id, p_action: String(action), p_confirm: input.confirm === true }) : await rpc(db, "wishlist_save_item", { p_item: itemInput(input, false, id), p_create: false });
      resultError(result); return json({ item: await itemView(result.item as Row, db, true) }, headers);
    }
    throw new ApiError(405, "METHOD_NOT_ALLOWED", "Метод не поддерживается");
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message, message: error.message, code: error.code, ...(error.status === 401 ? { requiresAccess: true } : {}) }, headers, error.status);
    console.error("Wishlist API operation failed"); // Never log bodies, URLs, email, tokens or database messages.
    return json({ error: "Не удалось выполнить действие. Попробуйте ещё раз", code: "INTERNAL_ERROR" }, headers, 500);
  }
}
function runtimeEnv(): RuntimeEnv {
  const keys = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OWNER_EMAIL", "GUEST_ACCESS_CODE", "WISHLIST_SESSION_SECRET", "PII_ENCRYPTION_KEY", "WISHLIST_MAINTENANCE_TOKEN", "ALLOWED_ORIGINS", "PUBLIC_SITE_URL", "RESEND_API_KEY", "MAIL_FROM"];
  return Object.fromEntries(keys.map(key => [key, Deno.env.get(key)]));
}
if (typeof Deno !== "undefined") Deno.serve(request => handleRequest(request, runtimeEnv()));
