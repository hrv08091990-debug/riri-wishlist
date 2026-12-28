"use client";

import { useEffect, useRef, useState, type CSSProperties, type JSX } from "react";
import { apiFetch } from "@/lib/api";
import type { WishItem, ImageCrop, ReservationState } from "@/lib/wish-item";
import type { CanvasItemLayout } from "@/lib/free-composition";
import { sharedWildberriesBasketUrl } from "@/lib/shared-basket";
import type { ConfirmedReservationAction } from "@/lib/confirmed-reservation";
import { GiftButton } from "./gift-button";
export type { WishItem } from "@/lib/wish-item";

type ApiError = { error?: string; message?: string };

function stateOf(item: WishItem): ReservationState {
  return item.availability?.state ?? item.reservationState ?? "available";
}

function isMine(item: WishItem): boolean {
  return item.availability?.isMine ?? item.isMine ?? false;
}

function validImageCrop(crop: ImageCrop | null | undefined): ImageCrop | null {
  if (!crop || ![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite)) return null;
  if (crop.x < 0 || crop.y < 0 || crop.width <= 0 || crop.height <= 0 || crop.x + crop.width > 1.001 || crop.y + crop.height > 1.001) return null;
  return crop;
}

function safeExternalUrl(value: string): string {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : "#";
  } catch {
    return "#";
  }
}

async function readJson<T>(response: Response): Promise<T & ApiError> {
  try {
    return (await response.json()) as T & ApiError;
  } catch {
    return {} as T & ApiError;
  }
}


export type WishCardProps = { item: WishItem; index: number; slot: number; ownerPrivacy: boolean; onReserve: () => void; onConfirmed: (itemId: string, action: ConfirmedReservationAction) => void; onChanged: () => Promise<void>; onNotice: (message: string) => void; editor?: boolean; placement?: CanvasItemLayout; hero?: boolean };

export function WishCard({ item, index, slot, ownerPrivacy, onReserve, onConfirmed, onChanged, onNotice, editor = false, placement, hero = false }: WishCardProps) {
  const [busy, setBusy] = useState(false);
  const [sourceAspect, setSourceAspect] = useState(1);
  const privateView = ownerPrivacy || editor;
  const state = privateView ? "available" : stateOf(item);
  const mine = privateView ? false : isMine(item);
  const mineStatus = item.availability?.mineStatus ?? (mine && state === "purchased" ? "purchased" : "reserved");
  const closed = !privateView && (state === "reserved" || state === "purchased");
  const treatment = item.imageStyle === "cutout" || (!item.imageStyle && /cutout|transparent/i.test(item.imageUrl ?? "")) ? "cutout" : "organic";
  const imageZoom = 1;
  const imageCrop = validImageCrop(item.imageCrop);
  const basketBuyUrl = sharedWildberriesBasketUrl(item.sourceUrl);
  // Start all images without scrolling. Give the first cards in each rubric priority.
  const imagePriority = index < 3 ? "high" : "low";
  const imageProps = { src: item.imageUrl ?? undefined, alt: item.title, fetchPriority: imagePriority } as const;
  const cropStyle = imageCrop ? { "--cutout-aspect": imageCrop.width / imageCrop.height * sourceAspect } as CSSProperties : undefined;
  const imagePlacement: CSSProperties | undefined = placement ? { position: "absolute", left: placement.image.x, top: placement.image.y, width: placement.image.width, height: placement.image.height, transform: `translate(-50%, -50%) rotate(${placement.image.rotation}deg)`, transformOrigin: "50% 50%", zIndex: placement.image.z, "--free-image-height": `${placement.image.height}px` } as CSSProperties : undefined;
  const separateControls = Boolean(placement?.button);
  const labelPlacement: CSSProperties | undefined = placement && !separateControls ? { position: "absolute", left: placement.label.x, top: placement.label.y, width: placement.label.width, minHeight: placement.label.height, transform: "none", zIndex: placement.label.z } : undefined;
  const textPlacement: CSSProperties | undefined = placement?.button ? { position: "absolute", left: placement.label.x, top: placement.label.y, width: placement.label.width, minHeight: placement.label.height, transform: "none", zIndex: placement.label.z } : undefined;
  const buttonPlacement: CSSProperties | undefined = placement?.button ? { position: "absolute", left: placement.button.x, top: placement.button.y, width: placement.button.width, minHeight: placement.button.height, transform: "none", zIndex: placement.button.z } : undefined;
  async function reservationAction(action: "purchased" | "cancel") {
    setBusy(true);
    try {
      const response = await apiFetch("/api/reservations", { method: action === "cancel" ? "DELETE" : "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "cancel" ? { itemId: item.id } : { itemId: item.id, action: "purchased" }) });
      const payload = await readJson<Record<string, never>>(response);
      if (!response.ok) throw new Error(payload.message || payload.error || "Не удалось изменить бронь");
      onConfirmed(item.id, action);
      onNotice(action === "cancel" ? "Ваша бронь снята." : "Отмечено как купленное. Спасибо!");
      void Promise.resolve().then(onChanged).catch(() => onNotice("Статус изменён, но обновить список не удалось. Попробуйте позже."));
    } catch (error) { onNotice(error instanceof Error ? error.message : "Не удалось изменить бронь"); }
    finally { setBusy(false); }
  }
  const controls = editor ? <GiftButton tabIndex={-1} aria-hidden="true" sparkle={index % 3 === 0}>Это подарю я</GiftButton>
    : ownerPrivacy ? <GiftButton onClick={() => onNotice("Эта кнопка показана для просмотра оформления. Бронировать подарки могут гости; их выбор от вас скрыт.")} sparkle={index % 3 === 0}>Это подарю я</GiftButton>
    : mine ? <div className="mine-actions">{mineStatus === "reserved" ? <button type="button" disabled={busy} onClick={() => void reservationAction("purchased")}>Уже куплено</button> : <span className="wish-card__unavailable">вы уже отметили купленным</span>}<button type="button" className="button-quiet" disabled={busy} onClick={() => void reservationAction("cancel")}>Снять мою бронь</button></div>
    : item.availabilityPending ? <span className="wish-card__unavailable">Бронь снята · наличие уточняется</span>
    : state === "available" || state === "partial" ? <GiftButton onClick={onReserve} sparkle={index % 3 === 0}>Это подарю я</GiftButton>
    : <span className="wish-card__unavailable">это желание уже выбрали</span>;
  return <article className={"wish-card collage-piece wish-card--" + treatment + (closed ? " wish-card--dimmed" : "") + (mine ? " wish-card--mine" : "") + (placement ? " wish-card--free" : "") + (separateControls ? " wish-card--split" : "")} data-state={state} data-composition={index % 7} data-slot={slot} data-item-id={item.id} data-hero={hero ? "true" : undefined}>
    <a className="wish-card__visual collage-visual" style={imagePlacement} data-composition-part="image" data-item-id={item.id} data-testid={"composition-image-" + item.id} href={editor ? undefined : safeExternalUrl(item.sourceUrl)} target={editor ? undefined : "_blank"} rel="noreferrer noopener" referrerPolicy="no-referrer" tabIndex={editor ? 0 : undefined} role={editor ? "button" : undefined} aria-label={(editor ? "Выбрать изображение: " : "Открыть источник: ") + item.title}>
      <span className="wish-card__image-bed" aria-hidden="true" />
      <svg className="wish-card__flow-lines" viewBox="0 0 300 260" preserveAspectRatio="none" aria-hidden="true">
        <path d="M-8 157C9 199 58 230 114 236S232 223 274 176S315 99 278 60S164 6 99 33S16 104 25 153" />
        <path d="M-1 178C48 239 138 250 210 219S308 136 292 88" />
      </svg>
      {!item.imageUrl ? <div className="wish-card__fallback" aria-hidden="true"><span>✧</span></div>
        : treatment !== "cutout" ? <span className="wish-card__crop">
          <CardImage key={item.imageUrl} {...imageProps} style={{ objectPosition: item.imagePosition || "50% 50%", transform: "scale(" + imageZoom + ")" }} />
        </span> : imageCrop ? <span className="wish-card__cutout" style={cropStyle}>
          <CardImage key={item.imageUrl} {...imageProps} style={{ width: `${100 / imageCrop.width}%`, height: `${100 / imageCrop.height}%`, left: `${-100 * imageCrop.x / imageCrop.width}%`, top: `${-100 * imageCrop.y / imageCrop.height}%` }} onLoad={event => {
            const image = event.currentTarget;
            if (image.naturalHeight > 0) setSourceAspect(image.naturalWidth / image.naturalHeight);
          }} />
        </span> : <CardImage key={item.imageUrl} {...imageProps} />}
      <span className="wish-card__shade" aria-hidden="true" />
      {closed && <p className="wish-card__state">{item.availabilityPending ? mine ? "Вы отметили покупку" : "Бронь снята · наличие уточняется" : state === "purchased" ? "Уже куплено" : "Уже выбрано"}</p>}
    </a>
    <div className="collage-label" style={labelPlacement}>
      <div className="wish-card__caption" style={textPlacement} data-composition-part="label" data-item-id={item.id} data-testid={"composition-label-" + item.id} tabIndex={editor ? 0 : undefined} role={editor ? "button" : undefined} aria-label={editor ? "Выбрать текст: " + item.title : undefined}><h3><a href={editor ? undefined : safeExternalUrl(item.sourceUrl)} target={editor ? undefined : "_blank"} rel="noreferrer noopener" tabIndex={editor ? -1 : undefined}>{item.title}</a></h3></div>
      <div className="wish-card__actions" style={buttonPlacement} data-composition-part="button" data-item-id={item.id} data-testid={"composition-button-" + item.id} tabIndex={editor ? 0 : undefined} role={editor ? "button" : undefined} aria-label={editor ? "Выбрать кнопку: " + item.title : undefined}>
        {controls}
        {basketBuyUrl && <a className="wish-card__buy" href={editor ? undefined : basketBuyUrl} target={editor ? undefined : "_blank"} rel="noreferrer noopener" referrerPolicy="no-referrer" tabIndex={editor ? -1 : undefined} aria-hidden={editor ? true : undefined}>Купить</a>}
      </div>
    </div>
  </article>;
}

/** Repeat a failed image read independently of the catalogue, never a write. */
function CardImage(props: JSX.IntrinsicElements["img"]) {
  const [attempt, setAttempt] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function retry() {
    if (attempt >= 2) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAttempt(attempt + 1), attempt ? 2500 : 500);
  }
  return <img key={attempt} {...props} loading="eager" decoding="async" referrerPolicy="no-referrer" onError={retry} />;
}
