"use client";

import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";

type Point = readonly [number, number];
type Star = { left: number; top: number; size: number; rotation: number };

// Periodic tangents make every cubic join, including the closing seam, smooth.
function closedContour(points: readonly Point[]): string {
  const count = points.length;
  const coordinate = (value: number) => Number(value.toFixed(2));
  const pair = (point: Point) => `${coordinate(point[0])} ${coordinate(point[1])}`;
  let path = `M${pair(points[0])}`;
  for (let index = 0; index < count; index += 1) {
    const previous = points[(index + count - 1) % count];
    const current = points[index];
    const next = points[(index + 1) % count];
    const following = points[(index + 2) % count];
    const first: Point = [current[0] + (next[0] - previous[0]) / 6, current[1] + (next[1] - previous[1]) / 6];
    const second: Point = [next[0] - (following[0] - current[0]) / 6, next[1] - (following[1] - current[1]) / 6];
    path += `C${pair(first)} ${pair(second)} ${pair(next)}`;
  }
  return `${path}Z`;
}

const contours = [
  {
    outer: [[8, 44], [31, 22], [106, 11], [186, 21], [221, 42], [194, 60], [117, 70], [36, 61]],
    inner: [[12, 34], [49, 16], [123, 19], [195, 34], [217, 52], [178, 65], [102, 61], [32, 50]],
    stars: [{ left: 77, top: 3, size: 8.5, rotation: 8 }],
  },
  {
    outer: [[10, 38], [42, 17], [122, 12], [198, 25], [222, 47], [181, 66], [104, 66], [31, 55]],
    inner: [[9, 49], [35, 28], [101, 18], [178, 21], [220, 36], [200, 55], [131, 65], [51, 67]],
    stars: [],
  },
  {
    outer: [[11, 48], [25, 28], [92, 14], [175, 16], [218, 35], [201, 58], [139, 70], [54, 65]],
    inner: [[14, 32], [56, 14], [132, 18], [201, 33], [220, 51], [179, 64], [101, 60], [31, 47]],
    stars: [{ left: 80, top: 1, size: 6.5, rotation: -12 }, { left: 89, top: 28, size: 4.5, rotation: 14 }],
  },
  {
    outer: [[8, 42], [41, 19], [109, 9], [186, 19], [221, 39], [195, 62], [127, 69], [44, 61]],
    inner: [[13, 51], [29, 31], [95, 20], [172, 16], [218, 30], [209, 51], [146, 62], [62, 66]],
    stars: [{ left: 10, top: 50, size: 8, rotation: -8 }],
  },
  {
    outer: [[10, 34], [49, 15], [128, 14], [195, 26], [220, 49], [181, 66], [103, 64], [30, 52]],
    inner: [[12, 47], [35, 25], [110, 15], [188, 17], [221, 34], [202, 57], [134, 69], [54, 61]],
    stars: [{ left: 10, top: 12, size: 6, rotation: 9 }, { left: 18, top: -1, size: 4.5, rotation: -15 }],
  },
  {
    outer: [[9, 44], [31, 23], [99, 11], [180, 17], [221, 36], [207, 57], [136, 69], [48, 64]],
    inner: [[11, 32], [56, 16], [136, 22], [202, 38], [217, 54], [174, 65], [97, 59], [29, 47]],
    stars: [],
  },
] satisfies Array<{ outer: Point[]; inner: Point[]; stars: Star[] }>;

const variants = contours.map(({ outer, inner, stars }) => ({
  outer: closedContour(outer), inner: closedContour(inner), stars,
}));
const fallbackStars: Star[] = [
  { left: 78, top: 1, size: 6.5, rotation: -8 },
  { left: 87, top: 24, size: 4.5, rotation: 12 },
];

function idHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

type GiftButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode;
  sparkle?: boolean;
  variant?: number;
};

export function GiftButton({ children, type = "button", sparkle, variant, className, ...buttonProps }: GiftButtonProps) {
  const id = useId();
  const index = typeof variant === "number" && Number.isFinite(variant)
    ? ((Math.trunc(variant) % variants.length) + variants.length) % variants.length
    : idHash(id) % variants.length;
  const selected = variants[index];
  const stars = sparkle === false ? [] : sparkle === true && selected.stars.length === 0 ? fallbackStars : selected.stars;
  return <button
    {...buttonProps}
    className={["gift-button gift-button--v3", stars.length > 0 && "gift-button--sparkle", className].filter(Boolean).join(" ")}
    type={type}
    data-gift-variant={index}
  >
    <svg className="gift-button__lines" viewBox="0 0 230 80" preserveAspectRatio="none" aria-hidden="true">
      <path className="gift-button__outer" d={selected.outer} />
      <path className="gift-button__inner" d={selected.inner} />
    </svg>
    <span className="gift-button__label">{children}</span>
    {stars.map((star, starIndex) => <svg
      key={starIndex}
      className="gift-button__sparkle"
      viewBox="0 0 32 32"
      aria-hidden="true"
      style={{ left: `${star.left}%`, top: `${star.top}%`, right: "auto", width: `${star.size}%`, height: "auto", aspectRatio: "1", transform: `rotate(${star.rotation}deg)` }}
    ><path d="M16 1C16 11 11 16 1 16C11 16 16 21 16 31C16 21 21 16 31 16C21 16 16 11 16 1Z" /></svg>)}
  </button>;
}
