import { useState } from "react";
import { apiFetch } from "@/lib/api";

export function CancelReservation({ token }: { token: string }) {
  const valid = /^[A-Za-z0-9_-]{20,200}$/.test(token);
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [message, setMessage] = useState(valid ? "" : "Ссылка отмены некорректна. Проверьте, что она скопирована полностью.");
  async function cancelReservation() {
    setState("busy"); setMessage("");
    try {
      const response = await apiFetch("/api/reservations", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const body = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok) throw new Error(body.message || body.error || "Не удалось снять бронь");
      setState("done"); setMessage("Бронь снята. Желание снова доступно другим гостям.");
    } catch (error) { setState("error"); setMessage(error instanceof Error ? error.message : "Не удалось снять бронь"); }
  }
  return <main className="cancel-page"><div className="cancel-page__ring" aria-hidden="true" /><section><p className="eyebrow">управление бронью</p><h1>{state === "done" ? "Готово" : "Снять бронь?"}</h1>{state === "done" ? <><p>{message}</p><a href="#/">Вернуться к коллекции</a></> : <><p>После подтверждения желание снова станет свободным. Простое открытие этой ссылки ничего не меняет.</p>{message && <p className="form-error" role="alert">{message}</p>}<div><a className="button-quiet" href="#/">Оставить бронь</a><button type="button" disabled={state === "busy" || !valid} onClick={() => void cancelReservation()}>{state === "busy" ? "Снимаю…" : "Да, снять бронь"}</button></div></>}</section></main>;
}
