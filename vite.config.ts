import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";
import { readFile, realpath } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { validateComposition, type CompositionDocument } from "./supabase/functions/wishlist-api/_shared/composition";

const privateRoot = fileURLToPath(new URL("../private/", import.meta.url));
const privatePreview: Plugin = {
  name: "loopback-private-design-preview",
  apply: "serve",
  configureServer(server) {
    let previewComposition: { revision: string | null; composition: CompositionDocument } = { revision: null, composition: { version: 1, sections: {} } };
    server.middlewares.use(async (request, response, next) => {
      let pathname: string;
      try { pathname = new URL(request.url || "/", "http://localhost").pathname; }
      catch { next(); return; }
      if (!pathname.startsWith("/__private-preview__/")) { next(); return; }
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      const fail = (status: number, message: string) => {
        response.statusCode = status;
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.end(JSON.stringify({ error: message }));
      };
      if (request.headers["sec-fetch-site"] === "cross-site") { fail(403, "Локальный просмотр доступен только на этом устройстве."); return; }
      const compositionWrite = pathname === "/__private-preview__/api/owner/composition" && request.method === "POST";
      if (!["GET", "HEAD"].includes(request.method || "GET") && !compositionWrite) { fail(403, "Это локальный просмотр оформления"); return; }
      if (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`) { fail(403, "Локальный просмотр доступен только на этом устройстве."); return; }
      try {
        if (pathname === "/__private-preview__/api/owner/composition") {
          if (compositionWrite) {
            let raw = "";
            for await (const chunk of request) {
              raw += chunk.toString();
              if (Buffer.byteLength(raw) > 262144) { fail(413, "Слишком большой запрос"); return; }
            }
            let next;
            try { next = JSON.parse(raw); next.composition = validateComposition(next.composition); }
            catch { fail(400, "Некорректная компоновка"); return; }
            if (next.revision !== previewComposition.revision) { fail(409, "Компоновка изменена в другом окне"); return; }
            previewComposition = { revision: randomUUID(), composition: next.composition };
          }
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.end(request.method === "HEAD" ? undefined : JSON.stringify(previewComposition));
          return;
        }
        if (pathname === "/__private-preview__/api/items" || pathname === "/__private-preview__/api/owner/items") {
          const bytes = await readFile(path.join(privateRoot, "preview-items.json"));
          const payload = JSON.parse(bytes.toString("utf8"));
          payload.composition = previewComposition.composition;
          if (pathname.includes("/owner/")) payload.items = payload.items.map((item: Record<string, unknown>) => {
            const clean = { ...item }; delete clean.availability; delete clean.reservationState; delete clean.isMine; return clean;
          });
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.end(request.method === "HEAD" ? undefined : JSON.stringify(payload));
          return;
        }
        if (pathname.startsWith("/__private-preview__/assets/")) {
          let filename: string;
          try { filename = decodeURIComponent(pathname.slice("/__private-preview__/assets/".length)); }
          catch { fail(400, "Некорректный адрес изображения."); return; }
          if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:png|webp|jpe?g)$/i.test(filename) || filename.includes("..")) { fail(403, "Недоступный адрес изображения."); return; }
          const base = await realpath(path.join(privateRoot, "assets"));
          const resolved = await realpath(path.join(base, filename));
          if (path.dirname(resolved) !== base) { fail(403, "Недоступный адрес изображения."); return; }
          const bytes = await readFile(resolved);
          response.setHeader("Content-Type", filename.toLowerCase().endsWith(".png") ? "image/png" : filename.toLowerCase().endsWith(".webp") ? "image/webp" : "image/jpeg");
          response.end(request.method === "HEAD" ? undefined : bytes);
          return;
        }
        fail(404, "Это локальный просмотр оформления");
      } catch { fail(404, "Приватные материалы просмотра ещё не подготовлены."); }
    });
  },
};

export default defineConfig(({ mode }) => {
  const values = loadEnv(mode, process.cwd(), "VITE_");
  const key = values.VITE_SUPABASE_PUBLISHABLE_KEY ?? "";
  let privileged = key.startsWith("sb_secret_");
  try { privileged ||= JSON.parse(Buffer.from(key.split(".")[1] ?? "", "base64url").toString()).role === "service_role"; }
  catch { /* Publishable keys need not be JWTs. */ }
  if (privileged) throw new Error("Privileged Supabase keys must never be embedded in the browser build.");
  return {
    base: "./",
    plugins: [react(), privatePreview],
    resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
    server: { host: "127.0.0.1" },
    build: { sourcemap: false },
  };
});
