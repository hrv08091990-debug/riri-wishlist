"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { createEditorialScenes } from "@/lib/composition";
import { imageLayoutIdentity } from "@/lib/image-identity";
import { categoryKey, clampImage, clampLabel, cloneLayout, moveSelection, resolveLabelHeights, rotateImage, scaleImage, type CanvasLayout, type CompositionDocument, type CompositionSelection } from "@/lib/free-composition";
import type { WishItem } from "@/lib/wish-item";
import { EditorialCluster } from "./editorial-cluster";
import { WishCard } from "./wish-card";
import "./composition-editor-canvas.css";

export type CompositionCanvasProps = {
  items: WishItem[];
  category: string;
  layout: CanvasLayout | null;
  editor?: boolean;
  onReady?: (layout: CanvasLayout) => void;
  onSelect?: (selection: CompositionSelection) => void;
  onChange?: (layout: CanvasLayout) => void;
  onCommit?: (layout: CanvasLayout) => void;
  onGestureStart?: () => void;
  onGestureEnd?: (cancelled?: boolean) => void;
  onResolvedLayout?: (layout: CanvasLayout) => void;
  selection?: CompositionSelection | null;
  ownerPrivacy: boolean;
  onReserve: (item: WishItem) => void;
  onChanged: () => Promise<void>;
  onNotice: (message: string) => void;
};

const finite = (value: number, fallback: number) => Number.isFinite(value) ? value : fallback;

/** Read the completed automatic design, including the actual alpha-trimmed object. */
export function snapshotAutomaticComposition(element: HTMLElement): CanvasLayout | null {
  const bounds = element.getBoundingClientRect();
  const width = element.clientWidth;
  if (width < 280 || width > 2400 || !bounds.width) return null;
  const displayScale = bounds.width / width;
  const scenes = Array.from(element.querySelectorAll<HTMLElement>(".editorial-scene"));
  if (!scenes.length || scenes.some(scene => scene.dataset.ready !== "true")) return null;
  if (Array.from(element.querySelectorAll("img")).some(image => !image.complete)) return null;
  const entries: CanvasLayout["items"] = {};
  let bottom = element.offsetHeight;
  for (const card of element.querySelectorAll<HTMLElement>(".wish-card[data-item-id]")) {
    const id = card.dataset.itemId;
    const visual = card.querySelector<HTMLElement>('[data-composition-part="image"]');
    const label = card.querySelector<HTMLElement>('[data-composition-part="label"]');
    if (!id || !visual || !label) return null;
    const object = visual.querySelector<HTMLElement>(".wish-card__cutout, .wish-card__crop") ?? visual.querySelector<HTMLElement>(":scope > img, .wish-card__fallback") ?? visual;
    const objectRect = object.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    const objectStyle = getComputedStyle(object);
    const visualStyle = getComputedStyle(visual);
    const matrix = new DOMMatrixReadOnly(visualStyle.transform === "none" ? undefined : visualStyle.transform);
    const imageWidth = finite(Number.parseFloat(objectStyle.width), object.offsetWidth);
    const imageHeight = finite(Number.parseFloat(objectStyle.height), object.offsetHeight);
    if (!imageWidth || !imageHeight || !labelRect.width || !labelRect.height) return null;
    entries[id] = {
      image: { x: (objectRect.left + objectRect.width / 2 - bounds.left) / displayScale, y: (objectRect.top + objectRect.height / 2 - bounds.top) / displayScale, width: imageWidth, height: imageHeight, rotation: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI, z: Math.max(0, finite(Number.parseInt(visualStyle.zIndex), 2)) },
      label: { x: (labelRect.left - bounds.left) / displayScale, y: (labelRect.top - bounds.top) / displayScale, width: labelRect.width / displayScale, height: labelRect.height / displayScale, z: Math.max(0, finite(Number.parseInt(getComputedStyle(label).zIndex), 30)) },
    };
    bottom = Math.max(bottom, (objectRect.bottom - bounds.top) / displayScale, (labelRect.bottom - bounds.top) / displayScale);
  }
  const height = Math.min(40000, Math.max(100, Math.ceil(bottom + 2)));
  for (const entry of Object.values(entries)) {
    entry.image = clampImage(entry.image, width, height);
    entry.label = clampLabel(entry.label, width, height);
  }
  return { width, height, items: entries };
}

/** New wishes remain visible after a saved composition; the next edit includes them. */
export function reconcileCanvasLayout(layout: CanvasLayout, items: Pick<WishItem, "id">[]): CanvasLayout {
  const missing = items.filter(item => !layout.items[item.id]);
  const activeIds = new Set(items.map(item => item.id));
  const removed = Object.keys(layout.items).filter(id => !activeIds.has(id));
  if (!missing.length && !removed.length) return layout;
  const next = cloneLayout(layout);
  removed.forEach(id => { delete next.items[id]; });
  if (!missing.length) return next;
  const columns = layout.width <= 480 ? 1 : Math.max(1, Math.floor(layout.width / 330));
  const cellWidth = layout.width / columns;
  const imageSize = Math.min(250, cellWidth * .72);
  const rowHeight = imageSize + 180;
  const start = next.height + 16;
  next.height = Math.min(40000, start + Math.ceil(missing.length / columns) * rowHeight);
  missing.forEach((item, index) => {
    const x = (index % columns + .5) * cellWidth;
    const y = start + Math.floor(index / columns) * rowHeight;
    next.items[item.id] = {
      image: clampImage({ x, y: y + imageSize / 2, width: imageSize, height: imageSize, rotation: index % 2 ? 5 : -5, z: 2 + index % 20 }, next.width, next.height),
      label: clampLabel({ x: x - Math.min(215, cellWidth - 16) / 2, y: y + imageSize - 12, width: Math.min(215, cellWidth - 16), height: 165, z: 30 }, next.width, next.height),
    };
  });
  return next;
}

type Gesture = {
  pointerId: number;
  kind: "move" | "resize" | "rotate";
  selection: CompositionSelection;
  base: CanvasLayout;
  latest: CanvasLayout;
  start: { x: number; y: number };
  startAngle: number;
  startDistance: number;
  changed: boolean;
};

export function CompositionCanvas(props: CompositionCanvasProps) {
  const { items, category, editor = false, layout, selection, ownerPrivacy, onReserve, onChanged, onNotice } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const [availableWidth, setAvailableWidth] = useState(0);
  const [labelHeights, setLabelHeights] = useState<Record<string, number>>({});
  const gesture = useRef<Gesture | null>(null);
  const scenes = useMemo(() => createEditorialScenes(items, category), [items, category]);
  const completeLayout = useMemo(() => layout ? reconcileCanvasLayout(layout, items) : null, [layout, items]);
  const renderLayout = useMemo(() => completeLayout ? resolveLabelHeights(completeLayout, labelHeights) : null, [completeLayout, labelHeights]);
  const scale = renderLayout && availableWidth > 0 ? availableWidth / renderLayout.width : 1;
  const snapshotKey = JSON.stringify(items.map(item => [item.id, item.title, imageLayoutIdentity(item.imageUrl), item.imageCrop, item.imageStyle, item.imagePosition, item.roundedPriceRub, item.priceRub, item.priceNote]));

  useLayoutEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    const measure = () => setAvailableWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = planeRef.current;
    if (!element || !completeLayout) return;
    let disposed = false;
    let frame = 0;
    const measure = () => {
      if (disposed || !element.clientWidth) return;
      const ratio = element.getBoundingClientRect().width / element.clientWidth;
      if (!ratio) return;
      const heights: Record<string, number> = {};
      for (const label of element.querySelectorAll<HTMLElement>('[data-composition-part="label"]')) {
        const id = label.dataset.itemId;
        if (!id) continue;
        const top = label.getBoundingClientRect().top;
        // Measure the content, not min-height, so a change can return to the saved size.
        const bottom = Math.max(top, ...Array.from(label.children).map(child => child.getBoundingClientRect().bottom));
        heights[id] = Math.max(16, (bottom - top) / ratio);
        sizes.observe(label);
        Array.from(label.children).forEach(child => sizes.observe(child));
      }
      setLabelHeights(previous => Object.keys(previous).length === Object.keys(heights).length && Object.keys(heights).every(id => Math.abs((previous[id] ?? 0) - heights[id]) < .5) ? previous : heights);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const sizes = new ResizeObserver(schedule);
    const mutations = new MutationObserver(schedule);
    mutations.observe(element, { childList: true, characterData: true, subtree: true });
    sizes.observe(element);
    void document.fonts.ready.then(schedule);
    schedule();
    return () => { disposed = true; cancelAnimationFrame(frame); sizes.disconnect(); mutations.disconnect(); };
  }, [Boolean(completeLayout), snapshotKey, category, editor, availableWidth]);

  const resolvedSignature = renderLayout ? JSON.stringify(renderLayout) : "";
  const completeSignature = completeLayout ? JSON.stringify(completeLayout) : "";
  useEffect(() => {
    if (renderLayout && resolvedSignature !== completeSignature) callbacks.current.onResolvedLayout?.(renderLayout);
  }, [resolvedSignature, completeSignature]);

  useEffect(() => {
    const element = flowRef.current;
    if (layout || !element || !props.onReady) return;
    let disposed = false;
    let firstFrame = 0;
    let secondFrame = 0;
    let previous = "";
    const capture = () => {
      if (disposed || document.fonts.status !== "loaded") return;
      const measured = snapshotAutomaticComposition(element);
      if (!measured) return;
      const fingerprint = JSON.stringify(measured);
      if (fingerprint === previous) return;
      previous = fingerprint;
      callbacks.current.onReady?.(measured);
    };
    const schedule = () => {
      cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame);
      firstFrame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(capture); });
    };
    const sizes = new ResizeObserver(schedule);
    sizes.observe(element);
    const mutations = new MutationObserver(schedule);
    mutations.observe(element, { subtree: true, attributes: true, attributeFilter: ["data-ready", "style"] });
    element.addEventListener("load", schedule, true);
    element.addEventListener("error", schedule, true);
    void document.fonts.ready.then(schedule);
    schedule();
    return () => { disposed = true; cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); sizes.disconnect(); mutations.disconnect(); element.removeEventListener("load", schedule, true); element.removeEventListener("error", schedule, true); };
  }, [layout === null, snapshotKey, category, editor, Boolean(props.onReady)]);

  function logicalPoint(event: { clientX: number; clientY: number }) {
    const rect = planeRef.current!.getBoundingClientRect();
    const ratio = renderLayout!.width / rect.width;
    return { x: (event.clientX - rect.left) * ratio, y: (event.clientY - rect.top) * ratio };
  }

  function selectionFrom(target: EventTarget | null): CompositionSelection | null {
    if (!(target instanceof Element)) return null;
    const part = target.closest<HTMLElement>("[data-composition-part]");
    const itemId = part?.dataset.itemId;
    const kind = part?.dataset.compositionPart;
    return itemId && (kind === "image" || kind === "label") ? { itemId, part: kind } : null;
  }

  function startGesture(event: PointerEvent<HTMLDivElement>) {
    if (!editor || !renderLayout || event.button !== 0 || gesture.current) return;
    const target = event.target as Element;
    const handle = target.closest<HTMLElement>("[data-composition-handle]");
    const nextSelection = handle ? selection ?? null : selectionFrom(target);
    if (!nextSelection || !renderLayout.items[nextSelection.itemId]) return;
    event.preventDefault(); event.stopPropagation();
    (handle ?? target.closest<HTMLElement>("[data-composition-part]"))?.focus({ preventScroll: true });
    const point = logicalPoint(event);
    const image = renderLayout.items[nextSelection.itemId].image;
    const kind = handle?.dataset.compositionHandle === "resize" ? "resize" : handle?.dataset.compositionHandle === "rotate" ? "rotate" : "move";
    callbacks.current.onSelect?.(nextSelection);
    callbacks.current.onGestureStart?.();
    const base = cloneLayout(renderLayout);
    gesture.current = { pointerId: event.pointerId, kind, selection: nextSelection, base, latest: base, start: point, startAngle: Math.atan2(point.y - image.y, point.x - image.x), startDistance: Math.max(1, Math.hypot(point.x - image.x, point.y - image.y)), changed: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveGesture(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId || !renderLayout) return;
    event.preventDefault();
    const point = logicalPoint(event);
    const image = active.base.items[active.selection.itemId].image;
    let next: CanvasLayout;
    if (active.kind === "rotate") {
      const angle = image.rotation + (Math.atan2(point.y - image.y, point.x - image.x) - active.startAngle) * 180 / Math.PI;
      next = rotateImage(active.base, active.selection.itemId, event.shiftKey ? Math.round(angle / 15) * 15 : angle);
    } else if (active.kind === "resize") {
      next = scaleImage(active.base, active.selection.itemId, Math.max(.02, Math.hypot(point.x - image.x, point.y - image.y) / active.startDistance));
    } else {
      next = moveSelection(active.base, active.selection, point.x - active.start.x, point.y - active.start.y);
    }
    if (JSON.stringify(next) === JSON.stringify(active.latest)) return;
    active.latest = next;
    active.changed = JSON.stringify(next) !== JSON.stringify(active.base);
    callbacks.current.onChange?.(next);
  }

  function finishGesture(cancelled = false) {
    const active = gesture.current;
    if (!active) return;
    gesture.current = null;
    if (cancelled) { if (active.changed) callbacks.current.onChange?.(active.base); }
    else if (active.changed) {
      const measured = resolveLabelHeights(active.latest, labelHeights);
      if (measured !== active.latest) callbacks.current.onChange?.(measured);
      callbacks.current.onCommit?.(measured);
    }
    callbacks.current.onGestureEnd?.(cancelled || !active.changed);
    const host = hostRef.current;
    if (host?.hasPointerCapture(active.pointerId)) host.releasePointerCapture(active.pointerId);
  }

  useEffect(() => {
    const cancel = () => finishGesture(true);
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("blur", cancel); if (gesture.current) { gesture.current = null; callbacks.current.onGestureEnd?.(true); } };
  }, []);

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!editor || !renderLayout) return;
    if (event.key === "Escape" && gesture.current) { event.preventDefault(); finishGesture(true); return; }
    const target = event.target as Element;
    const handle = target.closest<HTMLElement>("[data-composition-handle]");
    const current = handle ? selection ?? null : selectionFrom(target);
    if (!current || !renderLayout.items[current.itemId]) return;
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); callbacks.current.onSelect?.(current); return; }
    const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!directions[event.key]) return;
    event.preventDefault(); event.stopPropagation();
    const [dx, dy] = directions[event.key];
    const amount = event.shiftKey ? 10 : 1;
    const image = renderLayout.items[current.itemId].image;
    const kind = handle?.dataset.compositionHandle;
    const next = kind === "rotate" ? rotateImage(renderLayout, current.itemId, image.rotation + (dx || -dy) * (event.shiftKey ? 15 : 1))
      : kind === "resize" ? scaleImage(renderLayout, current.itemId, 1 + (dx || -dy) * (event.shiftKey ? .1 : .02))
      : moveSelection(renderLayout, current, dx * amount, dy * amount);
    callbacks.current.onSelect?.(current);
    if (JSON.stringify(next) === JSON.stringify(renderLayout)) return;
    callbacks.current.onGestureStart?.();
    callbacks.current.onChange?.(next);
    callbacks.current.onCommit?.(next);
    callbacks.current.onGestureEnd?.(false);
  }

  const selectedPlacement = selection && renderLayout?.items[selection.itemId];
  const selectedBox = selectedPlacement && selection ? selectedPlacement[selection.part] : null;
  const overlayStyle: CSSProperties | undefined = selectedBox && selection ? {
    left: selectedBox.x, top: selectedBox.y, width: selectedBox.width, height: selectedBox.height,
    transform: selection.part === "image" ? `translate(-50%, -50%) rotate(${selectedPlacement!.image.rotation}deg)` : undefined,
  } : undefined;

  return <div ref={hostRef} className={"composition-canvas" + (renderLayout ? " composition-canvas--manual" : " composition-canvas--automatic") + (editor ? " composition-canvas--editor" : "")} data-testid="composition-canvas" data-mode={renderLayout ? "manual" : "automatic"} style={renderLayout ? { height: renderLayout.height * scale } : undefined}
    onPointerDownCapture={startGesture} onPointerMove={moveGesture} onPointerUp={event => { if (gesture.current?.pointerId === event.pointerId) finishGesture(); }} onPointerCancel={event => { if (gesture.current?.pointerId === event.pointerId) finishGesture(true); }} onLostPointerCapture={event => { if (gesture.current?.pointerId === event.pointerId) finishGesture(true); }} onKeyDownCapture={keyboard}
    onClickCapture={editor ? event => { event.preventDefault(); event.stopPropagation(); } : undefined}
    onFocusCapture={editor ? event => { const next = selectionFrom(event.target); if (next) callbacks.current.onSelect?.(next); } : undefined}>
    {renderLayout ? <div ref={planeRef} className="editorial-scene editorial-scene--v5 composition-canvas__plane" data-ready="true" style={{ width: renderLayout.width, height: renderLayout.height, transform: `scale(${scale})`, "--composition-logical-width": `${renderLayout.width}px` } as CSSProperties}>
      {scenes.flatMap(scene => scene.items.map((item, slot) => <WishCard key={item.id} item={item} index={items.indexOf(item)} slot={slot} editor={editor} placement={renderLayout.items[item.id]} hero={scene.layout === "hero"} ownerPrivacy={ownerPrivacy} onReserve={() => onReserve(item)} onChanged={onChanged} onNotice={onNotice} />))}
      {editor && selectedBox && selection && <div className="composition-canvas__selection" style={overlayStyle} data-testid="composition-selection" aria-hidden="false">
        {selection.part === "image" && <><button type="button" className="composition-canvas__handle composition-canvas__handle--resize" data-composition-handle="resize" data-testid={"composition-resize-" + selection.itemId} aria-label="Изменить размер изображения" title="Размер: потяните или используйте стрелки" /><button type="button" className="composition-canvas__handle composition-canvas__handle--rotate" data-composition-handle="rotate" data-testid={"composition-rotate-" + selection.itemId} aria-label="Повернуть изображение" title="Поворот: потяните или используйте стрелки; Shift — шаг 15°">↻</button></>}
      </div>}
    </div> : <div ref={flowRef} className="editorial-flow">
      {scenes.map(scene => <EditorialCluster key={scene.key} scene={scene}>{scene.items.map((item, slot) => <WishCard key={item.id} item={item} index={items.indexOf(item)} slot={slot} editor={editor} ownerPrivacy={ownerPrivacy} onReserve={() => onReserve(item)} onChanged={onChanged} onNotice={onNotice} />)}</EditorialCluster>)}
    </div>}
  </div>;
}

/** A mobile composition is opt-in; desktop edits never replace the automatic mobile design. */
export function PublicCompositionCanvas({ composition, ...props }: Omit<CompositionCanvasProps, "layout" | "editor"> & { composition: CompositionDocument | null }) {
  const root = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(false);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const frame = element.closest<HTMLElement>(".wishlist-shell") ?? element;
    const measure = () => setMobile(frame.clientWidth <= 480);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  const section = composition?.sections[categoryKey(props.category)];
  return <div ref={root} className="composition-section-render"><CompositionCanvas {...props} layout={section?.[mobile ? "mobile" : "desktop"] ?? null} /></div>;
}
