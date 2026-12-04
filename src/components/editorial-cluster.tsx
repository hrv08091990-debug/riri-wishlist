"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { EditorialScene } from "@/lib/composition";
import type { WishItem } from "@/lib/wish-item";
import { imageLayoutIdentity } from "@/lib/image-identity";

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
    type Box = { x: number; y: number; w: number; h: number };
    const area = (box: Box) => box.w * box.h;
    const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const padded = (box: Box, padding: number): Box => ({ x: box.x - padding, y: box.y - padding, w: box.w + padding * 2, h: box.h + padding * 2 });
    const variant = Array.from(scene.key).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 3;

    function arrange() {
      if (!element || !cards.length) return;
      const sceneBounds = element.getBoundingClientRect();
      const pageBounds = (element.closest(".wishlist-shell") ?? element).getBoundingClientRect();
      const width = sceneBounds.width;
      const mobile = pageBounds.width < 481;
      const labelLeft = pageBounds.left + 8 - sceneBounds.left;
      const labelRight = pageBounds.right - 8 - sceneBounds.left;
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
      if (mobile && scene.layout !== "hero") {
        const mobilePictures: Box[] = [];
        const mobileLabels: Box[] = [];
        let cursor = 8;
        let height = 0;
        info.forEach((item, index) => {
          if (!item) return;
          const pictureOnRight = (index + (scene.mirror ? 1 : 0)) % 2 === 0;
          const edgeOffset = index % 3 === 1 ? 7 : 0;
          const picture: Box = {
            x: pictureOnRight ? Math.max(0, width - item.w - edgeOffset) : edgeOffset,
            y: cursor,
            w: item.w,
            h: item.h,
          };
          const wantedX = pictureOnRight ? picture.x - item.lw + 6 : picture.x + picture.w - 6;
          const copy: Box = {
            x: Math.min(Math.max(wantedX, labelLeft), labelRight - item.lw),
            y: cursor + Math.max(0, Math.min(20, (item.h - item.lh) * .22)),
            w: item.lw,
            h: item.lh,
          };
          while (
            mobileLabels.some(previous => overlap(padded(copy, 3), previous) > .5) ||
            mobilePictures.some(previous => overlap(copy, previous) > .5) ||
            mobileLabels.some(previous => overlap(picture, previous) > .5)
          ) {
            picture.y += 8;
            copy.y += 8;
          }
          item.card.style.setProperty("--image-x", (picture.x - item.pictureBase.x) + "px");
          item.card.style.setProperty("--image-y", (picture.y - item.pictureBase.y) + "px");
          item.card.style.setProperty("--label-x", (copy.x - item.labelBase.x) + "px");
          item.card.style.setProperty("--label-y", (copy.y - item.labelBase.y) + "px");
          mobilePictures.push(picture);
          mobileLabels.push(copy);
          const bottom = Math.max(picture.y + picture.h, copy.y + copy.h);
          cursor = bottom - 14;
          height = Math.max(height, bottom);
        });
        const nextHeight = Math.ceil(height + 6);
        if (Math.abs((Number.parseFloat(element.style.getPropertyValue("--scene-height")) || 0) - nextHeight) > .5) element.style.setProperty("--scene-height", nextHeight + "px");
        element.dataset.ready = "true";
        return;
      }
      const objects: Box[] = [];
      const labels: Box[] = [];

      function captionFor(box: Box, index: number, lw: number, lh: number, foreignObjects: Box[] = objects): { box: Box; cost: number } {
        const cx = box.x + box.w / 2;
        const anchors = [
          [cx - lw / 2, box.y + 6],
          [cx - lw / 2, box.y + box.h - lh - 6],
          [box.x - lw * .88, box.y + box.h * .08],
          [box.x + box.w - lw * .12, box.y + box.h - lh * .45],
          [cx - lw / 2, box.y - lh * .78],
          [cx - lw / 2, box.y + box.h - Math.min(32, lh * .2)],
          [box.x - lw * .82, box.y + box.h * .58],
          [box.x + box.w - lw * .18, box.y + box.h * .03],
          [box.x - lw * .3, box.y - lh * .72],
          [box.x + box.w - lw * .65, box.y + box.h - 28],
        ];
        const core: Box = { x: box.x + box.w * .2, y: box.y + box.h * .2, w: box.w * .6, h: box.h * .6 };
        let best: { box: Box; cost: number } | null = null;
        for (let anchor = 0; anchor < anchors.length; anchor++) {
          const point = anchors[(anchor + index + variant) % anchors.length];
          for (const offset of [0, -22, 24, -48, 52, 86, -82, 124]) {
            const candidate: Box = { x: Math.min(Math.max(point[0], labelLeft), labelRight - lw), y: point[1] + offset, w: lw, h: lh };
            if (labels.some(existing => overlap(padded(candidate, 4), existing) > .5)) continue;
            const foreignCoverage = foreignObjects.reduce((sum, foreign) => sum + overlap(candidate, foreign) / Math.min(area(candidate), area(foreign)), 0);
            if (foreignCoverage > .05) continue;
            const copyCenterX = candidate.x + lw / 2;
            const copyCenterY = candidate.y + Math.min(lh * .34, 48);
            const distanceTo = (picture: Box) => Math.hypot(Math.max(0, picture.x - copyCenterX, copyCenterX - picture.x - picture.w), Math.max(0, picture.y - copyCenterY, copyCenterY - picture.y - picture.h));
            const ownDistance = distanceTo(box);
            const nearestForeign = foreignObjects.reduce((nearest, foreign) => Math.min(nearest, distanceTo(foreign)), Infinity);
            const associationPenalty = Math.max(0, ownDistance + 8 - nearestForeign) * 32;
            const gapX = Math.max(0, box.x - candidate.x - lw, candidate.x - box.x - box.w);
            const gapY = Math.max(0, box.y - candidate.y - lh, candidate.y - box.y - box.h);
            const coreCoverage = overlap(candidate, core) / area(core);
            const cost = Math.hypot(gapX, gapY) * 4 + coreCoverage * 100 + foreignCoverage * 6000 + associationPenalty + anchor * .3 + Math.abs(offset) * .05;
            if (!best || cost < best.cost) best = { box: candidate, cost };
          }
        }
        const ownGap = (candidate: Box) => Math.hypot(
          Math.max(0, box.x - candidate.x - lw, candidate.x - box.x - box.w),
          Math.max(0, box.y - candidate.y - lh, candidate.y - box.y - box.h),
        );
        if (best && ownGap(best.box) <= 24) return best;
        let relaxed: { box: Box; cost: number } | null = null;
        const nearbyAnchors = [
          [cx - lw / 2, box.y + 6],
          [cx - lw / 2, box.y + box.h - lh - 6],
          [cx - lw / 2, box.y + (box.h - lh) / 2],
          [box.x + 6, box.y + 6],
          [box.x + box.w - lw - 6, box.y + 6],
          [box.x + 6, box.y + box.h - lh - 6],
          [box.x + box.w - lw - 6, box.y + box.h - lh - 6],
          ...anchors,
        ];
        for (let anchor = 0; anchor < nearbyAnchors.length; anchor++) {
          const point = nearbyAnchors[anchor];
          for (const offset of [0, -12, 12, -24, 24, -48, 48]) {
            const candidate: Box = { x: Math.min(Math.max(point[0], labelLeft), labelRight - lw), y: point[1] + offset, w: lw, h: lh };
            const gap = ownGap(candidate);
            if (gap > 24) continue;
            if (labels.some(existing => overlap(padded(candidate, 4), existing) > .5)) continue;
            const ownShare = overlap(candidate, box) / area(candidate);
            const foreignCoverage = foreignObjects.reduce((sum, foreign) => sum + overlap(candidate, foreign) / Math.min(area(candidate), area(foreign)), 0);
            const copyX = candidate.x + lw / 2;
            const copyY = candidate.y + Math.min(lh * .34, 48);
            const distanceTo = (picture: Box) => Math.hypot(Math.max(0, picture.x - copyX, copyX - picture.x - picture.w), Math.max(0, picture.y - copyY, copyY - picture.y - picture.h));
            const nearestForeign = foreignObjects.reduce((nearest, foreign) => Math.min(nearest, distanceTo(foreign)), Infinity);
            const association = Math.max(0, distanceTo(box) - nearestForeign) * 12;
            const cost = gap * 12 + (1 - ownShare) * 380 + foreignCoverage * 500 + association + anchor * .2 + Math.abs(offset) * .05;
            if (!relaxed || cost < relaxed.cost) relaxed = { box: candidate, cost };
          }
        }
        if (relaxed) return relaxed;
        if (best) return best;
        for (let distance = 0; distance <= 300; distance += 12) {
          for (const y of [box.y - lh + 16 - distance, box.y + box.h - 16 + distance]) {
            const candidate: Box = { x: Math.min(Math.max(cx - lw / 2, labelLeft), labelRight - lw), y, w: lw, h: lh };
            if (labels.some(existing => overlap(padded(candidate, 4), existing) > .5)) continue;
            if (foreignObjects.some(foreign => overlap(candidate, foreign) > .02 * Math.min(area(candidate), area(foreign)))) continue;
            return { box: candidate, cost: 850 + distance * 10 };
          }
        }
        const bottom = [...labels, ...foreignObjects].reduce((value, existing) => Math.max(value, existing.y + existing.h), box.y + box.h);
        return { box: { x: Math.min(Math.max(cx - lw / 2, labelLeft), labelRight - lw), y: bottom + 7, w: lw, h: lh }, cost: 4500 + Math.max(0, bottom - box.y - box.h) * 15 };
      }

      function touching(parent: Box, w: number, h: number, angle: number): Box {
        const radians = angle * Math.PI / 180;
        const ux = Math.cos(radians) * (scene.mirror ? -1 : 1);
        const uy = Math.sin(radians);
        const centerX = parent.x + parent.w / 2;
        const centerY = parent.y + parent.h / 2;
        const target = .18 * Math.min(area(parent), w * h);
        let low = 0;
        let high = Math.hypot(parent.w + w, parent.h + h);
        for (let step = 0; step < 32; step++) {
          const distance = (low + high) / 2;
          const candidate = { x: centerX + ux * distance - w / 2, y: centerY + uy * distance - h / 2, w, h };
          if (overlap(parent, candidate) > target) low = distance;
          else high = distance;
        }
        const distance = (low + high) / 2;
        return { x: centerX + ux * distance - w / 2, y: centerY + uy * distance - h / 2, w, h };
      }

      const parents = [[0, 0, 1, 2, 3], [0, 0, 2, 1, 3], [0, 1, 0, 2, 3]][variant];
      const angles = mobile ? [62, 126, 76, 112, 84] : [[24, 137, 72, 28, 125], [128, 25, 48, 88, 17], [42, 117, 129, 20, 73]][variant];
      info.forEach((item, index) => {
        if (!item) return;
        if (index === 0) {
          const box = { x: width * (scene.layout === "hero" ? .5 : scene.family === "jewels" ? .32 : .43 + variant * .06) - item.w / 2, y: 8, w: item.w, h: item.h };
          const caption = scene.layout === "hero"
            ? { box: { x: Math.min(Math.max(width * (scene.heroKind === "experience" ? .14 : .55) - item.lw / 2, labelLeft), labelRight - item.lw), y: box.y + box.h - (mobile ? 46 : 84), w: item.lw, h: item.lh }, cost: 0 }
            : captionFor(box, index, item.lw, item.lh);
          objects.push(box);
          labels.push(caption.box);
          return;
        }
        let best: { picture: Box; caption: Box; cost: number } | null = null;
        const preferredParent = Math.min(parents[index - 1] ?? index - 1, index - 1);
        const possibleParents = Array.from(new Set([preferredParent, index - 1, Math.max(0, index - 2), 0]));
        for (let rank = 0; rank < possibleParents.length; rank++) {
          const parentIndex = possibleParents[rank];
          for (const offset of [0, -18, 20, -40, 42, -70, 72, -110, 112, -156, 156]) {
            const angle = (angles[index - 1] ?? 76) + offset;
            const picture = touching(objects[parentIndex], item.w, item.h, angle);
            const caption = captionFor(picture, index, item.lw, item.lh);
            const overflow = Math.max(0, 4 - picture.x) + Math.max(0, picture.x + picture.w - width + 4);
            let crowded = 0;
            objects.forEach((existing, other) => {
              if (other === parentIndex) return;
              const ratio = overlap(picture, existing) / Math.min(area(picture), area(existing));
              crowded += Math.max(0, ratio - .29) ** 2;
            });
            const obscuredCopy = labels.reduce((sum, copy) => sum + overlap(picture, copy) / Math.min(area(picture), area(copy)), 0);
            const cloud = [...objects, ...labels, picture, caption.box];
            const left = Math.min(...cloud.map(box => box.x));
            const right = Math.max(...cloud.map(box => box.x + box.w));
            const top = Math.min(...cloud.map(box => box.y));
            const bottom = Math.max(...cloud.map(box => box.y + box.h));
            const cloudHeight = bottom - top;
            const occupiedArea = info.reduce((sum, entry) => sum + (entry ? entry.w * entry.h * .78 + entry.lw * entry.lh * .9 : 0), 0);
            const targetHeight = Math.max(item.h + item.lh * .45, occupiedArea / Math.max(1, width * .83));
            const heightCost = cloudHeight * 1.65 + Math.max(0, cloudHeight - targetHeight) * 5.5;
            const pictureCloud = [...objects, picture];
            const pictureLeft = Math.min(...pictureCloud.map(box => box.x));
            const pictureRight = Math.max(...pictureCloud.map(box => box.x + box.w));
            const widthCost = Math.max(0, width * .88 - (pictureRight - pictureLeft)) * 4.2;
            const centerCost = Math.abs((left + right) / 2 - width / 2) * .4;
            const cost = overflow * 9000 + crowded * 11000 + obscuredCopy * 120 + caption.cost * 1.1 + heightCost + widthCost + centerCost + Math.abs(offset) * .12 + rank * 9;
            if (!best || cost < best.cost) best = { picture, caption: caption.box, cost };
          }
        }
        if (best) {
          objects.push(best.picture);
          labels.push(best.caption);
        }
      });
      if (objects.length !== info.length) return;
      if (scene.layout !== "hero") {
        labels.length = 0;
        info.forEach((item, index) => {
          if (!item) return;
          const foreign = objects.filter((_, other) => other !== index);
          labels.push(captionFor(objects[index], index, item.lw, item.lh, foreign).box);
        });
      }
      const minimumY = Math.min(0, ...objects.map(box => box.y), ...labels.map(box => box.y));
      const lift = 6 - minimumY;
      let height = 0;
      info.forEach((item, index) => {
        if (!item) return;
        const picture = objects[index];
        const copy = labels[index];
        item.card.style.setProperty("--image-x", (picture.x - item.pictureBase.x) + "px");
        item.card.style.setProperty("--image-y", (picture.y + lift - item.pictureBase.y) + "px");
        item.card.style.setProperty("--label-x", (copy.x - item.labelBase.x) + "px");
        item.card.style.setProperty("--label-y", (copy.y + lift - item.labelBase.y) + "px");
        height = Math.max(height, picture.y + picture.h + lift, copy.y + copy.h + lift);
      });
      const nextHeight = Math.ceil(height + 6);
      if (Math.abs((Number.parseFloat(element.style.getPropertyValue("--scene-height")) || 0) - nextHeight) > .5) element.style.setProperty("--scene-height", nextHeight + "px");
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
