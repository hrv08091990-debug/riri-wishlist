import { useEffect, useState, type ReactNode } from "react";
import { WishlistApp } from "@/components/wishlist-app";
import { StudioApp } from "@/components/studio-app";
import { OwnerLogin } from "@/components/owner-login";
import { CompositionEditor } from "@/components/composition-editor";
import { CancelReservation } from "@/components/cancel-reservation";
import { apiFetch, signOutOwner } from "@/lib/api";
import { configurationError } from "@/lib/supabase";
import { getOwnerAuth, invalidateOwnerSession, subscribeOwnerAuth, type OwnerAuthState } from "@/lib/owner-session";
import { isPrivatePreview } from "@/lib/assets";

function currentRoute(): string {
  if (new URLSearchParams(location.search).get("studio") === "1") return "/studio";
  return location.hash.startsWith("#/") ? location.hash.slice(1) : "/";
}
function initialRoute(): string {
  const url = new URL(location.href);
  // Retire old email callback URLs without reading or retaining their credentials.
  if (url.searchParams.get("studio") === "1" || /^#(?:access_token|error|refresh_token)=/.test(url.hash)) {
    url.searchParams.delete("studio"); url.searchParams.delete("code"); url.hash = "#/studio";
    history.replaceState(null, "", url.toString());
  }
  return currentRoute();
}
function StateScreen({ title, children }: { title: string; children: ReactNode }) {
  return <main className="gate"><section className="gate__panel"><p className="eyebrow">личная коллекция</p><h1>{title}</h1>{children}</section></main>;
}
function StudioRoute({ auth, onSignOut, composition = false }: { auth: OwnerAuthState; onSignOut: () => void; composition?: boolean }) {
  const token = auth.status === "authenticated" ? auth.token : null;
  const [validation, setValidation] = useState<{ token: string | null; status: "loading" | "ready" | "forbidden" | "error"; owner?: { displayName: string } }>({ token: null, status: "loading" });
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    setValidation({ token, status: "loading" });
    void apiFetch("/api/owner/session", { signal: controller.signal }).then(async response => {
      const body = await response.json().catch(() => ({})) as { owner?: { displayName?: string } };
      if (controller.signal.aborted) return;
      if (response.ok && typeof body.owner?.displayName === "string") setValidation({ token, status: "ready", owner: { displayName: body.owner.displayName } });
      else if (response.status === 401 || response.status === 403) { invalidateOwnerSession(token); setValidation({ token, status: "forbidden" }); }
      else setValidation({ token, status: "error" });
    }).catch(() => { if (!controller.signal.aborted) setValidation({ token, status: "error" }); });
    return () => controller.abort();
  }, [token]);
  if (!token) return <OwnerLogin locked={auth.status === "locked"} onSignOut={onSignOut} />;
  if (validation.token !== token || validation.status === "loading") return <StateScreen title="Studio"><p>Проверяю доступ…</p></StateScreen>;
  if (validation.status === "error") return <StateScreen title="Studio"><p role="alert">Не удалось проверить доступ. Обновите страницу.</p><a href="#/">К коллекции</a></StateScreen>;
  if (validation.status === "forbidden" || !validation.owner) return <OwnerLogin locked onSignOut={onSignOut} />;
  return composition ? <CompositionEditor /> : <StudioApp ownerLabel={validation.owner.displayName} signOutPath="#/studio" onSignOut={onSignOut} />;
}
export function App() {
  const preview = isPrivatePreview();
  const [route, setRoute] = useState(initialRoute);
  const [ownerAuth, setOwnerAuth] = useState<OwnerAuthState>(getOwnerAuth);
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
    const unsubscribe = subscribeOwnerAuth(setOwnerAuth);
    setOwnerAuth(getOwnerAuth());
    return unsubscribe;
  }, []);
  const signOut = () => { void signOutOwner().catch(e => setError(e instanceof Error ? e.message : "Не удалось выйти из Studio.")); };
  const openGuestEntry = () => { void signOutOwner("#/").catch(e => setError(e instanceof Error ? e.message : "Не удалось открыть гостевой вход.")); };
  let content;
  if (configurationError && !preview) content = <StateScreen title="Подключение"><p role="alert">{configurationError}</p></StateScreen>;
  else if (route === "/compose" && preview) content = <CompositionEditor />;
  else if (ownerAuth.status === "locked" && route === "/") content = <OwnerLogin locked collectionRoute onSignOut={openGuestEntry} />;
  else if (ownerAuth.status === "locked") content = <OwnerLogin locked onSignOut={signOut} />;
  else if (route === "/studio" || route === "/compose") content = <StudioRoute key={ownerAuth.status + route} auth={ownerAuth} onSignOut={signOut} composition={route === "/compose"} />;
  else if (route.startsWith("/cancel/")) content = <CancelReservation key={route} token={route.slice(8)} />;
  else if (route === "/") content = <WishlistApp key={ownerAuth.status} />;
  else content = <StateScreen title="Коллекция"><p>Эта страница не найдена.</p><a href="#/">Вернуться к коллекции</a></StateScreen>;
  return <><div className="site-frame">{content}</div>{error && <div className="toast" role="alert">{error}<button type="button" onClick={() => setError("")} aria-label="Закрыть">×</button></div>}</>;
}
