export type CompositionSection = "beauty" | "inspiration" | "home";
export type ImagePlacement = { x: number; y: number; width: number; height: number; rotation: number; z: number };
export type LabelPlacement = { x: number; y: number; width: number; height: number; z: number };
/** Old saved compositions have no button and keep their combined caption placement. */
export type CanvasLayout = { width: number; height: number; items: Record<string, { image: ImagePlacement; label: LabelPlacement; button?: LabelPlacement }> };
export type CompositionDocument = { version: 1; sections: Partial<Record<CompositionSection, { desktop?: CanvasLayout; mobile?: CanvasLayout }>> };

export class CompositionValidationError extends Error {}
const EPSILON = 0.000001;
const SECTIONS: CompositionSection[] = ["beauty", "inspiration", "home"];

export function emptyComposition(): CompositionDocument { return { version: 1, sections: {} }; }

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new CompositionValidationError("Некорректная структура компоновки");
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: string[], required = allowed): void {
  if (Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw new CompositionValidationError("Неизвестные или отсутствующие поля компоновки");
}
function number(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) throw new CompositionValidationError("Некорректные координаты или размер компоновки");
  return value;
}
function zIndex(value: unknown): number {
  const z = number(value, 0, 1000);
  if (!Number.isInteger(z)) throw new CompositionValidationError("Порядок наложения должен быть целым числом");
  return z;
}
function validateLayout(value: unknown): CanvasLayout {
  const layout = object(value);
  fields(layout, ["width", "height", "items"]);
  const width = number(layout.width, 280, 2400), height = number(layout.height, 100, 40000);
  const entries = Object.entries(object(layout.items));
  if (entries.length > 300) throw new CompositionValidationError("В одной компоновке допускается до 300 желаний");
  const items = Object.fromEntries(entries.map(([id, value]) => {
    if (!/^[A-Za-z0-9_-]{1,100}$/u.test(id)) throw new CompositionValidationError("Некорректный идентификатор желания");
    const placement = object(value);
    fields(placement, ["image", "label", "button"], ["image", "label"]);
    const sourceImage = object(placement.image), sourceLabel = object(placement.label);
    const sourceButton = Object.hasOwn(placement, "button") ? object(placement.button) : null;
    fields(sourceImage, ["x", "y", "width", "height", "rotation", "z"]);
    fields(sourceLabel, ["x", "y", "width", "height", "z"]);
    if (sourceButton) fields(sourceButton, ["x", "y", "width", "height", "z"]);
    const image: ImagePlacement = {
      x: number(sourceImage.x, 0, width), y: number(sourceImage.y, 0, height),
      width: number(sourceImage.width, 16, 2400), height: number(sourceImage.height, 16, 2400),
      rotation: number(sourceImage.rotation, -180, 180), z: zIndex(sourceImage.z),
    };
    const radians = image.rotation * Math.PI / 180;
    const halfWidth = (Math.abs(Math.cos(radians)) * image.width + Math.abs(Math.sin(radians)) * image.height) / 2;
    const halfHeight = (Math.abs(Math.sin(radians)) * image.width + Math.abs(Math.cos(radians)) * image.height) / 2;
    if (image.x - halfWidth < -EPSILON || image.y - halfHeight < -EPSILON || image.x + halfWidth > width + EPSILON || image.y + halfHeight > height + EPSILON) throw new CompositionValidationError("Изображение с учётом поворота выходит за границы холста");
    const label: LabelPlacement = {
      x: number(sourceLabel.x, 0, width), y: number(sourceLabel.y, 0, height),
      width: number(sourceLabel.width, 50, 1200), height: number(sourceLabel.height, 16, 2400), z: zIndex(sourceLabel.z),
    };
    if (label.x + label.width > width + EPSILON || label.y + label.height > height + EPSILON) throw new CompositionValidationError("Подпись выходит за границы холста");
    const button: LabelPlacement | undefined = sourceButton ? {
      x: number(sourceButton.x, 0, width), y: number(sourceButton.y, 0, height),
      width: number(sourceButton.width, 50, 1200), height: number(sourceButton.height, 16, 2400), z: zIndex(sourceButton.z),
    } : undefined;
    if (button && (button.x + button.width > width + EPSILON || button.y + button.height > height + EPSILON)) throw new CompositionValidationError("Кнопка выходит за границы холста");
    return [id, { image, label, ...(button ? { button } : {}) }];
  }));
  return { width, height, items };
}

export function validateComposition(value: unknown): CompositionDocument {
  const document = object(value);
  fields(document, ["version", "sections"]);
  if (document.version !== 1) throw new CompositionValidationError("Версия компоновки не поддерживается");
  const sections = object(document.sections);
  fields(sections, SECTIONS, []);
  const result = Object.fromEntries(Object.entries(sections).map(([key, value]) => {
    const section = object(value);
    fields(section, ["desktop", "mobile"], []);
    return [key, Object.fromEntries(Object.entries(section).map(([view, layout]) => [view, validateLayout(layout)]))];
  }));
  return { version: 1, sections: result };
}
