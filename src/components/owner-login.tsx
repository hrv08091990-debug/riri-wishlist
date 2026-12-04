import { FormEvent, useState } from "react";
import { ownerCallbackUrl, supabase } from "@/lib/supabase";

export function OwnerLogin() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  async function sendLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true); setError("");
    try {
      const { error: authError } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: ownerCallbackUrl(), shouldCreateUser: false } });
      if (authError) throw authError;
      setSent(true);
    } catch { setError("Не удалось отправить ссылку. Проверьте адрес и повторите позже. Вход доступен только для заранее подключённой почты владелицы."); }
    finally { setBusy(false); }
  }
  return <main className="studio-login"><div className="studio-login__ring" aria-hidden="true" /><section>
    <p className="eyebrow">личное пространство</p><h1>Collection<em> Studio</em></h1>
    <p>Закрытое пространство для управления желаниями и общей статистики. Для входа используйте одноразовую ссылку на вашу почту.</p>
    {sent ? <div className="owner-login-result" role="status"><p>Если адрес подключён к Studio, на него придёт одноразовая ссылка. Откройте письмо, чтобы продолжить вход.</p><button type="button" className="owner-login-retry" onClick={() => setSent(false)}>Указать другой адрес</button></div> : <form className="gate__form owner-login-form" onSubmit={sendLink}><label htmlFor="owner-email">Ваша почта</label><div className="gate__control"><input id="owner-email" type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" required /><button type="submit" disabled={busy}>{busy ? "Отправляю…" : "Получить ссылку"}</button></div>{error && <p className="form-error" role="alert">{error}</p>}</form>}
    <a className="studio-login__back" href="#/">Вернуться к коллекции</a>
  </section></main>;
}
