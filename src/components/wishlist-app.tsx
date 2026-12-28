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
import { apiFetch, apiGetItemsViaXhr } from "@/lib/api";
import { configurationError } from "@/lib/supabase";
import { CatalogAccessError, CatalogHttpError, retryCatalog, shouldRetryCatalog } from "@/lib/catalog-retry";
import { assetUrl } from "@/lib/assets";
import { clearImageUrlCache, rememberSignedImageUrls, reusableSignedImageUrl } from "@/lib/image-identity";
import { readCompleteJson } from "@/lib/read-complete-json";
import { catalogHeadersOrXhr, withDeadline } from "@/lib/catalog-header-fallback";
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

const COLLECTION_TIMEOUT_MS = 14_000;
const HEADER_TIMEOUT_MS = 8_000;
const BODY_TIMEOUT_MS = 8_000;
const XHR_TIMEOUT_MS = 7_000;
const RETRY_DELAYS_MS = [350, 900] as const;
type CatalogPayload = { items?: WishItem[]; ownerPrivacy?: boolean; composition?: unknown } & ApiError;

async function readJson<T>(response: Response): Promise<T & ApiError> {
  try {
    return (await response.json()) as T & ApiError;
  } catch {
    return {} as T & ApiError;
  }
}


export function WishlistApp() {
  const [items, setItems] = useState<WishItem[]>([]);
  const [accessRequired, setAccessRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<WishItem | null>(null);
  const [ownerPrivacy, setOwnerPrivacy] = useState(false);
  const [composition, setComposition] = useState<CompositionDocument | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const lastPassiveRefresh = useRef(0);

  const loadItems = useCallback(async (silent = false) => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    if (!silent) { setNotice(""); setLoading(true); }
    try {
      await retryCatalog(async attempt => {
        if (controller.signal.aborted) return;
        const fetchController = new AbortController();
        const abortFetch = () => fetchController.abort();
        controller.signal.addEventListener("abort", abortFetch, { once: true });
        const startedAt = Date.now();
        try {
          const headers = await catalogHeadersOrXhr<CatalogPayload>({
            response: apiFetch(attempt === 0 ? "/api/items" : `/api/items?retry=${Date.now()}-${attempt}`, { signal: fetchController.signal }),
            fallback: timeoutMs => apiGetItemsViaXhr<CatalogPayload>(controller.signal, timeoutMs),
            abortResponse: abortFetch,
            signal: controller.signal,
            startedAt,
            totalTimeoutMs: COLLECTION_TIMEOUT_MS,
            headerTimeoutMs: HEADER_TIMEOUT_MS,
            fallbackTimeoutMs: XHR_TIMEOUT_MS,
            timeoutMessage: "Не удалось получить ответ для коллекции. Попробуйте ещё раз.",
          });
          if (controller.signal.aborted) return;
          let status: number;
          let payload: CatalogPayload | null = null;
          if (headers.kind === "xhr") {
            status = headers.status;
            payload = headers.payload;
          } else {
            const response = headers.response;
            status = response.status;
            if (status !== 401 && status !== 403) {
              if (status >= 500) throw new Error(`Сервис временно недоступен (${status}). Попробуйте позже.`);
              let bodyTimedOut = false;
              try {
                const remaining = Math.max(1, COLLECTION_TIMEOUT_MS - (Date.now() - startedAt));
                payload = await withDeadline(
                  readCompleteJson<CatalogPayload>(response),
                  Math.min(BODY_TIMEOUT_MS, remaining),
                  "Ответ пришёл, но список не удалось прочитать. Попробуйте ещё раз.",
                  () => { bodyTimedOut = true; abortFetch(); },
                );
              } catch (error) {
                if (!bodyTimedOut || controller.signal.aborted || !response.ok) throw error;
                const remaining = COLLECTION_TIMEOUT_MS - (Date.now() - startedAt);
                if (remaining <= 0) throw error;
                const fallback = await apiGetItemsViaXhr<CatalogPayload>(controller.signal, Math.min(XHR_TIMEOUT_MS, remaining));
                status = fallback.status;
                payload = fallback.payload;
              }
            }
          }
          if (controller.signal.aborted) return;
          if (status === 401 || status === 403) {
            throw new CatalogAccessError("Access required.");
          }
          if (status >= 500) throw new Error(`Сервис временно недоступен (${status}). Попробуйте позже.`);
          if (!payload) throw new Error("Не удалось прочитать ответ сервера. Попробуйте ещё раз.");
          if (status < 200 || status >= 300) throw new CatalogHttpError(payload.message || payload.error || `Не удалось загрузить коллекцию (${status}).`);
          if (!Array.isArray(payload.items)) throw new Error("Коллекция пришла не полностью. Попробуйте загрузить её ещё раз.");
          const incomingItems = rememberSignedImageUrls(payload.items);
          setItems(previous => {
            const byId = new Map(previous.map(item => [item.id, item]));
            return incomingItems.map(item => {
              const current = byId.get(item.id);
              if (!current || current.updatedAt !== item.updatedAt) return item;
              return { ...item, imageUrl: reusableSignedImageUrl(current.imageUrl, item.imageUrl) };
            });
          });
          setOwnerPrivacy(payload.ownerPrivacy === true);
          setComposition(parseComposition(payload.composition));
          setAccessRequired(false);
          return;
        } finally {
          controller.signal.removeEventListener("abort", abortFetch);
          abortFetch();
        }
      }, controller.signal, RETRY_DELAYS_MS, error =>
        shouldRetryCatalog(error) && !(error instanceof Error && configurationError && error.message === configurationError));
    } catch (error) {
      if (!controller.signal.aborted && error instanceof CatalogAccessError) {
        clearImageUrlCache();
        setAccessRequired(true);
        setItems([]);
        setComposition(null);
      } else if (!controller.signal.aborted && !silent) {
        setNotice(error instanceof Error ? error.message : "Не удалось загрузить коллекцию");
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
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
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      window.clearInterval(timer);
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
      </div>

      {loading ? <LoadingCollection /> : items.length === 0 ? <EmptyCollection notice={notice} onRetry={() => { setNotice(""); void loadItems(); }} /> : (
        <div className="collection-sections collage-sections">
          {categories.map(([category, categoryItems]) => <section className="collection-section" id={categoryAnchor(category)} key={category} aria-labelledby={"heading-" + categoryAnchor(category)}>
            <header className="collection-section__header"><h2 id={"heading-" + categoryAnchor(category)}>{category}</h2><span aria-hidden="true" /></header>
            <PublicCompositionCanvas items={categoryItems} category={category} composition={composition} ownerPrivacy={ownerPrivacy} onReserve={setSelected} onChanged={() => loadItems(true)} onNotice={setNotice} />
          </section>)}
        </div>
      )}

      {notice && items.length > 0 && <ViewportLayer><div className="toast" role="status" aria-live="polite">{notice}<button type="button" onClick={() => setNotice("")} aria-label="Закрыть">×</button></div></ViewportLayer>}
      <footer className="site-footer"><span aria-hidden="true">✧</span><p>Спасибо, что выбираете с вниманием.</p><a href="#/studio">Личное пространство</a></footer>
      {selected && !ownerPrivacy && <ReservationDialog item={selected} onClose={() => setSelected(null)} onReserved={async message => { setNotice(message); setSelected(null); await loadItems(true); }} />}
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
      const response = await apiFetch("/api/access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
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
  onReserved,
}: {
  item: WishItem;
  onClose: () => void;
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
    onClose();
  }, [cancelUrl, onClose]);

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
  return (
    <section className={notice ? "empty-collection empty-collection--error" : "empty-collection"}>
      <span aria-hidden="true">✦</span>
      <h2>{notice ? "Не удалось загрузить коллекцию" : "Коллекция пока готовится"}</h2>
      <p>{notice || "Здесь скоро появятся первые желания."}</p>
      {notice && <GiftButton type="button" onClick={onRetry}>Попробовать ещё раз</GiftButton>}
    </section>
  );
}
