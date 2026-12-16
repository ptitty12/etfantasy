// Signing in, signing up, and getting back in after a forgotten password.
import { html, useEffect, useState } from '../../vendor/preact-htm.js';
import { api, go, safeDecode, setUser, toast } from '../store.js';
import { Logo } from '../ui.js';

function Field({ label, hint, ...props }) {
  return html`<label class="field"><span>${label}</span><input class="input" ...${props} />${hint && html`<span class="form-note">${hint}</span>`}</label>`;
}

/** Shown once after signing up or resetting: the code that gets you back in. */
function RecoveryCode({ code, onDone }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast('Recovery code copied.');
    } catch {
      toast('Select the code and copy it by hand.');
    }
  };
  return html`<div class="auth"><div class="auth-in">
    <div class="auth-brand"><${Logo} size=${52} /></div>
    <h1>Save your recovery code</h1>
    <p class="lede">If you ever forget your password, this code gets you back in. It is shown only once.</p>
    <div class="card form">
      <div class="code-box">${code}</div>
      <button type="button" class="btn ghost block lg" onClick=${copy}>Copy code</button>
      <button type="button" class="btn blue block lg" onClick=${onDone}>I saved it</button>
      <p class="form-note" style="text-align:center">Lost it later? The commissioner can send you a reset link.</p>
    </div>
  </div></div>`;
}

export function AuthScreen({ path, config }) {
  const resetToken = path.startsWith('/reset/') ? safeDecode(path.slice(7)) : null;
  const mode = resetToken ? 'token' : path === '/signup' ? 'signup' : path === '/forgot' ? 'forgot' : 'login';
  const [f, setF] = useState({ username: '', password: '', displayName: '', inviteCode: '', recoveryCode: '', newPassword: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState(null); // { user, code }
  // An error belongs to the form it happened on, not the next one.
  useEffect(() => setError(null), [path]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  if (issued) {
    return html`<${RecoveryCode} code=${issued.code} onDone=${() => (go('/'), setUser(issued.user))} />`;
  }

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'login') {
        const { user } = await api('POST', '/api/auth/login', { username: f.username, password: f.password });
        if (path === '/login') go('/'); // otherwise stay on the page that asked for sign-in
        setUser(user);
      } else if (mode === 'signup') {
        const out = await api('POST', '/api/auth/signup', { username: f.username, password: f.password, displayName: f.displayName, inviteCode: f.inviteCode });
        setIssued({ user: out.user, code: out.recoveryCode });
      } else {
        const body = mode === 'token' ? { token: resetToken, newPassword: f.newPassword } : { username: f.username, recoveryCode: f.recoveryCode, newPassword: f.newPassword };
        const out = await api('POST', '/api/auth/reset', body);
        setIssued({ user: out.user, code: out.recoveryCode });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = {
    login: path === '/new'
      ? { title: 'Sign in to launch a fund.', lede: 'Watching is open to everyone. Running a fund takes an account.', cta: 'Sign in' }
      : { title: 'Run your own fund.', lede: '$1,000. Any stock on the market. Lock it in and race your friends.', cta: 'Sign in' },
    signup: { title: 'Join the league.', lede: `Pick from ${config.symbolCount.toLocaleString()} stocks and funds. Your first fund takes two minutes.`, cta: 'Create account' },
    forgot: { title: 'Forgot your password?', lede: 'Enter the recovery code you saved when you joined, and choose a new password.', cta: 'Reset password' },
    token: { title: 'Choose a new password', lede: 'Your commissioner sent you this link. Pick a new password and you are back in.', cta: 'Save and sign in' },
  }[mode];

  return html`<div class="auth"><div class="auth-in">
    <div class="auth-brand"><${Logo} size=${52} /></div>
    <h1>${copy.title}</h1>
    <p class="lede">${copy.lede}</p>
    <form class="card form" onSubmit=${submit}>
      ${mode !== 'token' && html`<${Field} label="Username" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck=${false} required value=${f.username} onInput=${set('username')} />`}
      ${mode === 'signup' && html`<${Field} label="Display name" name="displayName" placeholder="Shown on the leaderboard" maxlength="30" value=${f.displayName} onInput=${set('displayName')} />`}
      ${(mode === 'login' || mode === 'signup') &&
      html`<${Field} label="Password" type="password" name="password" autocomplete=${mode === 'login' ? 'current-password' : 'new-password'} required minlength=${mode === 'signup' ? 6 : undefined}
        hint=${mode === 'signup' ? 'At least 6 characters.' : null} value=${f.password} onInput=${set('password')} />`}
      ${mode === 'signup' && config.inviteRequired && html`<${Field} label="League code" name="inviteCode" required hint="From whoever invited you." value=${f.inviteCode} onInput=${set('inviteCode')} />`}
      ${mode === 'forgot' && html`<${Field} label="Recovery code" name="recoveryCode" placeholder="XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" spellcheck=${false} required value=${f.recoveryCode} onInput=${set('recoveryCode')} />`}
      ${(mode === 'forgot' || mode === 'token') && html`<${Field} label="New password" type="password" name="newPassword" autocomplete="new-password" required minlength="6" hint="At least 6 characters." value=${f.newPassword} onInput=${set('newPassword')} />`}
      ${error && html`<p class="form-error" role="alert">${error}</p>`}
      <button class="btn blue block lg" disabled=${busy}>${busy ? 'One moment…' : copy.cta}</button>
      ${mode === 'login' && html`<a class="link" style="text-align:center;font-size:14px" href="#/forgot">Forgot password?</a>`}
      ${mode === 'forgot' &&
      html`<p class="form-note" style="text-align:center">No recovery code? Ask ${config.commissioner ? html`<b>${config.commissioner.displayName}</b>, your commissioner,` : 'your commissioner'} for a reset link.</p>`}
    </form>
    <p class="alt">
      ${mode === 'login' ? html`New here? <a class="link" href="#/signup">Create an account</a>` : html`Already have an account? <a class="link" href="#/login">Sign in</a>`}
    </p>
    <p class="alt" style="margin-top:8px"><a class="link" href="#/">Just watching? See the league</a></p>
  </div></div>`;
}
