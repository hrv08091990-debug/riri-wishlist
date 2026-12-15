export type CompositionSection = "beauty" | "inspiration" | "home";
export type CompositionViewport = "desktop" | "mobile";
/** Image coordinates describe its centre, before rotation, in logical CSS pixels. */
export type ImagePlacement = { x: number; y: number; width: number; height: number; rotation: number; z: number };
/** Labels use top-left coordinates and remain upright. */
export type LabelPlacement = { x: number; y: number; width: number; height: number; z: number };
/** A missing button preserves the original combined title-and-actions placement. */
export type CanvasItemLayout = { image: ImagePlacement; label: LabelPlacement; button?: LabelPlacement };
export type CanvasLayout = { width: number; height: number; items: Record<string, CanvasItemLayout> };
export type CompositionSelection = { itemId: string; part: "image" | "label" | "button" };
export type CompositionDocument = { version: 1; sections: Partial<Record<CompositionSection, { desktop?: CanvasLayout; mobile?: CanvasLayout }>> };
export type CompositionEnvelope = { revision: string | null; composition: CompositionDocument };
export type ImageBounds = { x: number; y: number; width: number; height: number; left: number; top: number; right: number; bottom: number };

export const COMPOSITION_LIMITS = {
  canvasWidth: { min: 280, max: 2400 },
  canvasHeight: { min: 100, max: 40000 },
  imageSize: { min: 16, max: 2400 },
  labelWidth: { min: 50, max: 1200 },
  labelHeight: { min: 16, max: 2400 },
  z: { min: 0, max: 1000 },
  items: 300,
} as const;

const EPSILON = 0.000001;
const SECTIONS: CompositionSection[] = ["beauty", "inspiration", "home"];
const IMAGE_FIELDS = ["x", "y", "width", "height", "rotation", "z"] as const;
const LABEL_FIELDS = ["x", "y", "width", "height", "z"] as const;

export function categoryKey(category: string): CompositionSection {
  const key = category.trim().toLocaleLowerCase("ru-RU");
  return key === "бьюти" || key === "beauty" ? "beauty" : key === "вдохновение" || key === "inspiration" ? "inspiration" : "home";
}

export function cloneLayout(layout: CanvasLayout): CanvasLayout {
  return { width: layout.width, height: layout.height, items: Object.fromEntries(Object.entries(layout.items).map(([id, item]) => [id, { image: { ...item.image }, label: { ...item.label }, ...(item.button ? { button: { ...item.button } } : {}) }])) };
}

function finite(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RangeError("Composition coordinates must be finite numbers.");
  return value;
}

function inRange(value: unknown, minimum: number, maximum: number): number {
  const result = finite(value);
  if (result < minimum || result > maximum) throw new RangeError("Composition coordinate is outside its permitted range.");
  return result;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function angle(value: number): number {
  let result = finite(value) % 360;
  if (result > 180) result -= 360;
  if (result < -180) result += 360;
  return result === 0 ? 0 : result;
}

function canvasSize(width: number, height: number): void {
  inRange(width, COMPOSITION_LIMITS.canvasWidth.min, COMPOSITION_LIMITS.canvasWidth.max);
  inRange(height, COMPOSITION_LIMITS.canvasHeight.min, COMPOSITION_LIMITS.canvasHeight.max);
}

export function imageBounds(image: ImagePlacement): ImageBounds {
  const x = finite(image.x), y = finite(image.y);
  const width = finite(image.width), height = finite(image.height);
  if (width <= 0 || height <= 0) throw new RangeError("Image dimensions must be positive.");
  const radians = angle(image.rotation) * Math.PI / 180;
  const spanX = Math.abs(Math.cos(radians)) * width + Math.abs(Math.sin(radians)) * height;
  const spanY = Math.abs(Math.sin(radians)) * width + Math.abs(Math.cos(radians)) * height;
  const left = x - spanX / 2, top = y - spanY / 2, right = x + spanX / 2, bottom = y + spanY / 2;
  if (![spanX, spanY, left, top, right, bottom].every(Number.isFinite)) throw new RangeError("Image bounds exceed finite coordinates.");
  return { x: left, y: top, width: spanX, height: spanY, left, top, right, bottom };
}

/** Preserve aspect ratio; reject the rare case where the minimum size cannot fit. */
export function clampImage(image: ImagePlacement, canvasWidth: number, canvasHeight: number): ImagePlacement {
  canvasSize(canvasWidth, canvasHeight);
  IMAGE_FIELDS.forEach(key => finite(image[key]));
  if (image.width <= 0 || image.height <= 0) throw new RangeError("Image dimensions must be positive.");
  const rotation = angle(image.rotation);
  const bounds = imageBounds({ ...image, x: 0, y: 0, rotation });
  const minimumScale = COMPOSITION_LIMITS.imageSize.min / Math.min(image.width, image.height);
  const maximumScale = Math.min(COMPOSITION_LIMITS.imageSize.max / Math.max(image.width, image.height), canvasWidth / bounds.width, canvasHeight / bounds.height);
  if (!Number.isFinite(minimumScale) || !Number.isFinite(maximumScale) || minimumScale > maximumScale + 1e-12) throw new RangeError("Image aspect ratio cannot fit this canvas at the minimum size.");
  const scale = Math.max(minimumScale, Math.min(1, maximumScale));
  const width = clamp(image.width * scale, COMPOSITION_LIMITS.imageSize.min, COMPOSITION_LIMITS.imageSize.max);
  const height = clamp(image.height * scale, COMPOSITION_LIMITS.imageSize.min, COMPOSITION_LIMITS.imageSize.max);
  const fitted = imageBounds({ ...image, x: 0, y: 0, width, height, rotation });
  const halfWidth = fitted.width / 2, halfHeight = fitted.height / 2;
  return {
    x: halfWidth > canvasWidth - halfWidth ? canvasWidth / 2 : clamp(image.x, halfWidth, canvasWidth - halfWidth),
    y: halfHeight > canvasHeight - halfHeight ? canvasHeight / 2 : clamp(image.y, halfHeight, canvasHeight - halfHeight),
    width, height, rotation,
    z: clamp(Math.round(image.z), COMPOSITION_LIMITS.z.min, COMPOSITION_LIMITS.z.max),
  };
}

export function clampLabel(label: LabelPlacement, canvasWidth: number, canvasHeight: number): LabelPlacement {
  canvasSize(canvasWidth, canvasHeight);
  LABEL_FIELDS.forEach(key => finite(label[key]));
  if (label.width <= 0 || label.height <= 0) throw new RangeError("Label dimensions must be positive.");
  const width = clamp(label.width, COMPOSITION_LIMITS.labelWidth.min, Math.min(canvasWidth, COMPOSITION_LIMITS.labelWidth.max));
  const height = clamp(label.height, COMPOSITION_LIMITS.labelHeight.min, Math.min(canvasHeight, COMPOSITION_LIMITS.labelHeight.max));
  return { x: clamp(label.x, 0, canvasWidth - width), y: clamp(label.y, 0, canvasHeight - height), width, height, z: clamp(Math.round(label.z), COMPOSITION_LIMITS.z.min, COMPOSITION_LIMITS.z.max) };
}

/** Invalid user input is an immutable no-op; it never creates NaN geometry. */
export function updateItemImage(layout: CanvasLayout, id: string, patch: Partial<ImagePlacement>): CanvasLayout {
  const next = cloneLayout(layout);
  if (!Object.hasOwn(next.items, id)) return next;
  try { next.items[id].image = clampImage({ ...next.items[id].image, ...patch }, next.width, next.height); }
  catch { /* Keep the last valid placement while the user edits a numeric field. */ }
  return next;
}

export function updateItemLabel(layout: CanvasLayout, id: string, patch: Partial<LabelPlacement>): CanvasLayout {
  const next = cloneLayout(layout);
  if (!Object.hasOwn(next.items, id)) return next;
  try { next.items[id].label = clampLabel({ ...next.items[id].label, ...patch }, next.width, next.height); }
  catch { /* Keep the last valid placement while the user edits a numeric field. */ }
  return next;
}

export function updateItemButton(layout: CanvasLayout, id: string, patch: Partial<LabelPlacement>): CanvasLayout {
  const next = cloneLayout(layout);
  const button = next.items[id]?.button;
  if (!button) return next;
  try { next.items[id].button = clampLabel({ ...button, ...patch }, next.width, next.height); }
  catch { /* Keep the last valid placement while the user edits a numeric field. */ }
  return next;
}

export function moveSelection(layout: CanvasLayout, selection: CompositionSelection | null, dx: number, dy: number): CanvasLayout {
  return moveSelections(layout, selection ? [selection] : [], dx, dy);
}

/** Move every selected object by the same bounded delta, preserving their spacing. */
export function moveSelections(layout: CanvasLayout, selections: readonly CompositionSelection[], dx: number, dy: number): CanvasLayout {
  const next = cloneLayout(layout);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return next;
  const unique = new Map<string, CompositionSelection>();
  for (const selection of selections) {
    const placement = layout.items[selection.itemId]?.[selection.part];
    if (placement) unique.set(`${selection.itemId}:${selection.part}`, selection);
  }
  if (!unique.size) return next;
  let minimumX = -Infinity, maximumX = Infinity, minimumY = -Infinity, maximumY = Infinity;
  for (const selection of unique.values()) {
    const placement = layout.items[selection.itemId][selection.part]!;
    const bounds = selection.part === "image" ? imageBounds(placement as ImagePlacement)
      : { left: placement.x, top: placement.y, right: placement.x + placement.width, bottom: placement.y + placement.height };
    minimumX = Math.max(minimumX, -bounds.left);
    maximumX = Math.min(maximumX, layout.width - bounds.right);
    minimumY = Math.max(minimumY, -bounds.top);
    maximumY = Math.min(maximumY, layout.height - bounds.bottom);
  }
  const boundedX = clamp(dx, minimumX, maximumX), boundedY = clamp(dy, minimumY, maximumY);
  for (const selection of unique.values()) {
    const item = next.items[selection.itemId];
    const placement = item[selection.part]!;
    if (selection.part === "image") item.image = { ...item.image, x: placement.x + boundedX, y: placement.y + boundedY };
    else if (selection.part === "label") item.label = { ...item.label, x: placement.x + boundedX, y: placement.y + boundedY };
    else item.button = { ...item.button!, x: placement.x + boundedX, y: placement.y + boundedY };
  }
  return next;
}

/** Scale by a relative factor around the current centre, preserving aspect ratio. */
export function scaleImage(layout: CanvasLayout, id: string, factor: number): CanvasLayout {
  if (!Object.hasOwn(layout.items, id) || !Number.isFinite(factor) || factor <= 0) return cloneLayout(layout);
  const image = layout.items[id].image;
  const boundedFactor = clamp(factor, COMPOSITION_LIMITS.imageSize.min / Math.min(image.width, image.height), COMPOSITION_LIMITS.imageSize.max / Math.max(image.width, image.height));
  return updateItemImage(layout, id, { width: image.width * boundedFactor, height: image.height * boundedFactor });
}

/** Angle is absolute, in degrees; it is normalized to the inclusive [-180, 180] range. */
export function rotateImage(layout: CanvasLayout, id: string, degrees: number): CanvasLayout {
  return updateItemImage(layout, id, { rotation: degrees });
}

/** Canvas changes preserve logical positions and sizes, then clamp every object. */
export function resizeCanvas(layout: CanvasLayout, width = layout.width, height = layout.height): CanvasLayout {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return cloneLayout(layout);
  const nextWidth = clamp(width, COMPOSITION_LIMITS.canvasWidth.min, COMPOSITION_LIMITS.canvasWidth.max);
  const nextHeight = clamp(height, COMPOSITION_LIMITS.canvasHeight.min, COMPOSITION_LIMITS.canvasHeight.max);
  try {
    return { width: nextWidth, height: nextHeight, items: Object.fromEntries(Object.entries(layout.items).map(([id, item]) => [id, { image: clampImage(item.image, nextWidth, nextHeight), label: clampLabel(item.label, nextWidth, nextHeight), ...(item.button ? { button: clampLabel(item.button, nextWidth, nextHeight) } : {}) }])) };
  } catch { return cloneLayout(layout); }
}

/** Fit a changed caption's real content without shrinking or moving saved artwork. */
export function resolveLabelHeights(layout: CanvasLayout, heights: Record<string, number>): CanvasLayout {
  const updates = Object.entries(heights).filter(([id, height]) => Object.hasOwn(layout.items, id) && Number.isFinite(height) && height > layout.items[id].label.height + .5);
  if (!updates.length) return layout;
  const next = cloneLayout(layout);
  for (const [id, measured] of updates) {
    next.items[id].label.height = Math.min(COMPOSITION_LIMITS.labelHeight.max, Math.ceil(measured));
  }
  next.height = Math.min(COMPOSITION_LIMITS.canvasHeight.max, Math.max(next.height, ...Object.values(next.items).map(item => item.label.y + item.label.height)));
  for (const [id] of updates) next.items[id].label = clampLabel(next.items[id].label, next.width, next.height);
  return next;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new RangeError("Invalid composition object.");
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, allowed: readonly string[], required = allowed): void {
  if (Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw new RangeError("Unknown or missing composition fields.");
}

function readLayout(value: unknown, normalize: boolean): CanvasLayout {
  const source = record(value);
  fields(source, ["width", "height", "items"]);
  const width = finite(source.width), height = finite(source.height);
  canvasSize(width, height);
  const entries = Object.entries(record(source.items));
  if (entries.length > COMPOSITION_LIMITS.items) throw new RangeError("Too many composition items.");
  const items = Object.fromEntries(entries.map(([id, value]) => {
    if (!/^[A-Za-z0-9_-]{1,100}$/u.test(id)) throw new RangeError("Invalid composition item ID.");
    const item = record(value);
    fields(item, ["image", "label", "button"], ["image", "label"]);
    const sourceImage = record(item.image), sourceLabel = record(item.label);
    fields(sourceImage, IMAGE_FIELDS); fields(sourceLabel, LABEL_FIELDS);
    const sourceButton = Object.hasOwn(item, "button") ? record(item.button) : null;
    if (sourceButton) fields(sourceButton, LABEL_FIELDS);
    const image = Object.fromEntries(IMAGE_FIELDS.map(key => [key, finite(sourceImage[key])])) as ImagePlacement;
    const label = Object.fromEntries(LABEL_FIELDS.map(key => [key, finite(sourceLabel[key])])) as LabelPlacement;
    const button = sourceButton ? Object.fromEntries(LABEL_FIELDS.map(key => [key, finite(sourceButton[key])])) as LabelPlacement : undefined;
    if (normalize) return [id, { image: clampImage(image, width, height), label: clampLabel(label, width, height), ...(button ? { button: clampLabel(button, width, height) } : {}) }];
    inRange(image.x, 0, width); inRange(image.y, 0, height);
    inRange(image.width, 16, 2400); inRange(image.height, 16, 2400); inRange(image.rotation, -180, 180);
    inRange(label.x, 0, width); inRange(label.y, 0, height);
    inRange(label.width, 50, 1200); inRange(label.height, 16, 2400);
    if (button) {
      inRange(button.x, 0, width); inRange(button.y, 0, height);
      inRange(button.width, 50, 1200); inRange(button.height, 16, 2400);
    }
    for (const z of [image.z, label.z, ...(button ? [button.z] : [])]) {
      inRange(z, 0, 1000);
      if (!Number.isInteger(z)) throw new RangeError("Composition z-index must be an integer.");
    }
    const bounds = imageBounds(image);
    if (bounds.left < -EPSILON || bounds.top < -EPSILON || bounds.right > width + EPSILON || bounds.bottom > height + EPSILON || label.x + label.width > width + EPSILON || label.y + label.height > height + EPSILON || (button && (button.x + button.width > width + EPSILON || button.y + button.height > height + EPSILON))) throw new RangeError("Composition placement is outside its canvas.");
    return [id, { image, label, ...(button ? { button } : {}) }];
  }));
  return { width, height, items };
}

/** Clamp finite, correctly shaped layout input; reject invalid shapes and canvas sizes. */
export function normalizeLayout(value: unknown): CanvasLayout | null {
  try { return readLayout(value, true); }
  catch { return null; }
}

/** Strict API parser: a malformed document is rejected as a whole, never partly shown. */
export function parseComposition(value: unknown): CompositionDocument | null {
  try {
    const source = record(value);
    fields(source, ["version", "sections"]);
    if (source.version !== 1) return null;
    const sections = record(source.sections);
    fields(sections, SECTIONS, []);
    return { version: 1, sections: Object.fromEntries(Object.entries(sections).map(([key, value]) => {
      const section = record(value);
      fields(section, ["desktop", "mobile"], []);
      return [key, Object.fromEntries(Object.entries(section).map(([viewport, layout]) => [viewport, readLayout(layout, false)]))];
    })) };
  } catch { return null; }
}
