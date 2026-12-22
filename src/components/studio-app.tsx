"use client";

import { Dispatch, FormEvent, SetStateAction, useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api";
import { COLLECTION_CATEGORIES, collectionCategory } from "@/lib/categories";
import { ViewportLayer } from "@/components/viewport-layer";

type StudioItem = {
  id: string;
  title: string;
  brand?: string | null;
  description?: string | null;
  category: string;
  priceExact?: number | null;
  priceRub?: number | null;
  priceNote?: string | null;
  imageUrl?: string | null;
  imageSource?: string | null;
  sourceUrl: string;
  size?: string | null;
  color?: string | null;
  variant?: string | null;
  desiredQuantity?: number | null;
  quantity?: number | null;
  priority?: number | null;
  allowAlternatives?: boolean | null;
  lifecycle?: string;
  status?: string;
};

type Draft = {
  title: string;
  brand: string;
  description: string;
  category: string;
  priceExact: string;
  priceNote: string;
  imageUrl: string;
  imagePreviewUrl: string;
  transparentImageUploaded: boolean;
  sourceUrl: string;
  size: string;
  color: string;
  variant: string;
  quantity: string;
  priority: string;
  allowAlternatives: boolean;
};

type ImportedDraft = Omit<Partial<Draft>, "priceExact" | "priceNote" | "quantity"> & {
  warnings?: string[];
  priceExact?: number | string;
  priceNote?: string | null;
  quantity?: number | string;
  desiredQuantity?: number;
};

type Stats = {
  current: {
    activeItems: number;
    reservedUnits: number;
    purchasedUnits: number;
  };
  allTime: {
    received: number;
    changedMind: number;
    boughtMyself: number;
    reservations: number;
    purchasedByGuests: number;
    cancellations: number;
  };
};

type ApiPayload = {
  message?: string;
  error?: string;
  code?: string;
};

const EMPTY_STATS: Stats = {
  current: { activeItems: 0, reservedUnits: 0, purchasedUnits: 0 },
  allTime: {
    received: 0,
    changedMind: 0,
    boughtMyself: 0,
    reservations: 0,
    purchasedByGuests: 0,
    cancellations: 0,
  },
};

const EMPTY_DRAFT: Draft = {
  title: "",
  brand: "",
  description: "",
  category: "Бьюти",
  priceExact: "",
  priceNote: "",
  imageUrl: "",
  imagePreviewUrl: "",
  transparentImageUploaded: false,
  sourceUrl: "",
  size: "",
  color: "",
  variant: "",
  quantity: "1",
  priority: "1",
  allowAlternatives: false,
};

const CATEGORIES: string[] = [...COLLECTION_CATEGORIES];

async function parseJson<T>(response: Response): Promise<T & ApiPayload> {
  try {
    return (await response.json()) as T & ApiPayload;
  } catch {
    return {} as T & ApiPayload;
  }
}

function lifecycleLabel(item: StudioItem): string {
  const state = item.lifecycle ?? item.status ?? "active";
  if (state === "received") return "получено";
  if (state === "changed_mind") return "передумала";
  if (state === "self_bought") return "куплено самой";
  if (state === "archived") return "в архиве";
  return "на витрине";
}

export function StudioApp({
  ownerLabel,
  signOutPath,
  onSignOut,
}: {
  ownerLabel: string;
  signOutPath: string;
  onSignOut: () => void;
}) {
  const [items, setItems] = useState<StudioItem[]>([]);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [notice, setNotice] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [draftReady, setDraftReady] = useState(false);
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState<StudioItem | null>(null);
  const [conflict, setConflict] = useState<{
    item: StudioItem;
    action: LifecycleAction;
    message: string;
  } | null>(null);
  const [newCode, setNewCode] = useState("");

  const loadStudio = useCallback(async () => {
    setLoading(true);
    try {
      const [itemsResponse, statsResponse] = await Promise.all([
        apiFetch("/api/owner/items", { cache: "no-store" }),
        apiFetch("/api/owner/stats", { cache: "no-store" }),
      ]);
      if (itemsResponse.status === 401 || itemsResponse.status === 403) {
        setForbidden(true);
        return;
      }
      const itemPayload = await parseJson<{ items?: StudioItem[] }>(itemsResponse);
      const statsPayload = await parseJson<Stats>(statsResponse);
      if (!itemsResponse.ok) {
        throw new Error(itemPayload.message || itemPayload.error || "Не удалось загрузить желания");
      }
      setItems(Array.isArray(itemPayload.items) ? itemPayload.items : []);
      if (statsResponse.ok && statsPayload.current && statsPayload.allTime) {
        setStats(statsPayload);
      }
      setForbidden(false);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось открыть Studio");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadStudio();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadStudio]);

  const activeItems = useMemo(
    () => items.filter((item) => (item.lifecycle ?? item.status ?? "active") === "active"),
    [items],
  );
  const historyItems = useMemo(
    () => items.filter((item) => (item.lifecycle ?? item.status ?? "active") !== "active"),
    [items],
  );

  if (forbidden) {
    return (
      <main className="studio-forbidden">
        <span aria-hidden="true">◐</span>
        <h1>Это закрытая часть коллекции</h1>
        <p>Аккаунт распознан, но права владелицы для него не найдены.</p>
        <a href={signOutPath} onClick={(event) => { event.preventDefault(); onSignOut(); }}>Выйти и сменить аккаунт</a>
        <a href="#/">Вернуться к витрине</a>
      </main>
    );
  }

  async function importItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("import");
    setNotice("");
    try {
      const response = await apiFetch("/api/owner/import", {
        method: "POST",

        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: importUrl }),
      });
      const payload = await parseJson<{ draft?: ImportedDraft }>(
        response,
      );
      if (!response.ok || !payload.draft) {
        throw new Error(payload.message || payload.error || "Не удалось прочитать ссылку");
      }
      setDraft({
        ...EMPTY_DRAFT,
        ...payload.draft,
        title: payload.draft.title ?? "",
        brand: payload.draft.brand ?? "",
        description: payload.draft.description ?? "",
        category: payload.draft.category ?? guessCategory(payload.draft.title ?? ""),
        imageUrl: payload.draft.imageUrl ?? "",
        sourceUrl: payload.draft.sourceUrl ?? importUrl,
        size: payload.draft.size ?? "",
        color: payload.draft.color ?? "",
        variant: payload.draft.variant ?? "",
        priceExact:
          typeof payload.draft.priceExact === "number"
            ? String(payload.draft.priceExact)
            : String(payload.draft.priceExact ?? ""),
        priceNote: payload.draft.priceNote ?? "",
        quantity: String(payload.draft.desiredQuantity ?? payload.draft.quantity ?? "1"),
        priority: String(payload.draft.priority ?? "1"),
        allowAlternatives: Boolean(payload.draft.allowAlternatives),
      });
      setDraftReady(true);
      setNotice(
        ["Ссылка прочитана. Проверьте карточку перед публикацией.", ...(payload.draft.warnings ?? []).filter(warning => !/цен[аыуеой]|валют/iu.test(warning))].join(" "),
      );
    } catch (error) {
      setDraft({ ...EMPTY_DRAFT, sourceUrl: importUrl });
      setDraftReady(true);
      setNotice(
        error instanceof Error
          ? error.message + " Можно заполнить карточку вручную."
          : "Заполните карточку вручную.",
      );
    } finally {
      setBusy("");
    }
  }

  async function publishDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("publish");
    try {
      const response = await apiFetch("/api/owner/items", {
        method: "POST",

        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(normalizeDraft(draft)),
      });
      const payload = await parseJson<Record<string, never>>(response);
      if (!response.ok) {
        throw new Error(payload.message || payload.error || "Не удалось опубликовать желание");
      }
      setDraft(EMPTY_DRAFT);
      setDraftReady(false);
      setImportUrl("");
      setNotice("Желание появилось на витрине.");
      await loadStudio();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось опубликовать желание");
    } finally {
      setBusy("");
    }
  }

  async function lifecycle(item: StudioItem, action: LifecycleAction, confirm = false) {
    setBusy(item.id + action);
    try {
      const response = await apiFetch("/api/owner/items/" + encodeURIComponent(item.id), {
        method: "PATCH",

        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, confirm }),
      });
      const payload = await parseJson<Record<string, never>>(response);
      if (response.status === 409 && payload.code === "RESERVATION_CONFLICT") {
        setConflict({
          item,
          action,
          message:
            payload.message || payload.error ||
            "Эта позиция забронирована. Продолжение отменит бронь.",
        });
        return;
      }
      if (!response.ok) {
        throw new Error(payload.message || payload.error || "Не удалось изменить статус");
      }
      setConflict(null);
      setNotice(actionSuccess(action));
      await loadStudio();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось изменить статус");
    } finally {
      setBusy("");
    }
  }

  async function updateCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("code");
    try {
      const response = await apiFetch("/api/owner/access-code", {
        method: "POST",

        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: newCode }),
      });
      const payload = await parseJson<Record<string, never>>(response);
      if (!response.ok) throw new Error(payload.message || payload.error || "Не удалось изменить код");
      setNewCode("");
      setNotice("Код доступа изменён. Всем гостям потребуется ввести новый код заново.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Не удалось изменить код");
    } finally {
      setBusy("");
    }
  }

  return (
    <main className="studio-shell">
      <header className="studio-header">
        <div>
          <p className="eyebrow">private owner space</p>
          <h1>
            Collection
            <em> Studio</em>
          </h1>
        </div>
        <div className="studio-header__owner">
          <span>{ownerLabel}</span>
          <a href="#/compose">Компоновка витрины</a>
          <a href="#/" target="_blank" rel="noreferrer">Открыть витрину</a>
          <a href={signOutPath} onClick={(event) => { event.preventDefault(); onSignOut(); }}>Выйти</a>
        </div>
      </header>

      {notice && (
        <ViewportLayer className="studio-shell">
        <div className="studio-notice" role="status">
          {notice}
          <button type="button" onClick={() => setNotice("")} aria-label="Закрыть">×</button>
        </div>
        </ViewportLayer>
      )}

      <section className="studio-stats" aria-labelledby="stats-title">
        <header>
          <p className="eyebrow">сводка без спойлеров</p>
          <h2 id="stats-title">В цифрах</h2>
          <p>Какие именно позиции забронированы, здесь намеренно не видно.</p>
        </header>
        <div className="stat-grid">
          <Stat value={stats.current.activeItems} label="на витрине" tone="ivory" />
          <Stat value={stats.current.reservedUnits} label="забронировано сейчас" tone="navy" />
          <Stat value={stats.current.purchasedUnits} label="уже куплено гостями" tone="burgundy" />
          <Stat value={stats.allTime.received} label="получено" />
          <Stat value={stats.allTime.changedMind} label="передумала" />
          <Stat value={stats.allTime.boughtMyself} label="куплено самой" />
          <Stat value={stats.allTime.reservations} label="всего броней за всё время" tone="navy" />
          <Stat value={stats.allTime.purchasedByGuests} label="куплено гостями за всё время" />
          <Stat value={stats.allTime.cancellations} label="отмен броней" />
        </div>
      </section>

      <section className="studio-add" aria-labelledby="add-title">
        <div className="studio-section-heading">
          <p className="eyebrow">новое желание</p>
          <h2 id="add-title">Ссылка превращается в карточку</h2>
          <p>
            Сначала загружаем данные, затем проверяем изображение и вариант.
            Только после этого карточка появится на витрине.
          </p>
        </div>
        <form className="import-form" onSubmit={importItem}>
          <label htmlFor="import-url">Ссылка на товар или услугу</label>
          <div>
            <input
              id="import-url"
              type="url"
              required
              value={importUrl}
              onChange={(event) => setImportUrl(event.target.value)}
              placeholder="https://…"
            />
            <button type="submit" disabled={busy === "import"}>
              {busy === "import" ? "Загружаю…" : "Загрузить"}
            </button>
          </div>
        </form>
        {draftReady && (
          <DraftForm
            draft={draft}
            onChange={setDraft}
            onSubmit={publishDraft}
            busy={busy === "publish"}
            onCancel={() => {
              setDraftReady(false);
              setDraft(EMPTY_DRAFT);
            }}
          />
        )}
      </section>

      <section className="studio-items" aria-labelledby="active-title">
        <div className="studio-section-heading">
          <p className="eyebrow">живая витрина</p>
          <h2 id="active-title">Активные желания</h2>
          <p>{loading ? "Загружаю…" : activeItems.length + " на витрине"}</p>
        </div>
        <div className="studio-item-list">
          {activeItems.map((item) => (
            <StudioItemRow
              item={item}
              busy={busy}
              key={item.id}
              onEdit={() => setEditing(item)}
              onLifecycle={(action) => void lifecycle(item, action)}
            />
          ))}
        </div>
      </section>

      <section className="studio-settings" aria-labelledby="settings-title">
        <div>
          <p className="eyebrow">доступ</p>
          <h2 id="settings-title">Новый гостевой код</h2>
          <p>
            После смены старый код перестанет открывать коллекцию, а всем гостям
            потребуется ввести новый код заново.
          </p>
        </div>
        <form onSubmit={updateCode}>
          <label htmlFor="new-code">Новый код</label>
          <input
            id="new-code"
            value={newCode}
            onChange={(event) => setNewCode(event.target.value)}
            minLength={8}
            required
            autoComplete="new-password"
          />
          <button type="submit" disabled={busy === "code" || newCode.length < 8}>
            {busy === "code" ? "Сохраняю…" : "Сменить код"}
          </button>
        </form>
      </section>

      {historyItems.length > 0 && (
        <details className="studio-history">
          <summary>История · {historyItems.length}</summary>
          <div>
            {historyItems.map((item) => (
              <article key={item.id}>
                <span>{lifecycleLabel(item)}</span>
                <h3>{item.title}</h3>
                <button type="button" onClick={() => void lifecycle(item, "restore")}>
                  Вернуть на витрину
                </button>
              </article>
            ))}
          </div>
        </details>
      )}

      {editing && (
        <EditDialog
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            setNotice("Карточка обновлена.");
            await loadStudio();
          }}
        />
      )}

      {conflict && (
        <ConflictDialog
          message={conflict.message}
          itemTitle={conflict.item.title}
          onClose={() => setConflict(null)}
          onConfirm={() => void lifecycle(conflict.item, conflict.action, true)}
          busy={busy === conflict.item.id + conflict.action}
        />
      )}
    </main>
  );
}

function Stat({
  value,
  label,
  tone = "cocoa",
}: {
  value: number;
  label: string;
  tone?: "cocoa" | "ivory" | "navy" | "burgundy";
}) {
  return (
    <article className={"stat stat--" + tone}>
      <strong>{value}</strong>
      <span>{label}</span>
    </article>
  );
}

function DraftForm({
  draft,
  onChange,
  onSubmit,
  busy,
  onCancel,
}: {
  draft: Draft;
  onChange: Dispatch<SetStateAction<Draft>>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  busy: boolean;
  onCancel: () => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  function field<K extends keyof Draft>(key: K, value: Draft[K]) {
    onChange((previous) => ({ ...previous, [key]: value }));
  }

  async function uploadImage(file: File) {
    setUploading(true);
    setUploadError("");
    try {
      const response = await apiFetch("/api/owner/images", {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: file,
      });
      const payload = await parseJson<{ imageSource?: string; imageUrl?: string | null }>(response);
      if (!response.ok || !payload.imageSource) {
        throw new Error(payload.message || payload.error || "Не удалось загрузить изображение");
      }
      onChange((previous) => ({ ...previous, imageUrl: payload.imageSource!, imagePreviewUrl: payload.imageUrl ?? "", transparentImageUploaded: true }));
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "Не удалось загрузить изображение");
    } finally {
      setUploading(false);
    }
  }

  return (
    <form className="draft-form" onSubmit={onSubmit}>
      <div className="draft-form__preview">
        {draft.imageUrl ? (
          <img src={draft.imageUrl.startsWith("storage://") ? draft.imagePreviewUrl : draft.imageUrl} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span aria-hidden="true">✦</span>
        )}
        <p>предпросмотр</p>
      </div>
      <div className="draft-form__fields">
        <label>
          Название
          <input required value={draft.title} onChange={(event) => field("title", event.target.value)} />
        </label>
        <label>
          Бренд
          <input value={draft.brand} onChange={(event) => field("brand", event.target.value)} />
        </label>
        <label className="field-wide">
          Категория
          <select value={draft.category} onChange={(event) => field("category", event.target.value)}>
            {!CATEGORIES.includes(draft.category) && (
              <option value={draft.category}>{draft.category}</option>
            )}
            {CATEGORIES.map((category) => <option key={category}>{category}</option>)}
          </select>
        </label>
        <label className="field-wide">
          Вариант или комплектация
          <input value={draft.variant} onChange={(event) => field("variant", event.target.value)} />
        </label>
        <label>
          Размер
          <input value={draft.size} onChange={(event) => field("size", event.target.value)} />
        </label>
        <label>
          Цвет
          <input value={draft.color} onChange={(event) => field("color", event.target.value)} />
        </label>
        <label>
          Количество
          <input
            type="number"
            min="1"
            max="99"
            value={draft.quantity}
            onChange={(event) => field("quantity", event.target.value)}
          />
        </label>
        <label>
          Приоритет
          <select value={draft.priority} onChange={(event) => field("priority", event.target.value)}>
            <option value="0">без приоритета</option>
            <option value="1">хочу</option>
            <option value="2">очень хочу</option>
            <option value="3">особенно хочу</option>
          </select>
        </label>
        <label className="draft-form__check field-wide">
          <input
            type="checkbox"
            checked={draft.allowAlternatives}
            onChange={(event) => field("allowAlternatives", event.target.checked)}
          />
          Можно подарить близкий аналог
        </label>
        <label className="field-wide">
          Изображение
          <input type="text" inputMode="url" value={draft.imageUrl} onChange={(event) => onChange((previous) => ({ ...previous, imageUrl: event.target.value, transparentImageUploaded: false }))} />
        </label>
        <label className="field-wide">
          PNG без фона
          <input
            type="file"
            accept="image/png"
            disabled={uploading}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void uploadImage(file);
            }}
          />
          {uploading && <span>Загружаю изображение…</span>}
          {uploadError && <span className="form-error" role="alert">{uploadError}</span>}
        </label>
        <label className="field-wide">
          Короткая заметка
          <textarea value={draft.description} onChange={(event) => field("description", event.target.value)} />
        </label>
        <div className="draft-form__actions field-wide">
          <button type="button" className="button-quiet" onClick={onCancel}>Отмена</button>
          <button type="submit" disabled={busy || uploading || !draft.title || !draft.sourceUrl}>
            {busy ? "Публикую…" : "Опубликовать"}
          </button>
        </div>
      </div>
    </form>
  );
}

function StudioItemRow({
  item,
  busy,
  onEdit,
  onLifecycle,
}: {
  item: StudioItem;
  busy: string;
  onEdit: () => void;
  onLifecycle: (action: LifecycleAction) => void;
}) {
  return (
    <article className="studio-item">
      <div className="studio-item__image">
        {item.imageUrl ? (
          <img src={item.imageUrl} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span aria-hidden="true">✦</span>
        )}
      </div>
      <div className="studio-item__copy">
        <p>{item.category}</p>
        <h3>{item.title}</h3>
        <span>
          {[
            item.variant,
            item.size && `размер: ${item.size}`,
            item.color && `цвет: ${item.color}`,
            `${item.desiredQuantity ?? item.quantity ?? 1} шт.`,
            item.allowAlternatives ? "аналоги допустимы" : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </div>
      <div className="studio-item__actions">
        <button type="button" className="button-quiet" onClick={onEdit}>Редактировать</button>
        <button
          type="button"
          disabled={busy === item.id + "received"}
          onClick={() => onLifecycle("received")}
        >
          Получила, ура!
        </button>
        <button
          type="button"
          className="button-burgundy"
          disabled={busy === item.id + "changed_mind"}
          onClick={() => onLifecycle("changed_mind")}
        >
          Передумала
        </button>
        <button
          type="button"
          className="button-navy"
          disabled={busy === item.id + "self_bought"}
          onClick={() => onLifecycle("self_bought")}
        >
          Купила сама
        </button>
      </div>
    </article>
  );
}

function EditDialog({
  item,
  onClose,
  onSaved,
}: {
  item: StudioItem;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>({
    title: item.title,
    brand: item.brand ?? "",
    description: item.description ?? "",
    category: item.category,
    priceExact: String(item.priceExact ?? item.priceRub ?? ""),
    priceNote: item.priceNote ?? "",
    imageUrl: item.imageSource ?? item.imageUrl ?? "",
    imagePreviewUrl: item.imageUrl ?? "",
    transparentImageUploaded: false,
    sourceUrl: item.sourceUrl,
    size: item.size ?? "",
    color: item.color ?? "",
    variant: item.variant ?? "",
    quantity: String(item.desiredQuantity ?? item.quantity ?? 1),
    priority: String(item.priority ?? 1),
    allowAlternatives: Boolean(item.allowAlternatives),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await apiFetch("/api/owner/items/" + encodeURIComponent(item.id), {
        method: "PATCH",

        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(normalizeDraft(draft)),
      });
      const payload = await parseJson<Record<string, never>>(response);
      if (!response.ok) throw new Error(payload.message || payload.error || "Не удалось сохранить карточку");
      await onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Не удалось сохранить карточку");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ViewportLayer className="studio-shell">
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="studio-edit-modal" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <button className="modal-close" type="button" onClick={onClose} aria-label="Закрыть">×</button>
        <p className="eyebrow">редактирование</p>
        <h2>{item.title}</h2>
        <DraftForm
          draft={draft}
          onChange={setDraft}
          onSubmit={submit}
          busy={busy}
          onCancel={onClose}
        />
        {error && <p className="form-error" role="alert">{error}</p>}
      </section>
    </div>
    </ViewportLayer>
  );
}

function ConflictDialog({
  message,
  itemTitle,
  onClose,
  onConfirm,
  busy,
}: {
  message: string;
  itemTitle: string;
  onClose: () => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  return (
    <ViewportLayer className="studio-shell">
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="conflict-modal" role="alertdialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <span aria-hidden="true">◐</span>
        <p className="eyebrow">важно</p>
        <h2>Позиция забронирована</h2>
        <p><strong>{itemTitle}</strong></p>
        <p>{message}</p>
        <div>
          <button type="button" className="button-quiet" onClick={onClose}>Оставить как есть</button>
          <button type="button" className="button-burgundy" disabled={busy} onClick={onConfirm}>
            {busy ? "Сохраняю…" : "Всё равно продолжить"}
          </button>
        </div>
      </section>
    </div>
    </ViewportLayer>
  );
}

type LifecycleAction = "received" | "changed_mind" | "self_bought" | "restore";

function normalizeDraft(draft: Draft) {
  return {
    title: draft.title.trim(),
    brand: draft.brand.trim() || null,
    description: draft.description.trim() || null,
    category: draft.category,
    priceExact: draft.priceExact ? Number(draft.priceExact) : null,
    priceNote: draft.priceNote.trim() || null,
    currency: "RUB",
    imageUrl: draft.imageUrl.trim() || null,
    ...(draft.transparentImageUploaded ? { imageStyle: "cutout" as const, imageCrop: null } : {}),
    sourceUrl: draft.sourceUrl.trim(),
    size: draft.size.trim() || null,
    color: draft.color.trim() || null,
    variant: draft.variant.trim() || null,
    desiredQuantity: Math.max(1, Number(draft.quantity) || 1),
    priority: Math.min(3, Math.max(0, Number(draft.priority) || 0)),
    allowAlternatives: draft.allowAlternatives,
  };
}

function actionSuccess(action: LifecycleAction): string {
  if (action === "received") return "Отмечено: «Получила, ура!»";
  if (action === "changed_mind") return "Позиция перенесена в историю.";
  if (action === "self_bought") return "Отмечено как купленное самой.";
  return "Желание снова на витрине.";
}

function guessCategory(title: string): string { return collectionCategory("", title); }
