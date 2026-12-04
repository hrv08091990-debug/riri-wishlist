import { useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { WishlistApp } from "@/components/wishlist-app";
import { StudioApp } from "@/components/studio-app";
import { OwnerLogin } from "@/components/owner-login";
import { CompositionEditor } from "@/components/composition-editor";
import { CancelReservation } from "@/components/cancel-reservation";
import { apiFetch, signOutOwner } from "@/lib/api";
import { configurationError, supabase } from "@/lib/supabase";
import { isPrivatePreview } from "@/lib/assets";

function currentRoute(): string {
  if (new URLSearchParams(location.search).get("studio") === "1") return "/studio";
  return location.hash.startsWith("#/") ? location.hash.slice(1) : "/";
}
function StateScreen({ title, children }: { title: string; children: ReactNode }) {
  return <main className="gate"><section className="gate__panel"><p className="eyebrow">личная коллекция</p><h1>{title}</h1>{children}</section></main>;
}
function StudioRoute({ session, onSignOut, composition = false }: { session: Session | null; onSignOut: () => void; composition?: boolean }) {
  const [owner, setOwner] = useState<{ email: string; displayName?: string } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "forbidden" | "error">("loading");
  useEffect(() => {
    if (!session) return;
    let active = true;
    void apiFetch("/api/owner/session").then(async response => {
      const body = await response.json().catch(() => ({})) as { owner?: { email: string; displayName?: string } };
      if (!active) return;
      if (response.ok && body.owner) { setOwner(body.owner); setStatus("ready"); }
      else setStatus(response.status === 401 || response.status === 403 ? "forbidden" : "error");
    }).catch(() => { if (active) setStatus("error"); });
    return () => { active = false; };
  }, [session?.user.id]);
  if (!session) return <OwnerLogin />;
  if (status === "loading") return <StateScreen title="Studio"><p>Проверяю доступ…</p></StateScreen>;
  if (status === "error") return <StateScreen title="Studio"><p role="alert">Не удалось проверить доступ. Обновите страницу.</p><a href="#/">К коллекции</a></StateScreen>;
  if (status === "forbidden" || !owner) return <main className="studio-forbidden"><h1>Это закрытая часть коллекции</h1><p>Права владелицы для этого аккаунта не найдены.</p><a href="#/studio" onClick={event => { event.preventDefault(); onSignOut(); }}>Выйти и сменить аккаунт</a><a href="#/">К коллекции</a></main>;
  return composition ? <CompositionEditor /> : <StudioApp ownerLabel={owner.displayName || owner.email} signOutPath="#/studio" onSignOut={onSignOut} />;
}
export function App() {
  const preview = isPrivatePreview();
  const [route, setRoute] = useState(currentRoute);
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(preview);
  const [error, setError] = useState("");
  useEffect(() => {
    let acceptedUrl = location.href;
    const changed = () => {
      if (location.href === acceptedUrl) return;
      if (!window.dispatchEvent(new Event("wishlist:before-route-change", { cancelable: true }))) {
        history.pushState(null, "", acceptedUrl);
        return;
      }
      acceptedUrl = location.href;
      setRoute(currentRoute());
    };
    addEventListener("hashchange", changed); addEventListener("popstate", changed);
    return () => { removeEventListener("hashchange", changed); removeEventListener("popstate", changed); };
  }, []);
  useEffect(() => {
    if (preview || !supabase) { setReady(true); return; }
    let active = true;
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, next) => { if (active) setSession(next); });
    void supabase.auth.getSession().then(({ data, error: authError }) => {
      if (!active) return;
      if (authError) setError("Ссылка входа недействительна или срок её действия истёк. Запросите новую ссылку в Studio.");
      setSession(data.session); setReady(true);
      const callback = new URL(location.href);
      if (callback.searchParams.get("studio") === "1") {
        callback.searchParams.delete("studio"); callback.hash = "#/studio";
        history.replaceState(null, "", callback.toString()); setRoute("/studio");
      }
    }).catch(() => { if (active) { setReady(true); setError("Не удалось подготовить вход. Обновите страницу."); } });
    return () => { active = false; subscription.subscription.unsubscribe(); };
  }, [preview]);
  const signOut = () => { void signOutOwner().catch(e => setError(e instanceof Error ? e.message : "Не удалось выйти из Studio.")); };
  let content;
  if (configurationError && !preview) content = <StateScreen title="Подключение"><p role="alert">{configurationError}</p></StateScreen>;
  else if (!ready) content = <StateScreen title="Коллекция"><p>Подготавливаю вход…</p></StateScreen>;
  else if (route === "/compose" && preview) content = <CompositionEditor />;
  else if (route === "/studio" || route === "/compose") content = <StudioRoute key={(session?.user.id || "signed-out") + route} session={session} onSignOut={signOut} composition={route === "/compose"} />;
  else if (route.startsWith("/cancel/")) content = <CancelReservation key={route} token={route.slice(8)} />;
  else if (route === "/") content = <WishlistApp key={session?.user.id || "guest"} />;
  else content = <StateScreen title="Коллекция"><p>Эта страница не найдена.</p><a href="#/">Вернуться к коллекции</a></StateScreen>;
  return <><div className="site-frame">{content}</div>{error && <div className="toast" role="alert">{error}<button type="button" onClick={() => setError("")} aria-label="Закрыть">×</button></div>}</>;
}
