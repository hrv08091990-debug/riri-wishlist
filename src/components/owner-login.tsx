import { FormEvent, useState } from "react";
import { signInOwner } from "@/lib/api";

export function OwnerLogin({ locked = false, collectionRoute = false, onSignOut }: { locked?: boolean; collectionRoute?: boolean; onSignOut?: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { await signInOwner(password); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Не удалось войти. Повторите попытку."); }
    finally { setPassword(""); setBusy(false); }
  }
  return <main className="studio-login"><div className="studio-login__ring" aria-hidden="true" /><section>
    <p className="eyebrow">{collectionRoute ? "личная коллекция" : "личное пространство"}</p><h1>{collectionRoute ? <>Личные<em> желания</em></> : <>Collection<em> Studio</em></>}</h1>
    <p>{collectionRoute ? "Сеанс владелицы завершился. Введите пароль, чтобы открыть коллекцию, сохранив брони в секрете. Для гостевого просмотра потребуется код приглашения." : locked ? "Для продолжения введите пароль владелицы. Сюрпризы в коллекции остаются скрыты." : "Закрытое пространство для управления желаниями и общей статистики. Введите пароль владелицы."}</p>
    <form className="gate__form owner-login-form" onSubmit={submit} aria-busy={busy}>
      <label htmlFor="owner-password">Пароль владелицы</label>
      <div className="gate__control"><input id="owner-password" name="owner-password" type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="current-password" required autoFocus disabled={busy} aria-describedby={error ? "owner-login-error" : undefined} /><button type="submit" disabled={busy || !password}>{busy ? "Вхожу…" : "Войти"}</button></div>
      {error && <p className="form-error" id="owner-login-error" role="alert">{error}</p>}
    </form>
    {locked ? <button type="button" className="owner-login-retry" onClick={onSignOut} disabled={busy}>{collectionRoute ? "Открыть гостевой вход по коду" : "Выйти из режима владелицы"}</button> : <a className="studio-login__back" href="#/">Вернуться к коллекции</a>}
  </section></main>;
}
