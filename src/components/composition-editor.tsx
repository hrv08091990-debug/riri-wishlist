import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { isPrivatePreview } from "@/lib/assets";
import { COLLECTION_CATEGORIES, collectionCategory, type CollectionCategory } from "@/lib/categories";
import { categoryKey, resizeCanvas, rotateImage, scaleImage, updateItemButton, updateItemImage, updateItemLabel, type CanvasLayout, type CompositionDocument, type CompositionEnvelope, type CompositionSelection } from "@/lib/free-composition";
import { CompositionCanvas, reconcileCanvasLayout } from "./composition-canvas";
import type { WishItem } from "./wishlist-app";
import "./composition-editor.css";

type Mode = "desktop" | "mobile";
type OwnerItem = WishItem & { lifecycle?: string };
const EMPTY: CompositionDocument = { version: 1, sections: {} };
const copy = <T,>(value: T): T => structuredClone(value);
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const noop = () => {};
const asyncNoop = async () => {};

export function CompositionEditor() {
  const [items, setItems] = useState<OwnerItem[]>([]);
  const [draft, setDraft] = useState<CompositionDocument>(EMPTY);
  const [saved, setSaved] = useState<CompositionDocument>(EMPTY);
  const [revision, setRevision] = useState<string | null>(null);
  const [category, setCategory] = useState<CollectionCategory>("Бьюти");
  const [mode, setMode] = useState<Mode>("desktop");
  const [selections, setSelections] = useState<CompositionSelection[]>([]);
  const [snapshots, setSnapshots] = useState<Record<string, CanvasLayout>>({});
  const [resolvedLayouts, setResolvedLayouts] = useState<Record<string, { signature: string; layout: CanvasLayout }>>({});
  const [undo, setUndo] = useState<CompositionDocument[]>([]);
  const [redo, setRedo] = useState<CompositionDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [canvasEpoch, setCanvasEpoch] = useState(0);
  const draftRef = useRef(draft);
  const gestureBefore = useRef<CompositionDocument | null>(null);
  const loadController = useRef<AbortController | null>(null);
  draftRef.current = draft;

  const key = categoryKey(category);
  const snapshotKey = key + ":" + mode;
  const categoryItems = useMemo(() => items.filter(item => collectionCategory(item.category, item.title) === category), [items, category]);
  const rawLayout = draft.sections[key]?.[mode] ?? snapshots[snapshotKey] ?? null;
  const baseLayout = useMemo(() => rawLayout ? reconcileCanvasLayout(rawLayout, categoryItems) : null, [rawLayout, categoryItems]);
  const baseSignature = JSON.stringify(baseLayout);
  const resolvedLayout = resolvedLayouts[snapshotKey];
  const layout = resolvedLayout?.signature === baseSignature ? resolvedLayout.layout : baseLayout;
  const selection = selections.length === 1 ? selections[0] : null;
  const selectedItem = categoryItems.find(item => item.id === selection?.itemId);
  const selectedPlacement = selection && layout?.items[selection.itemId];
  const selectedPart = selectedPlacement && selection ? selectedPlacement[selection.part] : null;
  const dirty = !same(draft, saved);

  const load = useCallback(async () => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true); setError("");
    try {
      const [itemsResponse, layoutResponse] = await Promise.all([
        apiFetch("/api/owner/items", { signal: controller.signal }),
        apiFetch("/api/owner/composition", { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if ([itemsResponse.status, layoutResponse.status].some(status => status === 401 || status === 403)) throw new Error("Для компоновки войдите в Studio с паролем владелицы.");
      if (!itemsResponse.ok || !layoutResponse.ok) throw new Error("Не удалось загрузить компоновку. Повторите попытку.");
      const [catalog, envelope] = await Promise.all([itemsResponse.json(), layoutResponse.json()]) as [{items: OwnerItem[]}, CompositionEnvelope];
      if (controller.signal.aborted) return;
      setItems(catalog.items.filter(item => !item.lifecycle || item.lifecycle === "active"));
      setDraft(copy(envelope.composition)); setSaved(copy(envelope.composition)); setRevision(envelope.revision);
      setSnapshots({}); setResolvedLayouts({}); setUndo([]); setRedo([]); setSelections([]); setConflict(false); setCanvasEpoch(value => value + 1);
      gestureBefore.current = null;
    } catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Не удалось загрузить редактор."); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, []);

  useEffect(() => { void load(); return () => loadController.current?.abort(); }, [load]);
  useEffect(() => {
    if (!dirty && !saving) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const guardRoute = (event: Event) => {
      if (saving || !window.confirm("Выйти из компоновки без сохранения изменений?")) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("wishlist:before-route-change", guardRoute);
    return () => { window.removeEventListener("beforeunload", warn); window.removeEventListener("wishlist:before-route-change", guardRoute); };
  }, [dirty, saving]);

  function putDocument(next: CompositionDocument, record = true) {
    if (saving) return;
    const previous = draftRef.current;
    if (same(previous, next)) return;
    if (record) { setUndo(history => [...history.slice(-49), copy(previous)]); setRedo([]); }
    draftRef.current = next; setDraft(next); setNotice("");
  }
  function withLayout(nextLayout: CanvasLayout) {
    const next = copy(draftRef.current);
    next.sections[key] = { ...next.sections[key], [mode]: nextLayout };
    return next;
  }
  function changeLayout(next: CanvasLayout) { putDocument(withLayout(next), gestureBefore.current === null); }
  function startGesture() { gestureBefore.current = copy(draftRef.current); }
  function commitGesture(next: CanvasLayout) {
    const previous = gestureBefore.current ?? copy(draftRef.current);
    const nextDocument = withLayout(next);
    if (!same(previous, nextDocument)) { setUndo(history => [...history.slice(-49), previous]); setRedo([]); }
    putDocument(nextDocument, false); gestureBefore.current = null;
  }
  function endGesture(cancelled = false) {
    if (cancelled && gestureBefore.current) putDocument(gestureBefore.current, false);
    gestureBefore.current = null;
  }
  const undoChange = useCallback(() => {
    if (!undo.length || saving) return;
    const previous = undo[undo.length - 1];
    const current = copy(draftRef.current);
    setRedo(history => [...history.slice(-49), current]); setUndo(undo.slice(0, -1));
    draftRef.current = previous; setDraft(copy(previous)); gestureBefore.current = null; setNotice("");
  }, [undo, saving]);
  const redoChange = useCallback(() => {
    if (!redo.length || saving) return;
    const next = redo[redo.length - 1];
    const current = copy(draftRef.current);
    setUndo(history => [...history.slice(-49), current]); setRedo(redo.slice(0, -1));
    draftRef.current = next; setDraft(copy(next)); gestureBefore.current = null; setNotice("");
  }, [redo, saving]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || (event.target instanceof HTMLElement && (event.target.matches("input, textarea, select") || event.target.isContentEditable))) return;
      if (event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) redoChange(); else undoChange(); }
      else if (event.key.toLowerCase() === "y") { event.preventDefault(); redoChange(); }
    };
    window.addEventListener("keydown", keyboard); return () => window.removeEventListener("keydown", keyboard);
  }, [undoChange, redoChange]);

  async function save() {
    if (!dirty || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const composition = copy(draftRef.current);
      for (const [sectionKey, section] of Object.entries(composition.sections)) {
        for (const viewport of ["desktop", "mobile"] as const) {
          const current = section?.[viewport];
          const resolved = resolvedLayouts[sectionKey + ":" + viewport];
          if (!current || !resolved) continue;
          const activeItems = items.filter(item => categoryKey(collectionCategory(item.category, item.title)) === sectionKey);
          if (JSON.stringify(reconcileCanvasLayout(current, activeItems)) === resolved.signature) section![viewport] = resolved.layout;
        }
      }
      const response = await apiFetch("/api/owner/composition", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision, composition }) });
      const result = await response.json() as CompositionEnvelope & { message?: string; error?: string };
      if (response.status === 409) { setConflict(true); throw new Error("Компоновка уже изменена в другом окне. Ваш черновик сохранён здесь. Загрузите версию с сайта перед новой правкой."); }
      if (!response.ok) throw new Error(result.message || result.error || "Не удалось сохранить. Черновик остался в редакторе.");
      setRevision(result.revision); setSaved(copy(result.composition)); setDraft(copy(result.composition)); draftRef.current = result.composition;
      setConflict(false); setNotice(isPrivatePreview() ? "Сохранено в локальном просмотре." : "Компоновка сохранена на сайте.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Не удалось сохранить. Повторите попытку."); }
    finally { setSaving(false); }
  }
  function close() {
    window.location.hash = "#/studio";
  }
  function reset() {
    const next = copy(draftRef.current);
    if (next.sections[key]) {
      delete next.sections[key]![mode];
      if (!Object.keys(next.sections[key]!).length) delete next.sections[key];
    }
    putDocument(next); setSnapshots(previous => { const result = { ...previous }; delete result[snapshotKey]; return result; });
    setSelections([]); setCanvasEpoch(value => value + 1); setNotice("Исходная компоновка восстановлена в черновике.");
  }
  function changePosition(axis: "x" | "y", percent: number) {
    if (!layout || !selection || !selectedPart) return;
    const value = percent / 100 * (axis === "x" ? layout.width : layout.height);
    changeLayout(selection.part === "image" ? updateItemImage(layout, selection.itemId, { [axis]: value }) : selection.part === "button" ? updateItemButton(layout, selection.itemId, { [axis]: value }) : updateItemLabel(layout, selection.itemId, { [axis]: value }));
  }
  function changeLayer(direction: number) {
    if (!layout || !selection || !selectedPart) return;
    const z = Math.max(0, Math.min(1000, selectedPart.z + direction));
    changeLayout(selection.part === "image" ? updateItemImage(layout, selection.itemId, { z }) : selection.part === "button" ? updateItemButton(layout, selection.itemId, { z }) : updateItemLabel(layout, selection.itemId, { z }));
  }

  return <main className="composition-editor" aria-busy={loading || saving}>
    <header className="composition-editor__header">
      <div><p className="eyebrow">Collection Studio</p><h1>Ваша компоновка</h1><p>Изображение, текст и кнопку можно двигать отдельно. Удерживайте Ctrl и выбирайте несколько объектов, чтобы двигать их вместе. Размер и поворот изображения — за ручки рамки или в настройках.</p></div>
      <button type="button" onClick={close} disabled={saving}>К управлению</button>
    </header>
    <div className="composition-editor__toolbar">
      <div className="composition-editor__tabs" role="group" aria-label="Раздел компоновки">{COLLECTION_CATEGORIES.map(value => <button key={value} type="button" aria-pressed={category === value} disabled={saving} onClick={() => { setCategory(value); setSelections([]); }}>{value}</button>)}</div>
      <div className="composition-editor__tabs" role="group" aria-label="Версия компоновки"><button type="button" aria-pressed={mode === "desktop"} disabled={saving} onClick={() => { setMode("desktop"); setSelections([]); }}>Компьютер</button><button type="button" aria-pressed={mode === "mobile"} disabled={saving} onClick={() => { setMode("mobile"); setSelections([]); }}>Телефон</button></div>
      <div className="composition-editor__actions"><button type="button" disabled={!undo.length || saving} onClick={undoChange}>Отменить</button><button type="button" disabled={!redo.length || saving} onClick={redoChange}>Повторить</button><button type="button" className="composition-editor__save" disabled={!dirty || saving || loading || conflict} onClick={() => void save()}>{saving ? "Сохраняю…" : "Сохранить на сайте"}</button></div>
      <span className="composition-editor__save-status" role="status">{dirty ? "Есть несохранённые изменения" : "Все изменения сохранены"}</span>
    </div>
    {error && <div className="composition-editor__message" role="alert"><p>{error}</p>{conflict ? <button type="button" onClick={() => { if (window.confirm("Загрузить компоновку с сайта? Несохранённые правки в этом окне будут заменены.")) void load(); }}>Загрузить с сайта</button> : !items.length && <button type="button" onClick={() => void load()}>Повторить загрузку</button>}</div>}
    {notice && <p className="composition-editor__message" role="status">{notice}</p>}
    {loading ? <p className="composition-editor__loading">Загружаю изображения и компоновку…</p> : <>
      <fieldset className="composition-editor__inspector" disabled={saving}>
        <legend>Выбранный элемент</legend>
        {selections.length > 1 && <p role="status">Выбрано элементов: {selections.length}. Перетаскивайте любой из них или используйте стрелки, чтобы двигать всё выделение.</p>}
        <label className="composition-editor__item-picker">Желание<select value={selection?.itemId ?? ""} onChange={event => setSelections(event.target.value ? [{ itemId: event.target.value, part: "image" }] : [])}><option value="">Нажмите на изображение, текст или кнопку</option>{categoryItems.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}</select></label>
        <div className="composition-editor__tabs" role="group" aria-label="Часть желания"><button type="button" disabled={!selectedItem} aria-pressed={selection?.part === "image"} onClick={() => selectedItem && setSelections([{ itemId: selectedItem.id, part: "image" }])}>Изображение</button><button type="button" disabled={!selectedItem} aria-pressed={selection?.part === "label"} onClick={() => selectedItem && setSelections([{ itemId: selectedItem.id, part: "label" }])}>Текст</button><button type="button" disabled={!selectedItem || !selectedPlacement?.button} aria-pressed={selection?.part === "button"} onClick={() => selectedItem && setSelections([{ itemId: selectedItem.id, part: "button" }])}>Кнопка</button></div>
        {selectedPart && layout && selection && <div className="composition-editor__values">
          <NumberControl label="Положение X, %" value={selectedPart.x / layout.width * 100} min={0} max={100} onChange={value => changePosition("x", value)} />
          <NumberControl label="Положение Y, %" value={selectedPart.y / layout.height * 100} min={0} max={100} onChange={value => changePosition("y", value)} />
          {selection.part === "image" && selectedPlacement && <><NumberControl label="Ширина изображения, %" value={selectedPlacement.image.width / layout.width * 100} min={1} max={100} onChange={value => changeLayout(scaleImage(layout, selection.itemId, value / 100 * layout.width / selectedPlacement.image.width))} /><NumberControl label="Поворот, °" value={selectedPlacement.image.rotation} min={-180} max={180} step={1} onChange={value => changeLayout(rotateImage(layout, selection.itemId, value))} /></>}
          <div className="composition-editor__layer"><span>Наложение</span><button type="button" onClick={() => changeLayer(-1)} disabled={selectedPart.z <= 0}>Назад</button><button type="button" onClick={() => changeLayer(1)} disabled={selectedPart.z >= 1000}>Вперёд</button></div>
        </div>}
      </fieldset>
      <div className="composition-editor__section-tools">{layout && <NumberControl label="Высота раздела" value={layout.height} min={100} max={40000} step={20} disabled={saving} onChange={value => changeLayout(resizeCanvas(layout, layout.width, value))} />}<button type="button" onClick={reset} disabled={saving || !draft.sections[key]?.[mode]}>Вернуть исходную компоновку</button><p>Элементы остаются в границах раздела. Ctrl или ⌘ добавляет объект к выделению; стрелки двигают выбранные объекты, Shift увеличивает шаг. Esc снимает выделение.</p></div>
      <div className={"composition-editor__workspace" + (saving ? " is-saving" : "")}>
        <div className={"composition-editor__device composition-editor__device--" + mode}>
          <div className="wishlist-shell collection-v2 collection-v3 collection-v4 composition-editor__surface">
            <header className="collection-section__header"><h2>{category}</h2><span aria-hidden="true" /></header>
            {categoryItems.length ? <CompositionCanvas key={snapshotKey + ":" + canvasEpoch} items={categoryItems} category={category} layout={layout} editor selections={selections} onSelect={setSelections} onReady={next => setSnapshots(previous => previous[snapshotKey] ? previous : { ...previous, [snapshotKey]: next })} onResolvedLayout={next => setResolvedLayouts(previous => same(previous[snapshotKey], { signature: baseSignature, layout: next }) ? previous : { ...previous, [snapshotKey]: { signature: baseSignature, layout: next } })} onChange={changeLayout} onCommit={commitGesture} onGestureStart={startGesture} onGestureEnd={endGesture} ownerPrivacy onReserve={noop} onConfirmed={noop} onChanged={asyncNoop} onNotice={noop} /> : <p className="composition-editor__empty">В этом разделе пока нет желаний.</p>}
          </div>
        </div>
      </div>
      <p className="composition-editor__footnote">{mode === "mobile" ? "Это отдельная компоновка для телефона. Изменения не затронут версию для компьютера." : "Это компоновка для большого экрана. Для телефона можно настроить отдельное расположение."} Изображения, подписи и кнопки в редакторе не открывают магазины и не создают бронь.</p>
    </>}
  </main>;
}

function NumberControl({ label, value, min, max, step = .1, disabled = false, onChange }: { label: string; value: number; min: number; max: number; step?: number; disabled?: boolean; onChange: (value: number) => void }) {
  const display = String(Math.round(value * 10) / 10);
  const [text, setText] = useState(display);
  useEffect(() => setText(display), [display]);
  function commit() {
    const next = Number(text.replace(",", "."));
    if (!text.trim() || !Number.isFinite(next)) { setText(display); return; }
    onChange(Math.min(max, Math.max(min, next))); setText(display);
  }
  return <label className="composition-editor__number">{label}<input type="number" value={text} min={min} max={max} step={step} disabled={disabled} onChange={event => setText(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} /></label>;
}
