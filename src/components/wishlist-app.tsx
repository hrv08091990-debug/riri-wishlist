"use client";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ViewportLayer } from "@/components/viewport-layer";
import { apiFetch, apiGetCatalogSegmentViaXhr, apiGetItemsViaXhr, apiReadCatalog, apiReadCatalogSegment, apiUnlockGuest, catalogAccessSnapshot, invalidateConfirmedCatalogAccess, type CatalogSegment } from "@/lib/api";
import { configurationError, supabaseUrl } from "@/lib/supabase";
import { CatalogAccessError, CatalogHttpError, retryCatalog } from "@/lib/catalog-retry";
import { assetUrl, isPrivatePreview } from "@/lib/assets";
import { clearImageUrlCache, rememberSignedImageUrls, reusableSignedImageUrl } from "@/lib/image-identity";
import { readCompleteJson } from "@/lib/read-complete-json";
import { withDeadline } from "@/lib/catalog-header-fallback";
import { CATALOG_PAGE_SIZE, CatalogIntegrityError, collectCatalogPages, isCatalogSnapshot, isPlausibleCatalogPage, readAdaptivePage, type CatalogItemPage, type CatalogProgress } from "@/lib/catalog-segments";
import { hydrateCatalogImages, loadMissingImages, mergeCatalogImages, validImageBatch, type CatalogImage } from "@/lib/catalog-images";
import { CatalogTransportAccessError, CatalogTransportClientError, firstValidCatalogResponse } from "@/lib/catalog-transport";
import { applyConfirmedReservation, applyConfirmedReservationAction } from "@/lib/confirmed-reservation";
import { COLLECTION_CATEGORIES, collectionCategory } from "@/lib/categories";
import type { WishItem } from "@/lib/wish-item";
export type { WishItem } from "@/lib/wish-item";
import { PublicCompositionCanvas } from "./composition-canvas";
import { parseComposition, type CompositionDocument } from "@/lib/free-composition";
import { GiftButton } from "./gift-button";

type ApiError = {
  error?: string;
  message?: string;
};

type ReservationResult = {
  cancelUrl?: string;
  cancellationUrl?: string;
  emailDelivery?: "sent" | "not_configured" | "failed";
};

const FETCH_TIMEOUT_MS = 12_000;
const HEADER_TIMEOUT_MS = 8_000;
const BODY_TIMEOUT_MS = 8_000;
const XHR_TIMEOUT_MS = 14_000;
type CatalogPayload = { items?: WishItem[]; images?: CatalogImage[]; ownerPrivacy?: boolean; composition?: unknown; total?: number; offset?: number } & ApiError;

async function readCatalogViaFetch(signal: AbortSignal, segment?: CatalogSegment, timeout = FETCH_TIMEOUT_MS): Promise<{ status: number; payload: CatalogPayload | null }> {
  const fetchController = new AbortController();
  const abortFetch = () => fetchController.abort();
  signal.addEventListener("abort", abortFetch, { once: true });
  const startedAt = Date.now();
  try {
    if (signal.aborted) throw new DOMException("Request cancelled.", "AbortError");
    const response = await withDeadline(
      segment ? apiReadCatalogSegment(segment, fetchController.signal) : apiReadCatalog(fetchController.signal),
      Math.min(HEADER_TIMEOUT_MS, timeout),
      "Тайм-аут ожидания ответа для коллекции.",
      abortFetch,
    );
    if (response.status === 401 || response.status === 403 || response.status >= 500) {
      return { status: response.status, payload: null };
    }
    const remaining = Math.max(1, timeout - (Date.now() - startedAt));
    const payload = await withDeadline(
      readCompleteJson<CatalogPayload>(response),
      Math.min(BODY_TIMEOUT_MS, remaining),
      "Тайм-аут чтения ответа для коллекции.",
      abortFetch,
    );
    return { status: response.status, payload };
  } finally {
    signal.removeEventListener("abort", abortFetch);
    abortFetch();
  }
}

async function loadCatalog(signal: AbortSignal): Promise<{ status: number; payload: CatalogPayload | null }> {
  try {
    // Code entry already uses this transport. Give it its full deadline before
    // trying Fetch, instead of starting it after a stalled Fetch has been aborted.
    return await apiGetItemsViaXhr<CatalogPayload>(signal, XHR_TIMEOUT_MS);
  } catch (error) {
    if (signal.aborted || error instanceof RangeError ||
        (error instanceof Error && configurationError && error.message === configurationError)) throw error;
    return readCatalogViaFetch(signal);
  }
}

const COMPOSITION_SECTIONS = ["beauty", "inspiration", "home"] as const;
const SEGMENT_TIMEOUT_MS = 8_000;

function segmentFailure(error: unknown, stage: string): Error {
  if (error instanceof CatalogAccessError) return error;
  if (error instanceof CatalogHttpError) return new Error(`${stage}: ошибка сервера. Попробуйте ещё раз позже.`);
  const causes = error instanceof AggregateError ? error.errors as unknown[] : [error];
  const incomplete = causes.some(cause => cause instanceof SyntaxError || cause instanceof RangeError || cause instanceof CatalogIntegrityError);
  const timedOut = causes.find(cause => cause instanceof Error && /тайм-аут/i.test(cause.message));
  if (timedOut instanceof Error) return new Error(`${stage}: ${timedOut.message} Попробуйте ещё раз.`);
  const kind = incomplete ? "неполный ответ" : "сбой сети";
  return new Error(`${stage}: ${kind}. Попробуйте ещё раз.`);
}

/** Race two browser transports for a small private segment, then stop the loser. */
async function readSegment(segment: CatalogSegment, signal: AbortSignal): Promise<{ status: number; payload: CatalogPayload | null }> {
  const xhrController = new AbortController();
  const fetchController = new AbortController();
  const access = catalogAccessSnapshot();
  const stop = () => { xhrController.abort(); fetchController.abort(); };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) { stop(); throw new DOMException("Request cancelled.", "AbortError"); }
  const timeout = segment.segment === "snapshot" ? 2200 :
    segment.segment === "index" && segment.limit === CATALOG_PAGE_SIZE ? 4000 : SEGMENT_TIMEOUT_MS;
  const validPayload = (payload: CatalogPayload | null) => {
    if (!payload || typeof payload.ownerPrivacy !== "boolean") return false;
    if (segment.segment === "snapshot") return isCatalogSnapshot<WishItem>(payload);
    if (segment.segment === "composition") return !!parseComposition(payload.composition);
    if (segment.segment === "images") return validImageBatch(payload.images, segment.ids);
    return isPlausibleCatalogPage<WishItem>(payload, segment.offset, segment.limit);
  };
  try {
    return await firstValidCatalogResponse(
      apiGetCatalogSegmentViaXhr<CatalogPayload>(segment, xhrController.signal, timeout),
      () => readCatalogViaFetch(fetchController.signal, segment, timeout),
      validPayload,
      () => invalidateConfirmedCatalogAccess(access),
      signal,
    );
  } catch (error) {
    if (error instanceof CatalogTransportAccessError) throw new CatalogAccessError(error.message);
    if (error instanceof CatalogTransportClientError) throw new CatalogHttpError(error.message);
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

function requireSegment(result: { status: number; payload: CatalogPayload | null }): CatalogPayload {
  if (result.status === 401 || result.status === 403) throw new CatalogAccessError("Access required.");
  if (result.status < 200 || result.status >= 300) throw new CatalogHttpError(`Catalog segment returned HTTP ${result.status}.`);
  if (!result.payload) throw new SyntaxError("Incomplete private catalog segment.");
  return result.payload;
}

async function loadSegmentedItems(signal: AbortSignal, onProgress?: (progress: CatalogProgress<WishItem>) => void): Promise<{ status: number; payload: CatalogPayload }> {
  // One database read on a healthy connection; a slow or unsupported snapshot
  // falls back to independent pages without changing the current credentials.
  try {
    const snapshot = requireSegment(await readSegment({ segment: "snapshot" }, signal));
    return { status: 200, payload: snapshot };
  } catch (error) {
    if (signal.aborted || error instanceof CatalogAccessError) throw error;
  }
  try {
    const result = await collectCatalogPages<WishItem>(async (offset, part, totalParts) => {
      const stage = totalParts ? `Товары, часть ${part}/${totalParts}` : "Начало загрузки списка";
      try {
        const read = () => readAdaptivePage<WishItem>(offset, async (start, limit) => {
          const result = await readSegment({ segment: "index", offset: start, limit }, signal);
          return requireSegment(result) as CatalogItemPage<WishItem>;
        }, signal);
        return await retryCatalog(read, signal, part === 1 ? [] : [800, 2500]);
      } catch (error) {
        if (signal.aborted || error instanceof CatalogAccessError) throw error;
        throw segmentFailure(error, stage);
      }
    }, CATALOG_PAGE_SIZE, onProgress);
    return { status: 200, payload: result };
  } catch (error) {
    if (error instanceof CatalogIntegrityError) throw segmentFailure(error, `Товары, часть ${error.part}/${error.totalParts}`);
    throw error;
  }
}

function activeCompositionViewport(): "mobile" | "desktop" {
  const shell = document.querySelector<HTMLElement>(".wishlist-shell");
  return (shell?.clientWidth ?? window.innerWidth) <= 480 ? "mobile" : "desktop";
}

/** Preserve the other viewport during refresh. Drop removed layouts only on a complete read. */
function mergeComposition(first: CompositionDocument | null, second: CompositionDocument | null, replace?: "desktop" | "mobile"): CompositionDocument | null {
  const sections: CompositionDocument["sections"] = {};
  for (const section of COMPOSITION_SECTIONS) {
    const merged = { ...first?.sections[section] };
    if (replace) delete merged[replace];
    Object.assign(merged, second?.sections[section]);
    if (Object.keys(merged).length) sections[section] = merged;
  }
  return parseComposition({ version: 1, sections });
}

async function loadSegmentedComposition(signal: AbortSignal, ownerPrivacy: boolean, viewport: "mobile" | "desktop"): Promise<{ composition: CompositionDocument | null; issue: string | null }> {
  const results = await Promise.allSettled(COMPOSITION_SECTIONS.map(async section => {
    const payload = requireSegment(await readSegment({ segment: "composition", section, viewport }, signal));
    if (payload.ownerPrivacy !== ownerPrivacy) throw new CatalogIntegrityError(1, 1);
    const document = parseComposition(payload.composition);
    if (!document) throw new SyntaxError("Invalid composition segment.");
    return { section, layout: document.sections[section] };
  }));
  const accessFailure = results.find(result => result.status === "rejected" && result.reason instanceof CatalogAccessError);
  if (accessFailure?.status === "rejected") throw accessFailure.reason;
  const sections: CompositionDocument["sections"] = {};
  let issue: string | null = null;
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      if (result.value.layout) sections[result.value.section] = result.value.layout;
    } else if (!issue && !signal.aborted) {
      issue = segmentFailure(result.reason, `Оформление, ${COMPOSITION_SECTIONS[index]}`).message;
    }
  });
  return { composition: parseComposition({ version: 1, sections }), issue };
}

async function readJson<T>(response: Response): Promise<T & ApiError> {
  try {
    return (await response.json()) as T & ApiError;
  } catch {
    return {} as T & ApiError;
  }
}


export function WishlistApp() {
  const [items, setItems] = useState<WishItem[]>([]);
  const [accessRequired, setAccessRequired] = useState(() => !isPrivatePreview() && !catalogAccessSnapshot().accessToken);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<WishItem | null>(null);
  const [ownerPrivacy, setOwnerPrivacy] = useState(false);
  const [composition, setComposition] = useState<CompositionDocument | null>(null);
  const [partial, setPartial] = useState<{ count: number; total: number; stalled: boolean } | null>(null);
  const [photoBatch, setPhotoBatch] = useState<{ items: WishItem[]; privacy: boolean; partial: boolean } | null>(null);
  const partialPhotos = useRef(new Map<string, CatalogImage>());
  const activeRequest = useRef<AbortController | null>(null);
  const lastPassiveRefresh = useRef(0);
  const lastLoadIssue = useRef("");

  const lockCollection = useCallback(() => {
    activeRequest.current?.abort();
    clearImageUrlCache();
    partialPhotos.current.clear();
    setAccessRequired(true);
    setSelected(null);
    setItems([]);
    setComposition(null);
    setPartial(null);
    setPhotoBatch(null);
    setLoading(false);
  }, []);

  // Photos also load for a partial list. Coalesce fast arrivals, and do not
  // replace the session's complete photo cache with a partial one.
  useEffect(() => {
    if (!photoBatch) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      let cached = photoBatch.items;
      void loadMissingImages(cached, photoBatch.privacy, signal,
        async ids => requireSegment(await readSegment({ segment: "images", ids }, signal)),
        images => {
          if (signal.aborted) return;
          if (photoBatch.partial) {
            for (const image of images) partialPhotos.current.set(image.id, image);
          } else {
            cached = rememberSignedImageUrls(mergeCatalogImages(cached, images, supabaseUrl));
          }
          setItems(previous => mergeCatalogImages(previous, images, supabaseUrl));
        }).catch(error => {
          if (!signal.aborted && error instanceof CatalogAccessError) lockCollection();
        });
    }, photoBatch.partial ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [photoBatch, lockCollection]);

  const loadItems = useCallback(async (silent = false) => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    if (!silent) { partialPhotos.current.clear(); setNotice(""); setPartial(null); setLoading(true); }
    const withPhotos = (rows: WishItem[]) => {
      const hydrated = hydrateCatalogImages(rows, supabaseUrl);
      return partialPhotos.current.size
        ? mergeCatalogImages(hydrated, [...partialPhotos.current.values()], supabaseUrl)
        : hydrated;
    };
    let showedPartial = false;
    const showProgress = (progress: CatalogProgress<WishItem>) => {
      if (controller.signal.aborted) return;
      showedPartial = true;
      const received = withPhotos(progress.items);
      setItems(previous => {
        const byId = new Map(previous.map(item => [item.id, item]));
        // Accepted pages arrive once. Keep any intervening confirmed actions
        // and signed photos when a delayed page is inserted before them.
        return received.map(item => byId.get(item.id) ?? item);
      });
      setOwnerPrivacy(progress.ownerPrivacy);
      setAccessRequired(false);
      setLoading(false);
      setPartial({ count: received.length, total: progress.total, stalled: false });
      setPhotoBatch({ items: received, privacy: progress.ownerPrivacy, partial: true });
    };
    try {
      if (!isPrivatePreview() && !catalogAccessSnapshot().accessToken) throw new CatalogAccessError("Access required.");
      const { status, payload } = await (isPrivatePreview() ? loadCatalog(controller.signal) : loadSegmentedItems(controller.signal, silent ? undefined : showProgress));
      if (controller.signal.aborted) return;
      if (status === 401 || status === 403) {
        throw new CatalogAccessError("Access required.");
      }
      if (status >= 500) throw new Error(`Сервис временно недоступен (${status}). Попробуйте позже.`);
      if (!payload) throw new Error("Не удалось прочитать ответ сервера. Попробуйте ещё раз.");
      if (status < 200 || status >= 300) throw new CatalogHttpError(payload.message || payload.error || `Не удалось загрузить коллекцию (${status}).`);
      if (!Array.isArray(payload.items)) throw new Error("Коллекция пришла не полностью. Попробуйте загрузить её ещё раз.");
      const incomingItems = rememberSignedImageUrls(withPhotos(payload.items));
      partialPhotos.current.clear();
      setPartial(null);
      const previousIssue = lastLoadIssue.current;
      lastLoadIssue.current = "";
      if (previousIssue) setNotice(current => current === previousIssue ? "" : current);
      setItems(previous => {
        const byId = new Map(previous.map(item => [item.id, item]));
        return incomingItems.map(item => {
          const current = byId.get(item.id);
          if (!current || current.updatedAt !== item.updatedAt || current.imageRef !== item.imageRef) return item;
          if (item.imageRef && !item.imageUrl && current.imageUrl) return { ...item, imageUrl: current.imageUrl };
          return { ...item, imageUrl: reusableSignedImageUrl(current.imageUrl, item.imageUrl) };
        });
      });
      setOwnerPrivacy(payload.ownerPrivacy === true);
      if (isPrivatePreview()) setComposition(parseComposition(payload.composition));
      setAccessRequired(false);
      if (!isPrivatePreview()) {
        setLoading(false);
        const viewport = activeCompositionViewport();
        const privacy = payload.ownerPrivacy === true;
        setPhotoBatch({ items: incomingItems, privacy, partial: false });
        const layouts = async () => {
          const result = await loadSegmentedComposition(controller.signal, privacy, viewport);
          if (controller.signal.aborted) return;
          if (result.issue) {
            lastLoadIssue.current = `${result.issue} Товары доступны.`;
            setNotice(lastLoadIssue.current);
          }
          setComposition(previous => mergeComposition(previous, result.composition, result.issue ? undefined : viewport));
          const otherViewport = viewport === "mobile" ? "desktop" : "mobile";
          const other = await loadSegmentedComposition(controller.signal, privacy, otherViewport);
          if (controller.signal.aborted) return;
          setComposition(previous => mergeComposition(previous, other.composition, other.issue ? undefined : otherViewport));
        };
        await layouts();
      }
      return;
    } catch (error) {
      if (!controller.signal.aborted && error instanceof CatalogAccessError) {
        lockCollection();
      } else if (!controller.signal.aborted && showedPartial) {
        setPartial(current => current && { ...current, stalled: true });
      } else if (!controller.signal.aborted) {
        lastLoadIssue.current = error instanceof Error ? error.message : "Не удалось загрузить коллекцию";
        setNotice(lastLoadIssue.current);
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        if (!controller.signal.aborted) setLoading(false);
        controller.abort();
      }
    }
  }, [lockCollection]);

  useEffect(() => {
    if (!isPrivatePreview() && !catalogAccessSnapshot().accessToken) return () => activeRequest.current?.abort();
    const timer = window.setTimeout(() => { void loadItems(); }, 0);
    return () => { window.clearTimeout(timer); activeRequest.current?.abort(); };
  }, [loadItems]);

  useEffect(() => {
    if (loading || accessRequired) return;
    const refreshVisible = () => {
      if (activeRequest.current || document.visibilityState !== "visible" || Date.now() - lastPassiveRefresh.current < 5000) return;
      lastPassiveRefresh.current = Date.now();
      void loadItems(true);
    };
    const timer = window.setInterval(refreshVisible, 60000);
    window.addEventListener("online", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", refreshVisible);
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [accessRequired, loading, loadItems]);

  const categories = useMemo(() => COLLECTION_CATEGORIES.map(category => [
    category, items.filter(item => collectionCategory(item.category, item.title) === category),
  ] as const).filter(([, values]) => values.length > 0), [items]);

  if (accessRequired) return <AccessGate onUnlocked={() => { setAccessRequired(false); return loadItems(); }} />;

  return (
    <main className="wishlist-shell collection-v2 collection-v3 collection-v4">
      <CollectionAtmosphere />
      <header className="collection-header">
        <div className="collection-header__meta"><a href="#/studio">Studio</a></div>
        <h1>Личные <em>желания</em></h1>
        <p>Вещи, впечатления и маленькие радости,<br />которым хочется найти место в жизни.</p>
        <span className="collection-header__flourish" aria-hidden="true">✧</span>
      </header>

      <nav className="collection-nav" aria-label="Рубрики желаний">
        {COLLECTION_CATEGORIES.map(category => <a key={category} href={"#" + categoryAnchor(category)}>{category}</a>)}
      </nav>

      <div className="collection-note">
        {ownerPrivacy ? <p>Кнопки показаны как для гостей. Выбранные подарки скрыты — сюрприз сохранён. <a href="#/studio">Управление коллекцией</a></p> : <p>Выберите желание и погасите над ним свет —<br />пусть оно останется вашим маленьким секретом.</p>}
        {partial && <p role="status">Загружено {partial.count} из {partial.total}. {partial.stalled
          ? <button type="button" onClick={() => void loadItems(true)}>Загрузить остальные</button>
          : "Загружаю остальные…"}</p>}
      </div>

      {loading ? <LoadingCollection /> : items.length === 0 ? <EmptyCollection notice={notice} onRetry={() => { setNotice(""); void loadItems(); }} /> : (
        <div className="collection-sections collage-sections">
          {categories.map(([category, categoryItems]) => <section className="collection-section" id={categoryAnchor(category)} key={category} aria-labelledby={"heading-" + categoryAnchor(category)}>
            <header className="collection-section__header"><h2 id={"heading-" + categoryAnchor(category)}>{category}</h2><span aria-hidden="true" /></header>
            <PublicCompositionCanvas items={categoryItems} category={category} composition={composition} ownerPrivacy={ownerPrivacy} onReserve={setSelected} onConfirmed={(itemId, action) => setItems(previous => previous.map(item => item.id === itemId ? applyConfirmedReservationAction(item, action) : item))} onChanged={() => loadItems(true)} onNotice={setNotice} />
          </section>)}
        </div>
      )}

      {notice && items.length > 0 && <ViewportLayer><div className="toast" role="status" aria-live="polite">{notice}<button type="button" onClick={() => setNotice("")} aria-label="Закрыть">×</button></div></ViewportLayer>}
      <footer className="site-footer"><span aria-hidden="true">✧</span><p>Спасибо, что выбираете с вниманием.</p><a href="#/studio">Личное пространство</a></footer>
      {selected && !ownerPrivacy && <ReservationDialog item={selected} onClose={() => setSelected(null)} onConfirmed={quantity => setItems(previous => previous.map(item => item.id === selected.id ? applyConfirmedReservation(item, quantity) : item))} onReserved={async message => { setNotice(message); setSelected(null); await loadItems(true); }} />}
    </main>
  );
}

function categoryAnchor(category: string): string {
  return category === "Бьюти" ? "beauty" : category === "Вдохновение" ? "inspiration" : "home";
}

function CollectionAtmosphere() {
  return <div className="collection-atmosphere" aria-hidden="true"><div className="collection-atmosphere__canvas" style={{ backgroundImage: "url(" + assetUrl("atmosphere-v3.webp") + ")" }}><span className="collection-atmosphere__silk" /><span className="collection-atmosphere__glow" /><span className="collection-atmosphere__grain" /></div></div>;
}

function AccessGate({ onUnlocked }: { onUnlocked: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(""); setBusy(true);
    try {
      const response = await apiUnlockGuest(code);
      const payload = await readJson<Record<string, never>>(response);
      if (!response.ok) throw new Error(payload.message || payload.error || (response.status === 429 ? "Слишком много попыток. Сделайте паузу." : "Код не подошёл. Попробуйте ещё раз."));
      await onUnlocked();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Не удалось проверить код"); }
    finally { setBusy(false); }
  }
  return <main className="gate gate-v2"><CollectionAtmosphere /><section className="gate__panel" aria-labelledby="gate-heading">
    <p className="eyebrow">только для близких</p><h1 id="gate-heading">Личные<em>желания</em></h1>
    <p className="gate__intro">Здесь собраны вещи и маленькие будущие радости.<br />Введите код из приглашения.</p>
    <form className="gate__form" onSubmit={submit}><label htmlFor="access-code">Код доступа</label><div className="gate__control"><input id="access-code" value={code} onChange={event => setCode(event.target.value)} autoComplete="off" required autoFocus aria-describedby={error ? "access-error" : undefined} /><GiftButton type="submit" disabled={busy || code.trim().length < 3}>{busy ? "Проверяю…" : "Открыть"}</GiftButton></div>{error && <p className="form-error" id="access-error" role="alert">{error}</p>}</form>
    <p className="gate__privacy">Коллекция открывается только по коду.<br />Доступ запоминается в этом браузере.</p>
  </section></main>;
}

function ReservationDialog({
  item,
  onClose,
  onConfirmed,
  onReserved,
}: {
  item: WishItem;
  onClose: () => void;
  onConfirmed: (quantity: number) => void;
  onReserved: (message: string) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [cancelUrl, setCancelUrl] = useState("");
  const [copyError, setCopyError] = useState("");
  const [emailDelivery, setEmailDelivery] = useState<ReservationResult["emailDelivery"]>();
  const [quantity, setQuantity] = useState(1);
  const remaining = Math.max(1, item.availability?.remaining ?? 1);

  const requestClose = useCallback(() => {
    if (
      cancelUrl &&
      !window.confirm(
        "Ссылка нужна, чтобы снять бронь с другого устройства. Закрыть окно без подтверждения, что вы её сохранили?",
      )
    ) {
      return;
    }
    if (cancelUrl) void onReserved("Бронь сохранена. Обновляю витрину.");
    else onClose();
  }, [cancelUrl, onClose, onReserved]);

  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") requestClose();
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [requestClose]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("/api/reservations", {
        method: "POST",

        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: item.id,
          quantity,
          email: email.trim() || undefined,
        }),
      });
      const payload = await readJson<ReservationResult>(response);
      if (!response.ok) {
        throw new Error(
          payload.message || payload.error ||
            (response.status === 409
              ? "Эту позицию только что выбрали. Посмотрите другие желания."
              : "Не удалось сохранить бронь"),
        );
      }
      onConfirmed(quantity);
      const link = payload.cancelUrl || payload.cancellationUrl || "";
      if (link) {
        setCancelUrl(link);
        setEmailDelivery(payload.emailDelivery);
      } else {
        await onReserved("Готово — свет над желанием погас.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не удалось сохранить бронь");
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    setCopyError("");
    try {
      await navigator.clipboard.writeText(cancelUrl);
      await onReserved("Бронь сохранена, ссылка для отмены скопирована.");
    } catch {
      setCopyError("Не получилось скопировать автоматически. Выделите и скопируйте ссылку вручную.");
    }
  }

  return (
    <ViewportLayer>
    <div className="modal-backdrop" role="presentation" onMouseDown={requestClose}>
      <section
        className="reservation-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="reservation-heading"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          className="modal-close"
          type="button"
          onClick={requestClose}
          aria-label={cancelUrl ? "Закрыть без сохранения ссылки" : "Закрыть"}
          title={cancelUrl ? "Закрыть без сохранения ссылки" : "Закрыть"}
        >
          ×
        </button>
        <p className="eyebrow">погасить свет</p>
        <h2 id="reservation-heading">{cancelUrl ? "Желание выбрано" : item.title}</h2>
        {cancelUrl ? (
          <div className="reservation-success">
            <p>
              Другие гости уже увидят, что позиция занята. Сохраните персональную
              ссылку: она позволит снять бронь с любого устройства.
            </p>
            {emailDelivery === "sent" ? (
              <p className="reservation-success__delivery">
                Копия ссылки отправлена на указанный email.
              </p>
            ) : email ? (
              <p className="reservation-success__delivery">
                Письмо сейчас не отправлено — обязательно сохраните ссылку ниже.
              </p>
            ) : null}
            <label htmlFor="cancel-url">Ссылка для отмены</label>
            <input id="cancel-url" readOnly value={cancelUrl} />
            {copyError && <p className="form-error" role="alert">{copyError}</p>}
            <button type="button" onClick={() => void copyLink()}>
              {copyError ? "Попробовать ещё раз" : "Скопировать и закрыть"}
            </button>
          </div>
        ) : (
          <form onSubmit={submit}>
            <p>
              После подтверждения карточка потемнеет для остальных гостей.
              Ваше имя владелице списка не показывается.
            </p>
            {remaining > 1 && (
              <label htmlFor="reservation-quantity">
                Количество
                <input
                  id="reservation-quantity"
                  type="number"
                  min="1"
                  max={Math.min(10, remaining)}
                  value={quantity}
                  onChange={(event) =>
                    setQuantity(
                      Math.min(
                        Math.min(10, remaining),
                        Math.max(1, Number(event.target.value) || 1),
                      ),
                    )
                  }
                />
              </label>
            )}
            <label htmlFor="reservation-email">
              Email <span>необязательно</span>
            </label>
            <input
              id="reservation-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="Контакт для ссылки отмены"
              autoComplete="email"
            />
            <small>
              Если почтовая отправка доступна, ссылка придёт на email. В любом случае
              сайт покажет её сразу после брони — сохраните её.
            </small>
            {error && <p className="form-error" role="alert">{error}</p>}
            <GiftButton type="submit" disabled={busy}>
              {busy ? "Сохраняю…" : "Да, это подарю я"}
            </GiftButton>
          </form>
        )}
      </section>
    </div>
    </ViewportLayer>
  );
}

function LoadingCollection() {
  return (
    <section className="loading-collection" aria-label="Загружаю коллекцию">
      <span />
      <span />
      <span />
      <p>Собираю коллекцию…</p>
    </section>
  );
}

function EmptyCollection({ notice, onRetry }: { notice: string; onRetry: () => void }) {
  const buildId = import.meta.env.VITE_BUILD_ID?.slice(0, 7);
  return (
    <section className={notice ? "empty-collection empty-collection--error" : "empty-collection"}>
      <span aria-hidden="true">✦</span>
      <h2>{notice ? "Не удалось загрузить коллекцию" : "Коллекция пока готовится"}</h2>
      <p>{notice || "Здесь скоро появятся первые желания."}</p>
      {notice && <GiftButton type="button" onClick={onRetry}>Попробовать ещё раз</GiftButton>}
      {notice && buildId && <small className="empty-collection__version">Версия сайта: {buildId}</small>}
    </section>
  );
}
