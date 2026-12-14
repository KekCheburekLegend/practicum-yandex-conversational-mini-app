import { useState, type FormEvent } from 'react';
import { login, register } from '../api';
import styles from './auth.module.css';

export function AuthPanel({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      const username = String(data.get('username'));
      const password = String(data.get('password'));
      if (signup) await register(username, String(data.get('display_name')), password);
      else await login(username, password);
      onAuthenticated();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось войти'); }
    finally { setBusy(false); }
  }
  return <section className={styles.panel} aria-labelledby="auth-title">
    <h1 id="auth-title">{signup ? 'Создать аккаунт' : 'Войти в Studio'}</h1>
    <p>Аккаунт сохраняет ваши диалоги и состояния mini-app на сервере проекта.</p>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <label>Логин<input name="username" required minLength={signup ? 3 : 1} maxLength={64}
          pattern={signup ? '[a-zA-Z0-9_-]+' : undefined} autoComplete="username"
          autoCapitalize="none" spellCheck={false} /></label>
        {signup && <label>Отображаемое имя<input name="display_name" required maxLength={128} autoComplete="nickname" /></label>}
        <label>Пароль<input name="password" type="password" required minLength={signup ? 6 : 1} maxLength={128}
          autoComplete={signup ? 'new-password' : 'current-password'} /></label>
        <button type="submit">{busy ? 'Подождите…' : signup ? 'Зарегистрироваться' : 'Войти'}</button>
        <button type="button" onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'Уже есть аккаунт' : 'Создать аккаунт'}</button>
      </fieldset>
    </form>
    {error && <p role="alert">{error}</p>}
  </section>;
}
