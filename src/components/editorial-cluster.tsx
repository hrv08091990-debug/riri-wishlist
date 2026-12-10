"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { EditorialScene } from "@/lib/composition";
import type { WishItem } from "@/lib/wish-item";
import { imageLayoutIdentity } from "@/lib/image-identity";
import { packCompactGroups } from "@/lib/compact-composition";

export function EditorialCluster({ scene, children }: { scene: EditorialScene<WishItem>; children: ReactNode }) {
  const sceneRef = useRef<HTMLDivElement>(null);
  const itemKey = JSON.stringify(scene.items.map(item => [item.id, imageLayoutIdentity(item.imageUrl), item.imageStyle, item.imagePosition, item.imageCrop]));

  useEffect(() => {
    const element = sceneRef.current;
    if (!element) return;
    element.dataset.ready = "false";
    let frame = 0;
    let disposed = false;
    const cards = Array.from(element.querySelectorAll<HTMLElement>(":scope > .wish-card"));
    const objectOf = (card: HTMLElement) => card.querySelector<HTMLElement>(".wish-card__cutout, .wish-card__crop") ?? card.querySelector<HTMLElement>(".collage-visual");
    const variant = Array.from(scene.key).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 4;

    function arrange() {
      if (!element || !cards.length) return;
      const sceneBounds = element.getBoundingClientRect();
      const width = sceneBounds.width;
      cards.forEach((card, index) => {
        for (const name of ["--image-x", "--image-y", "--label-x", "--label-y"]) card.style.setProperty(name, "0px");
        card.style.removeProperty("--cluster-shift");
        card.style.removeProperty("--caption-clamp-shift");
        card.dataset.clusterEdge = "free";
        card.style.setProperty("--item-tilt", (([-7, 5, -3, 8, -6, 3][(index + variant) % 6]) * (scene.mirror ? -1 : 1)) + "deg");
        card.style.setProperty("--picture-layer", String(2 + index));
      });
      const info = cards.map(card => {
        const object = objectOf(card);
        const label = card.querySelector<HTMLElement>(".collage-label");
        if (!object || !label) return null;
        const picture = object.getBoundingClientRect();
        const copy = label.getBoundingClientRect();
        return {
          card, label,
          pictureBase: { x: picture.left - sceneBounds.left, y: picture.top - sceneBounds.top },
          labelBase: { x: copy.left - sceneBounds.left, y: copy.top - sceneBounds.top },
          w: picture.width, h: picture.height, lw: copy.width, lh: copy.height,
        };
      });
      if (info.some(item => !item || !item.w || !item.h)) return;
      const packed = packCompactGroups(width, info.map((item, index) => ({
        id: String(index), width: item!.w, height: item!.h, labelWidth: item!.lw,
        labelHeight: item!.lh, hero: scene.layout === "hero",
      })), variant);
      info.forEach((item, index) => {
        if (!item) return;
        const group = packed.items[String(index)];
        item.card.style.setProperty("--image-x", (group.image.x - item.pictureBase.x) + "px");
        item.card.style.setProperty("--image-y", (group.image.y - item.pictureBase.y) + "px");
        item.card.style.setProperty("--label-x", (group.label.x - item.labelBase.x) + "px");
        item.card.style.setProperty("--label-y", (group.label.y - item.labelBase.y) + "px");
      });
      if (Math.abs((Number.parseFloat(element.style.getPropertyValue("--scene-height")) || 0) - packed.height) > .5) element.style.setProperty("--scene-height", packed.height + "px");
      element.dataset.ready = "true";
    }

    function schedule() {
      if (disposed) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(arrange);
    }
    const observedSizes = new WeakMap<Element, { width: number; height: number }>();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const previous = observedSizes.get(entry.target);
        const next = { width: entry.contentRect.width, height: entry.contentRect.height };
        const widthChanged = !previous || Math.abs(previous.width - next.width) > .5;
        const heightChanged = entry.target !== element && (!previous || Math.abs(previous.height - next.height) > .5);
        observedSizes.set(entry.target, next);
        if (widthChanged || heightChanged) changed = true;
      }
      if (changed) schedule();
    });
    observer?.observe(element);
    cards.forEach(card => {
      const object = objectOf(card);
      const label = card.querySelector<HTMLElement>(".collage-label");
      if (object) observer?.observe(object);
      if (label) observer?.observe(label);
    });
    const imageSizes = new WeakMap<HTMLImageElement, { width: number; height: number }>();
    element.querySelectorAll("img").forEach(image => {
      if (image.complete && image.naturalWidth > 0) imageSizes.set(image, { width: image.naturalWidth, height: image.naturalHeight });
    });
    const onImageLoad = (event: Event) => {
      if (!(event.target instanceof HTMLImageElement)) return;
      const image = event.target;
      const previous = imageSizes.get(image);
      const next = { width: image.naturalWidth, height: image.naturalHeight };
      imageSizes.set(image, next);
      if (!previous || previous.width !== next.width || previous.height !== next.height) schedule();
    };
    element.addEventListener("load", onImageLoad, true);
    window.addEventListener("resize", schedule);
    void document.fonts.ready.then(schedule);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      element.removeEventListener("load", onImageLoad, true);
      window.removeEventListener("resize", schedule);
    };
  }, [itemKey, scene.key, scene.layout, scene.mirror, scene.heroKind]);

  return <div ref={sceneRef} className={"editorial-scene editorial-scene--v5" + (scene.layout === "hero" ? " editorial-scene--hero" : "")} data-ready="false" data-layout={scene.layout} data-family={scene.family} data-size={scene.items.length} data-hero={scene.heroKind} data-mirror={scene.mirror ? "true" : "false"} role="group" aria-label={scene.label}>
    <div className="cluster-doodles" aria-hidden="true"><svg className="cluster-doodles__stroke-a" viewBox="0 0 140 44"><path d="M4 35C23 5 78 3 114 20S133 40 122 31M16 40C43 14 95 14 130 29" /></svg><svg className="cluster-doodles__stroke-b" viewBox="0 0 140 44"><path d="M3 19C42 37 94 32 132 7M14 30C58 44 109 26 136 12" /></svg><svg className="cluster-doodles__star" viewBox="0 0 32 32"><path d="M16 2C16 12 12 16 2 16C12 16 16 20 16 30C16 20 20 16 30 16C20 16 16 12 16 2Z" /></svg></div>
    {children}
  </div>;
}
