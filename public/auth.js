const form = document.getElementById('auth-form');
const message = document.getElementById('message');
const submit = document.getElementById('submit');
const confirmRow = document.querySelector('.signup-only');
const tabs = document.querySelector('.tabs');
const forgotForm = document.getElementById('forgot-form');
const recoveryPanel = document.getElementById('recovery-panel');
let mode = 'login';

// Sets text; parts written **like this** are bold (names of tabs and buttons).
function setRich(el, text) {
  el.replaceChildren(...String(text ?? '').split(/\*\*(.+?)\*\*/).map((part, i) => (i % 2
    ? Object.assign(document.createElement('strong'), { textContent: part })
    : document.createTextNode(part))));
}

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    mode = tab.dataset.mode;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    confirmRow.hidden = mode !== 'signup';
    document.getElementById('forgot-open').hidden = mode !== 'login';
    form.password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
    submit.textContent = mode === 'signup' ? 'Create account' : 'Sign in';
    message.textContent = '';
  });
});

// From the welcome page's Get Started button: open on Create account.
if (location.hash === '#signup') document.querySelector('.tab[data-mode="signup"]').click();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  message.textContent = '';

  const username = form.username.value.trim();
  const password = form.password.value;
  if (!username || !password) return setRich(message, 'Enter a username and password.');
  if (mode === 'signup' && password !== form.confirm.value) {
    return setRich(message, 'Passwords do not match.');
  }

  submit.disabled = true;
  try {
    const { ok, data } = await post(`/api/${mode}`, { username, password });
    if (!ok) return setRich(message, data.error || 'Something went wrong.');
    if (data.recoveryCode) return showRecoveryCode(data.recoveryCode);
    window.location.href = '/home';
  } catch {
    setRich(message, 'Could not reach the server.');
  } finally {
    submit.disabled = false;
  }
});

// ---------- Forgot password ----------
const forgotMessage = document.getElementById('forgot-message');

function showForgot(open) {
  form.hidden = open;
  tabs.hidden = open;
  forgotForm.hidden = !open;
  forgotMessage.textContent = '';
  if (open) {
    forgotForm.username.value = form.username.value.trim();
    (forgotForm.username.value ? forgotForm.code : forgotForm.username).focus();
  }
}
document.getElementById('forgot-open').addEventListener('click', () => showForgot(true));
document.getElementById('forgot-close').addEventListener('click', () => showForgot(false));

forgotForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  forgotMessage.className = 'message';
  const username = forgotForm.username.value.trim();
  const code = forgotForm.code.value.trim();
  const password = forgotForm.password.value;
  if (!username || !code) return setRich(forgotMessage, 'Enter your username and recovery code.');
  if (!password) return setRich(forgotMessage, 'Enter a new password.');
  if (password !== forgotForm.confirm.value) return setRich(forgotMessage, 'Passwords do not match.');

  const btn = document.getElementById('forgot-submit');
  btn.disabled = true;
  try {
    const { ok, data } = await post('/api/password/reset', { username, code, password });
    if (!ok) return setRich(forgotMessage, data.error || 'Something went wrong.');
    showRecoveryCode(data.recoveryCode);
  } catch {
    setRich(forgotMessage, 'Could not reach the server.');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('terminal-code').addEventListener('click', async () => {
  const username = forgotForm.username.value.trim();
  if (!username) return setRich(forgotMessage, 'Enter your username first.');
  try {
    await post('/api/password/terminal-code', { username });
    forgotMessage.className = 'message ok';
    setRich(forgotMessage, 'Look at the window on the computer running Light Ops for an 8-digit reset code. ' +
      'Enter it as your **Recovery code**. It works once, for 15 minutes.');
  } catch {
    setRich(forgotMessage, 'Could not reach the server.');
  }
});

// ---------- Recovery code (after Create account or a reset) ----------
function showRecoveryCode(code) {
  tabs.hidden = true;
  form.hidden = true;
  forgotForm.hidden = true;
  recoveryPanel.hidden = false;
  document.getElementById('recovery-code').textContent = code;
  document.getElementById('recovery-done').focus();
}
document.getElementById('recovery-copy').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText(document.getElementById('recovery-code').textContent);
    e.target.textContent = 'Copied';
  } catch {
    e.target.textContent = 'Select the code to copy it';
  }
});
document.getElementById('recovery-done').addEventListener('click', () => { window.location.href = '/home'; });

// A message carried over from the app (e.g. the account was locked from Settings).
try {
  const carried = sessionStorage.getItem('signinMessage');
  if (carried) { sessionStorage.removeItem('signinMessage'); setRich(message, carried); }
} catch { /* storage blocked: nothing to show */ }
