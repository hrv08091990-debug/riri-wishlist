"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";

export function ViewportLayer({ children, className = "" }: { children: ReactNode; className?: string }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className={`viewport-layer ${className}`}>{children}</div>,
    document.body,
  );
}
